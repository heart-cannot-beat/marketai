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
    #: The image's own spend and orders as the evaluation counted them, for reference: the group is what passed.
    spend: str | None
    purchases: str | None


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
    #: What the refusal names (an ad's status and reasons), for the page's sentence.
    params: dict[str, JsonValue] | None
    scope: Literal['repeatable_combination', 'exact_asset_only']


class HandoffOfferFormContext(Document):
    """What the short form publishes besides what the user types (design §5.5): the product, the round's landing
    page, its source market and its first day."""
    product: str
    landing_page: str
    market: str
    placement: str
    locale: str
    country: str
    currency: str
    valid_from: str


class EvidenceHandoffOptions(Document):
    #: The round's revision: a confirmation says which one it read (``If-Match``).
    revision: int
    evaluation_id: str | None
    assets: list[EvidenceAssetOption]
    #: The groups that passed by orders in a test project's round; always empty for a plan-first round.
    groups: list[EvidenceGroupOption]
    offers: list[EvidenceOfferOption]
    existing: list[ExistingEvidenceHandoff]
    #: Whether Localization takes this test's market as a source (contract §4.1). A plan-first round is not judged
    #: here and always says True.
    source_accepted: bool
    #: A test project's round only: what the short form would publish. None when there is no short form, and
    #: ``offer_form_reason`` says why (``handoff_source_market_not_accepted``, ``handoff_product_not_published``).
    offer_form: HandoffOfferFormContext | None
    offer_form_reason: str | None
    #: Whether this member may publish an offer, so confirm with the short form (the library's rule).
    can_publish_offer: bool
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


class ConfirmedGroupHandoff(Document):
    """One confirmation on the test page: a handoff per chosen image and the offer they share."""
    decision_ids: list[str]
    offer_version_id: str
    #: Whether this confirmation published the offer (the short form) or used one that was there.
    offer_published: bool
    evidence_origin: Literal['marketing_business_target']
    no_meta_writes: Literal[True]


class ConfirmedGroupHandoffEnvelope(Document):
    id: str
    data: ConfirmedGroupHandoff
