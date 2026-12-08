# 一层一层往下测 · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 广告想法页的“留下这张”换成质检“通过 / 打回”；通过质检的广告进一个测试，在同一个测试里一轮比主张、一轮比讲法、一轮比元素。前两轮按每次加购成本判、用“点击后 1 天”归因，第 3 轮按订单判；每轮给出赢了、输了、以后再试或本轮无结论，以及下一步。

**Architecture:** 测试仍是 ADR 0019 的测试项目（`flow = "ads_test"`）；梯子测试多一列 `ladder_json` 作标记。第 1 轮由新的“开始梯子”命令按模板写方案、冻结；之后每轮由“开下一轮”命令关上一轮、写下一版模板方案、冻结。冻结之后的“一起看”检查、广告包、报表、对上广告、评估沿用第 2 步的代码。判断规则只新加一种指标“每次加购成本”。每轮的输赢分类从现有评估结果推出来，不改评估算法。

**Tech Stack:** FastAPI、SQLAlchemy、Alembic、PostgreSQL RLS（本地 SQLite）、后台 Worker；Next.js pages router、SWR、next-i18next、Jest、Playwright。

**Spec:** [`docs/superpowers/specs/2026-12-07-test-ladder-design.md`](../specs/2026-12-07-test-ladder-design.md)（上位设计：[新开头设计](../specs/2026-11-16-ads-first-opening-design.md)、[第 2 步设计](../specs/2026-11-21-ads-first-step-2-take-to-test-design.md)、ADR 0018、ADR 0019）

**这份计划怎么用：** 拆成 13 块（L0–L7 是合同和后端，F1–F4 是前端，Z 是收尾）。一块对应一个 GitHub Issue、一个分支、一个 PR。本文给出全部分块、块与块之间的接口和里程碑，以及 L0 和 L1 的逐步任务。其余每一块开工时，按本文的分块说明再写一份自己的逐步计划，放在 `docs/superpowers/plans/`。

## Global Constraints

- 第 1 步计划（[`2026-11-16-ads-first-step-1.md`](2026-11-16-ads-first-step-1.md)）和第 2 步计划（[`2026-11-21-ads-first-step-2.md`](2026-11-21-ads-first-step-2.md)）的 Global Constraints 全部照旧，主要包括：
  - 一个 Issue 一个分支 `claude/issue-<编号>-<slug>`，一个 PR；
  - 公开仓库只用 Acme Charge、Brightvolt、Northpeak、Kestrel Power 和 `*.example`；
  - 每张新表强制 RLS、`tenant_isolation` 策略、给三种角色授权，同步改 `deploy/postgres/domain-tenant-roles.sql`，在 `tests/test_postgres_rls.py` 里登记；
  - 新接口走六步；
  - 两套文案，键一一对应；
  - 每个按工作区存取的数据，都有“另一个工作区读不到、改不了”的负向测试。
- 迁移文件名用 `zz` + 下一个字母 + Issue 编号 + `a1b2c3`；写本文时 head 是 `zzw250a1b2c3`，下一个字母是 `x`。开工时先确认 head。
- 改版前的测试（`plan_first`）、广告想法项目（`ads_first`）的现有接口，以及第 2 步按“留下”建的测试，行为都不变。新规则只在测试项目带 `ladder_json` 时生效（E1）。
- 现有接口的返回不加字段：新数据走新接口或 `include_*` 参数。请求体可以加可选字段。
- 付费调用只由 API 受理（持久任务、幂等、预留、结算，结果不确定的走现有核对）；不让 Worker 受理新的付费工作，也不给 Worker 加写权限。
- 评估：`judge` 现有三种指标（`cpa`、`roas`、`ctr`）的算法、默认值和成熟规则都不变；已经冻结的轮次快照不改写；幂等重放的结果不变。
- 网页这一层（BFF）对策略里没声明的 `Location` 回应头返回 502：新接口不带 `Location`。
- 新画面放在 `NEXT_PUBLIC_MARKETAI_TEST_LADDER`（`env.testLadderEnabled`）后面，并且只在 `NEXT_PUBLIC_MARKETAI_ADS_FIRST` 打开时有意义。关掉时回到现在的“留下”流程。
- 主流程用语照设计 §5.11：质检、通过、打回、以后再试、每次加购成本、比主张 / 比讲法 / 比元素、按订单达标的组合。不出现内部编号，也不出现上位设计 §9 左列的词。
- Meta 写入保持关闭；`META_WRITE_ACCESS_TOKEN` 保持为空。

## Review Focus

设计文档没有逐条写、但用户最可能撞上的五种情况。每条的测试写在所属分块里。

1. **前两轮的报表是用 7 天归因导出的。** Meta 导出的表里一般有一列写明归因设置（Attribution setting 一类的列），系统读到它和这一轮不一致时，预检应报出“这份报表是按点击后 7 天导出的，这一轮要用点击后 1 天”，不能静默算进去。测试在 L2。
2. **报表里加购这一列有的天是空的。** 空着要算“缺数据”，不能当 0；整列都没有时要说清楚缺什么。测试在 L2。
3. **开第 2 轮时，赢的那个主张下有张图已经不能导出了**（核对时改了它引用的事实）。应该拒绝，列出哪几张，并指向“下载前核对”；不能悄悄把它从组里去掉。测试在 L5。
4. **同一个人连点“开下一轮”，或者开着两个标签页各点一次。** 只应开出一轮、一份检查预留。测试在 L5。
5. **下一轮要花的钱超过剩下的总预算。** 应该在开这一轮之前就拒绝，说清楚还剩多少、这一轮要多少，让用户提高上限或先到这里；提高上限要留下记录。测试在 L5。

