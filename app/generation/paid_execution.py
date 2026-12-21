"""Generation dispatch fence: prepare/commit, call, then persist/settle.

Used for the provider-selection UI's frozen prompt recipes, including its
controlled Mock. An ambiguous call is never automatically sent again.
"""
from __future__ import annotations
from app.marketing.blob_read import write_generated

import io
import asyncio
from contextlib import nullcontext
from decimal import Decimal

from PIL import Image
from sqlalchemy import select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import GenerationRunRecord, JobRecord, LibraryVersionRecord, WorkspaceRecord, new_id, utcnow
from app.entitlements.cost_models import ProviderCallAttemptRecord, ProviderCostLedgerEntryRecord, SpendReservationRecord
from app.entitlements.credential_protector import CredentialProtector, CredentialEncryptionContext, EncryptedEnvelope
from app.entitlements.quote_engine import CostQuoteEngine
from app.entitlements.reservation_book import ReservationBook
from app.entitlements.types import BillableCallSpec, ReservationPlan, GenerationReservationContext
from app.entitlements.usage import record_provider_call
from app.generation.models import GenerationRecipeSnapshotRecord, ProviderAttemptEventRecord, RunItemAssetVersionBindingRecord, RunItemRecord
from app.generation.provider_attempt import prepare_attempt, append_event
from app.generation.selection import authorize_paid, credential_binding, SelectionError
from app.generation.worker import _get_run_item, _transition_item, _persist_output, _sync_run_state_best_effort
from app.generation import deferred_call
from app.generation.deferred_call import StillWaiting
from app.platform.operations import get_operation, transition_operation, OperationState
from app.providers.adapter import ProviderCallRequest, ProviderDispatchError
from app.providers.deferred import CollectFailed, SubmittedCall
from app.providers.router import get_provider
from app.platform.runtime_role import WORKER_ROLE, runs_as


def reserve_run(session, ctx, run, items, job_ids, quote, confirmation_id):
    ref = authorize_paid(session, ctx)
    engine = CostQuoteEngine({run.provider: {run.model: Decimal(quote["unit_maximum"])}}, quote["pricing_version"])
    bundle = engine.bundle(
        [BillableCallSpec(i.id, run.provider, run.model, 1) for i in items],
        execution_mode="byok", budget_currency="USD",
    )
    ReservationBook().reserve(session, ctx, ReservationPlan(
        bundle, (), ref, run.creation_operation_id, job_ids,
        generation_contexts={item.id: GenerationReservationContext(
            item.id, confirmation_id, run.recipe_snapshot_id) for item in items},
    ))


def _settle(session, reservation, attempt_id, *, called: bool):
    if reservation.state in ("settled", "released"):
        return
    session.add(ProviderCostLedgerEntryRecord(
        id=new_id("le"), workspace_id=reservation.workspace_id,
        operation_id=reservation.operation_id, job_id=reservation.job_id,
        spend_reservation_id=reservation.id, run_item_id=reservation.run_item_id,
        provider_call_attempt_id=attempt_id,
        entry_type="estimated_settlement" if called else "release",
        direction="increase" if called else "decrease", execution_mode="byok",
        semantic_key_hash=f"generation:{reservation.id}:{'settle' if called else 'release'}",
        provider=reservation.provider, provider_amount=reservation.maximum_provider_amount,
        provider_currency="USD", budget_amount=reservation.maximum_budget_amount,
        budget_currency="USD", exchange_rate=Decimal("1"), exchange_rate_source="identity",
        created_at=utcnow(),
    ))
    reservation.state = "settled" if called else "released"
    reservation.outstanding_budget_amount = Decimal("0")
    reservation.updated_at = utcnow()
    if called:
        reservation.settled_at = utcnow()
    else:
        reservation.released_at = utcnow()


def mark_uncertain(session, ctx, item, run_id):
    """The paid call may have happened and its outcome is unknown: the item and its reservation end
    ``uncertain`` (nothing released, nothing sent again) and the Run and its Operation follow."""
    _transition_item(session, ctx, item, state="uncertain", error_summary="provider_outcome_unknown")
    reservation = session.scalar(select(SpendReservationRecord).where(
        SpendReservationRecord.workspace_id == ctx.workspace_id,
        SpendReservationRecord.run_item_id == item.id,
    ))
    if reservation and item.execution_mode == "byok":
        reservation.state = "uncertain"
    _sync_operation(session, ctx, run_id)


