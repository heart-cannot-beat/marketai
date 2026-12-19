"""The ads-first first batch (#193, ADR 0018; design doc §5.1, §5.2, §8): one start, one confirmed maximum.

"Start" reads the product, drafts the understanding, drafts the ideas, makes their images and checks
each image (#197) without another click. The user confirms one number, the start button's maximum: the maxima of the steps plus
two extra planning calls, one kept for drafting the ideas again when the application refuses the first draft
(maintainer decision on #193) and one for drafting the understanding again when it refuses its facts
(maintainer decision on #267). Every step is still an ordinary record -- the product intake, the
planning calls, one generation run per ad, one single-image check per image -- reserved and settled on
its own. The checks are admitted by the advance in the Worker too (maintainer decision on #197; the cost
contract §11 lists the steps).

``advance`` is the whole state machine. It looks at the current step and, when that step has finished,
admits the next one; otherwise it does nothing, so it may run any number of times. Before admitting a
paid step it checks that the maxima reserved so far plus this step's stay within the confirmed number.
The Worker runs it as the ``marketing.first_batch`` Job, which every step's success and failure exit
queues through ``notify``; ``resume`` runs it in the request after the user acted on a stop.

The batch stops and waits for the user (``needs_attention``) when the page lists several models, when
the ideas have fewer than 2 claims (no images then), when the next step would pass the confirmed number,
when the ideas were refused twice, when a step failed (the understanding's facts refused twice among them),
or while a call's outcome is uncertain (an uncertain call is never sent again on its own). It also stops
when the advance itself kept failing (``fault``, #269): an error of ours, not of a step, so continuing from
it confirms no higher number. A page that cannot be read ends the batch (``failed``): the remedy is to
start again with pasted text or screenshots.
"""
from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from sqlalchemy import select

from app import config
from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AssetVersionRecord, ProductIntakeRecord, ProductRecord, new_id, utcnow
from app.generation.models import RunItemRecord
from app.generation.selection import SelectionError
from app.platform.audit import append_event
from app.platform.jobs import enqueue_in_session
from app.platform.operations import OperationResultRef, OperationState, create_operation, transition_operation
from app.platform.runtime_role import WORKER_ROLE, runs_as
from . import ideas, service
from .models import MarketingFirstBatchRecord, MarketingProjectRecord

JOB_TYPE = "marketing.first_batch"
RESOURCE_TYPE = "marketing_first_batch"
ACTIVE = ("reading", "understanding", "ideas", "generating", "checking")
ENDED = ("done", "failed")
#: Images the price is quoted for: 3 claims x 2 ways of telling x 1 ad (``ideas.FIRST_BATCH``). Ideas
#: with 2 claims make 4, which the same confirmation covers.
ADS = 6
#: The extra planning call the confirmed total keeps for drafting the ideas again once (#193).
IDEAS_RETRIES = 1
#: The extra planning call it keeps for drafting the understanding again once when its facts are refused (#267).
UNDERSTANDING_RETRIES = 1
#: The first batch's images: one per way of telling, portrait for the feed (design doc §12 leaves it to us).
IMAGE_FORMAT = {"aspect_ratio": "4:5", "image_size": "1K", "variants": 1}
SOURCE_LIMIT = 16000
QUOTE_VERSION = "first-batch-v2"  # v2: the understanding's retry (#267)
#: Run item states of an image still being made.
IMAGE_IN_FLIGHT = ("pending", "queued", "running", "qc_pending", "paused")
#: Stops the user can continue from; the others end the batch or wait for a reconciliation.
RESUMABLE = ("several_models", "too_few_claims", "over_budget", "ideas_refused", "step_failed", "fault")
#: A failed image whose own text broke its supplier's rule about text: Mage reads "@name" as one of its accounts
#: and refuses the image before anything is sent (#365). Made again the same way it is refused again, and a
#: batch never changes supplier, so the batch neither stops for it nor makes it again: the user makes it again
#: from the ideas page with another supplier (#366; design §5.9).
REDO_ELSEWHERE = ("mage_handle_in_prompt",)


def money(value: Decimal) -> str:
    value = Decimal(value)
    return "0" if value == 0 else format(value.normalize(), "f")


def _reading_maximum() -> Decimal:
    """The product intake's maximum, as ``create_intake`` reserves it for a BYOK reading."""
    from app.products import intake_extraction as extraction
    from app.providers.llm_chat import quote_llm_chat
    from app.providers.llm_registry import model_spec
    return quote_llm_chat(execution_mode="byok", max_output_tokens=extraction.MAX_OUTPUT_TOKENS,
                          input_tokens=extraction.input_token_budget(model_spec("openai", None))).amount


def image_choice(mode: str, provider: str | None = None, model: str | None = None) -> dict:
    """Who makes a batch's images: the supplier and model the start named (#366), otherwise the default.

    The default is the example supplier in the example mode and the deployment's OpenAI image model otherwise
    (its 1K price must be in MARKETAI_GENERATION_MAX_COSTS_JSON). A supplier named without a model gets its own
    default model. Nothing is checked here: ``_image_quote`` says whether the choice can start."""
    from app.generation.selection import PROVIDERS
    from app.providers.router import get_provider
    provider = provider or ("mock" if mode == "mock" else "openai")
    if model is None:
        if provider == "openai":
            model = config.OPENAI_IMAGE_MODEL
        else:
            model = get_provider(provider).default_model if provider in PROVIDERS else ""
    return {"provider": provider, "model": model, "format": dict(IMAGE_FORMAT)}


def _offered(image: dict) -> bool:
    from app.providers.router import get_provider
    return image["model"] in get_provider(image["provider"]).models


def _image_quote(session, ctx, image: dict, mode: str) -> tuple[Decimal, str | None]:
    """One image's maximum with this choice, and what keeps the choice from starting a batch (or ``None``) (#366).

    A supplier that is not one of ours, or the example supplier outside the example mode (and the reverse):
    ``provider_unavailable``. A model it does not have: ``model_unavailable``. No price on this deployment:
    ``price_unavailable``. A supplier other than OpenAI whose key this Workspace has not bound:
    ``image_key_required`` -- read in this Workspace only, so another Workspace's key never counts. OpenAI's own
    key is the batch's first requirement (``openai_key_required``), asked before this."""
    from app.generation.credential_binding import resolve_generation_credential
    from app.generation.selection import PROVIDERS
    provider = image["provider"]
    if provider not in PROVIDERS or (provider == "mock") != (mode == "mock"):
        return Decimal("0"), "provider_unavailable"
    try:
        unit = image_unit(image)
    except SelectionError as exc:
        return Decimal("0"), exc.code
    if provider not in ("openai", "mock") and not resolve_generation_credential(session, ctx, provider).get("active"):
        return unit, "image_key_required"
    return unit, None


