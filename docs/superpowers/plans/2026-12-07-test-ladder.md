# 一层一层往下测 · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 广告想法页的“留下这张”换成质检“通过 / 打回”；通过质检的广告进一个测试，在同一个测试里一轮比主张、一轮比讲法、一轮比元素。前两轮按每次加购成本判、用“点击后 1 天”归因，第 3 轮按订单判；每轮给出赢了、输了、以后再试或本轮无结论，以及下一步。

**Architecture:** 测试仍是 ADR 0019 的测试项目（`flow = "ads_test"`）；梯子测试多一列 `ladder_json` 作标记。第 1 轮由新的“开始梯子”命令按模板写方案、冻结；之后每轮由“开下一轮”命令关上一轮、写下一版模板方案、冻结。冻结之后的“一起看”检查、广告包、报表、对上广告、评估沿用第 2 步的代码。判断规则只新加一种指标“每次加购成本”。每轮的输赢分类从现有评估结果推出来，不改评估算法。

**Tech Stack:** FastAPI、SQLAlchemy、Alembic、PostgreSQL RLS（本地 SQLite）、后台 Worker；Next.js pages router、SWR、next-i18next、Jest、Playwright。

**Spec:** [`docs/superpowers/specs/2026-12-07-test-ladder-design.md`](../specs/2026-12-07-test-ladder-design.md)（上位设计：[新开头设计](../specs/2026-11-16-ads-first-opening-design.md)、[第 2 步设计](../specs/2026-11-21-ads-first-step-2-take-to-test-design.md)、ADR 0018、ADR 0019）

**这份计划怎么用：** 拆成 13 块（L0–L7 是合同和后端，F1–F4 是前端，Z 是收尾）。一块对应一个 GitHub Issue、一个分支、一个 PR。本文给出全部分块、块与块之间的接口和里程碑，以及 L0–L3 的逐步任务。其余每一块开工时，按本文的分块说明再写一份自己的逐步计划，放在 `docs/superpowers/plans/`。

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

## 各块说明（L4 起开工时再写逐步计划）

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
- 梯子里按订单比的轮次（比元素，7 天点击或 1 天浏览）也要查 Meta 归因设置列（`row_attribution_mismatch`），和加购轮自 L2 起一样：设计 §5.4 说每一轮都要切换这个设置，第 3 轮的订单表停在“1 天点击”同样很可能是弄错了。这个检查要读 `ladder_json`，所以 L2 没有做。
- 开工前先把 `ladder.quoted` 和 `ad_tests._quoted` 共有的报价核心（拒绝的图、方案和冻结、检查、resolved）抽成一处，加购成本和需要的次数经 `RoundRules` 传入；L3 时 `ladder.quoted` 重复了约 40 行并调用了私有的 `ad_tests._delivery`（L3 终审 #4）。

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
- 传报表的页面：某个问题的 `field == "adds_to_cart"` 时，给“导出时加上加购这一列”的提示。
- `row_attribution_mismatch` 的参数 `expected`、`found` 是直接显示的字（Meta 的写法；认不出 Meta 的写法时是归因代码），不是翻译键。同一行可能重复报，显示时合并。
- 加购轮的进行中页面不显示 `target_cost`、`min_purchases`、`remaining_purchases`（它们的意思是按订单算的）。“还差 N 次加购”需要后端补一小处，由 F3 负责：在现有的 `include_adds_to_cart` 开关下，每个比较对象多返回 `remaining_adds_to_cart`，顶层多返回 `min_adds_to_cart`；不加新接口。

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

---

## L2：后端：每次加购成本

**Files:**
- Modify: `app/marketing/metrics.py`（新常量 `META_EXPORT`；`ALIASES` 第 14–22 行、`ISSUE_FIELDS` 第 64–66 行、`read_rows` 第 134–238 行）
- Modify: `app/marketing/contracts.py:281`（`DecisionRules.business_metric`）
- Modify: `app/marketing/workflow_contracts.py`（`EvaluationProtocol` 第 16–28 行、`MetricTotals` 第 360–366 行、`EvaluationResult.metric` 第 376 行、`WorkflowEvaluation.metric` 第 399 行）
- Modify: `app/marketing/service.py:300-336`（`validate_plan`）、`app/marketing/ad_test_plans.py:301-303`（`check_plan`）、`app/marketing/planner.py:324-337`（`planner_plan_schema`）
- Modify: `app/experiments/judge.py:95-172`、`app/marketing/evaluation.py`（第 65–85、92、114–115、120、164 行）
- Modify: `app/marketing/ad_test_progress.py:156-191`、`app/marketing/ad_test_progress_contracts.py:33-49`、`app/marketing/ad_tests_api.py:183-216`
- Modify: `web/locales/en/common.json`、`web/locales/zh-CN/common.json`、`web/lib/domain-client/gateway.ts`（`getMarketingTestProgress`，第 1361、5912 行）、`web/__tests__/domain-client/gateway.spec.ts`
- 重新生成：`contracts/openapi/marketai-domain-v1.json`、`web/lib/domain-client/generated/`
- Test: `tests/test_marketing_adds_to_cart.py`（新建）
- 没有迁移；不加接口，接口数仍是 283。

**Interfaces:**
- Consumes：`metrics.read_rows(row, body, bindings, issue) -> (rows, mapping | None)`、`metrics.preflight_issue`、`service.digest`、`judge(snapshot)`、`evaluation.evaluate_snapshot(inputs)`、`workflow.counted_report_rows`。测试夹具：
  - `tests.test_marketing_evaluation.fixture`；
  - `tests.test_marketing_test_quote` 的 `ideas_row`、`kept`、`ANSWERS`、`conditions`；
  - `tests.test_marketing_workflow.MarketingWorkflowFixtures`、`tests.test_marketing_test_progress.ProgressFixtures`、`tests.test_marketing_test_schedule.days`。
- Produces（L3、L4、F3 用这些名字）：
  - 指标值 `"cost_per_add_to_cart"`：`DecisionRules.business_metric`、`EvaluationResult.metric`、`WorkflowEvaluation.metric` 都接受。`service.PLAN_FIRST_METRICS = ("cpa", "roas", "ctr")`。
  - `service.validate_plan(row, plan, *, require_brief=True, confirming=False, basis=None, citation=None, allow_adds_to_cart=False)`：不允许时用这个指标，422 `metric_not_available`。`ad_test_plans.check_plan` 传 `allow_adds_to_cart=True`，L3 的方案经它校验。
  - `EvaluationProtocol.min_adds_to_cart: int | None`：5–1000000，默认 `None`，为 `None` 时 dump 里没有这个键。
  - `workflow_contracts.MIN_ADDS_TO_CART = 20`；`workflow_contracts.min_adds_to_cart(protocol: dict) -> int`，没有这一项或为 `None` 时是 20。L3 冻结加购轮时显式写 `min_adds_to_cart=MIN_ADDS_TO_CART`，快照里写明这条规则。
  - 报表的行：只有加购轮的行和列对应有 `"adds_to_cart"`（十进制字符串或 `None`）。`metrics.META_EXPORT` 是 Meta 导出字符串唯一的出处。L3 给加购轮的日报模板加列时用键 `adds_to_cart`。
  - 评估：加购轮每个结果多 `totals["adds_to_cart"]`（只在加购轮出现）。没凑够时 `reason_codes` 含 `"insufficient_adds_to_cart"`。`qualified_asset_version_ids == []`，`all_assets_failed is False`，`relative_group_ids` 按越低越好。L4 的“还差 N 次加购”是 `min_adds_to_cart(snapshot["protocol"])` 减 `totals["adds_to_cart"]`。
  - `ad_test_progress.progress(session, ctx, test_row, row, *, include_adds_to_cart: bool = False) -> dict`；`MarketingTestProgressComparison.adds_to_cart: str | None`、`cost_per_add_to_cart: str | None`，只在 `include_adds_to_cart=true` 时出现；网页 `gateway.getMarketingTestProgress({..., includeAddsToCart?: boolean})`。

**这一块定下的：**
- 只有指标是 `cost_per_add_to_cart` 的轮次读加购列和 Meta 的归因设置列。点击率轮不读：点击、展示、花费不随归因设置变。订单轮（包括第 3 轮）和 `plan_first` 照旧只认原来那列 `attribution_window`，改版前和第 2 步的测试行为不变。
- 归因设置列的值和这一轮的归因对不上，或者是认不出的值，都报 `row_attribution_mismatch`：
  - `expected` 是这一轮归因在 Meta 里的写法；`META_EXPORT` 里没有这种归因时用归因代码。
  - `found` 是格子里原样的字。比较前去掉首尾空白，不分大小写。
  - 空格子、没有这一列都不报：设计 §5.4 说这时查不出来，靠页面提示。
- 加购的格子照订单数读：非负十进制，最多 6 位小数。整列都没有时报 `required_column_missing`，之后每行还有 `missing_value`，和缺订单列时一样。“导出时加上加购这一列”的提示由传报表的页面按 `field == "adds_to_cart"` 给（F3）。
- 加购轮可以在列对应里把 `adds_to_cart` 手选到任何一列。别的轮次的 `field_mapping` 里有 `adds_to_cart` 时，仍报 `unknown_mapping_field`，和改版前一样。
- 不加新的预检代码。新加的只有三样：`MarketingError` 代码 `metric_not_available`（E4）、评估原因 `insufficient_adds_to_cart`、字段名 `adds_to_cart`。
- 三件事留给后面的块，已写进各块说明：加购轮的结果接口不说“达标”、不报 `remaining_purchases`（L3）；按订单比的轮次也查归因设置列（L5）；传报表页的提示、参数显示和加购的进行中页面（F3）。

### Task 2.1：读报表：加购列和归因设置列

> **派发这个任务之前，控制者先核对 `META_EXPORT`。**
> - 维护者私下给的真实导出表头放在 `data/`，不进仓库。
> - 逐个对照 Step 3 里的字符串：加购列名、归因设置列名、两种归因在这一列里的写法。
> - 不一样就先改本任务 Step 1 和 Step 3 里的字符串，再派发。表头是中文导出时，中文列名也写进同一个常量。
> - 只有 Meta 的标准列名和取值能写进仓库。表头里别的列（例如自定义转化的名字）不进仓库、提交、PR 或 Issue。