def _notify_first_batch(session, ctx, run):
    """Every exit of a selected-recipe image passes ``_sync_operation``: an ads-first first batch that
    admitted it takes its next step once all of its images are settled (#193)."""
    snapshot = session.get(GenerationRecipeSnapshotRecord, run.recipe_snapshot_id)
    intent = ((snapshot.canonical_json if snapshot else {}).get("selection") or {}).get("marketing_intent") or {}
    if intent.get("flow") != "ads_first":
        return
    from app.marketing.first_batch import notify
    states = ",".join(state for state in session.scalars(select(RunItemRecord.state).where(
        RunItemRecord.workspace_id == ctx.workspace_id, RunItemRecord.generation_run_id == run.id)
        .order_by(RunItemRecord.ordinal)).all())
    notify(session, ctx, project_id=intent.get("project_id"), event=f"run:{run.id}:{states}")


def _notify_auto_check(session, ctx, run):
    """The same exits for an image the user confirmed together with its check: once it is out, the Worker may
    admit that check (#381). A run without a check order costs one lookup."""
    from app.marketing.auto_checks import notify
    notify(session, ctx, run)


def _sync_operation(session, ctx, run_id):
    _sync_run_state_best_effort(session, ctx, run_id)
    session.expire_all()
    run = session.get(GenerationRunRecord, run_id)
    _notify_first_batch(session, ctx, run)
    _notify_auto_check(session, ctx, run)
    operation = get_operation(session, run.creation_operation_id)
    if operation.state in ("succeeded", "failed", "cancelled", "partially_succeeded"):
        return
    if run.status == "uncertain" and operation.state == "running":
        transition_operation(session, operation.id, OperationState.UNCERTAIN,
                             reason="provider outcome requires reconciliation", actor="worker")
    elif run.status in ("succeeded", "failed", "cancelled", "partially_succeeded"):
        transition_operation(session, operation.id, OperationState(run.status),
                             reason="generation items completed", actor="worker")


# Recorded on dispatch_started; an attempt without it was sent with the facts first (before #289).
PROMPT_LAYOUT = "product-facts-last-v1"


def dispatch_prompt(frozen, variant_index, provider=None):
    """The exact text the image model receives for one variation of a frozen recipe.

    Product facts are claim evidence, not ad copy (#289): sent as frozen, never translated, in a closing
    section after every instruction. A plan's confirmed ad language is the only copy exception the header names.
    A ``provider`` that renders a nearby canvas is told how the Worker fits it (``canvas_fit``, #268, #295)."""
    import json
    from . import canvas_fit
    parts = [frozen["prompt"]]
    if frozen.get("source_image"):
        parts.append("Reference image 1 is the original creative to edit. Any additional references are product photos for appearance fidelity. Apply the requested changes to the original creative.")
    if frozen.get("image_tool"):
        from .image_tools import instruction
        parts.append(instruction(frozen["image_tool"]))
    fitted = canvas_fit.plan(provider, frozen["format"].get("aspect_ratio"), frozen.get("image_tool"))
    if fitted:
        parts.append(canvas_fit.note(fitted))
    parts.append(f"Creative variation {variant_index + 1} of {frozen['format']['variants']}.")
    language = (frozen.get("marketing_intent") or {}).get("ad_language")
    header = ("Product facts (claim evidence only, not ad copy): never render their words, labels or language as image text, "
              f"except the quoted ad copy in {language} above." if language else
              "Product facts (claim evidence only, not ad copy): never render their words or labels as image text.")
    return ("\n".join(part for part in parts if part) + "\n\n" + header + "\n"
            + json.dumps(frozen["product"]["content"], ensure_ascii=False))