def image_unit(image: dict) -> Decimal:
    """One image's maximum; ``SelectionError`` when the deployment has no price for it."""
    from app.generation.selection import maximum_unit_cost
    if not _offered(image):
        raise SelectionError("model_unavailable", "该供应商不支持所选模型。")
    return maximum_unit_cost(image["provider"], image["model"], image["format"]["image_size"]) * image["format"]["variants"]


def _next_image(batch) -> dict:
    """What the batch's next images are made with: what it started with, while the deployment still offers that
    model. A model the provider shut down since can never make an image again (OpenAI's gpt-image-1.5 on 2026-12-01,
    #311), so the rest are made with the deployment's current choice, at its own price, within what the user
    confirmed like any step."""
    image = (batch.progress_json or {})["image"]
    return image if _offered(image) else _in_place_of(batch.execution_mode, image)


def _in_place_of(mode: str, image: dict) -> dict:
    """The choice that takes the place of one whose model its supplier no longer offers (#311): the deployment's
    current choice for OpenAI and the example supplier, as before; for another supplier its own default model
    (#366), so a batch -- and a test's later rounds -- never moves to another supplier on its own."""
    from app.generation.selection import PROVIDERS
    provider = image.get("provider")
    return image_choice(mode, provider if provider in PROVIDERS and provider not in ("openai", "mock") else None)


def project_image(session, ctx, project_id: str | None, mode: str) -> dict:
    """Who makes the images added to a project after its first batch, for a test's later rounds (#366): whoever
    made the first batch, so the pictures a test compares come from one supplier and model.

    The example mode has its own supplier, and a project without a first batch gets the default. A first batch
    whose model its supplier no longer offers is followed the way the batch's own next images are
    (``_next_image``): the deployment's default for OpenAI, the supplier's own default model otherwise. A
    supplier whose key or price is gone since is still the answer: the quote says what is missing rather than
    moving the test to another supplier."""
    from app.generation.selection import PROVIDERS
    default = image_choice(mode)
    if mode == "mock" or not project_id:
        return default
    batch = session.scalar(select(MarketingFirstBatchRecord).where(
        MarketingFirstBatchRecord.workspace_id == ctx.workspace_id, MarketingFirstBatchRecord.project_id == project_id)
        .order_by(MarketingFirstBatchRecord.created_at.desc(), MarketingFirstBatchRecord.id.desc()).limit(1))
    image = (batch.progress_json or {}).get("image") if batch is not None else None
    if not image or image.get("provider") not in PROVIDERS or image["provider"] == "mock":
        return default
    if not _offered(image):
        return _in_place_of(mode, image)
    return {"provider": image["provider"], "model": image["model"], "format": dict(IMAGE_FORMAT)}


def planning_maximum(session, ctx, mode: str, assuming: tuple[str, ...] = ()) -> tuple[Decimal, str, str | None]:
    """One planning call's maximum, its quote hash, and why planning is unavailable (or ``None``).

    ``assuming``: providers taken to have a key, for the quote of a Workspace that has not saved it yet."""
    if mode == "mock":
        return Decimal("0"), "", None
    cap = service.planner_capability(session, ctx, assuming=assuming)
    if not cap["available"]:
        return Decimal("0"), cap["quote_hash"], cap["unavailable_reason"]
    return Decimal(cap["maximum_cost"]), cap["quote_hash"], None


def check_unit(session, ctx, mode: str, assuming: tuple[str, ...] = ()) -> tuple[Decimal, dict]:
    """One image check's maximum and who checks (``ai_qc.mode_capability``); its ``reason`` when none can run."""
    from . import ai_qc
    cap = ai_qc.mode_capability(session, ctx, mode, assuming=assuming)
    return (Decimal("0") if cap["reason"] else Decimal(cap["unit_maximum"])), cap


def quote(session, ctx, execution_mode: str = "byok", image_provider: str | None = None,
          image_model: str | None = None) -> dict:
    """The start button's maximum: reading, understanding, one more understanding, ideas, one more ideas draft,
    the images and their checks.

    The images are priced for ``image_provider`` and ``image_model`` when the request names them (#366), and
    the quote is unavailable while that choice cannot start (``_image_quote``); left out, they are the default.

    Step 1 runs on one OpenAI key (design D8): without an active OpenAI key -- for instance with a
    Gemini key only -- the quote says ``openai_key_required`` before anything is started.

    When that key is all that is missing, the quote still names the maximum, priced as the steps will be
    once the key is saved, so the start page can write it on "save the key and start" (design doc §5.1,
    #216). With anything else in the way -- no price, no planner, a total over the spend limit -- there
    is no number yet (``"0"``). Either way nothing starts without the key."""
    from app.generation.credential_binding import resolve_generation_credential
    image = image_choice(execution_mode, image_provider, image_model)
    missing_key = execution_mode == "byok" and not resolve_generation_credential(session, ctx, "openai").get("active")
    assuming = ("openai",) if missing_key else ()
    reading = Decimal("0") if execution_mode == "mock" else _reading_maximum()
    # ``obstacle``: what keeps the batch from starting besides the key.
    planning, planning_hash, obstacle = planning_maximum(session, ctx, execution_mode, assuming)
    unit, image_obstacle = _image_quote(session, ctx, image, execution_mode)
    obstacle = obstacle or image_obstacle
    check, check_cap = check_unit(session, ctx, execution_mode, assuming)
    obstacle = obstacle or check_cap["reason"]
    planned = (("reading", 1, reading), ("understanding", 1, planning),
               ("understanding_retry", UNDERSTANDING_RETRIES, planning), ("ideas", 1, planning),
               ("ideas_retry", IDEAS_RETRIES, planning), ("images", ADS, unit), ("checks", ADS, check))
    total = sum((unit_cost * quantity for _, quantity, unit_cost in planned), Decimal("0"))
    if obstacle is None and execution_mode == "byok":
        from app.generation.selection import authorize_paid, check_budget
        try:
            authorize_paid(session, ctx)
            check_budget(session, ctx, total)
        except SelectionError as exc:
            obstacle = exc.code
    reason = "openai_key_required" if missing_key else obstacle
    quote_hash = service.digest([QUOTE_VERSION, execution_mode, str(reading), planning_hash, str(planning),
                                 image, str(unit), ADS, IDEAS_RETRIES, UNDERSTANDING_RETRIES,
                                 [check_cap["provider"], check_cap["model"], str(check)]])
    return {"available": reason is None, "unavailable_reason": reason, "execution_mode": execution_mode,
            "maximum_cost": money(total) if obstacle is None else "0", "currency": "USD",
            "quote_hash": quote_hash, "image_provider": image["provider"], "image_model": image["model"],
            "steps": [{"step": step, "quantity": quantity, "unit_maximum": money(unit_cost),
                       "maximum_cost": money(unit_cost * quantity)} for step, quantity, unit_cost in planned]}