---

## 分块总表

| 块 | 内容 | 依赖 | 里程碑 |
| --- | --- | --- | --- |
| L0 | 合同、ADR 0020、设计和计划入库 | 无 | A |
| L1 | 后端：质检记录（通过 / 打回） | L0 | A |
| L2 | 后端：每次加购成本（读报表、判断、协议、方案校验、目前的数字） | L0 | A |
| L3 | 后端：比主张的第 1 轮（梯子报价、开始梯子、广告包说明） | L1、L2 | A |
| L4 | 后端：梯子的读模型（每轮的输赢分类、下一步、主张标签、后来被打回的提示） | L3 | B |
| L5 | 后端：开下一轮、提高上限、先到这里 | L4 | B |
| L6 | 后端：比讲法的出图（一次多种新讲法、每种 2 张、合起来的最高费用） | L0 | C |
| L7 | 后端：比元素的版本（新组合、拿原样作参考出图、换标题连文案） | L6 | C |
| F1 | 前端：广告想法页的质检、新开关 | L1 | A |
| F2 | 前端：比主张的“拿去测试” | L3、F1 | A |
| F3 | 前端：测试页的梯子（进度条、每轮结果、下一步、先到这里、主张标签、归因提示） | L4、L5、F2 | B |
| F4 | 前端：比讲法、比元素的出图和开下一轮，提高上限 | L5、L6、L7、F3 | C |
| Z | 收尾：端到端、教程、验收记录、上线记录 | 全部 | C |

**Issue：** 依赖图是 heart-cannot-beat/marketai#313；L0 #314、L1 #315、L2 #316、L3 #318、L4 #319、L5 #320、L6 #317、L7 #321、F1 #322、F2 #323、F3 #324、F4 #325、Z #326；迁移的 revision 用所属块的 Issue 编号（L1 是 `zzx315a1b2c3`）。

**里程碑 A：质检到第 1 轮的广告包。** 做完 L0–L3、F1、F2：开关打开后，质检通过的广告按主张分组开出第 1 轮，下载广告包；报表能读加购。

**里程碑 B：第 1 轮出结果，能往下走。** 做完 L4、L5、F3：看到赢了 / 输了 / 以后再试或本轮无结论，能再比一轮、换新主张重测、先到这里，能提高上限。

**里程碑 C：三层走完。** 做完 L6、L7、F4、Z：比讲法、比元素的出图和开轮，第 3 轮按订单判，设计 §8 的 13 条验收全部满足。

**可以并行的：**
- L1 和 L2 互不依赖。
- L6 只依赖 L0，可以和 L1–L5 同时做。
- F1 在 L1 合并后就能开工。
- L2 和 L3 都改 `app/marketing/ad_test_plans.py`；同时做时，L3 开 PR 前先合一次 `main`。

## 跨块的共同决定

- **E1 梯子测试。** `marketing_projects` 加一列可空的 JSON `ladder_json`（L3 的迁移）。不为空的测试项目就是梯子测试，内容是 `{"version": 1, "adds_to_cart_tracked": bool, "target_cost": "<十进制字符串>", "estimate": {...}}`。第 2 步按“留下”建的测试，这一列为空，行为不变。常量和判断都放在新模块 `app/marketing/ladder.py`，例如 `ladder.is_ladder(test) -> bool`。
- **E2 质检记录。** 新表 `marketing_ad_qc_marks`（L1），只追加。每次通过或打回一条：`decision` 是 `"passed"` 或 `"rejected"`，打回原因 `reasons` 取 `("product_wrong", "unsupported_claim", "text_wrong", "unusable", "other")`，另有一句话 `note`、操作人和时间。一张图的当前状态取最新一条，没有记录就是 `"unchecked"`。模块 `app/marketing/ideas_qc.py`。“留下”的表和接口不动，也不迁移。
- **E3 进测试的图。** `ideas_qc.passed_ads(session, ctx, ideas_row) -> list[tuple[AssetVersionRecord, recipe]]`：当前状态是通过的图，按创建时间排，不按导出状态过滤。开一轮时再逐张查 `ideas_export.ad_status`，有不可导出的就拒绝 `ads_not_exportable` 并列出是哪几张（E6）。开轮时冻结的就是这一刻的图；之后再打回，不影响这一轮，由 L4 的读模型给出提示（`qc_changed_after_start`）。
- **E4 新指标。**
  - `DecisionRules.business_metric` 加 `"cost_per_add_to_cart"`。报表的行多一个字段 `adds_to_cart`，只在这一轮的指标是它时才读，别的轮次 `rows_json` 的形状不变。
  - `judge` 加这一支，算法照 `cpa`：花费 ÷ 加购，按天分块 bootstrap。
  - 判断协议多一项 `min_adds_to_cart`，默认 20。怎样加由 L2 定，但必须做到：已冻结快照的字节、幂等重放、v1 协议的读法都不变。
  - `plan_first` 的方案不能用这个指标（`validate_plan` 拒绝，`metric_not_available`）。
  - 评估里，这个指标和 `ctr` 一样不产生 `qualified_asset_version_ids`：加购轮不说达标。
  - L2 还要改 `app/marketing/evaluation.py` 的两处：`all_assets_failed`（第 164 行）现在只排除 `ctr`，要把 `cost_per_add_to_cart` 也排除，否则加购轮会以 `no_qualified` 结束；“越低越好”的分支（第 114–115 行）现在只认 `cpa`，要把 `cost_per_add_to_cart` 也算进去。
