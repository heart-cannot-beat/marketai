"""The Mage adapter's wire format (#365, Task 2.2). A fake transport answers; nothing reaches the network."""
from __future__ import annotations

import asyncio
import io
import json
import logging

import httpx
import pytest
from PIL import Image

from app import config
from app.providers import mage as mage_module
from app.providers.adapter import ProviderCallRequest, ProviderDispatchError
from app.providers.base import reference_delivery_metadata
from app.providers.deferred import CollectFailed, CollectFinished, CollectPending, SubmittedCall
from app.providers.mage import MODELS, POLL_SECONDS, MageProvider, unsupported_handle
from tests.support.library_fixtures import png_bytes

KEY = "ci-only-mage-key"
BASE = config.MAGE_BASE_URL
RID = "d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff"
STATUS_URL = f"{BASE}/requests/{RID}/status"
UPLOAD_URL = "https://storage.example/uploads/abc.jpg?X-Goog-Signature=sig"
RESULT_URL = "https://cdn.example/results/out.png?X-Goog-Signature=resultsig"
OUTPUT = png_bytes((80, 100), (9, 9, 9))
SECRET_PARTS = [KEY, "X-Goog-Signature", "storage.example", "cdn.example"]


def jpeg_bytes(colour=(200, 20, 20)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), colour).save(buffer, format="JPEG")
    return buffer.getvalue()


def make_request(**changes) -> ProviderCallRequest:
    values = {"prompt": "Acme Charge wall charger on a desk", "reference_inputs": (), "aspect_ratio": "4:5",
              "image_size": "1K", "model": "mango-v4", "idempotency_key": "item-1",
              "credential": memoryview(KEY.encode())}
    values.update(changes)
    return ProviderCallRequest(**values)


def answer(status=200, body=None, **kwargs):
    """A route answer: a callable so one route can be hit many times."""
    def respond(request):
        if body is None:
            return httpx.Response(status, **kwargs)
        return httpx.Response(status, json=body, **kwargs)
    return respond


def accepted_body(**changes) -> dict:
    body = {"request_id": RID, "status": "in_progress", "architecture": "mango", "model_id": "mango-v4",
            "billing": {"mode": "gems", "gems_charged": 64}, "result": None, "results": [], "error": None,
            "status_url": STATUS_URL, "cancel_url": f"{BASE}/requests/{RID}/cancel"}
    body.update(changes)
    return body


def completed_body(**changes) -> dict:
    result = {"id": "img_1", "type": "image", "url": RESULT_URL, "width": 1024, "height": 1280, "seed": 7,
              "expires_at": "2027-01-18T00:00:00Z", "moderation": None}
    return accepted_body(status="completed", result=result, results=[result], **changes)


def failed_body(code="generation_failed", message="It did not work", billing=None, **changes) -> dict:
    return accepted_body(status="failed", billing=billing or {"mode": "gems", "gems_charged": 64, "gems_refunded": 64},
                         error={"code": code, "message": message}, **changes)


class Fake:
    """Records every request; answers from ``routes`` keyed by (method, scheme://host/path)."""

    def __init__(self, **routes):
        self.calls: list[httpx.Request] = []
        self.routes = {("POST", f"{BASE}/mango/generate"): answer(202, accepted_body()),
                       ("GET", STATUS_URL): answer(200, accepted_body()),
                       ("GET", RESULT_URL.split("?")[0]): answer(200, content=OUTPUT)}
        for key, value in routes.items():
            method, _, url = key.partition(" ")
            self.routes[(method, url)] = value

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        route = self.routes.get((request.method, f"{request.url.scheme}://{request.url.host}{request.url.path}"))
        if route is None:
            pytest.fail(f"unexpected request {request.method} {request.url.host}{request.url.path}")
        if isinstance(route, Exception):
            raise route
        return route(request)

    @property
    def provider(self) -> MageProvider:
        return MageProvider(transport=httpx.MockTransport(self))

    def generate_calls(self):
        return [call for call in self.calls if call.url.path.endswith("/generate")]


def submit(fake, **changes):
    return asyncio.run(fake.provider.submit(make_request(**changes)))


def collect(fake, handle=None, credential=memoryview(KEY.encode())):
    return asyncio.run(fake.provider.collect(handle if handle is not None else {"status_url": STATUS_URL}, credential))