# --------------------------------------------------------------------------- start and read


def get(session, ctx, batch_id: str, *, lock: bool = False) -> MarketingFirstBatchRecord:
    statement = select(MarketingFirstBatchRecord).where(MarketingFirstBatchRecord.workspace_id == ctx.workspace_id,
                                                        MarketingFirstBatchRecord.id == batch_id)
    batch = session.scalar(statement.with_for_update() if lock else statement)
    if batch is None:
        raise service.MarketingError("first_batch_not_found", "找不到这次开始。", 404)
    return batch


def _intake_problem(problem) -> service.MarketingError:
    return service.MarketingError(problem.code, problem.message, problem.status, params=problem.params)


def _made_with(batch, image: dict) -> bool:
    started_with = (batch.progress_json or {}).get("image") or {}
    return (started_with.get("provider"), started_with.get("model")) == (image["provider"], image["model"])


def start(session, ctx, *, url, upload_intent_ids, text, market, ad_language, strategy_language, execution_mode,
          quote_hash, image_provider: str | None = None, image_model: str | None = None) -> MarketingFirstBatchRecord:
    """Start reading a product under the confirmed maximum, or return the same start of the same input.

    The same input (link, uploads and text) for the same market, language and mode within 24 hours is
    the same first batch -- a second click, or the same link pasted again -- unless that batch ended.

    ``image_provider`` and ``image_model`` choose who makes the batch's images (#366); the batch keeps the choice
    until it ends. A start that names them is the same start only as a batch whose images are made with that
    supplier and model: the same link with another supplier is another batch. A start that names neither is the
    same start as the newest such batch, whoever makes its images, as before."""
    from app.products import intake_service
    service.ensure_active(session, ctx)
    try:
        inputs = intake_service.normalized_inputs(ctx, url=url, upload_intent_ids=upload_intent_ids, text_input=text)
        fingerprint, _ = intake_service.input_fingerprint(session, ctx, inputs)
    except intake_service.IntakeProblem as problem:
        raise _intake_problem(problem) from None
    batch_cls = MarketingFirstBatchRecord
    image = image_choice(execution_mode, image_provider, image_model)
    chosen = image_provider is not None or image_model is not None
    earlier = session.scalars(select(batch_cls).join(ProductIntakeRecord, (ProductIntakeRecord.id == batch_cls.intake_id)
                                                     & (ProductIntakeRecord.workspace_id == ctx.workspace_id))
        .where(batch_cls.workspace_id == ctx.workspace_id, ProductIntakeRecord.input_fingerprint == fingerprint,
               batch_cls.market == market.strip(), batch_cls.ad_language == ad_language,
               batch_cls.execution_mode == execution_mode, batch_cls.state != "failed",
               batch_cls.created_at >= utcnow() - intake_service.REPLAY_WINDOW)
        .order_by(batch_cls.created_at.desc(), batch_cls.id.desc()).limit(1 if not chosen else None)).all()
    same = next((batch for batch in earlier if not chosen or _made_with(batch, image)), None)
    if same is not None:
        return same
    quoted = quote(session, ctx, execution_mode, image_provider, image_model)
    if not quoted["available"]:
        raise service.MarketingError("first_batch_unavailable", "现在不能开始，请先处理提示的问题。", 409,
                                     params={"reason": quoted["unavailable_reason"]})
    if quote_hash != quoted["quote_hash"]:
        raise service.MarketingError("first_batch_quote_changed", "费用已变化，请刷新后确认新的最高费用。", 409)
    batch_id = new_id("mfb")
    try:
        intake, _ = intake_service.admit_intake(session, ctx, inputs, idempotency_key=f"first-batch:{batch_id}",
                                                execution_mode=execution_mode, reuse_recent=False)
    except intake_service.IntakeProblem as problem:
        raise _intake_problem(problem) from None
    reading = Decimal(intake.evidence_json["admission"]["quote"]["max_amount"])
    operation = create_operation(session, command_type="marketing.first_batch", initial_state=OperationState.RUNNING,
                                 reason="first batch started", result_ref=OperationResultRef(RESOURCE_TYPE, batch_id))
    batch = MarketingFirstBatchRecord(
        id=batch_id, workspace_id=ctx.workspace_id, intake_id=intake.id, market=market.strip(), ad_language=ad_language,
        strategy_language=strategy_language, execution_mode=execution_mode, state="reading",
        progress_json={"image": image, "ideas_retry_used": False, "understanding_retry_used": False,
                       "steps": [{"step": "reading", "resource_id": intake.id, "maximum": money(reading)}]},
        confirmed_max_cost=quoted["maximum_cost"], reserved_total=money(reading), quote_hash=quote_hash,
        operation_id=operation.id, initiator_id=ctx.initiator_id)
    session.add(batch)
    session.flush()
    append_event(session, event_type="marketing.first_batch_started", resource_type=RESOURCE_TYPE, resource_id=batch.id,
                 details={"intake_id": intake.id, "execution_mode": execution_mode, "quote_hash": quote_hash,
                          "maximum_cost": quoted["maximum_cost"], "image_provider": image["provider"],
                          "image_model": image["model"]})
    return batch


def summaries(session, ctx, project_ids) -> dict:
    """Each project's first batch as the overview reads it: whether it stopped and waits for the user."""
    rows = session.scalars(select(MarketingFirstBatchRecord).where(
        MarketingFirstBatchRecord.workspace_id == ctx.workspace_id,
        MarketingFirstBatchRecord.project_id.in_(list(project_ids)))).all() if project_ids else []
    return {row.project_id: {"id": row.id, "state": row.state, "needs_attention": row.state == "needs_attention",
                             "reason": (row.attention_json or {}).get("reason")} for row in rows}


#: How many unfinished batches without a product ``without_product`` lists.
WITHOUT_PRODUCT_LIMIT = 20