def _prepare(session, ctx, job_id, item_id, *, provider=None):
    item = _get_run_item(session, ctx, item_id)
    run = session.get(GenerationRunRecord, item.generation_run_id)
    snapshot = session.get(GenerationRecipeSnapshotRecord, run.recipe_snapshot_id)
    if item.state == "running":
        # The platform accepted this call and is still working on it (#364): look it up again, never resend.
        accepted = deferred_call.accepted_call(session, ctx, item.id)
        if accepted is not None:
            recipe = snapshot.canonical_json
            platform = provider or get_provider(recipe["provider"])
            if getattr(platform, "deferred", False) is True:
                # Past the total wait one last lookup decides; only no answer is uncertain (R19).
                return {"resume": accepted, "final_lookup": deferred_call.past_total_wait(accepted, platform),
                        "attempt_id": accepted.attempt_id, "reservation_id": accepted.reservation_id,
                        "run_id": run.id, "recipe": recipe, "item_revision": item.revision,
                        "credential_scope": deferred_call.credential_scope(session, ctx, recipe["provider"], item.execution_mode,
                                                                         item_id=item.id),
                        "prompt": dispatch_prompt(recipe["selection"], item.variant_index, recipe["provider"])}
        # An earlier process crossed the committed fence and disappeared.
        # A new lease must never cause a second paid dispatch.
        mark_uncertain(session, ctx, item, run.id)
        return None
    if item.state not in ("pending", "queued"):
        return None
    recipe = snapshot.canonical_json
    frozen = recipe["selection"]
    if run.status != "cancelled":
        # A platform that takes only so many images at once (#366): past that this image stays queued, with nothing
        # started for it. The count and, below, this image turning ``running`` share one transaction and one lock.
        deferred_call.wait_for_slot(session, ctx, recipe["provider"], provider or get_provider(recipe["provider"]),
                                    lock=True)
    reservation = session.scalar(select(SpendReservationRecord).where(
        SpendReservationRecord.workspace_id == ctx.workspace_id,
        SpendReservationRecord.run_item_id == item.id,
    ))
    credential_scope = nullcontext(None)
    credential_id = None
    try:
        workspace = session.get(WorkspaceRecord, ctx.workspace_id)
        if not workspace or workspace.lifecycle != "active" or workspace.authorization_epoch != ctx.authorization_epoch:
            raise SelectionError("authorization_changed", "工作区授权已变化。")
        if item.source_asset_version_id and not frozen.get("source_image"):
            raise SelectionError("edit_source_unavailable", "旧修改任务没有冻结原图，请重新准备修改。")
        if frozen.get("source_image"):
            from .image_inputs import check_source
            check_source(session, ctx, frozen["source_image"], frozen["product"]["id"], item.execution_mode)
        if run.status == "cancelled":
            _transition_item(session, ctx, item, state="cancelled")
            if reservation and item.execution_mode == "byok":
                _settle(session, reservation, None, called=False)
            return None
        # Budget was reserved at submission. Check dependency/credential
        # validity without double-counting this Run's reserved exposure.
        from app.marketing.product_references import assert_current
        assert_current(session, ctx, frozen.get("product_references", []))
        if frozen.get("brand_logo"):
            from .selection import _assert_brand_logo
            _assert_brand_logo(session, ctx, frozen["brand_logo"])
        from .selection import product_input
        product_input(session, ctx, frozen["product"]["id"])
        intent = frozen.get("marketing_intent")
        if intent and intent.get("flow") == "ads_first":
            from app.marketing.ideas import check_intent
            check_intent(session, ctx, intent, frozen.get("product_references", []))
        elif intent:
            from app.marketing.service import get_project
            project = get_project(session, ctx, intent["project_id"])
            if project.state != "plan_confirmed" or project.revision != intent["plan_revision"]:
                raise SelectionError("marketing_plan_changed", "测试方案已变化，请重新准备修改。")
        feedback = frozen.get("marketing_feedback")
        # An ads-first correction has no round (#200): its intent was checked against the ideas above.
        if feedback and feedback.get("round_id"):
            from app.marketing.workflow import get_round, scoped, Handoff
            row = get_round(session, ctx, feedback["round_id"])
            if row.state != "reviewing" or scoped(session, ctx, Handoff, round_id=row.id):
                raise SelectionError("feedback_round_frozen", "本轮已冻结，不能继续修改素材。")
        if frozen.get("image_tool"):
            from .image_tools import validate_tool
            validate_tool(frozen["image_tool"], recipe["provider"], recipe["model"])
        version_id = frozen["product"].get("version_id")
        if version_id:
            version = session.scalar(select(LibraryVersionRecord).where(
                LibraryVersionRecord.workspace_id == ctx.workspace_id, LibraryVersionRecord.id == version_id,
            ))
            if not version or version.state == "withdrawn" or version.eligibility == "blocked":
                raise SelectionError("product_unavailable", "冻结的产品版本已不可用。")
        if item.execution_mode == "byok":
            authorize_paid(session, ctx)
            binding = credential_binding(session, ctx, recipe["provider"], include_secret=True)
            if not binding:
                raise SelectionError("credential_required", "供应商凭据已不可用。")
            if not reservation or reservation.state != "reserved":
                raise SelectionError("reservation_required", "生成成本预留已不可用。")
            cred = binding[1]
            credential_id = cred.id
            envelope = EncryptedEnvelope(cred.encrypted_secret, cred.encrypted_data_key, cred.nonce,
                                         cred.encryption_key_id, cred.encryption_algorithm, cred.aad_schema_version)
            enc_ctx = CredentialEncryptionContext(ctx.workspace_id, cred.id, cred.credential_key,
                                                  cred.provider, cred.version_no, cred.aad_schema_version)
            credential_scope = CredentialProtector.local_only().open(envelope, enc_ctx)
        else:
            # Existing ProviderAttempt schema requires a zero reservation
            # identity even for controlled Mock (it has no payable ledger).
            from .worker import _get_or_create_reservation_id
            reservation_id = _get_or_create_reservation_id(session, ctx, item, run.creation_operation_id, job_id)
            reservation = session.get(SpendReservationRecord, reservation_id)
    except Exception as exc:
        code = exc.code if isinstance(exc, SelectionError) else "credential_unavailable"
        _transition_item(session, ctx, item, state="failed", error_summary=code)
        if reservation and item.execution_mode == "byok":
            _settle(session, reservation, None, called=False)
        _sync_operation(session, ctx, run.id)
        return None
    attempt = prepare_attempt(
        session, workspace_id=ctx.workspace_id, operation_id=run.creation_operation_id,
        job_id=job_id, spend_reservation_id=reservation.id, run_item_id=item.id,
        step_kind="generation", call_semantic_key_hash=item.id, attempt_no=0,
        execution_mode=item.execution_mode, provider=recipe["provider"], model=recipe["model"],
        provider_idempotency_key=item.id, credential_version_id=credential_id,
        request_fingerprint_hash=item.semantic_fingerprint,
        chargeability="charged" if item.execution_mode == "byok" else "legacy_reserved",
    )
    _transition_item(session, ctx, item, state="running")
    from . import canvas_fit
    fitted = canvas_fit.plan(recipe["provider"], frozen["format"].get("aspect_ratio"), frozen.get("image_tool"))
    append_event(session, workspace_id=ctx.workspace_id, provider_call_attempt_id=attempt.id,
                 event_type="dispatch_started", payload={"provider": recipe["provider"], "model": recipe["model"],
                                                         "prompt_layout": PROMPT_LAYOUT,
                                                         **({"canvas_fit": canvas_fit.POLICY} if fitted else {})},
                 executor="worker")
    prompt = dispatch_prompt(frozen, item.variant_index, recipe["provider"])
    return {"attempt_id": attempt.id, "run_id": run.id, "recipe": recipe, "item_revision": item.revision,
            "credential_scope": credential_scope, "prompt": prompt, "reservation_id": reservation.id}


