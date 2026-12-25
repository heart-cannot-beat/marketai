# Claude Code workflow

Work from one GitHub Issue at a time.

Pick an open Issue in this repository that carries `ready-for-agent`. Issues labelled `wayfinder:map` are dependency maps that show which leaves are unblocked; do not claim a map itself as a task.

1. Read the full ticket and comments with `gh issue view <number> --comments`. Start only when it has `ready-for-agent` and every `Blocked by` issue is closed; then assign it to yourself.
2. Read `CONTEXT.md` and the contract files linked by the ticket. Contracts and ADRs are the source of truth; if code and contract conflict, report the conflict on the Issue before changing the contract.
3. Create `claude/issue-<number>-<slug>` from current `main`. Keep the diff inside the ticket scope and preserve unrelated user changes.
4. Deliver a vertical slice: migration, domain behavior, API/Worker path, authorization, observability and automated evidence required by the ticket. Add negative tenant and permission tests whenever data or commands are Workspace-scoped.
5. Run `make verify` plus every ticket-specific command. Open a PR that references the Issue and records migrations, test evidence, operational impact and remaining risks. The Issue remains open until the PR is merged.
6. After the PR is merged, remove the task worktree so it does not accumulate on disk: from the main checkout run `git worktree remove --force .claude/worktrees/<name>` (never while it still holds uncommitted or unpushed work), and tear down any Docker stack the task started with `docker compose down --rmi local` so its images are not left behind.

## Public repository rules

This repository will be public. Treat every file, commit message, PR description and Issue comment as published.

- Never write the name of a real customer or partner, their product images or creative, real Workspace, account or ad-account IDs, or acceptance evidence and screenshots from a production environment.
- Tests, fixtures and documentation examples use fictional brands only: our own brand is Acme Charge, competitors are Brightvolt, Northpeak and Kestrel Power, and every domain is `*.example`.
- Real run records and customer material go to the local `data/` directory (gitignored) or the private `marketai-ops` repository.
- The `customer-denylist` workflow (`scripts/ci/customer_denylist.py`) fails a PR or main push whose added lines or new file names match the customer denylist, reporting `file:line` and a rule number only. The list lives only in the `CUSTOMER_DENYLIST` secret: never copy it, or any term from it, into the repository, a commit, a PR or an Issue. Scanner tests use made-up terms.

## Invariants

- The control plane owns identity, Workspace membership, invitations, subscriptions and administration. FastAPI and Worker exclusively own MarketAI domain data, rules, jobs, audit and external side effects.
- FastAPI derives Workspace and actor identity from verified BFF claims. Domain services receive an explicit TenantContext; `DEFAULT_WORKSPACE_ID` is not a tenant boundary.
- Production tenancy uses PostgreSQL RLS and separate database roles. SQLite remains a local compatibility path only where the ticket explicitly preserves it.
- Persist immutable versions and append-only evidence for historical decisions. Current state is a projection, not rewritten history.
- External or paid calls use durable jobs, idempotency, cost reservation and recoverable evidence. Controlled Mock is explicit and cannot mix with real evidence.
- Meta write access remains disabled in development. `META_WRITE_ACCESS_TOKEN` stays empty, and Scale never performs Meta writes.

## Contract routing