- **E5 判法跟着这一轮比什么走。**

  | `stage` | 指标 | 归因 | `attribution_lag_days` | 方案里的 `threshold` |
  | --- | --- | --- | --- | --- |
  | `screen_angles`、`match_expressions` | `cost_per_add_to_cart`；`adds_to_cart_tracked` 为假时用 `ctr` | `1d_click` | 2 | 参考值，不显示：加购是目标每单成本 ÷ 4，点击率是 `0.01` |
  | `optimize_elements` | `cpa` | `7d_click_1d_view` | 8 | 目标每单成本 |

  预计出结果的日期 = `end_date + attribution_lag_days + 1`：7 天的加购轮是第 10 天，订单轮是第 16 天。
- **E6 每轮的分组和方案模板**（在 `app/marketing/ad_test_plans.py` 里加函数，L3 加第 1 轮，L5 加后面几轮）：
  - **比主张**：`screen_angles`、`whole_combinations`。每个有通过图的主张一组，组里放它全部通过的图；只有 1 张的照旧标 `limited_expression_coverage`。
  - **比讲法**：`match_expressions`、`whole_combinations`。赢的主张下，每种有通过图的讲法一组，`executions_per_combination = 2`。
  - **比元素**：`optimize_elements`、`specific_factor`。`changed` 只写换掉的那个元素，`conclusion_scope = "specific_factor"`。原样的组合一组，每个元素版本的组合各一组。
  - **前两名再比一轮**：上一轮按点估计排在前两名的组，图不变，阶段和上一轮相同。
  - **换新主张重测**：还没进过任何一轮的新主张，加上上一轮比主张时排在前两名的主张。
  - 每一轮至少 2 组。所有图都必须是通过质检、并且可导出的，否则拒绝并列出是哪几张（`ads_not_exportable` 或 `ads_not_passed`）。
- **E7 输赢分类**（L4，`ladder.outcomes(evaluation_result, metric) -> dict`）。只读现有评估的 `results`、`relative_status`、`relative_group_ids` 和 `limitations`，不改 `evaluation.py` 的算法（`relative_group_ids` 里的编号带 `group:` 前缀，比对时照 `results` 里的 `id`）：
  - **还看不出来**：数据没凑够的组（不到最少加购次数 20，订单轮是不到最少订单数），带还差多少次加购或多少单。卡片标签是“第 N 轮还看不出来”。
  - **评估比成了才分赢和输。** “比成了”指评估的 `relative_status` 不是 `"insufficient"`、`"not_compared"`（评估里的条件：所有组都够数据、区间没有退化、花费比不超过 `max_spend_ratio`、不是观察性）。比成了才有：
    - **赢了**：在 `relative_group_ids` 里，也就是现有“分开了”的组；
    - **输了**：区间整个差于点估计最好那一组的区间。
  - **以后再试**：凑够数据、既没赢也没明显输的组；没比成时，凑够数据的组都是这一种。
  - 加购轮和点击率轮：有“赢了”的组时，这一轮的结果是 `"winner"`，否则是 `"no_conclusion"`（本轮无结论）。没有“赢了”时，页面带上评估的局限说明，讲清为什么没比成或为什么分不开。
  - 订单轮：有一组 `business_status` 是 `"passes"` 时是 `"passed"`，否则是 `"none_passed"`。按组判，不按单张广告（设计 §5.8）。
- **E8 开下一轮**（L5）：命令 `start_marketing_ladder_round`，带 `kind`（`"expressions" | "elements" | "rerun_top_two" | "new_claims"`）、这一轮的预算、天数和报价 hash。在一个事务里依次做：
  1. 要求当前这一轮已经到期并做过评估；`kind = "new_claims"` 只在要关上的这一轮是 `screen_angles`（比主张）时允许，其他轮次拒绝；
  2. 用内部结束原因 `"next_round"` 关上当前这一轮。这个原因不加进公开的结束接口，`plan_first` 不能用；
  3. 按 E6 写一版新的已确认方案；
  4. 冻结下一轮：上限按 E9 读；
  5. 挂进图片，受理“一起看”的检查。

  之后照第 2 步，由 `complete_marketing_test_start` 生成广告包。幂等，带测试的 If-Match。