def without_product(session, ctx) -> list[dict]:
    """The Workspace's first batches that have not made a product yet and have not ended, newest first (#204).

    Until the reading has made the product, nothing else lists the batch: a user who left the reading page
    (or stopped at "several models", which comes before the product) finds it again here."""
    rows = session.scalars(select(MarketingFirstBatchRecord).where(
        MarketingFirstBatchRecord.workspace_id == ctx.workspace_id,
        MarketingFirstBatchRecord.product_id.is_(None),
        MarketingFirstBatchRecord.state.not_in(ENDED),
    ).order_by(MarketingFirstBatchRecord.created_at.desc(), MarketingFirstBatchRecord.id.desc())
     .limit(WITHOUT_PRODUCT_LIMIT)).all()
    intakes = {row.id: row for row in session.scalars(select(ProductIntakeRecord).where(
        ProductIntakeRecord.workspace_id == ctx.workspace_id,
        ProductIntakeRecord.id.in_([row.intake_id for row in rows])))} if rows else {}
    return [{"id": row.id, "state": row.state, "needs_attention": row.state == "needs_attention",
             "reason": (row.attention_json or {}).get("reason"),
             "source_url": getattr(intakes.get(row.intake_id), "source_url", None),
             "created_at": _iso(row.created_at), "updated_at": _iso(row.updated_at)} for row in rows]


def detail(session, ctx, batch) -> dict:
    """The ``FirstBatchDetail`` of a batch, with what continuing would cost when it waits for the user."""
    progress = batch.progress_json or {}
    project = session.scalar(select(MarketingProjectRecord).where(
        MarketingProjectRecord.workspace_id == ctx.workspace_id, MarketingProjectRecord.id == batch.project_id)) \
        if batch.project_id else None
    planned = len(project.ideas_json.get("combinations", [])) if project is not None and project.ideas_json else None
    offer = resume_offer(session, ctx, batch)
    attention = dict(batch.attention_json) if batch.attention_json else None
    if attention is not None:
        # Whether this kind of stop is continued on this batch; ``resume`` is what continuing costs right now.
        attention["resumable"] = batch.state == "needs_attention" and (
            attention["reason"] in RESUMABLE or offer is not None)
        if attention["reason"] == "uncertain" and attention.get("step") == "images":
            # The generation runs to reconcile (#204): the existing reconciliation of a run settles them.
            runs = _image_runs(batch)
            attention["run_ids"] = sorted({runs[c] for c in attention.get("combination_ids", []) if c in runs})
    return {"id": batch.id, "operation_id": batch.operation_id, "state": batch.state,
            "needs_attention": batch.state == "needs_attention", "attention": attention,
            "resume": offer, "intake_id": batch.intake_id, "product_id": batch.product_id,
            "project_id": batch.project_id, "market": batch.market, "ad_language": batch.ad_language,
            "strategy_language": batch.strategy_language, "execution_mode": batch.execution_mode,
            "selected_variant": batch.selected_variant, "confirmed_max_cost": batch.confirmed_max_cost,
            "reserved_total": batch.reserved_total, "currency": "USD",
            "image_provider": progress.get("image", {}).get("provider", ""),
            "image_model": progress.get("image", {}).get("model", ""), "ads_planned": planned,
            "created_at": _iso(batch.created_at), "updated_at": _iso(batch.updated_at)}


def _iso(value: datetime | None) -> str:
    return value.isoformat() if value else ""


# --------------------------------------------------------------------------- notify and advance


def notify(session, ctx, *, intake_id: str | None = None, project_id: str | None = None, event: str) -> None:
    """Queue an advance of the first batch this intake or project belongs to, if any is still running.

    Called in the same transaction as a step's final state: the intake ready or failed, a planning call
    succeeded, failed or uncertain, an image made, failed or uncertain. The same event queues one Job."""
    if not intake_id and not project_id:
        return
    column = MarketingFirstBatchRecord.intake_id if intake_id else MarketingFirstBatchRecord.project_id
    batch = session.scalar(select(MarketingFirstBatchRecord).where(
        MarketingFirstBatchRecord.workspace_id == ctx.workspace_id, column == (intake_id or project_id)))
    if batch is None or batch.state in ENDED:
        return
    enqueue_in_session(session, context=ctx, job_type=JOB_TYPE, payload={"first_batch_id": batch.id},
                       idempotency_key=f"first_batch:{batch.id}:{event}"[:200], resource_type=RESOURCE_TYPE,
                       resource_id=batch.id)


@runs_as(WORKER_ROLE)
def run_advance(ctx, batch_id: str) -> None:
    """The ``marketing.first_batch`` Job: advance one batch under its row lock."""
    with tenant_session(ctx) as session:
        try:
            batch = get(session, ctx, batch_id, lock=True)
        except service.MarketingError:
            return
        advance(session, ctx, batch)


STEP_OF_STATE = {"reading": "reading", "understanding": "understanding", "ideas": "ideas", "generating": "images",
                 "checking": "checks"}


@runs_as(WORKER_ROLE)
def record_fault(ctx, batch_id: str) -> None:
    """The advance Job failed on its last attempt: stop as ``fault``, so the user can continue it (``resume``).

    The advance only writes this database and catches every refusal it can name (``_admission_errors``),
    so what reaches here is an error of ours -- in the code or the database -- that the Job's own retries
    did not get past, not a step that failed (#269). The step is where the batch was when it happened."""
    with tenant_session(ctx) as session:
        try:
            batch = get(session, ctx, batch_id, lock=True)
        except service.MarketingError:
            return
        if batch.state in ACTIVE:
            _stop(session, ctx, batch, "fault", STEP_OF_STATE[batch.state])


def advance(session, ctx, batch, *, resumed: bool = False, redo_images: bool = False) -> None:
    """Admit the next step when the current one has finished; otherwise change nothing.

    ``resumed`` is the user's go-ahead after a stop: a failed step is admitted again instead of stopping.
    ``redo_images`` is that go-ahead given at the images step: only then are failed images made again."""
    if batch.state in ENDED:
        return
    if batch.state == "needs_attention" and not resumed and (batch.attention_json or {}).get("reason") != "uncertain":
        return
    if batch.project_id is None and not _read(session, ctx, batch):
        return
    try:
        row = ideas.get_ideas_project(session, ctx, batch.project_id)
    except service.MarketingError:
        _stop(session, ctx, batch, "step_failed", "understanding", code="ideas_unavailable", state="failed")
        return
    call = service.latest_call(session, ctx, row.id)
    if call is not None and call.state in ("queued", "running"):
        _set_state(batch, "understanding" if call.kind == "understanding" else "ideas")
        return
    if call is not None and call.state == "uncertain":
        _stop(session, ctx, batch, "uncertain", _step_of(call.kind), call_id=call.id)
        return
    if row.state == "input":
        if call is not None and call.kind == "understanding" and call.state == "failed" and not resumed:
            # A batch started before the understanding's retry was quoted has no ``understanding_retry_used``.
            retry_kept = (batch.progress_json or {}).get("understanding_retry_used") is False
            if call.error_code == "planner_output_invalid" and retry_kept:
                # The confirmed total kept one planning call for this (#267): the next draft carries the refused
                # draft and the facts it got wrong (``service.planning_repair_context``).
                _admit_planning(session, ctx, batch, row, "understanding", retry=True)
            else:
                _stop(session, ctx, batch, "step_failed", "understanding", code=call.error_code)
            return
        _admit_planning(session, ctx, batch, row, "understanding")
        return
    if row.state == "understanding_draft":
        if call is not None and call.kind == "ideas" and call.state == "failed" and not resumed:
            if call.error_code != "planner_output_invalid":
                _stop(session, ctx, batch, "step_failed", "ideas", code=call.error_code)
            elif too_few_claims(call):
                _stop(session, ctx, batch, "too_few_claims", "ideas")
            elif not (batch.progress_json or {}).get("ideas_retry_used"):
                # The confirmed total kept one planning call for this: the next draft carries the refused
                # draft and its errors (``service.planning_repair_context``).
                _admit_planning(session, ctx, batch, row, "ideas", retry=True)
            else:
                _stop(session, ctx, batch, "ideas_refused", "ideas", code=call.error_code)
            return
        _admit_planning(session, ctx, batch, row, "ideas")
        return
    _generate(session, ctx, batch, row, resumed, redo_images)