@runs_as(WORKER_ROLE)
def record_execution_failure(ctx, job_id, item_id):
    """Close pre-dispatch failures; preserve exposure after a committed fence.

    Also repairs a failed Job whose transaction rolled back before the fence.
    This function never dispatches a provider or retries a Job.
    """
    if not ctx.is_system:
        raise SelectionError("worker_required", "Only the Worker can settle an execution failure.")
    with tenant_session(ctx) as session:
        item = _get_run_item(session, ctx, item_id)
        job = session.get(JobRecord, job_id)
        if not job or job.workspace_id != ctx.workspace_id or job.resource_id != item.id or job.type != "generation.run_item":
            raise SelectionError("job_mismatch", "The Job does not own this generation item.")
        if item.state not in ("pending", "queued", "running"):
            return
        attempts = session.scalars(select(ProviderCallAttemptRecord).where(
            ProviderCallAttemptRecord.workspace_id == ctx.workspace_id,
            ProviderCallAttemptRecord.run_item_id == item.id)).all()
        reservations = session.scalars(select(SpendReservationRecord).where(
            SpendReservationRecord.workspace_id == ctx.workspace_id,
            SpendReservationRecord.run_item_id == item.id,
            SpendReservationRecord.job_id == job.id)).all()
        before_dispatch = item.state in ("pending", "queued") and not attempts
        _transition_item(session, ctx, item,
            state="failed" if before_dispatch else "uncertain",
            error_summary="generation_preparation_failed" if before_dispatch else "provider_outcome_unknown")
        for reservation in reservations:
            if reservation.state == "reserved":
                if before_dispatch:
                    _settle(session, reservation, None, called=False)
                else:
                    reservation.state = "uncertain"
        _sync_operation(session, ctx, item.generation_run_id)