- **E9 上限。** 新表 `marketing_test_cap_changes`（L5），只追加：总预算、最多几轮、操作人、时间。只能往上提，提到的数不能低于已经花掉的。梯子测试冻结时，按最新一条上限检查；没有记录就用第 1 轮快照里的上限。`plan_first` 不变。
- **E10 先到这里**（L5）：`end_marketing_ladder` 关上还开着的那一轮。读这个测试的每一轮比元素（`optimize_elements`）的评估，不只读最近一轮；BYOK 模式下任何一轮里有 `business_status` 为 `"passes"` 的组，结束原因写 `asset_only`，否则写 `user_stopped`。现有的 `workflow.close`（`app/marketing/workflow.py:748`）按 `qualified_asset_version_ids`，也就是按单张广告判 `asset_only`；L5 只为梯子测试扩展这一个检查，改成按组，`plan_first` 和别的测试不变。不写 `completed`，也不写 `confirmed_combinations`（设计 §5.8）。
- **E11 下一轮的出图**（L6、L7、F4）：
  - 页面依次调用现有的付费接口，每次调用由 API 受理、各自预留；按钮上的最高费用取 `get_marketing_ladder_generation_quote`，是这几次调用的上限之和。
  - L6：追加讲法接受 `count`（1–3）和 `executions`（2）。已有的讲法补第 2 张，用现有的“原样再出一张”。
  - L7：追加 `{"kind": "element_versions", "claim_id", "expression_id", "element": "scene" | "person" | "headline", "count": 2}`，写出新的组合：`elements = {element: 值}`；换标题的版本连 `headline` 一起改，事实规则照旧。出图准备 `prepare_marketing_ideas_generation` 接受 `base_asset_version_ids`，拿原样的图作参考。
- **E12 估算**（L3、L5）：
  - 加购轮每组 = 20 × 估计的加购成本；订单轮每组 = 20 × 目标每单成本。
  - 第 1 轮之前，估计的加购成本 = 目标每单成本 ÷ 4，常数是 `ladder.ADDS_PER_ORDER = 4`。
  - 之后用上一轮这个主张（比讲法时）或全部组（其他情况）实际的加购成本。
  - 第 1 轮的默认总预算 = 三轮估算之和；三轮按“第 1 轮主张数、4 种讲法、3 个版本”估。
- **E13 新接口一览。** 全部做完后，接口数从 281 变成 292。各块可以改名，改了就更新本表和总数。

| 块 | operation_id | 路径 |
| --- | --- | --- |
| L1 | `list_marketing_ideas_qc` | `GET /marketing/ideas/{project_id}/qc` |
| L1 | `record_marketing_ad_qc` | `POST /marketing/ideas/{project_id}/ads/{asset_version_id}/qc`（幂等） |
| L3 | `get_marketing_ladder_quote` | `GET /marketing/ideas/{project_id}/ladder-quote` |
| L3 | `start_marketing_ladder` | `POST /marketing/ideas/{project_id}/ladder`（幂等，If-Match 广告想法的修订号） |
| L4 | `get_marketing_ladder` | `GET /marketing/tests/{test_id}/ladder` |
| L4 | `list_marketing_claim_results` | `GET /marketing/ideas/{project_id}/claim-results` |
| L5 | `get_marketing_ladder_round_quote` | `GET /marketing/tests/{test_id}/ladder/round-quote` |
| L5 | `start_marketing_ladder_round` | `POST /marketing/tests/{test_id}/ladder/rounds`（幂等，If-Match 测试的修订号） |
| L5 | `raise_marketing_test_cap` | `POST /marketing/tests/{test_id}/cap`（幂等） |
| L5 | `end_marketing_ladder` | `POST /marketing/tests/{test_id}/ladder/end`（幂等） |
| L6 | `get_marketing_ladder_generation_quote` | `GET /marketing/tests/{test_id}/ladder/generation-quote?kind=expressions\|elements` |

L2 不加接口：`get_marketing_test_progress` 加查询参数 `include_adds_to_cart`，带上它时，每个比较对象多返回 `adds_to_cart` 和 `cost_per_add_to_cart`。

---

## 各块说明（L2 起开工时再写逐步计划）

**L2 每次加购成本。**
- Files：`app/marketing/metrics.py`（`ALIASES`、`read_rows`）、`app/marketing/contracts.py`（`DecisionRules`）、`app/marketing/workflow_contracts.py`（协议）、`app/experiments/judge.py`、`app/marketing/evaluation.py`、`app/marketing/service.py`（`validate_plan`）、`app/marketing/ad_test_progress.py`；测试 `tests/test_marketing_metrics*.py`、`tests/test_experiments_judge*.py`、`tests/test_marketing_ad_test_progress*.py`。
- 先要拿到一份真实导出的表头：维护者私下提供，放在 `data/`，不进仓库；测试里只写虚构的表头。
- 测试覆盖 Review Focus 1、2：
  - 归因设置那一列和这一轮不一致时，报 `row_attribution_mismatch`；
  - 加购空着报 `missing_value`；
  - 加购轮缺这一列报 `required_column_missing`；
  - 订单轮和 `plan_first` 不读这一列，`rows_json` 的字节不变。

**L3 第 1 轮。**
- Files：新建 `app/marketing/ladder.py`；改 `app/marketing/ad_test_plans.py`（`build_claims_round_plan`）、`app/marketing/ad_tests.py`（`start_ladder`，复用 `_attach_kept` 和 `_admit_checks`）、`app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`、`app/marketing/export_text.py`（每组一个广告组、相同预算、不用广告系列预算优化；这一轮用哪种归因）；新迁移（`ladder_json`）。
- 四个回答：目标每单成本、第 1 轮预算、天数、`adds_to_cart_tracked`。落地页照第 2 步。
- 报价返回三轮估算和默认总预算（E12），以及报价 hash，算法照第 2 步的 E8，再加上通过质检的图。