def refusal(fake, **changes) -> ProviderDispatchError:
    with pytest.raises(ProviderDispatchError) as err:
        submit(fake, **changes)
    return err.value


# --- submit: the request ---------------------------------------------------------------------


def test_submit_sends_bearer_key_idempotency_key_and_fixed_params():
    fake = Fake()
    request = make_request()
    submitted = asyncio.run(fake.provider.submit(request))
    [call] = fake.calls
    assert (call.method, str(call.url)) == ("POST", f"{BASE}/mango/generate")
    assert call.headers["authorization"] == f"Bearer {KEY}"
    assert call.headers["idempotency-key"] == "item-1"
    assert json.loads(call.content) == {"model_id": "mango-v4", "prompt": "Acme Charge wall charger on a desk",
                                        "aspect_ratio": "4:5", "resolution": "1K"}
    assert isinstance(submitted, SubmittedCall)
    assert submitted.request_id == RID
    assert submitted.handle == {"status_url": STATUS_URL}
    assert submitted.idempotency_key_accepted is True
    assert submitted.metadata == reference_delivery_metadata(request.reference_inputs)


@pytest.mark.parametrize("model,architecture,extra", [
    ("mango-v4", "mango", {}),
    ("nano-banana-v3", "nano_banana_v2", {"web_search": False, "image_search": False}),
    ("seedream-5.5", "seedream", {}),
])
@pytest.mark.parametrize("tier", ["1K", "2K"])
def test_each_listed_model_and_tier_sends_its_own_architecture_and_params(model, architecture, extra, tier):
    fake = Fake(**{f"POST {BASE}/{architecture}/generate": answer(202, accepted_body(model_id=model))})
    submit(fake, model=model, image_size=tier)
    [call] = fake.generate_calls()
    assert call.url.path.endswith(f"/{architecture}/generate")
    assert json.loads(call.content) == {"model_id": model, "prompt": "Acme Charge wall charger on a desk",
                                        "aspect_ratio": "4:5", "resolution": tier, **extra}


def test_listed_models_follow_the_table():
    assert list(MODELS) == ["mango-v4", "nano-banana-v3", "seedream-5.5"]
    assert MageProvider.models == list(MODELS)


@pytest.mark.parametrize("changes", [{"model": "other-model"}, {"image_size": "4K"}])
def test_an_unlisted_model_or_tier_is_not_dispatched(changes):
    fake = Fake()
    assert refusal(fake, **changes).dispatch_certainty == "not_dispatched"
    assert fake.calls == []


# --- references ------------------------------------------------------------------------------

IGNORED_HEADERS = {"host", "content-length", "accept", "accept-encoding", "connection", "user-agent"}


def ticket(n: int, content_type="image/jpeg") -> dict:
    return {"upload_url": f"https://storage.example/uploads/ref{n}.jpg?X-Goog-Signature=sig{n}", "method": "PUT",
            "headers": {"Content-Type": content_type, "x-goog-content-length-range": "0,104857600",
                        "x-goog-if-generation-match": "0"},
            "url": f"https://cdn.example/uploads/ref{n}.jpg", "content_type": content_type, "max_bytes": 104857600}


def upload_fake(refs, **routes):
    """Tickets come back in order; each PUT is answered 200."""
    state = {"tickets": 0}
    tickets = []

    def issue(request):
        state["tickets"] += 1
        content_type = json.loads(request.content)["content_type"]
        tickets.append(ticket(state["tickets"], content_type))
        return httpx.Response(200, json=tickets[-1])

    puts = {f"PUT https://storage.example/uploads/ref{n}.jpg": answer(200) for n in range(1, len(refs) + 1)}
    fake = Fake(**{f"POST {BASE}/uploads": issue, **puts, **routes})
    return fake, tickets