- [ ] **Step 1: 写失败的测试**（新建 `tests/test_marketing_adds_to_cart.py`，类 `AddsToCartReadingTests(unittest.TestCase)`，直接调 `read_rows`，不碰数据库；证明 Review Focus 1、2）

  ```python
  from app.marketing.service import digest  # sha256 of sorted-key JSON, as used for the digests below

  def round_of(metric, window="1d_click"):
      return SimpleNamespace(start_date=date(2025, 1, 1), end_date=date(2025, 1, 7),
                             snapshot_json={"plan": {"rules": {"business_metric": metric}}, "attribution_window": window})

  def upload(csv_text, window="1d_click", field_mapping=None):
      return SimpleNamespace(csv_text=csv_text, currency="USD", attribution_window=window, field_mapping=field_mapping or {})

  def read(row, body):
      issues = []
      rows, mapping = metrics.read_rows(row, body, {"9001": SimpleNamespace(entry_id="e1")},
                                        lambda n, f, c, **p: issues.append(metrics.preflight_issue(n, f, c, **p)))
      return rows, mapping, issues

  ADDS = round_of("cost_per_add_to_cart")
  HEADER = "Day,Ad ID,Amount spent (USD),Impressions,Link clicks,Adds to cart,Attribution setting\n"
  #: An order round's export that also has both new columns; its setting would not match a 7-day round.
  ORDER_CSV = ("Day,Ad ID,Amount spent (USD),Impressions,Link clicks,Purchases,Website purchases conversion value,"
               "Adds to cart,Attribution setting\n2025-01-01,9001,12.50,1000,30,2,80.00,4,1-day click\n"
               "2025-01-02,9001,11.00,900,25,,,,1-day click\n")
  #: digest([rows, mapping, issues]) of ORDER_CSV on a 7d_click_1d_view round, computed on main 8079db3 before L2.
  READ_BEFORE_L2 = {"cpa": "d30ae7f02a3dcb1f1bb16ae0748bdf6c9a4b5435680881df838ede5c86d2e44d",
                    "roas": "777bfb262de9f6a61ba495760ed8898544b35b50fe4e3ca3d6d6f55b87b1cc46",
                    "ctr": "5d7e9ff301e088740268dc821c80c94c40c2931f36f95579bb835a74f6b5e969"}

  class AddsToCartReadingTests(unittest.TestCase):
      def test_an_adds_round_reads_the_adds_column_and_needs_no_orders(self):
          rows, mapping, issues = read(ADDS, upload(HEADER + "2025-01-01,9001,12.50,1000,30,4,1-day click\n"))
          self.assertEqual((rows[0]["adds_to_cart"], mapping["adds_to_cart"], issues), ("4", "Adds to cart", []))

      def test_meta_attribution_setting_must_match_the_round(self):
          for cell in ("7-day click or 1-day view", "28-day click"):
              issues = read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{cell}\n"))[2]
              self.assertEqual(issues, [{"row": 2, "field": "attribution_window", "code": "row_attribution_mismatch",
                                         "params": {"expected": "1-day click", "found": cell}}])
          for cell in ("1-day click", " 1-DAY CLICK ", ""):
              self.assertEqual(read(ADDS, upload(HEADER + f"2025-01-01,9001,12.50,1000,30,4,{cell}\n"))[2], [])
          # 再加一种：表头和每行都没有 "Attribution setting" 这一列，issues == []

      def test_order_rounds_and_plan_first_read_exactly_as_before(self):
          for metric, expected in READ_BEFORE_L2.items():
              rows, mapping, issues = read(round_of(metric, "7d_click_1d_view"), upload(ORDER_CSV, "7d_click_1d_view"))
              self.assertEqual(digest([rows, mapping, issues]), expected, metric)
          # cpa 轮手选 {"adds_to_cart": "Adds to cart"}：issues[0] == {"row": 1, "field": "headers", "code": "unknown_mapping_field"}
  ```

  另外四条照下面写全（表头和行都用 `HEADER` 的样子改）：
  - `test_an_empty_adds_cell_is_missing_not_zero`：第 3 行的加购空着，issues 里有 `{"row": 3, "field": "adds_to_cart", "code": "missing_value"}`，`rows[1]["adds_to_cart"] is None`。第 2 行写 `-1`，有 `{"row": 2, "field": "adds_to_cart", "code": "invalid_nonnegative_number"}`。
  - `test_an_adds_round_without_the_column_says_what_is_missing`：去掉加购列，`issues[0] == {"row": 1, "field": "adds_to_cart", "code": "required_column_missing"}`，其余每条都是 `("adds_to_cart", "missing_value")`，没有 `purchases` 的问题。
  - `test_website_adds_to_cart_reads_and_both_columns_are_ambiguous`：只有 `Website adds to cart` 时，`mapping["adds_to_cart"] == "Website adds to cart"`。两列都有时，issues 里有 `{"row": 1, "field": "adds_to_cart", "code": "ambiguous_column_mapping", "params": {"columns": ["Adds to cart", "Website adds to cart"]}}`。
  - `test_the_adds_column_can_be_mapped_by_hand`：表头 `ATC (website)` 配 `field_mapping={"adds_to_cart": "ATC (website)"}`，读到这一列，`mapping` 记下它。`field_mapping={"add_to_carts": "ATC (website)"}` 时，issues 里有 `{"row": 1, "field": "headers", "code": "unknown_mapping_field"}`。

  `test_order_rounds_and_plan_first_read_exactly_as_before` 在改代码之前就通过。它守住订单轮和 `plan_first` 的 `rows_json`、列对应和问题，一个字节都不变。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py::AddsToCartReadingTests -v`
  Expected: `test_order_rounds_and_plan_first_read_exactly_as_before` PASS，其余 FAIL（`KeyError: 'adds_to_cart'` 或断言不符）

- [ ] **Step 3: 改 `app/marketing/metrics.py`**

  在 `ALIASES` 前面加这个常量（字符串是控制者按 `data/` 核对过的）：

  ```python
  #: Meta's own export strings for the add-to-cart rounds (#316), in this one place. Checked against a real
  #: export header kept outside the repository (``data/``); change them only here.
  META_EXPORT = {
      "adds_to_cart": ("Adds to cart", "Website adds to cart"),
      "attribution_column": "Attribution setting",
      "attribution_values": {"1d_click": ("1-day click",), "7d_click_1d_view": ("7-day click or 1-day view",)},
  }
  ```

  - `ALIASES` 末尾加 `"adds_to_cart": ("adds_to_cart", *META_EXPORT["adds_to_cart"])`；`ISSUE_FIELDS` 加 `"adds_to_cart"`。
  - `read_rows`：把读 `metric` 挪到列对应之前。
    - 不是加购轮：列对应的循环和 `unknown_mapping_field` 认的字段都跳过 `adds_to_cart`。
    - 是加购轮：`required` 加 `"adds_to_cart"`；逐行读值的字段多一个 `"adds_to_cart"`，读法同 `purchases`。每行按“这一块定下的”比对 `META_EXPORT["attribution_column"]` 那一格和 `row.snapshot_json["attribution_window"]`。
    - 原来那列 `attribution_window` 的检查不动。
  - 两套文案加 `marketing-issue-field-adds_to_cart`：英文 `"Adds to cart"`，中文 `"加购"`。

- [ ] **Step 4: 跑测试，确认通过**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py tests/test_marketing_preflight_issues.py tests/test_marketing_test_reports.py tests/test_marketing_integration_contracts.py tests/test_marketing_workflow.py -q`，再 `cd web && npm test -- __tests__/locales && npm run check-format`
  Expected: PASS（`text-codes.spec.ts` 找到新字段的文案）

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing/metrics.py web/locales tests/test_marketing_adds_to_cart.py
  git commit -m "每次加购成本：加购轮读加购列和 Meta 的归因设置列"
  ```

### Task 2.2：指标值、最少加购次数，改版前的方案不能用

- [ ] **Step 1: 写失败的测试**（同一文件。新类 `AddsToCartRulesTests(unittest.TestCase)`、`AddsToCartPlanFirstTests(MarketingWorkflowFixtures)`、`AddsToCartReportTests(AddsToCartRoundFixtures)`，夹具类 `AddsToCartRoundFixtures(ProgressFixtures)`。E4 的证据在前两个类；`AddsToCartReportTests` 是 Review Focus 1、2 走接口的证据）

  ```python
  from app.marketing.contracts import TestPlan as MarketingTestPlan  # as tests/test_marketing_test_quote.py does

  V1 = {"version": "marketing-eval-v1", "min_days": 7, "min_impressions": 1000, "min_clicks": 20, "min_purchases": 20,
        "min_spend": "20", "alpha": "0.05", "attribution_lag_days": 8, "allocation": "equal_budget",
        "max_spend_ratio": "2", "checkpoint": "end_of_window"}

  def adds_plan():
      plan = ad_test_plans.build_plan(ideas_row(), kept("c1", "c3"), ANSWERS, conditions())
      return plan.model_copy(update={"rules": plan.rules.model_copy(
          update={"business_metric": "cost_per_add_to_cart", "threshold": Decimal("2.5")})})

  class AddsToCartRulesTests(unittest.TestCase):
      def test_a_protocol_without_the_key_reads_and_dumps_as_before(self):
          self.assertEqual(EvaluationProtocol().model_dump(mode="json"), V1)
          read = EvaluationProtocol.model_validate(V1)
          self.assertEqual((read.min_adds_to_cart, read.model_dump(mode="json"), min_adds_to_cart(V1)), (None, V1, 20))

      def test_a_plan_first_plan_is_refused_and_a_test_plan_is_not(self):
          plan = adds_plan()
          self.assertEqual(MarketingTestPlan.model_validate(plan.model_dump(mode="json")).rules.business_metric,
                           "cost_per_add_to_cart")
          row = SimpleNamespace(understanding_json=ad_test_plans.understanding(ideas_row()))
          for confirming in (False, True):
              with self.assertRaises(service.MarketingError) as caught:
                  service.validate_plan(row, plan, confirming=confirming)
              self.assertEqual((caught.exception.code, caught.exception.status), ("metric_not_available", 422))
          ad_test_plans.check_plan(ideas_row(), plan)  # a test project's plan may use it

  class AddsToCartRoundFixtures(ProgressFixtures):
      def adds_round(self) -> tuple[str, dict]:
          """bound_test() 的那一轮，快照改成按每次加购成本判：threshold "7.5"、attribution_window "1d_click"，重算 plan_hash。
          L3 之前没有命令能冻结这种轮次，所以测试直接改快照；返回 (test_id, round_row(...))。"""

      def adds_report(self, test_id, round_id, report_days, adds="4", *, adds_column="Adds to cart",
                      attribution="1-day click") -> tuple[dict, int]:
          """每天每个 Meta 广告一行：spend 10 + 第几天（从 0 数），10000 展示，100 点击，adds 次加购。adds_column=None 时
          没有加购列，attribution=None 时没有 "Attribution setting" 列。走测试的完整报表 preview（attribution_window
          "1d_click"、customer_file），再 confirm；返回 (preview 的 JSON, confirm 的状态码)。"""

  class AddsToCartReportTests(AddsToCartRoundFixtures):
      def test_a_seven_day_export_is_refused_on_an_adds_round(self):
          test_id, row = self.adds_round()
          preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7),
                                                attribution="7-day click or 1-day view")
          self.assertEqual(({i["code"] for i in preview["issues"]}, preview["issues"][0]["params"], confirmed),
                           ({"row_attribution_mismatch"}, {"expected": "1-day click", "found": "7-day click or 1-day view"}, 409))
          preview, confirmed = self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
          self.assertEqual((preview["issues"], confirmed), ([], 200))
  ```

  另外五条照下面写全：
  - `AddsToCartRulesTests.test_min_adds_to_cart_is_kept_once_set`：`EvaluationProtocol(min_adds_to_cart=30).model_dump(mode="json") == {**V1, "min_adds_to_cart": 30}`，`min_adds_to_cart({**V1, "min_adds_to_cart": 30}) == 30`；4 和 1000001 是 `ValidationError`。
  - `AddsToCartRulesTests.test_the_planner_is_still_offered_three_metrics`：`competitor` 为 `False`、`True` 时，`planner_plan_schema(competitor=...)["$defs"]["DecisionRules"]["properties"]["business_metric"]["enum"] == ["cpa", "roas", "ctr"]`。
  - `AddsToCartPlanFirstTests.test_a_plan_first_project_cannot_save_or_confirm_the_metric`：`project = self.drafted()`，把 `plan["rules"]["business_metric"]` 改成 `"cost_per_add_to_cart"`。`self.edit(project, "save_plan", plan=...)` 和 `"confirm_plan"` 都是 `(422, "metric_not_available")`，`self.read(project)["revision"]` 不变。
  - `AddsToCartPlanFirstTests.test_a_round_frozen_without_the_key_replays_and_reads_as_before`：`project = self.confirmed()`，`row = self.start_round(project)`。`"min_adds_to_cart" not in row["snapshot"]["protocol"]`；再 `start_round(project)` 得到同一个 id。同样的请求、`protocol` 多 `"min_adds_to_cart": 30` 时是 `(409, "round_already_frozen")`。
  - `AddsToCartReportTests.test_a_report_without_adds_or_with_an_empty_cell_is_refused`：`adds_column=None` 时 `issues[0] == {"row": 1, "field": "adds_to_cart", "code": "required_column_missing"}`，confirm 409。`adds=""` 时 `{(i["field"], i["code"]) for i in issues} == {("adds_to_cart", "missing_value")}`，confirm 409。

  报表的两条走测试自己的报表接口，证明 Task 2.1 的读法在这条路上同样拒绝（`ad_test_reports.NOT_REFUSED` 不含这三种代码）。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py -v`
  Expected: FAIL，`ImportError: cannot import name 'min_adds_to_cart'`