def _check_reference_delivery(references, recipe, metadata):
    """A paid call must prove it carried exactly the product photos that were read and hash-checked."""
    if references and recipe["execution_mode"] == "byok":
        from app.providers.base import reference_delivery_metadata
        if any(metadata.get(k) != v for k, v in reference_delivery_metadata(references).items()):
            raise ValueError("provider_reference_delivery_unverified")


def _wait_for_slot(ctx, item_id, adapter) -> None:
    """Leave an image that has not started in the queue while its platform is full (``WaitingForSlot``, #366).

    Looked at before any photo is read; ``_prepare`` decides again under the lock."""
    with tenant_session(ctx) as session:
        item = _get_run_item(session, ctx, item_id)
        if item.state not in ("pending", "queued"):
            return
        run = session.get(GenerationRunRecord, item.generation_run_id)
        if run.status == "cancelled":
            return
        provider = session.get(GenerationRecipeSnapshotRecord, run.recipe_snapshot_id).canonical_json.get("provider")
        try:
            platform = adapter or get_provider(provider)
        except KeyError:
            return
        deferred_call.wait_for_slot(session, ctx, provider, platform)


@runs_as(WORKER_ROLE)
async def execute_run_item(ctx, job_id, item_id, blob_store, *, adapter=None):
    _wait_for_slot(ctx, item_id, adapter)
    # Read and hash-check product photos before committing the paid-call fence.
    references = []
    edit_mask = None
    source_content = None
    tool_spec = None
    try:
        with tenant_session(ctx) as session:
            item = _get_run_item(session, ctx, item_id)
            run = session.get(GenerationRunRecord, item.generation_run_id)
            snap = session.get(GenerationRecipeSnapshotRecord, run.recipe_snapshot_id)
            frozen = snap.canonical_json.get("selection", {})
            source = frozen.get("source_image")
            tool_spec = frozen.get("image_tool")
            frozen_refs = frozen.get("product_references", [])
            # The brand logo travels last, after product photos, as the brief states.
            brand_logo = frozen.get("brand_logo")
            if item.state not in ("pending", "queued"):
                frozen_refs = []
                source = None
                brand_logo = None
        from app.marketing.blob_read import read_committed
        from app.platform.blob_store import CommittedBlobRef
        import hashlib
        if source:
            from .image_inputs import read_source
            source_content = await read_source(blob_store, source)
            if tool_spec:
                from .image_tools import prepare_input, validate_tool
                validate_tool(tool_spec, snap.canonical_json["provider"], snap.canonical_json["model"])
                prepared_source, edit_mask = await asyncio.to_thread(prepare_input, source_content, tool_spec)
                references.append(prepared_source)
            else:
                references.append(source_content)
        for ref in frozen_refs:
            content = await read_committed(blob_store, CommittedBlobRef(**ref["blob"]), 20 * 1024 * 1024)
            if hashlib.sha256(content).hexdigest() != ref["content_sha256"]:
                raise ValueError("product_reference_hash_changed")
            references.append(content)
        if brand_logo:
            content = await read_committed(blob_store, CommittedBlobRef(**brand_logo["blob"]), 20 * 1024 * 1024)
            if hashlib.sha256(content).hexdigest() != brand_logo["content_sha256"]:
                raise ValueError("brand_logo_hash_changed")
            references.append(content)
    except Exception:
        record_execution_failure(ctx, job_id, item_id)
        raise
    with tenant_session(ctx) as session:
        prepared = _prepare(session, ctx, job_id, item_id, provider=adapter)
    if prepared is None:
        return
    recipe = prepared["recipe"]
    fmt = recipe["selection"]["format"]
    provider = adapter or get_provider(recipe["provider"])
    # ``is True``: a test double answers any attribute with a truthy mock.
    deferred = getattr(provider, "deferred", False) is True
    result = None
    waited = {}
    try:
        with prepared["credential_scope"] as credential:
            request = ProviderCallRequest(
                prompt=prepared["prompt"], reference_inputs=tuple(references), aspect_ratio=fmt["aspect_ratio"],
                image_size=fmt["image_size"], model=recipe["model"], idempotency_key=item_id, credential=credential,
                edit_operation=tool_spec["kind"] if tool_spec else None, edit_mask=edit_mask,
            )
            if deferred:
                # Submitted once; the request id is committed before any wait, so it is only ever looked up again.
                accepted = prepared.get("resume")
                if accepted is None:
                    submitted = await provider.submit(request)
                    if not (isinstance(submitted, SubmittedCall) and isinstance(submitted.request_id, str)
                            and submitted.request_id.strip()):
                        # Submitted, but nothing to look it up by: the same as a lost answer, never sent again.
                        raise ProviderDispatchError(dispatch_certainty="may_have_dispatched",
                                                    message="submitted_without_request_id")
                    with tenant_session(ctx) as session:
                        deferred_call.record_acceptance(session, ctx, attempt_id=prepared["attempt_id"], submitted=submitted)
                        accepted = deferred_call.accepted_call(session, ctx, item_id)
                    # Checked once, after the request id is kept: a resumed run no longer has the references.
                    _check_reference_delivery(references, recipe, submitted.metadata)
                try:
                    finished = await deferred_call.collect(provider, accepted, credential,
                                                           final=prepared.get("final_lookup", False))
                except deferred_call.OutOfTime:
                    # Past the total wait and still no answer: uncertain, nothing released.
                    with tenant_session(ctx) as session:
                        item = deferred_call.still_current(session, ctx, item_id, prepared["item_revision"])
                        if item is not None:
                            mark_uncertain(session, ctx, item, prepared["run_id"])
                    return
                if isinstance(finished, CollectFailed):
                    # The platform answered that it failed: terminal, settled by what it says it charged.
                    with tenant_session(ctx) as session:
                        deferred_call.record_platform_failure(session, ctx, finished, job_id=job_id, item_id=item_id,
                                                              prepared=prepared, accepted=accepted)
                    return
                waited = {"waited_seconds": deferred_call.waited_seconds(accepted),
                          **deferred_call.reported_facts(finished.reported)}
                result = deferred_call.as_result(accepted.request_id, accepted.metadata,
                                                 accepted.idempotency_key_accepted, finished)
                with tenant_session(ctx) as session:
                    if deferred_call.record_reported_charge(session, ctx, attempt_id=prepared["attempt_id"],
                                                            reported=finished.reported):
                        deferred_call.alert_if_above_maximum(
                            session, ctx, job_id=job_id, item_id=item_id, reservation_id=prepared["reservation_id"],
                            provider=recipe["provider"], model=recipe["model"], reported=finished.reported)
            else:
                result = await provider.execute(request)
        _check_reference_delivery(references, recipe, result.metadata)
        tool_evidence = fit_evidence = None
        if tool_spec:
            from .image_tools import delivery_metadata, finish
            if recipe["execution_mode"] == "byok" and any(result.metadata.get(k) != v for k, v in delivery_metadata(tool_spec["kind"], edit_mask).items()):
                raise ValueError("provider_image_tool_delivery_unverified")
            content, tool_evidence = await asyncio.to_thread(finish, source_content, result.output_bytes, tool_spec)
            tool_evidence["delivery"] = delivery_metadata(tool_spec["kind"], edit_mask)
        else:
            content = result.output_bytes
            # GPT-Image renders 4:5 as 2:3; pad all of it to the 4:5 the user chose (#268, #295).
            from . import canvas_fit
            fitted = (canvas_fit.plan(recipe["provider"], fmt["aspect_ratio"])
                      or canvas_fit.plan_for_output(recipe["provider"], fmt["aspect_ratio"], content))
            if fitted:
                content, fit_evidence = canvas_fit.fit(content, fitted)
        with Image.open(io.BytesIO(content)) as image:
            image.verify()
            mime = Image.MIME[image.format]
        if mime not in ("image/png", "image/jpeg", "image/webp"):
            raise ValueError("unsupported provider output")
        extension = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[mime]
        key = f"committed/{ctx.workspace_id}/generation/{prepared['attempt_id']}.{extension}"
        blob = await write_generated(blob_store, key, content, mime)
    except StillWaiting:
        # Accepted and not finished yet: the item stays running and its reservation reserved.
        raise
    except Exception as exc:
        certain_no_call = isinstance(exc, ProviderDispatchError) and exc.dispatch_certainty == "not_dispatched"
        from .image_tools import ImageToolOutputError
        invalid_tool_output = isinstance(exc, ImageToolOutputError)
        with tenant_session(ctx) as session:
            if deferred and deferred_call.still_current(session, ctx, item_id, prepared["item_revision"]) is None:
                return  # another run of this Job already recorded the outcome; this one changes nothing
            item = _get_run_item(session, ctx, item_id)
            reservation = session.get(SpendReservationRecord, prepared["reservation_id"])
            # If output arrived but storage failed, charge is known; the
            # output needs reconciliation, never another provider call.
            uncertain = not certain_no_call and not invalid_tool_output and recipe["execution_mode"] == "byok"
            failure_code = "provider_outcome_unknown" if uncertain else "image_tool_output_invalid" if invalid_tool_output else "provider_rejected"
            # The provider's own facts about the refusal (#309): its status, code and type as evidence, its
            # request id on the event, so a refusal can be looked up with the provider.
            diagnostics = dict(getattr(exc, "diagnostics", None) or {})
            provider_request_id = diagnostics.pop("request_id", "")
            append_event(session, workspace_id=ctx.workspace_id,
                         provider_call_attempt_id=prepared["attempt_id"], event_type="failure_classified",
                         payload={"classification": "uncertain" if uncertain else "terminal",
                                  "code": failure_code, **({"provider": diagnostics} if diagnostics else {})},
                         executor="worker", request_id=provider_request_id)
            # The summary leads with the code the interface renders; a refusal the provider classified
            # (``credential_rejected`` for a key refused for images, ...) follows it as the diagnostic, so
            # the ads-first first batch can say why its images failed (#204) while every page that renders
            # the leading code reads exactly as before. The provider's own code, when it says more than the
            # classification, comes last (``provider_rejected: openai_400: invalid_value``, #309).
            provider_code = exc.error_code if certain_no_call and getattr(exc, "error_code", None) else None
            summary = f"{failure_code}: {provider_code}" if provider_code else failure_code
            said = diagnostics.get("error_code") or diagnostics.get("error_type")
            if provider_code and said and said != provider_code:
                summary = f"{summary}: {said}"
            _transition_item(session, ctx, item, state="uncertain" if uncertain else "failed",
                             error_summary=summary[:1000])
            if recipe["execution_mode"] == "byok":
                if result is not None:
                    _settle(session, reservation, prepared["attempt_id"], called=True)
                elif certain_no_call:
                    _settle(session, reservation, prepared["attempt_id"], called=False)
                else:
                    reservation.state = "uncertain"
            if result is not None:
                # The provider answered and only its output is unusable (or
                # could not be stored): the call happened. Without a result
                # the call either never left or has an unknown outcome.
                attempt = session.get(ProviderCallAttemptRecord, prepared["attempt_id"])
                record_provider_call(session, ctx, attempt, occurred_at=utcnow())
            _sync_operation(session, ctx, prepared["run_id"])
        return
    # The board/gallery derivative is best effort: a failure is logged and leaves the version on its original.
    from .thumbnails import commit_thumbnail_best_effort
    thumbnail = await commit_thumbnail_best_effort(blob_store, ctx.workspace_id, content,
        log_context={"run_item_id": item_id, "object_key": blob.committed_key})
    with tenant_session(ctx) as session:
        if deferred:
            # Another run of this Job stored the picture first: this copy is discarded and settles nothing.
            item = deferred_call.still_current(session, ctx, item_id, prepared["item_revision"])
            if item is None:
                return
        else:
            item = _get_run_item(session, ctx, item_id)
        attempt = session.get(ProviderCallAttemptRecord, prepared["attempt_id"])
        import hashlib
        output = {"object_key": blob.committed_key, "storage_version": blob.storage_version_id,
                  "content_sha256": hashlib.sha256(content).hexdigest(), "byte_size": len(content), "mime_type": mime}
        if fit_evidence:
            output["canvas_fit"] = fit_evidence
        if tool_evidence:
            output["image_tool"] = tool_evidence
            from math import gcd
            divisor = gcd(tool_evidence["width"], tool_evidence["height"])
            output["aspect_ratio"] = f"{tool_evidence['width'] // divisor}:{tool_evidence['height'] // divisor}"
        append_event(session, workspace_id=ctx.workspace_id, provider_call_attempt_id=attempt.id,
                     event_type="response_received", payload={**output, "provider_request_id": result.provider_request_id,
                              "reference_delivery": {k: result.metadata[k] for k in ("reference_delivery_policy", "reference_input_sha256") if k in result.metadata},
                              **waited},
                     executor="worker")
        from app.adapters.persistence.models import AssetRecord, AssetVersionRecord
        source = session.get(AssetVersionRecord, item.source_asset_version_id) if item.source_asset_version_id else None
        if source:
            session.scalar(select(AssetRecord).where(AssetRecord.workspace_id == ctx.workspace_id,
                AssetRecord.id == source.asset_id).with_for_update())
        existing = session.scalar(select(AssetVersionRecord).where(
            AssetVersionRecord.workspace_id == ctx.workspace_id, AssetVersionRecord.asset_id == source.asset_id,
            AssetVersionRecord.content_sha256 == output["content_sha256"])) if source else None
        if existing:
            version = existing
            asset = session.get(AssetRecord, version.asset_id)
            _transition_item(session, ctx, item, state="succeeded")
        else:
            asset, version = _persist_output(session, ctx, item, attempt, output, committed_blob_ref=blob, committed_thumbnail=thumbnail)
        if not existing and recipe["selection"].get("product_references"):
            version.reference_sources_json = {"policy": "marketing-product-photos-v1",
                "reference_actor_id": recipe["selection"].get("reference_actor_id"),
                "sent_to_provider": item.execution_mode == "byok",
                "delivery": {k: result.metadata[k] for k in ("reference_delivery_policy", "reference_input_sha256") if k in result.metadata},
                "references": [{k: ref[k] for k in ("reference_version_id", "content_sha256", "content_hash", "source", "attestation")}
                    for ref in recipe["selection"]["product_references"]]}
        if not item.source_asset_version_id:
            asset.prompt = prepared["prompt"]
        session.add(RunItemAssetVersionBindingRecord(id=new_id("riavb"), workspace_id=ctx.workspace_id,
                    run_item_id=item.id, asset_version_id=version.id, kind="reused" if existing else "produced",
                    producing_provider_attempt_id=attempt.id, created_at=utcnow()))
        session.flush()
        # Validate the actual file before recording deterministic format QC.
        # Human quality review remains pending on this new AssetVersion.
        from .qc import run_qc
        if not existing:
            run_qc(session, ctx, version.id, item.id)
        if recipe["execution_mode"] == "byok":
            reservation = session.get(SpendReservationRecord, prepared["reservation_id"])
            _settle(session, reservation, attempt.id, called=True)
        # Counted for the Controlled Mock too, in its own ``mock`` bucket.
        record_provider_call(session, ctx, attempt, occurred_at=utcnow())
        _sync_operation(session, ctx, prepared["run_id"])