**L4 读模型。**
- Files：`app/marketing/ladder.py`（`outcomes`、`ladder_dict`、`claim_results`）、`app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`。
- `get_marketing_ladder` 返回：
  - 各轮：比什么、指标、归因、预计出结果的日期、E7 的分类和每组的数字；
  - 现在可以做的下一步：按设计 §5.5；
  - 上限和已花的钱；
  - 后来被打回或被改了的图；
  - 整个测试到现在的一句话：按订单达标的组合；或者按加购领先、还没用订单确认的组合；或者还没有。
- `list_marketing_claim_results` 返回这个广告想法项目每个主张在哪一轮、是什么结果。

**L5 开下一轮。**
- Files：`app/marketing/ladder.py`、`app/marketing/ad_test_plans.py`（比讲法、比元素、再比一轮、新主张的模板）、`app/marketing/workflow.py`（梯子测试冻结时读最新上限）、新表 `marketing_test_cap_changes` 和迁移、API、合同。
- 测试覆盖 Review Focus 3、4、5，以及“没有赢家时不能开比讲法”“比元素要求上一轮是比讲法并且有赢家，或者上一轮是比元素（换一种元素再比）”“`plan_first` 的结束接口不接受 `next_round`”“`new_claims` 只在比主张的一轮之后可用，比讲法、比元素的轮次拒绝”“有一组按订单达标（哪怕不是最近一轮）时先到这里以 `asset_only` 结束，没有时以 `user_stopped` 结束，单张广告达标而组没达标不算”“非梯子测试的 `asset_only` 判法不变”。

**L6 比讲法的出图。**
- Files：`app/marketing/ideas_claims.py` 或 `app/marketing/planner.py` 里追加讲法的那一支（按代码实际位置）、`app/marketing/ideas_contracts.py`（`addition` 的 `count`、`executions`）、`app/marketing/ladder.py`（`generation_quote`）、API。
- 新讲法的画面机制，要和这个主张已有的、以及同一次一起写出的讲法都不同，沿用 `planner_output_invalid` 的规则。

**L7 比元素的版本。**
- Files：同 L6 的追加入口（`element_versions`）、`app/marketing/ideas.py`（新组合并入一个修订）、出图准备（`base_asset_version_ids` 进入出图意图和参考图）、自动检查对照新的标题。
- 测试：
  - 换场景的版本，`headline` 和 `body_copy` 一字不改；
  - 换标题的版本，标题有出处要求、广告包里的标题跟着变；
  - 版本的组合编号和原样不同，评估能分开。

**F1 质检。**
- Files：`web/lib/env.ts`（`testLadderEnabled`）、`web/components/ideas/AdCard.tsx`、`web/components/ideas/IdeasPage.tsx`（底部栏）、新建 `web/components/ideas/QcReject.tsx`（原因、那一句话、“打回并重出 · 最多 $X”和“只打回”；重出调用现有的 `prepare_marketing_ideas_feedback`，意见由原因的文案加那一句话拼成）、hooks、两套文案。
- `web/components/ideas/CheckSheet.tsx`：开关打开时，“下载前核对”和下载都按通过质检的图来，不按留下的图。
- 开关关掉时，`AdCard` 照旧显示“留下这张”。

**F2 比主张的“拿去测试”。**
- Files：新建 `web/components/tests/LadderStart.tsx`，复用 `TestQuotePanel`、`TestStartProgress`；四个问题、三轮安排、总预算上限、“这一轮比的是主张”。

**F3 测试页的梯子。**
- Files：新建 `web/components/tests/LadderProgress.tsx`（进度条）、`web/components/tests/LadderRoundResult.tsx`（一句话、每组卡片、下一步）；改 `TestInProgress.tsx`（醒目写出这一轮用哪种归因；加购数字）、`web/components/ideas/ClaimMenu.tsx` 或主张卡片（轮次标签）。

**F4 下一轮。**
- Files：新建 `web/components/tests/LadderNextRound.tsx`：
  - 比讲法：一个按钮依次调用策划、出图、原样再出一张；
  - 比元素：选元素、出版本；
  - 新图质检的入口；
  - “开始第 N 轮”；
  - 超过上限时提高上限。

**Z 收尾。**
- Playwright 端到端：用虚构的 Acme Charge 走一遍质检 → 第 1 轮 → 传两份报表（第 10 天）→ 赢了 → 比讲法 → 第 2 轮 → 比元素 → 第 3 轮按订单 → 先到这里。
- 用户教程、`docs/product/ai-marketing-production-release.md` 的上线和回滚一节、验收记录 `docs/product/test-ladder-acceptance.md`。

---

## L0：合同、ADR 0020、设计和计划入库

**Files:**
- Create: `docs/adr/0020-test-one-layer-at-a-time-and-qc-only.md`
- Create: `docs/superpowers/specs/2026-12-07-test-ladder-design.md`（已写好）
- Create: `docs/superpowers/plans/2026-12-07-test-ladder.md`（本文）
- Modify: `docs/adr/0018-ads-before-test-setup.md`（“落地”一节加一句：“留下”由 ADR 0020 换成质检，第 4 条的测试设置后几轮再写）
- Modify: `docs/adr/0019-take-to-test-opens-a-test-project.md`（“落地”一节加一句：第 1、2、3 条和判断协议、第 16 天由 ADR 0020 修订，只对梯子测试）
- Modify: `docs/superpowers/specs/2026-11-21-ads-first-step-2-take-to-test-design.md`（§5.2、§5.9 开头各加一句注，指向新设计 §5.3、§5.5；只写被替换的部分）
- Modify: `docs/superpowers/specs/2026-11-16-ads-first-opening-design.md`（§5.3、§5.5 各加一句注，指向 ADR 0020）
- Modify: `docs/product/ai-marketing-testing-spec.md`（§5 加注：新开头的梯子测试怎样对应三个阶段、加购指标只用在测试项目；§6 加注：质检代替“留下”）
- Modify: `CONTEXT.md`（新增：质检、通过、打回、以后再试、每次加购成本、梯子测试、按订单达标的组合）
- Modify: `CLAUDE.md`（合同路由加一行：“一层一层往下测”→ 新设计、ADR 0020、依赖图 Issue）

