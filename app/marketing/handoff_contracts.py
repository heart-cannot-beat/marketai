"""Typed downstream evidence options; Library item extensions remain JSON."""
from typing import Literal
from pydantic import JsonValue
from .contracts import Document


class EvidenceAssetOption(Document):
    asset_version_id: str
    label: str
    localization: bool
    scale: bool
    scope: Literal['repeatable_combination', 'exact_asset_only']
    #: The group the image passed with, in a test project's round (ADR 0021); None for a plan-first round's
    #: image, which passed on its own.
    group_id: str | None


class EvidenceGroupAsset(Document):
    """One image of a group that passed by orders. When it cannot be handed off, ``reason`` is the refusal's
    code -- ``marketing_asset_failed_in_group``, ``marketing_handoff_ad_not_exportable``,
    ``marketing_asset_not_qualified`` -- and ``params`` what the refusal names (the ad's status and reasons)."""
    asset_version_id: str
    label: str
    available: bool
    reason: str | None
    params: dict[str, JsonValue] | None


class EvidenceGroupOption(Document):
    """A group of a test project's round that passed by orders, with every image of it."""
    id: str
    name: str
    assets: list[EvidenceGroupAsset]


class EvidenceSourceContext(Document):
    market: str
    placement: str
    locale: str
    country: str
    currency: str


class EvidenceOfferOption(Document):
    id: str
    label: str
    product: str | None
    context: EvidenceSourceContext
    item: dict[str, JsonValue] | None
    landing_page: str | None


class ExistingEvidenceHandoff(Document):
    decision_id: str
    asset_version_id: str
    evaluation_id: str
    current: bool
    #: Why the handoff does not stand now (the recheck's refusal code); None while it does.
    reason: str | None
    scope: Literal['repeatable_combination', 'exact_asset_only']


class EvidenceHandoffOptions(Document):
    evaluation_id: str | None
    assets: list[EvidenceAssetOption]
    #: The groups that passed by orders in a test project's round; always empty for a plan-first round.
    groups: list[EvidenceGroupOption]
    offers: list[EvidenceOfferOption]
    existing: list[ExistingEvidenceHandoff]
    evidence_source: Literal['user_supplied_delivery']
    no_meta_writes: Literal[True]


class EvidenceHandoffEnvelope(Document):
    id: str
    data: EvidenceHandoffOptions


class CreatedEvidenceHandoff(Document):
    decision_id: str
    evidence_origin: Literal['marketing_business_target']
    no_meta_writes: Literal[True]


class CreatedEvidenceHandoffEnvelope(Document):
    id: str
    data: CreatedEvidenceHandoff