def test_references_are_uploaded_then_referenced_in_order():
    photo_a, photo_b, logo = jpeg_bytes((200, 0, 0)), jpeg_bytes((0, 200, 0)), png_bytes((30, 30), (1, 2, 3))
    fake, tickets = upload_fake([photo_a, photo_b, logo])
    submit(fake, reference_inputs=(photo_a, photo_b, logo))
    uploads = [c for c in fake.calls if c.url.path.endswith("/uploads")]
    puts = [c for c in fake.calls if c.method == "PUT"]
    assert [json.loads(c.content) for c in uploads] == [{"content_type": "image/jpeg"}, {"content_type": "image/jpeg"},
                                                        {"content_type": "image/png"}]
    assert all(c.headers["authorization"] == f"Bearer {KEY}" for c in uploads)
    assert [c.content for c in puts] == [photo_a, photo_b, logo]
    for put, issued in zip(puts, tickets):
        sent = {k.lower(): v for k, v in put.headers.items() if k.lower() not in IGNORED_HEADERS}
        assert sent == {k.lower(): v for k, v in issued["headers"].items()}
        assert "authorization" not in put.headers
    order = [(c.method, c.url.path) for c in fake.calls]
    assert order.index(("POST", "/v1/mango/generate")) > max(i for i, c in enumerate(order) if c[0] == "PUT")
    [generate] = fake.generate_calls()
    body = json.loads(generate.content)
    assert body["image"] == tickets[0]["url"]
    assert body["additional_images"] == [tickets[1]["url"], tickets[2]["url"]]


def test_a_single_reference_has_no_additional_images():
    photo = jpeg_bytes()
    fake, tickets = upload_fake([photo])
    submit(fake, reference_inputs=(photo,))
    body = json.loads(fake.generate_calls()[0].content)
    assert body["image"] == tickets[0]["url"]
    assert "additional_images" not in body


def test_a_webp_reference_is_sent_as_png_with_the_same_pixels():
    source = Image.new("RGBA", (40, 30), (10, 200, 30, 255))
    source.putpixel((3, 4), (250, 1, 2, 128))
    buffer = io.BytesIO()
    source.save(buffer, format="WEBP", lossless=True)
    webp = buffer.getvalue()
    fake, _ = upload_fake([webp])
    submitted = submit(fake, reference_inputs=(webp,))
    [upload] = [c for c in fake.calls if c.url.path.endswith("/uploads")]
    [put] = [c for c in fake.calls if c.method == "PUT"]
    assert json.loads(upload.content) == {"content_type": "image/png"}
    with Image.open(io.BytesIO(put.content)) as sent:
        assert sent.format == "PNG"
        assert sent.convert("RGBA").tobytes() == Image.open(io.BytesIO(webp)).convert("RGBA").tobytes()
    assert submitted.metadata == reference_delivery_metadata((webp,))


def bad_ticket(**missing):
    body = ticket(1)
    for key, value in missing.items():
        if value is None:
            body.pop(key)
        else:
            body[key] = value
    return answer(200, body)


@pytest.mark.parametrize("route,code", [
    (answer(402, {"error": {"code": "payment_required", "message": "pay first"}}), "mage_payment_required"),
    (answer(401, {"error": {"code": "invalid_key", "message": "no"}}), "credential_rejected"),
    (answer(500, {"error": {"code": "boom"}}), "mage_upload_failed"),
    (httpx.ConnectError("down"), "mage_upload_failed"),
    (bad_ticket(upload_url=None), "mage_upload_failed"),
    (bad_ticket(url=None), "mage_upload_failed"),
    (bad_ticket(url="http://cdn.example/uploads/ref1.jpg"), "mage_upload_failed"),
    (bad_ticket(upload_url="http://storage.example/uploads/ref1.jpg?X-Goog-Signature=sig1"), "mage_upload_failed"),
    (answer(200, content=b"not json"), "mage_upload_failed"),
])
def test_a_failed_upload_is_not_dispatched_and_no_generation_is_sent(route, code):
    photo = jpeg_bytes()
    fake = Fake(**{f"POST {BASE}/uploads": route})
    error = refusal(fake, reference_inputs=(photo,))
    assert error.dispatch_certainty == "not_dispatched"
    assert error.error_code == code
    assert fake.generate_calls() == []


@pytest.mark.parametrize("route", [answer(403, text="denied"), httpx.ConnectError("down")])
def test_a_failed_put_is_not_dispatched_and_no_generation_is_sent(route):
    photo = jpeg_bytes()
    fake = Fake(**{f"POST {BASE}/uploads": answer(200, ticket(1)),
                   "PUT https://storage.example/uploads/ref1.jpg": route})
    error = refusal(fake, reference_inputs=(photo,))
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "mage_upload_failed")
    assert fake.generate_calls() == []


def test_an_unreadable_reference_is_not_dispatched():
    fake = Fake()
    error = refusal(fake, reference_inputs=(b"not an image",))
    assert error.dispatch_certainty == "not_dispatched"
    assert fake.calls == []


