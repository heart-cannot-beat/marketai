"""The AI dimension template entry of a test plan (Issues #163, #168, #410).

Test plans (``test_plans``) are no longer drafted, revised or run: the guided
"set the ad test" flow and its code are deleted (#410). The rows stay, and a
product that has a ``ready`` plan still offers the plan's factors and
directions when an external creative is tagged
(:mod:`app.external_creatives.vocabulary`).

A plan's combinations are keyed by its template *entry* id
(``<entry>:<factor>``). A plan that ran a stage has that entry; one that never
ran does not, so confirming tags against it creates the entry here, exactly as
the plan's own first run would have: same content, same idempotency key, a
Draft entry only. Nothing is published.
"""
from __future__ import annotations

import hashlib
import json

from sqlalchemy import select

from app.adapters.persistence.database import tenant_session
from app.adapters.persistence.models import AdTestPlanDirectionRecord, AdTestPlanRecord
from app.generation.planner import DIRECTION_DIMENSION_ID, TEST_PLANNER_VERSION
from app.library import service as library
from app.library.contracts import ENTRY_DIMENSION_TEMPLATE
from app.platform.tenancy import TenantContext


def _sha(value) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ).hexdigest()


def _load_plan(session, ctx: TenantContext, plan_id: str, *, for_update: bool = False) -> AdTestPlanRecord | None:
    statement = select(AdTestPlanRecord).where(
        AdTestPlanRecord.id == plan_id,
        AdTestPlanRecord.workspace_id == ctx.workspace_id,
    )
    if for_update:
        statement = statement.with_for_update()
    return session.scalars(statement).one_or_none()


def template_content(plan: AdTestPlanRecord, directions: list[AdTestPlanDirectionRecord]) -> dict:
    """The AI dimension template for the plan's active directions.

    Its dimensions are ``direction`` plus every factor, with the values the
    active directions use; ``excludes`` constraints bind each direction to its
    own factor values and carry the plan constraints.
    """
    recipe = dict(plan.recipe_json or {})
    active = [direction for direction in directions if not direction.removed]
    used: dict[str, set[str]] = {}
    for direction in active:
        for key, value_ids in (direction.factor_values_json or {}).items():
            used.setdefault(key, set()).update(value_ids)
    dimensions = [{
        "id": DIRECTION_DIMENSION_ID,
        "name": "创意方向",
        "values": [
            {
                "id": direction.direction_key,
                "name": direction.title,
                "positive_fragments": list((direction.fragments_json or {}).get("positive") or [direction.title]),
                "negative_fragments": list((direction.fragments_json or {}).get("negative") or []),
            }
            for direction in active
        ],
    }]
    template_values: dict[str, list[str]] = {}
    for factor in recipe.get("factors") or []:
        values = [value for value in factor.get("values") or [] if value["id"] in used.get(factor["key"], set())]
        if not values:
            continue
        template_values[factor["key"]] = [value["id"] for value in values]
        dimensions.append({
            "id": factor["key"],
            "name": factor.get("label") or factor["key"],
            "values": [
                {
                    "id": value["id"],
                    "name": value["label"],
                    "positive_fragments": list(value.get("positive_fragments") or [value["label"]]),
                    "negative_fragments": list(value.get("negative_fragments") or []),
                }
                for value in values
            ],
        })
    constraints: list[dict] = []
    for direction in active:
        for key, value_ids in template_values.items():
            allowed = set((direction.factor_values_json or {}).get(key) or [])
            for value_id in value_ids:
                if value_id not in allowed:
                    constraints.append({
                        "type": "excludes",
                        "dimension_id_a": DIRECTION_DIMENSION_ID, "value_id_a": direction.direction_key,
                        "dimension_id_b": key, "value_id_b": value_id,
                    })
    for constraint in recipe.get("constraints") or []:
        a, b = constraint.get("factor_a"), constraint.get("factor_b")
        if constraint.get("value_a") in template_values.get(a, []) and constraint.get("value_b") in template_values.get(b, []):
            constraints.append({
                "type": "excludes",
                "dimension_id_a": a, "value_id_a": constraint["value_a"],
                "dimension_id_b": b, "value_id_b": constraint["value_b"],
            })
    return {
        "source": "ai",
        "generated_by": {
            "kind": "test_plan",
            "test_plan_id": plan.id,
            "planner_version": TEST_PLANNER_VERSION,
        },
        "dimensions": dimensions,
        "constraints": constraints,
        "concept_key_mappings": [],
        "combination_cardinality": "one_per_dimension",
    }


def ensure_template_entry(ctx: TenantContext, plan_id: str) -> str | None:
    """The plan's AI dimension template *entry* id, created once (a Draft only).

    ``None`` when this Workspace has no such plan. The entry id is the stable
    half of every concept key the plan's combinations carry
    (``<entry>:<factor>``), so a confirmation that tags an external creative
    with this plan's values needs it even when the plan never generated.
    """
    with tenant_session(ctx) as session:
        plan = _load_plan(session, ctx, plan_id)
        if plan is None:
            return None
        if plan.template_entry_id:
            return plan.template_entry_id
        content = template_content(plan, list(session.scalars(
            select(AdTestPlanDirectionRecord)
            .where(
                AdTestPlanDirectionRecord.workspace_id == ctx.workspace_id,
                AdTestPlanDirectionRecord.plan_id == plan.id,
            )
            .order_by(AdTestPlanDirectionRecord.ordinal)
        )))
    created = library.create_entry(
        ctx,
        entry_type=ENTRY_DIMENSION_TEMPLATE,
        display_name=f"AI 测试方案 {plan_id[-8:]}",
        content=content,
        idempotency_key=f"test-plan:{plan_id}:template",
        request_fingerprint=_sha({"test_plan_id": plan_id, "step": "template"}),
    )
    with tenant_session(ctx) as session:
        plan = _load_plan(session, ctx, plan_id, for_update=True)
        if plan is None:
            return None
        if not plan.template_entry_id:
            plan.template_entry_id = created["id"]
        return plan.template_entry_id