### Task 0.1：ADR 0020 和文档同步

- [ ] **Step 1: 写 `docs/adr/0020-test-one-layer-at-a-time-and-qc-only.md`**

  - 标题：“测试一层一层往下走，人只做质检”。状态 `Proposed (Accepted on merge)`，日期 2026-12-07，`Amends` 写 ADR 0018 和 ADR 0019。
  - 背景：设计 §1。
  - 决定，七条，每条一到三句：
    1. 质检代替“留下”（E2、E3）；
    2. 一个测试里三层，第 1 轮固定比主张（E6、E8）；
    3. 前两层按每次加购成本、点击后 1 天，第 3 层按订单（E4、E5）；
    4. 加购轮不说达标，输赢分类从现有评估推出（E7）；
    5. 没分出胜负不硬挑；
    6. 第 3 层达标不等于可复用组合，以 `asset_only` 结束（E10）；
    7. 上限可以提高并留记录（E9）。
  - 不变的：照设计 §3。
  - 我们没有选的：设计 §4 的两张表。
  - 落地：指向本文和依赖图。

- [ ] **Step 2: 同步上面 Files 里列的其余文档**

  每处一到三句，指向 ADR 0020 或新设计的某一节，不重复设计正文。

- [ ] **Step 3: 跑检查**

  Run: `make verify`，再对改过的文档跑一遍相对链接检查（`make verify` 只含 pytest 和迁移检查，不含链接检查）。
  Expected: `make verify` 退出码 0（含客户名单扫描器的测试）；改过的文档里的相对链接都指到存在的文件。

- [ ] **Step 4: 提交**

  ```bash
  git add docs CONTEXT.md CLAUDE.md
  git commit -m "一层一层往下测：ADR 0020、设计和计划入库"
  ```

---

## L1：后端：质检记录（通过 / 打回）

**Files:**
- Create: `migrations/versions/zzx315a1b2c3_marketing_ad_qc_marks.py`
- Create: `app/marketing/ideas_qc.py`
- Modify: `app/marketing/models.py`（`MarketingAdQcMarkRecord`）
- Modify: `app/marketing/ideas_contracts.py`（`RecordAdQc`、`IdeasQcAd`、`IdeasQc`）
- Modify: `app/marketing/ideas_api.py`（两个路由）
- Modify: `deploy/postgres/domain-tenant-roles.sql`、`tests/test_postgres_rls.py`
- Modify: 接口六步涉及的生成文件、`contracts/openapi/marketai-domain-v1-policy.json`、`web/lib/domain-client/gateway.ts`、`web/__tests__/domain-client/gateway-operations.spec.ts`
- Test: `tests/test_marketing_ideas_qc.py`（新建，fixture 用 `tests/test_marketing_ideas.py` 的 `MarketingIdeasFixtures`）

**Interfaces:**
- Consumes: `ideas.get_ideas_project`、`ideas.project_ads(session, ctx, row) -> list[(AssetVersionRecord, recipe)]`、`ideas_export.ad_status(session, ctx, row, asset_version_id) -> dict`（取 `["status"]`）、`service.ensure_active`、`append_event`。
- Produces（给 L3、L4、F1）：
  - `ideas_qc.REASONS: tuple[str, ...] = ("product_wrong", "unsupported_claim", "text_wrong", "unusable", "other")`
  - `ideas_qc.record(session, ctx, row, asset_version_id: str, decision: Literal["passed", "rejected"], reasons: list[str], note: str) -> MarketingAdQcMarkRecord`
  - `ideas_qc.current(session, ctx, row) -> dict[str, MarketingAdQcMarkRecord]`：每张图最新的一条。
  - `ideas_qc.passed_ads(session, ctx, row) -> list[tuple[AssetVersionRecord, object]]`：E3，当前状态是通过的图，按创建时间排，不按导出状态过滤；开轮时再查可导出，不可导出的拒绝 `ads_not_exportable` 并列出（E6）。
  - `ideas_qc.qc_dict(session, ctx, row) -> dict`：形状同 `IdeasQc`。
  - 接口：`list_marketing_ideas_qc`、`record_marketing_ad_qc`，返回 `IdeasQc = {"project_id", "ads": [{"asset_version_id", "state": "unchecked"|"passed"|"rejected", "reasons", "note", "actor_id", "recorded_at"}], "passed_count", "rejected_count", "unchecked_count", "passed_claim_count"}`。

### Task 1.1：表和迁移