- [ ] **Step 3: 改合同和方案校验**

  - `contracts.py:281`：`Literal["cpa", "roas", "ctr", "cost_per_add_to_cart"]`。
  - `workflow_contracts.py`：加 `MIN_ADDS_TO_CART = 20` 和 `min_adds_to_cart(protocol: dict) -> int`。`EvaluationProtocol` 在 `min_purchases` 后加 `min_adds_to_cart: int | None = Field(default=None, ge=5, le=1000000, exclude_if=lambda v: v is None)`，`version` 仍是 `marketing-eval-v1`。这样写有两个原因：
    - `exclude_if`（仓库用的 pydantic 2.14.3 支持）让没写这一项的协议 dump 出来和以前一字不差。依赖这一点的有：冻结重放的比较 `workflow.py:131`、幂等指纹（`_resource_command` 对 `body.model_dump` 求 hash）、第 2 步的 `quote_hash`（`ad_test_plans.py:313`）、评估比较前几轮的 `p["protocol"] == protocol`（`evaluation.py:129`）。
    - 用 `int | None` 而不用 `int = 20`：生成的 TS 类型会把带默认值的字段变成必填，`web/components/workspace/MarketingExecution.tsx:1274` 自己拼的协议就过不了 `tsc`。
  - `service.py`：加 `PLAN_FIRST_METRICS`。`validate_plan` 加参数 `allow_adds_to_cart: bool = False`。第一项检查：不允许，并且指标不在 `PLAN_FIRST_METRICS` 里，就 `raise MarketingError("metric_not_available", "每次加购成本只用在从广告想法开始的测试里；请改选每单成本、ROAS 或点击率。")`（422）。
  - `ad_test_plans.check_plan`：传 `allow_adds_to_cart=True`。
  - `planner.planner_plan_schema`：把 `DecisionRules.business_metric` 的 `enum` 改回 `list(service.PLAN_FIRST_METRICS)`，策划读到的结构和以前一样。
  - 两套文案加 `error-metric_not_available`：
    - 英文：`"Cost per add to cart is only used in tests started from ad ideas. Choose cost per purchase, ROAS or CTR."`
    - 中文：`"每次加购成本只用在从广告想法开始的测试里，请改选每单成本、ROAS 或点击率。"`
  - 重新生成：`python scripts/generate_openapi.py`，再 `bash scripts/generate_all.sh`（`TestPlan`、`FrozenTestPlan`、`EvaluationProtocol-Input/-Output` 会变）。等它跑完再跑 `make web-verify`。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py tests/test_marketing_test_quote.py tests/test_marketing_planning.py tests/test_marketing_workflow.py tests/test_marketing_competitor_rules.py tests/test_marketing_evaluation.py tests/test_openapi_generation.py -q`，再 `make web-verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_adds_to_cart.py
  git commit -m "每次加购成本：指标值和最少加购次数，改版前的方案不能用"
  ```

### Task 2.3：判断和评估

- [ ] **Step 1: 写失败的测试**（同一文件，新类 `AddsToCartJudgeTests`、`AddsToCartEvaluationTests`，都是 `unittest.TestCase`；`AddsToCartReportTests` 里再加一条）

  ```python
  def twin(metric, field, **config):
      """Seven days, spend 10..16 and 4 or 5 of ``field`` a day: 91 spent for 31."""
      daily = [{"spend": str(10 + d), "impressions": 1000, "clicks": 30, field: str(4 + d % 2)} for d in range(7)]
      return {"snapshot_hash": "d" * 64, "experiment": {"config": {"primary_metric": metric, f"{metric}_threshold": "7.5",
              "alpha": "0.05", "bootstrap_samples": 500, "min_days": 3, "min_impressions": 0, **config}},
              "entries": [{"id": "group:g1", "position": 0, "daily": daily}]}

  #: digest(evaluate_snapshot(fixture())) under each rule (threshold), computed on main 8079db3 before L2.
  EVALUATED_BEFORE_L2 = {"cpa": (None, "4dc02cfff7aaa36ad9c737a5671b494b4d7eefe3fc3d2ae1f5fa297933ce3189"),
                         "roas": ("1.5", "b33164a367e346a96b1357d09122194727098b26b912abc6679d2b1e75550b4a"),
                         "ctr": ("0.005", "60b93d1cb137c662a1d29f06a22f8428edf9bd88d1956c39128e5658981d1282")}

  def adds_inputs(adds=None):
      """``fixture()`` judged by cost per add to cart (threshold 7.5): ads 0 and 1 (group g1) add 20 a day, ads 2-4
      (group g2) 4; ``adds`` maps an ad id to another daily value."""

  class AddsToCartJudgeTests(unittest.TestCase):
      def test_cost_per_add_to_cart_is_spend_over_adds_with_the_cpa_bootstrap(self):
          adds = judge(twin("cost_per_add_to_cart", "adds_to_cart", min_adds_to_cart=20))["entries"][0]
          cpa = judge(twin("cpa", "purchases", min_purchases=20))["entries"][0]
          interval = ("estimate", "interval_low", "interval_high")
          self.assertEqual((adds["verdict"], *[adds[k] for k in interval]),
                           ("win", "2.935483870968", "2.562500000000", "3.357142857143"))
          self.assertEqual([adds[k] for k in interval], [cpa[k] for k in interval])
          self.assertEqual(adds["totals"]["adds_to_cart"], "31.000000000000")
          self.assertEqual(set(cpa["totals"]), {"days", "impressions", "clicks", "spend", "purchases", "purchase_value"})

  class AddsToCartEvaluationTests(unittest.TestCase):
      def test_order_roas_and_click_rounds_are_evaluated_exactly_as_before(self):
          for metric, (threshold, expected) in EVALUATED_BEFORE_L2.items():
              inputs = fixture()
              if threshold:
                  inputs["snapshot"]["plan"]["rules"].update(business_metric=metric, threshold=threshold)
              self.assertEqual(digest(evaluate_snapshot(inputs)), expected, metric)

      def test_the_lower_cost_per_add_to_cart_is_the_one_that_separates(self):
          result = evaluate_snapshot(adds_inputs())
          groups = {r["id"]: r for r in result["results"] if r["kind"] == "group"}
          self.assertEqual((result["metric"], result["relative_status"], result["relative_group_ids"]),
                           ("cost_per_add_to_cart", "separated_under_observed_conditions", ["group:g1"]))
          self.assertEqual((groups["group:g1"]["estimate"], groups["group:g2"]["estimate"]), ("0.650000000000", "3.250000000000"))
          self.assertEqual(groups["group:g1"]["totals"]["adds_to_cart"], "280.000000000000")
  ```

  另外六条照下面写全：
  - `AddsToCartJudgeTests.test_fewer_adds_than_the_minimum_is_inconclusive_with_its_own_reason`：`twin(..., min_adds_to_cart=32)` 的 `(verdict, reason_codes) == ("inconclusive", ["insufficient_adds_to_cart"])`；`min_adds_to_cart=31` 时是 `"win"`。
  - `AddsToCartEvaluationTests.test_an_adds_round_qualifies_no_ad_and_never_ends_with_none_qualified`：`adds_inputs()` 的 `qualified_asset_version_ids == []`。threshold 改 `"0.01"` 后每张图都是 `does_not_pass`，`all_assets_failed` 仍是 `False`。
  - `AddsToCartEvaluationTests.test_the_minimum_comes_from_the_protocol_and_is_twenty_without_it`：`adds_inputs({"0": "2"})` 里 `asset:v0` 七天 14 次，`reason_codes` 含 `"insufficient_adds_to_cart"`。`snapshot["protocol"]["min_adds_to_cart"] = 10` 再评估，不含。
  - `AddsToCartEvaluationTests.test_an_unknown_add_to_cart_is_missing_and_orders_are_not_needed`：每行 `purchases` 改成 `None`，广告 `"3"` 第一天的 `adds_to_cart` 改成 `None`。`"missing_metric_value"` 在 `asset:v3`、`group:g2` 的 `reason_codes` 里，不在 `asset:v0`、`group:g1` 里。
  - `AddsToCartEvaluationTests.test_identical_daily_costs_are_degenerate_as_for_cpa`：广告 0、1 每天的 `adds_to_cart` 等于当天的 `spend`。`group:g1` 的 `interval_low == interval_high`，`business_status` 是 `"uncertain"`，`reason_codes` 含 `"degenerate_daily_uncertainty"`，`relative_status` 是 `"insufficient"`。
  - `AddsToCartReportTests.test_an_adds_round_is_evaluated_by_cost_per_add_to_cart`：7 天、每天 4 次的报表确认后 `self.evaluate(row["id"])`，读 `self.round_row(row["id"])["evaluation"]`（路由按 `WorkflowEvaluation` 校验过）。`metric` 是 `"cost_per_add_to_cart"`，`qualified_asset_version_ids == []`，`all_assets_failed` 是 `False`；每组 `Decimal(totals["adds_to_cart"]) == 28 × 组里的广告数`，`Decimal(estimate) == Decimal("3.25")`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py -k "Judge or Evaluation or evaluated_by" -v`
  Expected: `test_order_roas_and_click_rounds_are_evaluated_exactly_as_before` PASS，它守住别的指标不变；其余 FAIL（判断那里是 `ValueError: unsupported primary_metric: cost_per_add_to_cart`）