def test_a_webp_reference_that_verifies_but_cannot_be_decoded_is_not_dispatched(monkeypatch):
    from PIL import WebPImagePlugin
    buffer = io.BytesIO()
    Image.new("RGB", (40, 30), (10, 200, 30)).save(buffer, format="WEBP", lossless=True)

    def broken(self):
        raise OSError("broken data stream")
    # verify() reads the header only; the pixels fail when the re-encoding reads them.
    monkeypatch.setattr(WebPImagePlugin.WebPImageFile, "load", broken)
    fake, _ = upload_fake([1, 2])
    error = refusal(fake, reference_inputs=(jpeg_bytes(), buffer.getvalue()))
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "invalid_reference")
    assert fake.calls == []


# --- local refusals --------------------------------------------------------------------------


def test_handle_in_prompt_is_refused_before_any_request():
    fake = Fake()
    error = refusal(fake, prompt="Ask @acme about it")
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "mage_handle_in_prompt")
    assert fake.calls == []


@pytest.mark.parametrize("prompt,expected", [
    ("mail a@b.example", "@b"),
    ("follow @acme_charge now", "@acme_charge"),
    ("50% @ 9am", None),
    ("@2x", None),
    ("no handle", None),
    ("@é voilà", "@é"),
    ("@" + "a" * 40, "@" + "a" * 15),
])
def test_unsupported_handle(prompt, expected):
    assert unsupported_handle(prompt) == expected


def test_image_tool_request_is_refused():
    fake = Fake()
    error = refusal(fake, edit_operation="remove_background", reference_inputs=(jpeg_bytes(),))
    assert error.dispatch_certainty == "not_dispatched"
    assert fake.calls == []


@pytest.mark.parametrize("credential", [None, memoryview(b""), memoryview("key é".encode()),
                                        memoryview(b"has space"), memoryview(b"line\nbreak")])
def test_without_a_key_nothing_is_sent(credential):
    fake = Fake()
    error = refusal(fake, credential=credential)
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", "credential_rejected")
    assert fake.calls == []


# --- submit: how answers are classified ------------------------------------------------------

REFUSALS = [
    (401, {"error": {"code": "invalid_api_key", "message": "bad key"}}, "credential_rejected"),
    (402, {"error": {"code": "payment_required", "message": "pay"}}, "mage_payment_required"),
    (402, {"error": {"code": "insufficient_gems", "message": "few", "gems_required": 338}}, "quota_exhausted"),
    (403, {"error": {"code": "content_blocked", "message": "blocked"}}, "moderation_blocked"),
    (451, {"error": {"code": "content_blocked", "message": "blocked"}}, "moderation_blocked"),
    (403, {"error": {"code": "forbidden", "message": "no"}}, "mage_403"),
    (400, {"error": {"code": "invalid_request", "message": "bad", "request_id": "req_9"}}, "mage_400"),
    (404, {"error": {"code": "not_found", "message": "none"}}, "mage_404"),
    (410, {"error": {"code": "gone", "message": "gone"}}, "mage_410"),
    (429, {"error": {"code": "rate_limited", "message": "slow"}}, "mage_429"),
]


@pytest.mark.parametrize("status,body,code", REFUSALS)
def test_submit_refusals_are_not_dispatched(status, body, code):
    words = "Platform prose 7731"
    body = {"error": {**body["error"], "message": words}}
    fake = Fake(**{f"POST {BASE}/mango/generate": answer(status, body)})
    error = refusal(fake)
    assert (error.dispatch_certainty, error.error_code) == ("not_dispatched", code)
    assert error.diagnostics["http_status"] == status
    assert error.diagnostics["error_code"] == body["error"]["code"]
    assert error.diagnostics.get("request_id") == body["error"].get("request_id")
    assert words not in str(error.diagnostics) + str(error)
    assert len(fake.calls) == 1


def test_a_refusal_with_a_long_or_odd_error_code_keeps_only_the_status():
    body = {"error": {"code": "Some words, not an id", "message": "x", "request_id": "bad id with spaces"}}
    error = refusal(Fake(**{f"POST {BASE}/mango/generate": answer(400, body)}))
    assert error.diagnostics == {"http_status": 400}


