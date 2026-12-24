"""Learnings snapshots over the results already imported (Issues #166, #410).

Importing ad results, the results template and the pages that showed the
learnings went with the legacy test flow (#410). What was imported stays:
``result_imports`` and ``result_observations`` are append-only evidence, and
``learning_snapshots`` are the immutable computations over them.

:func:`compute_snapshot` is what remains. It aggregates the *effective*
observations (a later import of the same asset, ad and date range supersedes
an earlier one) per asset, groups the attributable assets by test plan and
runs :func:`app.learnings.stats.analyze_round`. Same inputs -> same
``input_hash`` -> the latest snapshot is reused. Confirming an external
creative's tags places it in a plan, so that confirmation recomputes the
product's snapshot when the image already has results
(``app.external_creatives.service``).

Mock evidence (CLAUDE.md "Controlled Mock ... cannot mix with real
evidence"): every observation carries the partition of its asset. Partitions
are stored and aggregated separately.
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from sqlalchemy import select

from app.adapters.persistence.models import (
    LearningSnapshotRecord,
    ResultImportRecord,
    ResultObservationRecord,
    new_id,
    utcnow,
)
from app.platform import audit
from app.platform.canonical import canonical_hash
from app.platform.tenancy import TenantContext

from . import stats
from .attribution import UNATTRIBUTABLE_COPY, ProductAttribution

SNAPSHOT_SCHEMA = "learnings/v1"


def effective_observations(session, ctx: TenantContext, product_id: str) -> list[ResultObservationRecord]:
    """Committed rows minus those superseded by a later import of the same
    (asset, ad, date range). Supersession is a projection; nothing is rewritten."""
    rows = session.execute(
        select(ResultObservationRecord, ResultImportRecord.committed_at)
        .join(
            ResultImportRecord,
            (ResultImportRecord.id == ResultObservationRecord.import_id)
            & (ResultImportRecord.workspace_id == ResultObservationRecord.workspace_id),
        )
        .where(
            ResultObservationRecord.workspace_id == ctx.workspace_id,
            ResultObservationRecord.product_id == product_id,
        )
    ).all()
    latest: dict[tuple, tuple] = {}
    for observation, committed_at in rows:
        key = (observation.asset_version_id, observation.ad_id, observation.date_start, observation.date_end)
        rank = (committed_at.isoformat() if committed_at else "", observation.import_id)
        if key not in latest or rank > latest[key][0]:
            latest[key] = (rank, observation)
    return sorted((item[1] for item in latest.values()), key=lambda row: (row.asset_version_id, row.ad_id, row.date_start, row.id))


def _units(observations: list[ResultObservationRecord], attribution: ProductAttribution):
    sums: dict[str, dict] = {}
    for observation in observations:
        entry = sums.setdefault(observation.asset_version_id, {
            "impressions": 0, "clicks": 0, "spend": Decimal("0"), "conversions": Decimal("0"),
            "spend_known": True, "conversions_known": True, "ads": set(), "rows": 0,
        })
        entry["impressions"] += int(observation.impressions)
        entry["clicks"] += int(observation.clicks)
        entry["rows"] += 1
        if observation.spend is None:
            entry["spend_known"] = False
        else:
            entry["spend"] += Decimal(observation.spend)
        if observation.conversions is None:
            entry["conversions_known"] = False
        else:
            entry["conversions"] += Decimal(observation.conversions)
        if observation.ad_id:
            entry["ads"].add(observation.ad_id)
    rounds: dict[str, list[stats.Unit]] = {}
    unattributable: list[dict] = []
    for asset_version_id in sorted(sums):
        entry = sums[asset_version_id]
        info = attribution.assets.get(asset_version_id)
        if info is None:
            continue
        if info.unattributable or not info.plan_id or info.plan_id not in attribution.plans:
            unattributable.append({
                "asset_code": info.code,
                "reason_code": info.unattributable or "not_from_test_plan",
                "reason": UNATTRIBUTABLE_COPY[info.unattributable or "not_from_test_plan"],
                "impressions": entry["impressions"],
            })
            continue
        rounds.setdefault(info.plan_id, []).append(stats.Unit(
            unit_id=asset_version_id,
            direction=info.direction_key or "",
            cells=dict(info.cells),
            impressions=entry["impressions"],
            clicks=entry["clicks"],
            spend=entry["spend"] if entry["spend_known"] else None,
            conversions=entry["conversions"] if entry["conversions_known"] else None,
            ads=len(entry["ads"]),
        ))
    return rounds, unattributable


def _unit_payload(unit: stats.Unit) -> dict:
    return {
        "id": unit.unit_id, "direction": unit.direction, "cells": dict(sorted(unit.cells.items())),
        "impressions": unit.impressions, "clicks": unit.clicks,
        "spend": None if unit.spend is None else format(unit.spend, "f"),
        "conversions": None if unit.conversions is None else format(unit.conversions, "f"),
        "ads": unit.ads,
    }


def compute_snapshot(
    session, ctx: TenantContext, product_id: str, evidence_mode: str, *,
    trigger_import_id: str | None = None, thresholds: stats.Thresholds = stats.DEFAULT_THRESHOLDS,
) -> LearningSnapshotRecord:
    attribution = ProductAttribution(session, ctx, product_id)
    observations = [
        row for row in effective_observations(session, ctx, product_id) if row.evidence_mode == evidence_mode
    ]
    by_plan, unattributable = _units(observations, attribution)
    currencies = sorted({row.currency for row in observations if row.currency})
    round_inputs: list[tuple[Any, stats.RoundInput]] = []
    payload_rounds = []
    for plan_id, units in sorted(by_plan.items(), key=lambda item: attribution.plans[item[0]].round_number):
        catalog = attribution.plans[plan_id]
        spec = stats.RoundInput(
            round_id=plan_id,
            factors=[
                stats.FactorSpec(
                    key=factor["key"], label=factor.get("label") or factor["key"],
                    values=[(value["id"], value["label"]) for value in factor.get("values") or []],
                )
                for factor in catalog.factors
            ],
            directions=[(direction.direction_key, direction.title) for direction in catalog.directions],
            units=units,
        )
        round_inputs.append((catalog, spec))
        payload_rounds.append({
            "plan_id": plan_id,
            "round_number": catalog.round_number,
            "factors": [
                {"key": f.key, "label": f.label, "values": [list(v) for v in f.values]} for f in spec.factors
            ],
            "directions": [list(d) for d in spec.directions],
            "units": [_unit_payload(unit) for unit in sorted(units, key=lambda u: u.unit_id)],
        })
    input_payload = {
        "schema": SNAPSHOT_SCHEMA,
        "algorithm_version": stats.ALGORITHM_VERSION,
        "thresholds": thresholds.as_dict(),
        "product_id": product_id,
        "evidence_mode": evidence_mode,
        "currencies": currencies,
        "rounds": payload_rounds,
        "unattributable": unattributable,
    }
    input_hash = canonical_hash(input_payload)
    latest = latest_snapshot(session, ctx, product_id, evidence_mode)
    if latest is not None and latest.input_hash == input_hash:
        return latest

    rounds_out = []
    for catalog, spec in round_inputs:
        analysis = stats.analyze_round(spec, input_hash=input_hash, th=thresholds)
        rounds_out.append({
            "plan_id": catalog.plan_id,
            "round_number": catalog.round_number,
            "goal": catalog.goal,
            "plan_created_at": catalog.created_at,
            **analysis,
        })
    total_impressions = sum(row.impressions for row in observations)
    result = {
        "schema": SNAPSHOT_SCHEMA,
        "algorithm_version": stats.ALGORITHM_VERSION,
        "thresholds": thresholds.as_dict(),
        "evidence_mode": evidence_mode,
        "currency": currencies[0] if len(currencies) == 1 else None,
        "observations": len(observations),
        "impressions": total_impressions,
        "rounds": rounds_out,
        "unattributable": unattributable,
    }
    record = LearningSnapshotRecord(
        id=new_id("lrn"),
        workspace_id=ctx.workspace_id,
        product_id=product_id,
        evidence_mode=evidence_mode,
        algorithm_version=stats.ALGORITHM_VERSION,
        input_hash=input_hash,
        trigger_import_id=trigger_import_id,
        result_json=result,
        created_by=ctx.initiator_id,
        created_at=utcnow(),
    )
    session.add(record)
    session.flush()
    audit.append_event(
        session,
        event_type="learning_snapshot.computed",
        resource_type="learning_snapshot",
        resource_id=record.id,
        details={
            "product_id": product_id,
            "evidence_mode": evidence_mode,
            "input_hash": input_hash,
            "algorithm_version": stats.ALGORITHM_VERSION,
            "trigger_import_id": trigger_import_id,
            "rounds": len(rounds_out),
            "observations": len(observations),
        },
    )
    return record


def latest_snapshot(session, ctx: TenantContext, product_id: str, evidence_mode: str) -> LearningSnapshotRecord | None:
    return session.scalars(
        select(LearningSnapshotRecord)
        .where(
            LearningSnapshotRecord.workspace_id == ctx.workspace_id,
            LearningSnapshotRecord.product_id == product_id,
            LearningSnapshotRecord.evidence_mode == evidence_mode,
        )
        .order_by(LearningSnapshotRecord.created_at.desc(), LearningSnapshotRecord.id.desc())
        .limit(1)
    ).first()