- SaaS identity, BFF, tenancy or file access: `docs/architecture/saas-ui-fastapi-integration-contract.md` and ADRs 0002–0004. MFA is checked only at login (ADR 0015); protected operations check role only.
- Control-plane fork, deployment-unit boundary or upstream updates: `docs/architecture/control-plane-fork-boundary.md` and `web/HARDENING.md`.
- Entitlements, BYOK, usage or cost: `docs/architecture/subscription-entitlement-usage-cost-ownership.md` and ADR 0005.
- Generation, Assets or six-area completion: `docs/product/v9-functional-alignment-acceptance.md`.
- Creative Library: `docs/product/creative-library-ownership-and-reuse-contract.md` and ADR 0007.
- Localization: `docs/product/localization-truth-package-contract.md` and ADR 0006.
- Scale: `docs/product/scale-advice-semantics-contract.md` and ADR 0008. Scale handlers may run in the shared Worker only while it has no Meta write capability (ADR 0017).
- Front flow (two-config home, product intake, test-plan drafting, external-asset tagging): `docs/product/front-flow-two-config-contract.md` and ADR 0011.
- New opening (paste a link → ad ideas → verify → download; product-centred navigation; standalone competitors page): `docs/superpowers/specs/2026-11-16-ads-first-opening-design.md`, ADR 0018 and map [#187](https://github.com/heart-cannot-beat/marketai/issues/187) (slices; step-by-step plan in `docs/superpowers/plans/2026-11-16-ads-first-step-1.md`). The `NEXT_PUBLIC_MARKETAI_ADS_FIRST` switch has been on in production since 2026-11-30; turned off, the existing marketing-test flow is the live behaviour again. Launch checklist, progress, migrations and rollback: `docs/product/ai-marketing-production-release.md` (“新开头上线”).
- Take to test (new opening step 2: kept ads → three answers → one test project per run, frozen round, ad package; full-report uploads, ad-name prefill, in-progress and history views): `docs/superpowers/specs/2026-11-21-ads-first-step-2-take-to-test-design.md`, ADR 0019 and map [#245](https://github.com/heart-cannot-beat/marketai/issues/245) (slices; step-by-step plan in `docs/superpowers/plans/2026-11-21-ads-first-step-2.md`). The new data rules apply only to `ads_test` rounds; `plan_first` rounds keep their rules.
- Test ladder (QC pass/reject instead of keep; one test runs claims → ways of telling → elements; add-to-cart cost and 1-day click attribution for rounds that compare claims or ways of telling, orders for rounds that compare elements): `docs/superpowers/specs/2026-12-07-test-ladder-design.md`, ADR 0020 and map [#313](https://github.com/heart-cannot-beat/marketai/issues/313) (slices; step-by-step plan in `docs/superpowers/plans/2026-12-07-test-ladder.md`). The new behaviour is behind its own switch; turned off, the keep flow is unchanged.
- Passing is checking (one judgement per ad on the QC card: a pass also records its facts, look and check findings as checked, so there is no separate check before download; every image made after a cost confirmation is checked automatically, with the check inside the button's maximum): `docs/superpowers/specs/2026-12-18-pass-is-check-design.md`, ADR 0020 ("补充") and map [#378](https://github.com/heart-cannot-beat/marketai/issues/378) (slices; step-by-step plan in `docs/superpowers/plans/2026-12-19-pass-is-check.md`). Behind its own switch, which needs the ads-first and test-ladder switches on and has been on in production since 2026-12-22; turned off, the check before download is unchanged. Progress and rollback: `docs/product/ai-marketing-production-release.md` (“通过就算核对上线”).
- Results view and handing off to localization (new opening step 3: the product's read-only Results view; a group that met the goal by orders in a test project's round hands its ads to localization on the test page, with a short form that publishes the offer when none fits; localization reads such a source by the round's own review and takes a product version that is superseded but not withdrawn; every admission rechecks that the ad may still be exported; nothing goes to Scale): `docs/superpowers/specs/2026-12-23-ads-first-step-3-conclusion-design.md`, ADR 0021 and map [#412](https://github.com/heart-cannot-beat/marketai/issues/412) (slices). There is no switch of its own: the pages follow the ads-first switch. The group rule applies only to `ads_test` rounds; handoffs of `plan_first` rounds keep the single-ad rule of ADR 0012, and their recheck must stay when the pre-redesign pages are deleted. Acceptance: `docs/product/ads-first-step-3-acceptance.md`; migration, deploy order and rollback: `docs/product/ai-marketing-production-release.md` (“新开头第 3 步上线”).
- Competitor ad scan (竞品扫描: competitor list and Meta page confirmation, paid scans, observations, assessments, snapshots, planner advisories): `docs/product/competitor-scan-spec.md`, ADR 0014 and Epic [#265](https://github.com/heart-cannot-beat/marketai-archive/issues/265) (slices; release record and rollback in `docs/product/ai-marketing-production-release.md`).
- Image platforms as suppliers (Mage, Krea, Leonardo and Lovart beside OpenAI, Gemini and Seedream, each on the customer's own key; submit, keep the platform's request id, collect later by that id and never submit twice; choosing who makes the first batch): `docs/superpowers/specs/2026-12-18-image-platform-suppliers-design.md` and map [#362](https://github.com/heart-cannot-beat/marketai/issues/362) (slices; step-by-step plan in `docs/superpowers/plans/2026-12-18-image-platform-suppliers.md`). There is no switch: a platform is offered only once the Workspace has bound its key and the deployment has a price for it. Production has had a price for Krea since 2026-12-23 and for no other platform; gates and rollback per platform: `docs/product/ai-marketing-production-release.md` (“出图平台”). Only the image path whose recipe carries a `selection` is in scope.