def _step_of(kind: str) -> str:
    return {"understanding": "understanding", "ideas": "ideas"}.get(kind, "ideas")


def too_few_claims(call) -> bool:
    """Whether a refused ideas draft had fewer than 2 claims (#193).

    The application refuses it like any invalid draft (``planner_output_invalid``); only the call's
    recorded validation errors tell it apart: the ``angles`` list itself is too short."""
    errors = (call.output_json or {}).get("validation_errors") or []
    return any(isinstance(error, dict) and list(error.get("loc") or []) == ["angles"] and error.get("type") == "too_short"
               for error in errors)


def _set_state(batch, state: str) -> None:
    if batch.state != state or batch.attention_json is not None:
        batch.state, batch.attention_json, batch.updated_at = state, None, utcnow()


def _stop(session, ctx, batch, reason: str, step: str, *, state: str = "needs_attention", **details) -> None:
    attention = {"reason": reason, "step": step, **{k: v for k, v in details.items() if v is not None}}
    if batch.state == state and batch.attention_json == attention:
        return
    batch.state, batch.attention_json, batch.updated_at = state, attention, utcnow()
    append_event(session, event_type="marketing.first_batch_stopped", resource_type=RESOURCE_TYPE, resource_id=batch.id,
                 details=attention)
    if state == "failed":
        transition_operation(session, batch.operation_id, OperationState.FAILED, f"first batch stopped: {reason}",
                             ctx.executor)


def _record_step(batch, step: str, maximum: Decimal, **extra) -> None:
    progress = dict(batch.progress_json or {})
    progress["steps"] = [*progress.get("steps", []), {"step": step, "maximum": money(maximum), **extra}]
    batch.progress_json = progress
    batch.reserved_total = money(Decimal(batch.reserved_total) + maximum)
    batch.updated_at = utcnow()


def _fits(batch, maximum: Decimal) -> bool:
    return Decimal(batch.reserved_total) + maximum <= Decimal(batch.confirmed_max_cost)


ADMISSION_ERRORS = (service.MarketingError, SelectionError)


def _admission_errors():
    from app.entitlements.reservation_book import GuardrailExceededError
    from app.entitlements.storage_quota import StorageAdmissionError
    from app.generation.preview import PreviewError
    from app.generation.submission import SubmissionError
    return (*ADMISSION_ERRORS, GuardrailExceededError, StorageAdmissionError, PreviewError, SubmissionError)


def _code(exc) -> str:
    return getattr(exc, "code", None) or ("budget_exceeded" if type(exc).__name__ == "GuardrailExceededError"
                                          else "admission_refused")


def _read(session, ctx, batch) -> bool:
    """Turn a finished reading into a product draft and its ideas; ``True`` once the project exists."""
    from app.products.intake_service import IN_FLIGHT_STATUSES
    intake = session.scalar(select(ProductIntakeRecord).where(ProductIntakeRecord.workspace_id == ctx.workspace_id,
                                                              ProductIntakeRecord.id == batch.intake_id))
    if intake.status in IN_FLIGHT_STATUSES:
        _set_state(batch, "reading")
        return False
    if intake.status == "fetch_failed":  # the page could not be read, or is not a product page
        _stop(session, ctx, batch, "page_unreadable", "reading", code=intake.failure_code, state="failed")
        return False
    if intake.status not in ("ready", "confirmed"):
        _stop(session, ctx, batch, "reading_failed", "reading", code=intake.failure_code or intake.status, state="failed")
        return False
    variants = [v["label"] for v in (intake.card_json or {}).get("model_variants") or []
                if isinstance(v, dict) and v.get("label")]
    if len(variants) > 1 and batch.selected_variant not in variants:
        _stop(session, ctx, batch, "several_models", "reading", variants=variants[:20])
        return False
    from app.library.service import LibraryError
    from app.products.intake_service import IntakeProblem
    try:
        with session.begin_nested():
            product_id = intake.product_id if intake.status == "confirmed" and intake.product_id \
                else _product_draft(session, ctx, batch, intake)
            row = ideas.create_ideas_project(session, ctx, product_id=product_id,
                                             source_text=source_text(intake, batch.selected_variant),
                                             market=batch.market, ad_language=batch.ad_language)
    except (IntakeProblem, LibraryError, service.MarketingError) as exc:  # a card that cannot become a product
        _stop(session, ctx, batch, "reading_failed", "reading", code=getattr(exc, "code", "reading_failed"), state="failed")
        return False
    batch.product_id, batch.project_id = product_id, row.id
    _set_state(batch, "understanding")
    append_event(session, event_type="marketing.first_batch_read", resource_type=RESOURCE_TYPE, resource_id=batch.id,
                 details={"product_id": product_id, "project_id": row.id, "selected_variant": batch.selected_variant})
    return True


def _product_draft(session, ctx, batch, intake) -> str:
    """The reading as a creative-library product draft, not published (design D3); its ``prod_`` anchor.

    What the AI read stays a proposal: nothing is marked confirmed, and no photo is bound. The reading's
    photos make drafts unchecked (``product_references.for_ideas``) and enter the published version only
    when the user checks them (#199)."""
    from app.library import service as library
    from app.library.contracts import ENTRY_PRODUCT
    from app.products.intake_service import proposed_content
    content = proposed_content(intake, batch.selected_variant)
    entry = library.create_entry_in_transaction(session, ctx, entry_type=ENTRY_PRODUCT,
                                                display_name=content.get("name") or "未命名产品", content=content)
    return session.scalar(select(ProductRecord.id).where(ProductRecord.workspace_id == ctx.workspace_id,
                                                        ProductRecord.product_profile_entry_id == entry.id))


