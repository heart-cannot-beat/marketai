# 通过就算核对 · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一张广告只在质检卡片上判断一次：点“通过”就记下核对，之后直接下载或拿去测试；花钱出的新图自动检查。

**Architecture:** 服务端加一份按广告的“复核”读数（`IdeasReview`）和一个“通过”命令；通过在一个事务里追加质检记录和核对记录，导出状态照旧由 `ideas_export.statuses` 推出来，只多两个原因（已打回、通过之后文案变了）。自动检查是一张只追加的“检查单”：API 在用户确认含检查的费用时写，Worker 在图出来后凭它受理一次检查。网页全部放在新开关后面，关掉时是今天的流程。

**Tech Stack:** FastAPI、SQLAlchemy、Alembic、后台 Worker（`app/platform/jobs.py`）；Next.js pages router、SWR、next-i18next、Jest、Playwright。

**Spec:** [`docs/superpowers/specs/2026-12-18-pass-is-check-design.md`](../specs/2026-12-18-pass-is-check-design.md)

**这份计划怎么用：** 6 块，一块一个 Issue、一个分支、一个 PR，按顺序做。P1 起都等 [#377](https://github.com/heart-cannot-beat/marketai/issues/377) 合并之后才开工：它改同一批卡片、打回页和出图按钮。开工时先按当时的 `main` 核对本文写到的文件和名字，有出入的在 Issue 上写明再做。

## Global Constraints

- 一个 Issue 一个分支 `claude/issue-<编号>-<slug>`，一个 PR。公开仓库只用 Acme Charge、Brightvolt、Northpeak、Kestrel Power 和 `*.example`。
- **开关。** 网页 `NEXT_PUBLIC_MARKETAI_PASS_IS_CHECK`，API `MARKETAI_PASS_IS_CHECK`，两处由 `build.env` 的同一个值给；Worker 不加变量，它只认检查单。只有新开头和梯子测试两个开关都开着时才生效：`config.PASS_IS_CHECK_ENABLED = TEST_LADDER_ENABLED and pass_is_check_switch_on()`，`env.passIsCheckEnabled`。关掉时，除了多出来的接口和空表，行为和今天完全一样。
- 导出的三个条件不变（ADR 0018 第 3 条）。照片仍按每张照片确认一次。检查判什么、怎么判不变，提示词不改。
- 质检记录、核对记录、检查单都只追加；不改写、不删除。
- 现有接口的返回不加字段；新内容走新接口。`AdReasonCode` 可以多三个值，只在开关打开时出现。
- 付费调用：单独预留、单独结算；受理时检查全部花费上限；同一张图不检查两次；检查失败不自动重来；不确定的不再发。
- Worker 只多一种受理：凭检查单受理那次出图的检查。它不能写检查单，不能改花费上限。
- 每个按工作区存取的数据都有“另一个工作区读不到、用不了”的负向测试。
- 两套文案（`web/locales/zh-CN`、`web/locales/en`）键一一对应；页面上不出现事实编号、检查项代号等内部编号；手机宽度可用。
- 迁移文件名：`zzzc380a1b2c3`、`zzzd381a1b2c3`，开工时先确认 `zzzb364a1b2c3` 仍是最新的 head。权限同时写进 `deploy/postgres/domain-tenant-roles.sql`。
- 合并前跑 `make verify`；动了 `web/` 的块再跑 `cd web && npm run verify && npm run inventory:licenses:check`。接口有变化时，`contracts/openapi/` 和 `web/lib/domain-client/generated/` 一并重新生成。
- Meta 写入保持关闭；`META_WRITE_ACCESS_TOKEN` 保持为空。

## Review Focus

设计没有逐条写、但用户最可能撞上的五种情况。每条的测试写在所属任务里。

1. **AI 正在写新的讲法时点通过。** 不能打断起草；这张广告没有新事实要记时照样通过，有的话说清楚“写完再点”，不报看不懂的错。测试在 Task 1.3。
2. **连着点好几张通过，它们用同一条事实。** 第一张会让项目版本加一，后面几张不能因此报“内容已更新，请刷新”。测试在 Task 1.3。
3. **页面开着的时候，别的标签页改了文案或来了新的检查。** 用户点通过时看到的不是现在的内容，要拒绝并重新读，不能把没看过的东西记成核对过。测试在 Task 1.3。
4. **确认费用之后、图出来之前，检查要用的 Key 被撤掉，或者花费上限用完了。** 图照样留下，不检查，卡片上给手动检查。测试在 Task 2.3。
5. **图刚出来，用户马上点“检查”，同时自动检查也要受理。** 只能检查一次、只收一次费。测试在 Task 2.3。

## 分块总表

总览 Issue：#378。

| 块 | Issue | 内容 | 依赖 | 设计 |
| --- | --- | --- | --- | --- |
| P0 | #379 | 设计、计划入库；ADR 0020 和 0018 的补充、费用合同第二个例外、相关文档加注；`CLAUDE.md` 加一条路由 | 无 | §6 |
| P1 | #380 | 后端：通过就算核对（开关、复核读数、通过命令、打回的和文案变了的不能导出） | P0、#377 | §5.2、§5.5、§5.7 |
| P2 | #381 | 后端：新图自动检查（含检查的报价和确认、检查单、Worker 受理、单张手动检查） | P1 | §5.8 |
| P3 | #382 | 网页：质检卡片、通过和确认通过、修改页、产品资料页 | P2 | §5.1、§5.3、§5.6、§5.7 |
| P4 | #383 | 网页：含检查的出图按钮、下载、拿去测试、第 2 和第 3 轮的出图 | P3 | §5.4、§5.8 |
| Z | #384 | 端到端、用户指南、教程、上线记录、打开开关 | P4 | §8 |

里程碑：**M1（P2 合并）** 后端齐了，开关关着，线上没有变化。**M2（P4）** 本地打开开关能走完整条路。**M3（Z）** 生产打开开关。

## 跨块的共同决定

设计 §7 留给实现者的几件事，在这里定下：

**D1 新开接口，不扩展旧的。** 旧的 `record_marketing_ad_qc` 照旧：打回仍用它；用它记的“通过”不产生核对记录（旧页面、开关关着时都走这里）。“确认通过”就是再调一次新命令。

**D2 一次通过记在哪里。** `marketing_ad_qc_marks` 加一列可空的 `covers_json`：`{"copy_hash": str, "check_id": str}`，是这次通过当时看到的文案和检查；旧命令写的是空。核对记录沿用 `marketing_ideas_export_records` 的 `verification`，`content_json` 多一项 `"qc_mark_id"` 指向那次通过。

**D3 什么时候要“确认通过”。** 最新一条是通过，并且还有一件“点通过能解决的事”没解决。点通过能解决的：

```python
SETTLED_BY_PASS = frozenset({"facts_unverified", "appearance_unconfirmed", "findings_open", "pass_outdated", "not_passed"})
```

所以以前的通过、之后改了文案的上传图、理解重新起草后事实又回到未核对，都落在同一条规则里。反过来，一张以前通过的图，如果它有自己的一次下载前核对（D4 的 `not_passed`），三个导出条件也都满足，就不用再点一次：设计 §5.7 说以前的核对记录照样有效。

**D4 三个新的不能导出的原因**，写进 `ideas_export.statuses`，所以下载、拿去测试、创意库、导出包、复用都自动照办（它们都从这里问）。三个都算 `draft`，都只在开关打开时出现：

- `rejected`：最新一条质检记录是打回。不拦“通过”（改主意可以直接点）。
- `pass_outdated`：最新一条是通过，但文案和那次通过时的不一样。只可能发生在上传的图上（系统出的图改文案会变成需要重出）。`covers_json` 为空的旧通过，拿上传时 `intent_json` 里的文案比；一样就不算变了。
- `not_passed`：没有质检记录，或者最新一条是 `covers_json` 为空的旧通过，又没有它自己的一次下载前核对。自己的核对：不带 `qc_mark_id`，不早于这张图（素材版本），`appearance` 或 `findings` 点到这张图，或 `facts` 点到它引用的事实；只确认照片或受众的不算。已经有 `REDO_REASONS` 或别的 `SETTLED_BY_PASS` 原因时不再写它，那些已经说清楚怎么办；`photo_unverified`、`check_*` 和它并列。

重出时（`ideas_revisions._corrections`）只有下载前核对里接受过的发现不写进要求，通过时接受的照样写，不看最新一条记录是什么：页面先准备好付费草稿，用户确认价格时才记打回。

**已冻结的轮次除外。** 一轮冻结之后才打回的图，不影响这一轮（上位设计 §5.2，本设计 §2“不做”）：`workflow.assert_ads_exportable`（那一轮的广告包）问的时候不算这三个原因，别的地方都算。`library_refusals` 为此多一个关键字参数 `qc: bool = True`。

状态只由 API 推出来：Worker 读不到核对记录（见 `workflow.assert_ads_exportable` 的说明），`auto_checks` 在 Worker 里跑的那部分不能去算状态。

**D5 卡片上那一句“哪里不对”。** 不改提示词。按这个顺序取第一个有的：页面已有说法的 `gate_reason`（`finding-gate-*`）；检查写的理由的第一句（服务端给 `text`，并且检查的语言和界面语言一致）；按检查项写死的一句（`review-problem-*`）。服务端的 `plain_line` 在句子里有内部编号、或长过 120 个字时不给 `text`。

**D6 检查费什么时候预留。** 图出来、受理检查时才预留，和首批一样；确认费用时只检查上限够不够、把数字写进检查单。

**D7 自动检查单独一个任务。** 图出来时在同一个事务里排一个 `marketing.auto_check` 任务，由它受理检查；不在存图的事务里直接受理，免得检查受理不了时连累已经付了钱的图。

## 文件

| 文件 | 管什么 |
| --- | --- |
| `app/marketing/ideas_review.py`（新） | 复核读数和通过命令；哪些原因拦住通过；一句话的问题说明 |
| `app/marketing/ideas_qc.py` | 文案的取法和哈希；给 `statuses` 的两个原因；打回照旧 |
| `app/marketing/ideas_export.py` | `statuses` 多两个原因；从 `verify` 抽出 `record_verification` |
| `app/marketing/auto_checks.py`（新） | 含检查的报价、确认出图、检查单、Worker 受理 |
| `app/marketing/ideas_checks.py` | 单张检查；自动检查在路上的图不算“没检查” |
| `web/lib/ideas/review.ts`（新） | 复核读数的取用：问题一行、下载分成“能下的”和“差什么的” |
| `web/hooks/ideas/useIdeasReview.ts`（新） | 读复核、点通过（排队，一个一个发） |
| `web/hooks/ideas/useAdDownload.ts`（新） | 从 `CheckSheet` 抽出来的下载和保存，两处共用 |
| `web/components/ideas/AdReview.tsx`（新） | 卡片和修改页共用的：文案、问题、拿不准、用到的事实、照片没确认 |
| `web/components/ideas/CheckOne.tsx`（新） | 一张图的“检查 · 最多 $X” / “再检查一次” |
| `web/components/ideas/DownloadLeftOut.tsx`（新） | 下载按钮上方：哪几张还不能下载、差什么、去哪处理 |

---

## P0 设计和计划入库

### Task 0.1

**Files:** 新增 spec、plan；Modify `docs/adr/0020-…md`、`docs/adr/0018-…md`、`docs/architecture/subscription-entitlement-usage-cost-ownership.md` §11、`docs/superpowers/specs/2026-12-07-test-ladder-design.md`（§3、§5.2、§8 第 2 条）、`docs/superpowers/specs/2026-11-16-ads-first-opening-design.md` §5.3、`docs/product/ai-marketing-testing-spec.md` §6、`CONTEXT.md`、`CLAUDE.md`

- [ ] 按设计 §6 改完上面这些文档，每处都写明“新开关打开后”。
- [ ] `make verify` 通过；新加的链接都能打开；`grep` 不出现真实品牌、工作区和域名。
- [ ] 提交，开 PR（Closes P0 的 Issue）。

---

## P1 后端：通过就算核对

### Task 1.1 开关和质检记录的新列

**Files:** Modify `app/config.py`、`app/marketing/models.py`、`deploy/vps/compose.yml`（api 一处）、`docker-compose.ads-first.yml`、`deploy/railway/env/api.env.contract`；Create `migrations/versions/zzzc380a1b2c3_marketing_qc_mark_covers.py`；Test `tests/test_marketing_ideas_qc.py`

**Interfaces — Produces:** `config.PASS_IS_CHECK_ENABLED: bool`；`MarketingAdQcMarkRecord.covers_json: dict | None`

- [ ] **Step 1: 写失败的测试**

```python
def test_pass_is_check_needs_the_ladder_too(self):
    for ladder, own, expected in (("true", "true", True), ("true", "", False), ("", "true", False), ("'true'", "'true'", True)):
        with mock.patch.dict("os.environ", {"MARKETAI_TEST_LADDER": ladder, "MARKETAI_PASS_IS_CHECK": own}):
            self.assertIs(config.ladder_switch_on() and config.pass_is_check_switch_on(), expected)

def test_a_mark_made_by_the_old_command_covers_nothing(self):
    mark = ideas_qc.record(self.session, self.ctx, self.row, self.ad_id, "passed", [], "")
    self.assertIsNone(mark.covers_json)
```

- [ ] **Step 2:** `pytest tests/test_marketing_ideas_qc.py -q` → 两条失败（没有这个函数、没有这一列）。
- [ ] **Step 3: 实现。** `pass_is_check_switch_on()` 和 `ladder_switch_on()` 同样的取值规则。迁移只加一列可空 JSON；表的授权是整表的，不用改权限。降级时如果有非空的 `covers_json` 就拒绝（照 `zzx315a1b2c3` 的写法，先关 `row_security`）。
- [ ] **Step 4:** 同一条命令通过；`make migration-check` 通过。
- [ ] **Step 5:** 提交。

### Task 1.2 打回的、文案变了的不能导出

**Files:** Modify `app/marketing/ideas_qc.py`、`app/marketing/ideas_export.py`（`statuses`、`library_refusals`）、`app/marketing/workflow.py`（`assert_ads_exportable`）、`app/marketing/ideas_contracts.py`（`AdReasonCode`）；Test `tests/test_marketing_ideas_qc.py`、`tests/test_library_export_gate.py`、`tests/test_marketing_ladder_start.py`

**Interfaces — Produces（在 `ideas_qc.py`）:**

```python
def copy_of(row, recipe) -> dict                       # {"headline": str, "body_copy": str}：想法里这个位置现在的文案；位置没了就用配方里的
def copy_hash(copy: dict) -> str                       # service.digest
def export_reasons(session, ctx, row, ads, verifications) -> dict[str, str]   # 素材版本 id -> "rejected" | "pass_outdated" | "not_passed"；开关关着时返回 {}
```

- [ ] **Step 1: 写失败的测试**（都带 `mock.patch.object(config, "PASS_IS_CHECK_ENABLED", True)`，最后一条除外）
  - `test_a_rejected_ad_is_not_exportable_anywhere`：一张可导出的图打回后，`ad_status` 的 `reasons` 里有 `rejected`、`status == "draft"`；`library_refusals` 列出它；创意库单张下载和导出包都是 409 `ads_not_exportable`。
  - `test_passing_again_after_a_rejection_restores_it`：再记一条通过后，`rejected` 没了。
  - `test_rejecting_keeps_the_facts_checked`：打回后事实的 `confirmation` 仍是 `confirmed`。
  - `test_an_unmarked_ad_keeps_todays_rule`：没有质检记录、按下载前核对核对过的图仍是 `exportable`。
  - `test_an_uploaded_ad_whose_copy_changed_after_the_pass_is_outdated`：带 `covers_json` 的通过，改文案后出现 `pass_outdated`；把文案改回原样后没有。
  - `test_an_old_pass_of_an_upload_compares_with_the_copy_it_was_placed_with`：`covers_json` 为空时，文案没变过的不出现 `pass_outdated`，变过的出现。
  - `test_take_to_test_names_a_passed_ad_whose_copy_changed`：梯子第 1 轮的报价是 `ads_not_exportable`，`params.ads` 里有这一张，不悄悄去掉。
  - `test_a_frozen_round_is_not_affected_by_a_later_rejection`：小轮冻结之后打回其中一张，这一轮的广告包照样能打、能下载；创意库单独下载这张被拒绝。
  - `test_with_the_switch_off_nothing_changes`：开关关着时，打回的图状态和今天一样。
- [ ] **Step 2:** 跑这三个文件，新测试失败。
- [ ] **Step 3: 实现。** `statuses` 里延迟引入 `ideas_qc`（它已经引入 `ideas_export`，避免循环）。
- [ ] **Step 4:** 三个文件全部通过。
- [ ] **Step 5:** 提交。

### Task 1.3 通过命令

**Files:** Create `app/marketing/ideas_review.py`；Modify `app/marketing/ideas_export.py`（从 `verify` 抽出 `record_verification`）、`app/marketing/ideas_contracts.py`、`app/marketing/ideas_api.py`；Test `tests/test_marketing_ideas_review.py`（新）

**Interfaces — Produces:**

```python
# ideas_export.py
def record_verification(session, ctx, row, *, facts=(), appearance=(), findings=(), photos=(), audience=None,
                        qc_mark_id: str | None = None) -> MarketingIdeasExportRecord
# ideas_review.py
SETTLED_BY_PASS: frozenset[str]                         # D3；定义在 ideas_export.py
def blocks_pass(reasons: list[dict]) -> str | None      # IdeasReviewAd.blocked_by；None 表示能通过
def pass_ad(session, ctx, row, asset_version_id: str, *, copy_hash: str, check_id: str) -> MarketingAdQcMarkRecord
```

接口：`POST /api/v1/marketing/ideas/{project_id}/ads/{asset_version_id}/pass`，`operation_id="pass_marketing_ad"`，幂等，不要 `If-Match`，返回 `IdeasReview`（Task 1.4），ETag 是项目版本。

```python
class PassAd(Document):
    """用户看到了“通过就表示核对”的说明，并且看着这版文案和这次检查点的通过。"""
    notice: Literal["pass_is_check"]
    copy_hash: str = Field(min_length=64, max_length=64)
    check_id: str = Field(min_length=1, max_length=64)
```

`blocks_pass` 的结果（按这个先后取第一个）：`needs_redo`（任何 `REDO_REASONS`）、`check_in_progress`（含 `image_check_in_progress`）、`check_uncertain`、`check_failed`、`check_missing`、`check_outdated`。`photo_unverified`、`rejected` 和 `SETTLED_BY_PASS` 都不拦。

- [ ] **Step 1: 写失败的测试**
  - `test_every_reason_is_placed`：`AdReasonCode` 的每个值，要么被 `blocks_pass` 拦住，要么属于 `SETTLED_BY_PASS | {"photo_unverified", "rejected"}`，不多不少。
  - `test_a_pass_makes_the_ad_exportable`：没用照片、有一条 `fail` 和两条 `unknown` 的图，一次通过后 `status == "exportable"`；引用的事实都是 `confirmed`；多一条质检记录（`covers_json` 是请求里那两项）和一条核对记录（`qc_mark_id` 指向它）；发布了一个产品版本。
  - `test_a_pass_with_an_unchecked_photo_waits_for_the_photo`：通过成功，剩下的原因只有 `photo_unverified`；确认照片后变成 `exportable`，不用再通过。
  - `test_a_photo_ad_records_no_appearance`：用了照片的图，核对记录的 `appearance` 为空（照片管外观，沿用 `verify` 的规则）。
  - `test_passing_is_refused_when_it_would_not_help`：六种拦住的情况各一例，409 `ad_not_passable`，`params.blocked_by` 是对应的值；没有新记录。
  - `test_the_second_ad_on_the_same_facts_passes_without_a_refresh`（Review Focus 2）：连着通过两张引用同一条事实的图，都成功；第二次项目版本不变。
  - `test_passing_while_ideas_are_being_drafted`（Review Focus 1）：有起草调用在进行时，没有新事实要记的通过成功，项目版本不变，起草照常完成；有新事实要记的是 409 `planning_in_progress`，没有新记录。
  - `test_a_pass_of_something_else_is_refused`（Review Focus 3）：`copy_hash` 或 `check_id` 和现在的不一样时 409 `ad_changed`，没有新记录。
  - `test_passing_twice_records_once`：同一个幂等键重放、或者换一个键但这次通过已经算数时，记录数不变。
  - `test_an_old_pass_is_confirmed_by_passing_again`：旧命令记的通过之后调新命令，多一条带 `covers_json` 的记录和一条核对记录。
  - `test_the_switch_off_refuses`：409 `pass_is_check_off`，没有新记录。
  - `test_another_workspace_cannot_pass`：404，两边都没有新记录；非成员 403。
- [ ] **Step 2:** `pytest tests/test_marketing_ideas_review.py -q` → 失败。
- [ ] **Step 3: 实现。** 先锁项目行再读（照 `ideas_qc.record`）。`verify` 改成先做它今天的校验再调 `record_verification`，行为不变。从通过来的核对：只有理解真的变了（有事实从未核对变成已核对）才 `service.advance`，没变就记在当前版本上，所以不受正在进行的起草影响。审计事件：`marketing.ad_qc_recorded` 多一项 `verification_id`，`marketing.ideas_verified` 照旧。
- [ ] **Step 4:** 新文件和 `tests/test_marketing_ideas_export.py`、`tests/test_marketing_ideas_qc.py` 全部通过。
- [ ] **Step 5:** 提交。

### Task 1.4 复核读数

**Files:** Modify `app/marketing/ideas_review.py`、`app/marketing/ideas_contracts.py`、`app/marketing/ideas_api.py`，重新生成合同；Test `tests/test_marketing_ideas_review.py`

**Interfaces — Produces:** `GET /api/v1/marketing/ideas/{project_id}/review`，`operation_id="get_marketing_ideas_review"`；`review_dict(session, ctx, row) -> dict`；`plain_line(finding: dict, understanding: dict) -> str | None`。开关关着时也能读（不产生记录）。

```python
class IdeasReviewFinding(Document):
    check_id: str
    gate_reason: str | None = None
    text: str | None = None          # D5；没有合适的句子就不给
    language: str                    # text 的语言

class IdeasReviewFact(Document):
    id: str
    statement: str
    source_quote: str
    checked: bool

class IdeasReviewAd(Document):
    asset_version_id: str
    pass_state: Literal["none", "counts", "confirm_again", "rejected"]
    blocked_by: Literal["needs_redo", "check_in_progress", "check_uncertain", "check_failed", "check_missing",
                        "check_outdated", "planning_in_progress"] | None = None
    headline: str
    body_copy: str
    copy_hash: str
    check_id: str | None = None      # 最新一次有结果的检查
    problems: list[IdeasReviewFinding]   # 状态是 fail 的
    unsure: list[IdeasReviewFinding]     # 状态是 unknown 的
    facts: list[IdeasReviewFact]         # 这张引用的事实
    exportable: bool
    reasons: list[AdReason]              # 和 ads[].reasons 同一份

class IdeasReview(Document):
    project_id: str
    revision: int
    ads: list[IdeasReviewAd]
```

- [ ] **Step 1: 写失败的测试**
  - `test_pass_states`：没记过、算数的通过、旧的通过（事实未核对）、打回，各是 `none` / `counts` / `confirm_again` / `rejected`。
  - `test_facts_back_to_unchecked_ask_to_confirm_again`：通过之后理解重新起草、同一条事实回到未核对时是 `confirm_again`，再通过后是 `counts`。
  - `test_an_old_pass_already_verified_elsewhere_counts`：旧的通过，之后在下载前核对里核对完的，是 `counts`。
  - `test_planning_blocks_only_a_pass_that_would_check_new_facts`。
  - `test_problems_and_unsure_are_split`：`fail` 进 `problems`，`unknown` 进 `unsure`，`pass` 哪儿都不进。
  - `test_plain_line`：`"参考图是两孔插头，图里画成了三孔。请改。"` → `"参考图是两孔插头，图里画成了三孔。"`；含事实 id、`product_fidelity` 这样的代号、`fact_ids`、或超过 120 字的 → `None`；空理由 → `None`。
  - `test_uploaded_ads_show_the_copy_as_it_is_now`。
  - `test_another_workspace_reads_nothing`：404。
- [ ] **Step 2:** 失败。 **Step 3:** 实现。 **Step 4:** 通过；重新生成合同后 `tests/test_openapi_generation.py` 通过。 **Step 5:** 提交，`make verify`，开 PR。

---

## P2 后端：新图自动检查

### Task 2.1 检查单

**Files:** Modify `app/marketing/models.py`、`deploy/postgres/domain-tenant-roles.sql`；Create `migrations/versions/zzzd381a1b2c3_marketing_image_check_orders.py`；Test `tests/test_postgres_runtime_wiring.py`、`tests/test_marketing_auto_checks.py`（新）

**Interfaces — Produces:** `MarketingImageCheckOrderRecord`，表 `marketing_image_check_orders`：`id`（前缀 `mico`）、`workspace_id`、`project_id`、`generation_run_id`（和工作区一起唯一，外键到 `generation_runs`）、`execution_mode`、`quantity`（≥1）、`provider`、`model`、`unit_maximum`、`maximum_cost`、`quote_hash`、`actor_id`、`created_at`。

- [ ] **Step 1: 写失败的测试**（PostgreSQL 的写在 wiring 文件里）
  - `test_worker_cannot_order_an_image_check`：以 Worker 角色 INSERT 检查单 → 权限不足；SELECT 可以；UPDATE、DELETE 两个角色都不行。
  - `test_worker_still_cannot_change_the_guardrail`：照旧。
  - `test_check_orders_stay_in_their_workspace`：另一个工作区读不到、插不进。
- [ ] **Step 2–4:** 失败 → 加表（RLS 启用并强制、`tenant_isolation`；API `SELECT, INSERT`，Worker 和只读 `SELECT`）→ 通过。降级时有行就拒绝。
- [ ] **Step 5:** 提交。

### Task 2.2 含检查的报价和确认出图

**Files:** Create `app/marketing/auto_checks.py`；Modify `app/marketing/ideas_contracts.py`、`app/marketing/ideas_api.py`；Test `tests/test_marketing_auto_checks.py`

**Interfaces — Consumes:** `first_batch.check_unit(session, ctx, mode)`、`generation.submission.submit_generation(...)`、`selection.check_budget`、`selection.check_guardrail`。
**Produces:**

- `GET /marketing/ideas/{project_id}/image-quotes/{preview_id}`，`get_marketing_ideas_image_quote` → `IdeasImageQuote`
- `POST /marketing/ideas/{project_id}/image-runs`，`start_marketing_ideas_image`，幂等，`If-Match` 是草稿版本；body `StartIdeasImage {preview_id, preview_hash, quote_hash}` → `IdeasImageStarted {operation_id, generation_run_id, checked: bool}`

```python
class IdeasImageQuote(Document):
    preview_id: str
    quantity: int
    image_maximum_cost: str          # 预览里的数，原样
    check_included: bool
    check_unavailable_reason: str | None = None   # check_included 为 False 时一定有
    check_maximum_cost: str          # 不含检查时是 "0"
    maximum_cost: str                # 按钮上的数 = 两项之和
    currency: Literal["USD"]
    quote_hash: str
```

- [ ] **Step 1: 写失败的测试**
  - `test_the_quote_adds_one_check_per_image`：出图最高 `0.30`、检查单价 `0.10`、一张图 → `maximum_cost == "0.40"`（按现有的金额格式），`check_included` 为真。
  - `test_no_key_for_checks_still_quotes_the_image`：`check_included` 为假、原因 `credential_required`、`maximum_cost` 等于出图的数。
  - `test_no_room_for_the_check_still_quotes_the_image`：花费上限够出图、不够再加检查 → 为假，原因是花费上限那个码。
  - `test_confirming_orders_the_check`：确认后有一次出图、一张检查单，检查单的数等于报价里的数；没有检查调用、没有检查的预留。
  - `test_confirming_without_a_check_orders_nothing`：`checked` 为假，没有检查单，图照样出。
  - `test_a_changed_quote_is_refused`：报价之后检查单价变了，或 Key 没了 → 409 `image_quote_changed`，没有出图、没有检查单。
  - `test_replaying_the_confirmation_makes_one_image`：同一个幂等键两次 → 一次出图、一张检查单。
  - `test_a_preview_of_other_ideas_is_not_found`：别的项目、别的工作区、不是广告想法的预览 → 404。
  - `test_the_switch_off_refuses`：409 `pass_is_check_off`；旧的 `submit_generation_run` 不产生检查单。
- [ ] **Step 2–5:** 失败 → 实现（一个事务里先核对报价再出图再写检查单；出图的幂等键从本命令的键派生）→ 通过 → 提交。

### Task 2.3 Worker 受理

**Files:** Modify `app/marketing/auto_checks.py`、`app/marketing/ideas_checks.py`、`app/generation/paid_execution.py`（`_sync_operation`，`_notify_first_batch` 旁边）、`app/worker_runtime.py`、`app/platform/job_policy.py`；Test `tests/test_marketing_auto_checks.py`、`tests/test_postgres_runtime_wiring.py`

**Interfaces — Produces:**

```python
JOB_TYPE = "marketing.auto_check"                       # 任务资源是那次出图；payload {"order_id"}
def notify(session, ctx, run) -> None                   # 有检查单、并且有图已经出来时排任务
def run_admit(ctx, order_id: str) -> None               # @runs_as(WORKER_ROLE)
def expected(session, ctx, project_id) -> set[str]      # 图已出来、受理任务还没跑完、还没有检查的素材版本
# ideas_checks.py
def admit_for_order(session, ctx, row, order, asset_version_ids) -> list
```

受理的条件，全部满足才受理，否则记一条 `marketing.ideas_auto_check_skipped`（`details` 带 `order_id`、`code`）并正常结束：检查单属于这次出图和这个项目；这张图的出图条目是 `succeeded` 或 `reused`（被出图时的检查拦下的不查，反正要重出）；这张图从来没有过检查，失败过的也算有过；现在的检查单价不高于检查单上的；已受理的张数加这次不超过 `quantity`；`mode_capability` 没有原因；花费上限够。

- [ ] **Step 1: 写失败的测试**
  - `test_an_ordered_image_is_checked_once_when_made`：图出来 → 有一次检查，自己的 Operation、Job、预留，最高费用等于检查单单价；任务重跑一次，仍是一次。
  - `test_the_admission_runs_without_the_user`：只跑 Worker，不调任何接口，也会受理。
  - `test_no_image_no_check`：出图失败、取消、不确定 → 没有检查、没有检查费。
  - `test_a_blocked_image_is_not_checked`。
  - `test_a_failed_check_is_not_sent_again`：检查失败后再触发 → 没有第二次。
  - `test_key_gone_before_the_image_arrives`（Review Focus 4）：图照样成功、出图照常结算；没有检查；有一条 `skipped`，`code == "credential_required"`。
  - `test_spend_limit_used_up_before_the_image_arrives`（Review Focus 4）：同上，原因是花费上限那个码。
  - `test_a_dearer_check_is_not_admitted`：单价涨了 → 不受理。
  - `test_manual_and_automatic_do_not_check_twice`（Review Focus 5）：受理任务排着时，`start_marketing_ideas_checks` 的报价不含这张图；手动检查先受理了，自动的就不再受理。
  - `test_images_without_an_order_are_left_alone`：上传、裁剪旋转、旧接口出的图 → 没有检查。
  - `test_worker_admits_an_ordered_check_under_its_own_role`（PostgreSQL）。
- [ ] **Step 2–5:** 失败 → 实现（受理前先 `_lock` 项目行；重试规则和 `marketing.first_batch` 一样；受理失败不影响出图那个事务）→ 通过 → 提交。

### Task 2.4 单张手动检查，复核读数里的检查

**Files:** Modify `app/marketing/ideas_checks.py`、`app/marketing/ideas_contracts.py`、`app/marketing/ideas_api.py`、`app/marketing/ideas_review.py`、`app/marketing/ladder_generation.py`，重新生成合同；Test `tests/test_marketing_ideas_checks.py`、`tests/test_marketing_ideas_review.py`、`tests/test_marketing_ladder_generation.py`

**Interfaces — Produces:** `get_marketing_ideas_checks_quote` 多一个可选参数 `asset_version_id`；`StartIdeasChecks.asset_version_id: str | None = None`；`IdeasReview` 多 `check: IdeasReviewCheck {available: bool, unavailable_reason: str | None, maximum_cost: str}`（一张图手动检查一次的数）。P2 合并前没有页面读 `IdeasReview`，所以可以直接加。

- [ ] **Step 1: 写失败的测试**
  - `test_one_ad_can_be_checked_alone`：三张没检查的，带 `asset_version_id` 的报价 `quantity == 1`，确认后只多一次检查。
  - `test_a_failed_check_can_be_asked_again`：`retry_of_id` 指向失败的那次。
  - `test_an_expected_check_reads_as_in_progress`：图刚出来、受理任务还没跑时，`blocked_by == "check_in_progress"`；任务跑完没受理的是 `check_missing`。
  - `test_ladder_quote_does_not_count_an_ordered_check_twice`：在路上的、带检查单的图，不再算进“没检查的图”。
- [ ] **Step 2–5:** 失败 → 实现 → 通过 → 提交，`make verify`，开 PR。

---

## P3 网页：卡片、通过、产品资料

### Task 3.1 开关、读数和通过

**Files:** Create `web/lib/ideas/review.ts`、`web/hooks/ideas/useIdeasReview.ts`；Modify `web/lib/env.ts`、`web/lib/domain-client/gateway.ts`、`deploy/docker/Dockerfile.web`、`deploy/railway/Dockerfile.web`、`deploy/vps/compose.yml`（web 的构建参数）、`deploy/railway/env/web.env.contract`；Test `web/__tests__/hooks/ideas/use-ideas-review.spec.tsx`、`web/__tests__/components/ideas/review-model.spec.ts`

**Interfaces — Produces:**

```ts
export type ReviewAd = components['schemas']['IdeasReviewAd'];
export function problemLine(t: TFunction, uiLanguage: string, finding: ReviewFinding): string;   // D5
export interface UseIdeasReview {
  byAd: Map<string, ReviewAd>;
  check: IdeasReview['check'] | undefined;
  isLoading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
  pass: (assetVersionId: string) => Promise<void>;   // 失败时抛 QcFailed
}
export function useIdeasReview(projectId: string, detail: IdeasDetail | undefined, enabled: boolean): UseIdeasReview;
```

- [ ] **Step 1: 写失败的测试**
  - `asks for nothing while the switch is off`
  - `sends the copy and check the card showed`：请求体是 `{notice: 'pass_is_check', copy_hash, check_id}`，取自点的时候屏幕上那一份。
  - `sends passes one at a time and reads the ideas again after each`：详情的版本跟上，接着改主张不会报版本过期。
  - `reads the review again when a pass is refused with ad_changed`
  - `repeats the same action after a lost answer`：同一个 action id。
  - `keeps reading while a check is on its way`：有 `check_in_progress` 时按详情的轮询间隔重读，没有时停。
  - `problemLine` 的三种取法和两种回退（语言不一致、没有 `text`）。
- [ ] **Step 2–5:** 失败 → 实现（排队和幂等照 `useIdeasQc.record`）→ 通过 → 提交。

### Task 3.2 卡片和修改页

**Files:** Create `web/components/ideas/AdReview.tsx`、`web/components/ideas/CheckOne.tsx`；Modify `AdCard.tsx`、`QcButtons.tsx`、`IdeasPage.tsx`、`EditAd.tsx`、`web/locales/{zh-CN,en}/ideas.json`；Test `web/__tests__/components/ideas/ad-review.spec.tsx`（新）、`ideas-page.spec.tsx`、`edit-ad.spec.tsx`

**文案（原样使用；英文键一一对应；带 `{{count}}` 的照现有做法另加 `_one` 一条）：**

| 键 | zh-CN | en |
| --- | --- | --- |
| `review-notice` | 点“通过”，就表示图上和文案里的说法属实、产品画得对。它用到的事实会记为已核对。 | Passing an ad means what it says is true and the product looks right. The facts it uses are marked as checked. |
| `review-clear` | 检查没发现问题 | The check found nothing wrong |
| `review-unsure` | 有 {{count}} 处检查拿不准，要靠你看 | The check wasn't sure about {{count}} things, so have a look |
| `review-facts` | 这张用到的事实（{{count}} 条） | Facts this ad uses ({{count}}) |
| `review-confirm-again` | 已通过，之后有变化，要再确认一次 | Passed before, but something has changed since. Confirm it again |
| `review-confirm-pass` | 确认通过 | Confirm pass |
| `review-photo-unconfirmed` / `review-photo-link` | 它用到的一张产品照片还没确认 / 去确认照片 | A product photo it uses isn't confirmed yet / Confirm the photo |
| `review-blocked-needs_redo` | 这张要重出，不能通过 | This one has to be made again before it can pass |
| `review-blocked-check_missing` | 还没检查，检查完才能通过 | Not checked yet. It can pass once it has been checked |
| `review-blocked-check_in_progress` | 正在检查，有结果就能通过 | Being checked. It can pass once the result is in |
| `review-blocked-check_failed` | 检查没成功，再检查一次才能通过 | The check didn't finish. Check it again before passing |
| `review-blocked-check_uncertain` | 检查的结果还不确定，核对之后才能通过 | The check's outcome is unclear. Reconcile it before passing |
| `review-blocked-check_outdated` | 检查之后它用到的事实变了，这张要重出 | A fact it uses changed after the check, so it has to be made again |
| `review-blocked-planning_in_progress` | AI 正在写新的广告，写完再点通过 | AI is writing new ads. Pass this one when it's done |
| `review-changed` | 这张刚刚有变化，已经换成最新的，请再看一眼 | This ad just changed. The latest version is shown, so look again |
| `check-one` / `check-again` | 检查 · 最多 {{cost}} / 再检查一次 · 最多 {{cost}} | Check · up to {{cost}} / Check again · up to {{cost}} |

`review-problem-*`（检查没通过、又没有更具体的话时用）：`file_valid` 图片打不开，或不是这一版 / The image can't be opened or isn't this version；`product_fidelity` 产品画得和参考图不一样 / The product doesn't match its photo；`facts_supported` 图里有说法找不到事实支持 / The image makes a claim no fact supports；`proposition_clear` 主张说得不清楚 / The claim isn't clear；`expression_realized` 讲法没有画出来 / The image doesn't show its way of telling；`copy_consistent` 图里的字和文案不一样 / The words in the image differ from the copy；`language_correct` 图里的文字语言不对 / The text is in the wrong language；`brand_style` 和品牌要求不一致 / It doesn't follow the brand rules；`text_readable` 图里有字看不清 / Some text can't be read。不认识的检查项（广告自己的检查清单）用它的说明原文。

- [ ] **Step 1: 写失败的测试**
  - `shows the picture's headline, body and one line per failed check`；没有 `ideas-ad-findings` 那一句。
  - `says nothing is wrong only when nothing is failed or unsure`：有拿不准的时候不出现 `review-clear`。
  - `folds the unsure checks and the facts away, and passes without opening them`
  - `passes an ad with a failed check`
  - `says why each blocked ad cannot pass`：七种各一例；需要重出的不给检查按钮。
  - `offers a check only where one can be asked for`：没检查、检查失败才有 `CheckOne`；点了之后的报价比卡片上的数高时，先显示新的数，不直接开始。
  - `confirms an old pass in place`：显示 `review-confirm-again` 和“确认通过”，点了之后变成已通过。
  - `links to the photo that is not confirmed`，通过按钮仍能点。
  - `shows the notice once, above the cards`
  - `shows no internal ids`：检查理由里带代号的夹具，页面上找不到那个代号。
  - `keeps the old card while the switch is off`：现有断言不改也能过。
- [ ] **Step 2–5:** 失败 → 实现（`AdReview` 同时用在 `EditAd`，修改页不再列 `FindingList`；拒绝的原因和按钮用 `aria-describedby` 连上）→ 通过 → 提交。

### Task 3.3 产品资料页

**Files:** Modify `ProductProfile.tsx`、`ProductPanel.tsx`、两套文案；Test `product-profile.spec.tsx`

新文案：`profile-fact-checked-by-pass` 已核对（通过广告时）/ Checked when you passed an ad；`profile-facts-intro-pass` 事实在你通过用到它的广告时记为已核对。没被用到的不用管。/ A fact is marked as checked when you pass an ad that uses it. Leave the others alone.

- [ ] **Step 1: 写失败的测试**：`a fact has no unchecked mark and no confirm button`；`a checked fact says so in small print`；`the audience keeps its mark and button`；`changing a checked fact drops the line and says which ads need making again`；`keeps the old page while the switch is off`。
- [ ] **Step 2–5:** 失败 → 实现 → 通过 → 提交，跑两套 verify，开 PR。

---

## P4 网页：出图按钮、下载、拿去测试

### Task 4.1 含检查的出图按钮

**Files:** Modify `web/hooks/ideas/usePaidImage.ts`、`useIdeasCommands.ts`、`PaidImageAction.tsx`、`gateway.ts`、两套文案；Test `use-paid-image.spec.tsx`、`paid-image-gems.spec.tsx`、`ideas-actions.spec.tsx`

**Interfaces — Produces:** `PaidPhase` 的 `quoted`、`submitting` 多一项 `quote: IdeasImageQuote | null`（开关关着时是 `null`，按钮照旧读预览的数）。

文案：`paid-cost-with-check` {{cost}}（含检查）/ {{cost}} (check included)；`paid-no-check` 这张图出来后不能自动检查：{{reason}} / This image can't be checked automatically: {{reason}}。

- [ ] **Step 1: 写失败的测试**：`the button carries the total and says the check is included`（`0.30` 加 `0.10` 显示 `0.40`，只显示服务端给的和，页面自己不相加）；`says why when the check is not included`，按钮上的数不含检查，图仍能出；`confirms with the quote's hash`；`quotes again when the server says the quote changed`；`a platform's units count the image only`；`every paid button goes through it`（出这张图、再试一次、按意见重出、打回并重出、花钱的图片工具）；`keeps the old submit while the switch is off`。
- [ ] **Step 2–5:** 失败 → 实现（#377 加的供应商和模型那一行不动，“含检查”在它旁边）→ 通过 → 提交。

### Task 4.2 下载

**Files:** Create `web/hooks/ideas/useAdDownload.ts`、`web/components/ideas/DownloadLeftOut.tsx`；Modify `CheckSheet.tsx`（改用这个 hook，行为不变）、`QcBar.tsx`、`IdeasPage.tsx`、`web/lib/ideas/review.ts`、两套文案；Test `ad-download.spec.tsx`（新）、`check-sheet.spec.tsx`、`ideas-page.spec.tsx`

**Interfaces — Produces:**

```ts
export type LeftOut = { id: string; why: 'needs_redo' | 'confirm_again' | 'check' | 'photo'; goTo: 'edit' | 'card' | 'photos' };
export function downloadSplit(ads: Iterable<ReviewAd>): { ready: string[]; left: LeftOut[] };   // 只看通过了的；why 按上面的先后取第一个
```

- [ ] **Step 1: 写失败的测试**：`downloads the passed ads that can leave, without the check sheet`；`says which passed ads stay behind, why and where to fix each`，每张用小图认，不用编号；`downloads nothing and says so when none can leave`；`a refused download reads the ads again`；`?check=1 opens the ideas while the switch is on`；`the check sheet behaves as before while the switch is off`。
- [ ] **Step 2–5:** 失败 → 实现 → 通过 → 提交。

### Task 4.3 拿去测试和第 2、3 轮的出图

**Files:** Modify `web/components/tests/LadderStart.tsx`、`LadderRoundStart.tsx`、`LadderQuote.tsx`、`web/hooks/tests/useLadderMake.ts`、两套文案；Test `web/__tests__/hooks/tests/ladder-make.spec.tsx`、`web/__tests__/components/tests/ladder-start.spec.tsx`、`ladder-round-start.spec.tsx`

- [ ] **Step 1: 写失败的测试**
  - `refuses to start and lists each ad, what it lacks and what to do`：确认照片、确认通过，或者打回这张；链接去广告想法页，不再是 `?check=1`。
  - `starts no check for pictures whose check was ordered`：用 `image-runs` 出图后，等这些图有了检查或变成 `check_missing` 再往下；只为剩下的、没检查过的图调 `startMarketingIdeasChecks`。
  - `reads the checks quote again once when it changed under it`
  - `the button's number is the ladder quote's, unchanged`：不再加一次检查费。
  - `keeps today's order of calls while the switch is off`
- [ ] **Step 2–5:** 失败 → 实现 → 通过 → 提交，跑两套 verify，开 PR。

---

## Z 上线

### Task Z.1

**Files:** Create `web/e2e/ads-first/pass-is-check.spec.ts`、`docs/product/pass-is-check-acceptance.md`；Modify `Makefile`（`pass-is-check-e2e`）、`docker-compose.ads-first.yml`、`docs/user-guide.md`、`docs/tutorials/ads-first-tutorial.html`、`docs/product/ai-marketing-production-release.md`

- [ ] **端到端**（本地 Compose、示例模式、虚构的 Acme Charge）：首批出来 → 通过两张、打回一张 → 直接下载，拿到的正是通过的那两张 → 重出打回的那张，不点检查也有检查结果 → 通过 → 拿去测试建成第 1 轮。再用关着开关的网页跑一遍 `make test-ladder-e2e`，不改它的断言。
- [ ] 设计 §8 的 14 条逐条写进验收文档：每条对应哪个测试或哪一步，没有覆盖的直说。
- [ ] 用户指南和教程改成新流程；上线记录写两个迁移、开关怎么开怎么关、回滚（关开关后重新打包网页并重启 API；已记的核对照样有效；检查单留着没有影响）、打开开关那一刻已经开着的旧页面要刷新。
- [ ] 部署由维护者说了才做：先带着关掉的开关部署，跑完发布检查，再在 `/srv/ads/build.env` 加 `NEXT_PUBLIC_MARKETAI_PASS_IS_CHECK='true'` 重新部署。真实的付费验证（出一张图加一次检查）要先报最高费用、等维护者同意。

## 设计对照

| 设计 | 任务 |
| --- | --- |
| §5.1 卡片 | 1.4、3.2 |
| §5.2 通过时记下什么、什么时候不能通过 | 1.3、3.2 |
| §5.3 产品照片 | 1.3、3.2、4.2 |
| §5.4 下载和拿去测试 | 1.2、4.2、4.3 |
| §5.5 改主意、改事实 | 1.2、1.4 |
| §5.6 产品资料页 | 3.3 |
| §5.7 通过之后又变了 | 1.2、1.4、3.2 |
| §5.8 自动检查 | 2.1–2.4、3.2、4.1、4.3 |
| §6 规则、合同、开关 | 0.1、1.1、2.1、Z.1 |
| §8 验收 | Z.1 汇总；9（只追加、隔离）在 1.3、2.1；14（Worker 的权限）在 2.1、2.3 |
