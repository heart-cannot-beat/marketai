"""Explicit downstream compatibility projection; marketing remains authoritative.

No old experiment is rewritten. These closed records carry a distinct
algorithm and origin, and every downstream admission rechecks current
marketing evidence in addition to its existing truth/delivery gates.

Which rule says an image may be handed off depends on the test its round belongs to (ADR 0021):

* a plan-first round reads each single ad: the image itself met the business target (ADR 0012);
* a round of a test project (``flow = "ads_test"``) is judged group by group: the image's group passed by
  orders on real delivery, and the image's own numbers do not say it missed (``_group_evidence``). Such a
  handoff names its group as the basis, is never a reusable combination and takes its numbers from the group.

Whether the ad may still be exported is asked again at every admission, for both (``exportable_now``).

The offer's product version is read by the same split (``commercial_context``): a plan-first round wants the
version in force and compares the product's name; a test project's round takes any version of its own product's
entry in the creative library that was not withdrawn (ADR 0021, 7). Downstream, a source a test project handed
off is known by its proof (``from_test_project``).

A test project's round is handed off from the test page (design §5.4, §5.5, #420): the chosen images of a group
with an offer that fits, or -- when none does -- with one the short form publishes in the same transaction
(``confirm_group``). Only a test in the market Localization takes as a source is handed off (``source_accepted``).
"""
import re
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone, date
from decimal import Decimal
from types import SimpleNamespace
from sqlalchemy import select
from pydantic import Field, field_validator, model_validator
from app.adapters.persistence import models as m
from .contracts import Document
from .reporting import ATTRIBUTION_DAYS
from .service import MarketingError, digest, ensure_active
from . import workflow as w
from .evaluation import evaluate_snapshot, combination_key

POLICY = "marketing-handoff-v1"
MARKER = "marketing_evidence_handoff"
#: ``proof["basis"]`` of a handoff from a test project's round: the image's group passed by orders (ADR 0021).
#: A plan-first handoff has no ``basis``: its image passed on its own.
GROUP = "group"
#: The reason code a group handoff's decision adds.
GROUP_REASON = "group_passed_by_orders"
#: Why a group handoff was confirmed, written by the system in the plan's working language: which test, which
#: round, which group. The page asks for no note.
#: The bytes of a placement the records take. The column holds 2000 characters, but the projection's unique key
#: includes the placement and a PostgreSQL index row holds 2704 bytes: 2000 Latin characters fit, about 660
#: Chinese ones. A longer placement is refused here instead of failing in the database.
PLACEMENT_BYTES = 2000
GROUP_NOTE = {"en-US": "Passed by orders as a group: test {test}, round {ordinal}, group “{group}”.",
              "zh-CN": "按组按订单达标：测试 {test}，第 {ordinal} 轮，“{group}”这一组。"}
#: The source Localization takes in its first version (localization contract §4.1): locale, country, currency.
#: Nothing downstream checks it, so a test project's handoff does (design §5.4).
ACCEPTED_SOURCE = {"locale": "en-US", "country": "US", "currency": "USD"}
#: ``origin_command`` of an offer version the short form of a handoff published (design §5.5).
OFFER_ORIGIN = "test_handoff"
_FULL_LOCALE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z]{4})?-[A-Za-z]{2}$")
_LANGUAGE = re.compile(r"^[A-Za-z]{2,3}$")
_COUNTRY = re.compile(r"^[A-Z]{2}$")


class CreateEvidenceHandoff(Document):
    evaluation_id: str = Field(min_length=1, max_length=64)
    asset_version_id: str = Field(min_length=1, max_length=64)
    offer_version_id: str = Field(min_length=1, max_length=64)
    confirms_tested_context: bool
    #: Why the user confirms: required for a plan-first round. A test project's round records the system's own
    #: sentence instead (``GROUP_NOTE``) and does not read this.
    note: str | None = Field(default=None, min_length=1, max_length=2000)