def source_text(intake, selected_variant: str | None = None) -> str:
    """The ideas' source (design D4): the product page's text summary and what the user pasted.

    With images only, the text the model read from them; the chosen model is named last. The user's own
    text is kept whole before the page summary is shortened to fit."""
    from app.products.intake_service import proposed_content
    page = (((intake.evidence_json or {}).get("fetch") or {}).get("digest_text") or "").strip()
    pasted = (intake.input_text or "").strip()
    tail = f"\n\nChosen model: {selected_variant}" if selected_variant else ""
    if not page and not pasted:
        page = service.card_text(proposed_content(intake, selected_variant))
    room = SOURCE_LIMIT - len(tail)
    pasted = pasted[:room]
    page = page[:max(0, room - len(pasted) - 2)].strip() if pasted else page[:room].strip()
    return "\n\n".join(part for part in (page, pasted) if part) + tail


def _admit_planning(session, ctx, batch, row, kind: str, *, retry: bool = False) -> None:
    step = kind
    maximum, quote_hash, unavailable = planning_maximum(session, ctx, batch.execution_mode)
    if unavailable:
        _stop(session, ctx, batch, "step_failed", step, code=unavailable)
        return
    if not _fits(batch, maximum):
        _stop(session, ctx, batch, "over_budget", step, needed=money(Decimal(batch.reserved_total) + maximum))
        return
    try:
        with session.begin_nested():
            call = ideas.start_ideas_planning(session, ctx, row, row.revision, kind, batch.execution_mode, quote_hash,
                                              batch.strategy_language)
    except _admission_errors() as exc:
        _stop(session, ctx, batch, "step_failed", step, code=_code(exc))
        return
    if retry:
        batch.progress_json = {**(batch.progress_json or {}), f"{kind}_retry_used": True}
    _record_step(batch, step, Decimal(call.maximum_cost), resource_id=call.id, **({"retry": True} if retry else {}))
    _set_state(batch, "understanding" if kind == "understanding" else "ideas")


def _image_runs(batch) -> dict:
    """The newest run admitted for each ad (combination id) of this batch."""
    runs = {}
    for step in (batch.progress_json or {}).get("steps", []):
        if step.get("step") == "images":
            runs.update(step.get("runs") or {})
    return runs


def image_states(session, ctx, batch) -> dict:
    """Each admitted ad's state: ``made``, ``in_flight``, ``uncertain`` or ``failed``."""
    runs = _image_runs(batch)
    if not runs:
        return {}
    items = session.scalars(select(RunItemRecord).where(RunItemRecord.workspace_id == ctx.workspace_id,
                                                        RunItemRecord.generation_run_id.in_(list(runs.values())))).all()
    made = set(session.scalars(select(AssetVersionRecord.producing_run_item_id).where(
        AssetVersionRecord.workspace_id == ctx.workspace_id,
        AssetVersionRecord.producing_run_item_id.in_([item.id for item in items]))).all()) if items else set()
    by_run = {}
    for item in items:
        by_run.setdefault(item.generation_run_id, []).append(item)
    states = {}
    for combination_id, run_id in runs.items():
        run_items = by_run.get(run_id, [])
        if run_items and all(item.id in made or item.state in ("succeeded", "reused") for item in run_items):
            states[combination_id] = "made"
        elif any(item.state in IMAGE_IN_FLIGHT and item.id not in made for item in run_items):
            states[combination_id] = "in_flight"
        elif any(item.state == "uncertain" for item in run_items):
            states[combination_id] = "uncertain"
        else:
            states[combination_id] = "failed"
    return states


def _image_failure(session, ctx, batch, combination_ids) -> str | None:
    """The failure code the failed images share, when they share one (#204): ``credential_rejected`` for a key
    the provider refused for images (for OpenAI, often an organisation not verified for its image models)."""
    runs = _image_runs(batch)
    run_ids = [runs[c] for c in combination_ids if c in runs]
    if not run_ids:
        return None
    codes = {_provider_code(item.error_summary) for item in session.scalars(select(RunItemRecord).where(
        RunItemRecord.workspace_id == ctx.workspace_id, RunItemRecord.generation_run_id.in_(run_ids),
        RunItemRecord.state == "failed")).all()}
    codes.discard(None)
    return codes.pop() if len(codes) == 1 else None


def _provider_code(summary: str | None) -> str | None:
    """A failed image's code: the provider's own classification when the run item recorded one after
    ``provider_rejected`` (``paid_execution``), otherwise the summary's leading code."""
    from app.generation.run_queries import error_code_of
    code = error_code_of(summary)
    if code == "provider_rejected" and summary and ": " in summary:
        return error_code_of(summary.split(": ", 1)[1]) or code
    return code


def _failure_codes(session, ctx, batch, combination_ids) -> dict:
    """Each failed ad's failure code (``_provider_code``); ``None`` where its images did not fail the same way."""
    runs = _image_runs(batch)
    ad_of = {runs[c]: c for c in combination_ids if c in runs}
    found: dict = {}
    if ad_of:
        for run_id, summary in session.execute(select(RunItemRecord.generation_run_id, RunItemRecord.error_summary).where(
                RunItemRecord.workspace_id == ctx.workspace_id, RunItemRecord.generation_run_id.in_(list(ad_of)),
                RunItemRecord.state == "failed")).all():
            found.setdefault(ad_of[run_id], set()).add(_provider_code(summary))
    return {c: (next(iter(codes)) if len(codes) == 1 else None) for c, codes in found.items()}


def _generate(session, ctx, batch, row, resumed: bool, redo_images: bool = False) -> None:
    """Make every ad's image once; then check the ones that came out.

    A failed image does not stop the batch while another image came out (#366): whether it was never sent or the
    platform accepted it and then answered "failed", the batch checks what was made and ends, and the failed one
    stays on the ideas page to be made again there. With no image at all the batch stops and says why, as before;
    continuing from a stop at this step (``redo_images``) makes the failed ones again. An image its supplier
    refuses for its own text (``REDO_ELSEWHERE``) is the exception both ways."""
    combinations = [c["id"] for c in (row.ideas_json or {}).get("combinations", [])]
    states = image_states(session, ctx, batch)
    if any(states.get(c) == "in_flight" for c in combinations):
        _set_state(batch, "generating")
        return
    uncertain = [c for c in combinations if states.get(c) == "uncertain"]
    if uncertain:
        _stop(session, ctx, batch, "uncertain", "images", combination_ids=uncertain)
        return
    failed = [c for c in combinations if states.get(c) == "failed"]
    codes = _failure_codes(session, ctx, batch, failed) if failed else {}
    again = [c for c in failed if codes.get(c) not in REDO_ELSEWHERE]
    if again and not redo_images and not any(states.get(c) == "made" for c in combinations):
        _stop(session, ctx, batch, "step_failed", "images", code=_image_failure(session, ctx, batch, again),
              combination_ids=again)
        return
    todo = [c for c in combinations if c not in states or (redo_images and c in again)]
    if not todo:
        _check(session, ctx, batch, row, resumed)
        return
    _admit_images(session, ctx, batch, row, todo)