- [ ] **Step 1: 写失败的测试**

  在 `tests/test_marketing_ideas_qc.py` 写一个共用的基类 `IdeasQcFixtures(MarketingIdeasFixtures)`：`make()` 照抄 `IdeasServiceTests.make`，`ideas_create()` 照抄 `IdeasApiTests.ideas_create`。后面的测试类都继承它。

  ```python
  class AdQcMarkTableTests(IdeasQcFixtures):
      def test_marks_are_appended_not_overwritten(self):
          project_id = self.make()
          ad = self.plant_ad(project_id)
          with tenant_session(self.context) as session:
              for decision in ("passed", "rejected", "passed"):
                  session.add(MarketingAdQcMarkRecord(id=new_id("mqc"), workspace_id=self.context.workspace_id,
                      project_id=project_id, asset_version_id=ad, decision=decision,
                      reasons_json=[] if decision == "passed" else ["product_wrong"], note="", actor_id="u1",
                      created_at=utcnow()))
              session.flush()
              rows = session.scalars(select(MarketingAdQcMarkRecord).where(
                  MarketingAdQcMarkRecord.project_id == project_id)).all()
              self.assertEqual(len(rows), 3)
  ```

  在 `tests/test_postgres_rls.py` 的表清单里加 `"marketing_ad_qc_marks"`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ideas_qc.py::AdQcMarkTableTests -v`
  Expected: FAIL，`ImportError: cannot import name 'MarketingAdQcMarkRecord'`

- [ ] **Step 3: 在 `app/marketing/models.py` 加 `MarketingAdQcMarkRecord`**

  - 表 `marketing_ad_qc_marks`，列：`id`、`workspace_id`、`project_id`、`asset_version_id`、`decision`（`String(16)`）、`reasons_json`（`JSON`，非空）、`note`（`Text`，默认 `""`）、`actor_id`（可空）、`created_at`。
  - `(workspace_id, project_id)` 组合外键指向 `marketing_projects`，`ondelete="RESTRICT"`，照 `MarketingAdKeepRecord`。
  - 索引 `(workspace_id, project_id, asset_version_id, created_at)`。
  - 检查约束 `decision IN ('passed', 'rejected')`。
  - 不加唯一约束：只追加。

  迁移 `zzx315a1b2c3`，`down_revision = "zzw250a1b2c3"`（开工时先确认 head）。照 `zzv254a1b2c3_marketing_round_deviations.py`：建表、启用并强制 RLS、`tenant_isolation` 策略、三种角色授权，`downgrade` 删表。同步改 `deploy/postgres/domain-tenant-roles.sql`。

- [ ] **Step 4: 跑测试，确认通过**

  Run: `python -m pytest tests/test_marketing_ideas_qc.py::AdQcMarkTableTests tests/test_postgres_rls.py -v`
  Expected: PASS（PostgreSQL 的那部分照 `worktree-checks-setup` 的做法起本地库跑）

- [ ] **Step 5: 提交**

  ```bash
  git add migrations app/marketing/models.py deploy/postgres/domain-tenant-roles.sql tests
  git commit -m "质检：通过和打回的记录表（只追加）"
  ```

### Task 1.2：质检的规则

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ideas_qc.py` 新类 `IdeasQcServiceTests(IdeasQcFixtures)`）

  ```python
  def test_an_ad_starts_unchecked_and_the_latest_mark_wins(self):
      project_id = self.make()
      ad = self.plant_ad(project_id)
      with tenant_session(self.context) as session:
          row = ideas.get_ideas_project(session, self.context, project_id)
          self.assertEqual(ideas_qc.qc_dict(session, self.context, row)["ads"][0]["state"], "unchecked")
          ideas_qc.record(session, self.context, row, ad, "rejected", ["product_wrong", "other"], "The plug is wrong.")
          ideas_qc.record(session, self.context, row, ad, "passed", [], "")
          shown = ideas_qc.qc_dict(session, self.context, row)
          self.assertEqual((shown["ads"][0]["state"], shown["passed_count"], shown["unchecked_count"]), ("passed", 1, 0))
          events = session.scalars(select(AuditEventRecord).where(
              AuditEventRecord.event_type == "marketing.ad_qc_recorded")).all()
          self.assertEqual([e.details_json["decision"] for e in events], ["rejected", "passed"])

  def test_a_rejection_needs_a_reason_and_other_needs_a_note(self):
      # reasons=[] -> 422 qc_reasons_required; ["other"] with note "" -> 422 qc_note_required;
      # ["made_up"] -> 422 qc_reason_unknown
      ...

  def test_an_ad_of_another_project_is_not_found(self):
      # 照 test_keeping_an_ad_that_is_not_in_the_project_is_refused：("ad_not_found", 404)
      ...

  def test_an_ad_that_needs_redo_cannot_pass(self):
      # patch app.marketing.ideas_export.ad_status 返回 {"status": "needs_redo", ...}
      # record(..., "passed", ...) -> ("ad_needs_redo", 409)；打回照常可以
      ...

  def test_passed_ads_are_current_passes_only(self):
      # 四张图：通过、没检查、通过后又打回、再通过；passed_ads 不返回没检查的和通过后又被打回的，
      # 返回通过的两张，按创建时间排；不 patch ad_status，不按导出状态过滤
      ...

  def test_another_workspace_cannot_read_or_mark(self):
      # 用 self._make_context() 的工作区调用 ideas.get_ideas_project -> 404；
      # 直接查 MarketingAdQcMarkRecord，那个工作区的会话里看不到这个项目的记录
      ...
  ```

  四个带 `...` 的测试，按注释里的输入和期望写全，断言写成 `(caught.exception.code, caught.exception.status)` 的元组。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ideas_qc.py::IdeasQcServiceTests -v`
  Expected: FAIL，`ModuleNotFoundError: app.marketing.ideas_qc`

- [ ] **Step 3: 写 `app/marketing/ideas_qc.py`**

  按 Interfaces 里的签名写。要点：
  - `record` 先 `service.ensure_active`，再照 `ideas.set_kept` 锁住项目行，串行处理同一个项目的标记。
  - 图不属于这个项目：404 `ad_not_found`。
  - 通过时，`ideas_export.ad_status(...)["status"] == "needs_redo"` 就 409 `ad_needs_redo`。
  - 打回时：原因去重后不能为空（`qc_reasons_required`）；不在 `REASONS` 里的报 `qc_reason_unknown`；有 `"other"` 时 `note.strip()` 不能为空（`qc_note_required`）。这三种都是 422；`note` 最长 500。
  - 通过时 `reasons_json = []`、`note = ""`。
  - 写审计事件 `marketing.ad_qc_recorded`，`details = {"asset_version_id", "decision", "reasons"}`。
  - `current` 每张图取 `created_at`、`id` 最大的一条。
  - `qc_dict` 按 `ideas.project_ads` 的顺序列出每张图；`passed_claim_count` 数的是有通过图的主张，主张编号取图的出图意图里的 `combination.angle_id`。
  - `passed_ads` 照 `ad_tests.kept_ads` 的写法，但不按导出状态过滤；开轮时才查可导出（E3、E6）。通过时拒绝需要重出的图（`ad_needs_redo`）仍用 `ideas_export.ad_status`。

- [ ] **Step 4: 跑测试，确认通过**

  Run: `python -m pytest tests/test_marketing_ideas_qc.py -v`
  Expected: PASS

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing/ideas_qc.py tests/test_marketing_ideas_qc.py
  git commit -m "质检：通过、打回的规则和当前状态"
  ```