@pytest.mark.parametrize("route", [
    httpx.ReadTimeout("slow"),
    httpx.ConnectError("down"),
    answer(500, {"error": {"code": "internal", "message": "oops"}}),
    answer(502, content=b"<html>bad gateway</html>"),
    answer(202, {"status": "in_progress"}),
    answer(202, {"request_id": "has spaces", "status": "in_progress"}),
    answer(200, content=b"not json"),
    answer(302, headers={"location": "https://elsewhere.example/"}),
])
def test_a_lost_or_broken_submit_may_have_dispatched(route):
    fake = Fake(**{f"POST {BASE}/mango/generate": route})
    error = refusal(fake)
    assert error.dispatch_certainty == "may_have_dispatched"
    assert len(fake.calls) == 1


@pytest.mark.parametrize("status", [408, 409, 425])
@pytest.mark.parametrize("request_id", [None, RID])
def test_a_refusal_that_does_not_say_nothing_was_made_may_have_dispatched(status, request_id):
    # Mage does not list these three among its refusals: a timeout while the job was being taken, a conflict with
    # a job in flight, a replay guard. None of them proves that nothing was made, with or without a request id.
    said = {"code": "conflict", "message": "Platform prose 7731"}
    if request_id:
        said["request_id"] = request_id
    fake = Fake(**{f"POST {BASE}/mango/generate": answer(status, {"error": said})})
    error = refusal(fake)
    assert (error.dispatch_certainty, error.error_code) == ("may_have_dispatched", None)
    assert error.diagnostics["http_status"] == status
    assert "Platform prose 7731" not in str(error.diagnostics) + str(error)
    assert len(fake.calls) == 1


def test_a_5xx_that_carries_a_request_id_is_accepted():
    body = {"error": {"code": "internal", "message": "oops", "request_id": RID}}
    fake = Fake(**{f"POST {BASE}/mango/generate": answer(503, body)})
    submitted = submit(fake)
    assert submitted.request_id == RID
    assert submitted.handle == {"status_url": f"{BASE}/requests/{RID}/status"}


@pytest.mark.parametrize("status", [200, 202])
def test_an_idempotent_replay_is_accepted_like_a_new_request(status):
    fake = Fake(**{f"POST {BASE}/mango/generate": answer(status, accepted_body())})
    assert submit(fake).request_id == RID


@pytest.mark.parametrize("status_url", ["https://other.example/v1/requests/x/status", None,
                                        f"{BASE}/requests/{RID}/status?token=abc"])
def test_a_status_url_outside_the_api_base_is_not_kept(status_url):
    fake = Fake(**{f"POST {BASE}/mango/generate": answer(202, accepted_body(status_url=status_url))})
    assert submit(fake).handle == {"status_url": f"{BASE}/requests/{RID}/status"}


# --- collect ---------------------------------------------------------------------------------


@pytest.mark.parametrize("handle", [{"status_url": "https://other.example/v1/requests/x/status"}, {},
                                    {"status_url": 5}, {"status_url": BASE + "/requestsX/1/status"}])
def test_collect_never_sends_the_key_anywhere_else(handle):
    fake = Fake()
    with pytest.raises(ProviderDispatchError):
        collect(fake, handle)
    assert fake.calls == []


def test_collect_without_a_key_sends_nothing():
    fake = Fake()
    with pytest.raises(ProviderDispatchError):
        collect(fake, credential=None)
    assert fake.calls == []


@pytest.mark.parametrize("status", ["queued", "in_progress"])
def test_collect_pending(status):
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, accepted_body(status=status))})
    assert collect(fake) == CollectPending(retry_after=POLL_SECONDS) == CollectPending(4.0)
    [call] = fake.calls
    assert call.headers["authorization"] == f"Bearer {KEY}"


def test_collect_completed_downloads_without_the_key():
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, completed_body())})
    finished = collect(fake)
    assert isinstance(finished, CollectFinished)
    assert finished.output_bytes == OUTPUT
    assert finished.reported == {"model": "mango-v4", "outputs": 1,
                                 "charge": {"unit": "gems", "amount": "64", "usd": "0.064"}}
    [_, download] = fake.calls
    assert download.url.host == "cdn.example"
    assert "authorization" not in download.headers