def asset_blob_ref(session, ctx, version_id, *, version=None, storage_versions=None):
    from app.adapters.persistence.models import AssetVersionRecord
    from app.platform.blob_store import CommittedBlobRef
    from .run_queries import GenerationResourceNotFoundError
    if version is None:
        version = session.scalar(select(AssetVersionRecord).where(
            AssetVersionRecord.workspace_id == ctx.workspace_id, AssetVersionRecord.id == version_id,
        ))
    if not version or version.id != version_id or version.workspace_id != ctx.workspace_id:
        raise GenerationResourceNotFoundError("asset_version", version_id, code="asset_version_not_found")
    if version.committed_object_key and version.committed_storage_version_id:
        import base64
        return CommittedBlobRef(version.committed_object_key, version.committed_storage_version_id,
            version.byte_size, base64.b64encode(bytes.fromhex(version.content_sha256)).decode(), version.mime_type)
    if storage_versions is None:
        event = session.scalar(select(ProviderAttemptEventRecord).where(
            ProviderAttemptEventRecord.workspace_id == ctx.workspace_id,
            ProviderAttemptEventRecord.provider_call_attempt_id == version.provider_attempt_id,
            ProviderAttemptEventRecord.event_type == "response_received",
        ))
        storage_version = (event.payload_json if event else {}).get("storage_version")
    else:
        storage_version = storage_versions.get(version.provider_attempt_id)
    if not storage_version:
        raise SelectionError("output_unavailable", "该历史素材暂无可下载文件。")
    return CommittedBlobRef(version.object_key, storage_version, version.byte_size, "", version.mime_type)


def asset_blob_refs(session, ctx, versions):
    """Batch legacy storage receipts while preserving per-version failures."""
    from dataclasses import asdict
    attempts = [v.provider_attempt_id for v in versions if not (v.committed_object_key and v.committed_storage_version_id)]
    storage = {}
    if attempts:
        for event in session.scalars(select(ProviderAttemptEventRecord).where(
            ProviderAttemptEventRecord.workspace_id == ctx.workspace_id,
            ProviderAttemptEventRecord.provider_call_attempt_id.in_(attempts),
            ProviderAttemptEventRecord.event_type == 'response_received')).all():
            storage.setdefault(event.provider_call_attempt_id, event.payload_json.get('storage_version'))
    refs = {}
    for version in versions:
        try:
            refs[version.id] = asdict(asset_blob_ref(session, ctx, version.id, version=version, storage_versions=storage))
        except SelectionError:
            refs[version.id] = None
    return refs