def _admit_images(session, ctx, batch, row, combination_ids) -> None:
    image = _next_image(batch)
    try:
        unit = image_unit(image)
    except SelectionError as exc:
        _stop(session, ctx, batch, "step_failed", "images", code=exc.code)
        return
    maximum = unit * len(combination_ids)
    if not _fits(batch, maximum):
        _stop(session, ctx, batch, "over_budget", "images", needed=money(Decimal(batch.reserved_total) + maximum))
        return
    from app.generation import preview as preview_module, submission as submission_module
    from app.generation.draft import get_draft
    try:
        with session.begin_nested():
            drafts = {d["combination_id"]: d["draft_id"] for d in ideas.generation_drafts(
                session, ctx, row, row.revision, image["provider"], image["model"], image["format"])}
            runs = {}
            for combination_id in combination_ids:
                draft = get_draft(session, ctx, drafts[combination_id])
                # The supplier's rule about an image's own text is not applied here (#366): one ad that breaks it
                # must not refuse the whole batch. That image is refused by its supplier's adapter before anything
                # is sent, and fails alone ("not dispatched").
                preview = preview_module.create_preview(session, ctx, draft.id, draft.revision, prompt_rule=False)
                submitted = submission_module.submit_generation(
                    session, ctx, preview_id=preview.id, preview_hash=preview.preview_hash,
                    expected_draft_revision=draft.revision, idempotency_key=f"first-batch:{batch.id}:{preview.id}")
                runs[combination_id] = submitted["generation_run_id"]
    except _admission_errors() as exc:
        _stop(session, ctx, batch, "step_failed", "images", code=_code(exc))
        return
    _record_step(batch, "images", maximum, runs=runs)
    started_with = batch.progress_json["image"]
    if image != started_with:
        # Each run's recipe keeps the model it was made with; the batch now names the one its images use.
        batch.progress_json = {**batch.progress_json, "image": image}
        append_event(session, event_type="marketing.first_batch_image_model_replaced", resource_type=RESOURCE_TYPE,
                     resource_id=batch.id, details={"from": started_with["model"], "to": image["model"]})
    _set_state(batch, "generating")


def batch_images(session, ctx, batch) -> dict:
    """The images this batch's runs made: asset version id -> its ad (combination id), oldest first."""
    runs = _image_runs(batch)
    if not runs:
        return {}
    ad_of = {run_id: combination_id for combination_id, run_id in runs.items()}
    rows = session.execute(select(AssetVersionRecord.id, RunItemRecord.generation_run_id)
        .join(RunItemRecord, (RunItemRecord.id == AssetVersionRecord.producing_run_item_id)
              & (RunItemRecord.workspace_id == ctx.workspace_id))
        .where(AssetVersionRecord.workspace_id == ctx.workspace_id, RunItemRecord.generation_run_id.in_(list(runs.values())))
        .order_by(AssetVersionRecord.created_at, AssetVersionRecord.id)).all()
    return {asset_id: ad_of[run_id] for asset_id, run_id in rows}


def check_states(session, ctx, batch) -> dict:
    """The state of each batch image's newest check, whoever started it: absent while it has none."""
    from .ideas_checks import latest_by_asset
    images = batch_images(session, ctx, batch)
    latest = latest_by_asset(session, ctx, batch.project_id) if images else {}
    return {asset_id: latest[asset_id] for asset_id in images if asset_id in latest}


def _check(session, ctx, batch, row, resumed: bool) -> None:
    """Every image is made: check each one (maintainer decision on #197), then the batch is done.

    The images are already on the ideas page while they are being checked. A check that failed stops the
    batch until the user continues; an uncertain one waits for its reconciliation and is never resent."""
    images = batch_images(session, ctx, batch)
    calls = check_states(session, ctx, batch)
    states = {asset_id: call.state for asset_id, call in calls.items()}
    if any(state in ("queued", "running") for state in states.values()):
        _set_state(batch, "checking")
        return
    uncertain = [images[a] for a in images if states.get(a) == "uncertain"]
    if uncertain:
        _stop(session, ctx, batch, "uncertain", "checks", combination_ids=uncertain)
        return
    failed = [a for a in images if states.get(a) == "failed"]
    if failed and not resumed:
        _stop(session, ctx, batch, "step_failed", "checks", code=calls[failed[0]].error_code,
              combination_ids=[images[a] for a in failed])
        return
    todo = [a for a in images if a not in states or a in failed]
    if not todo:
        _done(session, ctx, batch)
        return
    _admit_checks(session, ctx, batch, row, {a: images[a] for a in todo})


def _admit_checks(session, ctx, batch, row, todo: dict) -> None:
    from . import ideas_checks
    unit, cap = check_unit(session, ctx, batch.execution_mode)
    if cap["reason"]:
        _stop(session, ctx, batch, "step_failed", "checks", code=cap["reason"])
        return
    maximum = unit * len(todo)
    if not _fits(batch, maximum):
        _stop(session, ctx, batch, "over_budget", "checks", needed=money(Decimal(batch.reserved_total) + maximum),
              combination_ids=list(todo.values()))
        return
    try:
        with session.begin_nested():
            records = ideas_checks.admit_for_first_batch(session, ctx, row, batch.execution_mode, list(todo), batch.id)
    except _admission_errors() as exc:
        _stop(session, ctx, batch, "step_failed", "checks", code=_code(exc))
        return
    if records:
        _record_step(batch, "checks", sum((Decimal(r.maximum_cost) for r in records), Decimal("0")),
                     calls={r.asset_version_id: r.id for r in records})
    _set_state(batch, "checking")


def _done(session, ctx, batch) -> None:
    batch.state, batch.attention_json, batch.updated_at = "done", None, utcnow()
    transition_operation(session, batch.operation_id, OperationState.SUCCEEDED, "first batch done", ctx.executor)
    append_event(session, event_type="marketing.first_batch_done", resource_type=RESOURCE_TYPE, resource_id=batch.id,
                 details={"project_id": batch.project_id, "reserved_total": batch.reserved_total,
                          "confirmed_max_cost": batch.confirmed_max_cost})