def test_collect_failed_with_a_full_refund():
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, failed_body())})
    failed = collect(fake)
    assert isinstance(failed, CollectFailed)
    assert (failed.code, failed.said) == ("mage_generation_failed", "It did not work")
    assert failed.charge == "reported"
    assert failed.reported == {"model": "mango-v4", "outputs": 0,
                               "charge": {"unit": "gems", "amount": "0", "usd": "0"}}


def test_collect_failed_without_a_refund_is_still_charged():
    body = failed_body(code="content_blocked", billing={"mode": "gems", "gems_charged": 64})
    failed = collect(Fake(**{f"GET {STATUS_URL}": answer(200, body)}))
    assert (failed.code, failed.charge) == ("mage_content_blocked", "reported")
    assert failed.reported["charge"]["amount"] == "64"


def test_collect_failed_with_a_partial_refund_and_an_odd_code():
    body = failed_body(code="Some odd code!", billing={"mode": "gems", "gems_charged": 64, "gems_refunded": 24})
    failed = collect(Fake(**{f"GET {STATUS_URL}": answer(200, body)}))
    assert (failed.code, failed.charge) == ("mage_failed", "reported")
    assert failed.reported["charge"] == {"unit": "gems", "amount": "40", "usd": "0.04"}


def test_collect_cancelled():
    body = accepted_body(status="cancelled")
    cancelled = collect(Fake(**{f"GET {STATUS_URL}": answer(200, body)}))
    assert (cancelled.code, cancelled.said) == ("mage_cancelled", "")


@pytest.mark.parametrize("billing", [{"mode": "gems"}, {"mode": "gems", "gems_charged": "lots"},
                                     {"mode": "gems", "gems_charged": 64, "gems_refunded": "x"}, None])
def test_collect_with_unreadable_billing_is_unknown(billing):
    failed = collect(Fake(**{f"GET {STATUS_URL}": answer(200, failed_body(billing=None) | {"billing": billing})}))
    assert failed.charge == "unknown"
    assert failed.reported["charge"] is None
    finished = collect(Fake(**{f"GET {STATUS_URL}": answer(200, completed_body() | {"billing": billing})}))
    assert isinstance(finished, CollectFinished)
    assert finished.reported["charge"] is None


def test_collect_a_refund_larger_than_the_charge_is_zero():
    body = failed_body(billing={"mode": "gems", "gems_charged": 10, "gems_refunded": 30})
    assert collect(Fake(**{f"GET {STATUS_URL}": answer(200, body)})).reported["charge"]["amount"] == "0"


@pytest.mark.parametrize("result", [None, {}, {"id": "x", "type": "image"}, {"url": None}])
def test_collect_completed_without_an_image(result):
    body = accepted_body(status="completed", result=result, results=[])
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, body)})
    failed = collect(fake)
    assert (failed.code, failed.said) == ("mage_no_image", "")
    assert failed.charge == "reported"
    assert len(fake.calls) == 1


def test_said_keeps_the_platforms_words_without_addresses():
    message = "Blocked, see https://help.example/page?sig=abc123 and http://x.example/y for more. " + "word " * 100
    failed = collect(Fake(**{f"GET {STATUS_URL}": answer(200, failed_body(message=message))}))
    assert "http" not in failed.said and "sig=abc123" not in failed.said and "example" not in failed.said
    assert failed.said.startswith("Blocked, see")
    assert 0 < len(failed.said) <= 300


@pytest.mark.parametrize("download", [
    httpx.ReadTimeout("slow"),
    httpx.ConnectError("down"),
    answer(503, text="busy"),
    answer(404, text="gone"),
    answer(200, content=b""),
    answer(302, headers={"location": "https://elsewhere.example/x"}),
])
def test_collect_download_failure_is_not_a_failure(download):
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, completed_body()), "GET " + RESULT_URL.split("?")[0]: download})
    with pytest.raises(ProviderDispatchError):
        collect(fake)


@pytest.mark.parametrize("picture", [b"<html>signed link expired</html>", OUTPUT[: len(OUTPUT) // 2]])
def test_collect_a_download_that_is_not_a_picture_is_asked_again(picture):
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, completed_body()),
                   "GET " + RESULT_URL.split("?")[0]: answer(200, content=picture)})
    with pytest.raises(ProviderDispatchError) as err:
        collect(fake)
    assert err.value.dispatch_certainty == "may_have_dispatched"
    fake.routes[("GET", RESULT_URL.split("?")[0])] = answer(200, content=OUTPUT)
    finished = collect(fake)
    assert isinstance(finished, CollectFinished) and finished.output_bytes == OUTPUT


