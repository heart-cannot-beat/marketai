"""#268, #295: an image the user asked for in 4:5 is delivered in 4:5, also when GPT-Image renders only 2:3.

GPT-Image renders 1024x1024, 1024x1536 and 1536x1024. A 4:5 request is sent at 1024x1536 (priced as
such). Cropping its central 4:5 cut off headlines the model put at the top (#295), so the Worker keeps the
whole canvas: scaled to 853x1280 in the middle of 1024x1280, with margins of the same picture blurred. It
tells the model so, and records the provider's own size and bytes and where its picture sits. Other
providers, other ratios and image-tool edits (which already return the source's size) are unchanged.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import unittest
from unittest.mock import AsyncMock

from PIL import Image
from sqlalchemy import select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetRecord, AssetVersionRecord
from app.generation import canvas_fit
from app.generation.models import ProviderAttemptEventRecord, RunItemAssetVersionBindingRecord
from app.generation.paid_execution import asset_blob_ref, dispatch_prompt, execute_run_item
from app.providers.adapter import ProviderCallResult
from tests import test_generation_selection as selection
from tests.support.library_fixtures import LibraryFixtures

TOP, MIDDLE, BOTTOM = (200, 30, 30), (30, 160, 60), (30, 60, 200)


def striped(size=(1024, 1536), band=128, fmt="PNG", mode="RGB"):
    """A provider canvas whose top and bottom ``band`` rows differ from the middle."""
    width, height = size
    image = Image.new(mode, size, MIDDLE + ((255,) if mode == "RGBA" else ()))
    image.paste(TOP + ((255,) if mode == "RGBA" else ()), (0, 0, width, band))
    image.paste(BOTTOM + ((255,) if mode == "RGBA" else ()), (0, height - band, width, height))
    buffer = io.BytesIO()
    image.save(buffer, format=fmt)
    return buffer.getvalue()


def opened(content):
    image = Image.open(io.BytesIO(content))
    image.load()
    return image


def near(colour, expected, tolerance=6):
    return all(abs(a - b) <= tolerance for a, b in zip(colour, expected))


#: Where a 1024x1536 canvas sits once padded to 1024x1280: scaled to 853x1280, centred.
PADDED_BOX = [85, 0, 938, 1280]


class TestPlan(unittest.TestCase):
    def test_only_gpt_image_in_4_5_without_an_image_tool_is_fitted(self):
        fit = canvas_fit.plan("openai", "4:5")
        self.assertEqual((fit.canvas, fit.size), ((1024, 1536), (1024, 1280)))
        for provider, ratio in (("openai", "1:1"), ("openai", "9:16"), ("openai", "16:9"),
                                ("gemini", "4:5"), ("seedream", "4:5"), ("mock", "4:5"), (None, "4:5")):
            self.assertIsNone(canvas_fit.plan(provider, ratio), (provider, ratio))
        # An image tool's output is resized to its source by ``image_tools.finish``.
        self.assertIsNone(canvas_fit.plan("openai", "4:5", image_tool={"kind": "upscale"}))

    def test_an_output_within_one_percent_of_the_ratio_is_delivered_as_it_came(self):
        self.assertIsNone(canvas_fit.plan_for_output("mage", "4:5", striped(size=(895, 1120), band=10)))

    def test_an_output_off_the_ratio_is_fitted_without_cutting(self):
        raw = striped(size=(896, 1152), band=10, fmt="JPEG")
        planned = canvas_fit.plan_for_output("mage", "4:5", raw)
        self.assertEqual((planned.canvas, planned.size), ((896, 1152), (896, 1120)))
        content, evidence = canvas_fit.fit(raw, planned)
        self.assertEqual(opened(content).size, (896, 1120))
        self.assertEqual((evidence["provider_width"], evidence["provider_height"]), (896, 1152))
        self.assertEqual(evidence["content_box"], [12, 0, 883, 1120])
        self.assertEqual(evidence["provider_output_sha256"], hashlib.sha256(raw).hexdigest())

    def test_the_one_percent_edge(self):
        # 4:5 is 0.8: 807x1000 is 0.875% off (kept), 809x1000 is 1.125% off (fitted to its central 4:5 size).
        self.assertIsNone(canvas_fit.plan_for_output("mage", "4:5", striped(size=(807, 1000), band=10)))
        planned = canvas_fit.plan_for_output("mage", "4:5", striped(size=(809, 1000), band=10))
        self.assertEqual((planned.canvas, planned.size), ((809, 1000), (800, 1000)))

    def test_an_output_wider_than_the_ratio_is_fitted_with_margins_at_the_top_and_bottom(self):
        raw = striped(size=(1000, 1000), band=0)
        planned = canvas_fit.plan_for_output("mage", "4:5", raw)
        # Delivered at the largest 4:5 area of its size; the whole picture is scaled into it, nothing is cut.
        self.assertEqual((planned.canvas, planned.size), ((1000, 1000), (800, 1000)))
        content, evidence = canvas_fit.fit(raw, planned)
        self.assertEqual(opened(content).size, (800, 1000))
        self.assertEqual(evidence["content_box"], [0, 100, 800, 900])

    def test_only_listed_providers_are_measured(self):
        raw = striped(size=(896, 1152))
        for provider in ("openai", "gemini", "seedream", "mock", None):
            self.assertIsNone(canvas_fit.plan_for_output(provider, "4:5", raw), provider)
        self.assertIsNone(canvas_fit.plan_for_output("mage", "4:5", raw, image_tool={"kind": "upscale"}))
        self.assertIsNone(canvas_fit.plan_for_output("mage", None, raw))
        self.assertIsNone(canvas_fit.plan_for_output("mage", "4:5", b"not an image"))
        # ``plan`` is what it was: Mage's and Krea's pixels are not known beforehand.
        self.assertIsNone(canvas_fit.plan("mage", "4:5"))
        self.assertEqual(canvas_fit.plan("openai", "4:5").size, (1024, 1280))

    def test_krea_is_measured_like_mage(self):
        # Krea's 4:5 pictures come back as 895x1120 (kept) or 912x1152 (fitted): the picture that came is measured.
        self.assertIsNone(canvas_fit.plan_for_output("krea", "4:5", striped(size=(895, 1120), band=10)))
        planned = canvas_fit.plan_for_output("krea", "4:5", striped(size=(912, 1152), band=10, fmt="JPEG"))
        self.assertEqual((planned.canvas, planned.size), ((912, 1152), (912, 1140)))
        self.assertIsNone(canvas_fit.plan_for_output("krea", "4:5", striped(size=(912, 1152)),
                                                     image_tool={"kind": "upscale"}))
        self.assertIsNone(canvas_fit.plan("krea", "4:5"))

    def test_the_frame_note_says_the_whole_canvas_is_kept_with_blurred_margins(self):
        note = canvas_fit.note(canvas_fit.plan("openai", "4:5"))
        for words in ("4:5", "1024x1536", "853x1280", "1024x1280", "whole canvas", "blurred", "left and right",
                      "Do not draw"):
            self.assertIn(words, note)
        # Nothing is cut any more (#295).
        for words in ("crop", "removing", "central area"):
            self.assertNotIn(words, note)


class TestFit(unittest.TestCase):
    def test_a_2_3_canvas_is_padded_to_4_5_keeping_its_top_and_bottom(self):
        # #295: cropping the central 4:5 cut off headlines at the top; every row of the canvas is kept now.
        raw = striped()
        content, evidence = canvas_fit.fit(raw, canvas_fit.plan("openai", "4:5"))
        image = opened(content).convert("RGB")
        self.assertEqual((opened(content).format, image.size), ("PNG", (1024, 1280)))
        self.assertTrue(near(image.getpixel((512, 20)), TOP))
        self.assertTrue(near(image.getpixel((512, 640)), MIDDLE))
        self.assertTrue(near(image.getpixel((512, 1260)), BOTTOM))
        # The margins are the same picture, blurred: no flat bars, no black.
        self.assertTrue(near(image.getpixel((20, 640)), MIDDLE, tolerance=12))
        self.assertTrue(near(image.getpixel((1003, 640)), MIDDLE, tolerance=12))
        self.assertEqual(evidence, {"policy": canvas_fit.POLICY, "aspect_ratio": "4:5",
                                    "provider_width": 1024, "provider_height": 1536, "width": 1024, "height": 1280,
                                    "content_box": PADDED_BOX,
                                    "provider_output_sha256": hashlib.sha256(raw).hexdigest()})

    def test_format_and_transparency_are_kept(self):
        jpeg, _ = canvas_fit.fit(striped(fmt="JPEG"), canvas_fit.plan("openai", "4:5"))
        self.assertEqual((opened(jpeg).format, opened(jpeg).size), ("JPEG", (1024, 1280)))
        rgba, _ = canvas_fit.fit(striped(mode="RGBA"), canvas_fit.plan("openai", "4:5"))
        self.assertEqual((opened(rgba).mode, opened(rgba).size), ("RGBA", (1024, 1280)))
        self.assertEqual(opened(rgba).getpixel((512, 640))[3], 255)

    def test_an_output_already_in_4_5_is_kept_byte_for_byte(self):
        raw = striped(size=(1024, 1280), band=0)
        content, evidence = canvas_fit.fit(raw, canvas_fit.plan("openai", "4:5"))
        self.assertEqual(content, raw)
        self.assertEqual((evidence["provider_height"], evidence["height"]), (1280, 1280))
        self.assertEqual(evidence["content_box"], [0, 0, 1024, 1280])

    def test_a_wider_canvas_is_padded_at_the_top_and_bottom(self):
        content, evidence = canvas_fit.fit(striped(size=(1536, 1024), band=0), canvas_fit.plan("openai", "4:5"))
        self.assertEqual(opened(content).size, (1024, 1280))
        self.assertEqual((evidence["width"], evidence["height"], evidence["content_box"]),
                         (1024, 1280, [0, 298, 1024, 981]))


class TestDispatchPrompt(unittest.TestCase):
    FROZEN = {"product": {"content": {"name": "Acme Charge 65W"}}, "prompt": "A charger on a desk.",
              "format": {"aspect_ratio": "4:5", "variants": 1}}

    def test_gpt_image_in_4_5_is_told_the_frame_before_the_variation_line(self):
        prompt = dispatch_prompt(self.FROZEN, 0, "openai")
        note = canvas_fit.note(canvas_fit.plan("openai", "4:5"))
        self.assertIn("A charger on a desk.\n" + note + "\nCreative variation 1 of 1.\n\n", prompt)

    def test_other_providers_and_image_tools_get_the_prompt_as_before(self):
        before = dispatch_prompt(self.FROZEN, 0)
        for provider in ("gemini", "seedream", "mock"):
            self.assertEqual(dispatch_prompt(self.FROZEN, 0, provider), before)
        self.assertNotIn("1024x1280", before)
        tool = {**self.FROZEN, "image_tool": {"kind": "upscale", "scale": 2, "source_width": 10, "source_height": 10}}
        self.assertNotIn("1024x1280", dispatch_prompt(tool, 0, "openai"))


class TestWorkerDelivers4x5(LibraryFixtures):
    """The HTTP draft -> preview -> run -> Worker path; only the provider adapter is faked."""

    setUp = selection.TestGenerationSelection.setUp
    headers = selection.TestGenerationSelection.headers
    paid_setup = selection.TestGenerationSelection.paid_setup
    draft = selection.TestGenerationSelection.draft
    preview = selection.TestGenerationSelection.preview
    submit = selection.TestGenerationSelection.submit
    items = selection.TestGenerationSelection.items

    def run_one(self, provider, output):
        draft = self.draft(provider)
        result = self.submit(draft, self.preview(draft))
        self.assertEqual(result.status_code, 202, result.text)
        adapter = AsyncMock()
        adapter.execute.return_value = ProviderCallResult(output, "external-request", False)
        [(item_id, job_id)] = self.items(result.json()["generation_run_id"])
        asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs, adapter=adapter))
        with tenant_session(self.context) as session:
            binding = session.scalar(select(RunItemAssetVersionBindingRecord).where(
                RunItemAssetVersionBindingRecord.workspace_id == self.context.workspace_id,
                RunItemAssetVersionBindingRecord.run_item_id == item_id))
            version = session.get(AssetVersionRecord, binding.asset_version_id)
            events = {event.event_type: event.payload_json for event in session.scalars(select(ProviderAttemptEventRecord).where(
                ProviderAttemptEventRecord.workspace_id == self.context.workspace_id,
                ProviderAttemptEventRecord.provider_call_attempt_id == binding.producing_provider_attempt_id))}
            stored = asyncio.run(self.blobs.read_committed(asset_blob_ref(session, self.context, version.id), 20 * 1024 * 1024))
            asset_prompt = session.get(AssetRecord, version.asset_id).prompt
            return {"version": (version.aspect_ratio, version.content_sha256), "events": events, "stored": stored,
                    "sent": adapter.execute.await_args.args[0], "asset_prompt": asset_prompt}

    def test_gpt_image_4_5_is_stored_as_4_5_with_the_providers_size_and_hash_as_evidence(self):
        self.paid_setup()
        raw = striped()
        ran = self.run_one("openai", raw)
        image = opened(ran["stored"]).convert("RGB")
        self.assertEqual(image.size, (1024, 1280))
        # The top and bottom of what the model drew are both in the stored ad (#295).
        self.assertTrue(near(image.getpixel((512, 20)), TOP))
        self.assertTrue(near(image.getpixel((512, 1260)), BOTTOM))
        self.assertEqual(ran["version"], ("4:5", hashlib.sha256(ran["stored"]).hexdigest()))
        self.assertEqual(ran["events"]["dispatch_started"]["canvas_fit"], canvas_fit.POLICY)
        self.assertEqual(ran["events"]["response_received"]["canvas_fit"], {
            "policy": canvas_fit.POLICY, "aspect_ratio": "4:5", "provider_width": 1024, "provider_height": 1536,
            "width": 1024, "height": 1280, "content_box": PADDED_BOX,
            "provider_output_sha256": hashlib.sha256(raw).hexdigest()})
        self.assertEqual(ran["events"]["response_received"]["content_sha256"], ran["version"][1])
        # The request is still the priced 1024x1536 call; the model is told the frame, and the asset keeps the sent text.
        self.assertEqual(ran["sent"].aspect_ratio, "4:5")
        self.assertIn(canvas_fit.note(canvas_fit.plan("openai", "4:5")), ran["sent"].prompt)
        self.assertEqual(ran["asset_prompt"], ran["sent"].prompt)

    def test_another_provider_keeps_its_output_and_prompt_unchanged(self):
        raw = striped()
        ran = self.run_one("mock", raw)
        self.assertEqual(ran["stored"], raw)
        self.assertNotIn("canvas_fit", ran["events"]["dispatch_started"])
        self.assertNotIn("canvas_fit", ran["events"]["response_received"])
        self.assertNotIn("1024x1280", ran["sent"].prompt)