### Task 1.3：两个接口

- [ ] **Step 1: 写失败的测试**（新类 `IdeasQcApiTests(IdeasQcFixtures)`）

  ```python
  def qc(self, project_id, ad, decision, reasons=(), note="", key=None):
      return self.client.post(f"/api/v1/marketing/ideas/{project_id}/ads/{ad}/qc",
          json={"decision": decision, "reasons": list(reasons), "note": note},
          headers={"Idempotency-Key": key or uuid4().hex})

  def test_marking_returns_the_qc_list(self):
      body = self.ideas_create().json()
      ad = self.plant_ad(body["id"])
      marked = self.qc(body["id"], ad, "rejected", ["text_wrong"])
      self.assertEqual(marked.status_code, 200, marked.text)
      self.assertEqual([(a["asset_version_id"], a["state"], a["reasons"]) for a in marked.json()["ads"]],
                       [(ad, "rejected", ["text_wrong"])])
      read = self.client.get(f"/api/v1/marketing/ideas/{body['id']}/qc")
      self.assertEqual(read.json()["rejected_count"], 1)

  def test_the_ideas_response_is_unchanged(self):
      # get_marketing_ideas 的 ads 里没有 qc 相关的键（严格校验器）
      ...

  def test_replaying_an_old_mark_does_not_undo_a_later_one(self):
      # 照 test_replaying_an_old_keep_does_not_undo_a_later_one：先用 key1 通过，再打回，
      # 用 key1 重放 -> 200，当前状态仍是 rejected，审计事件只有两条
      ...

  def test_another_workspace_cannot_read_or_mark(self):
      # 换成另一个工作区：GET qc -> 404 marketing_project_not_found；POST qc -> 404；库里没有新记录
      ...
  ```

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ideas_qc.py::IdeasQcApiTests -v`
  Expected: FAIL，404（路由不存在）

- [ ] **Step 3: 加路由和合同，走接口六步**

  - `ideas_contracts.py` 加三个类：
    - `RecordAdQc`：`decision: Literal["passed", "rejected"]`；`reasons: list[str]`，最多 5 个；`note: str`，最长 500，默认 `""`；
    - `IdeasQcAd`；
    - `IdeasQc`。
  - `ideas_api.py` 加 `GET /{project_id}/qc` 和 `POST /{project_id}/ads/{asset_version_id}/qc`：
    - POST 走 `_resource_command`，`scope` 写 `"marketing.ideas.qc"`，`openapi_extra={"x-marketai-idempotent": True}`；
    - 两个都 `set_etag(response, row.revision)`，返回 `ideas_qc.qc_dict(...)`。
  - 六步：
    1. `python scripts/generate_openapi.py`；
    2. 在 `marketai-domain-v1-policy.json` 加两条，取值照 `set_marketing_ad_kept`，POST 的 `maxRequestBytes` 取 2048；
    3. `bash scripts/generate_all.sh`；
    4. 在 `gateway.ts` 加 `listMarketingIdeasQc`、`recordMarketingAdQc`；
    5. 把两个接口加进 `ReadOperationId` / `CommandOperationId`；
    6. 把 `gateway-operations.spec.ts` 里的数量从 281 改成 283，注释写“281 -> 283: ad QC marks”。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_ideas_qc.py tests/test_marketing_ideas.py -v`
  Expected: PASS

  Run: `make verify` 和 `make web-verify`
  Expected: 退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests
  git commit -m "质检：读质检和记一次通过或打回的接口"
  ```