@pytest.mark.parametrize("model_id", ["m" * 200, "mango v4 <b>", "Mango\nV4", 7, ""])
def test_an_unusable_model_id_is_not_kept(model_id):
    finished = collect(Fake(**{f"GET {STATUS_URL}": answer(200, completed_body(model_id=model_id))}))
    assert finished.reported["model"] is None
    failed = collect(Fake(**{f"GET {STATUS_URL}": answer(200, failed_body(model_id=model_id))}))
    assert failed.reported["model"] is None


def test_collect_download_over_the_size_limit_is_not_a_failure():
    big = b"x" * (50 * 1024 * 1024 + 1)
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, completed_body()), "GET " + RESULT_URL.split("?")[0]: answer(200, content=big)})
    with pytest.raises(ProviderDispatchError):
        collect(fake)


def test_collect_a_result_url_that_is_not_https_is_not_followed():
    body = completed_body()
    body["result"]["url"] = "http://cdn.example/results/out.png"
    fake = Fake(**{f"GET {STATUS_URL}": answer(200, body)})
    with pytest.raises(ProviderDispatchError):
        collect(fake)
    assert len(fake.calls) == 1


@pytest.mark.parametrize("route", [
    answer(401, {"error": {"code": "invalid_api_key"}}),
    answer(402, {"error": {"code": "payment_required"}}),
    answer(404, {"error": {"code": "not_found"}}),
    answer(500, {"error": {"code": "internal"}}),
    httpx.ConnectError("down"),
    httpx.ReadTimeout("slow"),
    answer(200, content=b"<html>not json</html>"),
    answer(200, ["not", "an", "object"]),
    answer(200, accepted_body(status="teleporting")),
    answer(200, {"no": "status"}),
])
def test_collect_lookup_problems_are_raised_not_answered(route):
    fake = Fake(**{f"GET {STATUS_URL}": route})
    with pytest.raises(ProviderDispatchError):
        collect(fake)
    assert len(fake.calls) == 1


# --- secrecy ---------------------------------------------------------------------------------


def test_key_and_signed_addresses_never_leave_the_request(caplog, httpx_enabled):
    caplog.set_level(logging.DEBUG)
    seen: list[str] = []

    def keep(*values):
        seen.extend(repr(v) for v in values)

    photo = jpeg_bytes()

    def run(fake, **changes):
        try:
            submitted = submit(fake, reference_inputs=(photo,), **changes)
            keep(submitted.handle, submitted.metadata, submitted.request_id)
            for body in (completed_body(), failed_body(message=f"see {RESULT_URL} {UPLOAD_URL}"),
                         accepted_body(status="cancelled")):
                fake.routes[("GET", STATUS_URL)] = answer(200, body)
                result = collect(fake)
                keep(getattr(result, "reported", None), getattr(result, "said", None), getattr(result, "code", None))
        except ProviderDispatchError as exc:
            keep(str(exc), exc.diagnostics, exc.error_code)

    run(upload_fake([photo])[0])
    for status, body, _ in REFUSALS:
        run(upload_fake([photo], **{f"POST {BASE}/mango/generate": answer(status, body | {"error": body["error"] | {"message": f"{KEY} {UPLOAD_URL}"}})})[0])
    for route in (httpx.ReadTimeout(f"timeout for {UPLOAD_URL}"), httpx.ConnectError(f"cannot reach {RESULT_URL} {KEY}"),
                  answer(500, {"error": {"message": f"{KEY} {RESULT_URL}"}})):
        run(upload_fake([photo], **{f"POST {BASE}/mango/generate": route})[0])
    for route in (httpx.ConnectError(f"{UPLOAD_URL} {KEY}"), answer(403, text=f"{UPLOAD_URL} {KEY}")):
        run(Fake(**{f"POST {BASE}/uploads": answer(200, ticket(1)), "PUT https://storage.example/uploads/ref1.jpg": route}))
    run(Fake(**{f"POST {BASE}/uploads": httpx.ConnectError(f"{UPLOAD_URL} {KEY}")}))
    for route in (httpx.ConnectError(f"{RESULT_URL} {KEY}"), answer(503, text=f"{RESULT_URL} {KEY}")):
        fake = upload_fake([photo], **{"GET " + RESULT_URL.split("?")[0]: route})[0]
        fake.routes[("GET", STATUS_URL)] = answer(200, completed_body())
        with pytest.raises(ProviderDispatchError) as err:
            collect(fake)
        keep(str(err.value), err.value.diagnostics, err.value.error_code)

    text = "\n".join(seen + [record.getMessage() for record in caplog.records])
    assert seen, "nothing was collected"
    assert any(record.name == "httpx" for record in caplog.records), "httpx logged nothing: the log half proves nothing"
    for secret in SECRET_PARTS + ["X-Goog", "sig="]:
        assert secret not in text, secret