- [ ] **Step 3: 改判断、评估和评估的合同**

  - `judge.py`：
    - 认 `"cost_per_add_to_cart"`。只在这个指标时，`totals` 多 `"adds_to_cart": _fmt(加购合计)`；别的指标的 `totals` 不变。
    - 新的一支放在订单那一支之前：加购少于 `config.get("min_adds_to_cart", 1)` 报 `insufficient_adds_to_cart`，花费为 0 报 `no_spend`。
    - 区间用 `_bootstrap_ratios(daily, numerator="spend", denominator="adds_to_cart", ..., zero_denominator_is_infinite=True)`，门槛读 `cost_per_add_to_cart_threshold`，输赢判法同 `cpa`。
  - `evaluation.py`：
    - 加两个常量：`LOWER_IS_BETTER = ("cpa", "cost_per_add_to_cart")`、`NO_QUALIFIED = ("ctr", "cost_per_add_to_cart")`。
    - 只在加购指标时：每天的合计多 `adds_to_cart`，读 `record.get("adds_to_cart")`，为 `None` 报 `missing_metric_value`；`config` 多 `"min_adds_to_cart": min_adds_to_cart(protocol)`。
    - 第 92 行的退化区间也认这个指标；第 115 行按 `LOWER_IS_BETTER` 比；第 120 行和第 164 行按 `NO_QUALIFIED` 排除。
  - `workflow_contracts.py`：`EvaluationResult.metric`、`WorkflowEvaluation.metric` 加这个值；`MetricTotals` 加 `adds_to_cart: str | None = Field(default=None, exclude_if=lambda v: v is None)`，别的轮次的回应不多键。
  - 两套文案加 `marketing-reason-insufficient_adds_to_cart`：英文 `"Adds to cart are below the declared minimum."`，中文 `"加购次数低于设定的最低值。"`。
  - 重新生成：`python scripts/generate_openapi.py`，再 `bash scripts/generate_all.sh`。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py tests/test_marketing_evaluation.py tests/test_marketing_test_schedule.py tests/test_marketing_test_progress.py tests/test_marketing_integration_contracts.py tests/test_openapi_generation.py -q`，`python -m pytest tests/test_foundation.py -k judge -q`，再 `make web-verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_adds_to_cart.py
  git commit -m "每次加购成本：判断和评估，加购轮不说达标"
  ```

### Task 2.4：目前的数字带上加购

- [ ] **Step 1: 写失败的测试**（新类 `AddsToCartProgressTests(AddsToCartRoundFixtures)`；网页一条写进 `web/__tests__/domain-client/gateway.spec.ts`）

  ```python
  COMPARISON_KEYS = {"id", "label", "asset_version_ids", "spend", "purchases", "cost_per_purchase",
                     "remaining_purchases", "conditions_changed"}

  class AddsToCartProgressTests(AddsToCartRoundFixtures):
      def with_adds(self, test_id, round_id, status=200):
          """GET progress?include_adds_to_cart=true；200 时用 MarketingTestProgress 校验，返回 JSON。"""

      def test_with_the_flag_each_group_shows_adds_and_cost_per_add(self):
          test_id, row = self.adds_round()
          empty = self.with_adds(test_id, row["id"])
          self.assertEqual({(c["adds_to_cart"], c["cost_per_add_to_cart"]) for c in empty["comparisons"]}, {("0", None)})
          self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 3))
          for comparison in self.with_adds(test_id, row["id"])["comparisons"]:
              ads = len(comparison["asset_version_ids"])  # one Meta ad each
              self.assertEqual((comparison["adds_to_cart"], comparison["cost_per_add_to_cart"]), (str(12 * ads), "2.75"))
  ```

  ```ts
  test('the numbers so far ask for adds to cart only when told to (#316)', async () => {
    const fetchMock = jest.fn().mockImplementation(async () => jsonResponse(200, {}));
    const { gateway } = makeGateway(fetchMock);
    const ids = { workspaceSlug: 'acme', testId: 'mp_test', roundId: 'mround_1' };
    await gateway.getMarketingTestProgress({ ...ids, includeAddsToCart: true });
    await gateway.getMarketingTestProgress(ids);
    const url = new URL(fetchMock.mock.calls[0][0], 'https://local.test');
    expect(url.searchParams.get('include_adds_to_cart')).toBe('true');
    expect(fetchMock.mock.calls[1][0]).not.toContain('?');
  });
  ```

  另外三条照下面写全：
  - `test_without_the_flag_the_numbers_are_exactly_as_before`：`adds_round()` 传过报表之后，不带参数的 GET 和 `deviate()` 的回应，顶层键都是原来的 14 个，每个 comparison 的键 `== COMPARISON_KEYS`。
  - `test_an_order_round_shows_no_adds_even_with_the_flag`：`bound_test()` 的订单轮，`upload(round_id, days(date(2025, 1, 1), 3), purchases=2)` 之后，`with_adds` 每组是 `(None, None)`，其余字段和不带参数时一样。
  - `test_another_workspace_cannot_read_it_with_the_flag`：照 `ProgressAccessTests`，`self.use(另一个工作区)` 后带参数 GET，得到 `(404, "marketing_test_not_found")`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py::AddsToCartProgressTests -v`
  Expected: 带参数的两条 FAIL，`KeyError: 'adds_to_cart'`（参数还没人认）；不带参数的和另一个工作区的已经通过，它们守住不变的部分