class HandoffOffer(Document):
    """What the user types into the short form (design §5.5). Everything else of the offer is the round's own:
    the product's version in force, the landing page, the market, the source market and the first day. No price:
    an offer holds none."""
    sku: str = Field(min_length=1, max_length=120)
    quantity: int = Field(default=1, ge=1, le=1_000_000)
    variant_label: str | None = Field(default=None, max_length=200)
    valid_to: date | None = None

    @field_validator("sku")
    @classmethod
    def _sku(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("sku must not be blank")
        return value

    @field_validator("variant_label")
    @classmethod
    def _variant(cls, value):
        return (value or "").strip() or None


class ConfirmGroupHandoff(Document):
    """The chosen images of a round of a test project, with the offer they are handed off with: one that fits
    (``offer_version_id``) or the short form's (``offer``), never both."""
    evaluation_id: str = Field(min_length=1, max_length=64)
    asset_version_ids: list[str] = Field(min_length=1, max_length=100)
    offer_version_id: str | None = Field(default=None, min_length=1, max_length=64)
    offer: HandoffOffer | None = None
    confirms_tested_context: bool

    @model_validator(mode="after")
    def _one_offer(self):
        if (self.offer_version_id is None) == (self.offer is None):
            raise ValueError("give either offer_version_id or offer")
        if len(set(self.asset_version_ids)) != len(self.asset_version_ids):
            raise ValueError("asset_version_ids must not repeat")
        return self


@dataclass(frozen=True)
class GroupHandoff:
    """What one confirmation on the test page wrote. ``id`` is the offer's version: with the request it names
    every record, so a repeated request reads them back (``confirmed_group``)."""
    id: str
    decision_ids: list[str]
    offer_published: bool


@dataclass(frozen=True)
class Evidence:
    """What a handoff of one image stands on now: its round, the round's latest evaluation, the image's package
    entry and file, and whether it is a reusable combination. ``group`` and ``result`` are set by the group rule
    only: the group that passed (as the proof names it) and the group's stored result."""
    row: object
    evaluation: object
    entry: dict
    asset: object
    repeatable: bool
    group: dict | None = None
    result: dict | None = None


def group_judged(session, ctx, row) -> bool:
    """Whether a round's handoffs follow the group rule (ADR 0021): the rounds of a test project. Every other
    round keeps reading each single ad."""
    return w.full_report_round(session, ctx, row)


def _group_round(session, ctx, row, evaluation, memo):
    """The half of the group rule that is about the round (design §5.3, 1-4): the groups that passed by orders,
    or the refusal. It is judged by orders, on real delivery; ``evaluation`` is its latest and still reads its
    latest report, after the wait for attribution; and the group passes in the stored result and when the result
    is worked out again. ``memo`` keeps the answer per evaluation while one read lists several images."""
    if memo is not None and evaluation.id in memo:
        kept = memo[evaluation.id]
        if isinstance(kept, MarketingError):
            raise kept
        return kept
    try:
        inputs = evaluation.input_json
        batches = w.active_batches(session, ctx, row)
        if (not w.evaluation_current(session, ctx, row, evaluation) or not batches
                or any(b.metadata_json.get("source_mode") != "customer_file" for b in batches)):
            raise MarketingError("marketing_evidence_stale", "营销评估不是当前真实回传证据，请更正数据后重新评估。", 409)
        if (row.execution_mode != "byok" or row.snapshot_json["plan"]["rules"]["business_metric"] != "cpa"
                or not inputs["mature"]):
            raise _group_not_qualified()
        recalculated = evaluate_snapshot(inputs)
        if recalculated["evidence_status"] != "user_supplied_delivery":
            raise _group_not_qualified()
        passing = {r["id"] for r in recalculated["results"] if r["kind"] == "group" and r["business_status"] == "passes"}
        judged = SimpleNamespace(recalculated=recalculated, groups=[
            r for r in evaluation.result_json["results"]
            if r["kind"] == "group" and r["business_status"] == "passes" and r["id"] in passing])
    except MarketingError as refusal:
        if memo is not None:
            memo[evaluation.id] = refusal
        raise
    if memo is not None:
        memo[evaluation.id] = judged
    return judged


def source_context(row) -> dict | None:
    """The source market a test's round ran in, as an offer's ``source_market_snapshot`` states one: market,
    placement, locale, country and currency. The locale is the ad language when it already names a region
    (``en-US``), otherwise the language with the market's country; either way in the usual letter case
    (``en-us`` is ``en-US``). None when the market is not a two-letter country code or the language is
    neither: such a round has no source market Localization could read."""
    plan = row.snapshot_json["plan"]
    market, language = str(plan.get("market") or ""), str(plan.get("ad_language") or "")
    if not _COUNTRY.fullmatch(market):
        return None
    if _LANGUAGE.fullmatch(language):
        language = f"{language}-{market}"
    if not _FULL_LOCALE.fullmatch(language):
        return None
    return {"market": market, "placement": plan["placement"], "locale": _locale_case(language), "country": market,
            "currency": plan["currency"]}


def _locale_case(locale: str) -> str:
    """``language[-Script]-REGION`` in the letter case locales are written in."""
    language, *script, region = locale.split("-")
    return "-".join([language.lower(), *(part.title() for part in script), region.upper()])


def _accepted(context) -> bool:
    return bool(context) and all(context[field] == value for field, value in ACCEPTED_SOURCE.items())


def source_accepted(row) -> bool:
    """Whether Localization takes a test's market as a source (contract §4.1, design §5.4)."""
    return _accepted(source_context(row))


def _source_not_accepted():
    return MarketingError("handoff_source_market_not_accepted", "本地化现在只接受美国市场、英语、美元的广告作来源。", 409)


def placement_fits(placement):
    """Refuse a placement the records cannot take (``PLACEMENT_BYTES``)."""
    if len(placement.encode()) > PLACEMENT_BYTES:
        raise MarketingError("handoff_placement_too_long", "这一轮的版位文字太长，交接记录写不下，这一轮的广告不能交。", 409)


def _group_not_qualified():
    return MarketingError("marketing_group_not_qualified", "这一组没有按订单达标：需要真实投放报表、按订单判定、过了等待归因的日子，"
                          "并且这一组的结果是达标。按加购或点击率领先不算，示例数据也不算。", 409)


def _group_evidence(session, ctx, row, evaluation, asset_id, memo=None):
    """The group rule for one image of a test project's round (design §5.3): its group passed by orders
    (``_group_round``), the image is the exact file the round packaged and still passes the round's own review,
    and its own numbers do not say it missed the goal. An image with too few orders for a verdict of its own
    follows its group."""
    judged = _group_round(session, ctx, row, evaluation, memo)
    inputs = evaluation.input_json
    entry = next((e for e in inputs["entries"] if e["asset_version_id"] == asset_id), None)
    asset = session.scalar(select(m.AssetVersionRecord).where(m.AssetVersionRecord.workspace_id == ctx.workspace_id,
        m.AssetVersionRecord.id == asset_id))
    if (not asset or asset.execution_mode != "byok" or entry is None
            or asset.content_sha256 != entry["content_sha256"] or not w.ready(session, ctx, row, asset_id)):
        raise MarketingError("marketing_asset_not_qualified", "需要有成熟真实回传证据且当前质量通过的精确素材；点击率或相对最好不能替代业务达标。", 409)
    group = next((g for g in judged.groups if entry["entry_id"] in g["entry_ids"]), None)
    if group is None:
        raise _group_not_qualified()
    if any(r["id"] == "asset:" + asset_id and r["business_status"] == "does_not_pass"
           for results in (judged.recalculated["results"], evaluation.result_json["results"]) for r in results):
        raise MarketingError("marketing_asset_failed_in_group", "这一组按订单达标，但这张图自己的数据明确没有达标，不能交。", 409)
    versions = {e["entry_id"]: e["asset_version_id"] for e in inputs["entries"]}
    basis = {"id": group["id"].removeprefix("group:"), "name": group["label"],
             "asset_version_ids": [versions[entry_id] for entry_id in group["entry_ids"]]}
    return Evidence(row, evaluation, entry, asset, False, group=basis, result=group)


def exportable_now(session, ctx, asset_version_id):
    """An ad of ads-first ideas that may not be exported now is not handed off, and a handoff of it does not stand
    (design §5.7, 4): a fact it cites changed, or its latest QC is a rejection. Any other image is never judged."""
    from .ideas_export import library_refusals, refusal_params
    refused = library_refusals(session, ctx, [asset_version_id])
    if refused:
        raise MarketingError("marketing_handoff_ad_not_exportable", "这张广告现在不能导出：它引用的事实改过了，或者最新的质检没有通过。"
                             "请先在广告想法页处理，需要重出的重出后再测，然后重新确认交接。", 409, params=refusal_params(refused))


def current_evidence(session, ctx, evaluation_id, asset_id, *, require_combination=False, _seen=None, _memo=None):
    seen = set(_seen or ())
    if evaluation_id in seen:
        raise MarketingError("marketing_evidence_cycle", "支持证据形成循环，不能作为新验证。", 409)
    seen.add(evaluation_id)
    evaluations = w.scoped(session, ctx, w.Evaluation, id=evaluation_id)
    if not evaluations:
        raise MarketingError("marketing_evidence_missing", "找不到这份营销评估。", 404)
    evaluation = evaluations[0]
    row = w.get_round(session, ctx, evaluation.round_id)
    if group_judged(session, ctx, row):
        found = _group_evidence(session, ctx, row, evaluation, asset_id, _memo)
        if require_combination:  # a group that passed is these ads only, never a reusable combination (ADR 0020, 6)
            raise MarketingError("marketing_combination_not_confirmed", "放量候选需要同一适用条件下的新执行和另一小轮的新增真实证据；单张广告成功只支持该素材。", 409)
        return found
    latest = w.latest_evaluation(session, ctx, row)
    batches = w.active_batches(session, ctx, row)
    inputs = evaluation.input_json
    bindings, _ = w.evaluation_bindings(session, ctx, row)
    if (not w.evaluation_current(session, ctx, row, evaluation)
            or row.state not in ("evaluated", "closed") or row.execution_mode != "byok"
            or not latest or latest.id != evaluation.id or not batches
            or any(b.metadata_json.get("source_mode") != "customer_file" for b in batches)
            or sorted(inputs["batch_ids"]) != sorted(b.id for b in batches)
            or inputs["rows"] != w.counted_report_rows(session, ctx, row)
            or inputs["bindings"] != bindings or digest(inputs) != evaluation.input_hash
            or inputs["snapshot"] != row.snapshot_json or inputs["round_id"] != row.id
            or inputs["timezone"] != row.timezone or inputs["start_date"] != str(row.start_date)
            or inputs["end_date"] != str(row.end_date)):
        raise MarketingError("marketing_evidence_stale", "营销评估不是当前真实回传证据，请更正数据后重新评估。", 409)
    entries = {e["asset_version_id"]: e for e in inputs["entries"]}
    asset = session.scalar(select(m.AssetVersionRecord).where(m.AssetVersionRecord.workspace_id == ctx.workspace_id,
        m.AssetVersionRecord.id == asset_id))
    recalculated = evaluate_snapshot(inputs)
    if (not asset or asset.execution_mode != "byok" or asset_id not in entries
            or asset.content_sha256 != entries[asset_id]["content_sha256"]
            or not w.ready(session, ctx, row, asset_id)
            or asset_id not in recalculated["qualified_asset_version_ids"]
            or asset_id not in evaluation.result_json.get("qualified_asset_version_ids", [])):
        raise MarketingError("marketing_asset_not_qualified", "需要有成熟真实回传证据且当前质量通过的精确素材；点击率或相对最好不能替代业务达标。", 409)
    confirmations = [c for c in recalculated["confirmed_combinations"] if c["current_asset_version_id"] == asset_id]
    repeatable = False
    for c in confirmations:
        key = combination_key(row.snapshot_json, entries[asset_id])
        for support_id in c["supporting_evaluations"]:
            support_rows = w.scoped(session, ctx, w.Evaluation, id=support_id)
            if not support_rows:
                continue
            support = support_rows[0]
            prior = w.get_round(session, ctx, support.round_id)
            if prior.id == row.id or prior.project_id != row.project_id or prior.state != "closed":
                continue
            for entry in support.input_json["entries"]:
                if (entry["content_sha256"] == entries[asset_id]["content_sha256"]
                        or combination_key(prior.snapshot_json, entry) != key
                        or prior.timezone != row.timezone or prior.snapshot_json["protocol"] != row.snapshot_json["protocol"]):
                    continue
                try:
                    current_evidence(session, ctx, support.id, entry["asset_version_id"], _seen=seen)
                    repeatable = True
                except MarketingError:
                    continue
    if require_combination and not repeatable:
        raise MarketingError("marketing_combination_not_confirmed", "放量候选需要同一适用条件下的新执行和另一小轮的新增真实证据；单张广告成功只支持该素材。", 409)
    return Evidence(row, evaluation, entries[asset_id], asset, repeatable)


def _version(session, ctx, version_id, kind, *, superseded=False):
    """A published version of this kind that may be used: the one in force, or with ``superseded`` also one a
    newer version replaced. A withdrawn version, one the library blocked or one of an archived entry may not."""
    pair = session.execute(select(m.LibraryVersionRecord, m.LibraryEntryRecord).join(m.LibraryEntryRecord,
        (m.LibraryEntryRecord.id == m.LibraryVersionRecord.entry_id) & (m.LibraryEntryRecord.workspace_id == ctx.workspace_id))
        .where(m.LibraryVersionRecord.workspace_id == ctx.workspace_id, m.LibraryVersionRecord.id == version_id,
            m.LibraryVersionRecord.entry_type == kind,
            m.LibraryVersionRecord.state.in_(("effective", "superseded") if superseded else ("effective",)),
            m.LibraryVersionRecord.eligibility != "blocked", m.LibraryEntryRecord.lifecycle == "active")).first()
    if not pair:
        raise MarketingError("handoff_commercial_version_unavailable", "产品或销售方案版本未发布、已撤回或不可用。", 409)
    return pair[0]


def _product_entry(session, ctx, row):
    """The creative-library entry of the product a round's test belongs to, if it has one: the entry the
    product's row is linked to, or -- for a product taken from the library that had no row of its own, whose
    row was then given the entry's id (``generation.selection.product_input``) -- the product entry of that id."""
    from .models import MarketingProjectRecord as Project
    product = session.execute(select(m.ProductRecord.id, m.ProductRecord.product_profile_entry_id).join(Project,
        (Project.product_id == m.ProductRecord.id) & (Project.workspace_id == m.ProductRecord.workspace_id))
        .where(Project.workspace_id == ctx.workspace_id, Project.id == row.project_id)).first()
    if product is None:
        return None
    return product.product_profile_entry_id or session.scalar(select(m.LibraryEntryRecord.id).where(
        m.LibraryEntryRecord.workspace_id == ctx.workspace_id, m.LibraryEntryRecord.id == product.id,
        m.LibraryEntryRecord.entry_type == "product"))


def commercial_context(session, ctx, row, offer_id):
    """The product version, offer and source market a round is handed off with, or the refusal.

    The offer is always the version in force. Its product version depends on the test (ADR 0021, 7). A plan-first
    round wants the version in force, of a product with the name the test read. A test project's round takes any
    version of its own product's entry that was not withdrawn: checking one more ad publishes a new version of
    the product, and that must not end every handoff and offer made before it. The entry is compared instead of
    the name, so renaming the product changes nothing; a test whose product has no entry in the library has no
    offer that fits. Such a round is also handed off only as a source Localization takes (``source_accepted``):
    the test's own market and the one the offer states."""
    grouped = group_judged(session, ctx, row)
    if grouped and not source_accepted(row):
        raise _source_not_accepted()
    offer = _version(session, ctx, offer_id, "offer")
    content = offer.content_json
    product = _version(session, ctx, content.get("product_version_id"), "product", superseded=grouped)
    plan = row.snapshot_json["plan"]
    from app.localization.source_context import resolve_source_market_snapshot
    context, problem = resolve_source_market_snapshot(SimpleNamespace(market=plan["market"], placement=plan["placement"],
        frozen_snapshot_json={}), content)
    if problem or content.get("landing_page_url") != plan["landing_page"] or context["currency"] != plan["currency"]:
        raise MarketingError("handoff_context_mismatch", "销售方案需要完整源市场信息，并与测试的市场、版位、落地页和币种一致。", 409)
    if grouped and not _accepted(context):  # the offer says what the source is: it must be one Localization takes
        raise _source_not_accepted()
    if (product.entry_id != _product_entry(session, ctx, row) if grouped
            else product.content_json.get("name") != row.snapshot_json["understanding"]["product_name"]):
        raise MarketingError("handoff_product_mismatch", "所选销售方案的产品与测试中的产品不一致。", 409)
    try:
        start = date.fromisoformat(content["valid_from"])
        end = date.fromisoformat(content["valid_to"]) if content.get("valid_to") else date.max
        if start > row.start_date or end < max(row.end_date, m.utcnow().date()) or plan["market"] not in content["market_scope"]:
            raise ValueError()
    except (ValueError, KeyError, TypeError):
        raise MarketingError("handoff_offer_not_applicable", "销售方案的市场或有效期未覆盖测试与当前使用。", 409) from None
    return product, offer, context


def origin(version):
    return (version.frozen_snapshot_json or {}).get(MARKER)


def from_test_project(version) -> bool:
    """Whether this frozen experiment version is a handoff from a test project's round: its proof names a group
    as the basis (ADR 0021). The downstream checks that differ for such a source ask this (ADR 0021, 7 and 8);
    ``check_projection`` is what makes sure the proof is true."""
    return (origin(version) or {}).get("basis") == GROUP


def check_projection(session, ctx, version, candidate, *, require_combination=False, _memo=None):
    """``_memo`` is a caller's that keeps a round's answer while one read rechecks several handoffs of it."""
    proof = origin(version)
    if not proof:
        return
    if (proof.get("policy") != POLICY or not candidate or candidate.asset_version_id != proof.get("asset_version_id")
            or digest(version.frozen_snapshot_json) != version.frozen_snapshot_hash):
        raise MarketingError("marketing_handoff_invalid", "营销交接血缘不完整。", 409)
    found = current_evidence(session, ctx,
        proof["evaluation_id"], proof["asset_version_id"], require_combination=require_combination, _memo=_memo)
    row, evaluation = found.row, found.evaluation
    if (proof.get("basis") == GROUP) != (found.group is not None):
        raise MarketingError("marketing_handoff_invalid", "营销交接血缘不完整。", 409)
    product, offer, context = commercial_context(session, ctx, row, version.offer_version_id)
    if (evaluation.input_hash != proof["evaluation_input_hash"] or digest(evaluation.result_json) != proof["evaluation_result_hash"]
            or proof["round_id"] != row.id or product.id != version.product_version_id
            or proof.get("landing_page_version_id") != offer.id
            or context != version.frozen_snapshot_json.get("source_market_snapshot")
            or (found.group is not None and found.group != proof.get("group"))):
        raise MarketingError("marketing_handoff_stale", "营销证据或适用条件已变化，请重新确认交接。", 409)
    # Asked at every admission, for every marketing handoff: only the confirmation used to ask (design §5.7, 4).
    exportable_now(session, ctx, proof["asset_version_id"])


def options(session, ctx, row):
    evaluation = w.latest_evaluation(session, ctx, row) if row.state in ("evaluated", "closed") else None
    assets, groups = [], []
    grouped = group_judged(session, ctx, row)
    if evaluation and grouped:
        assets, groups = _group_options(session, ctx, row, evaluation)
    elif evaluation:
        for asset_id in evaluation.result_json.get("qualified_asset_version_ids", []):
            try:
                found = current_evidence(session, ctx, evaluation.id, asset_id)
                placement_fits(row.snapshot_json["plan"]["placement"])
                entry, repeatable = found.entry, found.repeatable
                assets.append({"asset_version_id": asset_id, "label": entry.get("display_name") or entry["ad_name"], "localization": True,
                    "scale": repeatable, "scope": "repeatable_combination" if repeatable else "exact_asset_only", "group_id": None})
            except MarketingError:
                continue
    offers = []
    if assets:
        versions = session.scalars(select(m.LibraryVersionRecord).where(m.LibraryVersionRecord.workspace_id == ctx.workspace_id,
            m.LibraryVersionRecord.entry_type == "offer", m.LibraryVersionRecord.state == "effective")).all()
        for offer in versions:
            try:
                product, offer, context = commercial_context(session, ctx, row, offer.id)
                offers.append({"id": offer.id, "label": str(offer.content_json.get("name") or offer.content_json.get("item", {}).get("sku") or "Offer"),
                    "product": product.content_json.get("name"), "context": context, "item": offer.content_json.get("item"),
                    "landing_page": offer.content_json.get("landing_page_url")})
            except MarketingError:
                continue
    return {"revision": row.revision, "evaluation_id": evaluation.id if evaluation else None, "assets": assets,
        "groups": groups, "offers": offers, "existing": _existing(session, ctx, row),
        **_short_form(session, ctx, row, grouped), "evidence_source": "user_supplied_delivery", "no_meta_writes": True}


def handoff_versions(session, ctx) -> list:
    """Every marketing handoff's frozen version in this Workspace, oldest first. A read that sums up several
    rounds (``group_standings``) fetches them once."""
    return session.scalars(select(m.ExperimentVersionRecord).where(m.ExperimentVersionRecord.workspace_id == ctx.workspace_id,
        m.ExperimentVersionRecord.canonicalization_version == POLICY)
        .order_by(m.ExperimentVersionRecord.created_at, m.ExperimentVersionRecord.id)).all()


def _rechecked(session, ctx, row, versions=None, memo=None) -> list[tuple]:
    """The handoffs written for this round, oldest first, each rechecked now: its proof with the recheck's
    refusal -- the code and what it names --, both None while the handoff stands."""
    found = []
    for version in handoff_versions(session, ctx) if versions is None else versions:
        proof = origin(version)
        if proof and proof.get("round_id") == row.id:
            candidate = session.scalar(select(m.ExperimentVersionCandidateRecord).where(m.ExperimentVersionCandidateRecord.workspace_id == ctx.workspace_id,
                m.ExperimentVersionCandidateRecord.experiment_version_id == version.id))
            reason, params = None, None
            try:
                check_projection(session, ctx, version, candidate, _memo=memo)
            except MarketingError as refusal:
                reason, params = refusal.code, refusal.params or None
            found.append((proof, reason, params))
    return found


def _existing(session, ctx, row) -> list[dict]:
    """``_rechecked`` as the test page reads it: ``current`` while a handoff stands, otherwise why not."""
    return [{"decision_id": proof["decision_id"], "asset_version_id": proof["asset_version_id"],
             "evaluation_id": proof["evaluation_id"], "current": reason is None, "reason": reason, "params": params,
             "scope": proof["scope"]} for proof, reason, params in _rechecked(session, ctx, row)]


def group_standings(session, ctx, row, group_ids, versions=None) -> dict[str, dict]:
    """Where groups of a test project's round stand with Localization, for the product's results view (step 3
    design §5.2, §5.7): the same answers the test page reads (``options``), summed up per group. ``group_ids``
    are the groups the round's latest evaluation says met the cost per order; a group that has a handoff
    written is answered too, named or not, so a handoff that no longer stands is never left unsaid -- for one
    whose group has stopped passing, or whose round's latest report is not evaluated. In ``group_ids``' order,
    then the others.

    ``needs_reconfirm``: an image of the group was handed off and that handoff no longer stands (``reason`` is
    the recheck's refusal). ``handed_off``: ``handed`` images stand handed off, and ``available`` more could
    be. ``can_hand_off``: none is handed off yet and ``available`` can be. ``cannot``: none can, and ``reason``
    says why -- the round's own refusal (example data, an evaluation that is not the latest) or the first
    image's. ``decision_id`` names one handoff that stands, for the link into Localization; ``label`` is the
    group's name. ``versions`` is ``handoff_versions`` when the caller already has them. Reading writes
    nothing."""
    evaluation = w.latest_evaluation(session, ctx, row) if row.state in ("evaluated", "closed") else None
    refusal, listed, memo = None, {}, {}
    if evaluation is None:
        refusal = _group_not_qualified()
    else:
        try:
            _group_round(session, ctx, row, evaluation, memo)
            listed = {group["id"]: group for group in _group_options(session, ctx, row, evaluation, memo)[1]}
        except MarketingError as found:
            refusal = found
    written: dict[str, list] = {}
    for record in _rechecked(session, ctx, row, versions, memo):
        named = (record[0].get("group") or {}).get("id")
        if named is not None:
            written.setdefault(named, []).append(record)
    standings = {}
    for group_id in [*group_ids, *(named for named in written if named not in group_ids)]:
        group, records = listed.get(group_id), written.get(group_id, [])
        standing = {proof["asset_version_id"]: proof for proof, reason, _ in records if reason is None}
        lapsed = [record for record in records if record[1] is not None and record[0]["asset_version_id"] not in standing]
        open_ = [a for a in (group["assets"] if group else []) if a["available"] and a["asset_version_id"] not in standing]
        state, reason, params = "cannot", None, None
        if lapsed:
            state, (_, reason, params) = "needs_reconfirm", lapsed[-1]
        elif standing:
            state = "handed_off"
        elif open_:
            state = "can_hand_off"
        elif group is None:
            why = refusal or _group_not_qualified()
            reason, params = why.code, why.params or None
        else:
            first = next((a for a in group["assets"] if not a["available"]), None)
            reason, params = (first["reason"], first["params"]) if first else (_group_not_qualified().code, None)
        standings[group_id] = {
            "label": group["name"] if group else next((p["group"]["name"] for p, _, _ in reversed(records)), None),
            "state": state, "handed": len(standing), "available": len(open_), "reason": reason, "params": params,
            "decision_id": next(iter(standing.values()))["decision_id"] if standing else None}
    return standings


def _product_in_force(session, ctx, row):
    """The version in force of the test's product in the creative library -- the one a new offer names -- or None
    when the product has no entry, the entry is archived or no usable version is in force."""
    entry_id = _product_entry(session, ctx, row)
    if not entry_id:
        return None
    return session.scalar(select(m.LibraryVersionRecord).join(m.LibraryEntryRecord,
        (m.LibraryEntryRecord.current_version_id == m.LibraryVersionRecord.id)
        & (m.LibraryEntryRecord.workspace_id == ctx.workspace_id))
        .where(m.LibraryVersionRecord.workspace_id == ctx.workspace_id, m.LibraryEntryRecord.id == entry_id,
               m.LibraryEntryRecord.lifecycle == "active", m.LibraryVersionRecord.entry_type == "product",
               m.LibraryVersionRecord.state == "effective", m.LibraryVersionRecord.eligibility != "blocked"))


def _short_form(session, ctx, row, grouped):
    """What the test page needs besides the images and the offers that fit (design §5.4, §5.5): whether
    Localization takes this test's market as a source, what the short form would publish besides what the user
    types, and whether this member may publish it (the library's own rule). A plan-first round has no short
    form and its market is not judged here."""
    from app.library.contracts import can_publish
    form, reason = None, None
    accepted = source_accepted(row) if grouped else True
    if grouped and accepted:
        product = _product_in_force(session, ctx, row)
        if product is None:
            reason = "handoff_product_not_published"
        else:
            plan = row.snapshot_json["plan"]
            form = {"product": str(product.content_json.get("name") or row.snapshot_json["understanding"]["product_name"]),
                    "landing_page": plan["landing_page"], **source_context(row), "valid_from": str(row.start_date)}
    elif grouped:
        reason = "handoff_source_market_not_accepted"
    return {"source_accepted": accepted, "offer_form": form, "offer_form_reason": reason,
            "can_publish_offer": can_publish("offer", ctx.role)}


def _number(value, *, cents=False) -> str | None:
    """A total of an evaluation as the page shows it: money to the cent, a count without trailing zeros."""
    if value is None:
        return None
    value = Decimal(str(value))
    return format(value.quantize(Decimal("0.01")) if cents else value.normalize(), "f")


def _group_options(session, ctx, row, evaluation, memo=None):
    """What a test project's round offers: the images that can be handed off now, and each group that passed by
    orders with every image of it -- one that cannot be handed off says why (the refusal's code and params).
    ``memo`` is a caller's that already holds the round's answer."""
    memo = {} if memo is None else memo
    try:
        judged = _group_round(session, ctx, row, evaluation, memo)
    except MarketingError:
        return [], []
    entries = {e["entry_id"]: e for e in evaluation.input_json["entries"]}
    # Each image's own numbers, as the evaluation counted them: for reference only, the group is what passed.
    own = {r["id"]: r["totals"] for r in evaluation.result_json["results"] if r["kind"] == "asset"}
    accepted = source_accepted(row)
    assets, groups = [], []
    for group in judged.groups:
        group_id, listed = group["id"].removeprefix("group:"), []
        for entry in (entries[entry_id] for entry_id in group["entry_ids"]):
            asset_id, label = entry["asset_version_id"], entry.get("display_name") or entry["ad_name"]
            reason, params, found = None, None, None
            try:
                if not accepted:
                    raise _source_not_accepted()
                found = current_evidence(session, ctx, evaluation.id, asset_id, _memo=memo)
                placement_fits(row.snapshot_json["plan"]["placement"])
                exportable_now(session, ctx, asset_id)
            except MarketingError as refusal:
                reason, params = refusal.code, refusal.params or None
            totals = own.get("asset:" + asset_id) or {}
            listed.append({"asset_version_id": asset_id, "label": label, "available": reason is None,
                           "reason": reason, "params": params,
                           "spend": _number(totals.get("spend"), cents=True), "purchases": _number(totals.get("purchases"))})
            if reason is None and found.group["id"] == group_id:
                assets.append({"asset_version_id": asset_id, "label": label, "localization": True, "scale": False,
                               "scope": "exact_asset_only", "group_id": group_id})
        groups.append({"id": group_id, "name": group["label"], "assets": listed})
    return assets, groups


def _record_ids(round_id, evaluation_id, asset_id, offer_id, grouped) -> dict:
    """The ids of one handoff's records, and the ``key`` they come from: the same round, evaluation, image and
    offer always name the same records. A group handoff's key also carries the basis."""
    key = digest([POLICY, round_id, evaluation_id, asset_id, offer_id] + ([GROUP] if grouped else []))
    return {"key": key, **{k: f"mh{k}_{key[:36]}" for k in
                           ("exp", "ver", "entry", "cand", "judge", "prop", "conf", "decision", "projection")}}


def create(session, ctx, row, body):
    ensure_active(session, ctx)
    w.serialize_workspace(session, ctx)
    grouped = group_judged(session, ctx, row)
    if not body.confirms_tested_context or not (grouped or (body.note or "").strip()):
        raise MarketingError("handoff_confirmation_required", "请确认准确产品、销售方案及实际投放条件，并记录依据。")
    selected_round_id = row.id
    found = current_evidence(session, ctx, body.evaluation_id, body.asset_version_id)
    row, evaluation, entry, asset, repeatable, group = (found.row, found.evaluation, found.entry, found.asset,
                                                        found.repeatable, found.group)
    if row.id != selected_round_id:
        raise MarketingError("marketing_evidence_wrong_round", "评估不属于这轮测试。", 409)
    # The handoff writes an experiment with this image as its winner: an ad of ads-first ideas that may not be
    # exported now does not become one, even if it was exportable when the round handed it off (#225).
    if grouped:
        exportable_now(session, ctx, body.asset_version_id)
    else:
        from .ideas_export import library_refusals, refusal_params
        refused = library_refusals(session, ctx, [body.asset_version_id])
        if refused:
            raise MarketingError("ad_not_reusable", "这张广告还没核对完，不能作为胜出的广告交给实验：先到广告想法页核对，需要重出的请先重出。",
                                 409, params=refusal_params(refused))
    product, offer, source = commercial_context(session, ctx, row, body.offer_version_id)
    placement_fits(source["placement"])
    # A group handoff has a key of its own: a record the single-ad rule wrote for the same image, evaluation and
    # offer before rounds of test projects were judged by group no longer stands, and must not be returned for it.
    ids = _record_ids(row.id, evaluation.id, asset.id, offer.id, grouped)
    key = ids.pop("key")
    previous = session.scalar(select(m.ExperimentDecisionRecord).where(m.ExperimentDecisionRecord.workspace_id == ctx.workspace_id,
        m.ExperimentDecisionRecord.id == ids["decision"]))
    if previous:
        return previous
    now = m.utcnow()
    plan = row.snapshot_json["plan"]
    proof = {"policy": POLICY, "project_id": row.project_id, "round_id": row.id, "evaluation_id": evaluation.id,
        "evaluation_input_hash": evaluation.input_hash, "evaluation_result_hash": digest(evaluation.result_json),
        "asset_version_id": asset.id, "decision_id": ids["decision"], "source": "user_supplied_delivery",
        "scope": "repeatable_combination" if repeatable else "exact_asset_only", "relative_win_claimed": False,
        "landing_page_version_id": offer.id,
        "confirmed_by": ctx.initiator_id or ctx.executor, "note": body.note}
    # A plan-first handoff keeps what it always recorded: the window Meta's default names, US dollars, the frozen
    # dates and the image's own result.
    click_days, view_days, budget_currency = 7, 1, "USD"
    first_day, last_day = row.start_date, row.end_date
    if group is not None:
        # The basis is the group (ADR 0021): which one, every image of it and the one handed off; still this image
        # only. The window, currency and days are the round's own, as its evaluation read them.
        proof.update(basis=GROUP, group=group, note=GROUP_NOTE.get(plan.get("strategy_language"), GROUP_NOTE["en-US"]).format(
            test=row.project_id, ordinal=row.ordinal, group=group["name"]))
        click_days, view_days = ATTRIBUTION_DAYS[row.snapshot_json["attribution_window"]]
        budget_currency = plan["currency"]
        first_day, last_day = (date.fromisoformat(evaluation.input_json[name]) for name in ("start_date", "end_date"))
    snapshot = {MARKER: proof, "source_market_snapshot": source, "marketing_snapshot": row.snapshot_json}
    shared = {"workspace_id": ctx.workspace_id}
    experiment = m.ExperimentRecord(id=ids["exp"], **shared, product_id=session.get(m.AssetRecord, asset.asset_id).product_id,
        name=("Marketing evidence handoff · " + entry["ad_name"])[:300], state="closed", revision=1, record_schema_version=2,
        config_json={"origin": POLICY}, metric_contract_hash=digest(row.snapshot_json["protocol"]),
        frozen_snapshot_json=snapshot, frozen_snapshot_hash=digest(snapshot), frozen_at=now, closed_at=now)
    session.add(experiment); session.flush()
    frozen_entry = m.ExperimentEntryRecord(id=ids["entry"], **shared, experiment_id=experiment.id, asset_version_id=asset.id,
        marketing_vars_json={"origin": POLICY}, position=0)
    version = m.ExperimentVersionRecord(id=ids["ver"], **shared, experiment_id=experiment.id,
        canonicalization_version=POLICY, frozen_snapshot_json=snapshot, frozen_snapshot_hash=digest(snapshot),
        metric_contract_hash=experiment.metric_contract_hash, market=source["market"], placement=source["placement"],
        landing_page_evidence_hash=digest({"url": source.get("landing_page", offer.content_json["landing_page_url"])}),
        audience_snapshot_json={"audience": row.snapshot_json["plan"]["audience"]}, audience_snapshot_hash=digest(row.snapshot_json["plan"]["audience"]),
        daily_budget_amount=Decimal(row.snapshot_json["plan"]["small_round_budget"])/Decimal(row.snapshot_json["plan"]["duration_days"]),
        total_budget_cap=Decimal(row.snapshot_json["plan"]["small_round_budget"]), budget_currency=budget_currency,
        schedule_start_at=datetime.combine(first_day,time.min,tzinfo=timezone.utc),
        schedule_end_at=datetime.combine(last_day+timedelta(days=1),time.min,tzinfo=timezone.utc), schedule_timezone=row.timezone,
        attribution_click_window_days=click_days, attribution_view_window_days=view_days, statistical_plan_json=row.snapshot_json["protocol"],
        statistical_plan_hash=digest(row.snapshot_json["protocol"]), marketing_vars_schema_version=POLICY,
        product_version_id=product.id, offer_version_id=offer.id, candidates_hash=digest(entry), concept_resolutions_hash=digest([]))
    session.add_all([frozen_entry,version]);session.flush()
    candidate = m.ExperimentVersionCandidateRecord(id=ids["cand"], **shared, experiment_version_id=version.id,
        source_entry_id=frozen_entry.id, source_kind="reuse", source_evidence_json=proof, source_evidence_hash=digest(proof),
        asset_version_id=asset.id, asset_version_content_sha256=asset.content_sha256, position=0,
        marketing_vars_json={"origin": POLICY}, marketing_vars_hash=digest({"origin": POLICY}), execution_mode="byok",
        eligibility_evidence_json=proof, eligibility_evidence_hash=digest(proof), concepts_hash=digest([]), candidate_hash=digest(entry), evaluated_at=now)
    judgement = m.JudgementRecord(id=ids["judge"], **shared, experiment_id=experiment.id, experiment_version_id=version.id,
        algorithm_version=POLICY, as_of=last_day, snapshot_hash=evaluation.input_hash, input_snapshot_json=evaluation.input_json,
        result_json={"marketing_evaluation_id": evaluation.id, "business_status": "passes", "relative_win_claimed": False,
                     **({"basis": GROUP, "group_id": group["id"]} if group is not None else {})}, record_schema_version=2)
    session.add_all([candidate,judgement]);session.flush()
    proposal = m.DecisionProposalRecord(id=ids["prop"], **shared, experiment_id=experiment.id, experiment_version_id=version.id,
        judgement_id=judgement.id, eligibility_context_hash=key, proposal_hash=key, proposed_entries_json={"asset_version_id":asset.id}, evidence_json=proof)
    session.add(proposal);session.flush()
    confirmation = m.DecisionConfirmationRecord(id=ids["conf"], **shared, proposal_id=proposal.id, proposal_hash=key,
        expected_proposal_sequence=1, idempotency_key_hash=key, request_fingerprint_hash=key, actor_id=ctx.initiator_id or ctx.executor,
        role=ctx.role, authorization_epoch=ctx.authorization_epoch, authorization_evidence_json={"policy":POLICY,"note":proof["note"]}, confirmed_at=now)
    session.add(confirmation);session.flush()
    # The decision's estimate and interval: the image's own, or for a group handoff the group's.
    result = found.result if group is not None else next(item for item in evaluation.result_json["results"] if item["id"] == "asset:"+asset.id)
    decision = m.ExperimentDecisionRecord(id=ids["decision"], **shared, experiment_id=experiment.id, judgement_id=judgement.id,
        experiment_entry_id=frozen_entry.id, experiment_version_id=version.id, experiment_version_candidate_id=candidate.id,
        proposal_id=proposal.id, confirmation_id=confirmation.id, verdict="win", metric=evaluation.result_json["metric"],
        estimate=result["estimate"], interval_low=result["interval_low"], interval_high=result["interval_high"],
        reason_codes_json=[POLICY,"business_target_passes",*([GROUP_REASON] if group is not None else []),proof["scope"]],
        actor_id=confirmation.actor_id,
        confirmed_at=now, context_hash=key, decision_schema_version=2)
    session.add(decision);session.flush()
    session.add(m.ContextualVerdictProjectionRecord(id=ids["projection"], **shared, experiment_id=experiment.id,
        experiment_version_id=version.id, candidate_id=candidate.id, decision_id=decision.id, confirmation_id=confirmation.id,
        verdict="win", metric=decision.metric, estimate=decision.estimate, asset_version_id=asset.id, product_version_id=product.id,
        offer_version_id=offer.id, market=version.market, placement=version.placement,
        landing_page_evidence_hash=version.landing_page_evidence_hash, confirmed_at=now))
    session.flush()
    w.audit(session,row,"evidence_handed_off",proof)
    return decision


def _publish_offer(session, ctx, row, form):
    """Publish the short form's offer as a new entry of the creative library (design §5.5), inside this
    transaction, through the library's own command, role rule and validation. A new entry, never a new version
    of an old one: that would supersede the old version and end the handoffs made with it. The product version
    is the one in force of the test's own product; the landing page, market, source market and first day are
    the round's; the user gave the SKU, the quantity and, if they wished, a variant name and a last day."""
    from app.library import service as library
    if not source_accepted(row):
        raise _source_not_accepted()
    product = _product_in_force(session, ctx, row)
    if product is None:
        raise MarketingError("handoff_product_not_published", "这个产品在创意库里还没有当前有效的资料，不能建销售方案。", 409)
    plan = row.snapshot_json["plan"]
    name = " · ".join(part for part in (str(product.content_json.get("name") or row.snapshot_json["understanding"]["product_name"]),
                                        form.variant_label, form.sku) if part)
    if form.quantity != 1:
        name += f" × {form.quantity}"
    content = {"name": name[:300], "product_version_id": product.id,
               "item": {"sku": form.sku, "quantity": form.quantity,
                        **({"variant_label": form.variant_label} if form.variant_label else {})},
               "landing_page_url": plan["landing_page"], "market_scope": [plan["market"]],
               "valid_from": str(row.start_date), **({"valid_to": str(form.valid_to)} if form.valid_to else {}),
               "source_market_snapshot": source_context(row)}
    try:
        return library.publish_new_entry_in_transaction(session, ctx, entry_type="offer", display_name=content["name"],
                                                        content=content, origin_command=OFFER_ORIGIN)[1]
    except library.LibraryForbidden:
        raise _owner_publishes() from None
    except library.LibraryValidationError as refused:
        raise MarketingError("handoff_offer_invalid", "销售方案的内容没有通过创意库的校验，请检查货号、数量和到期日。", 422,
                             params={"findings": [finding["code"] for kind in ("blocking", "warnings")
                                                  for finding in refused.report.get(kind, [])]}) from None


def _owner_publishes():
    return MarketingError("handoff_offer_owner_required", "销售方案要由 Owner 来建，请 Owner 打开这一页确认。", 403)


def confirm_group(session, ctx, row, body):
    """Hand the chosen images of a test project's round to Localization in one step (design §5.4): publish the
    short form's offer when one is given, then write one handoff per image. All of it is this transaction: a
    refusal of any image, or of the offer, leaves nothing behind. Owner and Member may both confirm with an
    offer that fits; only who may publish an offer may confirm with the short form (the library's rule)."""
    from app.library.contracts import can_publish
    ensure_active(session, ctx)
    w.serialize_workspace(session, ctx)
    if not group_judged(session, ctx, row):
        raise MarketingError("handoff_group_round_required", "只有新测试的轮次按组交接。", 409)
    if not body.confirms_tested_context:
        raise MarketingError("handoff_confirmation_required", "请确认准确产品、销售方案及实际投放条件。")
    if not source_accepted(row):
        raise _source_not_accepted()
    offer_id, published = body.offer_version_id, False
    if body.offer is not None:
        if not can_publish("offer", ctx.role):
            raise _owner_publishes()
        offer_id, published = _publish_offer(session, ctx, row, body.offer).id, True
    decisions = [create(session, ctx, row, CreateEvidenceHandoff(
        evaluation_id=body.evaluation_id, asset_version_id=asset_id, offer_version_id=offer_id,
        confirms_tested_context=True)).id for asset_id in body.asset_version_ids]
    return GroupHandoff(offer_id, decisions, published)


def confirmed_group(session, ctx, row, body, offer_id):
    """What a confirmation wrote, for a repeated request: the offer's version was kept with the request, and
    with the round, the evaluation and each image it names every handoff's record."""
    decisions = [_record_ids(row.id, body.evaluation_id, asset_id, offer_id, True)["decision"]
                 for asset_id in body.asset_version_ids]
    found = set(session.scalars(select(m.ExperimentDecisionRecord.id).where(
        m.ExperimentDecisionRecord.workspace_id == ctx.workspace_id, m.ExperimentDecisionRecord.id.in_(decisions))))
    if found != set(decisions):
        raise MarketingError("handoff_not_found", "找不到这次证据交接。", 404)
    return GroupHandoff(offer_id, decisions, body.offer is not None)


def scale_block_reason(session, ctx, decision_id):
    """Recheck marketing-origin enrollments without changing legacy behavior."""
    if not decision_id.startswith("mhdecision_"):
        return None
    decision = session.scalar(select(m.ExperimentDecisionRecord).where(m.ExperimentDecisionRecord.workspace_id == ctx.workspace_id,
        m.ExperimentDecisionRecord.id == decision_id))
    if not decision:
        return "marketing_handoff_invalid" if decision_id.startswith("mhdecision_") else None
    version = session.scalar(select(m.ExperimentVersionRecord).where(m.ExperimentVersionRecord.workspace_id == ctx.workspace_id,
        m.ExperimentVersionRecord.id == decision.experiment_version_id))
    if not version or not origin(version):
        return "marketing_handoff_invalid" if decision_id.startswith("mhdecision_") else None
    candidate = session.scalar(select(m.ExperimentVersionCandidateRecord).where(m.ExperimentVersionCandidateRecord.workspace_id == ctx.workspace_id,
        m.ExperimentVersionCandidateRecord.id == decision.experiment_version_candidate_id))
    try:
        check_projection(session, ctx, version, candidate, require_combination=True)
    except MarketingError as exc:
        return exc.code
    return None