# --- the provider itself ---------------------------------------------------------------------


def test_mage_has_no_platform_key_and_waits_by_deferring():
    provider = MageProvider()
    assert provider.available() is False
    assert provider.deferred is True
    assert provider.single_wait_seconds == 0.0
    assert provider.total_wait_seconds == 1800.0
    assert provider.default_model == "mango-v4"
    assert (provider.name, provider.label, provider.supports_ref) == ("mage", "Mage", True)


# --- logging: only Mage's own private requests are withheld ----------------------------------


@pytest.fixture
def httpx_enabled(monkeypatch):
    """Alembic's fileConfig, run by earlier database tests, disables loggers that already exist."""
    monkeypatch.setattr(logging.getLogger("httpx"), "disabled", False)


def test_private_request_lines_are_withheld_but_api_lines_are_kept(caplog, httpx_enabled):
    caplog.set_level(logging.INFO, logger="httpx")
    photo = jpeg_bytes()
    fake, _ = upload_fake([photo])
    submit(fake, reference_inputs=(photo,))
    fake.routes[("GET", STATUS_URL)] = answer(200, completed_body())
    collect(fake)
    text = "\n".join(r.getMessage() for r in caplog.records if r.name == "httpx")
    assert f"{BASE}/mango/generate" in text
    assert f"{BASE}/uploads" in text
    assert STATUS_URL in text
    for private in ("storage.example", "cdn.example", "X-Goog-Signature"):
        assert private not in text


def test_mage_never_sets_a_logger_level(caplog, httpx_enabled):
    # No reload: the router holds a MageProvider, and a reload would swap the class under it.
    names = ("httpx", "httpcore", *mage_module.FILTERED_LOGGERS)
    before = {name: logging.getLogger(name).level for name in names}
    mage_module.install_log_filter()
    photo = jpeg_bytes()
    fake, _ = upload_fake([photo])
    submit(fake, reference_inputs=(photo,))
    fake.routes[("GET", STATUS_URL)] = answer(200, completed_body())
    collect(fake)
    assert {name: logging.getLogger(name).level for name in names} == before
    caplog.set_level(logging.INFO, logger="httpx")
    other = Fake(**{"GET https://other.example/path": answer(200, {})})
    asyncio.run(_plain_get(other))
    assert any("https://other.example/path" in r.getMessage() for r in caplog.records)


async def _plain_get(fake):
    async with httpx.AsyncClient(transport=httpx.MockTransport(fake)) as client:
        await client.get("https://other.example/path")


def test_the_log_filter_sits_on_every_emitting_logger_once():
    mage_module.install_log_filter()
    mage_module.install_log_filter()
    # httpcore logs through these child loggers; a filter on "httpcore" itself would never see their records.
    assert {"httpcore.connection", "httpcore.http11", "httpcore.http2", "httpcore.proxy"} <= set(
        mage_module.FILTERED_LOGGERS)
    for name in mage_module.FILTERED_LOGGERS:
        ours = [f for f in logging.getLogger(name).filters if isinstance(f, mage_module._WithholdPrivateRequests)]
        assert len(ours) == 1, name


def test_a_child_logger_record_is_withheld_during_a_private_request(caplog, monkeypatch):
    caplog.set_level(logging.DEBUG, logger="httpcore")
    child = logging.getLogger("httpcore.http11")
    monkeypatch.setattr(child, "disabled", False)   # Alembic's fileConfig may have disabled existing loggers
    with mage_module._private():
        child.debug("send_request_headers.started for storage.example")
    child.debug("send_request_headers.started for api")
    text = "\n".join(r.getMessage() for r in caplog.records if r.name == "httpcore.http11")
    assert "storage.example" not in text
    assert "for api" in text