# --------------------------------------------------------------------------- resume


def _still_uncertain(session, ctx, batch) -> bool:
    attention = batch.attention_json or {}
    if attention.get("step") == "checks":
        return any(call.state == "uncertain" for call in check_states(session, ctx, batch).values())
    if attention.get("step") == "images":
        return any(state == "uncertain" for state in image_states(session, ctx, batch).values())
    if batch.project_id is None:
        return False
    call = service.latest_call(session, ctx, batch.project_id)
    return call is not None and call.state == "uncertain"


def resume_offer(session, ctx, batch) -> dict | None:
    """What continuing from this stop needs and costs at most, or ``None`` when it cannot continue now.

    The maximum is the whole batch's new confirmed number: what was reserved so far plus the rest of
    the steps from where it stopped. Continuing confirms it, like the start button. After a ``fault`` it
    is the number already confirmed (#269): no step failed, and the step it names has mostly finished,
    so counting it again would charge the user for our error. A step that then does not fit stops as
    ``over_budget``, like any other. Images are priced at the model they will be made with (``_next_image``)."""
    attention = batch.attention_json or {}
    reason, step = attention.get("reason"), attention.get("step")
    if batch.state != "needs_attention":
        return None
    if reason == "uncertain":
        if _still_uncertain(session, ctx, batch):
            return None  # reconcile the call first; it is never sent again on its own
    elif reason not in RESUMABLE:
        return None
    planning, planning_hash, unavailable = planning_maximum(session, ctx, batch.execution_mode)
    image = _next_image(batch)
    try:
        unit = image_unit(image)
    except SelectionError:
        return None
    check, check_cap = check_unit(session, ctx, batch.execution_mode)
    if unavailable or check_cap["reason"]:
        return None
    progress = batch.progress_json or {}
    retries = 0 if progress.get("ideas_retry_used") else IDEAS_RETRIES
    # Only a batch whose confirmed number included it may still draft the understanding again on its own.
    understanding_retries = UNDERSTANDING_RETRIES if progress.get("understanding_retry_used") is False else 0
    concerned = len(attention.get("combination_ids") or []) or ADS
    if reason == "fault":
        remaining = Decimal(0)
    elif step == "checks":
        remaining = check * concerned
    elif step == "images":
        remaining = unit * concerned + check * ADS
    elif reason == "ideas_refused":
        remaining = planning + (unit + check) * ADS
    elif step == "ideas" and reason != "too_few_claims":
        remaining = planning * (1 + retries) + (unit + check) * ADS
    else:  # several models, too few claims, or the understanding: the understanding and everything after it
        remaining = planning * (2 + retries + understanding_retries) + (unit + check) * ADS
    maximum = max(Decimal(batch.reserved_total) + remaining, Decimal(batch.confirmed_max_cost))
    requires = (["selected_variant"] if reason == "several_models" else []) + (
        ["additional_text"] if reason == "too_few_claims" else [])
    quote_hash = service.digest([QUOTE_VERSION, "resume", batch.id, attention, batch.reserved_total,
                                 batch.confirmed_max_cost, str(maximum), planning_hash, image["model"], str(unit), str(check)])
    return {"maximum_cost": money(maximum), "additional_cost": money(maximum - Decimal(batch.confirmed_max_cost)),
            "currency": "USD", "quote_hash": quote_hash, "requires": requires}


RESUME_STATE = {"reading": "reading", "understanding": "understanding", "ideas": "ideas", "images": "generating",
                "checks": "checking"}


def resume(session, ctx, batch, *, quote_hash: str, selected_variant: str | None = None,
           additional_text: str | None = None) -> MarketingFirstBatchRecord:
    """Continue a stopped batch after the user acted on it, confirming the offered maximum."""
    service.ensure_active(session, ctx)
    if batch.state != "needs_attention":
        raise service.MarketingError("first_batch_not_stopped", "这次开始没有停下来，不需要继续。", 409)
    offer = resume_offer(session, ctx, batch)
    if offer is None:
        raise service.MarketingError("first_batch_not_resumable", "现在还不能继续，请先处理提示的问题。", 409)
    if quote_hash != offer["quote_hash"]:
        raise service.MarketingError("first_batch_quote_changed", "费用已变化，请刷新后确认新的最高费用。", 409)
    attention = dict(batch.attention_json)
    if "selected_variant" in offer["requires"]:
        if selected_variant not in (attention.get("variants") or []):
            raise service.MarketingError("variant_selection_required", "请选择这个链接里的一个型号。",
                                         fields=["body.selected_variant"])
        batch.selected_variant = selected_variant
    if "additional_text" in offer["requires"]:
        if not (additional_text or "").strip():
            raise service.MarketingError("source_required", "请补充产品资料后再继续。", fields=["body.additional_text"])
        row = ideas.get_ideas_project(session, ctx, batch.project_id)
        supplemented = f"{row.source_text}\n\n{additional_text.strip()}"
        if len(supplemented) > SOURCE_LIMIT:
            raise service.MarketingError("source_invalid", "请粘贴不超过 16000 字的产品资料。",
                                         params={"limit": SOURCE_LIMIT}, fields=["body.additional_text"])
        from . import ideas_export
        # A confirmed audience is checked content too (#224): it leaves the published version with the facts.
        checked = (any(fact.get("confirmation") == "confirmed" for fact in (row.understanding_json or {}).get("facts", []))
                   or ideas_export.confirmed_audience(session, ctx, row) is not None)
        # More material means a new understanding; the refused ideas went with the old one.
        service.advance(session, ctx, row, row.revision, "source_supplemented", state="input", source_text=supplemented,
                        understanding_json=None, ideas_json=None)
        if checked:
            # The new understanding comes back unchecked, so what the user had checked in the old one leaves
            # the product's published version here, in the API's own command (#198): the Worker that drafts
            # the new understanding cannot publish.
            ideas_export.publish_verified(session, ctx, row)
    batch.confirmed_max_cost = offer["maximum_cost"]
    batch.state, batch.attention_json, batch.updated_at = RESUME_STATE[attention["step"]], None, utcnow()
    append_event(session, event_type="marketing.first_batch_resumed", resource_type=RESOURCE_TYPE, resource_id=batch.id,
                 details={"reason": attention["reason"], "step": attention["step"], "maximum_cost": offer["maximum_cost"],
                          "quote_hash": quote_hash})
    session.flush()
    advance(session, ctx, batch, resumed=True, redo_images=attention["step"] == "images")
    return batch