- [ ] **Step 3: 加查询参数**

  - `ad_test_progress.progress` 加 `include_adds_to_cart: bool = False`。为真时每个比较对象多两项：
    - 加购轮：`adds_to_cart = _count(合计)`；`cost_per_add_to_cart = _money(花费 / 合计)`，合计为 0 时是 `None`。
    - 别的轮次：两项都是 `None`。
    - 不为真时字典里没有这两个键。
  - `ad_test_progress_contracts.MarketingTestProgressComparison` 加 `adds_to_cart: str | None = None`、`cost_per_add_to_cart: str | None = None`，注释写明只在 `include_adds_to_cart=true` 时出现、还不是结论。
  - `ad_tests_api.py`：`get_progress` 加 `include_adds_to_cart: bool = False` 并传下去。它和 `record_deviation`（也返回 `MarketingTestProgress`）都加 `response_model_exclude_unset=True`，不带参数的回应就不多键。两个路由返回的字典已经写全原有的每个字段，所以原有的键一个不少。
  - `gateway.ts`：接口和实现的 `getMarketingTestProgress` 加 `includeAddsToCart?: boolean`，路径后接 `this.buildQuery({ include_adds_to_cart: params.includeAddsToCart || undefined })`。`useTestInProgress` 不动，F3 再打开。
  - 重新生成：`python scripts/generate_openapi.py`，再 `bash scripts/generate_all.sh`。策略文件不动，`gateway-operations.spec.ts` 里的数仍是 283。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py tests/test_marketing_test_progress.py -q`，再 `make verify` 和 `make web-verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_adds_to_cart.py
  git commit -m "每次加购成本：目前的数字可以带上加购次数和每次加购成本"
  ```

---

## L3：后端：比主张的第 1 轮

**Files:**
- Create: `app/marketing/ladder.py`、`migrations/versions/zzy318a1b2c3_marketing_ladder.py`（`down_revision = "zzx315a1b2c3"`）
- Modify: `app/marketing/models.py:12-42`（`ladder_json`、检查约束 `ladder_test_only`）、`app/marketing/ad_test_plans.py`（`estimate` 第 191–205 行、`build_plan` 第 234–298 行；新函数 `build_claims_round_plan`、文案 `LADDER_TEXT`）
- Modify: `app/marketing/ad_tests.py`（`plan_summary` 第 61–64 行、`detail` 第 75–83 行、`start` 第 258–316 行、`_refuse` 第 319–341 行、`complete_start` 第 484 行、`history` 第 716 行；新函数 `start_ladder`）
- Modify: `app/marketing/ad_tests_api.py`（两个路由）、`app/marketing/ad_tests_contracts.py`（五个新类）、`app/marketing/ad_test_schedule.py:165-187`（`result`）、`app/marketing/workflow.py:464-537`（`create_handoff`）、`app/marketing/export_text.py:74-125`、`app/marketing/handoff_worker.py:55`
- Modify（迁移头）：`tests/test_library_migration.py:151-152,266-267`、`tests/test_library_ui_gate0_migration.py:165-166`、`tests/test_localization_migration.py:137-138`、`tests/test_usage_event_checks.py:65-69`
- Modify: `contracts/openapi/marketai-domain-v1-policy.json`、`web/lib/domain-client/gateway.ts`、`web/__tests__/domain-client/gateway.spec.ts`、`web/__tests__/domain-client/gateway-operations.spec.ts`、`web/locales/en/common.json`、`web/locales/zh-CN/common.json`；重新生成 `contracts/openapi/marketai-domain-v1.json`、`web/lib/domain-client/generated/`
- Test: `tests/test_marketing_ladder.py`（新建，不走接口）、`tests/test_marketing_ladder_start.py`（新建，走接口）
- 迁移 `zzy318a1b2c3_marketing_ladder`；接口 283 → 285。

**Interfaces:**
- Consumes：
  - L1：`ideas_qc.passed_ads(session, ctx, row) -> list[tuple]`；测试用质检接口 `POST /marketing/ideas/{project_id}/ads/{asset_version_id}/qc` 标通过、打回。
  - L2：`ad_test_plans.check_plan`（已允许加购指标）、`EvaluationProtocol.min_adds_to_cart`、`workflow_contracts.MIN_ADDS_TO_CART`、`min_adds_to_cart`、模板列键 `adds_to_cart`；夹具 `tests.test_marketing_adds_to_cart.AddsToCartRoundFixtures`（`adds_round`、`adds_report`）。
  - 第 2 步：`ad_tests` 的 `kept_ad`、`checks_quote`、`product_link`、`in_progress`、`_quoted`、`_attach_kept`（读 `made.pairs`、`made.kept`）、`_admit_checks`、`complete_start`；`ad_test_plans` 的 `KeptAd`、`Conditions`、`subjects`、`schedule`、`money`、`as_dict`；`ideas_export.statuses`、`confirmed_audience`。夹具：`tests.test_marketing_test_quote`（`ideas_row`、`kept`、`ANSWERS`、`conditions`）、`tests.test_marketing_test_start.TestStartFixtures`、`tests.test_marketing_test_package.PackageCommands`、`tests.test_marketing_test_schedule.days`。
- Produces（L4、L5、F2、F3 用这些名字）：
  - `ladder.is_ladder(test) -> bool`：`flow == "ads_test"` 并且 `ladder_json is not None`。
  - `MarketingProjectRecord.ladder_json`：`{"version": 1, "adds_to_cart_tracked": bool, "target_cost": "40.00", "estimate": <ladder.estimate 的返回>}`，开始时写，之后不改。
  - 常量：`ADDS_PER_ORDER = 4`、`ROUND_TWO_EXPRESSIONS = 4`、`ROUND_THREE_VERSIONS = 3`、`CTR_REFERENCE = Decimal("0.01")`、`QUOTE_VERSION = "marketing-ladder-quote-v1"`、`COMPARES = {"screen_angles": "claims", "match_expressions": "expressions", "optimize_elements": "elements"}`。
  - `ladder.RoundRules`（frozen dataclass：`metric: str`、`threshold: Decimal`、`attribution_window: str`、`protocol: EvaluationProtocol`）；`ladder.round_rules(stage: str, *, adds_to_cart_tracked: bool, target_cost: Decimal) -> RoundRules`，E5 的三行都在，别的 `stage` 是 `ValueError`，L5 开下一轮用它；`ladder.by_orders(snapshot: dict) -> bool`：冻结方案的指标是 `cpa`。
  - `ladder.estimate(claims: int, target_cost: Decimal, duration_days: int, *, adds_to_cart_tracked: bool) -> dict`：`{"cost_per_add_to_cart": str, "rounds": [三个 {"ordinal", "compares", "groups", "metric", "attribution_window", "budget", "days_to_result"}], "media_budget": str}`。
  - `ladder.quote(session, ctx, ideas_row, answers) -> dict`；`ladder.quoted(...) -> tuple[dict, SimpleNamespace]`，后者带 `pairs`、`kept`（通过的图，`KeptAd`）、`plan`、`freeze`、`estimate`。
  - `ladder.package_terms(snapshot: dict) -> dict`：`{"compares", "groups", "metric", "attribution_window"}`，是梯子轮次广告包 manifest 的 `"ladder"` 键。
  - `ad_test_plans.build_claims_round_plan(ideas_row, passed_ads: list[KeptAd], answers: MarketingLadderAnswers, conditions: Conditions, rules: ladder.RoundRules) -> TestPlan`。
  - `ad_tests.start_ladder(session, ctx, ideas_row, revision: int, body: StartMarketingLadder) -> MarketingProjectRecord`，审计事件 `marketing.ladder_started`；`ad_tests.plan_summary(plan: dict, ladder_json: dict | None = None) -> dict`。
  - 合同：`MarketingLadderAnswers`、`StartMarketingLadder`、`MarketingLadderSubject`、`MarketingLadderRoundEstimate`、`MarketingLadderQuote`（字段见 Task 3.2）。开始的回应沿用 `MarketingTestDetail`：201，ETag `"1"`，没有 `Location`。
  - 接口：`get_marketing_ladder_quote` `GET /marketing/ideas/{project_id}/ladder-quote`，查询参数就是 `MarketingLadderAnswers`；`start_marketing_ladder` `POST /marketing/ideas/{project_id}/ladder`，幂等，If-Match 广告想法的修订号。网页：`gateway.getMarketingLadderQuote({workspaceSlug, projectId, query})`、`gateway.startMarketingLadder({workspaceSlug, actionInstanceId, projectId, expectedRevision?, body})`。
  - 新错误代码：`no_passed_ads`、`passed_claims_too_few`、`passed_ads_execution_mixed`、`ladder_quote_changed`、`passed_ad_review_rejected`。

**这一块定下的：**
- 梯子的规则、估算和报价放 `ladder.py`，L4、L5 接着往里加。开始梯子放 `ad_tests.py`，和第 2 步的开始共用锁、检查、建项目、冻结、挂图、受理检查的代码。`build_claims_round_plan` 和 `build_plan` 共用从 `build_plan` 抽出的组装部分，`build_plan` 的输出由六个摘要守住。
- 比主张是固定的：每个有通过图的主张一组。通过的图只落在 1 个主张里时报 `passed_claims_too_few`，不退回比讲法或单张检查，第 2 步的 `comparison_of` 不用。
- 梯子的回答没有 `attribution_window`：每轮的归因由 E5 定，用户不能改。`adds_to_cart_tracked` 必填，页面默认“记录”。
- 不记录加购的测试，估算和“够不够”照样按加购算（每组 20 次 × 估计的加购成本），因为设计 §5.9 只给了这一种估法。点击率的局限写进方案的局限（设计 §5.3），报价原样返回方案的 `limitations`。
- 估计的加购成本 = 目标 ÷ 4，算的时候不取整，只在输出时 `money()`。`ladder_json["target_cost"]` 是 `money(target_cost)`。总预算默认 = 三轮估算之和（E12）；第 1 轮预算超过它、用户又没改上限时，方案过不了 `TestPlan`，报价给 `plan_invalid`，`plan_error = "small_round_budget_exceeds_media_budget"`。
- 不能开始的原因按这个顺序取第一个，开始时按同一个原因拒绝：`ideas_not_ready` → `no_passed_ads` → `passed_claims_too_few` → `ads_not_exportable` → `passed_ads_execution_mixed` → `start_date_past` → `landing_page_required` → `plan_invalid` → `checks_unavailable`。
- 新错误代码只用在梯子上，文案说“通过质检”。沿用的代码（`ads_not_exportable`、`test_in_progress`、`stale_marketing_revision`、`plan_invalid`、`checks_unavailable`、`start_date_past`、`landing_page_required`、`ideas_not_ready`）文案本来就不提“留下”。检查之后生成广告包的 `complete_start` 不分梯子，它少见的 `no_kept_ads`、`ad_review_rejected` 仍说“留下”，这一块不改。
- 一个产品同时只有一个进行中的测试：`ad_tests.in_progress` 按 `flow` 查，梯子和第 2 步的测试互相挡住，不用改。
- 加购轮方案的 `threshold` 是目标 ÷ 4，所以详情和历史里的 `plan_summary.target_cost`，梯子测试改读 `ladder_json["target_cost"]`：只改值，不加字段。进行中页面（`ad_test_progress`）的 `target_cost` 在加购轮仍是参考值，这里不改，F3 不显示它。
- 广告包：梯子轮次的 manifest 多一个键 `"ladder"`，README 按它在末尾加几行，加购轮的日报模板多一列 `adds_to_cart`。没有这个键的广告包（第 2 步、`plan_first`）README 和模板一字不变，由摘要守住。manifest 的顶层键不在任何接口的回应里，`manifest_hash` 只在梯子轮次变。
- 迁移：`marketing_projects` 加可空 JSON 列 `ladder_json` 和检查 `ladder_json IS NULL OR flow = 'ads_test'`。这张表已强制 RLS、整张表授权给三种角色，不改授权，也不改 `domain-tenant-roles.sql`。有梯子测试时降级拒绝（删掉这一列，梯子测试就成了“留下”的测试）。
- 不加 `ReadOperationId`、`CommandOperationId`：F2 的 hooks 照第 2 步直接调网关。Review Focus 1–5 都不在 L3。
- **加购轮的结果接口（待确认）。** L2 留给这一块的要求是：`get_marketing_test_result`（`ad_test_schedule.result`）在加购轮不说“达标”（`meets_goal`）、不返回 `remaining_purchases`，只返回组与组之间的比较（E7）。最后半句做不到：`MarketingTestComparisonResult.status` 只有 `meets_goal | misses_goal | not_clear`，`remaining_purchases` 是必填的整数，不加字段、不改类型就放不进 E7 的分类。建议：梯子测试里不按订单判的轮次（加购轮、点击率轮），`comparisons` 返回空列表，其余字段照旧；组与组之间的比较由 L4 的 `get_marketing_ladder` 给，F3 的结果页读 L4。按订单判的轮次和第 2 步的测试不变。

### Task 3.1：梯子测试的标记和每轮的判法，加购轮的结果不说达标

**Files:** 新建 `app/marketing/ladder.py`、迁移、两个测试文件；改 `app/marketing/models.py`、`app/marketing/ad_test_schedule.py`、四个迁移头测试。
**Interfaces:** 产出常量、`is_ladder`、`RoundRules`、`round_rules`、`by_orders`、`estimate`，以及 `ladder_json` 这一列。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder.py`：类 `LadderRulesTests`、`LadderMigrationDowngradeTests`，都是 `unittest.TestCase`；`tests/test_marketing_ladder_start.py`：类 `LadderResultTests(AddsToCartRoundFixtures)`。E1、E5、E12 和结果接口的证据）

  ```python
  #: ladder.estimate(2, Decimal("40"), 7, adds_to_cart_tracked=True)["rounds"]; Tasks 3.2 and 3.3 assert it too.
  ROUNDS = [
      {"ordinal": 1, "compares": "claims", "groups": 2, "metric": "cost_per_add_to_cart",
       "attribution_window": "1d_click", "budget": "400.00", "days_to_result": 10},
      {"ordinal": 2, "compares": "expressions", "groups": 4, "metric": "cost_per_add_to_cart",
       "attribution_window": "1d_click", "budget": "800.00", "days_to_result": 10},
      {"ordinal": 3, "compares": "elements", "groups": 3, "metric": "cpa",
       "attribution_window": "7d_click_1d_view", "budget": "2400.00", "days_to_result": 16}]
  V1 = EvaluationProtocol().model_dump(mode="json")

  class LadderRulesTests(unittest.TestCase):
      def test_only_a_test_project_with_ladder_json_is_a_ladder(self):
          for flow, ladder_json, expected in (("ads_test", {"version": 1}, True), ("ads_test", None, False),
                                              ("plan_first", {"version": 1}, False)):
              self.assertIs(ladder.is_ladder(SimpleNamespace(flow=flow, ladder_json=ladder_json)), expected)

      def test_claims_and_expressions_rounds_judge_adds_by_one_day_click(self):
          for stage in ("screen_angles", "match_expressions"):
              adds = ladder.round_rules(stage, adds_to_cart_tracked=True, target_cost=Decimal("40"))
              ctr = ladder.round_rules(stage, adds_to_cart_tracked=False, target_cost=Decimal("40"))
              self.assertEqual([(r.metric, r.threshold, r.attribution_window) for r in (adds, ctr)],
                               [("cost_per_add_to_cart", Decimal("10"), "1d_click"), ("ctr", Decimal("0.01"), "1d_click")])
              self.assertEqual(adds.protocol.model_dump(mode="json"), {**V1, "attribution_lag_days": 2, "min_adds_to_cart": 20})
              self.assertEqual(ctr.protocol.model_dump(mode="json"), {**V1, "attribution_lag_days": 2})

      def test_three_rounds_are_estimated_at_four_adds_an_order(self):
          self.assertEqual(ladder.estimate(2, Decimal("40"), 7, adds_to_cart_tracked=True),
                           {"cost_per_add_to_cart": "10.00", "rounds": ROUNDS, "media_budget": "3600.00"})

  class LadderResultTests(AddsToCartRoundFixtures):
      def make_ladder(self, test_id):
          with tenant_session(self.context) as session:
              session.get(MarketingProjectRecord, test_id).ladder_json = {
                  "version": 1, "adds_to_cart_tracked": True, "target_cost": "30.00",
                  "estimate": ladder.estimate(2, Decimal("30"), 7, adds_to_cart_tracked=True)}

      def test_an_adds_round_of_a_ladder_lists_no_goal_and_no_orders_left(self):
          test_id, row = self.adds_round()  # threshold 7.5: without the guard every group "meets the goal"
          self.make_ladder(test_id)
          self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))
          self.evaluate(row["id"])
          result = self.result(test_id, row["id"])
          self.assertIsNotNone(result["evaluation_id"])
          self.assertEqual((result["comparisons"], result["min_purchases"]), ([], 20))
          self.assertNotIn("meets_goal", json.dumps(result))
          self.assertNotIn("remaining_purchases", json.dumps(result))
  ```

  另外七条照下面写全：
  - `test_the_elements_round_judges_orders_as_before`：记录和不记录加购都是 `("cpa", Decimal("40"), "7d_click_1d_view")`，协议 dump 等于 `V1`；`round_rules("confirm_combination", ...)` 是 `ValueError`。
  - `test_the_add_cost_is_not_rounded_before_it_is_multiplied`：`estimate(3, Decimal("10.01"), 14, adds_to_cart_tracked=False)` 的 `cost_per_add_to_cart == "2.50"`、`media_budget == "950.95"`，`[(r["metric"], r["budget"], r["days_to_result"]) for r in rounds] == [("ctr", "150.15", 17), ("ctr", "200.20", 17), ("cpa", "600.60", 23)]`。
  - `test_by_orders_reads_the_frozen_metric`：`by_orders({"plan": {"rules": {"business_metric": m}}})` 只在 `"cpa"` 时为真，`"cost_per_add_to_cart"`、`"ctr"` 时为假。
  - `LadderMigrationDowngradeTests` 照 `tests/test_marketing_tests.py:290-330`（临时 SQLite 上 `alembic upgrade head`）写三条：`test_downgrade_without_ladders_drops_the_column`（降到 `zzx315a1b2c3` 成功，`PRAGMA table_info(marketing_projects)` 里没有 `ladder_json`）；`test_downgrade_refuses_while_a_ladder_exists`（插一条 `ads_first` 和一条 `ladder_json = '{"version": 1}'` 的 `ads_test`，降级失败，stderr 含 `ladder tests exist`，列还在）；`test_only_a_test_project_may_be_a_ladder`（带 `ladder_json` 的 `ads_first` 插不进去，`sqlite3.IntegrityError`）。
  - `LadderResultTests.test_an_orders_round_reads_the_same_with_or_without_ladder_json`：`bound_test()`，`self.upload(row["id"], days(date(2025, 1, 1), 7), purchases=10)`，`self.evaluate(row["id"])`；`before = self.result(...)` 的 `comparisons` 不为空，`make_ladder` 之后结果 `== before`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'ladder' from 'app.marketing'`

- [ ] **Step 3: 加 `ladder.py`、这一列和迁移**

  - `ladder.py`：Produces 里的常量、`RoundRules`、`is_ladder`、`round_rules`、`by_orders`、`estimate`。
    - `round_rules`：加购轮 `EvaluationProtocol(attribution_lag_days=2, min_adds_to_cart=MIN_ADDS_TO_CART)`、`threshold = target_cost / ADDS_PER_ORDER`；点击率轮 `EvaluationProtocol(attribution_lag_days=2)`、`CTR_REFERENCE`；订单轮 `EvaluationProtocol()`、`target_cost`。
    - `estimate`：每轮 `budget = money(组数 × 20 × 成本)`，前两轮的成本是 `target_cost / ADDS_PER_ORDER`，第 3 轮是 `target_cost`（20 取自 `MIN_ADDS_TO_CART` 和 `EvaluationProtocol().min_purchases`）；`days_to_result = duration_days + attribution_lag_days + 1`；`media_budget` 是三轮没取整的和再 `money()`。
  - `models.py`：`ladder_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)`，注释指向 E1；`__table_args__` 加 `CheckConstraint("ladder_json IS NULL OR flow = 'ads_test'", name="ladder_test_only")`。
  - 迁移照 `zzt247a1b2c3_marketing_test_projects.py` 写。docstring 写清这一列、检查、为什么不改授权、旧版本照常运行（不读这一列）、降级的条件。`upgrade` 用 `batch_alter_table` 加列和 `op.f("ck_marketing_projects_ladder_test_only")`。`downgrade` 在 PostgreSQL 上先 `set_config('row_security', 'off', true)`，有 `ladder_json IS NOT NULL` 的行就 `raise RuntimeError("ladder tests exist; dropping ladder_json would turn them into tests of kept ads")`。
  - 四个迁移头测试改成 `zzy318a1b2c3`，照现有注释加 `zzy318a1b2c3 (ladder tests, #318) follows zzx315a1b2c3 (ad QC marks, #315).`。
  - `ad_test_schedule.result`：`ladder.is_ladder(test_row) and not ladder.by_orders(row.snapshot_json)` 时不列组，`comparisons = []`。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py tests/test_marketing_tests.py tests/test_marketing_test_schedule.py tests/test_marketing_adds_to_cart.py tests/test_library_migration.py tests/test_library_ui_gate0_migration.py tests/test_localization_migration.py tests/test_usage_event_checks.py -q`，再 `make verify`
  Expected: PASS；退出码 0（PostgreSQL 的迁移和 RLS 检查也过）

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing/ladder.py app/marketing/models.py app/marketing/ad_test_schedule.py migrations/versions/zzy318a1b2c3_marketing_ladder.py tests
  git commit -m "一层一层往下测：梯子测试的标记和每轮的判法，加购轮的结果不说达标"
  ```

### Task 3.2：比主张第 1 轮的方案和报价

**Files:** 改 `app/marketing/ad_test_plans.py`、`app/marketing/ladder.py`、`app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`（`app/marketing/ad_tests.py` 只在抽共用部分时）、策略文件、`gateway.ts`、两个网关测试；重新生成；两个测试文件。
**Interfaces:** 用 Task 3.1 的 `round_rules`、`estimate`、常量；产出 `build_claims_round_plan`、`quoted`、`quote`、五个合同类、`get_marketing_ladder_quote`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder.py` 新类 `ClaimsRoundPlanTests(unittest.TestCase)`；`tests/test_marketing_ladder_start.py` 新类 `LadderQuoteTests`、`LadderQuoteAccessTests`。E3、E6、E12 和另一个工作区的证据）

  `tests/test_marketing_ladder_start.py` 的夹具 `LadderFixtures(PackageCommands, TestStartFixtures)`：`pass_ads(project, *combination_ids, decision="passed")` 走 L1 的质检接口，打回时原因是 `"unusable"`；`ladder_quote(project, expect=200, **params)` 默认 40、400、7 天、记录加购（`params` 用 Python 值），200 时用 `MarketingLadderQuote` 校验；`start_ladder(project, quote=None, expect=201, key=None, revision=None, **params)` 照 `start_test`，201 时用 `MarketingTestDetail` 校验，ETag 是 `"1"`，没有 `Location`；`ladder_of(test_id)` 读出测试项目这一行。

  ```python
  #: digest(build_plan(ideas_row(language), kept(*ads), ANSWERS, conditions()).model_dump(mode="json")), on main cf412c9.
  BUILT_BEFORE_L3 = {
      ("en-US", ("c1", "c3")): "38b049325f71ed2e2c1b7efc5c3c6d5aa483311483620bb766c69292600f4f11",
      ("en-US", ("c1", "c2")): "06da905c276cfb22037710a61a9e54a029b6f4d372dbda341c0e8d09a61fb6bd",
      ("en-US", ("c1",)): "a1e0aa4318a4636d75b7b4f8d63239c582cb6d3706a251efa72d81cb46fe7982",
      ("zh-CN", ("c1", "c3")): "3705bfc94d7b08bfd117c6e31d2a9c8b7b782756ec9b6e3d5b37420c78fa5d79",
      ("zh-CN", ("c1", "c2")): "e137d07ff77484514bed8c1b6690b4a516eac8f3c0f70a984d10afb24a8b6e88",
      ("zh-CN", ("c1",)): "ef59c2c83ca6dcdd803a8bf8826388643a0455e38aac734033e143e192004ea5"}

  def claims_plan(ads, *, tracked=True, language="en-US"):
      answers = MarketingLadderAnswers(target_cost=Decimal("40"), round_budget=Decimal("400"), duration_days=7,
                                       adds_to_cart_tracked=tracked)
      rules = ladder.round_rules("screen_angles", adds_to_cart_tracked=tracked, target_cost=Decimal("40"))
      return ad_test_plans.build_claims_round_plan(ideas_row(language), kept(*ads), answers,
                                                   conditions(media_budget=Decimal("3600")), rules)

  class ClaimsRoundPlanTests(unittest.TestCase):
      def test_the_step_two_plan_is_byte_for_byte_as_before(self):
          for (language, ads), expected in BUILT_BEFORE_L3.items():
              plan = ad_test_plans.build_plan(ideas_row(language), kept(*ads), ANSWERS, conditions())
              self.assertEqual(digest(plan.model_dump(mode="json")), expected, (language, ads))

      def test_one_group_per_claim_with_all_its_passed_ads(self):
          plan = claims_plan(("c1", "c2", "c3"))  # a2 is told one way only
          self.assertEqual((plan.stage, plan.comparison_kind, plan.limited_expression_coverage),
                           ("screen_angles", "whole_combinations", True))
          self.assertEqual([g.combination_ids for g in plan.groups], [["c1", "c2"], ["c3"]])
          self.assertEqual((plan.rules.business_metric, plan.rules.threshold, plan.small_round_budget, plan.media_budget),
                           ("cost_per_add_to_cart", Decimal("10"), Decimal("400"), Decimal("3600")))
          ad_test_plans.check_plan(ideas_row(), plan)

  class LadderQuoteTests(LadderFixtures):
      def test_passed_ads_of_two_claims_are_quoted_as_the_claims_round(self):
          project = self.exportable()
          self.pass_ads(project, "c1_1", "c1_2", "c2_1")
          quote, ads = self.ladder_quote(project), self.ads(project)
          self.assertEqual((quote["available"], quote["unavailable_reason"], quote["not_exportable"]), (True, None, []))
          self.assertEqual([(s["angle_id"], s["combination_ids"], s["budget"], s["expected_adds_to_cart"])
                            for s in quote["subjects"]], [("a1", ["c1_1", "c1_2"], "200.00", 20), ("a2", ["c2_1"], "200.00", 20)])
          self.assertEqual(quote["subjects"][1]["asset_version_ids"], [ads["c2_1"]["asset_version_id"]])
          self.assertEqual((quote["metric"], quote["attribution_window"], quote["attribution_lag_days"], quote["min_adds_to_cart"],
                            quote["estimated_cost_per_add_to_cart"], quote["tier"], quote["needed_budget"]),
                           ("cost_per_add_to_cart", "1d_click", 2, 20, "10.00", "enough", "400.00"))
          self.assertEqual((quote["rounds"], quote["default_media_budget"], quote["media_budget"], quote["max_small_rounds"]),
                           (ROUNDS, "3600.00", "3600.00", 3))
          self.assertEqual(date.fromisoformat(quote["conclusion_date"]) - date.fromisoformat(quote["end_date"]), timedelta(days=3))
          self.assertEqual(quote["checks"], {"available": True, "unavailable_reason": None, "quantity": 3,
                                             "maximum_cost": "0", "currency": "USD"})
  ```

  另外十条照下面写全：
  - `ClaimsRoundPlanTests.test_untracked_adds_give_a_ctr_plan_that_states_its_limit`：`tracked=False` 时 `(business_metric, threshold) == ("ctr", Decimal("0.01"))`，`LADDER_TEXT["en-US"]["ctr_limit"] in plan.limitations`，也过 `check_plan`。
  - `ClaimsRoundPlanTests.test_the_plan_speaks_the_ideas_language`：`zh-CN` 的 `question`、`rules.business_goal`、`rules.evidence_requirements` 都有 `languages.CJK` 匹配，`en-US` 的都没有。
  - `test_untracked_adds_are_quoted_by_ctr`：`adds_to_cart_tracked=False` 时 `(metric, min_adds_to_cart, attribution_lag_days) == ("ctr", None, 2)`，`[r["metric"] for r in rounds] == ["ctr", "ctr", "cpa"]`，`limitations` 含 `ctr_limit` 那一句，`quote_hash` 和记录加购时不同。
  - `test_passed_ads_are_not_filtered_by_export_and_each_is_named`（E3）：`self.checked_ads()`（每张都是草稿），通过 `c1_1`、`c2_1`：`(available, unavailable_reason) == (False, "ads_not_exportable")`，`not_exportable` 正好是这两张，`status` 都是 `"draft"`。
  - `test_only_current_passes_are_in_the_round`：通过 `c1_1`、`c2_1`、`c3_1` 再打回 `c3_1`，`c2_2` 只“留下”（`self.keep`）不质检：`subjects` 的 `angle_id` 是 `["a1", "a2"]`，图只有 `c1_1`、`c2_1`。
  - `test_one_claim_or_nothing_passed_is_no_claims_round`：只通过 `c1_1`、`c1_2` 是 `passed_claims_too_few`；只留下 `c1_1`、`c2_1`、什么都没通过是 `no_passed_ads`；两次都 `available is False`。
  - `test_a_round_budget_over_the_whole_test_is_refused_until_the_cap_is_raised`：`round_budget="3600.01"` 时 `(available, unavailable_reason, plan_error) == (False, "plan_invalid", "small_round_budget_exceeds_media_budget")`；再加 `media_budget="5000"` 就可以开始，`(media_budget, default_media_budget) == ("5000.00", "3600.00")`。
  - `test_the_hash_covers_the_passed_ads_and_the_fourth_answer`：同样的报价两次 hash 相同；再通过 `c2_2`，不同；打回 `c2_2`，回到第一次的 hash；`adds_to_cart_tracked=False`，不同。
  - `test_quoting_writes_nothing`：照 `tests/test_marketing_test_quote.py:408`。
  - `LadderQuoteAccessTests.test_another_workspace_and_other_flows_are_not_found`：照 `TestQuoteAccessTests` 的第一条。`plan_first` 项目、测试项目、`mp_missing` 都是 `(404, "marketing_project_not_found")`；另一个工作区读到的 `code`、`detail` 和不存在的项目一样。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'MarketingLadderAnswers'`。六个摘要是在 cf412c9 上算的：加上合同之后、改 `build_plan` 之前，`test_the_step_two_plan_is_byte_for_byte_as_before` 就通过。

- [ ] **Step 3: 合同、方案和报价**

  - `ad_tests_contracts.py`：
    - `MarketingLadderAnswers`：照 `MarketingTestAnswers` 的字段和校验，去掉 `attribution_window`；`duration_days` 后面加 `adds_to_cart_tracked: bool`，注释写明它决定前两轮按加购还是按链接点击率判、开始后不能换；`target_cost` 的注释改成“第 3 轮按它判，前两轮用它估钱”。时区校验两个类共用一个函数。
    - `StartMarketingLadder`：`answers: MarketingLadderAnswers`，`quote_hash`、`asset_version_ids` 同 `StartMarketingTest`。`MarketingLadderSubject`：`angle_id`、`title`、`combination_ids`、`asset_version_ids`、`budget: str`、`expected_adds_to_cart: int`。
    - `MarketingLadderRoundEstimate`：`ordinal: int`、`compares: Literal["claims", "expressions", "elements"]`、`groups: int`、`metric: Literal["cost_per_add_to_cart", "ctr", "cpa"]`、`attribution_window: AttributionWindow`、`budget: str`、`days_to_result: int`。
    - `MarketingLadderQuote`：照 `MarketingTestQuote`，去掉 `comparison`、`min_purchases`；`unavailable_reason` 是“这一块定下的”里那九个，`subjects: list[MarketingLadderSubject]`；另加 `limitations: list[str]`、`adds_to_cart_tracked: bool`、`metric: Literal["cost_per_add_to_cart", "ctr"]`、`min_adds_to_cart: int | None`、`estimated_cost_per_add_to_cart: str`、`rounds: list[MarketingLadderRoundEstimate]`、`media_budget: str`、`default_media_budget: str`、`max_small_rounds: int`。
  - `ad_test_plans.py`：
    - `estimate` 加 `need: int | None = None`，为 `None` 时用 `protocol.min_purchases`；返回的键不变，梯子把 `expected_orders` 当加购次数用。
    - 把 `build_plan` 写 document 的部分抽成私有函数，两个函数都调它。`build_claims_round_plan` 和 `comparison = "claims"` 时的 `build_plan` 只差：`question`、`business_goal`、`evidence_requirements`、`evaluation_schedule` 用 `LADDER_TEXT`（最少次数取 `min_adds_to_cart(rules.protocol.model_dump())`，等待天数取 `rules.protocol.attribution_lag_days`）；`business_metric`、`threshold` 取自 `rules`；够不够按 `estimate(..., target_cost / ladder.ADDS_PER_ORDER, protocol, need=MIN_ADDS_TO_CART)`，局限的说法用 `LADDER_TEXT[lang]["tier"]`；点击率轮多一条局限 `ctr_limit`；`media_budget` 就是 `conditions.media_budget`（报价已经放进默认值）。
    - `LADDER_TEXT` 有 `en-US`、`zh-CN` 两套，键是 `question`（按指标）、`goal`（按指标）、`evidence`（按指标）、`schedule`、`tier`（`direction`、`rough`）、`ctr_limit`。用 §5.11 的词，不出现“达标”。定死的三句：
      - 加购的 `question`：`"Which of these {n} claims gets adds to cart at the lowest cost?"` / `"这 {n} 个主张里，哪个的每次加购成本最低？"`
      - 点击率的 `question`：`"Which of these {n} claims gets the highest link click-through rate?"` / `"这 {n} 个主张里，哪个的链接点击率最高？"`
      - `ctr_limit`：`"Judged by link click-through rate because the store doesn't record adds to cart in Meta. Curious or exaggerated claims tend to get more clicks."` / `"店铺没在 Meta 里记录加购，这一轮按链接点击率判。猎奇、夸张的说法容易被点。"`
  - `ladder.py`：
    - `quoted` 照 `ad_tests._quoted` 写。不同的是：图来自 `ideas_qc.passed_ads`，用 `ad_tests.kept_ad` 转成 `KeptAd`；原因按“这一块定下的”的顺序取；分组固定是 `subjects(doc, passed, "claims")`；日期按 `round_rules("screen_angles", ...)` 的协议排，`FreezeRound` 的归因用它的 `attribution_window`；`Conditions.media_budget = answers.media_budget or Decimal(estimate(len(subjects), ...)["media_budget"])`；方案用 `build_claims_round_plan` 再 `check_plan`；`limitations` 是方案的局限，没有方案时是 `[]`。可以把 `_quoted` 里算日期、落地页、`Conditions` 的一段抽出来两边共用。
    - `quote_hash(ideas_revision, passed, answers, conditions: dict, checks: dict, protocol, plan, estimate: dict) -> str` 是 `service.digest([QUOTE_VERSION, ideas_revision, sorted([ad.asset_version_id, ad.intent_hash] for ad in passed), answers.model_dump(mode="json"), conditions, checks, protocol.model_dump(mode="json"), plan, estimate])`。`quote` 返回 `quoted(...)[0]`，只读。
  - `ad_tests_api.py`：照 `get_test_quote` 加 `@ideas_router.get("/{project_id}/ladder-quote", operation_id="get_marketing_ladder_quote", response_model=MarketingLadderQuote)`，查询参数是 `Annotated[MarketingLadderAnswers, Query()]`。
  - 新接口的六步：`python scripts/generate_openapi.py`；策略文件照 `get_marketing_test_quote` 加 `get_marketing_ladder_quote`（`/api/domain/v1/w/:slug/marketing/ideas/:project_id/ladder-quote`，`0 / 131072 / false`）；`bash scripts/generate_all.sh`；`gateway.ts` 照 `getMarketingTestQuote` 加 `getMarketingLadderQuote`；`gateway-operations.spec.ts` 改成 284，注释 ``// 283 -> 284: quoting the claims round of a ladder test `get_marketing_ladder_quote` (#318).``；`gateway.spec.ts` 加一条：路径是 `/api/domain/v1/w/acme/marketing/ideas/mp_ideas/ladder-quote`，查询里有 `adds_to_cart_tracked=true`。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py tests/test_marketing_test_quote.py tests/test_marketing_test_start.py tests/test_openapi_generation.py -q`，再 `make verify` 和 `make web-verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py
  git commit -m "一层一层往下测：比主张第 1 轮的方案和报价"
  ```

### Task 3.3：开始梯子

**Files:** 改 `app/marketing/ad_tests.py`、`app/marketing/ad_tests_api.py`、策略文件、`gateway.ts`、两个网关测试、两套文案；重新生成；`tests/test_marketing_ladder_start.py`。
**Interfaces:** 用 Task 3.2 的 `ladder.quoted`、`StartMarketingLadder`；产出 `start_ladder`、`plan_summary(plan, ladder_json)`、`start_marketing_ladder`、五个新错误代码。

- [ ] **Step 1: 写失败的测试**（同一文件，新类 `LadderStartTests`、`LadderStartRefusalTests`、`LadderStartAccessTests`，都继承 `LadderFixtures`。E1、E3、E5、E6、E12，一个产品一个进行中的测试，另一个工作区的证据）

  ```python
  class LadderStartTests(LadderFixtures):
      def test_one_start_opens_a_ladder_with_its_claims_round_frozen(self):
          project = self.exportable()
          self.pass_ads(project, "c1_1", "c1_2", "c2_1")
          started = self.start_ladder(project, self.ladder_quote(project))
          test = self.ladder_of(started["id"])
          self.assertEqual((test.flow, test.state, test.source_project_id), ("ads_test", "plan_confirmed", project["id"]))
          self.assertEqual(test.ladder_json, {"version": 1, "adds_to_cart_tracked": True, "target_cost": "40.00",
              "estimate": {"cost_per_add_to_cart": "10.00", "rounds": ROUNDS, "media_budget": "3600.00"}})
          self.assertEqual((started["comparison"], started["plan_summary"]["target_cost"]), ("claims", "40.00"))
          with tenant_session(self.context) as session:
              snapshot = session.get(MarketingRoundRecord, started["current_round_id"]).snapshot_json
          rules, protocol = snapshot["plan"]["rules"], snapshot["protocol"]
          self.assertEqual((snapshot["plan"]["stage"], rules["business_metric"], Decimal(rules["threshold"]),
                            snapshot["attribution_window"], protocol["attribution_lag_days"], protocol["min_adds_to_cart"]),
                           ("screen_angles", "cost_per_add_to_cart", Decimal("10"), "1d_click", 2, 20))
          self.assertEqual([g["combination_ids"] for g in snapshot["plan"]["groups"]], [["c1_1", "c1_2"], ["c2_1"]])
          self.assertEqual(len(self.paired_calls(started["current_round_id"])), 3)
          self.assertEqual(self.events(test.id), ["marketing.confirm_plan", "marketing.ladder_started"])
  ```

  另外十条照下面写全：
  - `test_untracked_adds_freeze_a_ctr_round`：`adds_to_cart_tracked=False` 时 `ladder_json["adds_to_cart_tracked"] is False`；规则是 `("ctr", Decimal("0.01"))`，`"min_adds_to_cart" not in snapshot["protocol"]`，等待 2 天，归因 `"1d_click"`。
  - `test_the_same_key_replays_the_same_ladder`：同一个 key 开两次，回应相同；只有一个测试，3 个检查调用。
  - `test_one_product_has_one_test_in_progress_either_way`：先 `take_to_test(project, "c1_1", "c2_1")`，再通过三张开梯子，是 `(409, "test_in_progress")`，`params["test_id"]` 是第 2 步的测试；`self.close(...)` 关上它，梯子能开；这时 `start_test` 是 `test_in_progress`，`params["test_id"]` 是梯子。
  - `test_two_starts_at_once_open_one_ladder`：照 `tests/test_marketing_test_start.py:193`，结果是 `[(201, None), (409, "test_in_progress")]`，一个测试、一轮、3 个检查调用。
  - `test_detail_and_history_show_the_cost_per_order`：`GET /api/v1/marketing/tests/{id}` 和 `GET /api/v1/marketing/tests?product_id=...` 里梯子的 `plan_summary["target_cost"]` 都是 `"40.00"`；关上梯子那一轮后用 `take_to_test` 开的第 2 步测试仍是 `"10"`。
  - `LadderStartRefusalTests.test_a_pass_since_the_quote_is_refused_and_a_reject_restores_it`：报价后通过 `c3_1`，开始是 `(409, "ladder_quote_changed")`，`nothing_started`；再打回 `c3_1`，同一个报价能开始。
  - `LadderStartRefusalTests.test_ads_that_may_not_be_exported_are_refused_and_named`（E3）：`checked_ads()`，通过 `c1_1`、`c2_1`：`code == "ads_not_exportable"`，`params["ads"]` 正好是这两张，`nothing_started`。
  - `LadderStartRefusalTests.test_an_ad_rejected_on_the_shared_review_chain_cannot_be_tested`：照 `tests/test_marketing_test_start.py:293`，`c2_1` 在共享审核里是 `rejected`，结果是 `("passed_ad_review_rejected", [它的 id])`。
  - `LadderStartRefusalTests.test_the_ideas_revision_must_match_and_too_few_claims_start_nothing`：修订号 +1 是 `stale_marketing_revision`；没有 If-Match 是 428；只通过 `c1_1`、`c1_2` 是 `passed_claims_too_few`；什么都没通过是 `no_passed_ads`。每次之后都 `nothing_started`。
  - `LadderStartAccessTests.test_another_workspace_cannot_start_a_ladder_of_these_ideas`：照 `StartAccessTests` 的第一条，404 `marketing_project_not_found`，`detail` 和不存在的项目一样，`nothing_started`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_start.py -k "Start" -v`
  Expected: FAIL，`AssertionError: 404 != 201`（还没有这个路由）

- [ ] **Step 3: 开始梯子**

  - `ad_tests.py`：
    - 把 `start` 从锁开始的部分抽成私有函数，`start` 和 `start_ladder` 共用：锁、修订号、进行中、报价比对、拒绝、共享审核、建项目、确认方案、冻结、挂图、受理检查、审计。两者只差：报价函数；两个错误代码（`test_quote_changed` 对 `ladder_quote_changed`，`ad_review_rejected` 对 `passed_ad_review_rejected`）；`ladder_json`；审计事件名。
    - `start_ladder` 写 `ladder_json = {"version": 1, "adds_to_cart_tracked": body.answers.adds_to_cart_tracked, "target_cost": money(body.answers.target_cost), "estimate": made.estimate}`；`marketing.ladder_started` 的 details 照 `marketing.test_started`，多 `adds_to_cart_tracked`。
    - `_refuse` 加三支，都是 409：`no_passed_ads`、`passed_claims_too_few`、`passed_ads_execution_mixed`。
    - `plan_summary(plan, ladder_json=None)`：`ladder_json` 不为空时 `target_cost = ladder_json["target_cost"]`；`detail`、`history` 传 `row.ladder_json`。
  - `ad_tests_api.py`：照 `start_test` 加 `@ideas_router.post("/{project_id}/ladder", operation_id="start_marketing_ladder", response_model=MarketingTestDetail, status_code=201, openapi_extra={"x-marketai-idempotent": True})`，命令类型 `"marketing.ladder.start"`。
  - 六步：`python scripts/generate_openapi.py`；策略文件照 `start_marketing_test` 加 `start_marketing_ladder`（`/api/domain/v1/w/:slug/marketing/ideas/:project_id/ladder`，`65536 / 65536 / true`）；`bash scripts/generate_all.sh`；`gateway.ts` 照 `startMarketingTest` 加 `startMarketingLadder`；计数改成 285，注释 ``// 284 -> 285: starting a ladder test `start_marketing_ladder` (#318).``；`gateway.spec.ts` 加一条：POST 到 `.../marketing/ideas/mp_ideas/ladder`，`If-Match` 是 `"3"`。
  - 五个错误代码。后端的说明用下面的中文，两套文案加 `error-<code>`：
    - `no_passed_ads`：`"No ad has passed QC yet. Pass the ads you want to test on the ideas page first."` / `"还没有通过质检的广告。请先在广告想法页把要测试的广告标为通过。"`
    - `passed_claims_too_few`：`"Comparing claims needs passed ads of at least two claims."` / `"比主张至少要有两个主张各有一张通过质检的广告。"`
    - `passed_ads_execution_mixed`：`"The passed ads mix example ads and real ones, which can't be in one test."` / `"通过质检的广告里既有示例广告又有真实广告，不能放在同一个测试里。"`
    - `ladder_quote_changed`：`"The passed ads or the quote changed since you looked. Check the page again, then start."` / `"通过质检的广告或报价有变化，请看一眼再开始。"`
    - `passed_ad_review_rejected`：`"One of the passed ads was judged not good enough elsewhere, so it can't be tested. Reject it or swap it."` / `"有通过质检的广告在别处已被判为不通过，不能拿去测试。请打回它或换一张。"`

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_ladder_start.py tests/test_marketing_test_start.py tests/test_marketing_test_history.py tests/test_marketing_tests.py -q`，`cd web && npm test -- __tests__/locales __tests__/domain-client`，再 `make verify` 和 `make web-verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder_start.py
  git commit -m "一层一层往下测：开始梯子，冻结比主张的第 1 轮"
  ```

### Task 3.4：广告包写明怎么建广告组、用哪种归因

**Files:** 改 `app/marketing/ladder.py`、`app/marketing/ad_tests.py`（`complete_start`）、`app/marketing/workflow.py`（`create_handoff`）、`app/marketing/export_text.py`、`app/marketing/handoff_worker.py`；两个测试文件。
**Interfaces:** 用 Task 3.3 开出来的梯子；产出 `ladder.package_terms`、`workflow.create_handoff(session, ctx, row, body, *, ladder_terms: dict | None = None)`、`export_text.metrics_template_columns(manifest: dict) -> list[str]`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder.py` 新类 `LadderPackageTextTests(unittest.TestCase)`；`tests/test_marketing_ladder_start.py` 新类 `LadderPackageTests(LadderFixtures)`）

  ```python
  MANIFEST = {"currency": "USD", "attribution_window": "7d_click_1d_view", "execution_mode": "byok",
              "account_timezone": "UTC", "start_date": "2026-12-10", "end_date": "2026-12-16",
              "snapshot": {"currency": "USD", "attribution_window": "7d_click_1d_view"}}
  #: digest(export_text.readme(MANIFEST, language)), on main cf412c9.
  README_BEFORE_L3 = {"en": "88747221871381ebbeecef4337438246fcf59b73be821d82151a4043fed801c0",
                      "zh-CN": "e68a1e863482a51b0a315b03852d0bf5250c85c0c7e6095f299373709370bc89"}
  CLAIMS = {"compares": "claims", "groups": 2, "metric": "cost_per_add_to_cart", "attribution_window": "1d_click"}
  ADDS_MANIFEST = {**MANIFEST, "attribution_window": "1d_click", "ladder": CLAIMS}

  class LadderPackageTextTests(unittest.TestCase):
      def test_a_package_without_ladder_terms_reads_as_before(self):
          for language, expected in README_BEFORE_L3.items():
              self.assertEqual(digest(export_text.readme(MANIFEST, language)), expected, language)
          self.assertEqual(export_text.metrics_template_columns(MANIFEST), export_text.METRICS_TEMPLATE_COLUMNS)

      def test_a_claims_round_says_one_ad_set_each_the_same_budget_no_campaign_budget_and_its_attribution(self):
          readme = {language: export_text.readme(ADDS_MANIFEST, language) for language in ("en", "zh-CN")}
          for language, text in (("en", "create one ad set per group in Meta (2 ad sets), each with the same budget"),
                                 ("en", "Don't use campaign budget optimization (Advantage+ campaign budget)"),
                                 ("en", "Set the attribution setting to 1-day click in Meta for this round"),
                                 ("en", "Add the Adds to cart column"),
                                 ("zh-CN", "每组在 Meta 里建一个广告组（共 2 个），各自设相同的预算"),
                                 ("zh-CN", "不要用广告系列预算优化（Advantage+ 自动分配）"),
                                 ("zh-CN", "把归因设置改成点击后 1 天"), ("zh-CN", "加入购物车次数")):
              self.assertIn(text, readme[language])
          self.assertEqual(export_text.metrics_template_columns(ADDS_MANIFEST),
                           [*export_text.METRICS_TEMPLATE_COLUMNS, "adds_to_cart"])

  class LadderPackageTests(LadderFixtures):
      def test_the_claims_rounds_package_says_how_to_set_it_up_in_meta(self):
          project = self.exportable()
          self.pass_ads(project, "c1_1", "c1_2", "c2_1")
          test = self.start_ladder(project)
          self.answer_checks(test)
          self.package_test(test)
          [handoff_id] = self.handoff_ids(test["current_round_id"])
          with tenant_session(self.context) as session:
              self.assertEqual(session.get(MarketingHandoffRecord, handoff_id).manifest_json["ladder"], CLAIMS)
          files = self.exported(handoff_id)
          self.assertIn("create one ad set per group in Meta (2 ad sets)", files["README.txt"].decode())
          self.assertEqual(files["daily-metrics-template.csv"].decode("utf-8-sig").splitlines()[0],
                           "date,ad_id,spend,impressions,clicks,purchases,purchase_value,adds_to_cart")
  ```

  另外三条照下面写全：
  - `LadderPackageTextTests.test_a_ctr_round_needs_no_adds_column`：`ladder` 的 `metric` 改成 `"ctr"`，README 没有 `"Adds to cart"` 那一句，模板列等于 `METRICS_TEMPLATE_COLUMNS`。
  - `LadderPackageTextTests.test_package_terms_of_a_frozen_round`：`package_terms({"plan": {"stage": "screen_angles", "groups": [{}, {}], "rules": {"business_metric": "ctr"}}, "attribution_window": "1d_click"})` 等于 `{**CLAIMS, "metric": "ctr"}`。
  - `LadderPackageTests.test_a_step_two_package_has_no_ladder_terms`：`take_to_test(project, "c1_1", "c2_1")`，检查、打包之后 manifest 没有 `"ladder"` 键，README 没有 `"ad set per group"`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py -k "Package" -v`
  Expected: FAIL。不走接口的是 `AttributeError: module 'app.marketing.export_text' has no attribute 'metrics_template_columns'`（README 的两个摘要在改代码之前就对得上），走接口的是 `KeyError: 'ladder'`

- [ ] **Step 3: 写进 manifest、README 和模板**

  - `ladder.package_terms(snapshot)`：`{"compares": COMPARES[plan["stage"]], "groups": len(plan["groups"]), "metric": plan["rules"]["business_metric"], "attribution_window": snapshot["attribution_window"]}`。
  - `workflow.create_handoff` 加 `ladder_terms`，给了才把 `"ladder": ladder_terms` 放进 manifest；`ad_tests.complete_start` 在 `ladder.is_ladder(test)` 时传 `ladder.package_terms(row.snapshot_json)`。
  - `export_text.readme`：manifest 有 `"ladder"` 时，在原文末尾按语言加下面几行。`{label}` 英文用 `attribution_label`，中文用 `_ATTRIBUTION_ZH`；`{compares}` 英文是 `claims` / `ways of telling` / `elements`，中文是 `主张` / `讲法` / `元素`。
    - `"This round compares {compares}: create one ad set per group in Meta ({groups} ad sets), each with the same budget.\n"` / `"这一轮比的是{compares}：每组在 Meta 里建一个广告组（共 {groups} 个），各自设相同的预算。\n"`
    - `"Don't use campaign budget optimization (Advantage+ campaign budget): it moves the money to a few ads and the groups can't be compared.\n"` / `"不要用广告系列预算优化（Advantage+ 自动分配）：钱会集中到少数几条广告上，组和组之间就比不出来了。\n"`
    - `"Set the attribution setting to {label} in Meta for this round, and export the report with it.\n"` / `"这一轮在 Meta 里把归因设置改成{label}，导出报表时也用它。\n"`
    - 只在 `metric == "cost_per_add_to_cart"` 时：`"Add the Adds to cart column when you export the daily report.\n"` / `"导出日报时加上“加入购物车次数”这一列。\n"`
  - `export_text.metrics_template_columns(manifest)`：加购轮是 `[*METRICS_TEMPLATE_COLUMNS, "adds_to_cart"]`，其余是 `METRICS_TEMPLATE_COLUMNS`；`handoff_worker.py:55` 改用它。
  - `LadderFixtures` 加 `exported(handoff_id) -> dict[str, bytes]`：`asyncio.run(execute_export(self.context, handoff_id, self.blobs))`，再照 `tests/test_marketing_export_language.py` 的 `package`、`files` 读出压缩包里的文件。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py tests/test_marketing_test_package.py tests/test_marketing_export_language.py tests/test_marketing_workflow.py -q`，再 `make verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py
  git commit -m "一层一层往下测：第 1 轮的广告包写明每组一个广告组、相同预算、不用广告系列预算优化和归因"
  ```
