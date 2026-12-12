# 一层一层往下测 · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 广告想法页的“留下这张”换成质检“通过 / 打回”；通过质检的广告进一个测试，在同一个测试里一轮比主张、一轮比讲法、一轮比元素。前两轮按每次加购成本判、用“点击后 1 天”归因，第 3 轮按订单判；每轮给出赢了、输了、以后再试或本轮无结论，以及下一步。

**Architecture:** 测试仍是 ADR 0019 的测试项目（`flow = "ads_test"`）；梯子测试多一列 `ladder_json` 作标记。第 1 轮由新的“开始梯子”命令按模板写方案、冻结；之后每轮由“开下一轮”命令关上一轮、写下一版模板方案、冻结。冻结之后的“一起看”检查、广告包、报表、对上广告、评估沿用第 2 步的代码。判断规则只新加一种指标“每次加购成本”。每轮的输赢分类从现有评估结果推出来，不改评估算法。

**Tech Stack:** FastAPI、SQLAlchemy、Alembic、PostgreSQL RLS（本地 SQLite）、后台 Worker；Next.js pages router、SWR、next-i18next、Jest、Playwright。

**Spec:** [`docs/superpowers/specs/2026-12-07-test-ladder-design.md`](../specs/2026-12-07-test-ladder-design.md)（上位设计：[新开头设计](../specs/2026-11-16-ads-first-opening-design.md)、[第 2 步设计](../specs/2026-11-21-ads-first-step-2-take-to-test-design.md)、ADR 0018、ADR 0019）

**这份计划怎么用：** 拆成 13 块（L0–L7 是合同和后端，F1–F4 是前端，Z 是收尾）。一块对应一个 GitHub Issue、一个分支、一个 PR。本文给出全部分块、块与块之间的接口和里程碑，以及 L0–L7、F1–F4、Z 全部的逐步任务。

## Global Constraints

- 第 1 步计划（[`2026-11-16-ads-first-step-1.md`](2026-11-16-ads-first-step-1.md)）和第 2 步计划（[`2026-11-21-ads-first-step-2.md`](2026-11-21-ads-first-step-2.md)）的 Global Constraints 全部照旧，主要包括：
  - 一个 Issue 一个分支 `claude/issue-<编号>-<slug>`，一个 PR；
  - 公开仓库只用 Acme Charge、Brightvolt、Northpeak、Kestrel Power 和 `*.example`；
  - 每张新表强制 RLS、`tenant_isolation` 策略、给三种角色授权，同步改 `deploy/postgres/domain-tenant-roles.sql`，在 `tests/test_postgres_rls.py` 里登记；
  - 新接口走六步；
  - 两套文案，键一一对应；
  - 每个按工作区存取的数据，都有“另一个工作区读不到、改不了”的负向测试。
- 迁移文件名用 `zz` + 下一个字母 + Issue 编号 + `a1b2c3`；写本文时 head 是 `zzw250a1b2c3`，下一个字母是 `x`。开工时先确认 head。
- 字母用到 `zzz` 之后，接着用 `zzz` + 下一个字母（`zzza…`、`zzzb…`），后面照旧接 Issue 编号和 `a1b2c3`。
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
  - **比讲法**：`match_expressions`、`whole_combinations`。赢的主张下，每种有通过图的讲法一组。每种讲法 2 张图由放进来的图保证；梯子的每一轮都写 `executions_per_combination = 1`，测试的轮次不出图（L5 待确认 1）。
  - **比元素**：`optimize_elements`、`specific_factor`。`changed` 只写换掉的那个元素，`conclusion_scope = "specific_factor"`。原样的组合一组，每个元素版本的组合各一组。
  - **前两名再比一轮**：上一轮按点估计排在前两名的组，图不变，阶段和上一轮相同。
  - **换新主张重测**：还没进过任何一轮的新主张，加上上一轮比主张时排在前两名的主张，以及用户加回来的、以前比过的主张（L5 终审）。
  - 每一轮至少 2 组。所有图都必须是通过质检、并且可导出的，否则拒绝并列出是哪几张（`ads_not_exportable` 或 `ads_not_passed`）。
- **E7 输赢分类**（L4，`ladder.outcomes(inputs, result) -> dict | None`：协议的最少次数和“条目 → 图”的对应在评估的输入里，指标在结果里）。只读现有评估的 `results`、`relative_status`、`relative_group_ids` 和 `limitations`，不改 `evaluation.py` 的算法（`relative_group_ids` 里的编号带 `group:` 前缀，比对时照 `results` 里的 `id`）：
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
  - L6：追加讲法接受 `count`（1–3）和 `executions`（2）。已有的讲法补第 2 张，用现有的“原样再出一张”。L6 细化：`executions` 只进起草的输入和提示词，不写进组合；第 2 张图是同一个组合的又一张广告；梯子上每种讲法 2 张是 `ladder.IMAGES_PER_WAY`（见 L6 一节）。
  - L7：追加 `{"kind": "element_versions", "claim_id", "expression_id", "element": "scene" | "person" | "headline", "count": 2}`，写出新的组合：`elements = {element: 值}`；换标题的版本连 `headline` 一起改，事实规则照旧。出图准备 `prepare_marketing_ideas_generation` 接受 `base_asset_version_ids`，拿原样的图作参考。L7 细化：主张仍用 `angle_id`；模型只写变的部分，不变的从原样逐字抄；标题版本的 `elements["headline"]` 是英文的版本名，新标题在 `headline`；每个版本从每张原样图各出一张，草稿存在新表 `marketing_element_drafts`（见 L7 一节）。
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
| L5 | `raise_marketing_test_cap` | `POST /marketing/tests/{test_id}/cap`（幂等，If-Match 测试的修订号；L5 待确认 3） |
| L5 | `end_marketing_ladder` | `POST /marketing/tests/{test_id}/ladder/end`（幂等，If-Match 测试的修订号；L5 待确认 3） |
| L6 | `get_marketing_ladder_generation_quote` | `GET /marketing/tests/{test_id}/ladder/generation-quote?kind=expressions\|elements` |

L2 不加接口：`get_marketing_test_progress` 加查询参数 `include_adds_to_cart`，带上它时，每个比较对象多返回 `adds_to_cart` 和 `cost_per_add_to_cart`。

---

## 各块说明（L5 起开工时再写逐步计划）

**L5 开下一轮。**
- Files：`app/marketing/ladder.py`、`app/marketing/ad_test_plans.py`（比讲法、比元素、再比一轮、新主张的模板）、`app/marketing/workflow.py`（梯子测试冻结时读最新上限）、新表 `marketing_test_cap_changes` 和迁移、API、合同。
- 测试覆盖 Review Focus 3、4、5，以及“没有赢家时不能开比讲法”“比元素要求上一轮是比讲法并且有赢家，或者上一轮是比元素（换一种元素再比）”“`plan_first` 的结束接口不接受 `next_round`”“`new_claims` 只在比主张的一轮之后可用，比讲法、比元素的轮次拒绝”“有一组按订单达标（哪怕不是最近一轮）时先到这里以 `asset_only` 结束，没有时以 `user_stopped` 结束，单张广告达标而组没达标不算”“非梯子测试的 `asset_only` 判法不变”。
- 梯子里按订单比的轮次（比元素，7 天点击或 1 天浏览）也要查 Meta 归因设置列（`row_attribution_mismatch`），和加购轮自 L2 起一样：设计 §5.4 说每一轮都要切换这个设置，第 3 轮的订单表停在“1 天点击”同样很可能是弄错了。这个检查要读 `ladder_json`，所以 L2 没有做。
- 开工前先把 `ladder.quoted` 和 `ad_tests._quoted` 共有的报价核心（拒绝的图、方案和冻结、检查、resolved）抽成一处，加购成本和需要的次数经 `RoundRules` 传入；L3 时 `ladder.quoted` 重复了约 40 行并调用了私有的 `ad_tests._delivery`（L3 终审 #4）。
- 开下一轮的检查用一个轻的函数（最近一次评估、`outcomes`、`current`），不要调 `round_view`（它还会算改过的图和质检列表）；写新的方案或轮次时把测试的修订号加 1，`get_marketing_ladder` 的 ETag 才能拿来做 If-Match（L4 终审）。
- 一轮里有点估计的组少于两个时，`rerun_top_two` 不给，这一轮只能“先到这里”（比主张还能“换新主张重测”）。L5 决定要不要让还没凑够数据的组按“花费 ÷ 加购”排名后再比一轮，还是接受这个死路（L4 终审 #7）。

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
- F3/F4 生成广告包（`complete_marketing_test_start`）和取消（`cancel_marketing_test`）时都带上页面显示的那一轮的 `round_id`：梯子测试的下一轮也从修订号 1 开始，只凭 If-Match 分不出停在上一轮的标签页，带了 `round_id` 才会得到 `stale_round_revision`。梯子测试在广告包生成之前取消一轮，也就结束了这个测试（测试的修订号加 1，记 `marketing.ladder_ended`），和“先到这里”一样（L5 终审）。
- F3 读钱和轮数用 `MarketingLadder.cap`，不读评估里的 `big_round_*`（梯子测试每一轮的评估仍按第 1 轮的上限写这几项）；分辨梯子测试用梯子自己的数据（`get_marketing_ladder` 是否 404 `marketing_ladder_not_found`），不看测试详情的 `comparison`（L5 终审）。
- 读 `get_marketing_ladder` 时：订单轮按 `goal` 写“达标 / 没达标”，`outcome` 只说分没分开；`not_yet` 的组 `remaining` 为 0 时按 `reason_codes` 写原因，不写“还差 0 次”；`current` 为假，或者过了出结果的日期还没有评估时，给“重新评估”（`evaluate_marketing_round`），不要只剩“先到这里”（L4 终审）。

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

---

## L4：后端：梯子的读模型

一轮出结果以后，测试页要讲清几件事：每组是赢了、输了、以后再试，还是还看不出来；这一轮之后能做什么；钱和轮数还剩多少；开轮以后哪些图被打回或改了；整个测试到现在找到了什么。广告想法页的主张卡片要标出这个主张在哪一轮、是什么结果。这一块只读不写。两个新接口都从现有的轮次、评估、复用记录和质检记录推出来：不加表、不加迁移，不改 `evaluation.py`。F3 读它画页面；L5 开下一轮时，用同样的函数判断能不能开、开什么。

**待确认：**
1. **E7 的签名。** 计划写的是 `ladder.outcomes(evaluation_result, metric)`，但有两样东西在评估的输入（`input_json`）里，不在结果里：
   - “还差多少次加购 / 多少单”要用冻结协议里的最少次数；
   - 每张图的数字要用“条目 → 图”的对应。

   指标本来就在结果里（`result["metric"]`）。所以 L4 改成 `ladder.outcomes(inputs, result)`，同意后把 E7 的签名一并改过来（已同意，E7 已改）。
2. **评估的局限说明讲不清为什么没比成。** E7 要页面“带上评估的局限说明，讲清为什么没比成或为什么分不开”，但评估的 `limitations` 做不到：
   - 它是几句固定的英文，不说这一轮为什么没比成，也没有中文；
   - 花费差太多（超过 `max_spend_ratio`）时，评估连原因代码都没有：每组都够数据、`reason_codes` 为空，`relative_status` 却是 `"insufficient"`。

   L4 仍原样返回 `limitations`；另外按评估自己的判断顺序推出原因 `why_not_separated`（Task 4.1），F3 用它写那句话。
3. **评估没成熟或已过时，就不给往下走的下一步。** 设计 §5.5、E7、E8 都没说一轮的评估“过时”（评估之后又传了报表）时怎么办。L4 的做法：
   - 评估不成熟（`mature` 为假）：当作这一轮还没有结果。
   - 有结果但已过时（`evaluation_current` 为假）：照样显示结果，标出 `current: false`；下一步只剩“先到这里”，要先重新评估。
   - L5 开下一轮也按 `next_steps` 判断，不另写一套。
4. **示例投放也算进“按订单达标的组合”。** 设计 §5.8 没分示例和真实投放，而 E10 的 `asset_only` 只认 BYOK。L4 的 `standing` 不分，回应带上测试的 `execution_mode`，由页面写明“示例数据”。L5 判 `asset_only` 时要再加一条 `execution_mode == "byok"`。
5. **非梯子测试读梯子，返回新的 404 代码 `marketing_ladder_not_found`。**
   - 现有测试详情不能加字段（Global Constraints），所以 F3 靠这个 404 代码分辨梯子测试和第 2 步的测试。
   - 另一个工作区的测试、不存在的编号、`plan_first` 的编号仍返回 `marketing_test_not_found`，和现在一样分不出来。

**Files:**
- Modify: `app/marketing/ladder.py`
  - 新函数：`outcomes`、`next_steps`、`standing`、`evaluated`、`cap`、`qc_changed_after_start`、`round_view`、`ladder_dict`、`claim_results`。
- Modify: `app/marketing/ad_tests_api.py`（两个 GET 路由）、`app/marketing/ad_tests_contracts.py`（两个类型、十一个新类）。
- Modify: `contracts/openapi/marketai-domain-v1-policy.json`、`web/lib/domain-client/gateway.ts`、`web/__tests__/domain-client/gateway.spec.ts`、`web/__tests__/domain-client/gateway-operations.spec.ts`、`web/locales/en/common.json`、`web/locales/zh-CN/common.json`。
- 重新生成：`contracts/openapi/marketai-domain-v1.json`、`web/lib/domain-client/generated/`。
- Modify（夹具）：
  - `tests/test_marketing_ladder_start.py`：`make_ladder` 移进新的夹具类 `LadderRoundFixtures(AddsToCartRoundFixtures)`，`LadderResultTests` 改成继承它。
  - `tests/test_marketing_adds_to_cart.py`：`adds_report` 的 `adds` 也可以是按 Meta 广告编号给的 `dict[str, str]`。
- Test: `tests/test_marketing_ladder.py`（不走接口）、`tests/test_marketing_ladder_read.py`（新建，走接口）。
- 没有迁移；接口 285 → 287。

**Interfaces:**
- Consumes：
  - L3：
    - `ladder.is_ladder`、`ladder.by_orders`、`ladder.COMPARES`；
    - `MarketingProjectRecord.ladder_json`（`adds_to_cart_tracked`、`target_cost`）；
    - 夹具：`make_ladder`，以及 `tests.test_marketing_ladder_start.LadderFixtures`（`exportable`、`ads`、`pass_ads(project, *ids, decision=...)`、`start_ladder`）。
  - L2：
    - `evaluation.LOWER_IS_BETTER`、`evaluation.evaluate_snapshot`；
    - `workflow_contracts.min_adds_to_cart(protocol: dict) -> int`；
    - 评估结果的 `totals["adds_to_cart"]`；
    - 夹具：`AddsToCartRoundFixtures`（`adds_round`、`adds_report`）、`tests.test_marketing_adds_to_cart.adds_inputs()`。
  - L1：`ideas_qc.current(session, ctx, ideas_row) -> dict[str, MarketingAdQcMarkRecord]`，用到 `decision`、`reasons_json`、`created_at`。
  - 第 2 步：
    - `ad_tests.get_test`、`ideas.get_ideas_project`：两者的 404 代码不变；
    - `ad_test_schedule.schedule`、`STATUS`、`remaining_purchases`；
    - `ad_test_progress.changed_ads(session, ctx, test_row, row)`、`ad_test_progress.IDEAS_REUSE`；
    - `ad_test_progress_contracts.MarketingTestChangedAd`；
    - `workflow.scoped`、`latest_evaluation`、`evaluation_current`、`project_spend`；
    - `ad_test_plans.money`；
    - 夹具：`tests.test_marketing_test_schedule`（`ScheduleFixtures` 的 `bound_test`、`round_row`、`evaluate`，以及 `days`）、`tests.test_marketing_tests.MarketingTestFixtures`（`use`、`_make_context`、`make_test(source=...)`、`confirmed`）。
- Produces（L5、F3 用这些名字）：
  - Task 4.1：`ladder.outcomes(inputs: dict, result: dict) -> dict | None`
    - 返回 `{"result", "relative_status", "why_not_separated", "limitations", "groups", "top_two"}`；
    - 评估不成熟时为 None。
  - Task 4.2：`ladder.next_steps(latest: dict) -> tuple[list[str], str | None]`、`ladder.standing(rounds: list[dict]) -> dict`。
  - `ladder.evaluated(session, ctx, row) -> tuple[MarketingEvaluationRecord | None, dict | None]`：最近一次评估，以及它的 `outcomes`。
  - `ladder.cap(session, ctx, test, rounds) -> dict`：字段同 `MarketingLadderCap`。L5 只换上限的来源（改读最新一条上限记录），形状不变。
  - `ladder.round_view(session, ctx, test, row) -> dict`（`MarketingLadderRound`）、`ladder.ladder_dict(session, ctx, test) -> dict`（`MarketingLadder`）、`ladder.claim_results(session, ctx, ideas_row) -> dict`（`MarketingClaimResults`）。
  - 合同（字段见 Task 4.3、4.4）：
    - 类型：`LadderOutcome = Literal["won", "lost", "retry_later", "not_yet"]`、`LadderStep = Literal["expressions", "elements", "rerun_top_two", "new_claims", "end"]`。前四个步骤就是 E8 的 `kind`。
    - 类：`MarketingLadderAdNumbers`、`MarketingLadderGroup`、`MarketingLadderQcChange`、`MarketingLadderRound`、`MarketingLadderCap`、`MarketingLadderStandingGroup`、`MarketingLadderStanding`、`MarketingLadder`、`MarketingClaimRound`、`MarketingClaimResult`、`MarketingClaimResults`。
  - 接口：
    - `get_marketing_ladder`：`GET /marketing/tests/{test_id}/ladder`。ETag 是测试的修订号，L5 开下一轮的 If-Match 用它。
    - `list_marketing_claim_results`：`GET /marketing/ideas/{project_id}/claim-results`。
    - 网页：`gateway.getMarketingLadder({workspaceSlug, testId})`、`gateway.listMarketingClaimResults({workspaceSlug, projectId})`。
  - 新错误代码：`marketing_ladder_not_found`（404）。

**这一块定下的：**
- **代码放在哪。** 全部放在 `ladder.py`。`ad_test_schedule` 在模块顶上 import 了 `ladder`，所以 `ladder` 照 L3 的 `quoted`，在函数里面才 import `workflow`、`ad_test_schedule`、`ad_test_progress`、`ideas_qc`、`ideas`。`from .evaluation import LOWER_IS_BETTER` 可以放在顶上。
- **分类不存。** 每轮的分类每次都从最近一次评估推出来；一轮重新评估以后，分类跟着变。冻结的快照和评估记录都不动。
- **一轮的结果按最近一次评估显示。**
  - 评估不成熟时没有结果：`result`、`relative_status`、`why_not_separated` 为 None，`groups`、`top_two`、`limitations` 为空。
  - 评估过时也照样显示，只是 `current` 为假；要往下走，需要当前的评估（待确认 3）。
  - `standing` 和主张标签读的就是显示出来的结果，不再另看 `current`。
- **每组的数字。**
  - `spend`：`money()`。
  - `adds_to_cart` 只在加购轮有，`purchases` 只在订单轮有；都是去掉多余零的整数字符串，照 `ad_test_schedule.result` 的写法。
  - `estimate`、`interval_low`、`interval_high`：原样返回，是 12 位小数的字符串。
  - `goal` 只在订单轮有，用 `ad_test_schedule.STATUS` 换算。加购轮、点击率轮是 None：加购轮不说达标（E5、L3），JSON 里不出现 `meets_goal`。
  - `remaining`：加购轮是还差几次加购；订单轮是还差几单（`remaining_purchases`）；点击率轮是 None。
- **每张图的数字**（设计 §5.4“每张图各自的数字作参考”）放在组的 `ads` 里，按组的 `entry_ids` 排，只作参考，不参与分类。
- **组的 `combination_ids`** 取自冻结方案里的组，有两个用处：
  - F3 用它写出这一组的主张、讲法和元素；
  - `claim_results` 用第一个组合的 `angle_id` 认出主张：比主张时，一组正好是一个主张。
- **下一步不看上限。** 钱或轮数不够时，由 L5 的报价说清楚，让用户提高上限（Review Focus 5）。`rerun_top_two` 要两组都有点估计才给：没凑够数据的组没有点估计，排不了名。
- **上限。** L5 之前没有上限记录，`cap` 的算法和 `workflow.round_dict` 一样：
  - 上限读第 1 轮快照的方案：`media_budget`、`rules.max_small_rounds`；
  - 已花的钱是 `workflow.project_spend(rounds)`；
  - `remaining_budget = max(0, media_budget − spent)`，`remaining_rounds = max(0, max_small_rounds − len(rounds))`。
- **开轮后被打回的图（E3）。** 取这一轮复用记录里来自广告想法（`IDEAS_REUSE`）的图，看它在那个广告想法项目里的最新质检；是 `"rejected"` 就列出。
  - 开轮时这些图都是通过的，所以“现在是打回”就等于“开轮以后被打回”。
  - 再标通过，就不再列出。
  - 事实、照片或文案被改了的图，照第 2 步的 `changed_ads` 处理。
- **ETag。** `get_marketing_ladder` 的 ETag 是测试的修订号。修订号不变时，结果和上限也可能变，所以 ETag 只给 L5 的 If-Match 用，不能拿来做缓存。
- **`claim_results` 看哪些测试、怎么排。**
  - 只看从这个广告想法项目来的梯子测试：`flow = "ads_test"`、`source_project_id` 是这个项目、`ladder_json` 不为空。
  - 只看比主张的轮次：冻结方案的 `stage == "screen_angles"`，包括“前两名再比一轮”和“换新主张重测”。第 2 步的测试、比讲法和比元素的轮次都不列。
  - 主张按 `angle_id` 排。每个主张下的轮次新的在前：先按测试的 `created_at` 倒序，再按轮次倒序。
  - 还没有结果的轮次，`outcome` 是 None。
- **文案和错误代码。**
  - 新的状态值（`won`、`winner`、`rerun_top_two` 等）不写成 `{"code": ...}` 的样子，免得文案扫描把它们当成错误代码。
  - 新错误代码只有 `marketing_ladder_not_found` 一个，两套文案都加。
- **其余。** 不加 `ReadOperationId`：F3 的 hooks 照第 2 步直接调网关。Review Focus 1–5 都不在 L4。

### Task 4.1：每轮的输赢分类（E7）

**Files:** 改 `app/marketing/ladder.py`、`tests/test_marketing_ladder.py`。
**Interfaces:** 读评估的输入和结果。产出 `ladder.outcomes(inputs: dict, result: dict) -> dict | None`。

- [ ] **Step 1: 写失败的测试**
  - 位置：`tests/test_marketing_ladder.py` 新类 `LadderOutcomeTests(unittest.TestCase)`。
  - 新加的 import：`from app.marketing import evaluation`、`from tests.test_marketing_adds_to_cart import adds_inputs`。

  ```python
  def group(gid, status, estimate=None, low=None, high=None, *, spend="100", adds=None, purchases="0", reasons=()):
      """One group of an evaluation result, made by hand."""
      return {"id": f"group:{gid}", "kind": "group", "label": gid.upper(), "entry_ids": [], "business_status": status,
              "estimate": estimate, "interval_low": low, "interval_high": high, "reason_codes": list(reasons),
              "totals": {"spend": spend, "purchases": purchases, **({"adds_to_cart": adds} if adds is not None else {})}}

  def judged(metric, relative_status, groups, relative=(), *, protocol=None):
      """ladder.outcomes of a mature evaluation made by hand; the protocol asks for 20 adds or orders."""
      ids = [g["id"].removeprefix("group:") for g in groups]
      inputs = {"entries": [], "snapshot": {
          "protocol": {"min_purchases": 20, "min_adds_to_cart": 20, "max_spend_ratio": "2",
                       "allocation": "equal_budget", **(protocol or {})},
          "plan": {"groups": [{"id": gid, "combination_ids": [f"c_{gid}"]} for gid in ids]}}}
      return ladder.outcomes(inputs, {"mature": True, "metric": metric, "relative_status": relative_status,
                                      "relative_group_ids": [f"group:{gid}" for gid in relative],
                                      "limitations": ["Intervals are approximate."], "results": groups})

  def picked(found, *keys):
      return [tuple(g[k] for k in ("id", *keys)) for g in found["groups"]]

  class LadderOutcomeTests(unittest.TestCase):
      def test_a_group_separated_by_adds_wins_and_a_wholly_worse_one_loses(self):
          inputs = adds_inputs()
          found = ladder.outcomes(inputs, evaluation.evaluate_snapshot(inputs))
          self.assertEqual((found["result"], found["relative_status"], found["why_not_separated"], found["top_two"]),
                           ("winner", "separated_under_observed_conditions", None, ["g1", "g2"]))
          self.assertEqual(picked(found, "outcome", "goal", "spend", "adds_to_cart", "purchases", "estimate",
                                  "interval_low", "interval_high", "remaining"),
                           [("g1", "won", None, "182.00", "280", None, "0.650000000000", "0.542857142857",
                             "0.750000000000", 0),
                            ("g2", "lost", None, "273.00", "84", None, "3.250000000000", "2.750000000000",
                             "3.750000000000", 0)])
          self.assertEqual(found["groups"][0]["ads"], [
              {"asset_version_id": v, "spend": "91.00", "adds_to_cart": "140", "purchases": None,
               "estimate": "0.650000000000"} for v in ("v0", "v1")])

      def test_an_immature_evaluation_has_no_outcome(self):
          inputs = {**adds_inputs(), "mature": False}
          self.assertIsNone(ladder.outcomes(inputs, evaluation.evaluate_snapshot(inputs)))

      def test_overlapping_groups_retry_later_and_a_wholly_worse_one_loses(self):
          found = judged("cost_per_add_to_cart", "no_clear_difference", [
              group("a", "passes", "2.0", "1.5", "2.6", adds="50"), group("b", "passes", "2.4", "1.8", "3.0", adds="42"),
              group("c", "passes", "5.0", "4.0", "6.0", adds="20")])
          self.assertEqual((found["result"], found["why_not_separated"], found["top_two"], found["limitations"]),
                           ("no_conclusion", "overlapping", ["a", "b"], ["Intervals are approximate."]))
          self.assertEqual(picked(found, "outcome", "combination_ids"),
                           [("a", "retry_later", ["c_a"]), ("b", "retry_later", ["c_b"]), ("c", "lost", ["c_c"])])
          unbounded = judged("cost_per_add_to_cart", "no_clear_difference", [
              group("a", "passes", "2.0", "1.5", None, adds="50"), group("c", "passes", "5.0", "4.0", "6.0", adds="20")])
          self.assertEqual(picked(unbounded, "outcome"), [("a", "retry_later"), ("c", "retry_later")])
  ```

  另外四条照下面写全：
  - `test_a_group_short_of_adds_is_not_yet_and_says_how_many_are_missing`
    - 输入：`"insufficient"` 的三组：
      - `group("a", "insufficient", adds="12", reasons=["insufficient_adds_to_cart"])`；
      - `group("b", "passes", "2.0", "1.5", "2.6", adds="50")`；
      - `group("c", "passes", "3.0", "2.7", "3.5", adds="33")`：比成了的话它会是“输了”。
    - `picked(found, "outcome", "remaining", "estimate") == [("a", "not_yet", 8, None), ("b", "retry_later", 0, "2.0"), ("c", "retry_later", 0, "3.0")]`。
    - `(result, why_not_separated, top_two) == ("no_conclusion", "short_of_data", ["b", "c"])`。
  - `test_why_groups_with_enough_data_were_not_compared`
    - 三种输入都是 `"insufficient"`，每组都够数据：
      - 花费 `"400"` / `"100"`（加购 `"200"` / `"20"`）：`"uneven_spend"`，两组都是 `retry_later`；
      - 一组是 `"uncertain"`、`reasons=["degenerate_daily_uncertainty"]`：`"unsteady_daily_numbers"`；
      - 花费相同、`protocol={"allocation": "observational"}`：`"observational"`。
  - `test_a_ctr_round_ranks_the_higher_rate_first`
    - 输入：`"separated_under_observed_conditions"`，`relative=["b"]`：
      - a：`"0.016"`，区间 `"0.012"`–`"0.020"`；
      - b：`"0.030"`，区间 `"0.025"`–`"0.035"`；
      - c：`"0.012"`，区间 `"0.008"`–`"0.016"`。
    - `picked(found, "outcome", "remaining", "adds_to_cart") == [("a", "lost", None, None), ("b", "won", None, None), ("c", "lost", None, None)]`。
    - `(result, top_two) == ("winner", ["b", "a"])`。
  - `test_an_orders_round_passes_by_group_and_counts_missing_orders`
    - 输入：`"cpa"`、`"insufficient"`：
      - a：`"passes"`、`"30.0"`（`"25.0"`–`"36.0"`）、`purchases="24"`；
      - b：`"does_not_pass"`、`"50.0"`（`"41.0"`–`"60.0"`）、`purchases="21"`；
      - c：`"insufficient"`、`purchases="8"`。
    - `picked(found, "outcome", "goal", "purchases", "remaining") == [("a", "retry_later", "meets_goal", "24", 0), ("b", "retry_later", "misses_goal", "21", 0), ("c", "not_yet", "not_clear", "8", 12)]`。
    - 结果是 `"passed"`。a 改成 `"uncertain"` 后，结果是 `"none_passed"`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder.py -k Outcome -v`
  Expected: FAIL，`AttributeError: module 'app.marketing.ladder' has no attribute 'outcomes'`

- [ ] **Step 3: 写 `ladder.outcomes(inputs: dict, result: dict) -> dict | None`**

  只读评估，不改 `evaluation.py`。规则如下：
  - **前提。**
    - `result["mature"]` 为假时返回 None。
    - `metric = result["metric"]`；`lower = metric in LOWER_IS_BETTER`。
    - `protocol = inputs["snapshot"]["protocol"]`。
    - `groups` 是 `results` 里 `kind == "group"` 的条目，保持原来的顺序，也就是方案里组的顺序。
    - `compared = relative_status not in ("insufficient", "not_compared")`。
  - **最好的组 `best`。** 在有 `estimate` 的组里，`lower` 时取 `Decimal(estimate)` 最小的，否则取最大的；并列时取先出现的。
  - **每组的 `outcome`。** 按下面的顺序，取第一个成立的：
    1. `business_status == "insufficient"` → `not_yet`；
    2. `compared`，并且 `id` 在 `relative_group_ids` 里 → `won`；
    3. `compared`，这组不是 `best`，要比的两个界都不是 None，并且整个差于 `best` → `lost`。“整个差于”：`lower` 时是 `interval_low > best.interval_high`，否则是 `interval_high < best.interval_low`；
    4. 其余 → `retry_later`。
  - **这一轮的 `result`。**
    - `metric == "cpa"`：有一组 `business_status == "passes"` 就是 `"passed"`，否则是 `"none_passed"`。
    - 别的指标：有 `won` 就是 `"winner"`，否则是 `"no_conclusion"`。
  - **`why_not_separated`。**
    - `relative_status == "no_clear_difference"` → `"overlapping"`。
    - `relative_status == "insufficient"` 时，照评估自己的判断顺序，取第一个成立的：
      1. 有组是 `insufficient` → `"short_of_data"`；
      2. 有组的 `reason_codes` 含 `degenerate_daily_uncertainty` → `"unsteady_daily_numbers"`；
      3. 最小花费 ≤ 0，或者最大花费 ÷ 最小花费 > `Decimal(str(protocol["max_spend_ratio"]))` → `"uneven_spend"`；
      4. `protocol["allocation"] == "observational"` → `"observational"`。
    - 其余情况（已经分开了、`not_compared`）是 None。
  - **`top_two`。** 有点估计的组按 `Decimal(estimate)` 稳定排序：`lower` 时升序，否则降序，并列时保持方案里的顺序。取前两组的编号，去掉 `group:`。
  - **每组的字段。**
    - 字段：`{"id", "label", "combination_ids", "outcome", "goal", "spend", "adds_to_cart", "purchases", "estimate", "interval_low", "interval_high", "remaining", "reason_codes", "ads"}`。
    - `id` 去掉 `group:`。
    - `combination_ids` 按组的编号，从 `inputs["snapshot"]["plan"]["groups"]` 里取。
    - 加购轮的 `remaining` = `max(0, ceil(min_adds_to_cart(protocol) − adds))`。
    - `ads`：组的每个 `entry_ids` 对应 `results` 里 `kind == "asset"`、`entry_ids == [entry]` 的那一条；条目到图的对应按 `inputs["entries"]`。每张图是 `{"asset_version_id", "spend", "adds_to_cart", "purchases", "estimate"}`，写法和组相同。
  - **返回值。** `{"result", "relative_status", "why_not_separated", "limitations": result["limitations"], "groups", "top_two"}`。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_ladder.py -q`，再跑 `make verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing/ladder.py tests/test_marketing_ladder.py
  git commit -m "一层一层往下测：每轮的输赢分类（赢了、输了、以后再试、还看不出来）"
  ```

### Task 4.2：一轮之后的下一步，整个测试到现在的结果

**Files:** 改 `app/marketing/ladder.py`、`tests/test_marketing_ladder.py`。
**Interfaces:** 读 `round_view` 的形状。下面只用到其中这些键：`id`、`ordinal`、`state`、`compares`、`metric`、`result`、`current`、`top_two`、`groups`，组里只用到 `id`、`outcome`、`goal`、`estimate`。产出：
- `ladder.next_steps(latest: dict) -> tuple[list[str], str | None]`；
- `ladder.standing(rounds: list[dict]) -> dict`，返回 `{"kind": "passed_by_orders" | "leading" | "none", "metric", "groups": [{**组, "round_id", "ordinal"}]}`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder.py` 新类 `LadderNextStepTests(unittest.TestCase)`）

  ```python
  def judged_round(ordinal, compares, result, *, top_two=("g1", "g2"), current=True, state="evaluated", groups=(),
                   metric="cost_per_add_to_cart"):
      return {"id": f"r{ordinal}", "ordinal": ordinal, "state": state, "compares": compares, "metric": metric,
              "result": result, "current": current, "top_two": list(top_two), "groups": list(groups)}

  def card(gid, outcome, *, goal=None, estimate="1.0"):
      return {"id": gid, "outcome": outcome, "goal": goal, "estimate": estimate}

  class LadderNextStepTests(unittest.TestCase):
      def test_what_can_follow_a_round(self):
          for latest, expected in (
                  (judged_round(1, "claims", "winner"), (["expressions", "end"], "expressions")),
                  (judged_round(2, "expressions", "winner"), (["elements", "end"], "elements")),
                  (judged_round(1, "claims", "no_conclusion"), (["rerun_top_two", "new_claims", "end"], None)),
                  (judged_round(2, "expressions", "no_conclusion"), (["rerun_top_two", "end"], None)),
                  (judged_round(3, "elements", "passed", metric="cpa"), (["elements", "end"], None)),
                  (judged_round(3, "elements", "none_passed", metric="cpa"), (["elements", "end"], None)),
                  (judged_round(1, "claims", "no_conclusion", top_two=["g1"]), (["new_claims", "end"], None)),
                  (judged_round(1, "claims", None, top_two=[]), (["end"], None)),
                  (judged_round(1, "claims", "winner", current=False), (["end"], None)),
                  (judged_round(1, "claims", "winner", state="closed"), ([], None))):
              with self.subTest(latest=latest):
                  self.assertEqual(ladder.next_steps(latest), expected)

      def test_groups_passed_by_orders_in_any_elements_round_stand_cheapest_first(self):
          rounds = [judged_round(1, "claims", "winner", groups=[card("g1", "won")]),
                    judged_round(2, "expressions", "winner", groups=[card("e1", "won")]),
                    judged_round(3, "elements", "passed", metric="cpa", groups=[
                        card("x1", "retry_later", goal="meets_goal", estimate="35.0"),
                        card("x2", "retry_later", goal="misses_goal", estimate="20.0")]),
                    judged_round(4, "elements", "passed", metric="cpa", groups=[
                        card("y1", "retry_later", goal="meets_goal", estimate="30.0")])]
          found = ladder.standing(rounds)
          self.assertEqual((found["kind"], found["metric"]), ("passed_by_orders", "cpa"))
          self.assertEqual([(g["id"], g["round_id"], g["ordinal"]) for g in found["groups"]],
                           [("y1", "r4", 4), ("x1", "r3", 3)])
  ```

  另外两条照下面写全：
  - `test_without_orders_the_latest_winner_by_adds_leads`
    - 三轮：
      - 第 1 轮比主张 `"winner"`：g1 `won`、g2 `lost`；
      - 第 2 轮比讲法 `"winner"`：e1 `lost`、e2 `won`；
      - 第 3 轮比元素 `"none_passed"`：x1 是 `misses_goal`。
    - 预期 `standing` 是 `("leading", "cost_per_add_to_cart", [("e2", 2)])`。
    - 第 2 轮换成 `"no_conclusion"` 以后，领先的是 `["g1"]`。
  - `test_no_winner_and_no_orders_stand_for_nothing`
    - 只有一轮比主张 `"no_conclusion"`：`standing == {"kind": "none", "metric": None, "groups": []}`。
    - 只有一轮还没有结果的（`result` 为 None）：也是同样的返回。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder.py -k NextStep -v`
  Expected: FAIL，`AttributeError: module 'app.marketing.ladder' has no attribute 'next_steps'`

- [ ] **Step 3: 写 `next_steps` 和 `standing`**

  - `next_steps(latest)`：按顺序取第一个成立的。
    1. `state == "closed"` → `([], None)`；
    2. `result` 是 None，或者 `current` 为假 → `(["end"], None)`；
    3. `compares == "elements"` → `(["elements", "end"], None)`；
    4. `result == "winner"`：`step = {"claims": "expressions", "expressions": "elements"}[compares]`，返回 `([step, "end"], step)`；
    5. 其余（`no_conclusion`）：依次放入
       - `"rerun_top_two"`：`len(top_two) == 2` 时；
       - `"new_claims"`：`compares == "claims"` 时；
       - `"end"`。

       推荐为 None。
  - `standing(rounds)`：按顺序取第一个有结果的。
    1. **`passed_by_orders`。** 取每个 `compares == "elements"`、`result` 不为 None 的轮次里 `goal == "meets_goal"` 的组，每组加上 `round_id`、`ordinal`。按 `(Decimal(estimate), ordinal)` 稳定排序，同轮内保持方案里的顺序。`metric` 是 `"cpa"`。
    2. **`leading`。** 在 `compares` 是 `claims` 或 `expressions`、`result == "winner"` 的轮次里，取 `ordinal` 最大的那一轮，列出它 `outcome == "won"` 的组。`metric` 是那一轮的 `metric`。
    3. **`none`。** `metric` 为 None，`groups` 为空。

- [ ] **Step 4: 跑测试和整体检查**

  Run: `python -m pytest tests/test_marketing_ladder.py -q`，再跑 `make verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing/ladder.py tests/test_marketing_ladder.py
  git commit -m "一层一层往下测：一轮之后可以做的下一步和整个测试到现在的结果"
  ```

### Task 4.3：读梯子测试（`get_marketing_ladder`）

**Files:**
- 改 `app/marketing/ladder.py`、`app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`。
- 改策略文件、`gateway.ts`、两个网关测试、两套 `common.json`，并重新生成 OpenAPI 和网页的生成文件。
- 测试：新建 `tests/test_marketing_ladder_read.py`；改 `tests/test_marketing_ladder_start.py`、`tests/test_marketing_adds_to_cart.py`。

**Interfaces:** 用 Task 4.1、4.2 的函数。产出 `evaluated`、`cap`、`qc_changed_after_start`、`round_view`、`ladder_dict`、八个合同类（Task 4.4 再加三个）、路由 `get_marketing_ladder` 和 `gateway.getMarketingLadder`。

- [ ] **Step 1: 写失败的测试**

  先改夹具：
  - `make_ladder` 移进 `tests/test_marketing_ladder_start.py` 的新类 `LadderRoundFixtures(AddsToCartRoundFixtures)`；`LadderResultTests` 改成继承它。
  - `adds_report` 的 `adds` 是 `dict` 时，每行取 `adds[b["ad_id"]]`。

  然后写新文件 `tests/test_marketing_ladder_read.py`：

  ```python
  class LadderReading:
      def ladder(self, test_id) -> dict:
          response = self.client.get(f"/api/v1/marketing/tests/{test_id}/ladder")
          self.assertEqual(response.status_code, 200, response.text)
          MarketingLadder.model_validate(response.json())
          return response.json()

  class LadderReadFixtures(LadderReading, LadderRoundFixtures):
      def evaluated_ladder(self, adds_by_group: dict[str, str]) -> tuple[str, dict]:
          """adds_round() made a ladder and evaluated on 7 days of report: each Meta ad of a group named in
          adds_by_group adds that many a day, the others 4 (bound_test(): mock, plan cap 300, 91 spent an ad)."""
          test_id, row = self.adds_round()
          self.make_ladder(test_id)
          group_of = {c: g["id"] for g in row["snapshot"]["plan"]["groups"] for c in g["combination_ids"]}
          entry_group = {e["entry_id"]: group_of[e["combination_id"]] for e in row["handoff"]["entries"]}
          self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7),
                           {b["ad_id"]: adds_by_group.get(entry_group[b["entry_id"]], "4") for b in row["bindings"]})
          self.evaluate(row["id"])
          return test_id, row

  class LadderReadTests(LadderReadFixtures):
      def test_a_claim_separated_by_adds_wins_and_ways_of_telling_come_next(self):
          test_id, row = self.evaluated_ladder({"g1": "20"})
          found = self.ladder(test_id)
          [first] = found["rounds"]
          self.assertEqual((first["compares"], first["metric"], first["attribution_window"], first["result"],
                            first["why_not_separated"], first["current"], first["top_two"]),
                           ("claims", "cost_per_add_to_cart", "1d_click", "winner", None, True, ["g1", "g2"]))
          self.assertEqual([(g["id"], g["outcome"], g["spend"], g["adds_to_cart"], g["estimate"], len(g["ads"]))
                            for g in first["groups"]],
                           [("g1", "won", "182.00", "280", "0.650000000000", 2),
                            ("g2", "lost", "273.00", "84", "3.250000000000", 3)])
          self.assertEqual((found["next_steps"], found["recommended_step"]), (["expressions", "end"], "expressions"))
          self.assertEqual((found["standing"]["kind"], [g["id"] for g in found["standing"]["groups"]]), ("leading", ["g1"]))
          self.assertEqual(found["cap"], {"media_budget": "300.00", "max_small_rounds": 3, "spent": "455.00",
                                          "remaining_budget": "0.00", "rounds_used": 1, "remaining_rounds": 2})
          self.assertEqual((found["current_round_id"], found["execution_mode"], found["ended"], found["target_cost"]),
                           (row["id"], "mock", False, "30.00"))
          self.assertNotIn("meets_goal", json.dumps(found))
  ```

  另外六条照下面写全：
  - `LadderReadTests.test_even_adds_end_the_round_without_a_winner`
    - 用 `evaluated_ladder({})`。
    - 结果 `"no_conclusion"`，`why_not_separated` 是 `"overlapping"`。
    - 两组都是 `retry_later`，`estimate` 都是 `"3.250000000000"`，`top_two == ["g1", "g2"]`。
    - 下一步 `(["rerun_top_two", "new_claims", "end"], None)`；`standing == {"kind": "none", "metric": None, "groups": []}`。
  - `LadderReadTests.test_a_claim_short_of_adds_says_how_many_are_missing`
    - 用 `evaluated_ladder({"g1": "1"})`。
    - g1 是 `("not_yet", 6, ["insufficient_adds_to_cart"], None)`，对应 `outcome`、`remaining`、`reason_codes`、`estimate`；g2 是 `retry_later`。
    - `why_not_separated == "short_of_data"`，`top_two == ["g2"]`，下一步 `(["new_claims", "end"], None)`。
  - `LadderReadTests.test_a_report_after_the_evaluation_leaves_only_the_end`
    - 先做赢了的那一例，再 `self.adds_report(test_id, row["id"], days(date(2025, 1, 1), 7))`。
    - 结果仍是 `"winner"`，`current` 为假，下一步 `(["end"], None)`。
  - `LadderStartedReadTests(LadderReading, LadderFixtures).test_a_started_ladder_has_no_result_and_can_only_end`
    - 通过 `c1_1`、`c1_2`、`c2_1`，开始梯子。
    - 这一轮：`result`、`evaluation_id` 为 None，`groups`、`top_two`、`qc_changed_after_start`、`changed_ads` 都是空的，`current` 为假。
    - `result_date` 是 `end_date` 加 3 天。
    - 下一步 `(["end"], None)`。
    - `cap == {"media_budget": "3600.00", "max_small_rounds": 3, "spent": "0.00", "remaining_budget": "3600.00", "rounds_used": 1, "remaining_rounds": 2}`。
    - `(adds_to_cart_tracked, target_cost) == (True, "40.00")`；回应头 `ETag` 是 `"1"`。
  - `LadderStartedReadTests.test_an_ad_rejected_after_the_start_is_listed_until_it_passes_again`
    - 开始以后 `pass_ads(project, "c2_1", decision="rejected")`。
    - `qc_changed_after_start` 正好一条：`asset_version_id` 是 `c2_1` 的图，`reasons == ["unusable"]`，有 `recorded_at`。
    - 再 `pass_ads(project, "c2_1")` 以后，列表为空。
  - `LadderReadAccessTests(LadderReadFixtures)` 两条：
    - `test_a_test_of_kept_ads_is_not_a_ladder`：`bound_test()` 的测试返回 `(404, "marketing_ladder_not_found")`。
    - `test_another_workspace_reads_a_ladder_as_a_missing_test`：
      - 照 `tests/test_marketing_tests.py:186`：换到 `self._make_context()` 以后，读 `evaluated_ladder` 的测试，和读 `new_id("mp")` 的 `(status, code, detail)` 一样，都是 `(404, "marketing_test_not_found")`。
      - 换回本工作区，读 `self.confirmed()["id"]`（`plan_first`）也是 `(404, "marketing_test_not_found")`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_read.py -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'MarketingLadder' from 'app.marketing.ad_tests_contracts'`

- [ ] **Step 3: 合同、读模型和接口**

  - `ad_tests_contracts.py`：从 `.ad_test_progress_contracts` import `MarketingTestChangedAd`。每个类的字段：
    - `MarketingLadderAdNumbers`：`asset_version_id: str`、`spend: str`、`adds_to_cart: str | None`、`purchases: str | None`、`estimate: str | None`。
    - `MarketingLadderGroup`：
      - `id: str`、`label: str`、`combination_ids: list[str]`、`outcome: LadderOutcome`；
      - `goal: Literal["meets_goal", "misses_goal", "not_clear"] | None`；
      - `spend: str`、`adds_to_cart: str | None`、`purchases: str | None`；
      - `estimate`、`interval_low`、`interval_high: str | None`；
      - `remaining: int | None`、`reason_codes: list[str]`、`ads: list[MarketingLadderAdNumbers]`。
    - `MarketingLadderQcChange`：`asset_version_id: str`、`reasons: list[str]`、`recorded_at: str`。
    - `MarketingLadderRound`：
      - `id: str`、`ordinal: int`；`state` 同 `MarketingTestRoundSummary.state`；
      - `compares: Literal["claims", "expressions", "elements"]`；
      - `metric: Literal["cost_per_add_to_cart", "ctr", "cpa"]`；
      - `attribution_window: AttributionWindow`；
      - `start_date`、`end_date`、`effective_start_date`、`effective_end_date`、`result_date: date`；
      - `evaluation_id: str | None`、`evaluated_at: str | None`、`current: bool`；
      - `result: Literal["winner", "no_conclusion", "passed", "none_passed"] | None`；
      - `relative_status: Literal["not_compared", "insufficient", "no_clear_difference", "separated_under_observed_conditions"] | None`；
      - `why_not_separated: Literal["short_of_data", "unsteady_daily_numbers", "uneven_spend", "observational", "overlapping"] | None`；
      - `limitations: list[str]`、`groups: list[MarketingLadderGroup]`、`top_two: list[str]`；
      - `qc_changed_after_start: list[MarketingLadderQcChange]`、`changed_ads: list[MarketingTestChangedAd]`。
    - `MarketingLadderCap`：`media_budget: str`、`max_small_rounds: int`、`spent: str`、`remaining_budget: str`、`rounds_used: int`、`remaining_rounds: int`。
    - `MarketingLadderStandingGroup(MarketingLadderGroup)`：多 `round_id: str`、`ordinal: int`。
    - `MarketingLadderStanding`：`kind: Literal["passed_by_orders", "leading", "none"]`、`metric: Literal["cost_per_add_to_cart", "ctr", "cpa"] | None`、`groups: list[MarketingLadderStandingGroup]`。
    - `MarketingLadder`：
      - `test_id: str`、`revision: int`、`product_id: str`、`source_project_id: str`；
      - `execution_mode: Literal["byok", "mock"]`、`adds_to_cart_tracked: bool`、`target_cost: str`、`currency: MediaCurrency`；
      - `rounds: list[MarketingLadderRound]`、`current_round_id: str`、`ended: bool`；
      - `next_steps: list[LadderStep]`、`recommended_step: LadderStep | None`；
      - `cap: MarketingLadderCap`、`standing: MarketingLadderStanding`。
  - `ladder.py` 的函数：
    - `evaluated(session, ctx, row)`：`workflow.latest_evaluation`；有评估时返回它和 `outcomes(evaluation.input_json, evaluation.result_json)`。
    - `cap(session, ctx, test, rounds)`：照“这一块定下的”的算法，钱数用 `money()`。
    - `qc_changed_after_start(session, ctx, test, row)`：
      - 读这一轮 `source_json["kind"] == IDEAS_REUSE` 的复用记录；
      - 按 `source_json["ideas_project_id"]`（没有时用 `test.source_project_id`）取广告想法项目，读它的 `ideas_qc.current`；
      - 最新一条是 `"rejected"` 的列出：`reasons` 取 `reasons_json`，`recorded_at` 取 `created_at.isoformat()`；顺序和复用记录相同。
    - `round_view(session, ctx, test, row)`：
      - `compares = COMPARES[plan["stage"]]`；`metric` 取方案 `rules.business_metric`；`attribution_window` 取快照；
      - 五个日期取 `ad_test_schedule.schedule`；
      - `evaluation_id`、`evaluated_at`、`current` 照 `ad_test_schedule.result` 的写法；
      - `outcomes` 的六个键，没有结果时用“这一块定下的”里的空值；
      - `qc_changed_after_start`；`changed_ads` 取 `ad_test_progress.changed_ads(session, ctx, test, row)`。
    - `ladder_dict(session, ctx, test)`：
      - 不是 `is_ladder` 的测试：`MarketingError("marketing_ladder_not_found", "这个测试不是按主张、讲法、元素一层一层往下比的测试。", 404)`；
      - 轮次用 `workflow.scoped(session, ctx, MarketingRoundRecord, project_id=test.id)`，按 `ordinal` 排；
      - `execution_mode`、`current_round_id`、`ended`（最近一轮是 `closed`）、`next_steps` 都看最近一轮；
      - `currency` 取第 1 轮快照的方案；`adds_to_cart_tracked`、`target_cost` 取 `ladder_json`；
      - `standing` 是 `standing(轮次的 round_view)`，`cap` 是 `cap(...)`。
  - `ad_tests_api.py`：
    - 照 `get_test` 加 `@router.get("/{test_id}/ladder", operation_id="get_marketing_ladder", response_model=MarketingLadder)`；
    - 先 `ad_tests.get_test`，再 `set_etag(response, test.revision)`，返回 `ladder.ladder_dict(...)`；
    - docstring 写明：每一轮的输赢、下一步、上限和后来被打回的图，测试不是梯子时是 404。
  - 照 L3 的六步加接口：
    1. `python scripts/generate_openapi.py`；
    2. 策略文件照 `get_marketing_test` 加 `get_marketing_ladder`：`/api/domain/v1/w/:slug/marketing/tests/:test_id/ladder`，`0 / 262144 / true`；
    3. `bash scripts/generate_all.sh`；
    4. `gateway.ts` 照 `getMarketingTest` 加 `getMarketingLadder`；
    5. 计数改成 286，注释 ``// 285 -> 286: reading a ladder test `get_marketing_ladder` (#319).``；
    6. `gateway.spec.ts` 加一条：GET `/api/domain/v1/w/acme/marketing/tests/mp_test/ladder`。
  - 错误代码 `marketing_ladder_not_found` 的两套文案：
    - `error-marketing_ladder_not_found`：`"This test doesn't compare claims, ways of telling and elements one round at a time."` / `"这个测试不是按主张、讲法、元素一层一层往下比的测试。"`

- [ ] **Step 4: 跑测试和整体检查**

  Run:
  1. `python -m pytest tests/test_marketing_ladder_read.py tests/test_marketing_ladder_start.py tests/test_marketing_adds_to_cart.py tests/test_marketing_ladder.py -q`
  2. `cd web && npm test -- __tests__/locales __tests__/domain-client`
  3. `make verify`、`make web-verify`

  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder_read.py tests/test_marketing_ladder_start.py tests/test_marketing_adds_to_cart.py
  git commit -m "一层一层往下测：读梯子测试的每一轮输赢、下一步、上限和开轮后被打回的图"
  ```

### Task 4.4：主张在哪一轮、是什么结果（`list_marketing_claim_results`）

**Files:**
- 改 `app/marketing/ladder.py`、`app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`。
- 改策略文件、`gateway.ts`、两个网关测试，并重新生成。
- 测试：`tests/test_marketing_ladder_read.py`。

**Interfaces:** 用 Task 4.3 的 `evaluated`。产出：
- `ladder.claim_results(session, ctx, ideas_row) -> dict`；
- 三个合同类 `MarketingClaimRound`、`MarketingClaimResult`、`MarketingClaimResults`；
- 路由 `list_marketing_claim_results` 和 `gateway.listMarketingClaimResults`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder_read.py` 新类 `ClaimResultsTests(LadderReadFixtures)`）

  ```python
  class ClaimResultsTests(LadderReadFixtures):
      def claim_results(self, project_id) -> dict:
          response = self.client.get(f"/api/v1/marketing/ideas/{project_id}/claim-results")
          self.assertEqual(response.status_code, 200, response.text)
          MarketingClaimResults.model_validate(response.json())
          return response.json()

      def source_of(self, test_id) -> str:
          with tenant_session(self.context) as session:
              return session.get(MarketingProjectRecord, test_id).source_project_id

      def test_each_claim_says_how_it_did_and_the_newest_test_comes_first(self):
          test_id, row = self.evaluated_ladder({"g1": "20"})
          ideas_id = self.source_of(test_id)
          self.assertEqual(self.claim_results(ideas_id), {"project_id": ideas_id, "claims": [
              {"angle_id": "a1", "rounds": [{"test_id": test_id, "round_id": row["id"], "ordinal": 1, "outcome": "won"}]},
              {"angle_id": "a2", "rounds": [{"test_id": test_id, "round_id": row["id"], "ordinal": 1, "outcome": "lost"}]}]})
          later, later_round = self.make_test(source=ideas_id)
          self.make_ladder(later)
          [a1, _] = self.claim_results(ideas_id)["claims"]
          self.assertEqual([(r["test_id"], r["round_id"], r["outcome"]) for r in a1["rounds"]],
                           [(later, later_round, None), (test_id, row["id"], "won")])
  ```

  另外两条照下面写全：
  - `ClaimResultsTests.test_tests_of_kept_ads_and_rounds_that_do_not_compare_claims_are_not_listed`
    - `bound_test()` 的广告想法：`claims == []`。
    - 再 `make_ladder`，把这一轮快照方案的 `stage` 改成 `"match_expressions"`：`claims == []`。
  - `ClaimResultsAccessTests(LadderReadFixtures).test_another_workspace_and_other_projects_read_as_missing_ideas`
    - 照 Task 4.3 的跨工作区那一条。另一个工作区读 `evaluated_ladder` 的广告想法，结果和 `new_id("mp")` 的 `(status, code, detail)` 一样。
    - 本工作区读测试项目的编号、读 `self.confirmed()["id"]`，也一样。
    - 全部是 `(404, "marketing_project_not_found")`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_read.py -k ClaimResults -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'MarketingClaimResults' from 'app.marketing.ad_tests_contracts'`

- [ ] **Step 3: 合同、`claim_results` 和接口**

  - 合同：
    - `MarketingClaimRound`：`test_id: str`、`round_id: str`、`ordinal: int`、`outcome: LadderOutcome | None`。
    - `MarketingClaimResult`：`angle_id: str`、`rounds: list[MarketingClaimRound]`。
    - `MarketingClaimResults`：`project_id: str`、`claims: list[MarketingClaimResult]`。
  - `ladder.claim_results(session, ctx, ideas_row)`：照“这一块定下的”取测试和轮次。
    - 每个比主张的轮次，用 `evaluated` 的 `groups` 给出每组的 `outcome`；没有结果时，按冻结方案的组给出 None。
    - 组到主张：冻结方案 `combinations` 里第一个 `combination_ids` 的 `angle_id`。
  - `ad_tests_api.py`：
    - 照 `get_ladder_quote` 加 `@ideas_router.get("/{project_id}/claim-results", operation_id="list_marketing_claim_results", response_model=MarketingClaimResults)`；
    - 先 `ideas.get_ideas_project`，再调 `ladder.claim_results`；不带 ETag。
  - 照六步加接口：
    1. 策略文件：`/api/domain/v1/w/:slug/marketing/ideas/:project_id/claim-results`，`0 / 65536 / false`；
    2. `gateway.ts` 照 `listMarketingIdeasQc` 加 `listMarketingClaimResults`；
    3. 计数改成 287，注释 ``// 286 -> 287: claim results of ladder tests `list_marketing_claim_results` (#319).``；
    4. `gateway.spec.ts` 加一条：GET `/api/domain/v1/w/acme/marketing/ideas/mp_ideas/claim-results`。

- [ ] **Step 4: 跑测试和整体检查**

  Run:
  1. `python -m pytest tests/test_marketing_ladder_read.py tests/test_marketing_ideas_qc.py -q`
  2. `cd web && npm test -- __tests__/domain-client`
  3. `make verify`、`make web-verify`

  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder_read.py
  git commit -m "一层一层往下测：广告想法的每个主张在哪一轮、是什么结果"
  ```

---

## L5：后端：开下一轮、提高上限、先到这里

一轮出结果以后，用户在同一个测试里往下走：比讲法、比元素、前两名再比一轮、换新主张重测；钱或轮数不够时提高上限；任何时候先到这里。这一块加一张表（上限记录）和四个接口。开下一轮在一个事务里关上一轮、写一版新方案、冻结、挂进图片、受理“一起看”的检查；之后照第 2 步，由 `complete_marketing_test_start` 生成广告包。F3、F4 读它画页面。

**待确认：**
1. **每个组合的执行数留 1。** E6 写比讲法时 `executions_per_combination = 2`，但这个数是“每个组合要出几张图”：测试的轮次不出图，第 1 轮写 1 正是为了不让测试板等一个出图位置。L5 的每一轮都写 1。“每种讲法 2 张图”由放进来的图保证（L6 出图），一种讲法只有 1 张通过的图时，方案写一句局限（Task 5.4）。同意后在 E6 里注明。
2. **没凑够数据的组也能排进“前两名”（L4 终审 #7）。** 没凑够数据的组没有点估计，L4 的 `top_two` 不排它们；一轮钱不够、每组都没凑够时，就没有“前两名再比一轮”，比讲法的一轮只剩“先到这里”。设计 §5.5 的“成绩最好的两组”没说要凑够数据，而这正是最需要把钱集中到两组上的时候。L5 改成：有点估计的组按点估计排在前；其余没输的组按原始数字（加购轮是花费 ÷ 加购，订单轮是花费 ÷ 订单，点击率轮是点击 ÷ 展示）排在后面；分母是 0 的不排（Task 5.5）。
3. **提高上限、先到这里也带 If-Match。** E13 只给开下一轮写了 If-Match。另外两个命令也改变“这个测试接下来能做什么”，用测试的修订号（`get_marketing_ladder` 的 ETag）挡住另一个标签页刚开的一轮。两个命令都把修订号加 1。同意后改 E13。

**Files:**
- Create: `app/marketing/ladder_rounds.py`（下一轮的分组、报价、开轮、提高上限、先到这里）。
- Modify:
  - `app/marketing/ladder.py`：`limits`、`latest`、`orders_passed`、`round_quote_hash`、`NEXT_ROUND`；`cap` 改读 `limits`；`outcomes` 的 `top_two`（待确认 2）。
  - `app/marketing/ad_tests.py`：报价和开始共用的几处改成公开函数（Task 5.1）。
  - `app/marketing/ad_test_plans.py`：`build_ladder_plan`、`LADDER_TEXT` 的比讲法和比元素。
  - `app/marketing/workflow.py`：`freeze` 读梯子测试的最新上限；`close` 为梯子测试按组判 `asset_only`。
  - `app/marketing/metrics.py`：梯子测试的每一轮都查 Meta 的归因设置列。
  - `app/marketing/models.py`、新迁移 `migrations/versions/zzz320a1b2c3_marketing_test_cap_changes.py`、`deploy/postgres/domain-tenant-roles.sql`、`tests/test_postgres_rls.py`。
  - `app/marketing/workflow_contracts.py`：`RoundClose.reason` 多一个值 `"next_round"`。
  - `app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`。
  - 策略文件、`gateway.ts`、两个网关测试、两套文案；重新生成 OpenAPI 和网页的生成文件。
- Test：`tests/test_marketing_ladder.py`（不走接口）、新建 `tests/test_marketing_ladder_rounds.py`（走接口）、`tests/test_marketing_ladder_cap.py`（新建）、`tests/test_marketing_adds_to_cart.py`（归因设置）。
- 迁移一个；接口 287 → 291。

**Interfaces:**
- Consumes：
  - L4：`ladder.outcomes`、`next_steps`、`evaluated`、`cap`、`ladder_dict`、`COMPARES`；合同 `MarketingLadder`、`MarketingLadderCap`；夹具 `tests.test_marketing_ladder_read.LadderReading`。
  - L3：`ladder.round_rules`、`ADDS_PER_ORDER`、`ORDERS_PER_GROUP`、`quoted`；`ad_test_plans.build_claims_round_plan`、`_write_plan`、`LADDER_TEXT`、`subjects`、`estimate`、`check_plan`；错误代码 `passed_ad_review_rejected`、`passed_ads_execution_mixed`；夹具 `tests.test_marketing_ladder_start.LadderFixtures`（`pass_ads`、`ladder_quote`、`start_ladder`、`exported`）。
  - L1：`ideas_qc.passed_ads`、`ideas_qc.current`。
  - 第 2 步：`ad_tests.get_test`、`kept_ad`、`checks_quote`、`complete_start`、`_delivery`、`_attach_kept`、`_admit_checks`、`_refuse`；`workflow.freeze`、`close`、`mutate`、`serialize_workspace`、`evaluate`、`project_spend`、`scoped`；`service.checkpoint`；`plan_review.stored_plan`；夹具 `tests.test_marketing_test_package.PackageCommands`（`answer_checks`、`package_test`）、`tests.test_marketing_test_schedule`（`ScheduleFixtures`、`days`）、`tests.test_marketing_adds_to_cart.AddsToCartRoundFixtures`（`adds_report`）。
- Produces（F3、F4 用这些名字）：
  - 表 `marketing_test_cap_changes`、模型 `MarketingTestCapChangeRecord`。
  - `ladder.limits(session, ctx, test, rounds) -> tuple[Decimal, int]`：最新的总预算和最多几轮。
  - `ladder.latest(session, ctx, test) -> SimpleNamespace`：`rows`、`row`、`evaluation`、`read`、`current`、`view`；`view` 是 `next_steps` 要的那几个键。
  - `ladder.orders_passed(session, ctx, test) -> bool`。
  - `ad_test_plans.build_ladder_plan(ideas_row, ads, items, stage, answers, conditions, rules, *, unit_cost, element=None) -> TestPlan`。
  - `ladder_rounds.quote(session, ctx, test, answers) -> dict`、`start(session, ctx, test, revision, body) -> MarketingProjectRecord`、`raise_cap(session, ctx, test, revision, body) -> MarketingProjectRecord`、`end(session, ctx, test, revision, body) -> MarketingProjectRecord`。
  - 合同：`MarketingLadderRoundAnswers`、`MarketingLadderRoundSubject`、`MarketingLadderRoundQuote`、`StartMarketingLadderRound`、`RaiseMarketingTestCap`、`EndMarketingLadder`。
  - 接口：
    - `get_marketing_ladder_round_quote`：`GET /marketing/tests/{test_id}/ladder/round-quote`；
    - `start_marketing_ladder_round`：`POST /marketing/tests/{test_id}/ladder/rounds`（幂等，If-Match 测试的修订号，201，回应 `MarketingLadder`）；
    - `raise_marketing_test_cap`：`POST /marketing/tests/{test_id}/cap`（幂等，If-Match，回应 `MarketingLadderCap`）；
    - `end_marketing_ladder`：`POST /marketing/tests/{test_id}/ladder/end`（幂等，If-Match，回应 `MarketingLadder`）；
    - 网页：`gateway.getMarketingLadderRoundQuote`、`startMarketingLadderRound`、`raiseMarketingTestCap`、`endMarketingLadder`。

**这一块定下的：**
- **代码放在哪。** 开轮、提高上限、先到这里放在新模块 `ladder_rounds.py`，它在模块顶上 import `ad_test_plans`、`ad_tests`、`ideas`、`ideas_qc`、`ladder`、`workflow`。`ladder.py` 仍只放规则和读模型，照 L4 在函数里面才 import `workflow` 等模块。`workflow.close`、`workflow.freeze` 在函数里面 import `ladder`。
- **下一轮问什么。** 只问 `kind`、这一轮的预算、天数（至少 7 天）、开始日期（默认明天）；`kind == "elements"` 时还问换哪种元素（`"scene" | "person" | "headline"`）；`kind == "new_claims"` 时可以加回以前比过的主张（`claim_ids`，L5 终审）。其余都照第 1 轮冻结的方案和轮次：受众、落地页、优惠、版位、币种、广告账户时区。目标每单成本取 `ladder_json["target_cost"]`，判法照 `ladder.round_rules`（E5）。
- **能不能开**（报价的 `unavailable_reason`，按这个顺序取第一个）：
  1. `ladder_ended`：最近一轮已经关了（测试结束了）。
  2. `round_not_evaluated`：最近一轮没有当前的、成熟的评估（没评估、没成熟、或评估之后又传了报表）。
  3. `step_not_available`：`kind` 不在 `next_steps` 里。例如没有赢家时比讲法、比讲法之后换新主张、比主张之后比元素。
  4. `ideas_not_ready`：来源的广告想法不在了或没准备好。
  5. `no_new_claims`：换新主张重测，但没有一个“还没进过这个测试任何一轮”、有通过图的主张，也没有加回来的主张。
  6. `ads_not_passed`：要带进这一轮的图有的已经不是通过（前两名再比一轮、比元素的原样），在 `not_passed` 里列出。
  7. `ads_not_exportable`（Review Focus 3）：在 `not_exportable` 里逐张列出和原因，页面指向“下载前核对”。不悄悄去掉。
  8. `ladder_groups_too_few`：不到 2 组。
  9. `passed_ads_execution_mixed`：图里有和这个测试不同的投放方式（示例和真实）。
  10. `start_date_past`：真实投放的开始日期早于今天。
  11. `ladder_rounds_used_up`：已用的轮数到了上限。
  12. `ladder_budget_short`（Review Focus 5）：这一轮的预算超过剩下的总预算。报价里有 `cap`，页面写出“还剩多少、这一轮要多少”。
  13. `plan_invalid`（`plan_error` 写出代码）、`checks_unavailable`。
- **每种下一轮的组**（E6 细化，图都按“现在通过质检”取，`ideas_qc.passed_ads`）：
  - **比讲法**（`match_expressions`）：最近一轮（比主张）赢的那组，取它第一个组合的 `angle_id`；这个主张下每种有通过图的讲法一组，组里是这种讲法全部通过的图（`subjects(doc, ads, "expressions")`）。
  - **比元素**（`optimize_elements`）：
    - **原样**一组：最近一次“有赢家”的比讲法轮里，赢的那组冻结时的图（这一轮复用记录里、组合在这组 `combination_ids` 里的图），一张不多一张不少。
    - **每个版本**一组：通过的图里，组合和原样同一个主张、同一种讲法，不是原样的组合，并且 `elements` 里有选定的这个元素。一个组合一组。
    - 第二次比元素（换一种元素）时，原样还是比讲法赢的那组的图。
  - **前两名再比一轮**：阶段和最近一轮相同。组是最近一轮 `top_two` 那两组：名字、组合照冻结方案，图是那一轮冻结时这两组的图。
  - **换新主张重测**（`screen_angles`）：
    - 新主张：有通过图、并且没进过这个测试任何一轮比主张的主张；
    - 加上最近一轮 `top_two` 那两组的主张；
    - 加上用户加回来的主张（`claim_ids`，设计 §5.5“输了的不带，用户可以自己加回来”，L5 终审）：每个都要是这个测试以前某一轮比主张里有的、还在广告想法里、现在有通过图的主张，否则报价和开始都拒绝 `ladder_claim_not_retestable`（409，`params.claim_ids` 是不能加回的那几个）；`claim_ids` 排好序算进报价的 hash；
    - 每个主张一组，组里是它全部通过的图。
  - 主张或组合已经从广告想法里删掉的图，导出状态是“需要重出”，由 `ads_not_exportable` 列出；分组和组名只用还在广告想法里的主张、讲法和组合。
- **估钱**（E12）：
  - 比主张、比讲法的轮次每组要 `MIN_ADDS_TO_CART` 次加购，订单轮每组要 `ORDERS_PER_GROUP` 单。
  - 每次加购的估计成本：
    - 比讲法：取最近一轮赢的那组的花费 ÷ 加购；
    - 前两名再比、换新主张：取最近一轮全部组的花费之和 ÷ 加购之和；
    - 最近一轮不是加购轮，或加购是 0：用目标每单成本 ÷ `ADDS_PER_ORDER`。
  - 订单轮用目标每单成本。
  - 报价写出 `estimated_cost` 和它从哪来（`estimate_source`：`"last_round"` 或 `"target"`）。
- **上限**（E9）：
  - 新表 `marketing_test_cap_changes`，只追加。每次提高一条：`from_media_budget`、`media_budget`、`from_max_small_rounds`、`max_small_rounds`、`note`、`actor_id`、`created_at`。
  - `ladder.limits` 取最新一条：表的 `raised` 检查让每条都不低于前一条，所以按各条记录里最大的总预算和轮数取，不按 `created_at, id` 排序（同一时刻的两条按随机的编号排，先后不定；L5 终审）；没有记录时取第 1 轮快照方案的 `media_budget`、`rules.max_small_rounds`。
  - `ladder.cap`、下一轮的报价、`workflow.freeze`（只对梯子测试）都读 `limits`。`plan_first` 和第 2 步的测试照旧读第 1 轮。
  - 下一轮方案里的 `media_budget`、`rules.max_small_rounds` 写当时的上限。
  - 提高上限：两个数都不能比现在低（`cap_lowered`），至少一个要提高（`cap_not_raised`），总预算不能低于已经花掉的（`cap_below_spent`，参数是已花的钱）；测试结束了不能提（`ladder_ended`）。冻结的快照不改写。
- **开下一轮的一个事务**（E8）：
  1. 锁工作区和测试；测试的修订号要等于 If-Match（`stale_marketing_revision`）。
  2. 重算报价；hash 和图要和请求一致（`ladder_round_quote_changed`）；报价不可用时，按它的原因拒绝。
  3. 图在共享的审核链上被判为不通过：`passed_ad_review_rejected`。
  4. 用内部原因 `"next_round"` 关上最近一轮：先 `workflow.mutate` 加这一轮的修订号，再 `workflow.close`。`CloseRound` 不加这个值，公开的结束接口照旧收不到它；回应里的 `RoundClose.reason` 加上它，否则读这一轮会过不了回应校验。
  5. 测试的 `plan_json` 换成新方案，修订号加 1，`service.checkpoint(..., "confirm_plan")`。
  6. `workflow.freeze` 冻结新的一轮。
  7. 挂进图片，受理“一起看”的检查。
  8. 审计事件 `marketing.ladder_round_started`。

  同一个幂等键重放返回同一个结果。另一个标签页带旧修订号再点，得到 `stale_marketing_revision`（Review Focus 4）。
- **先到这里**（E10）：
  - 关上最近一轮。有广告包时，先评估这一轮，让它最新的数字算进去。
  - 原因：`execution_mode == "byok"` 且 `ladder.orders_passed` 为真时是 `asset_only`，否则是 `user_stopped`。
  - `orders_passed` 看这个测试每一轮比元素的最近一次成熟评估（和 L4 的 `standing` 读同一个结果），有一组 `business_status == "passes"` 就是真。单张广告达标、组没达标不算。
  - `workflow.close` 对梯子测试的 `asset_only` 也按这一条判，`plan_first` 和第 2 步的测试照旧按单张广告。不写 `completed`、不写 `confirmed_combinations`。
  - 修订号加 1；审计事件 `marketing.ladder_ended`。
- **关上的那一轮写的话**（`close_json["note"]`），按方案的策略语言：
  - 开下一轮：`"Closed to start round {n}."` / `"开第 {n} 轮时关上这一轮。"`；
  - 先到这里，用户没写时：`"Stopped here."` / `"先到这里。"`。
- **新错误代码**（两套文案都加 `error-<code>`）：`ladder_ended`、`round_not_evaluated`、`step_not_available`、`no_new_claims`、`ads_not_passed`、`ladder_groups_too_few`、`ladder_budget_short`、`ladder_rounds_used_up`、`ladder_round_quote_changed`、`cap_not_raised`、`cap_lowered`、`cap_below_spent`。写本文时这些代码都没用过。L5 终审又加了 `ladder_claim_not_retestable`（409）和 `ladder_claim_ids_invalid`（422 的字段错误）。
- **Review Focus：** 3 在 Task 5.5、5.6；4 在 Task 5.6；5 在 Task 5.5、5.7。

### Task 5.1：报价和开始共用的几处（只整理，行为不变）

L3 的 `ladder.quoted` 重复了 `ad_tests._quoted` 约 40 行，还调用了私有的 `ad_tests._delivery`（L3 终审 #4）。下一轮的报价是第三处，先把共同的部分拿出来。

**Files:** 改 `app/marketing/ad_tests.py`、`app/marketing/ladder.py`。
**Interfaces:** 产出（Task 5.5、5.6 用）：
- 改名：`ad_tests.delivery`（原 `_delivery`）、`ad_tests.attach_ads`（原 `_attach_kept`）、`ad_tests.admit_checks`（原 `_admit_checks`）、`ad_tests.refuse`（原 `_refuse`）。
- 新函数：
  - `ad_tests.not_exportable(session, ctx, ideas_row, pairs, ads) -> list[dict]`：不能导出的图和原因，就是现在两处的 `refused`；
  - `ad_tests.one_mode(ads) -> tuple[str | None, bool]`：唯一的投放方式，以及是否混了两种；
  - `ad_tests.written(build, freeze_of) -> tuple[TestPlan | None, FreezeRound | None, str | None, str | None]`：调 `build()` 写方案、`check_plan`、再 `freeze_of(plan)`；返回方案、冻结、`"plan_invalid"` 或 None、`plan_error`。`ValidationError` 和 `MarketingError` 的处理照现在两处。

- [ ] **Step 1: 确认现有测试是绿的**

  Run: `python -m pytest tests/test_marketing_test_quote.py tests/test_marketing_test_start.py tests/test_marketing_ladder_start.py tests/test_marketing_test_package.py -q`
  Expected: PASS（记下通过的条数）

- [ ] **Step 2: 改名，抽出三个函数，两处报价改用它们**

  - `ad_tests._quoted` 和 `ladder.quoted` 都改用 `delivery`、`not_exportable`、`one_mode`、`written`。
  - `_start` 改用 `attach_ads`、`admit_checks`、`refuse`。
  - 报价的字段、hash 的输入和顺序、拒绝的代码和文字都不变。

- [ ] **Step 3: 跑同样的测试**

  Run: 同 Step 1，再加 `python -c "import app.marketing.ad_test_schedule"`
  Expected: PASS，条数和 Step 1 一样；测试文件一行没改

- [ ] **Step 4: 提交**

  ```bash
  git add app/marketing/ad_tests.py app/marketing/ladder.py
  git commit -m "一层一层往下测：报价和开始共用的几处改成公开函数"
  ```

### Task 5.2：梯子测试的每一轮都查 Meta 的归因设置

L2 只在加购轮读报表里的归因设置列。设计 §5.4 说每一轮都要在 Meta 里换一次归因设置，所以梯子测试的每一轮都查：订单轮（比元素，“点击后 7 天、浏览后 1 天”），以及不记录加购、按点击率判的轮次（“点击后 1 天”）。`plan_first` 和第 2 步的测试不读这一列，行为不变。

**Files:** 改 `app/marketing/metrics.py`；测试 `tests/test_marketing_adds_to_cart.py`。
**Interfaces:** 用 `ladder.is_ladder`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_adds_to_cart.py` 新类 `LadderAttributionSettingTests(LadderRoundFixtures)`，从 `tests.test_marketing_ladder_start` import）
  - `test_an_orders_round_of_a_ladder_names_a_one_day_click_export`：
    - 一轮订单轮（`bound_test()` 的测试）`make_ladder` 之后，预检一份 Attribution setting 列写 `1-day click` 的报表；
    - 报出 `row_attribution_mismatch`，参数 `expected == "7-day click or 1-day view"`、`found == "1-day click"`。
  - `test_a_ctr_round_of_a_ladder_names_a_seven_day_export`：
    - 一轮点击率轮（`adds_round()` 后把快照的 `business_metric` 改成 `"ctr"`、`attribution_window` 保持 `"1d_click"`）`make_ladder`；
    - 写 `7-day click or 1-day view` 的报表报出同一个问题，`expected == "1-day click"`。
  - `test_a_round_not_in_a_ladder_does_not_read_the_setting`：同一份 `1-day click` 的报表，没有 `make_ladder` 的订单轮，没有 `row_attribution_mismatch`。

- [ ] **Step 2: 跑测试，确认前两条失败**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py -k LadderAttributionSetting -v`
  Expected: 前两条 FAIL（没有报出 `row_attribution_mismatch`），第三条 PASS

- [ ] **Step 3: `metrics.preview` 读梯子测试的归因设置**
  - 查不查归因设置列，从“这一轮是加购轮”改成“这一轮属于梯子测试”。项目用 `session.get(MarketingProjectRecord, row.project_id)`，照 `workflow.full_report_round`。
  - 加购列仍只在加购轮读、只在加购轮必填。

- [ ] **Step 4: 跑测试**

  Run: `python -m pytest tests/test_marketing_adds_to_cart.py tests/test_marketing_metrics.py tests/test_marketing_test_reports.py -q`
  Expected: PASS

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing/metrics.py tests/test_marketing_adds_to_cart.py
  git commit -m "一层一层往下测：梯子测试的每一轮都查报表的归因设置"
  ```

### Task 5.3：上限记录（表、迁移、冻结时读最新上限）

**Files:**
- 改 `app/marketing/models.py`（`MarketingTestCapChangeRecord`）、`app/marketing/ladder.py`（`limits`；`cap` 改用它）、`app/marketing/workflow.py`（`freeze`）。
- 新迁移 `migrations/versions/zzz320a1b2c3_marketing_test_cap_changes.py`（`down_revision = "zzy318a1b2c3"`；开工前确认 head）。
- 改 `deploy/postgres/domain-tenant-roles.sql`、`tests/test_postgres_rls.py`。
- 测试 `tests/test_marketing_ladder_cap.py`（新建）。

**Interfaces:** 产出 `MarketingTestCapChangeRecord`、`ladder.limits(session, ctx, test, rounds) -> tuple[Decimal, int]`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder_cap.py`，`class LadderLimitTests(LadderReadFixtures)`，用 `evaluated_ladder` 或 `adds_round` + `make_ladder` 得到一个梯子测试；上限记录在测试里直接写进表）
  - `test_without_a_change_the_cap_is_the_first_rounds_plan`：`ladder(test_id)["cap"]` 的 `media_budget`、`max_small_rounds` 是第 1 轮方案的数。
  - `test_the_latest_change_is_the_cap`：写两条记录（300 → 500、3 轮 → 4 轮，再 500 → 800），`cap["media_budget"] == "800.00"`、`cap["max_small_rounds"] == 4`、`remaining_rounds` 跟着变。
  - `test_freezing_a_ladder_round_reads_the_latest_cap`：
    - 在一个 session 里：梯子测试的第 1 轮关上，`plan_json` 写一版 `small_round_budget` 超过“第 1 轮方案的总预算 − 已花”的方案，修订号加 1；
    - 没有记录时 `workflow.freeze` 抛 `big_round_budget`；写一条足够的记录后冻结成功，`ordinal == 2`。
  - `test_a_test_that_is_not_a_ladder_ignores_cap_changes`：同样的做法用不是梯子的测试，写了记录也照旧抛 `big_round_budget`。
  - 迁移：`tests/test_postgres_rls.py` 照 `AD_QC_MARKS` 登记新表（`NEW_WORKSPACE_OWNED`）；迁移的 downgrade 有记录时拒绝，照 L1。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_cap.py -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'MarketingTestCapChangeRecord'`

- [ ] **Step 3: 表、迁移、`limits`、`cap`、`freeze`**
  - 表 `marketing_test_cap_changes`，照 L1 的 `marketing_ad_qc_marks`：
    - 列：`id`、`workspace_id`、`project_id`（工作区复合外键到 `marketing_projects`，`RESTRICT`）、`from_media_budget`、`media_budget`（`Numeric(14, 2)`）、`from_max_small_rounds`、`max_small_rounds`（整数）、`note`（`Text`，默认空）、`actor_id`、`created_at`；
    - 索引 `ix_marketing_test_cap_changes_project (workspace_id, project_id, created_at)`；
    - 检查约束 `raised`：两个数都不低于原来的，并且至少一个更高；
    - RLS 强制、`tenant_isolation`；API 角色 `SELECT, INSERT`，Worker 和只读角色 `SELECT`；同步改 `domain-tenant-roles.sql`。
  - `ladder.limits`：取这个测试最新一条记录（`created_at`、`id` 倒序）；没有时取最早一轮快照方案的数。
  - `ladder.cap` 改用 `limits`，字段不变。
  - `workflow.freeze`：项目是梯子测试时，总预算和轮数上限来自 `ladder.limits`；币种仍和第 1 轮比；错误代码不变。

- [ ] **Step 4: 跑测试**

  Run: `python -m pytest tests/test_marketing_ladder_cap.py tests/test_marketing_ladder_read.py tests/test_marketing_workflow.py tests/test_postgres_rls.py -q`
  Expected: PASS（PostgreSQL 的用例在本地跳过，CI 里跑）

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing migrations deploy tests/test_marketing_ladder_cap.py tests/test_postgres_rls.py
  git commit -m "一层一层往下测：上限记录，梯子测试冻结时按最新的上限"
  ```

### Task 5.4：下一轮的方案模板

**Files:** 改 `app/marketing/ad_test_plans.py`；测试 `tests/test_marketing_ladder.py`。
**Interfaces:**
- 产出 `ad_test_plans.build_ladder_plan(ideas_row, ads, items, stage, answers, conditions, rules, *, unit_cost: Decimal, element: str | None = None) -> TestPlan`：
  - `items` 是组，形状同 `subjects()` 的结果（`title`、`angle_id`、`expression_id`、`combination_ids`、`asset_version_ids`）；
  - `answers` 有 `round_budget`、`duration_days`、`target_cost`；
  - `unit_cost` 是估计的每次加购成本或每单成本，用来写钱不够的那句话。
- `build_claims_round_plan` 改成调用它（`stage="screen_angles"`、`unit_cost = target_cost / ADDS_PER_ORDER`），写出的方案不变。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder.py` 新类 `LadderPlanTests(unittest.TestCase)`，用这个文件已有的广告想法文档造 `ideas_row`）
  - `test_the_claims_round_plan_is_unchanged`：`build_claims_round_plan(...)` 和 `build_ladder_plan(..., "screen_angles", unit_cost=target_cost / ADDS_PER_ORDER)` 的 `model_dump()` 相同；L3 现有的方案测试一条不改照样通过。
  - `test_a_ways_of_telling_round`：两种讲法、每种 2 张：
    - `stage == "match_expressions"`、`comparison_kind == "whole_combinations"`、`conclusion_scope == "combination"`、`executions_per_combination == 1`；
    - `rules.business_metric == "cost_per_add_to_cart"`，问题是 `'主张“{claim}”的这 2 种讲法里，哪种的每次加购成本最低？'`；
    - 组名是讲法的名字，组的说明是 `"用这种讲法讲这个主张、通过质检的广告。"`。
  - `test_a_way_of_telling_with_one_image_is_a_stated_limit`：一种讲法只有 1 张图时，`limitations` 里有 `'讲法“{name}”只有一张通过质检的图，结果可能只是这一张图的原因，不一定是讲法的原因。'`。
  - `test_an_elements_round_changes_one_element`：原样 1 组加 2 个场景版本：
    - `stage == "optimize_elements"`、`comparison_kind == "specific_factor"`、`conclusion_scope == "specific_factor"`；
    - `changed == ["场景（背景）"]`；`rules.business_metric == "cpa"`、`threshold == target_cost`；
    - 组名 `["原样", "场景（背景）：车道", "场景（背景）：车库"]`；
    - `limitations` 里有 `"结论只说明换场景（背景）对这几张广告的作用。"`。
  - `test_a_headline_round_lets_the_copy_follow`：换标题时 `allowed_changes == ["给 Meta 的标题跟着图上的标题变"]`；换场景、人物时为空。
  - `test_a_short_budget_names_the_unit_and_the_subject`：比讲法、预算不够时，限制里有“每种讲法约能带来 N 次加购”；比元素不够时用第 2 步的句子，主语是“版本”。
  - 英文的同样各断言一条（`strategy_language == "en-US"` 的文档）。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder.py -k LadderPlan -v`
  Expected: FAIL，`AttributeError: module 'app.marketing.ad_test_plans' has no attribute 'build_ladder_plan'`

- [ ] **Step 3: `LADDER_TEXT` 加两节，`_write_plan` 接受阶段的写法，写 `build_ladder_plan`**

  - `LADDER_TEXT[lang]["expressions"]`：比讲法的文字，键 `question`、`evidence`（都按 `cost_per_add_to_cart` / `ctr`）、`tier`、`group`、`one_image`。英文：
    - question：`'Which of these {n} ways of telling "{claim}" gets adds to cart at the lowest cost?'`；`'Which of these {n} ways of telling "{claim}" gets the highest link click-through rate?'`
    - evidence：照比主张的两句，把 “each claim” 换成 “each way of telling”。
    - tier：照比主张的两句，把 “per claim” 换成 “per way of telling”。
    - group：`"The passed ads that tell the claim this way."`
    - one_image：`'The way of telling "{expression}" has one passed image only; a result may come from that image rather than the way of telling.'`
  - 中文：
    - question：`'主张“{claim}”的这 {n} 种讲法里，哪种的每次加购成本最低？'`；`'主张“{claim}”的这 {n} 种讲法里，哪种的链接点击率最高？'`
    - evidence、tier：照比主张的句子，“每个主张”换成“每种讲法”。
    - group：`"用这种讲法讲这个主张、通过质检的广告。"`
    - one_image：`'讲法“{expression}”只有一张通过质检的图，结果可能只是这一张图的原因，不一定是讲法的原因。'`
  - `LADDER_TEXT[lang]["elements"]`：
    - `element`：英文 `{"scene": "Scene (background)", "person": "Person", "headline": "Headline"}`；中文 `{"scene": "场景（背景）", "person": "人物", "headline": "标题"}`。
    - `question`：英文 `'Of these {n} versions of "{expression}" that differ only in the {element}, which brings orders at a cost per order of {target} {currency} or less?'`；中文 `'讲法“{expression}”只换{element}的这 {n} 个版本里，哪个能以每单不高于 {target} {currency} 的成本带来订单？'`。
    - `original`：`"Original"` / `"原样"`。`version`：`"{element}: {value}"` / `"{element}：{value}"`。
    - `group`：原样 `"The images of the way of telling that won, unchanged."` / `"上一轮赢的那种讲法的图，原样不动。"`；版本 `"The same ads with only the {element} changed."` / `"同样的广告，只换了{element}。"`。
    - `held`：`"The claim and the way of telling"` / `"主张和讲法"`。
    - `allowed_headline`：`"The headline given to Meta follows the headline on the image"` / `"给 Meta 的标题跟着图上的标题变"`。
    - `scope`：`"The result says what changing the {element} did for these ads only."` / `"结论只说明换{element}对这几张广告的作用。"`。
    - `baseline`：`"The original is the baseline; each group is also judged against the cost per order."` / `"原样是基准；每组也按每单成本判断。"`。
    - 目标、证据、钱不够、日程照第 2 步的 `TEXT`，主语是 `"version"` / `"版本"`。
  - `_write_plan` 接受关键字参数，覆盖 `stage`、`comparison_kind`、`conclusion_scope`、`changed`、`allowed_changes` 和多出来的保持条件、限制。默认值就是现在的写法，第 2 步和比主张的方案不变。
  - `build_ladder_plan`：
    - `screen_angles` 走比主张的写法；
    - `match_expressions` 用 `"expressions"` 一节，限制加上每种只有一张图的讲法；
    - `optimize_elements` 用 `"elements"` 一节，`changed` 只有选定的元素，原样组排第一。
    - 每一轮 `executions_per_combination = 1`（待确认 1）。

- [ ] **Step 4: 跑测试**

  Run: `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_start.py tests/test_marketing_test_quote.py -q`
  Expected: PASS

- [ ] **Step 5: 提交**

  ```bash
  git add app/marketing/ad_test_plans.py tests/test_marketing_ladder.py
  git commit -m "一层一层往下测：比讲法、比元素、再比一轮和新主张的方案模板"
  ```

### Task 5.5：下一轮的报价（`get_marketing_ladder_round_quote`）

**Files:**
- Create：`app/marketing/ladder_rounds.py`。
- 改：`app/marketing/ladder.py`（`latest`、`round_quote_hash`、`outcomes` 的 `top_two`）、`app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`、策略文件、`gateway.ts`、两个网关测试、两套文案；重新生成。
- 测试：`tests/test_marketing_ladder.py`（`top_two`）、`tests/test_marketing_ladder_rounds.py`（新建）。

**Interfaces:**
- 产出：
  - `ladder.latest(session, ctx, test) -> SimpleNamespace(rows, row, evaluation, read, current, view)`：`view = {"state", "result", "current", "compares", "top_two"}`，`next_steps(view)` 直接可用；不算改过的图和质检列表。
  - `ladder.round_quote_hash(...) -> str`，版本字符串 `"marketing-ladder-round-quote-v1"`。
  - `ladder_rounds.quote(session, ctx, test, answers) -> dict`、`ladder_rounds.quoted(session, ctx, test, answers) -> tuple[dict, SimpleNamespace]`（`made` 有 `ideas_row`、`pairs`、`kept`、`plan`、`freeze`、`latest`）。
  - 合同：
    - `MarketingLadderRoundAnswers`：`kind: Literal["expressions", "elements", "rerun_top_two", "new_claims"]`、`round_budget`（同 `MarketingLadderAnswers`）、`duration_days: int = Field(ge=7, le=90)`、`start_date: date | None = None`、`element: Literal["scene", "person", "headline"] | None = None`、`claim_ids: list[str] = Field(default_factory=list, max_length=12)`（加回来的主张；报价里是重复的查询参数，开始时在请求体里）。`kind == "elements"` 时必须有 `element`，否则不能有（`model_validator`，422，`ladder_element_invalid`）；`claim_ids` 只有 `kind == "new_claims"` 时能有（`model_validator`，422，`ladder_claim_ids_invalid`，L5 终审）。
    - `MarketingLadderRoundSubject`：`title`、`angle_id`、`expression_id: str | None`、`combination_ids`、`asset_version_ids`、`budget`、`expected: int`（加购轮、点击率轮是加购次数，订单轮是订单数）。
    - `MarketingLadderRoundQuote`：
      - `available`、`unavailable_reason`（“能不能开”的 14 个值之一，或 None）、`plan_error`；
      - `not_exportable: list[MarketingTestRefusedAd]`、`not_passed: list[str]`；
      - `test_revision`、`ideas_revision`、`ordinal`（这一轮是第几轮）、`kind`、`element`、`compares`、`metric`、`attribution_window`、`attribution_lag_days`、`execution_mode`；
      - `question`、`limitations`、`subjects`；
      - `target_cost`、`round_budget`、`currency`、`duration_days`、`min_adds_to_cart: int | None`、`min_purchases: int | None`；
      - `estimated_cost`、`estimate_source: Literal["last_round", "target"]`、`tier`、`needed_budget`、`suggested_subjects`；
      - `cap: MarketingLadderCap`（开这一轮之前的）；
      - `start_date`、`end_date`、`conclusion_date`、`account_timezone`、`checks: MarketingTestChecks`、`quote_hash`。
  - 接口 `get_marketing_ladder_round_quote`、`gateway.getMarketingLadderRoundQuote({workspaceSlug, testId, answers})`。

- [ ] **Step 1: `top_two` 的失败测试**（`tests/test_marketing_ladder.py` 的 `LadderOutcomeTests`）
  - `test_groups_short_of_data_rank_after_estimated_ones_by_their_raw_numbers`：加购轮，a 有点估计 2.0；b 没凑够、花费 100 加购 10；c 没凑够、花费 100 加购 5；d 没凑够、加购 0：`top_two == ["a", "b"]`。
  - `test_a_round_where_every_group_is_short_still_has_a_top_two`：b、c、d 同上，没有 a：`top_two == ["b", "c"]`，`next_steps` 给 `rerun_top_two`。
  - 点击率轮的一条：没凑够的组按点击 ÷ 展示从高到低排。
  - 已有的 `test_a_lost_group_never_makes_the_top_two` 照旧通过。

- [ ] **Step 2: 报价的失败测试**（`tests/test_marketing_ladder_rounds.py`）

  夹具 `class NextRoundFixtures(LadderReading, LadderFixtures)`：
  - `claims_round(adds_by_claim: dict[str, str], *, mode="mock") -> tuple[dict, dict]`：
    - 通过 `c1_1`、`c1_2`（主张 `a1` 的两种讲法）和 `c2_1`、`c2_2`（`a2`），开梯子：开始日期 2025-01-01，7 天；
    - 回答检查、生成广告包；每个广告包条目绑一个 Meta 广告；
    - 传 7 天报表，`adds_by_claim` 里写的主张每个 Meta 广告每天那么多次加购，其余每天 4 次；
    - 评估；返回 `(test, project)`。
    - 照 `ScheduleFixtures`、`PackageCommands`、`AddsToCartRoundFixtures.adds_report` 组合。
  - `round_quote(test_id, expect=200, **answers) -> dict`：默认 `kind="expressions"`、`round_budget="200"`、`duration_days=7`、`start_date="2025-02-01"`；
  - `add_version(project, base, element, value) -> str`：在广告想法里加一个组合（复制 `base`，新编号，`elements = {element: value}`），给它一张图并标为通过；返回组合编号。

  测试（每条都断言回应能过 `MarketingLadderRoundQuote.model_validate`）：
  - `test_after_a_claim_wins_its_ways_of_telling_are_quoted`：`claims_round({"a1": "20"})`：
    - 比讲法可用，`compares == "expressions"`、`metric == "cost_per_add_to_cart"`、`attribution_window == "1d_click"`、`ordinal == 2`；
    - 两组是 `c1_1`、`c1_2` 的讲法，每组 1 张图，`limitations` 有两句“只有一张通过质检的图”；
    - `estimate_source == "last_round"`，`estimated_cost` 是 a1 那组的花费 ÷ 加购。
  - `test_without_a_winner_the_ways_of_telling_are_not_available`：`claims_round({})`（加购一样多）：比讲法 `step_not_available`；前两名再比一轮可用，两组的图就是第 1 轮那两组的图；比元素 `step_not_available`。
  - `test_new_claims_bring_the_top_two_and_the_claims_never_tested`：
    - `claims_round({})` 之后再通过 `c3_1`：换新主张重测可用，三组 `a1`、`a2`、`a3`；
    - 不通过 `c3_1` 时：`no_new_claims`。
  - `test_a_lost_claim_is_not_carried_into_new_claims`：三个主张的第 1 轮里 a3 输了：换新主张重测的组里没有 a3（用 `outcomes` 的单元测试覆盖排序，这一条只看组）。
  - `test_an_ad_of_the_winning_claim_that_may_not_be_exported_is_named`（Review Focus 3）：
    - `claims_round({"a1": "20"})` 之后，让 `c1_2` 的图不能导出（核对时改了它引用的事实，照 `tests/test_marketing_test_start.py` 的 `test_ads_that_may_not_be_exported_are_refused_and_named`）；
    - `unavailable_reason == "ads_not_exportable"`，`not_exportable` 只有这一张，带 `status`、`reasons`；`subjects` 照样列出两组，没有悄悄少一张。
  - `test_a_round_over_the_remaining_budget_says_how_much_is_left`（Review Focus 5）：
    - 开梯子时给一个小的总预算（`media_budget` 回答）；报表花掉一些以后，读 `ladder(test_id)["cap"]` 的 `remaining_budget`，记为 R；
    - `round_budget` 比 R 多一分：`ladder_budget_short`，报价的 `cap["remaining_budget"] == R`、`round_budget` 是请求的数；
    - `round_budget` 等于 R：可用。
  - `test_rounds_used_up_are_refused_before_the_budget`：`max_small_rounds=1` 的梯子：`ladder_rounds_used_up`。
  - 比元素的报价要先有一轮评估过的比讲法，测试放在 Task 5.6（那时才能开第 2 轮）；这一步的代码照样写全。
  - `test_the_round_must_be_evaluated_and_current`：
    - 刚开的梯子（没评估）：`round_not_evaluated`；
    - 评估之后又传一份报表：`round_not_evaluated`。
  - `test_an_ended_ladder_has_no_next_round`：最近一轮关了：`ladder_ended`。
  - `test_quoting_writes_nothing`：照 L3 的同名测试，数轮次、方案修订、复用、检查、预留。
  - `test_the_hash_covers_the_test_the_ideas_the_ads_and_the_answers`：改预算、改天数、改 `kind`、多通过一张图、测试的修订号变了，hash 都变。
  - `NextRoundQuoteAccessTests`：
    - 另一个工作区读这个测试的报价，和 `new_id("mp")` 的 `(status, code, detail)` 一样，都是 `(404, "marketing_test_not_found")`；
    - 本工作区不是梯子的测试：`(404, "marketing_ladder_not_found")`。
  - `kind="elements"` 不带 `element`，或者别的 `kind` 带了 `element`：422。

- [ ] **Step 3: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder.py -k top_two -v` 和 `python -m pytest tests/test_marketing_ladder_rounds.py -v`
  Expected: `top_two` 两条 FAIL；接口的测试收集时 `ImportError: cannot import name 'MarketingLadderRoundQuote'`

- [ ] **Step 4: `top_two`、`latest`、报价和接口**
  - `ladder.outcomes`：`top_two` 照待确认 2。
  - `ladder.latest`：最新一轮、`evaluated`、`evaluation_current`。
  - `ladder_rounds.quoted`：
    - 照“能不能开”的顺序；
    - 组照“每种下一轮的组”；
    - 估钱照“估钱”；
    - 方案用 `build_ladder_plan`；
    - 冻结用 `FreezeRound`：日期由 `ad_test_plans.schedule`，时区取第 1 轮，投放方式取最近一轮，判法照 `round_rules`；
    - 检查用 `ad_tests.checks_quote`。
  - hash 覆盖：
    - 测试的修订号、广告想法的修订号；
    - 每张图和它的出图意图；
    - 回答、解析后的条件（含开始日期和时区）；
    - 检查的最高费用、协议、方案；
    - 当时的上限（`media_budget`、`max_small_rounds`、已花的钱）。
  - 路由 `@router.get("/{test_id}/ladder/round-quote", operation_id="get_marketing_ladder_round_quote", response_model=MarketingLadderRoundQuote)`：
    - 先 `ad_tests.get_test`，不是梯子的测试 `marketing_ladder_not_found`（照 `ladder_dict`）；
    - 不带 ETag。
  - 新错误代码在这一步只出现在 `unavailable_reason` 里；文案键照“新错误代码”一次加全，Task 5.6–5.8 用到。
  - 六步：
    1. 策略文件照 `get_marketing_ladder_quote`，`maxResponseBytes` 65536；
    2. `gateway.ts` 照 `getMarketingLadderQuote`；
    3. 计数 287 → 288，注释 ``// 287 -> 288: quote of a ladder test's next round `get_marketing_ladder_round_quote` (#320).``；
    4. `gateway.spec.ts` 一条：GET `/api/domain/v1/w/acme/marketing/tests/mp_test/ladder/round-quote?kind=expressions&...`。

- [ ] **Step 5: 跑测试和整体检查**

  Run:
  1. `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_rounds.py tests/test_marketing_ladder_read.py tests/test_marketing_ladder_start.py -q`
  2. `cd web && npm test -- __tests__/domain-client`
  3. `make verify`、`make web-verify`

  Expected: PASS；退出码 0

- [ ] **Step 6: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder.py tests/test_marketing_ladder_rounds.py
  git commit -m "一层一层往下测：下一轮的报价（比讲法、比元素、再比一轮、换新主张）"
  ```

### Task 5.6：开下一轮（`start_marketing_ladder_round`）

**Files:** 改 `app/marketing/ladder_rounds.py`、`app/marketing/ladder.py`（`NEXT_ROUND`）、`app/marketing/workflow_contracts.py`（`RoundClose`）、`ad_tests_api.py`、`ad_tests_contracts.py`、策略文件、`gateway.ts`、两个网关测试；重新生成。测试 `tests/test_marketing_ladder_rounds.py`。
**Interfaces:**
- 用 Task 5.5 的 `quoted`，Task 5.1 的 `attach_ads`、`admit_checks`。
- 产出：
  - `ladder.NEXT_ROUND = "next_round"`；
  - `ladder_rounds.start(session, ctx, test, revision, body) -> MarketingProjectRecord`；
  - 合同 `StartMarketingLadderRound`：`answers: MarketingLadderRoundAnswers`、`quote_hash`、`asset_version_ids`（同 `StartMarketingLadder`）；
  - `RoundClose.reason` 的类型是 `CloseRound` 的五个值加 `"next_round"`；`CloseRound` 不变；
  - 接口 `start_marketing_ladder_round` 和 `gateway.startMarketingLadderRound`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder_rounds.py`）

  夹具加：
  - `start_round(test_id, quote=None, expect=201, key=None, revision=None, **answers) -> dict`；
  - `round_result(test_id, by_group: dict[str, dict]) -> dict`：照 `claims_round` 给当前这一轮回答检查、生成广告包、绑 Meta 广告、传报表、评估；`by_group` 按组名给每天的 `adds_to_cart` 或 `purchases`。
  - `test_one_command_closes_the_round_and_opens_the_next_in_the_same_test`：`claims_round({"a1": "20"})` 之后开比讲法：
    - 回应过 `MarketingLadder`，ETag `"2"`，没有 `Location`；
    - 第 1 轮 `state == "closed"`、`close.reason == "next_round"`、`note == "开第 2 轮时关上这一轮。"`（读这一轮的接口回应能过校验）；
    - 第 2 轮冻结：`stage == "match_expressions"`、`attribution_window == "1d_click"`、`protocol.attribution_lag_days == 2`；
    - 第 2 轮方案的 `media_budget`、`max_small_rounds` 是当时的上限；
    - 每张图一条复用记录（来源是这个广告想法），每张图一个“一起看”的检查；
    - 测试的修订号是 2，有 `confirm_plan` 的修订记录；
    - 审计 `marketing.ladder_round_started` 带 `previous_round_id`、`kind`；
    - `ladder(test_id)["rounds"]` 有两轮，`current_round_id` 是第 2 轮。
  - `test_the_new_round_gets_its_package_like_the_first`：第 2 轮回答检查、`package_test`：广告包的 `ladder` 是 `{"compares": "expressions", ..., "attribution_window": "1d_click"}`。
  - `test_the_same_key_replays_the_same_round`（Review Focus 4）：同一个键再发一次，返回同一个结果，只有两轮。
  - `test_another_tab_with_the_old_revision_opens_nothing`（Review Focus 4）：换一个键、带修订号 1 再发：409 `stale_marketing_revision`；还是两轮、检查和预留没有多。
  - `test_two_clicks_at_once_open_one_round`（Review Focus 4）：照 L3 的 `test_two_starts_at_once_open_one_ladder`，两个线程、两个键、同一个修订号：一个 201、一个 409；两轮、一份检查。
  - `test_a_changed_quote_is_refused`：报价之后又通过一张图：409 `ladder_round_quote_changed`，什么也没写。
  - `test_each_unavailable_reason_refuses_the_start`：`ads_not_exportable`（`params.ads` 列出那张图，Review Focus 3）、`ladder_budget_short`（`params` 有 `remaining_budget`、`round_budget`，Review Focus 5）、`step_not_available`：都是 409，什么也没写。
  - `test_an_ad_rejected_on_the_shared_review_chain_is_refused`：409 `passed_ad_review_rejected`。
  - `test_an_elements_round_compares_the_original_with_versions_of_one_element`：
    - 第 1 轮 a1 赢，开比讲法，第 2 轮的结果是 c1_1 那组赢（`round_result`）；
    - `add_version(project, "c1_1", "scene", "driveway")`、`add_version(..., "garage")`，再加一个 `person` 的版本；
    - 比元素、`element="scene"`：三组，原样的图是第 2 轮 c1_1 那组冻结时的图，两个场景版本各一组；人物版本不在里面；
    - `metric == "cpa"`、`attribution_window == "7d_click_1d_view"`、`min_purchases == 20`、`estimate_source == "target"`。
    - 原样那张图后来被打回：`ads_not_passed`，`not_passed` 列出它。
  - `test_the_public_close_does_not_take_next_round`：`POST /api/v1/marketing/rounds/{round_id}/close` 带 `reason: "next_round"`：422。
  - `StartNextRoundAccessTests`：另一个工作区开这个测试的下一轮，和不存在的编号一样 404；本工作区非梯子的测试 `marketing_ladder_not_found`；两种都什么也没写。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_rounds.py -k "Start or start" -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'StartMarketingLadderRound'`

- [ ] **Step 3: `start`、`RoundClose`、接口**
  - `ladder_rounds.start` 照“开下一轮的一个事务”。
  - 报价不可用时按原因拒绝：
    - 已有代码的（`ads_not_exportable`、`checks_unavailable`、`plan_invalid`、`ideas_not_ready`、`passed_ads_execution_mixed`、`start_date_past`）用 `ad_tests.refuse` 的同一句话；
    - 新代码各写一句，参数：`ads_not_passed` 带 `asset_version_ids`，`ladder_budget_short` 带 `remaining_budget`、`round_budget`，`ladder_rounds_used_up` 带 `max_small_rounds`。
  - 关上一轮用 `workflow.close(session, ctx, row, SimpleNamespace(reason=ladder.NEXT_ROUND, note=...))`。
  - 路由照 `start_marketing_ladder`：`@router.post("/{test_id}/ladder/rounds", operation_id="start_marketing_ladder_round", response_model=MarketingLadder, status_code=201, openapi_extra={"x-marketai-idempotent": True})`。
    - `_resource_command` 的名字 `"marketing.ladder.round"`，重放读回测试；
    - 回应 `ladder.ladder_dict`，ETag 是测试的修订号。
  - 六步：
    1. 策略文件照 `start_marketing_ladder`，`maxResponseBytes` 262144；
    2. `gateway.ts` 照 `startMarketingLadder`；
    3. 计数 288 → 289，注释 ``// 288 -> 289: next round of a ladder test `start_marketing_ladder_round` (#320).``；
    4. `gateway.spec.ts` 一条，带 `If-Match` 和 `Idempotency-Key`。

- [ ] **Step 4: 跑测试和整体检查**

  Run: 同 Task 5.5 的 Step 5，再加 `python -m pytest tests/test_marketing_test_package.py tests/test_marketing_workflow.py -q`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder_rounds.py
  git commit -m "一层一层往下测：在同一个测试里开下一轮"
  ```

### Task 5.7：提高上限（`raise_marketing_test_cap`）

**Files:** 改 `app/marketing/ladder_rounds.py`、`ad_tests_api.py`、`ad_tests_contracts.py`、策略文件、`gateway.ts`、两个网关测试；重新生成。测试 `tests/test_marketing_ladder_cap.py`。
**Interfaces:**
- 产出：
  - `ladder_rounds.raise_cap(session, ctx, test, revision, body) -> MarketingProjectRecord`；
  - 合同 `RaiseMarketingTestCap`：`media_budget: Decimal`（同 `MarketingLadderAnswers.media_budget`，必填）、`max_small_rounds: int = Field(ge=1, le=20)`、`note: str = Field(default="", max_length=1000)`；
  - 接口 `raise_marketing_test_cap` 和 `gateway.raiseMarketingTestCap`。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder_cap.py` 新类 `RaiseCapTests(NextRoundFixtures)`，夹具 `raise_cap(test_id, media_budget, max_small_rounds, expect=200, key=None, revision=None, note="")`）
  - `test_raising_the_cap_lets_the_next_round_start`（Review Focus 5）：
    - 照 Task 5.5 的 Review Focus 5 那一条，`round_budget` 比剩下的多，是 `ladder_budget_short`；
    - 总预算提高 500：回应过 `MarketingLadderCap`，`media_budget` 多了 500、`remaining_budget` 跟着多 500，ETag 加 1；
    - 新的报价可用，开下一轮 201；第 2 轮冻结成功（`workflow.freeze` 读的是新的上限）；
    - 第 1 轮的快照一个字节没变。
  - `test_each_raise_is_recorded`：
    - 两次提高各一条记录：`from_media_budget`、`media_budget`、`from_max_small_rounds`、`max_small_rounds`、`actor_id`、`note`；
    - 审计 `marketing.ladder_cap_raised` 带前后的数。
  - `test_more_rounds_lift_rounds_used_up`：`max_small_rounds=1` 的梯子提到 2，报价不再是 `ladder_rounds_used_up`。
  - `test_a_cap_may_only_go_up_and_not_below_the_spend`：
    - 降总预算或轮数：`cap_lowered`；
    - 和现在一样：`cap_not_raised`；
    - 造一个花掉的钱比总预算多的梯子（总预算等于第 1 轮的预算，报表花得更多）：提到介于总预算和已花之间的数是 `cap_below_spent`，`params.spent` 是已花的钱；
    - 都是 409，没有记录。
  - `test_the_revision_and_the_key`：
    - 旧修订号：409 `stale_marketing_revision`；
    - 同一个键重放：同一个结果、一条记录。
  - `test_an_ended_ladder_cannot_be_raised`：`ladder_ended`。
  - `RaiseCapAccessTests`：
    - 另一个工作区提这个测试的上限，和不存在的编号一样 404；
    - 非梯子的测试 `marketing_ladder_not_found`；
    - 都没有记录。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_cap.py -k RaiseCap -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'RaiseMarketingTestCap'`

- [ ] **Step 3: `raise_cap` 和接口**
  - 锁工作区和测试，修订号要等于 If-Match；照“上限”的规则拒绝。
  - 写一条记录；测试修订号加 1；审计事件。
  - 路由 `@router.post("/{test_id}/cap", operation_id="raise_marketing_test_cap", response_model=MarketingLadderCap, openapi_extra={"x-marketai-idempotent": True})`：
    - `_resource_command` 的名字 `"marketing.ladder.cap"`；
    - 回应 `ladder.cap`，ETag 是测试的修订号。
  - 六步：
    1. 策略文件 `maxResponseBytes` 65536；
    2. `gateway.ts` 加 `raiseMarketingTestCap`；
    3. 计数 289 → 290，注释 ``// 289 -> 290: raise a ladder test's cap `raise_marketing_test_cap` (#320).``；
    4. `gateway.spec.ts` 一条。

- [ ] **Step 4: 跑测试和整体检查**

  Run: 同 Task 5.6 的 Step 4，再加 `tests/test_marketing_ladder_cap.py`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder_cap.py
  git commit -m "一层一层往下测：提高测试的总预算和轮数上限，每次留一条记录"
  ```

### Task 5.8：先到这里（`end_marketing_ladder`）

**Files:** 改 `app/marketing/ladder.py`（`orders_passed`）、`app/marketing/workflow.py`（`close`）、`app/marketing/ladder_rounds.py`、`ad_tests_api.py`、`ad_tests_contracts.py`、策略文件、`gateway.ts`、两个网关测试；重新生成。测试 `tests/test_marketing_ladder_rounds.py`、`tests/test_marketing_workflow.py`。
**Interfaces:**
- 产出：
  - `ladder.orders_passed(session, ctx, test) -> bool`；
  - `ladder_rounds.end(session, ctx, test, revision, body) -> MarketingProjectRecord`；
  - 合同 `EndMarketingLadder`：`note: str = Field(default="", max_length=1000)`；
  - 接口 `end_marketing_ladder` 和 `gateway.endMarketingLadder`。

- [ ] **Step 1: 写失败的测试**（夹具 `end_ladder(test_id, expect=200, key=None, revision=None, note="") -> dict`）

  有比元素结果的梯子走真实的流程：`claims_round` → 开比讲法、`round_result` 让一种讲法赢 → `add_version` → 开比元素、`round_result` 写订单。BYOK 的用例照 `tests/test_marketing_workflow.py` 的 `test_byok_two_rounds_new_execution_can_confirm_reusable_combination`：开始时把 `utcnow` 拨回过去，开始日期才不算过去。
  - `test_ending_without_an_orders_pass_stops_the_test`：`claims_round({"a1": "20"})` 之后先到这里：
    - 最近一轮 `close.reason == "user_stopped"`、`note == "先到这里。"`；
    - 回应过 `MarketingLadder`，`ended` 为真、`next_steps == []`；ETag 加 1；
    - 审计 `marketing.ladder_ended` 带 `reason`。
  - `test_a_group_that_passed_by_orders_ends_as_asset_only`：BYOK，比元素那一轮有一组达标：`asset_only`；`close` 里没有 `completed`，评估结果的 `confirmed_combinations` 为空。
  - `test_an_earlier_elements_round_counts_too`：第 2 次比元素没有达标、第 1 次有一组达标：仍是 `asset_only`。
  - `test_an_ad_that_passed_alone_is_not_a_group_that_passed`：单张广告达标、组没达标：`user_stopped`。
  - `test_mock_numbers_end_as_user_stopped`：同样的达标，但是示例投放：`user_stopped`。
  - `test_ending_before_the_package_stops_the_open_round`：刚开的第 2 轮（检查还没回来）先到这里：第 2 轮关上，`user_stopped`。
  - `test_the_revision_the_key_and_an_ended_ladder`：
    - 旧修订号：`stale_marketing_revision`；
    - 同一个键重放：同一个结果；
    - 已经结束再发：`ladder_ended`。
  - `EndLadderAccessTests`：
    - 另一个工作区结束这个测试，和不存在的编号一样 404；
    - 非梯子的测试 `marketing_ladder_not_found`；
    - 都没关任何一轮。
  - `tests/test_marketing_workflow.py`：
    - `test_asset_only_outside_a_ladder_still_reads_single_ads`：`plan_first` 的一轮按单张广告达标照样能以 `asset_only` 关上；
    - `test_asset_only_in_a_ladder_needs_a_group_that_passed`：梯子测试的一轮用公开的结束接口写 `asset_only`，没有组达标时 `qualified_asset_required`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_rounds.py -k "End or end" tests/test_marketing_workflow.py -k asset_only -v`
  Expected: FAIL，收集时 `ImportError: cannot import name 'EndMarketingLadder'`

- [ ] **Step 3: `orders_passed`、`close`、`end` 和接口**
  - `ladder.orders_passed`：照“先到这里”。
  - `workflow.close`：项目是梯子测试、原因是 `asset_only` 时，要求 `row.execution_mode == "byok"` 且 `ladder.orders_passed`；否则照旧。错误代码不变（`qualified_asset_required`）。
  - `ladder_rounds.end`：
    - 锁、修订号；最近一轮关了是 `ladder_ended`；
    - 有广告包时先 `workflow.evaluate`，再判原因；
    - `workflow.mutate` 加这一轮的修订号，`workflow.close`；
    - 测试修订号加 1；审计。
  - 路由 `@router.post("/{test_id}/ladder/end", operation_id="end_marketing_ladder", response_model=MarketingLadder, openapi_extra={"x-marketai-idempotent": True})`：
    - `_resource_command` 的名字 `"marketing.ladder.end"`；
    - 回应 `ladder.ladder_dict`，ETag 是测试的修订号。
  - 六步：
    1. 策略文件 `maxResponseBytes` 262144；
    2. `gateway.ts` 加 `endMarketingLadder`；
    3. 计数 290 → 291，注释 ``// 290 -> 291: end a ladder test `end_marketing_ladder` (#320).``；
    4. `gateway.spec.ts` 一条。

- [ ] **Step 4: 跑测试和整体检查**

  Run:
  1. `python -m pytest tests/test_marketing_ladder.py tests/test_marketing_ladder_rounds.py tests/test_marketing_ladder_cap.py tests/test_marketing_ladder_read.py tests/test_marketing_workflow.py -q`
  2. `cd web && npm test -- __tests__/domain-client`
  3. `make verify`、`make web-verify`

  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests
  git commit -m "一层一层往下测：先到这里，按订单达标的组让测试以只有这些广告达标结束"
  ```

## L6：后端：比讲法的出图

比主张有了赢家以后，比讲法之前要先出图：给赢的那个主张一次再想几种讲法，每种 2 张图，已有的讲法各补到 2 张。按钮上写“最多 $X”。这一块做两件事：追加讲法一次可以加 1–3 种，以及新接口 `get_marketing_ladder_generation_quote` 把这一串付费调用的上限加起来。出图本身不新加命令：页面（F4）依次调用现有的付费接口，每次调用由 API 受理、各自预留，和今天在广告想法页上一样。

**这一块定下的：**
1. **`executions` 管什么。** 图不是起草这一次调用出的：起草只写讲法和广告的文字；每张图是之后单独的一次出图调用。所以 `executions`（1–2）跟着追加的输入冻结下来，只做一件事：告诉模型每种新讲法要画 `executions` 张，`image_brief` 要给两种不同的画法留出空间（设计 §5.6“同一种讲法的两种画法”）。它不写进组合。`CreativeCombination.executions` 是改版前测试的字段，会进出图意图，也会进测试板的格子数。梯子上每种讲法要几张图，取常数 `ladder.IMAGES_PER_WAY = 2`。
2. **第 2 张图是同一个组合的又一张广告，不是一个新组合。** 页面把这个组合的出图草稿再提交一次（`variants` 1），也就是现有的“不改，同样的再出一张”：一次一个 run、一份预留。同一种讲法下多一个组合，L7 会把它当成一个元素版本（`ladder_rounds.element_items`）。两张图在 L5 的分组里都在这种讲法那一组（`subjects(..., "expressions")` 按主张和讲法分组）。
3. **合起来的报价不带 hash。** 没有哪个命令要确认它：起草的调用照旧确认 `paid.quote_hash`，出图照旧确认预览，检查照旧确认检查的报价。它只是按钮上的数。
4. **钱的检查。** 每次调用单独受理，所以报价分两种检查：最贵的那一次调用不能超过单次上限（`check_budget`）；全部加起来不能超过工作区的预算和未结算上限（新的 `selection.check_guardrail`，从 `check_budget` 里拆出来，`check_budget` 的行为不变）。
5. **报价的 `count` 可以是 0。** 讲法已经加好、图还没出齐时，页面用 `count=0` 只算还要补的图和检查。追加讲法本身的 `count` 是 1–3。

**Files:**
- Create：`app/marketing/ladder_generation.py`（下一轮出图的报价；L7 在这里加比元素）。
- Modify：
  - `app/marketing/ideas_contracts.py`：`IdeasAddition.count`、`executions`，新合同 `ExpressionsAddition`；
  - `app/marketing/ideas.py`：`start_addition`、`added_ideas`、`example_addition`，新函数 `first_batch_running`；
  - `app/marketing/planner.py`：`addition_prompt`、`planner_addition_schema`；
  - `app/marketing/first_batch.py`：报价用的几处改成公开函数，行为不变；
  - `app/generation/selection.py`：拆出 `check_guardrail`；
  - `app/marketing/ladder.py`：`IMAGES_PER_WAY`；
  - `app/marketing/ad_tests_api.py`、`app/marketing/ad_tests_contracts.py`；
  - 策略文件、`gateway.ts`、两个网关测试、两套文案；重新生成 OpenAPI 和网页的生成文件。
- Test：`tests/test_marketing_ideas_revisions.py`（追加）、新建 `tests/test_marketing_ladder_generation.py`。
- 没有迁移；接口 291 → 292。

**Interfaces:**
- Consumes：
  - L5：`ladder.latest`、`ladder.next_steps`、`ladder.ensure_ladder`、`ladder_rounds.source`、`ladder_rounds.quote`；夹具 `tests.test_marketing_ladder_rounds.NextRoundFixtures`（`started`、`today`、`play`）。
  - L1：`ideas_qc.current`、`ideas_qc.passed_ads`。
  - 第 2 步：`ad_tests.get_test`、`ad_tests.kept_ad`、`ideas_export.statuses`。
  - 新开头：`ideas.pending_ads`、`ideas.project_ads`、`service.planner_capability`、`ai_qc.mode_capability`、`generation.selection.maximum_unit_cost`、`authorize_paid`、`check_budget`；夹具 `tests.test_marketing_ideas_revisions.RevisionFixtures`（`add`、`make`、`finished`、`drain`）。
- Produces（F4、L7 用这些名字）：
  - `IdeasAddition.count: int = Field(default=1, ge=1, le=3)`、`IdeasAddition.executions: int = Field(default=1, ge=1, le=2)`；
  - 合同 `ExpressionsAddition`：`expressions: list[Expression] = Field(min_length=1, max_length=3)`、`combinations: list[CreativeCombination] = Field(min_length=1, max_length=3)`；
  - `ladder.IMAGES_PER_WAY = 2`；
  - `ideas.first_batch_running(session, ctx, row) -> bool`；
  - `first_batch.planning_maximum`、`image_choice`、`image_unit`、`check_unit`、`money`（原来的 `_planning`、`_image`、`_image_unit`、`_check_unit`、`_money`）；
  - `selection.check_guardrail(session, ctx, amount: Decimal) -> SpendGuardrailRecord`；
  - `ladder_generation.quote(session, ctx, test, answers) -> dict`；
  - 合同 `MarketingLadderGenerationAnswers`、`MarketingLadderGenerationStep`、`MarketingLadderWayImages`、`MarketingLadderGenerationQuote`；
  - 接口 `get_marketing_ladder_generation_quote`（`GET /marketing/tests/{test_id}/ladder/generation-quote`）和 `gateway.getMarketingLadderGenerationQuote`。

### Task 6.1：追加讲法一次加几种（`count`、`executions`）

**Files:** 改 `app/marketing/ideas_contracts.py`、`ideas.py`、`planner.py`、两套文案；测试 `tests/test_marketing_ideas_revisions.py`。
**Interfaces:**
- 产出：`IdeasAddition.count`、`executions`（上面）；`ExpressionsAddition`；`ideas.first_batch_running`。
- 规则：
  - 只有 `kind == "expression"` 可以带 `count` 或 `executions` 不是 1；追加主张带了是 422，字段错误类型 `ideas_addition_count`（`PydanticCustomError`，和 `ideas_addition_target` 同一个校验器）。
  - `count == 1 and executions == 1`：冻结的输入、提示词、模型看到的 schema、合并结果都和今天一字不差（`ExpressionAddition`、`"expression"`、`"combination"` 这些路径照旧）。冻结的 `addition` 只在不是 1 时才多 `count`、`executions` 两个键。
  - `count > 1`：模型按 `ExpressionsAddition` 写 `count` 种讲法、每种正好 1 个组合。提示词写明种数，以及这几种的 `visual_mechanism` 要和这个主张已有的讲法、也要彼此都不同。`executions == 2` 时提示词多一句：每种新讲法会画 2 张不同的图，`image_brief` 写这种讲法的画面机制，不要锁死成唯一一种构图。
  - `added_ideas`（`count > 1`）：讲法数或组合数不等于 `count`，或者组合没有一一对上这次的讲法，`MarketingError("ideas_addition_count_mismatch", fields=_fields("expressions"))`，调用记为 `planner_output_invalid`。画面机制重复照旧是 `expressions_not_distinct`，字段是 `expressions.{i}.visual_mechanism`；组合的语言是 `combinations.{i}...`。合并照今天的 id 规则，新讲法依次追加到这个主张后面。
  - `start_addition`：
    - `ideas_full` 改成 `len(angle.expressions) + count > MAX_EXPRESSIONS` 或 `len(doc.combinations) + count > MAX_COMBINATIONS`，参数不变；
    - 首批还没完成的判断搬到 `first_batch_running`，代码照旧。
    - 一次追加仍是一次起草调用、一份预留。
  - 演示（mock）的 `example_addition`：`count > 1` 时按 `expression_catalog.ENTRIES` 的顺序，取 `count` 个这个主张还没有、彼此也不同的机制。
  - 重试：`_addition_repair` 照旧按种类和主张找上一次被拒的追加；`count` 不同也算同一种追加。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ideas_revisions.py` 新类 `SeveralWaysTests(RevisionFixtures)`）
  - `test_one_way_is_asked_exactly_as_before`：
    - 用 `count=1, executions=1` 追加，和不带这两个字段追加，冻结的 `input_json["addition"]` 相同，也不含 `count`、`executions`；
    - `planner.system_prompt("ideas", inputs)` 的 sha256 等于改动之前（测试里写死这个 digest，在未改的代码上算出来）。
  - `test_two_ways_with_two_pictures_each_come_in_one_call`（mock）：
    - 对 `a1` 追加 `count=2, executions=2`：202，一次起草调用；
    - 做完以后 `a1` 多 2 种讲法、多 2 个组合，每个组合引用自己的讲法；已有的广告状态和内容不变；
    - 两种新讲法的 `visual_mechanism` 归一化以后，彼此不同，和 `a1` 原有的也不同；
    - 修订号加 2。
  - `test_the_prompt_asks_for_the_count_and_two_pictures`：`count=3, executions=2` 的提示词写出 3 种、每种 2 张；schema 是 `ExpressionsAddition` 的。
  - `test_two_new_ways_with_one_picture_mechanism_are_refused`：`patch("app.marketing.ideas.example_addition")` 让两种新讲法同一个机制：调用失败，`error_code == "planner_output_invalid"`，`validation_errors[0]` 的 `type` 是 `expressions_not_distinct`，`loc == ["expressions", "1", "visual_mechanism"]`（照现有测试读 `loc` 的方式）；广告想法没变。
  - `test_a_draft_with_the_wrong_number_of_ways_is_refused`：要 2 种、模型写 1 种：`ideas_addition_count_mismatch`，广告想法没变。
  - `test_the_count_is_checked_against_the_limits`：主张已有 7 种讲法时 `count=2` 是 409 `ideas_full`，没有调用。
  - `test_only_a_way_of_telling_takes_a_count`：追加主张带 `count=2` 或 `executions=2` 是 422，`ideas_addition_count`；`count=4`、`executions=3` 是 422。
  - `test_two_ways_are_quoted_and_reserved_once`（BYOK，照 `test_a_paid_addition_is_quoted_and_reserved_once`）：`count=2` 也只有一份预留，上限是 `paid.maximum_cost`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ideas_revisions.py -k SeveralWays -v`
  Expected: FAIL；新字段是 422 `extra_forbidden`（或 `Document` 不收多余字段时的同类错误）

- [ ] **Step 3: 实现**
  - 合同、`start_addition`、`added_ideas`、`addition_prompt`、`planner_addition_schema(kind, count=1)`、`example_addition`、`first_batch_running`，照上面的规则。
  - 两套文案加 `error-ideas_addition_count` 和 `error-ideas_addition_count_mismatch`。
  - 重新生成 OpenAPI 和网页的生成文件（请求体多了两个可选字段）。

- [ ] **Step 4: 跑测试**

  Run:
  - `python -m pytest tests/test_marketing_ideas_revisions.py tests/test_marketing_expression_distinctness.py tests/test_marketing_ideas_planning.py -q`
  - `python scripts/generate_openapi.py --check`
  - `cd web && npx jest __tests__/locales`

  Expected: PASS

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ideas_revisions.py
  git commit -m "一层一层往下测：追加讲法一次可以加几种，并说明每种要画几张"
  ```

### Task 6.2：比讲法出图的报价（`get_marketing_ladder_generation_quote`）

**Files:** 新建 `app/marketing/ladder_generation.py`；改 `first_batch.py`、`app/generation/selection.py`、`ladder.py`、`ad_tests_api.py`、`ad_tests_contracts.py`、策略文件、`gateway.ts`、两个网关测试；重新生成。测试 `tests/test_marketing_ladder_generation.py`（新建）。
**Interfaces:**
- 产出：
  - `ladder_generation.quote(session, ctx, test, answers) -> dict`；
  - 合同：
    - `MarketingLadderGenerationAnswers`（查询参数）：`kind: Literal["expressions"]`（L7 加 `"elements"`）、`count: int = Field(default=2, ge=0, le=3)`；
    - `MarketingLadderGenerationStep`：`step: Literal["ways_of_telling", "images", "checks"]`、`quantity: int`、`unit_maximum: str`、`maximum_cost: str`；
    - `MarketingLadderWayImages`：`expression_id`、`combination_id`、`images: int`、`missing: int`；
    - `MarketingLadderGenerationQuote`：`test_id`、`kind`、`claim_id: str | None`、`count`、`images_each`、`available`、`unavailable_reason: str | None`、`execution_mode: Literal["byok", "mock"]`、`maximum_cost`、`currency: Literal["USD"]`、`image_provider`、`image_model`、`ways_of_telling: list[MarketingLadderWayImages]`、`steps: list[MarketingLadderGenerationStep]`；
  - 接口 `get_marketing_ladder_generation_quote`，网页 `gateway.getMarketingLadderGenerationQuote`。
- 规则：
  - 投放方式取最近一轮的 `execution_mode`。示例投放每一步都是 0，用 `image_choice("mock")`。
  - 赢的主张：最近一轮读到的 `outcome == "won"` 那一组，取它第一个组合在这一轮冻结方案里的 `angle_id`（和 L5 比讲法的分组一样）。
  - 每种讲法（这个主张在现在的广告想法里的每种讲法，按主张里的顺序）：
    - `combination_id`：这种讲法在 `doc.combinations` 里的第一个组合，补图就用它；
    - `images`：算这几种图：
      - 已有的图：这种讲法任何一个组合的广告，投放方式和这个测试相同，`ideas_export.statuses` 不是 `needs_redo`，当前的质检记录不是 `rejected`；
      - 正在出的图：`ideas.pending_ads` 里这些组合排队或在跑的，一个算一张；
    - `missing = max(0, IMAGES_PER_WAY - images)`；
    - `in_latest_round`：这种讲法有一个组合在最近一轮冻结的方案里（页面重新打开后，靠它分清哪几种是这一轮之后才加的）。
  - 三步，总是三条：
    - `ways_of_telling`：`count > 0` 时 1 次起草调用，单价是 `planning_maximum`；`count == 0` 时数量 0；
    - `images`：`count × IMAGES_PER_WAY + Σ missing` 张，单价是 `image_unit(image_choice(mode))`；
    - `checks`：单价是 `check_unit`。张数是三项相加：这个按钮要出的图（`images` 的张数）、正在出的图（`ideas.pending_ads` 里排队或在跑的，不分主张，出完就没检查过）、现在检查一次会查的图（这些广告想法里这个投放方式下出好了、还没有检查或检查没有完成的图，规则同 `ideas_checks.quote_and_inputs`；这里只数张数，不去拼每张的检查输入，所以比那一次多数一张也可能——产品照片失效而被跳过的）。页面的检查一次会把这几类图一起查，所以都要算进来。
    - `maximum_cost` 是三步之和；不可用时是 `"0"`。
  - `unavailable_reason`，按这个顺序取第一个：
    1. `ladder_ended`
    2. `round_not_evaluated`
    3. `step_not_available`（`"expressions"` 不在 `next_steps` 里）
    4. `ideas_not_ready`（来源的广告想法不在或没准备好）
    5. `first_batch_running`
    6. `planning_in_progress`（最近一次起草调用排队、在跑或待核对）
    7. `ideas_full`（`count > 0`，照 Task 6.1 的算法）
    8. 价钱：BYOK 且有图要出（`images` 张数大于 0）而出图的服务商（`image_provider`）没有可用的密钥，是 `openai_key_required`（和首批的报价用同一个代码）；然后是起草不可用的原因（只在 BYOK 且 `count > 0` 时看）、`image_unit` 的 `model_unavailable` / `price_unavailable`、检查不可用的原因；
    9. 付费的检查（只在 BYOK）：
       - `authorize_paid`；
       - 最贵的一次调用过 `check_budget`：起草一次、出图一张一次，而检查是一次调用（页面一次把所有没检查的图交上去，按单价 × 检查张数记一次），所以取 起草（`count > 0` 时）、一张图、单价 × `checks` 张数（有的话）三者里最大的；
       - 总数过 `check_guardrail`。
       错误代码原样写进来。
  - 1–4 时 `claim_id` 是 None（4 时是赢的主张）、`ways_of_telling`、`steps` 是空列表；5 以后照常算出各步，`maximum_cost` 是 `"0"`。
  - 别的工作区的测试、不存在的编号是 404 `marketing_test_not_found`；自己的非梯子测试是 404 `marketing_ladder_not_found`（`ladder.ensure_ladder`）。只读，不写任何东西。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder_generation.py`，类 `GenerationQuoteTests(NextRoundFixtures, RevisionFixtures)`，夹具 `generation_quote(test_id, expect=200, **query)`；有 `c1` 赢的比主张轮，照 `test_marketing_ladder_rounds.py` 里比讲法那几条的做法）
  - `test_two_new_ways_and_the_second_pictures`（mock）：`count=2`：
    - `claim_id` 是赢的主张，`images_each == 2`；
    - `ways_of_telling` 列出这个主张原有的两种讲法，各 `images == 1`、`missing == 1`；
    - `steps` 依次是 `ways_of_telling` 1、`images` 6、`checks` 6；`maximum_cost == "0"`；`image_provider == "mock"`。
  - `test_the_byok_maximum_adds_up_each_call`（BYOK，照 `RevisionFixtures.finished("byok")` 的环境）：
    - `ways_of_telling.unit_maximum` 等于 `GET /marketing/capabilities` 的 `paid.maximum_cost`；
    - `images.unit_maximum` 等于 `maximum_unit_cost("openai", config.OPENAI_IMAGE_MODEL, "1K")`；
    - `checks.unit_maximum` 等于检查报价的单价；
    - `maximum_cost` 是三步之和。
  - `test_pictures_on_the_way_and_rejected_ones`：
    - 给原有讲法的组合再出一张（`make` 同一个草稿）：这种讲法 `images == 2`、`missing == 0`；
    - 打回其中一张：`images == 1`；
    - 一张在出（排队的 run item）：算一张。
  - `test_count_zero_only_fills`：`count=0`：`ways_of_telling` 步数量 0，`images` 只有要补的张数。
  - `test_why_it_is_not_available`：
    - 比主张没有赢家（区间重叠）是 `step_not_available`；
    - 评估之后又传了报表是 `round_not_evaluated`；
    - 先到这里以后是 `ladder_ended`；
    - 主张已有 7 种讲法、`count=2` 是 `ideas_full`；
    - 一次起草在跑是 `planning_in_progress`；
    - BYOK 没有出图价格是 `price_unavailable`；
    - 工作区预算不够总数、但够每一次的是 `budget_exceeded`（`check_guardrail`）。
    - 每条 `available` 都为假，`maximum_cost == "0"`。
  - `test_check_budget_is_unchanged`：`selection.check_budget` 对超过单次上限、超过工作区上限的金额，错误代码和参数跟以前一样。
  - `GenerationQuoteAccessTests`：
    - 另一个工作区读这个测试，和不存在的编号一样 404 `marketing_test_not_found`；
    - 自己的非梯子测试是 `marketing_ladder_not_found`；
    - `kind=elements` 是 422；`count=4` 是 422。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_generation.py -v`
  Expected: FAIL，收集时 `ImportError`（合同还没有）

- [ ] **Step 3: 实现**
  - `first_batch.py` 的几个函数改名（只有这个文件在用），行为不变；`selection.check_guardrail` 从 `check_budget` 拆出：预算记录、币种、工作区上限，`check_budget` 调它再加单次上限。
  - `ladder.IMAGES_PER_WAY = 2`；`ladder_generation.quote`；合同；路由：
    ```python
    @router.get("/{test_id}/ladder/generation-quote", operation_id="get_marketing_ladder_generation_quote",
                response_model=MarketingLadderGenerationQuote)
    ```
    查询参数照 L5 的 `Annotated[MarketingLadderGenerationAnswers, Query()]`。
  - 六步：
    1. 策略文件 `maxResponseBytes` 65536；
    2. `gateway.ts` 加 `getMarketingLadderGenerationQuote`；
    3. 计数 291 → 292，注释 ``// 291 -> 292: the ways-of-telling images' quote `get_marketing_ladder_generation_quote` (#317).``；
    4. `gateway.spec.ts` 一条（查询参数 `kind`、`count`）。

- [ ] **Step 4: 跑测试和整体检查**

  Run:
  - `python -m pytest tests/test_marketing_ladder_generation.py tests/test_marketing_first_batch.py tests/test_generation_selection*.py -q`（最后一个按实际的文件名）
  - `python scripts/generate_openapi.py --check`
  - `make web-verify`

  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder_generation.py
  git commit -m "一层一层往下测：比讲法出图的报价——新讲法、补齐每种 2 张和检查合起来的最高费用"
  ```

### Task 6.3：从报价走到比讲法的一轮（每种讲法 2 张）

**Files:** 测试 `tests/test_marketing_ladder_generation.py`；只在这些测试暴露问题时改生产代码。
**Interfaces:**
- 消费：Task 6.1、6.2 的全部；L5 的 `get_marketing_ladder_round_quote`、`start_marketing_ladder_round`；第 2 步的 `answer_checks`、`package_test`。
- 产出：夹具 `ExpressionsImages.make_expression_images(test_id, count=2, mode="mock") -> dict`，照 F4 会做的顺序走完一次（L7 的元素出图照这个写）：
  1. 读报价；
  2. 追加讲法（`count`、`executions=2`）并跑完；
  3. 在新的修订号上准备出图草稿；
  4. 按报价每个 `missing` 再出，新讲法每种出 2 张；
  5. 开检查并跑完；
  6. 核对、通过。

- [ ] **Step 1: 写失败的测试**（类 `ExpressionsRoundTests(GenerationQuoteTests)`）
  - `test_the_ways_of_telling_round_has_two_pictures_each`（mock）：
    - 走完一次以后，L5 比讲法的报价可用，4 组（2 种原有、2 种新的），每组 `asset_version_ids` 2 张；方案的 `limitations` 里没有一张图的那一条；
    - 开下一轮 201；冻结的轮次挂进 8 张图；
    - 再读出图的报价（`count=0`）：每种讲法 `missing == 0`，`images` 步数量 0。
  - `test_each_paid_call_is_reserved_on_its_own`（BYOK）：
    - 走完一次：起草 1 份预留，每张图 1 份（6 张就是 6 份），检查照它自己的报价；
    - 每份预留的上限之和不超过开头报价的 `maximum_cost`。
  - `test_a_way_of_telling_whose_picture_was_rejected_gets_two`：原有讲法的那张图被打回，报价这种讲法 `missing == 2`；补齐以后比讲法的报价里这一组 2 张。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_generation.py -k ExpressionsRound -v`
  Expected: FAIL（夹具 `make_expression_images` 还没有）；夹具写好以后，如果仍失败，按失败的原因修生产代码，并在报告里写明

- [ ] **Step 3: 写夹具；如有需要，修代码**

- [ ] **Step 4: 跑测试和整体检查**

  Run: `make verify PYTHON=… ALEMBIC=…`（全部）、`make web-verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add tests/test_marketing_ladder_generation.py app
  git commit -m "一层一层往下测：从出图报价走到比讲法的一轮，每种讲法两张图"
  ```

## L7：后端：比元素的版本

比讲法有了赢家以后，比元素之前要先出版本：赢的那种讲法不变，用户选一种元素（场景、人物、标题），一次写 2 个新版本，每个版本从原样的每张图各改一次，所以每组也是 2 张（设计 §5.7）。按钮上写“最多 $X”。这一块做三件事：追加入口多一种 `element_versions`；出图准备 `prepare_marketing_ideas_generation` 接受 `base_asset_version_ids`，拿原样的图作参考出版本的图；L6 的出图报价加 `kind=elements`。出图本身仍不新加命令：页面（F4）依次调用现有的付费接口，每次调用由 API 受理、各自预留。

**这一块定下的：**
1. **追加入口。** `IdeasAddition.kind` 多一种 `"element_versions"`。主张仍用 `angle_id`（E11 写的 `claim_id` 就是它），另加 `expression_id`、`element`（`"scene" | "person" | "headline"`）；`count` 1–3，页面用 2。**原样**是这种讲法在广告想法里的第一个组合：版本都追加在它后面，和 L6 补图用的组合相同。
2. **模型只写变的部分，不变的由服务端从原样逐字抄。**
   - 换场景、换人物：模型写 `value`（英文，换成什么）、`visual_brief`、`image_brief`、`checks`；`headline`、`body_copy` 从原样抄，所以一字不改是构造出来的，不靠检查。
   - 换标题：模型写 `value`（英文，这句新标题讲什么，作版本名）和 `headline`（广告语言的新标题）；`body_copy`、`visual_brief`、`image_brief`、`checks` 从原样抄。新标题照旧过事实规则（没有出处的说法拒收）。
   - 新组合的 `elements = {element: value}`，只有这一个键。L5 的 `element_items` 靠它认版本；只有一个键，换过场景的版本在比人物时不会被当成人物版本。`elements` 的值照旧是英文（`english_brief_matches`），所以标题版本的版本名是英文说明，新标题本身在 `headline`。
3. **版本的图拿原样的图作参考。** 用现有的原图修改：草稿的 `source_asset_version_id` 是一张原样图，出图时它是 reference image 1。一张原样图出一张：每个版本从原样的每张图各改一次。结果在资产上是那张原样图所在资产的新版本（素材库里排在原样图的版本历史里）；广告想法按出图意图里的组合认广告，所以它是版本组合的广告，`origin` 是 `generated`。
4. **每个（版本组合，原样图）一份草稿，存在新表 `marketing_element_drafts`**（迁移 `zzza321a1b2c3`）。现有的 `marketing_generation_links` 一个修订号、一个组合只能有一份草稿。不带 `base_asset_version_ids` 时，`prepare_marketing_ideas_generation` 一字不变。
5. **回应不加字段。** 带原样图准备时，`drafts` 按“广告想法里版本组合的顺序 × 请求里原样图的顺序”列出，同一个 `combination_id` 出现几次；每份草稿是哪张原样图，看生成草稿接口已有的 `source_asset_version_id`。
6. **比元素的出图报价**在 L6 的合同上加字段：`expression_id`、`element`、`base_asset_version_ids`、`versions`，起草这一步叫 `element_versions`。L6 的报价还没有页面用、也没上线，E13 本来就写了 `kind=expressions|elements`；比讲法的回应里这几项是空的。
7. **演示（mock）的局限。** mock 的图只由提示词决定，同一份版本草稿再提交一次，出来的图和上一张一模一样，会被复用成同一张图，不多出一张广告。真实出图没有这个问题。测试不在 mock 里补出被打回的版本图，只测报价说出缺的是哪张原样图的图。

**Files:**
- Create：
  - `migrations/versions/zzza321a1b2c3_marketing_element_drafts.py`；
  - `tests/test_marketing_element_versions.py`。
- Modify：
  - `app/marketing/ideas_contracts.py`：`IdeasAddition`、`IdeasCallAddition`、`PrepareIdeasGeneration`，新合同 `ElementVersion`、`HeadlineVersion`、`ElementVersionsAddition`、`HeadlineVersionsAddition`、`ElementVersionsResult`；
  - `app/marketing/ideas.py`：`start_addition`、`_addition_repair`、`added_ideas`、`example_addition`、`generation_drafts`、`pending_ads`，新函数 `element_prompt`、`element_selection_intent`；
  - `app/marketing/planner.py`：`addition_prompt`、`planner_addition_schema`；
  - `app/marketing/models.py`：`MarketingElementDraftRecord`；
  - `app/marketing/ideas_api.py`：准备出图把 `base_asset_version_ids` 传下去；
  - `app/generation/selection.py`：带原样图的草稿在预览时的出图意图；
  - `app/marketing/ladder_generation.py`、`app/marketing/ad_tests_contracts.py`：比元素的报价；
  - `deploy/postgres/domain-tenant-roles.sql`、`tests/test_postgres_rls.py`；
  - 两套文案；重新生成 OpenAPI 和网页的生成文件；网页按生成类型的需要补调用处。
- Test：`tests/test_marketing_ideas_revisions.py`（追加）、`tests/test_marketing_element_versions.py`（新建）、`tests/test_marketing_ladder_generation.py`（追加）。
- 一个迁移；接口数不变，仍是 292。

**Interfaces:**
- Consumes：
  - L6：`IdeasAddition.count`、`ideas.first_batch_running`、`ladder_generation.quote` 和它的 `unchecked`、`answer`，`first_batch.planning_maximum`、`image_choice`、`image_unit`、`check_unit`、`money`，`selection.check_guardrail`；夹具 `ExpressionsImages.make_expression_images`、`GenerationFixtures`。
  - L5：`ladder.latest`（`rows`、`row`、`read`、`current`、`view`）、`ladder.next_steps`、`ladder_rounds.winning_ways`、`frozen_images`、`element_items`、`present`；夹具 `NextRoundFixtures`（`started`、`today`、`play`、`elements_ladder`）。
  - 新开头：`ideas.ideas_intent`、`_current_intent`、`_prompt`、`assert_photos_usable`、`project_ads`、`intent_of`，`ideas_revisions._ad`、`_uploaded`，`feedback.REVISION` 的写法，`app.generation.image_inputs.source_image`，`product_references.for_ideas`、`REFERENCE_BRIEF`，`brand_kits.brief_lines(..., logo_supplied=False, logo_in_source=True)`。
- Produces（F4、Z 用这些名字）：
  - `IdeasAddition.kind` 加 `"element_versions"`；`IdeasAddition.expression_id: Identifier | None = None`、`element: Literal["scene", "person", "headline"] | None = None`；
  - 合同：
    - `ElementVersion(value, visual_brief, image_brief, checks)`；
    - `HeadlineVersion(value, headline)`；
    - `ElementVersionsAddition(versions: list[ElementVersion] 1–3)`、`HeadlineVersionsAddition(versions: list[HeadlineVersion] 1–3)`；
    - `ElementVersionsResult(combinations: list[CreativeCombination] 1–3)`；
  - `PrepareIdeasGeneration.base_asset_version_ids: list[str] | None = Field(default=None, max_length=4)`（None 或空列表都是不带原样图；写成 `| None = None`，生成的网页类型才是可选的）；
  - `ideas.generation_drafts(..., base_asset_version_ids=())`、`ideas.element_prompt(...)`、`ideas.element_selection_intent(session, ctx, project, link, draft) -> dict`、`ideas.pending_ads(session, ctx, row, *, with_source=False)`；
  - 表和模型 `marketing_element_drafts` / `MarketingElementDraftRecord`；
  - 报价：`MarketingLadderGenerationAnswers.kind` 加 `"elements"`、`element`；`MarketingLadderGenerationStep.step` 加 `"element_versions"`；新合同 `MarketingLadderElementVersionImages(combination_id, value, images, missing, missing_from)`；`MarketingLadderGenerationQuote` 加 `expression_id`、`element`、`base_asset_version_ids`、`versions`；
  - 夹具 `ElementVersionsImages.make_element_versions(test_id, element="scene", count=2, mode="mock") -> dict`。

### Task 7.1：追加元素版本（`element_versions`）

**Files:** 改 `app/marketing/ideas_contracts.py`、`ideas.py`、`planner.py`、两套文案；测试 `tests/test_marketing_ideas_revisions.py`；重新生成。
**Interfaces:**
- 产出：上面 `IdeasAddition` 的新字段和五个新合同；`IdeasCallAddition.kind` 加 `"element_versions"`。
- 规则：
  - 合同的校验器（`IdeasAddition.target` 一处）：
    - `element_versions` 要同时有 `angle_id`、`expression_id`、`element`；别的种类带了 `expression_id` 或 `element`，或者 `element_versions` 缺其中一个，是 422，字段错误类型 `ideas_addition_element`（`PydanticCustomError`）；
    - 追加主张、追加讲法原来的规则不变（`ideas_addition_target`）；
    - `count` 不是 1 只给 `expression` 和 `element_versions`，`executions` 不是 1 只给 `expression`，否则 `ideas_addition_count`。
  - `start_addition`（`element_versions`），依次：
    - `ideas_not_ready`；`first_batch_running`；
    - 主张不在是 404 `angle_not_found`；讲法不是这个主张的是 404 `expression_not_found`；
    - `len(doc.combinations) + count > MAX_COMBINATIONS` 是 409 `ideas_full`；
    - 然后和今天一样（报价 hash、输入大小、`service.advance`、`service.admit_call`：一次起草调用、一份预留）。
    - 冻结的 `addition` 是 `{kind, angle_id, expression_id, element, combination_id（原样）, count, note, guiding_answers}`；新种类总是带 `count`。
  - `_addition_repair` 按 `(kind, angle_id, expression_id, element)` 找上一次被拒的追加；别的种类后两个都是 None，匹配和今天一样。
  - `addition_prompt` 的 `element_versions` 一支用自己的一段说明（今天那段“组合引用这次追加的角度和表达……”对它不适用），写明：原样组合的 id、换哪一种元素、写几个版本；`value` 用英文；几个版本的 `value` 彼此不同，也不同于原样的 `elements[element]`（有的话）。
    - 换场景、换人物：`visual_brief`、`image_brief` 照原样写，只改这个元素。
    - 换标题：每句新标题用广告语言，只说这个主张和 understanding 里有的事实，彼此不同，也不同于原样的标题。
    - 别的种类的提示词一字不变（L6 的 `test_one_way_is_asked_exactly_as_before` 不改、照样通过）。
  - `planner_addition_schema("element_versions", count, element)`：`element == "headline"` 是 `HeadlineVersionsAddition` 的 schema，否则 `ElementVersionsAddition` 的。
  - `added_ideas`（`element_versions`）：
    - 按 `element` 校验成两种合同之一，校验错误照今天记成 `planner_output_invalid`；
    - 版本数不等于 `count`：`ideas_addition_count_mismatch`，字段 `versions`；
    - `value` 归一化（不分大小写、合并空白）以后彼此相同，或者等于原样的 `elements.get(element)`：`element_versions_not_distinct`，字段 `versions.{i}.value`；新标题同样比较，字段 `versions.{i}.headline`；
    - 新标题不是广告语言的文字：`copy_language_mismatch`，字段 `versions.{i}.headline`；
    - 拼出每个新组合（`angle_id`、`expression_id` 是原样的，`elements = {element: value}`，其余照第 2 条），不过 `english_brief_matches` 是 `image_brief_language_mismatch`，字段 `versions.{i}`；
    - `_refuse_unsourced` 查每个新组合说的话（`_said_by_combination(combo, f"versions.{i}")`）；
    - id 用 `_fresh(f"c{stem}_", used)`，追加到 `combinations` 末尾，`Ideas.model_validate` 不过是 `ideas_full`；
    - 返回 `ElementVersionsResult(combinations=新组合)`。
  - 演示的 `example_addition`（`element_versions`）：
    - `value` 取每种元素固定的英文列表的前 `count` 个，和原样的值不同；
    - 换标题：新标题是原样标题后面加版本号（保持广告语言的文字）；
    - 换场景、换人物：`visual_brief` 是原样的加一句英文“只把这个元素换成 value”，`image_brief`、`checks` 抄原样。
  - `IdeasCallAddition.kind` 加 `"element_versions"`：读广告想法时，这次调用照常显示是哪种追加、哪个主张。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ideas_revisions.py` 新类 `ElementVersionsTests(RevisionFixtures)`；原样用 `a1` 的第一种讲法和它的组合 `c1_1`）
  - `test_two_scene_versions_keep_the_words`（mock）：
    - 追加 `element_versions`、`scene`、`count=2`：202，一次起草调用；
    - 做完以后多 2 个组合：`angle_id`、`expression_id` 是原样的；`elements` 正好是 `{"scene": …}` 一个键；`headline`、`body_copy` 和原样逐字相同；两个 `value` 不同；
    - 已有的广告状态和内容不变；修订号加 2。
  - `test_two_headline_versions_change_only_the_headline`：`headline`、`count=2`：
    - 新标题彼此不同，也不同于原样，是广告语言的文字；
    - `body_copy`、`visual_brief`、`image_brief`、`checks` 和原样相同；`elements == {"headline": value}`。
  - `test_a_headline_version_with_an_unsourced_claim_is_refused`：`patch("app.marketing.ideas.example_addition")` 让一句新标题用到 understanding 里没有出处的说法：调用失败，`planner_output_invalid`，`validation_errors[0]` 的 `type` 是 `unsourced_claim_used`，`loc == ["versions", "0", "headline"]`；广告想法没变。
  - `test_versions_that_repeat_a_value_are_refused`：两个版本同一个 `value`：`element_versions_not_distinct`，`loc == ["versions", "1", "value"]`。
  - `test_a_draft_with_the_wrong_number_of_versions_is_refused`：要 2 个、写 1 个：`ideas_addition_count_mismatch`。
  - `test_the_prompt_names_the_original_and_the_element`：`scene`、`count=2` 的提示词写出原样组合的 id、场景和 2 个；schema 没有 `headline`。`headline` 的 schema 有 `headline`，没有 `visual_brief`。
  - `test_element_versions_need_their_targets`：
    - 缺 `expression_id` 或 `element`、追加主张带 `element`、追加讲法带 `element`，都是 422 `ideas_addition_element`；
    - `element_versions` 带 `executions=2` 是 422 `ideas_addition_count`；`count=4`、`element="promo"` 是 422；
    - 不是这个主张的讲法是 404 `expression_not_found`；
    - 组合已有 29 个时 `count=2` 是 409 `ideas_full`；
    - 每条都没有起草调用。
  - `test_versions_are_quoted_and_reserved_once`（BYOK，照 L6 的 `test_two_ways_are_quoted_and_reserved_once`）：一份预留，上限是 `paid.maximum_cost`。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ideas_revisions.py -k ElementVersions -v`
  Expected: FAIL；新种类是 422（`literal_error`）

- [ ] **Step 3: 实现**
  - 合同、`start_addition`、`_addition_repair`、`added_ideas`、`addition_prompt`、`planner_addition_schema`、`example_addition`，照上面的规则。
  - 两套文案加 `error-ideas_addition_element`、`error-expression_not_found`、`error-element_versions_not_distinct`。
  - 重新生成 OpenAPI 和网页的生成文件。生成的请求类型如果把新字段变成必填，在网页的调用处明写 `null`（和 L6 明写 `count: 1, executions: 1` 一样），不用类型断言。

- [ ] **Step 4: 跑测试**

  Run:
  - `python -m pytest tests/test_marketing_ideas_revisions.py tests/test_marketing_expression_distinctness.py tests/test_marketing_ideas_planning.py -q`
  - `python scripts/generate_openapi.py --check`
  - `make web-verify`

  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ideas_revisions.py
  git commit -m "一层一层往下测：追加元素版本——只换场景、人物或标题，不变的从原样抄"
  ```

### Task 7.2：拿原样的图出版本的图（`base_asset_version_ids`）

**Files:** 新建迁移 `zzza321a1b2c3_marketing_element_drafts.py`、`tests/test_marketing_element_versions.py`；改 `app/marketing/models.py`、`ideas_contracts.py`、`ideas.py`、`ideas_api.py`、`app/generation/selection.py`、`deploy/postgres/domain-tenant-roles.sql`、`tests/test_postgres_rls.py`、两套文案；重新生成。
**Interfaces:**
- 产出：表 `marketing_element_drafts`、`PrepareIdeasGeneration.base_asset_version_ids`、`ideas.generation_drafts(..., base_asset_version_ids=())`、`element_prompt`、`element_selection_intent`。
- 规则：
  - **表**（照 `zzz320a1b2c3` 的写法：RLS、`tenant_isolation`、三种角色授权）：
    - 列：`id`、`workspace_id`、`project_id`、`plan_revision`、`combination_id`、`base_asset_version_id`、`draft_id`、`created_at`；
    - 唯一约束 `uq_marketing_element_draft (workspace_id, project_id, plan_revision, combination_id, base_asset_version_id)`；
    - 外键照 `marketing_generation_links`：项目、草稿，都是 RESTRICT。
  - **合同**：`base_asset_version_ids` 可空，每个 1–64 个字符，最多 4 个；有重复是 422 `ideas_bases_invalid`。
  - **`generation_drafts`**：
    - 不带原样图：一字不变，不写新表。
    - 带原样图，在今天的前置检查和模型检查之后：
      1. 每张原样图都要是这些广告想法的广告，否则 404 `ad_not_found`；
      2. 上传的图是 409 `external_creative_not_regenerable`；
      3. 出图方式和这次的供应商对不上（mock 对 mock，其余对 BYOK）是 `feedback_provider_invalid`；
      4. 几张原样图要是同一个组合、这个组合还在广告想法里，否则 409 `ideas_bases_invalid`；
      5. 每张都过 `source_image`（`edit_source_unavailable`）。
    - 版本组合：原样组合的主张和讲法下，别的组合，按广告想法里的顺序；一个都没有是 409 `element_versions_missing`。
    - 每个版本组合 × 每张原样图（请求里的顺序）：
      - 新表里已有这一份：和今天的出图链接一样处理——别的设置是 `ideas_drafts_already_prepared`；模型已下线就改草稿，并记 `marketing.ideas_draft_model_replaced`，带上 `base_asset_version_id`；
      - 没有就新建草稿：
        - `regeneration_intent="edit_prompt"`、`source_asset_version_id=原样图`、`source_recipe_identity=原样图的 recipe_hash`；
        - 选择器：`prompt`（`element_prompt`）、`prompt_policy = ELEMENT_PROMPT_POLICY = "ideas-element-version-v1"`、`marketing_intent = ideas_intent(row, 版本组合)`、`product_references = for_ideas(...)`、`reference_actor_id`；
        - 不带 `brand_logo`（原样图已经有标志）；
        - 写一行新表。
    - 返回的顺序照第 5 条决定。
  - **`element_prompt(combo, intent, kit, *, references)`**：
    - 开头一段 `ELEMENT_REVISION[element]`（`element` 是版本组合 `elements` 唯一的键），三种的意思：
      - 场景：改原图（reference image 1），只把场景（背景）换成 Elements 里写的；产品、人物、版式、标题和正文照原样。
      - 人物：只把人物换成 Elements 里写的；产品、场景、版式、标题和正文照原样。
      - 标题：只把标题文字换成下面的标题；画面、版式和正文照原样。
    - 然后是 `service.image_brief(combo, intent, brand=brief_lines(kit, logo_supplied=False, logo_in_source=True), only_copy_text=True)`，有产品照片时再加 `REFERENCE_BRIEF`；
    - 超过 `MAX_PROMPT_LENGTH` 是 `ad_brief_too_long`。
  - **预览**（`selection.py`）：草稿没有出图链接时查新表。找到、项目是 `ads_first`，就用 `ideas.element_selection_intent`，依次检查：
    - 产品相同、`draft.source_asset_version_id == 这一行的原样图`、存的意图的组合 id 是这一行的组合，否则 `ideas_changed`；
    - 内容仍和广告想法相同（`_current_intent`）；
    - 原样图仍是这些广告想法的广告，否则 `ideas_changed`；
    - 提示词等于 `element_prompt` 写出来的，否则 `ideas_prompt_changed`；
    - 照片可用（`assert_photos_usable`）。
    - 返回当前的意图。之后的提交、执行沿用今天的检查（`check_intent`、原图的 `check_source`）。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_element_versions.py`，类 `ElementDraftTests(RevisionFixtures)`；夹具：`with_versions(project, element, count=2)` 追加版本并跑完；`bases(project)` 给原样组合出两张图——出一张，再原样出一张）
  - `test_no_bases_prepares_exactly_as_before`：不带原样图准备，草稿列表和今天一样，新表没有行。
  - `test_one_draft_per_version_and_original_picture`：
    - 2 个场景版本、原样图 `[b1, b2]`：4 份草稿，顺序是 (v1, b1)、(v1, b2)、(v2, b1)、(v2, b2)；
    - 每份草稿的 `source_asset_version_id` 是它的原样图，`regeneration_intent == "edit_prompt"`；
    - 提示词以场景那段开头，含版本的 `elements`；
    - 再准备一次得到同样的草稿。
  - `test_a_version_picture_is_an_ad_of_the_version`（mock）：
    - 提交 (v1, b1) 并跑完：多一张广告，`combination_id == v1`（不是原样组合），`origin == "generated"`；
    - 它的出图意图里的标题和正文与原样相同；
    - 配方冻结的 `source_image.asset_version_id == b1`。
  - `test_a_headline_version_is_checked_against_its_headline`：标题版本的图开检查，检查调用的输入里这张图的标题是新标题，不是原样的。
  - `test_bases_must_be_pictures_of_one_way`：
    - 不是广告的编号、另一个工作区的图：404 `ad_not_found`；
    - 两个组合的图：409 `ideas_bases_invalid`；重复：422 `ideas_bases_invalid`；
    - 还没有版本：409 `element_versions_missing`；
    - 上传的图：409 `external_creative_not_regenerable`；
    - mock 的图配 `openai`：`feedback_provider_invalid`；
    - 每条新表都没有行。
  - `test_other_settings_are_refused_like_any_draft`：同一修订号换模型准备，是 409 `ideas_drafts_already_prepared`。
  - `test_a_changed_prompt_is_refused_at_preview`：改过草稿的提示词再预览，是 `ideas_prompt_changed`。
  - `test_another_workspace_cannot_prepare_on_these_pictures`：另一个工作区用这些编号准备自己的广告想法，404，不写任何东西。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_element_versions.py -v`
  Expected: FAIL；`base_asset_version_ids` 是 422 `extra_forbidden`

- [ ] **Step 3: 实现**
  - 迁移、模型、RLS 和角色（`deploy/postgres/domain-tenant-roles.sql`），在 `tests/test_postgres_rls.py` 里登记新表。
  - 合同、`generation_drafts`、`element_prompt`、`element_selection_intent`、`selection.py`、`ideas_api.py`。
  - 两套文案加 `error-ideas_bases_invalid`、`error-element_versions_missing`（其余代码已有文案；文案测试会指出缺的）。
  - 重新生成；网页调用处照 Task 7.1 的做法补。

- [ ] **Step 4: 跑测试**

  Run:
  - `python -m pytest tests/test_marketing_element_versions.py tests/test_marketing_ideas_generation*.py tests/test_marketing_ideas_revisions.py tests/test_postgres_rls.py -q`（按实际的文件名）
  - `python scripts/generate_openapi.py --check`
  - `alembic upgrade head` 之后 `alembic check`
  - `make web-verify`

  Expected: PASS；退出码 0；`No new upgrade operations detected`

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts deploy migrations web tests
  git commit -m "一层一层往下测：拿原样的图出版本的图，每个版本每张原样图一份草稿"
  ```

### Task 7.3：比元素出图的报价（`kind=elements`）

**Files:** 改 `app/marketing/ladder_generation.py`、`ad_tests_contracts.py`、`ideas.py`（`pending_ads`）；重新生成；`web/__tests__/domain-client/gateway.spec.ts` 那一条带上 `element`。测试 `tests/test_marketing_ladder_generation.py`。
**Interfaces:**
- 产出：
  - `MarketingLadderGenerationAnswers.kind: Literal["expressions", "elements"]`、`element: LadderElement | None = None`：比元素必须选、别的不能选，否则 422 `ladder_element_invalid`（L5 已有的类型和文案）；
  - `MarketingLadderGenerationStep.step` 加 `"element_versions"`；
  - `MarketingLadderElementVersionImages`：`combination_id`、`value`、`images: int`、`missing: int`、`missing_from: list[str]`；
  - `MarketingLadderGenerationQuote` 加 `expression_id: str | None = None`、`element: LadderElement | None = None`、`base_asset_version_ids: list[str] = []`、`versions: list[MarketingLadderElementVersionImages] = []`；
  - `ideas.pending_ads(..., with_source=True)`：排队、在跑的每一项多一个 `source_asset_version_id`（配方的 `selection.source_image.asset_version_id`，没有就是 None）；默认的输出不变。
- 规则（`kind == "elements"`）：
  - 1–3 和 L6 相同，第 3 条看的是 `"elements"` 在不在 `next_steps` 里。
  - **原样**：
    - `ladder_rounds.winning_ways(session, ctx, now.rows)` 赢的那一组，按它冻结时的组合，取那一轮挂进去的图（`frozen_images`），还在广告想法里的，顺序照冻结；
    - `claim_id`、`expression_id` 是这一组第一个组合在那一轮冻结方案里的主张和讲法；
    - `base_asset_version_ids` 就是这几张图；`images_each = len(base_asset_version_ids)`。
  - **4 `ideas_not_ready`**：广告想法不在或没准备好、这个主张或讲法已不在、或者一张原样图都不在。
  - 5 `first_batch_running`、6 `planning_in_progress` 照 L6。
  - **7 `ideas_full`**：`count > 0` 而且 `len(doc.combinations) + count > MAX_COMBINATIONS`。
  - **然后 `external_creative_not_regenerable`**：原样图里有上传的图。
  - **`versions`**：
    - 范围：这个主张和讲法下、不是原样组合、`elements` 里有这个元素的组合，按广告想法里的顺序（和 L5 `element_items` 认版本的规则相同）；
    - `value`：它的 `elements[element]`；
    - `images`：算得上的图，照 L6 `way_images` 的口径——这个投放方式下的广告、不要重出、没被打回，加上排队或在跑的；
    - `missing_from`：没有一张算得上的图是由它出的原样图。已出的图看配方的 `source_image`，在出的看 `pending_ads(..., with_source=True)`；
    - `missing = len(missing_from)`。
  - **三步，总是三条**：
    - `element_versions`：`count > 0` 时 1 次，单价 `planning_maximum`；
    - `images`：`count × len(base_asset_version_ids) + Σ missing` 张，单价 `image_unit(image_choice(mode))`；
    - `checks`：张数照 L6，是要出的图加上 `unchecked`。
  - 价钱和付费检查照 L6，第 8 条起的顺序不变。
  - 1–4 时 `versions`、`steps` 是空列表，`base_asset_version_ids` 是空列表（4 时能找到几张就列几张）。
  - `kind == "expressions"`：和 L6 一样，新加的四项是 None 或空列表。

- [ ] **Step 1: 写失败的测试**（`tests/test_marketing_ladder_generation.py` 新类 `ElementsQuoteTests(GenerationFixtures, …)`；比讲法有赢家的梯子用 L5 的夹具，照 `test_marketing_ladder_rounds.py` 里比元素那几条的做法）
  - `test_two_scene_versions_of_the_winning_way`（mock，`element=scene`，`count=2`）：
    - `claim_id`、`expression_id` 是赢的那种讲法；`base_asset_version_ids` 是赢的那一组冻结的图；`images_each == 2`；
    - `versions == []`；`steps` 依次是 `element_versions` 1、`images` 4、`checks` 4 加上没检查过的图；`maximum_cost == "0"`。
  - `test_versions_and_the_pictures_they_lack`：
    - 追加 2 个场景版本，只提交 (v1, b1)：v1 是 `images == 1`、`missing_from == [b2]`；v2 是 `images == 0`、`missing_from == [b1, b2]`；
    - `count=0` 时 `images` 步是 3 张；
    - 人物版本不在 `element=scene` 的列表里。
  - `test_why_elements_are_not_available`：
    - 比讲法没有赢家，或者最近一轮是比主张：`step_not_available`；
    - 先到这里以后：`ladder_ended`；
    - 组合已满：`ideas_full`；
    - BYOK 没有出图价格：`price_unavailable`；
    - 每条 `available` 都为假，`maximum_cost == "0"`。
  - `test_the_byok_maximum_adds_up_each_call`（比元素）：单价和总数照 L6 那一条。
  - `test_elements_need_an_element`：
    - `kind=elements` 不带 `element`、`kind=expressions` 带 `element`：422 `ladder_element_invalid`；
    - `element=promo`：422；
    - L6 的 `GenerationQuoteAccessTests` 里“`kind=elements` 是 422”那一条，改成这几条。
  - L6 比讲法的各条照样通过（回应里新加的四项是空的）。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_ladder_generation.py -k ElementsQuote -v`
  Expected: FAIL；`kind=elements` 是 422

- [ ] **Step 3: 实现**：合同、`pending_ads(..., with_source=True)`、`ladder_generation.quote` 的比元素一支（共用 L6 的前几条和价钱的部分）；重新生成；`gateway.spec.ts` 那一条带上 `element`。

- [ ] **Step 4: 跑测试**

  Run:
  - `python -m pytest tests/test_marketing_ladder_generation.py tests/test_marketing_ladder_rounds.py -q`
  - `python scripts/generate_openapi.py --check`
  - `make web-verify`

  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add app contracts web tests/test_marketing_ladder_generation.py
  git commit -m "一层一层往下测：比元素出图的报价——新版本、每个版本缺哪张原样图的图和检查"
  ```

### Task 7.4：从报价走到比元素的一轮

**Files:** 测试 `tests/test_marketing_element_versions.py`；只在这些测试暴露问题时改生产代码。
**Interfaces:**
- 消费：Task 7.1–7.3 的全部；L5 的 `get_marketing_ladder_round_quote`、`start_marketing_ladder_round`、评估；第 2 步的 `answer_checks`、`package_test`。
- 产出：夹具 `ElementVersionsImages.make_element_versions(test_id, element="scene", count=2, mode="mock") -> dict`，照 F4 会做的顺序走完一次：
  1. 读比元素的报价；
  2. 追加版本并跑完；
  3. 在新的修订号上带原样图准备草稿；
  4. 照报价每个版本的 `missing_from`，提交对应的草稿；
  5. 开检查并跑完；
  6. 核对、通过。

- [ ] **Step 1: 写失败的测试**（类 `ElementsRoundTests(ElementVersionsImages)`；比讲法有赢家的梯子照 Task 7.3）
  - `test_the_elements_round_compares_the_original_and_two_versions`（mock，场景）：
    - 走完一次以后，L5 比元素的报价可用，3 组（原样、2 个版本），每组 2 张；
    - 版本组的组合编号和原样不同，彼此也不同；
    - 开下一轮 201，冻结的轮次挂进 6 张图；
    - 照 L5 的做法传订单报表、评估：评估的 `results` 里原样和两个版本各是一组，组的编号各不相同，梯子读到 3 组。
  - `test_a_headline_versions_ad_package_carries_its_headline`：
    - 标题版本走完、开出比元素的一轮、生成广告包；
    - 每个版本的广告在广告包里的标题是它的新标题，原样的广告是原样的标题，正文都是原样的。
  - `test_each_paid_call_is_reserved_on_its_own`（BYOK）：
    - 走完一次：起草 1 份预留，每张图 1 份（2 个版本 × 2 张原样图就是 4 份），检查照它自己的报价；
    - 每份预留的上限之和不超过开头报价的 `maximum_cost`。
  - `test_after_the_pictures_nothing_is_missing`：再读报价（`count=0`）：每个版本 `missing == 0`、`missing_from == []`，`images` 步数量 0。

- [ ] **Step 2: 跑测试，确认失败**

  Run: `python -m pytest tests/test_marketing_element_versions.py -k ElementsRound -v`
  Expected: FAIL（夹具 `make_element_versions` 还没有）；夹具写好以后仍失败的，按失败的原因修生产代码，并在报告里写明

- [ ] **Step 3: 写夹具；如有需要，修代码**

- [ ] **Step 4: 跑测试和整体检查**

  Run: `make verify PYTHON=… ALEMBIC=…`（全部）、`make web-verify`
  Expected: PASS；退出码 0

- [ ] **Step 5: 提交**

  ```bash
  git add tests/test_marketing_element_versions.py app
  git commit -m "一层一层往下测：从出图报价走到比元素的一轮，版本和原样分得开"
  ```

## F1：前端：广告想法页的质检

开关 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` 打开时，广告想法页每张图下面是“通过 / 打回”，不再是“留下这张”。打回要选原因，可以再写一句；默认“打回并重出”，按钮上写最高费用，也可以“只打回，不重出”。底部栏和“下载前核对”按通过质检的图来。开关关掉时，页面和今天一字不差（设计 §5.2、§5.11）。后端已有（L1）：`list_marketing_ideas_qc`、`record_marketing_ad_qc`，网关方法 `gateway.listMarketingIdeasQc`、`gateway.recordMarketingAdQc` 和生成的类型都在，这一块不改后端、不重新生成。

**这一块定下的：**
1. **开关。** `env.testLadderEnabled = process.env.NEXT_PUBLIC_MARKETAI_TEST_LADDER === 'true'`，写在 `adsFirstEnabled` 旁边。构建参数照 `NEXT_PUBLIC_MARKETAI_ADS_FIRST` 接到 `deploy/docker/Dockerfile.web`、`deploy/railway/Dockerfile.web`、`deploy/vps/compose.yml`（`web.build.args`）和 `deploy/railway/env/web.env.contract`。广告想法页只在新开头打开时存在，所以页面只看 `testLadderEnabled`。上线说明（开、关、回滚）留给 Z。
2. **质检的数据单独一个 SWR 键。** `record_marketing_ad_qc` 回的是 `IdeasQc`，不是广告想法，所以质检状态由新 hook `useIdeasQc` 管：键 `['marketing-ideas-qc', workspaceId, projectId]`，开关关掉时键是 `null`（不发请求，现有测试的 `mockGateway` 不用改）。`detail.ads` 的编号集合变了（重出、追加、上传带来新图）就再取一次；取回来之前，`IdeasQc` 里没有的编号当作 `unchecked`。
3. **记质检照“留下”的写法**（`useIdeasProject.setKept`，#285）：乐观显示；一张一张按顺序发；幂等编号按（项目、图、请求体）保留到有回答为止，重试就重放；失败时撤回乐观的标记，报错（`QcFailed`，有 `problem` 或“没回答”）。通过的请求体是 `{decision: 'passed', reasons: [], note: ''}`。
4. **计数在页面上算，和后端 `qc_dict` 的定义一样：** 通过 N = `detail.ads` 里当前是 `passed` 的；没看 K = 当前是 `unchecked` 的；将比的主张 M = 通过的图的 `angle_id` 去重。用合并后的状态算，所以点下去数字马上变。
5. **卡片。** `AdCard` 多一个可选的 `qc` 参数：有它时显示“通过”“打回”两个按钮，不显示“留下这张”；没有它时和今天一样。通过的图“通过”按钮是按下的样子、写“已通过”；打回的图“打回”写“已打回”，下面一行列出打回的原因。被自动检查拦下的图（`status === 'needs_redo'`）“通过”不能点，旁边写为什么；服务端的 `ad_needs_redo` 仍照常报错。点“打回”（不论现在是什么状态）进入打回的画面；对打回的图点“通过”就是改主意，记一条通过。“改这张广告”（`EditAd`）里的“留下”按钮换成同样的两个按钮，版本列表里的“已留下”换成质检状态。两处共用新组件 `QcButtons`。
6. **打回的画面**（新组件 `QcReject`，页面多一种画面 `{kind: 'reject', assetVersionId, from: 'ideas' | 'check'}`，返回到 `from`）：图、五个原因（可以多选，至少选一个）、一句话（最多 500 字；选了“其他”必须写）、两个动作：
   - **打回并重出：** 第一次点只问价（准备草稿、冻结预览，都不花钱），按钮变成“打回并重出 · 最多 $X”；再点一次时，**先记打回，记下了才提交重出**。记打回失败就不提交，报错，按钮还在；记下了但重出没成功，这张已经是“打回”，报重出的错，用户可以再点，或到“改这张广告”里重出。问过价以后再改原因或那句话，价钱作废，要重新问。
   - **只打回：** 记一条打回，回到 `from`。
   - **不能重出时只给“只打回”**，并写一句为什么：上传的图、出图设置不可用（`image.settings` 为空）、引用的事实已删、广告想法改过（和 `EditAd` 的 `canCorrect` 同一个判断）。
   - **重出的意见**（`prepare_marketing_ideas_feedback` 的 `note`）= 选中原因的固定英文说明（按原因顺序）+ 用户那一句，空格隔开。界面上的原因文案是两套语言，交给出图模型的说明是固定英文（和 `EditAd` 的 `QUICK_NOTES` 一样）。最新检查里没被接受的发现由服务端自己加。质检记录的 `note` 只存用户那一句。
   - 为了“先记打回再提交”，`usePaidImage` 加一个可选的第三个参数 `beforeConfirm: () => Promise<boolean>`：确认时先跑它，返回 `false` 就不提交、停在问过价的状态。现有调用不传，行为不变。
7. **底部栏**（开关打开时）：
   - 一句“N 张通过质检，将比 M 个主张”；有没看的图时再加“还有 K 张没看”；一张都没通过时换成提示。
   - “下载图片”在 N 为 0 时不能点，点了进“下载前核对”。
   - “拿去测试”先不显示：比主张的开始页由 F2 做，现在的“拿去测试”是第 2 步按“留下”的流程，开关打开时不该进去。生产上开关是关的，所以没有人会少一个入口。
8. **下载前核对**按通过的图来：`checkSheet(detail, passedIds?)` 多一个可选参数，带了就用它代替 `item.kept`；不带和今天一样。开关打开时，开头一句、“这些还不能下载”“没下载的”几句换成“通过质检的”说法；每张图下的“不要这张了”换成“打回”，进入打回的画面，返回核对。下载仍只发可导出的、通过的图（服务端照旧把关）。
9. **不在这一块：** 产品主页的“已留下、没测试”摘要、主张卡片上的轮次标签（F3）、梯子的开始页（F2）。其他提到“留下”的提示（改文案、删主张时的“已留下”提醒）只在有留下的图时出现，开关打开后不再有新的留下，保持不动。

**Files:**
- Create：
  - `web/lib/ideas/qc.ts`：`QC_REASONS`、`QcReason`、`QcState`、`QcMark`、`qcStates`、`qcCounts`、`passedIds`、`redoNote`；
  - `web/hooks/ideas/useIdeasQc.ts`；
  - `web/components/ideas/QcButtons.tsx`、`web/components/ideas/QcReject.tsx`；
  - 测试：`web/__tests__/components/ideas/qc-model.spec.ts`、`web/__tests__/hooks/ideas/use-ideas-qc.spec.tsx`、`web/__tests__/components/ideas/qc-reject.spec.tsx`、`web/__tests__/locales/qc-reasons.spec.ts`。
- Modify：
  - `web/lib/env.ts`；
  - `web/components/ideas/AdCard.tsx`、`EditAd.tsx`、`IdeasPage.tsx`、`CheckSheet.tsx`；
  - `web/lib/ideas/check-sheet.ts`；
  - `web/hooks/ideas/usePaidImage.ts`；
  - `web/locales/en/ideas.json`、`web/locales/zh-CN/ideas.json`；
  - `deploy/docker/Dockerfile.web`、`deploy/railway/Dockerfile.web`、`deploy/vps/compose.yml`、`deploy/railway/env/web.env.contract`（有测试钉住这几处时一起改）；
  - 测试：`web/__tests__/components/ideas/ideas-page.spec.tsx`、`edit-ad.spec.tsx`、`check-sheet.spec.tsx`、`check-sheet-model.spec.ts`、`fixtures.ts`。
- 没有迁移；接口数不变（292）；不重新生成。

**Interfaces:**
- Consumes：
  - L1：`gateway.listMarketingIdeasQc({workspaceSlug, projectId})`、`gateway.recordMarketingAdQc({workspaceSlug, actionInstanceId, projectId, assetVersionId, body})`，类型 `IdeasQc`、`IdeasQcAd`、`RecordAdQc`；错误码 `ad_not_found`、`ad_needs_redo`、`qc_reasons_required`、`qc_reason_unknown`、`qc_note_too_long`、`qc_note_required` 的文案已在 `common.json`。
  - 新开头：`useIdeasProject`（`setKept` 的排队写法）、`ideasView`、`fromUpload`、`removedFactsOf`、`useIdeasCommands`（`prepareFeedback`、`quoteDraft`、`submitPreview`、`previewCost`）、`usePaidImage`、`PaidImageAction`、`KEEP_PROBLEM_COPY`、`errorMessage`。
- Produces（F2、F3 用这些名字）：
  - `env.testLadderEnabled`；
  - `QC_REASONS = ['product_wrong', 'unsupported_claim', 'text_wrong', 'unusable', 'other'] as const`；`QcState = 'unchecked' | 'passed' | 'rejected'`；`QcMark = {state, reasons, note}`；
  - `qcStates(detail, qc, pending) -> Map<string, QcMark>`；`qcCounts(detail, states) -> {passed, unchecked, claims}`；`passedIds(detail, states) -> Set<string>`；`redoNote(reasons, sentence) -> string`；
  - `useIdeasQc(projectId, detail, enabled) -> {states, counts, passed, isLoading, failed, record(assetVersionId, body)}`，`record` 失败时抛 `QcFailed`；
  - `checkSheet(detail, passedIds?)`；
  - `usePaidImage(commands, onStarted?, beforeConfirm?)`。

**文案**（两套，键一一对应；中文照设计，英文是这里定的）：

| 用途 | 中文 | English |
| --- | --- | --- |
| 通过 / 已通过 | 通过 / 已通过 | Pass / Passed |
| 打回 / 已打回 | 打回 / 已打回 | Reject / Rejected |
| 不能通过的原因 | 自动检查拦下了这张，重出以后才能通过。 | The automatic check stopped this one; redo it before you pass it. |
| 原因 `product_wrong` | 产品画错了（形状、接口、颜色和实物不一样） | The product is drawn wrong (shape, ports or colour differ from the real one) |
| 原因 `unsupported_claim` | 图上有资料里没有的说法 | The image says something your facts don't back up |
| 原因 `text_wrong` | 图上的字有错，或者和文案对不上 | The text on the image is wrong or doesn't match the copy |
| 原因 `unusable` | 明显没法用（很丑、残缺、看不清） | Clearly unusable (ugly, broken or unclear) |
| 原因 `other` | 其他 | Other |
| 打回画面的标题 | 打回这张 | Reject this one |
| 原因的提问 | 为什么打回？可以多选。 | Why are you rejecting it? Pick all that apply. |
| 那一句话 | 再写一句（可以不写） | Add a sentence (optional) |
| 那一句话的说明 | 重出时这句话也会交给出图模型，用英文或广告的语言写。 | If you redo it, this sentence also goes to the image model, so write it in English or the ad's language. |
| 选了“其他”没写 | 选了“其他”，请写一句原因。 | You chose Other: say why in a sentence. |
| 打回并重出 | 打回并重出 | Reject and redo |
| 带最高费用 | 打回并重出 · 最多 {{cost}} | Reject and redo · up to {{cost}} |
| 只打回 | 只打回，不重出 | Reject only, don't redo |
| 不能重出：上传的图 | 这是你上传的图，不能在这里重出，可以只打回。 | This is an image you uploaded, so it can't be redone here; you can reject it only. |
| 不能重出：没有出图模型 | 还没有设置出图模型，不能在这里重出，可以只打回。 | No image model is set up, so it can't be redone here; you can reject it only. |
| 不能重出：事实已删或主张改过 | 它引用的事实已经删掉，或者主张改过，不能在这里重出，可以只打回。 | A fact it cites was removed or the claims changed, so it can't be redone here; you can reject it only. |
| 打回画面的返回（从核对来） | ← 回到下载前核对 | ← Back to the check before downloading |
| 打回画面的返回（从“改这张广告”来） | ← 回到这张广告 | ← Back to this ad |
| 底部栏：通过的 | {{count}} 张通过质检 | {{count}} passed review |
| 底部栏：将比的主张 | 将比 {{count}} 个主张 | comparing {{count}} claims（`_one`：comparing 1 claim） |
| 底部栏：没看的 | 还有 {{count}} 张没看 | {{count}} not reviewed yet |
| 底部栏：一张都没通过 | 给每张图质检：通过的才能核对、下载，再拿去测试。 | Review each image: only the ones you pass go on to the check before downloading, the download and a test. |
| 没能确认 | 没能确认这次质检，请再点一次。 | We couldn't confirm this review. Click again. |
| 没记下 | 这次质检没记下来。 | This review wasn't saved. |
| 底部栏：正在读质检结果 | 正在读取质检结果… | Loading your reviews… |
| 底部栏：读不到质检结果（带“再试一次”） | 没能读到哪些图已经质检过。之前的通过和打回都还在。 | We couldn't load which images you've reviewed. Your earlier passes and rejects are still saved. |
| 想法页开头（开关打开） `ideas-intro-passed` | 给每张图选“通过”或“打回”。只有通过的才会进入下载前核对和下载。 | Review each image: pass it or reject it. Only the ones you pass go on to the check before downloading. |
| “之前的想法里的广告”说明 `ideas-earlier-description-passed` | 它们的主张已经删掉或改写过，这些图不能下载。 | Their claim was deleted or redrafted, so these images can't be downloaded. |
| 版本对比说明 `edit-history-note-passed` | …每个版本都是单独的一张广告，通过你想要的那个。 | …Every version stays an ad of its own: pass the one you want. |
| 上传说明 `upload-intro-passed` | …和系统出的图一样可以质检、检查、下载。 | …and is reviewed, checked and downloaded like the other ads. |
| 核对里重出已开始 `check-redo-started-passed` | 已经开始重出。想先下载别的，可以点“打回”。 | Redoing has started. To download the others now, reject this one. |
| 核对里全卡住的提示 `check-confirm-none-hint-passed` | 通过质检的广告都还有事要先处理，见上面。 | Every ad that passed review needs something first; see above. |
| 核对里没有可下载的 `check-facts-none-nothing-ready-passed` | 通过质检的广告这次都下载不了，所以没有要核对的事实。… | No ad that passed review can be downloaded this time, so there are no facts to check. … |

底部栏第一句由“通过的”和“将比的主张”两段拼成（中文用“，”，英文用“, ”）。中文只用基本键（i18next 对中文不选 `_one`）。英文里每张图的质检叫 review（“通过 review”），check 只留给自动检查和“下载前核对”；`-passed` 版本里的“通过质检的”英文写 “that passed review”。删主张时的“已留下”提醒（`claim-delete-kept`）开关打开时不显示。“下载前核对”开关打开时的几句：照现有的 `check-intro`、`check-later-intro`、`check-not-downloaded`、`ideas-panel-check-note` 各写一个“通过”版本，把“留下的”换成“通过质检的”、“kept”换成“passed”，其余不变。

### Task F1.1：开关和质检的数据

**Files:** 建 `web/lib/ideas/qc.ts`、`web/hooks/ideas/useIdeasQc.ts`；改 `web/lib/env.ts`、`web/hooks/ideas/usePaidImage.ts`、四个部署文件；测试 `web/__tests__/components/ideas/qc-model.spec.ts`、`web/__tests__/hooks/ideas/use-ideas-qc.spec.tsx`、`web/__tests__/locales/qc-reasons.spec.ts`。

- [ ] **Step 1：写会失败的测试。**
  - `qc-model.spec.ts`：
    - `qcStates`：`IdeasQc` 里有的取它的状态；没有的编号是 `unchecked`；还在发的标记盖在上面。
    - `qcCounts`：3 张图（两个主张），一张通过、一张打回、一张没看 → `{passed: 1, unchecked: 1, claims: 1}`；同一主张两张通过 → `claims` 仍是 1。
    - `passedIds` 只含通过的。
    - `redoNote(['text_wrong', 'product_wrong'], ' Bigger logo. ')` 按 `QC_REASONS` 的顺序拼两条固定英文说明，再接 `Bigger logo.`，空格隔开；`redoNote(['other'], 'Use a night scene.')` 只有那一句；结果都不超过 1200 字。
  - `use-ideas-qc.spec.tsx`（照 `ideas-page.spec.tsx` 的 `mockGateway` 和 `SWRConfig` 写法）：
    - `enabled` 为假时不调 `listMarketingIdeasQc`；
    - 为真时取一次，`states`、`counts` 对；
    - `record` 乐观改状态，请求体和 `actionInstanceId` 对，成功后用回答更新；
    - 两次 `record` 按顺序一个一个发；
    - 失败（`problem`、没回答）时撤回乐观状态，抛 `QcFailed`；没回答后重试，用同一个 `actionInstanceId`；
    - `detail.ads` 多了一张图，再取一次。
  - `usePaidImage` 的测试（放进现有覆盖它的 spec，或新建 `web/__tests__/hooks/ideas/use-paid-image.spec.tsx`）：`beforeConfirm` 返回 `false` 时不调 `submitPreview`，停在 `quoted`；返回 `true` 时照常提交；不传时行为不变。
  - `qc-reasons.spec.ts`：每个 `QC_REASONS` 在两套 `ideas.json` 里都有原因的文案（照 `ideas-adding-kinds.spec.ts` 的写法）。
  - 部署文件：如果 `tests/test_vps_deployment.py` 或别的测试钉住了 `compose.yml` 的构建参数或 web 的 env 合同，加上新开关。
- [ ] **Step 2：跑测试，确认失败。** `cd web && npx jest __tests__/components/ideas/qc-model.spec.ts __tests__/hooks/ideas __tests__/locales/qc-reasons.spec.ts`。
- [ ] **Step 3：实现。** `env.testLadderEnabled`；`qc.ts`；`useIdeasQc`（照 `useIdeasProject.setKept` 的排队、乐观和幂等写法）；`usePaidImage` 的 `beforeConfirm`；原因的文案（两套）；四个部署文件。
- [ ] **Step 4：跑测试，确认通过。** 同 Step 2，再加 `npx jest __tests__/locales`；改了 Python 测试时跑 `/Users/happy/Desktop/marketai-public/.venv/bin/python -m pytest tests/test_vps_deployment.py -q`。
- [ ] **Step 5：提交。**

### Task F1.2：卡片、“改这张广告”和底部栏

**Files:** 建 `web/components/ideas/QcButtons.tsx`；改 `AdCard.tsx`、`EditAd.tsx`、`IdeasPage.tsx`、两套文案；测试 `ideas-page.spec.tsx`、`edit-ad.spec.tsx`、`fixtures.ts`（加 `qcState(detail, marks)`，从 `detail.ads` 造 `IdeasQc`）。

- [ ] **Step 1：写会失败的测试。** 开关用 `env.testLadderEnabled = true` 加 `try/finally` 还原。
  - 开关打开：
    - 卡片上没有“Keep this one”，有“Pass”“Reject”；
    - 点“Pass”发 `{decision: 'passed', reasons: [], note: ''}`，按钮变成“Passed”，底部栏马上变成“1 passed review, comparing 1 claim”；
    - 打回的图写“Rejected”，下面列出原因的文案；
    - `status === 'needs_redo'` 的图“Pass”不能点，有不能通过的说明；
    - 底部栏：两个主张各有一张通过、还有一张没看 → “2 passed review, comparing 2 claims” 和 “1 not reviewed yet”；一张都没通过时是提示，“下载图片”不能点；
    - 没有“拿去测试”（`ideas-take-to-test`）；
    - 记失败时，撤回状态，在底部栏上方报错（`ad_not_found` 用 `KEEP_PROBLEM_COPY` 的说法，`ad_needs_redo` 用它的错误文案，没回答用“没能确认”）；
    - 点“Reject”进入打回的画面（这一步只测画面切换和返回，画面内容在 F1.3）。
  - “改这张广告”：开关打开时没有“留下”，有同样两个按钮；版本列表里写质检状态，不写“已留下”。
  - 开关关掉：现有的留下测试全部照旧通过；`listMarketingIdeasQc`、`recordMarketingAdQc` 一次都没被调用。
- [ ] **Step 2：跑测试，确认失败。** `cd web && npx jest __tests__/components/ideas/ideas-page.spec.tsx __tests__/components/ideas/edit-ad.spec.tsx`。
- [ ] **Step 3：实现。** `QcButtons`（按钮至少 `min-h-11`，手机两列的卡片里两个按钮并排或上下都能点）；`AdCard`、`EditAd` 的可选 `qc` 参数；`IdeasPage` 读开关、接 `useIdeasQc`、新的底部栏、报错、`reject` 画面的切换（画面本身在 F1.3，这一步先放一个只有返回的占位，F1.3 换成 `QcReject`）。
- [ ] **Step 4：跑测试，确认通过。** 同 Step 2，再加 `npx jest __tests__/locales`。
- [ ] **Step 5：提交。**

### Task F1.3：打回的画面（`QcReject`）

**Files:** 建 `web/components/ideas/QcReject.tsx`；改 `IdeasPage.tsx`（换掉占位）、两套文案；测试 `web/__tests__/components/ideas/qc-reject.spec.tsx`。

- [ ] **Step 1：写会失败的测试**（重出的那几个网关调用照 `check-sheet.spec.tsx` 里“按发现重出”的写法：`prepareMarketingIdeasFeedback`、`getGenerationDraft`、`createGenerationPreview`、`submitGenerationRun`）：
  - 没选原因时两个按钮都不能点；选了“Other”没写那一句，也不能点，并有提示；那一句最多 500 字。
  - “Reject only, don't redo”：发 `{decision: 'rejected', reasons, note}`（`note` 是那一句，去掉首尾空格），回到来的画面。
  - “Reject and redo”：第一次点后 `prepareMarketingIdeasFeedback` 的 `note` 等于 `redoNote(reasons, 那一句)`，按钮变成“Reject and redo · up to $0.06”这样带最高费用；再点时先 `recordMarketingAdQc`，后 `submitGenerationRun`（断言顺序）。
  - 记打回失败时不调 `submitGenerationRun`，报错，按钮还在。
  - 问过价以后改原因，最高费用的按钮消失，要重新问价。
  - 上传的图、`image.settings` 为空、引用的事实已删、广告想法改过：只有“只打回”，并写“不能重出”的那一句。
  - 从“下载前核对”进来（`from: 'check'`）的，完成后回到核对（这一条在 F1.4 接上后再补断言也可以）。
- [ ] **Step 2：跑测试，确认失败。** `cd web && npx jest __tests__/components/ideas/qc-reject.spec.tsx`。
- [ ] **Step 3：实现。** 原因用复选框（每个至少 `min-h-11` 的可点区域）；那一句用 `textarea`（`maxLength` 500）；重出用 `usePaidImage(commands, onStarted, beforeConfirm)` 加 `PaidImageAction`，`beforeConfirm` 记打回；问过价以后输入变了就 `paid.cancel()`。重出开始后照 `EditAd` 显示 `paid-started`，留在画面上，有返回。
- [ ] **Step 4：跑测试，确认通过。** 同 Step 2，再加 `ideas-page.spec.tsx` 和 `npx jest __tests__/locales`。
- [ ] **Step 5：提交。**

### Task F1.4：“下载前核对”按通过的图来，完整检查

**Files:** 改 `web/lib/ideas/check-sheet.ts`、`CheckSheet.tsx`、`IdeasPage.tsx`、两套文案；测试 `check-sheet-model.spec.ts`、`check-sheet.spec.tsx`。

- [ ] **Step 1：写会失败的测试。**
  - `check-sheet-model.spec.ts`：带 `passedIds` 时只看通过的图（留下的标记不管），`ready`、`waiting`、`redo` 和事实、照片都从这些图来；不带时结果和今天完全一样。
  - `check-sheet.spec.tsx`（开关打开）：
    - 开头一句是“通过”的版本，数的是通过的图；
    - 每张图下是“Reject”，点了进打回的画面，完成或返回后回到核对；
    - 下载只发通过并且可导出的图的编号；
    - 开关关掉时，现有测试照旧。
- [ ] **Step 2：跑测试，确认失败。** `cd web && npx jest __tests__/components/ideas/check-sheet-model.spec.ts __tests__/components/ideas/check-sheet.spec.tsx`。
- [ ] **Step 3：实现。** `checkSheet(detail, passedIds?)`；`CheckSheet` 多可选的 `passedIds`、`onReject`（有 `onReject` 时“不要这张了”换成“打回”）；`IdeasPage` 开关打开时传这两个，打回的画面带 `from: 'check'`。
- [ ] **Step 4：跑测试，确认通过。** 同 Step 2，再跑全部 ideas 测试 `npx jest __tests__/components/ideas __tests__/hooks/ideas __tests__/locales`。
- [ ] **Step 5：完整检查。** 在仓库根目录跑 `make web-verify`，必须通过（Prettier、ESLint、`tsc`、Jest、`next build` 等）。
- [ ] **Step 6：提交。**

手机宽度：Jest 只能断言样式类（按钮 `min-h-11`、底部栏 `sticky`、打回画面在窄屏上单列）。真正在 375 像素宽下点一遍，由 controller 在本地 compose 栈（两个开关都打开）上做，截图只留在本地，不进仓库。

## F2：前端：比主张的“拿去测试”

开关 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` 打开时，“拿去测试”打开的是梯子的开始页：拿通过质检的图，开第 1 轮比主张。页面写明“这一轮比的是主张”，问四个问题，写出三轮的安排和估算、整个测试的总预算上限和“够不够”，按钮“开始测试 · 最多 $X”（设计 §5.3、§5.9、§5.11）。开始以后和第 2 步一样：一起看的检查、广告包、下载、打开测试（`TestStartProgress` 不改流程）。开关关掉时，“拿去测试”和今天一字不差。后端已有（L3）：`get_marketing_ladder_quote`、`start_marketing_ladder`，网关方法 `gateway.getMarketingLadderQuote`、`gateway.startMarketingLadder` 和生成的类型都在，这一块不改后端、不重新生成。错误代码的文案都已在 `common.json`。

**这一块定下的：**
1. **同一个地址，开关决定画面。** 仍是 `/w/{slug}/p/{productId}/take-to-test`。`TakeToTest` 在没有进行中的测试时，开关打开就放 `LadderStart`，关掉放现在的 `TakeToTestForm`；有进行中的测试时两边都放 `TestStartProgress`。这样测试记录、进行中页面、总览里指向这个地址的链接不用改。
2. **通过的图从哪里来。** `LadderStart` 用 `useIdeasProject(projectId)` 和 `useIdeasQc(projectId, detail, true)`：
   - 在回答问题之前（报价还没有）就能说清楚缺什么：一张都没通过时说“还没有通过质检的图”，只有一个主张有通过的图时说“第 1 轮比的是主张，请在另一个主张下也通过至少一张”，都带回广告想法页的链接，“开始”不能点。
   - 标题里的张数、按主张分组的缩略图（报价回来之前）都按通过的图算：`passedIds(detail, states)`，按 `angle_id` 分组，主张的文字取 `detail.ideas.angles[].proposition`。
   - 质检不改广告想法的修订号，所以报价的 `signature` 是 `${detail.revision}:${排好序的通过的编号}`：在别的标签页改了质检，回到这一页时就重新报价。工作区的页面都把 SWR 的聚焦重读关了（`revalidateOnFocus: false`），所以这一页自己在窗口重新获得焦点、页面重新可见时重读广告想法和质检；通过的图没变就不再请求别的。
   - 质检结果读不到时显示“没能读到哪些图通过了质检”和“再试一次”（`useIdeasQc.refresh`），不问问题。
3. **开始时发哪些图：** 报价 `subjects[].asset_version_ids` 的并集，排好序，就是页面上显示的那些（L3：服务端拿它和此刻通过的图比，不一样就 `ladder_quote_changed`）。`ladder_quote_changed`、`stale_marketing_revision` 都给“再看一遍”，重新读广告想法、质检和报价。幂等编号按 `ladder:<quote_hash>:<编号>` 保留到有回答为止（`useRunner`），连点、刷新重放同一个。
4. **四个问题**（设计 §5.3）：
   1. 一单多少钱以内算成功（沿用 `take-target-label`），下面一行：第 3 轮用它判，前两轮用它估钱，整个测试不变。
   2. 第 1 轮花多少，各主张平均分。
   3. 投多久，至少 7 天（沿用 `DaysQuestion`）。
   4. 店铺在 Meta 里记录加购吗？两个单选，默认“记录”，下面一行“开始以后不能改”。选“不记录”时，下面写清楚第 1、2 轮改按链接点击率判，以及点击率的局限。
   - 没有产品链接时照第 2 步多问落地页。其余（受众、优惠、版位、时区、开始日期、币种）照旧折叠在“其他设置”里；**没有归因的下拉框**，换成一行只读的说明：归因由每一轮定。
5. **三轮的安排和总预算上限**放在问题下面的一节，不折叠，数字全取报价：
   - 每轮一行：第几轮、比什么、几组、约多少钱、按什么判、哪种归因、约第几天出结果（`rounds[]`）。
   - 一行估算说明：第 1 轮之前每次加购成本按约 `estimated_cost_per_add_to_cart` 估（约 4 次加购 1 单），实际看店铺。
   - 总预算上限：整个测试最多花多少、最多几轮；默认是三轮估算之和（`default_media_budget`）。两个输入框（上限、最多几轮）从“其他设置”挪到这一节，不填就用默认。再加一句：以后某一轮钱不够，可以到时候提高上限。
6. **右边的报价栏复用 `TestQuotePanel`。** 把它拆成外壳（标题、还没回答 / 正在报价 / 出错重试、旧报价变淡、开始按钮和最高费用、下面的说明、回到广告想法）和内容两部分：第 2 步传现在的内容，输出一字不差；梯子传自己的内容：
   - **够不够**（第 1 轮）：沿用 `take-tier-*` 的大字和进度条；一句梯子自己的说明（按主张分不分得出高下）；按加购判时再写“每个主张大约能带来 N 次加购”（`subjects[0].expected_adds_to_cart`）和“每个主张至少 M 次加购才能判”（`min_adds_to_cart`），按点击率判时不写这两句；不够时沿用 `take-needed`、`take-suggest`。
   - **时间：** 第 1 轮的起止日期、等几天、哪天出结果（梯子自己的说法：等 Meta 把结果算到广告上，不说“订单”）。
   - **三步：** 下载广告包；在 Meta 里每个主张建一个广告组，各设相同的预算，不要用广告系列预算优化（Advantage+），用“点击后 1 天”归因，导出报表也用它；传回报表。
   - **这一轮说明不了的：** 报价的 `limitations` 原样列出（是方案语言的句子）。
   - **不能开始的原因**沿用 `Unavailable`，再加三处：`no_passed_ads`、`passed_claims_too_few` 带回广告想法的链接；`ads_not_exportable` 用“通过质检的”说法；`plan_invalid` 且 `plan_error === "small_round_budget_exceeds_media_budget"` 时说清楚“第 1 轮的预算超过了总预算上限”。
7. **hooks。** `useTestQuote` 里的防抖、SWR、`current` 的判断抽成一个共用的内部函数，`useTestQuote` 的行为和测试不变；新加 `useLadderQuote(projectId, query, signature)`（键 `'marketing-ladder-quote'`）。`useTestStart.ts` 里加 `useLadderStart(projectId)`，和 `useTestStart` 共用 `useRunner`。表单在新文件 `web/lib/tests/ladder-start.ts`：`LadderForm`（第 2 步的字段去掉 `attributionWindow`，加 `addsToCartTracked: boolean`，默认 `true`）、`emptyLadderForm`、`ladderFormProblems`（沿用 `formProblems` 的规则）、`ladderQuoteQuery(form) -> LadderAnswers | null`、`ladderQueryOf(answers)`（布尔值写成 `'true' | 'false'`）。
8. **进入的地方**（开关打开时）：
   - **广告想法页底部栏**（`QcBar`）加回“拿去测试”：有通过的图、质检结果读到了才是链接，否则是不能点的按钮（和 `KeptBar` 一样）。F1 的“开关打开时没有这个链接”的测试改掉。
   - **测试记录**（`TestHistory`）：没有进行中的测试时，主按钮按这个产品通过的图来：`passed_count > 0` 才显示“把通过质检的广告拿去测试”。数从 `listMarketingIdeasQc` 来，和 `useIdeasQc` 用同一个 SWR 键（从 `useIdeasQc.ts` 导出一个只读的 hook，两边共用缓存）。没有测试时的空白说明换成质检的说法。
   - **总览和侧栏**（F1 留下的“产品主页那句总结”）：开关打开时不再有“已留下、没测试”这一步（没人再留下，旧的留下也拿不去测试了）；“N 张草稿，一张都没留下”换成“已出 N 张广告，质检后把通过的拿去测试”，侧栏的状态写“N 张广告”。不为此按产品读质检。
9. **开始以后的画面**沿用 `TestStartProgress`；取消的说明（`take-cancel-help`）开关打开时换成“通过质检的图可以再拿去测试”。开始后打开的测试页仍是第 2 步的进行中页面，加购轮的数字和结果由 F3 做。
10. **不在这一块：** 测试页的梯子（进度条、每轮结果、下一步，F3）；`complete_marketing_test_start` 少见的 `no_kept_ads`、`ad_review_rejected` 的文案（L3 定下不改）；Controlled Mock 的提示（第 2 步也没有）。

**Files:**
- Create：
  - `web/lib/tests/ladder-start.ts`；
  - `web/components/tests/LadderStart.tsx`、`web/components/tests/LadderQuote.tsx`（报价栏的梯子内容）；
  - 测试：`web/__tests__/lib/tests/ladder-start.spec.ts`、`web/__tests__/hooks/tests/ladder-start.spec.tsx`、`web/__tests__/components/tests/ladder-start.spec.tsx`。
- Modify：
  - `web/hooks/tests/useTestQuote.ts`、`web/hooks/tests/useTestStart.ts`、`web/hooks/ideas/useIdeasQc.ts`；
  - `web/components/tests/TakeToTest.tsx`、`TestQuotePanel.tsx`、`TestStartProgress.tsx`、`TestHistory.tsx`；
  - `web/components/ideas/QcBar.tsx`、`IdeasPage.tsx`；
  - `web/lib/products/workspace-products.ts` 和用到 `STEP_COPY` 的总览、侧栏；
  - `web/locales/{en,zh-CN}/tests.json`、`ideas.json`（如需）、`common.json`；
  - 测试：`web/__tests__/components/ideas/ideas-page.spec.tsx`、`web/__tests__/components/tests/test-history.spec.tsx`、`web/__tests__/lib/workspace-products.spec.ts`，以及按需的总览、侧栏测试。
- 没有迁移；接口数不变；不重新生成。

**Interfaces:**
- Consumes：
  - L3：`gateway.getMarketingLadderQuote({workspaceSlug, projectId, query})`（查询参数全是字符串，必填 `target_cost`、`round_budget`、`duration_days`、`adds_to_cart_tracked`）、`gateway.startMarketingLadder({workspaceSlug, actionInstanceId, projectId, expectedRevision, body: {answers, quote_hash, asset_version_ids}})`，回应 `MarketingTestDetail`（201）；类型 `MarketingLadderAnswers`、`MarketingLadderQuote`、`MarketingLadderSubject`、`MarketingLadderRoundEstimate`。
  - F1：`env.testLadderEnabled`、`useIdeasQc`（`states`、`counts`、`passed`、`isLoading`、`failed`、`refresh`）、`passedIds`、`QcBar`。
  - 第 2 步：`TakeToTest`、`TestQuotePanel`、`TestStartProgress`、`useTestQuote`、`useTestStart`、`useRunner`、`useProductTestInProgress`、`formProblems`、`moneyLabel`、`dayLabel`、`takeToTestHref`、`STEP_COPY`。
- Produces（F3、F4 用这些名字）：
  - `LadderForm`、`emptyLadderForm()`、`ladderFormProblems(form, landingRequired)`、`ladderQuoteQuery(form)`、`ladderQueryOf(answers)`；类型 `LadderQuote = MarketingLadderQuote`、`LadderAnswers = MarketingLadderAnswers`；
  - `useLadderQuote(projectId, query, signature) -> UseLadderQuote`（和 `UseTestQuote` 同样的四种状态）；`useLadderStart(projectId) -> {start({quote, query})}`；
  - `TestQuotePanel` 的外壳可以带别的内容（F4 的“开始第 N 轮”可以接着用）；
  - `useIdeasQcRead(projectId, enabled)`（名字可以改）：只读质检，和 `useIdeasQc` 共用缓存。

**文案**（两套，键一一对应；中文照设计，英文是这里定的；英文里质检叫 review，同 F1）：

| 用途 | 中文 | English |
| --- | --- | --- |
| 标题 | 测试 {{count}} 张通过质检的广告 | Test {{count}} ads that passed review（`_one`：Test 1 ad that passed review） |
| 开头 | 这个测试最多分三轮：先比主张，再在赢的主张下比讲法，最后在赢的讲法下比元素。回答四个问题，就能开始第 1 轮。 | This test runs in up to three rounds: claims first, then ways of telling the winning claim, then single elements of the winning way. Answer four questions to start round 1. |
| 比的是主张 | 这一轮比的是主张，不是单条广告。每个主张一组，组里是它全部通过质检的图，各组预算相同。 | This round compares claims, not single ads. Each claim is one group with all its ads that passed review, and every group gets the same budget. |
| 一组几张 | {{count}} 张图 | {{count}} ads（`_one`：1 ad） |
| 还没有通过的 | 还没有通过质检的图。到广告想法页，在至少两个主张下通过能用的图。 | No ad has passed review yet. On the ad ideas page, pass the ads you can use, under at least two claims. |
| 只有一个主张 | 只有一个主张有通过质检的图。第 1 轮比的是主张，请在另一个主张下也通过至少一张图。 | Only one claim has ads that passed review. Round 1 compares claims, so pass at least one ad under a second claim. |
| 读不到质检 | 没能读到哪些图通过了质检。 | We couldn't load which ads passed review. |
| 目标的说明 | 第 3 轮用它判，前两轮用它估钱。整个测试不变。 | Round 3 is judged by it; rounds 1 and 2 use it to estimate the money. It stays the same for the whole test. |
| 第 1 轮花多少 | 第 1 轮花多少？ | How much will round 1 spend? |
| 预算的说明 | 各主张平均分。 | Split evenly across the claims. |
| 加购的问题 | 你的店铺在 Meta 里记录加购吗？ | Does your store record adds to cart in Meta? |
| 记录 / 不记录 | 记录 / 不记录 | Yes, it records them / No |
| 加购的说明 | 第 1、2 轮按每次加购成本判。开始以后不能改。 | Rounds 1 and 2 are judged by cost per add to cart. This can't be changed after the start. |
| 不记录时 | 第 1、2 轮改按链接点击率判。猎奇、夸张的说法容易被点，点得多不一定卖得好。 | Rounds 1 and 2 will be judged by link click-through rate instead. Catchy or exaggerated claims tend to get more clicks, and more clicks don't always mean more sales. |
| 归因（只读） | 归因由每一轮定：第 1、2 轮用“点击后 1 天”，第 3 轮用“点击后 7 天、浏览后 1 天”。 | Each round sets its own attribution: 1-day click for rounds 1 and 2, 7-day click or 1-day view for round 3. |
| 三轮一节的标题 | 三轮的安排 | The three rounds |
| 一轮的名字 | 第 {{ordinal}} 轮：比主张 / 比讲法 / 比元素 | Round {{ordinal}}: claims / ways of telling / elements |
| 几组 | {{count}} 个主张 / {{count}} 种讲法 / {{count}} 个版本 | {{count}} claims / {{count}} ways of telling / {{count}} versions（各有 `_one`） |
| 按什么判 | 按每次加购成本判 / 按链接点击率判 / 按每单成本判 | judged by cost per add to cart / judged by link click-through rate / judged by cost per order |
| 哪种归因 | 点击后 1 天 / 点击后 7 天、浏览后 1 天 | 1-day click / 7-day click or 1-day view |
| 约多少钱、第几天 | 约 {{budget}} · 约第 {{count}} 天出结果 | about {{budget}} · result around day {{count}} |
| 估算说明 | 第 1 轮之前没有数据，每次加购成本按约 {{cost}} 估（常见比例：约 4 次加购 1 单），实际看店铺；之后各轮按第 1 轮实际的数字估。 | Before round 1 there's no data, so a cost per add to cart of about {{cost}} is assumed (a common ratio: about 4 adds to cart per order). Your store may differ; later rounds use what round 1 measured. |
| 总预算上限 | 整个测试最多花 {{cap}}、最多 {{rounds}} 轮。默认的上限是三轮估算之和（{{estimate}}）。 | The whole test spends at most {{cap}} over at most {{rounds}} rounds. By default the cap is the three rounds' estimate ({{estimate}}). |
| 上限输入框 | 整个测试的总预算上限 | Total budget cap for the whole test |
| 轮数输入框 | 最多几轮 | At most how many rounds |
| 以后可以提高 | 以后某一轮钱不够，可以到时候提高上限。 | If a later round needs more, you can raise the cap then. |
| 够不够（够） | 第 1 轮的钱应该够分出主张的高下。 | Round 1's money should be enough to tell the claims apart. |
| 够不够（方向） | 够看出方向，不一定能分出明确的赢家。 | Enough to show a direction, maybe not a clear winner. |
| 够不够（粗看） | 大概不够分出主张的高下。 | Probably too little to tell the claims apart. |
| 每个主张大约几次加购 | 每个主张大约能带来 {{count}} 次加购 | Each claim may bring about {{count}} adds to cart（`_one`） |
| 至少几次加购 | 每个主张至少 {{count}} 次加购才能判。 | A verdict needs at least {{count}} adds to cart per claim. |
| 时间 | 投 {{count}} 天，{{start}} 到 {{end}}，再等 {{lag}} 天让 Meta 把结果算到广告上。 | Runs {{count}} days, {{start}} to {{end}}, then waits {{lag}} days for Meta to credit the results to the ads.（`_one`） |
| 第二步的说明 | 在 Meta 里每个主张建一个广告组，各设相同的预算（合计 {{amount}}）。不要用广告系列预算优化（Advantage+）：钱会很快集中到一条广告上，主张之间就比不出来了。用“点击后 1 天”归因，导出报表也用它。 | In Meta, make one ad set per claim, each with the same budget ({{amount}} in all). Don't use campaign budget optimisation (Advantage+): the money soon goes to one ad and the claims can't be compared. Use 1-day click attribution, and export the report with it too. |
| 说明不了的 | 这一轮说明不了的 | What this round can't tell you |
| 不能开始：通过的图还不能用 | {{count}} 张通过质检的图还不能用，先去做下载前核对。 | {{count}} ads that passed review can't be used yet. Do the check before downloading first.（`_one`） |
| 不能开始：超过上限 | 第 1 轮的预算超过了总预算上限。提高上限，或者降低第 1 轮的预算。 | Round 1's budget is more than the total cap. Raise the cap, or lower round 1's budget. |
| 报价之后变了 | 通过质检的图或广告想法在报价之后变了，请再看一遍。 | The ads that passed review or the ideas changed after this price. Look again. |
| 取消的说明（开关打开） | Meta 里还什么都没有。这一轮记为已取消，通过质检的图可以再拿去测试。 | Nothing is in Meta yet. The round is kept as cancelled, and the ads that passed review can be tested again. |
| 测试记录的主按钮 | 把通过质检的广告拿去测试 | Take ads that passed review to test |
| 测试记录的空白说明 | 还没有测试。先在广告想法页质检，再把通过的拿去测试。 | No tests yet. Review the ads on the ad ideas page, then take the ones that pass to a test. |
| 总览：出了广告还没测试 | 已出 {{count}} 张广告，质检后把通过的拿去测试。 | {{count}} ads made. Review them and take the ones that pass to a test.（`_one`） |
| 侧栏状态 | {{count}} 张广告 | {{count}} ads（`_one`：1 ad） |

中文只用基本键（i18next 对中文不选 `_one`）；带 `{{count}}` 的中文句子要在 1 时也读得通。“一轮的名字”“几组”“按什么判”“哪种归因”按 `compares`、`metric`、`attribution_window` 取键，键名里带这些代码（照 F1 的 `qc-reason-<code>`），并有一条文案测试钉住每个代码都有两套文案。

**Review Focus（这一块）：**
1. 报价之后在别的标签页改了质检：回到这一页要重新报价；已经点了开始的，服务端拒绝 `ladder_quote_changed`，页面给“再看一遍”，重读广告想法、质检和报价，不会开出两个测试。
2. 一张都没通过、只有一个主张有通过的图：不用先回答问题，页面就说清楚缺什么，带回广告想法的链接，“开始”不能点。
3. 选“不记录加购”：报价按点击率（`metric === "ctr"`，`min_adds_to_cart` 为空），页面不写加购的次数，写清楚点击率的局限；开始的请求里 `adds_to_cart_tracked` 是 `false`。
4. 第 1 轮的预算超过总预算上限：说的是“超过了上限”，不是泛泛的“方案不成立”。
5. 连点“开始”、开始时没收到回答再点：同一个幂等编号，只开出一个测试。

### Task F2.1：梯子开始页的数据

**Files:** 建 `web/lib/tests/ladder-start.ts`；改 `web/hooks/tests/useTestQuote.ts`、`web/hooks/tests/useTestStart.ts`、`web/hooks/ideas/useIdeasQc.ts`；测试 `web/__tests__/lib/tests/ladder-start.spec.ts`、`web/__tests__/hooks/tests/ladder-start.spec.tsx`。

- [ ] **Step 1：写会失败的测试。**
  - `ladder-start.spec.ts`：
    - `emptyLadderForm()` 的 `addsToCartTracked` 是 `true`，没有 `attributionWindow`。
    - `ladderQuoteQuery`：三个必答没填全或不合法时是 `null`；填好时 `{target_cost: '40', round_budget: '400', duration_days: 7, adds_to_cart_tracked: true}`，没填的可选项不出现；`addsToCartTracked: false` 时是 `false`；填了上限、轮数时带 `media_budget`、`max_small_rounds`。
    - `ladderQueryOf`：每个值都是字符串，布尔值是 `'true'`、`'false'`，`null` 和空的不出现。
    - `ladderFormProblems` 和 `formProblems` 对同样的输入给同样的问题（目标、预算、天数、落地页、轮数、太长）。
  - `hooks/tests/ladder-start.spec.tsx`：
    - `useLadderQuote`：没有回答时是 `idle`，不请求；回答停下 350 毫秒后调用 `getMarketingLadderQuote`，查询参数是字符串；`signature` 变了就再请求一次；回答变了以后旧报价留着、`current` 为假。
    - `useLadderStart().start({quote, query})`：调用 `startMarketingLadder`，`expectedRevision` 是 `quote.ideas_revision`，`body.asset_version_ids` 是 `subjects[].asset_version_ids` 的并集、排好序；没收到回答时再点，`actionInstanceId` 相同；被拒绝（`ladder_quote_changed`）时返回 `refused`。
    - 质检的只读 hook：开关参数为假时不请求；和 `useIdeasQc` 同一个键，先渲染一个、再渲染另一个只请求一次；返回 `passed_count`。
  - 现有的 `__tests__/hooks/tests/take-to-test.spec.tsx` 不改也要过。
- [ ] **Step 2：跑这几个测试，看它们失败。** `npx jest __tests__/lib/tests/ladder-start.spec.ts __tests__/hooks/tests/ladder-start.spec.tsx`
- [ ] **Step 3：实现。** 照“这一块定下的”第 2、3、7 条。`useTestQuote` 只把共用的部分抽出去，签名和行为不变。
- [ ] **Step 4：跑测试。** 上面两个加 `__tests__/hooks/tests`、`__tests__/hooks/ideas`、`__tests__/lib/tests`，再 `npx tsc --noEmit -p .`。
- [ ] **Step 5：提交。**

### Task F2.2：报价栏的梯子内容

**Files:** 建 `web/components/tests/LadderQuote.tsx`；改 `web/components/tests/TestQuotePanel.tsx`、`web/locales/{en,zh-CN}/tests.json`；测试写在 `web/__tests__/components/tests/ladder-start.spec.tsx`（这一步只渲染报价栏）。

- [ ] **Step 1：写会失败的测试。** 用一个完整的 `MarketingLadderQuote` 夹具（Acme Charge，2 个主张，`rounds` 照 L3 的 `ROUNDS`，`checks.maximum_cost '0.24'`、`quantity 4`）渲染报价栏：
  - 够不够：`take-tier-enough` 的大字、梯子的说明、“每个主张大约能带来 N 次加购”“至少 20 次加购”；`metric: 'ctr'`、`min_adds_to_cart: null` 时后两句没有。
  - 时间一句不出现“订单”（英文不出现 “orders”）。
  - 三步的第二步写一个主张一个广告组、相同预算、不要用 Advantage+、点击后 1 天。
  - `limitations` 原样列出。
  - 不能开始：`no_passed_ads`、`passed_claims_too_few` 有回广告想法的链接；`ads_not_exportable` 用通过质检的说法并链到核对；`plan_invalid` + `small_round_budget_exceeds_media_budget` 说超过上限。
  - 按钮“开始测试 · 最多 $0.24”，报价不是当前的就不能点。
  - 现有的 `__tests__/components/tests/take-to-test.spec.tsx` 不改也要过（第 2 步的报价栏一字不差）。
- [ ] **Step 2：跑测试，看它失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 6 条：外壳和内容分开，第 2 步的内容原样搬过去。新文案照上表，两套。
- [ ] **Step 4：跑测试。** `npx jest __tests__/components/tests __tests__/locales`，再 `npx tsc --noEmit -p .`。
- [ ] **Step 5：提交。**

### Task F2.3：梯子的开始页（`LadderStart`）

**Files:** 建 `web/components/tests/LadderStart.tsx`；改 `web/components/tests/TakeToTest.tsx`、`web/components/tests/TestStartProgress.tsx`、两套 `tests.json`；测试 `web/__tests__/components/tests/ladder-start.spec.tsx`。

- [ ] **Step 1：写会失败的测试**（开关在 `beforeEach` 打开、`afterEach` 关上；网关模拟 `getMarketingIdeas`、`listMarketingIdeasQc`、`listMarketingTests`、`getMarketingLadderQuote`、`startMarketingLadder` 和第 2 步开始以后的那几个）：
  - 开关打开、没有进行中的测试：是梯子的页面，有“这一轮比的是主张”，有四个问题，没有归因的下拉框；`getMarketingTestQuote` 一次也没调。
  - 两个主张各有通过的图：报价回来之前就按主张分组显示通过的图；标题写通过的张数。
  - 一张都没通过、只有一个主张：对应的说明和回广告想法的链接，“开始”不能点，不请求报价。
  - 质检读不到：说明和“再试一次”，不问问题。
  - 回答以后：查询参数里 `adds_to_cart_tracked` 是 `'true'`；改成“不记录”后是 `'false'`，并出现点击率的说明。
  - 三轮一节：三行（比主张 / 比讲法 / 比元素、组数、钱、判法、归因、第几天），估算说明，总预算上限一句；填了上限、轮数会带进查询。
  - 开始：调用 `startMarketingLadder`，`expectedRevision` 是报价的 `ideas_revision`，`body.answers` 和查询一致（数字类型照第 2 步），`asset_version_ids` 是报价各组的并集；成功后显示 `TestStartProgress`。
  - 被拒绝 `ladder_quote_changed`：“再看一遍”，点了重读广告想法、质检和报价。
  - `test_in_progress`（带 `test_id`）：接着显示那个测试的进度。
  - 开关打开时取消的说明是“通过质检的图可以再拿去测试”。
  - 开关关掉：`__tests__/components/tests/take-to-test.spec.tsx` 不改也要过。
- [ ] **Step 2：跑测试，看它失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 1–5、9 条。表单的各部分（`Question`、`DaysQuestion`、落地页、“其他设置”）尽量复用 `TakeToTest.tsx` 里现有的；“其他设置”加参数，梯子不显示归因的下拉框和上限、轮数两项（它们在三轮一节）。手机宽度：两栏在窄屏叠成一栏（和第 2 步一样），三轮一节在窄屏一行一轮、不横向滚动，按钮至少 `min-h-11`。
- [ ] **Step 4：跑测试。** `npx jest __tests__/components/tests __tests__/hooks/tests __tests__/locales`，再 `npx tsc --noEmit -p .`。
- [ ] **Step 5：提交。**

### Task F2.4：进入的地方、总览的说法，完整检查

**Files:** 改 `web/components/ideas/QcBar.tsx`、`IdeasPage.tsx`、`web/components/tests/TestHistory.tsx`、`web/lib/products/workspace-products.ts` 和用到 `STEP_COPY` 的地方、两套 `tests.json`、`common.json`（如需 `ideas.json`）；测试 `ideas-page.spec.tsx`、`test-history.spec.tsx`、`workspace-products.spec.ts`，以及按需的总览、侧栏测试。

- [ ] **Step 1：写会失败的测试。**
  - 广告想法页（开关打开）：有通过的图时底部栏有“拿去测试”的链接，指向 `take-to-test`；一张都没通过、正在读质检、读不到质检时是不能点的按钮。F1 的“没有这个链接”的断言改掉。开关关掉时 `KeptBar` 不变。
  - 测试记录（开关打开）：这个产品 `passed_count > 0` 时主按钮是“把通过质检的广告拿去测试”；为 0 时没有；没有测试时的空白说明是质检的说法。开关关掉时照旧按留下的张数。
  - 总览和侧栏（开关打开）：有留下的图、没有测试的产品，不再是“已留下、没测试”这一步；有广告、没有测试的产品，说“已出 N 张广告，质检后把通过的拿去测试”，侧栏写“N 张广告”。开关关掉时不变。
- [ ] **Step 2：跑测试，看它失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 8 条。
- [ ] **Step 4：完整检查。** `make web-verify`（退出码 0）。
- [ ] **Step 5：提交。**

手机宽度和 F1 一样证明：Jest 断言窄屏的样式类，另由主持人在本地 Compose 栈（两个开关都打开）用 375 px 走一遍开始页，截图只留在本地。

## F3：前端：测试页的梯子

开关 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` 打开时，梯子测试的测试页（`/w/{slug}/p/{productId}/tests/{testId}`）多出：顶部的进度条（比主张 → 比讲法 → 比元素，现在在第几轮、钱和轮数还剩多少），醒目的归因提示，进行中的加购数字，每一轮出结果时的一句话、每组一张卡和下一步，前几轮的结果，“先到这里”，结束后的“按订单达标的组合”或“按加购领先的组合”（设计 §5.4、§5.5、§5.8、§5.10、§5.11）。广告想法页的主张卡片标出它在哪一轮、是什么结果。开始下一轮（报价、出图、开轮、提高上限）是 F4。开关关掉时，测试页和广告想法页和今天一字不差；开关打开时，第 2 步按“留下”建的测试也一字不差。

后端已有（L4、L5）：`get_marketing_ladder`、`list_marketing_claim_results`、`end_marketing_ladder`，网关方法和生成的类型都在；`complete_marketing_test_start`、`cancel_marketing_test` 已接受可选的 `round_id`；`get_marketing_test_progress` 已有 `include_adds_to_cart`，网关已有 `includeAddsToCart`。这一块只在后端补一小处（第 1 条），要重新生成合同和类型。

**这一块定下的：**
1. **后端补“还差几次加购”。** `get_marketing_test_progress` 带 `include_adds_to_cart=true` 时，每个比较对象多返回 `remaining_adds_to_cart: int | None`，顶层多返回 `min_adds_to_cart: int | None`；只在按加购判的一轮有数，其余轮次是 `None`。不带这个参数时，返回的键和今天一样。
   - 算法和 `ladder.outcomes` 里的一样：`max(0, ceil(min_adds_to_cart(protocol) − adds))`。抽成 `ad_test_schedule.remaining_adds_to_cart(protocol: dict, adds) -> int`，放在 `remaining_purchases` 旁边，`ladder.outcomes` 和 `ad_test_progress.progress` 都用它。
   - 路由用了 `response_model_exclude_unset`：两个新字段在带参数时必须由 `progress()` 显式写上（哪怕是 `None`），不带参数时不写。
   - 接口数不变；重新生成 `contracts/openapi/marketai-domain-v1.json`（`python scripts/generate_openapi.py`）和 `web/lib/domain-client/generated/`（`scripts/generate_all.sh`，它最后跑 `git diff --exit-code`，第一次改了文件时会以 1 退出，再跑一次是 0）。
2. **认出梯子测试。** 新 hook `useLadder(testId)`（`web/hooks/tests/useLadder.ts`），只在开关打开时请求，SWR 键 `['marketing-ladder', ws, testId]`：
   - 回应 → `ladder`；404 `marketing_ladder_not_found` → `notLadder: true`，页面用今天的样子，不算读取出错；别的出错 → `failed`，页面照今天“没读到”的样子给“再试一次”，不退回今天的样子。
   - 开关打开时，测试页要等梯子读完才决定画面（`loading` 里算上它），不先闪一下今天的样子。
   - 不看 `test.comparison`（它只有 `claims | expressions | single`，分不出梯子）。
   - 同一个 hook 给出 `end(note)`：调用 `endMarketingLadder`，`expectedRevision` 是 `ladder.revision`（测试的修订号，不是一轮的修订号），幂等编号按 `ladder-end:${testId}:${ladder.revision}` 用 `useRunner` 保留到有回答为止。成功后重读梯子、测试、这一轮、进行中数字、结果和产品的测试列表。
3. **一轮的修订号跟着这一轮。** `useTestInProgress` 的 `revision` 现在是看到过的最大值；梯子的下一轮从修订号 1 开始，页面只按 `testId` 挂载。改成按 `roundId` 记：`roundId` 变了就清零重来。第 2 步的测试只有一轮，行为不变。
4. **进行中的加购数字。** `useTestInProgress` 在开关打开时给 `getMarketingTestProgress` 带 `includeAddsToCart: true`（SWR 键也带上这个值）：不等梯子读完，第 2 步的测试多出的几个字段都是 `None`，页面不读。开关关掉时请求和今天一样。
5. **梯子测试的页面**，从上到下：
   1. **标题**：最近一轮的 `ladder-round-<compares>`（“第 N 轮：比主张”）；测试结束（`ladder.ended`）时是“这个测试已经结束”。下面一行这一轮的概要：几组（`ladder-groups-<compares>`，组数取进行中数字的 `comparisons`，没有时取结果的组数）· 按什么判（`ladder-metric-<metric>`）。不显示 `run-summary`（它按订单、按第 1 轮写）。
   2. **进度条 `LadderProgress`**：三步“比主张 → 比讲法 → 比元素”，最近一轮的 `compares` 是当前一步（`aria-current="step"`），前面的是做过的；再比一轮、换新主张重测、换一种元素再比时当前一步不变。下面一行取 `ladder.cap`：第几轮、已花多少、上限多少、还能开几轮。结束后没有当前一步，下面一行换成“这个测试已经结束”。手机宽度三步不换行、不横向滚动。
   3. **示例数据**：`execution_mode === "mock"` 时一行提示。
   4. **归因提示**（最近一轮没关上时）：醒目的提示框写这一轮用哪种归因（`ladder-window-<window>`），在 Meta 里每个广告组都设成它，导出报表也选它；上一轮的归因不同时再加一句“上一轮用的是……，这一轮要改过来”。
   5. **这一轮的部分**沿用今天：没有广告包时的那张卡、三步、`ChangedAds`、广告包、传报表、目前的数字、天数。改的地方：
      - 三步的第三步说明在加购轮、点击率轮换成“这一轮结束后，再等 Meta 把结果算到广告上”（不说订单）；订单轮不变。
      - **目前的数字**（`TestNumbers` 加 `metric` 参数）：加购轮每组写花费、加购、每次加购成本（不写目标）、“还差 N 次加购才能判（至少 M 次）”或“加购次数够判了”，不写 `target_cost`、`min_purchases`、`remaining_purchases`、订单；点击率轮每组只写花费，再加一句“这一轮按链接点击率判，点击和展示在结果里算”；订单轮（比元素）和今天一样。
      - **传报表**（`ReportUpload` 加 `ladder` 参数）：见第 7 条。
      - **结果**：梯子测试不用 `TestResult`，用 `LadderRoundResult`（第 6 条）。
      - 开轮以后被打回的图（最近一轮的 `qc_changed_after_start`）：一个提示，写张数，“这一轮照样用它们；下一轮不会再用”。
   6. **下一步**（第 6 条）和 **“先到这里”**（第 8 条）。
   7. **结束后的结论**（`ladder.ended` 时，放在最近一轮的结果上面）：`standing.kind`：
      - `passed_by_orders`：“按订单达标的组合”，每组一张卡（名字、每单成本、订单数、区间），按每单成本排（服务端已排好）；下面一句“还不是能放量的组合：要在后面一轮换上新图再达标一次才算”。
      - `leading`：“按加购领先的组合：……，还没用订单确认”（`metric === "ctr"` 时说“按链接点击率领先”）。
      - `none`：“这个测试没有找到领先的组合”。
   8. **前几轮**：最近一轮以外的轮次，新的在前，每轮一个折叠的 `<details>`，摘要是那一轮的一句话，展开是每组的卡片；不带下一步和按钮。
   - 没有广告包时（新的一轮还在检查、做广告包）：进度条、归因提示、那张卡、前几轮照样显示。
6. **一轮的结果 `LadderRoundResult`**（参数：一轮 `MarketingLadderRound`、币种、是不是最近一轮、按钮的回调）：
   - **还没有结果**（`result` 为空）：结果日期之前写“第 N 轮的结果 {day} 起可以看”；过了结果日期写“这一轮结束了，结果可以看了”和“看结果”按钮（`run.seeResult()`，免费，沿用 `run-result-see`、`run-result-free`）。
   - **有结果**：
     - 一句话按 `result`：`winner` 写赢的组的名字（`outcome === "won"` 的组，多个用顿号 / 逗号连起来）；`no_conclusion` 写“没分出胜负”，再按 `why_not_separated` 写一句为什么；`passed` 写 `goal === "meets_goal"` 的组的名字“按订单达标”；`none_passed` 写“按订单还没达标”。
     - 范围一句：“结论只关于这几张图、在这一轮的投放条件下”。
     - 每组一张卡：组名（`label`，方案语言，原样显示）；状态：加购轮、点击率轮写 `outcome`（赢了 / 输了 / 以后再试 / 还看不出来），**订单轮写 `goal`**（沿用 `run-result-status-*`），`outcome === "won"` 时再加“和其他组分开了”；花费；加购轮写加购次数、订单轮写订单数（`run-result-orders`）、点击率轮不写；`estimate`：加购轮“每次加购成本 $X”、订单轮“每单成本 $X”、点击率轮“链接点击率 X%”（比值 × 100，两位小数）；`interval_low`、`interval_high` 都有时“大概在 X–Y 之间”（同样的单位）；`remaining > 0` 时“还差 N 次加购”或“还差 N 单”（`run-result-short`）；`outcome === "not_yet"` 而 `remaining` 是 0 或空时，按 `reason_codes` 写原因（每个代码一句，认不出的写一句通用的），不写“还差 0 次”。
     - **加购轮、点击率轮的结果里不出现“达标”**（中文“达标”、英文 “goal”“Meets”都不出现）。
     - 每张图的数字（`ads`）放在组卡片里一个折叠的“每张图的数字（只作参考）”，每行：图的名字（最近一轮从这一轮的条目取广告名字，取不到写“第 N 张”）、花费、加购或订单、`estimate`。
     - `limitations` 原样列在“这一轮说明不了的”（`ladder-limitations-heading`）下。
     - `current === false`：结果照样显示，上面一句“上次看结果之后，报表、对应或天数变了。再看一次，才能往下走”和“再看一次结果”按钮（`run-result-see-again`）。
   - **下一步**（只在最近一轮、梯子没结束时）：读 `ladder.next_steps` 去掉 `end` 剩下的步骤，每步一张说明卡（标题 + 一句话）。`recommended_step` 有值时它排第一、标“建议”；没有推荐而又有步骤时，上面一句“本轮无结论，不推荐哪一个。下面几种都可以”（比元素的一轮没有推荐时不说“无结论”，只列“换一种元素再比一轮”）。`elements` 在最近一轮是比元素时用“换一种元素再比一轮”的说法。**这一块的说明卡没有按钮**：`LadderRoundResult` 收一个可选的 `renderStep(step) => ReactNode`，F4 用它放“开始第 N 轮”。
7. **传报表的页面**（`ladder` 参数为真时）：
   - 设置那一句换成梯子的说法：“这一轮按 {币种}、{时区} 时区、“{归因}”归因设置。导出报表时用同样的设置。”（归因用 `ladder-window-*`，不用说“下单”的 `take-attribution-*`）。
   - 问题列表里有 `field === "adds_to_cart"` 的问题时，在列表上面加一段提示：这一轮按加购判，报表要有加购这一列；在广告管理工具的列设置里加上“加入购物车次数”（英文界面叫 Adds to cart 或 Website adds to cart），再导出一次；店铺没在 Meta 里记录加购的话，这一轮判不了。这段提示不看 `ladder` 参数（第 2 步的轮次不会有这个字段的问题）。
   - `row_attribution_mismatch` 按 `(expected, found)` 合并成一行，数不同的行号：“{N} 行用的是“{found}”归因，这一轮用的是“{expected}”。用“{expected}”重新导出。”`expected`、`found` 是直接显示的字，不经过翻译键。第 2 步的测试（`ladder` 为假）仍一行一个问题，和今天一样。
8. **先到这里 `LadderEnd`**：梯子没结束时总在（结果之前、之后都在）。按钮“先到这里”（次要样式）；点了展开确认：一句说明（还开着的这一轮会关上，已经传的报表照样算，结束以后不能再开下一轮）、可不填的备注（最多 1000 字）、“结束这个测试”（危险样式）和“先不结束”。连点、没收到回答再点，用同一个幂等编号。被拒绝：`ladder_ended` 重读并说已经结束了；`stale_marketing_revision` 重读并说页面刚更新过、再看一遍；没收到回答用 `run-no-answer` 的说法，可以再点。
9. **广告想法页的主张卡片**（开关打开时）：新 hook `useClaimResults(projectId, enabled)`（`web/hooks/ideas/useClaimResults.ts`，键 `['marketing-claim-results', ws, projectId]`）。`ClaimSection` 的标题行在“主张 N”后面加轮次标签：取这个主张 `rounds` 里最新的那个测试（`rounds[0].test_id`）的全部轮次，新的在前，每轮一个标签：“第 N 轮赢了”“第 N 轮输了”“第 N 轮以后再试”“第 N 轮还看不出来”，`outcome` 为空时“第 N 轮进行中”。输了的用中性的样式，不用红色（输的不删，以后可以再测）。读取中、读不到、没有轮次时不显示，不影响页面。
10. **完成、取消带上 `round_id`。** `useStartProgress`（拿去测试的进度画面）在开关打开时，`completeMarketingTestStart` 和 `cancelMarketingTest` 的 `body` 带上这一轮的 `round_id`，两个幂等编号的字符串都带上轮次编号。开关关掉时请求体和今天一样。停在上一轮的标签页会得到 `stale_round_revision`（文案已有），沿用现在的“被拒绝 → 重读”的处理。
11. **代码的文案都钉住。** `web/lib/tests/ladder-run.ts` 放 `LADDER_OUTCOMES`、`LADDER_RESULTS`、`LADDER_WHY`、`LADDER_STEPS`、`LADDER_REASONS`，都照 F2 的 `LADDER_COMPARES` 用 `Record<代码, true>` 写成穷举的；`ladder-copy.spec.ts` 加上它们，每个代码两套文案都有、都不像代码。`LADDER_REASONS` 是评估会写进组的 `reason_codes` 的全部代码：`insufficient_adds_to_cart`、`insufficient_purchases`、`insufficient_clicks`、`insufficient_impressions`、`insufficient_spend`、`insufficient_days`、`no_spend`、`missing_ad_day_data`、`missing_metric_value`、`invalid_metric_values`、`unbound_exported_assets`、`delivery_conditions_changed`、`quality_review_changed`、`final_checkpoint_not_mature`、`degenerate_daily_uncertainty`；认不出的写 `ladder-reason-other`。
12. **不在这一块：** 开始下一轮、报价、出图、新图质检、提高上限（F4）；取消后面几轮时“这会结束测试”的说法（F4，后面几轮由它开出来）；测试记录、总览卡片上梯子测试的说法；产品的结论页（第 3 步）。

**Files:**
- Create：
  - `web/lib/tests/ladder-run.ts`；
  - `web/hooks/tests/useLadder.ts`、`web/hooks/ideas/useClaimResults.ts`；
  - `web/components/tests/LadderProgress.tsx`、`web/components/tests/LadderRoundResult.tsx`、`web/components/tests/LadderRun.tsx`（梯子测试的页面：标题、进度条、提示、这一轮、下一步、先到这里、结论、前几轮）、`web/components/tests/LadderEnd.tsx`；
  - 测试：`web/__tests__/lib/tests/ladder-run.spec.ts`、`web/__tests__/hooks/tests/ladder-run.spec.tsx`、`web/__tests__/components/tests/ladder-round-result.spec.tsx`、`web/__tests__/components/tests/ladder-run.spec.tsx`。
- Modify：
  - 后端：`app/marketing/ad_test_schedule.py`、`app/marketing/ad_test_progress.py`、`app/marketing/ad_test_progress_contracts.py`、`app/marketing/ladder.py`、`app/marketing/ad_tests_api.py`（文档字符串）；测试 `tests/test_marketing_adds_to_cart.py`；
  - 重新生成：`contracts/openapi/marketai-domain-v1.json`、`web/lib/domain-client/generated/`；
  - `web/hooks/tests/useTestInProgress.ts`、`web/hooks/tests/useTestStart.ts`；
  - `web/components/tests/TestInProgress.tsx`、`TestNumbers.tsx`、`ReportUpload.tsx`；
  - `web/components/ideas/IdeasPage.tsx`；
  - `web/locales/{en,zh-CN}/tests.json`、`ideas.json`；
  - 测试：`web/__tests__/locales/ladder-copy.spec.ts`、`web/__tests__/components/tests/test-in-progress.spec.tsx`（只加，不改现有的断言）、`web/__tests__/components/ideas/ideas-page.spec.tsx`、拿去测试的进度画面的测试。
- 没有迁移；接口数不变。

**Interfaces:**
- Consumes：
  - L4：`gateway.getMarketingLadder({workspaceSlug, testId})`、`gateway.listMarketingClaimResults({workspaceSlug, projectId})`；类型 `MarketingLadder`、`MarketingLadderRound`、`MarketingLadderGroup`、`MarketingLadderAdNumbers`、`MarketingLadderCap`、`MarketingLadderStanding`、`MarketingClaimResults`。
  - L5：`gateway.endMarketingLadder({workspaceSlug, actionInstanceId, testId, expectedRevision, body: {note}})`，回应 `MarketingLadder`；拒绝 `ladder_ended`、`stale_marketing_revision`。
  - L2：`gateway.getMarketingTestProgress({..., includeAddsToCart})`、`workflow_contracts.min_adds_to_cart(protocol)`。
  - F2：`LADDER_COMPARES`、`LADDER_METRICS`、`LADDER_WINDOWS`、`ladder-round-*`、`ladder-groups-*`、`ladder-metric-*`、`ladder-window-*`、`ladder-limitations-heading`；`useRunner`、`moneyLabel`、`dayLabel`。
  - 第 2 步：`TestInProgress`、`useTestInProgress`（`run.seeResult`、`refresh`）、`TestNumbers`、`ReportUpload`、`ChangedAds`、`TestSchedule`、`useStartProgress`。
- Produces（F4、Z 用这些名字）：
  - 后端：`ad_test_schedule.remaining_adds_to_cart(protocol, adds) -> int`；进行中数字的 `remaining_adds_to_cart`、`min_adds_to_cart`。
  - `useLadder(testId) -> {ladder: MarketingLadder | null, notLadder: boolean, isLoading: boolean, failed: boolean, refresh(): Promise<void>, end(note: string): Promise<TestCommandOutcome>}`。
  - `LadderRoundResult` 的 `renderStep?: (step: LadderStep) => ReactNode`：F4 在每张下一步的说明卡里放按钮。
  - `LadderRun`：F4 的 `LadderNextRound` 放在它的下一步一节里。
  - `ladder-run.ts`：`LADDER_OUTCOMES`、`LADDER_RESULTS`、`LADDER_WHY`、`LADDER_STEPS`、`LADDER_REASONS`、`estimateText(metric, value, currency, lang)`（加购和订单写钱，点击率写百分比）。

**文案**（两套，键一一对应；中文照设计，英文是这里定的）：

| 用途 | 中文 | English |
| --- | --- | --- |
| 进度条（读屏名） | 测试的三步 | The test's three stages |
| 进度条的三步 | 比主张 / 比讲法 / 比元素 | Claims / Ways of telling / Elements |
| 进度条下面一行 | 第 {{ordinal}} 轮 · 已花 {{spent}}，上限 {{budget}} · 还能开 {{count}} 轮 | Round {{ordinal}} · {{spent}} of {{budget}} spent · {{count}} more rounds allowed（`_one`：1 more round allowed） |
| 测试结束 | 这个测试已经结束。 | This test has ended. |
| 示例数据 | 这是示例数据，不是真实投放的结果。 | These are example numbers, not results of real delivery. |
| 归因提示 | 这一轮用“{{window}}”归因：在 Meta 里每个广告组都设成它，导出报表时也选它。 | This round uses {{window}} attribution. Set it on every ad set in Meta, and choose it when you export the report. |
| 归因换了 | 上一轮用的是“{{previous}}”，这一轮要改过来。 | The last round used {{previous}}, so change it for this round. |
| 第三步（加购、点击率轮） | 这一轮结束后，再等 Meta 把结果算到广告上。 | Once the round is over and Meta has credited the results to the ads. |
| 加购 | 加购 | Adds to cart |
| 每次加购成本 | 每次加购成本 | Per add to cart |
| 还没有加购 | 还没有加购 | No adds to cart yet |
| 还差几次加购（进行中） | 还差 {{count}} 次加购才能判（至少 {{min}} 次）。 | {{count}} more adds to cart needed for a verdict (at least {{min}}).（`_one`） |
| 加购够了 | 加购次数够判了（至少 {{min}} 次）。 | Enough adds to cart for a verdict (at least {{min}}). |
| 点击率轮的数字 | 这一轮按链接点击率判，点击和展示在结果里算。 | This round is judged by link click-through rate; clicks and impressions are counted in the result. |
| 开轮后被打回 | 开轮以后，{{count}} 张图在质检里被打回。这一轮照样用它们；下一轮不会再用。 | {{count}} ads were rejected in review after this round started. This round still uses them; the next round won't.（`_one`） |
| 结果还没到 | 第 {{ordinal}} 轮的结果 {{day}} 起可以看：最后一天过后，再等 Meta 把结果算到广告上。 | Round {{ordinal}}'s result can be read from {{day}}: after its last day, once Meta has credited the results to the ads. |
| 可以看了 | 这一轮结束了，结果可以看了。 | The round is over and its result can be read. |
| 过时 | 上次看结果之后，报表、对应或天数变了。再看一次，才能往下走。 | The reports, matches or days changed since you last looked. See the result again before going on. |
| 一句话：赢了 | 第 {{ordinal}} 轮：“{{labels}}”赢了 | Round {{ordinal}}: “{{labels}}” won |
| 一句话：无结论 | 第 {{ordinal}} 轮没分出胜负 | Round {{ordinal}}: no clear winner |
| 一句话：按订单达标 | 第 {{ordinal}} 轮：“{{labels}}”按订单达标 | Round {{ordinal}}: “{{labels}}” met the goal by orders |
| 一句话：没达标 | 第 {{ordinal}} 轮：按订单还没达标 | Round {{ordinal}}: nothing met the goal by orders yet |
| 为什么：`short_of_data` | 有的组数据还没凑够。 | Some groups don't have enough data yet. |
| 为什么：`unsteady_daily_numbers` | 每天的数字起伏太大，算不出可靠的范围。 | The daily numbers swing too much to give a reliable range. |
| 为什么：`uneven_spend` | 各组花的钱差得太多，比得不公平。 | The groups spent very different amounts, so the comparison isn't fair. |
| 为什么：`observational` | 这一轮的钱不是平均分给各组的，只能看个大概。 | The money wasn't split evenly across the groups, so this only shows a rough picture. |
| 为什么：`overlapping` | 各组的范围重叠，分不出高下。 | The groups' ranges overlap, so none is clearly better. |
| 范围 | 结论只关于这几张图、在这一轮的投放条件下。 | This is about these ads only, under this round's delivery conditions. |
| 每组的状态 | 赢了 / 输了 / 以后再试 / 还看不出来 | Won / Lost / Try again later / Can't tell yet |
| 订单轮分开了 | 和其他组分开了 | Clearly apart from the other groups |
| 每次加购成本 X | 每次加购成本 {{cost}} | {{cost}} per add to cart |
| 每单成本 X | 每单成本 {{cost}} | {{cost}} per order |
| 链接点击率 X | 链接点击率 {{rate}} | Link click-through rate {{rate}} |
| 区间 | 大概在 {{low}}–{{high}} 之间 | About {{low}}–{{high}} |
| 几次加购 | {{count}} 次加购 | {{count}} adds to cart（`_one`） |
| 还差几次加购（结果） | 还差 {{count}} 次加购 | {{count}} adds to cart short（`_one`） |
| 原因（每个 `reason_codes` 代码一句） | 例：`insufficient_spend` 花费还没到最低要求。 | e.g. `insufficient_spend` Spend is still below the minimum. |
| 原因：认不出的 | 数据还不够判。 | Not enough data for a verdict yet. |
| 每张图 | 每张图的数字（只作参考） | Each ad's numbers (for reference only) |
| 第 N 张 | 第 {{number}} 张 | Ad {{number}} |
| 下一步 | 下一步 | What next |
| 无结论时 | 本轮无结论，不推荐哪一个。下面几种都可以： | No conclusion this round, so nothing is recommended. Any of these can follow: |
| 建议 | 建议 | Suggested |
| 步骤：比讲法 | 比讲法 · 固定赢的主张，比它的几种讲法，每种 2 张图。 | Compare ways of telling · Keep the winning claim and compare ways of telling it, 2 ads each. |
| 步骤：比元素 | 比元素 · 固定赢的讲法，只换场景、人物或标题里的一种，按订单判。 | Compare elements · Keep the winning way of telling and change only the scene, the person or the headline, judged by orders. |
| 步骤：换一种元素再比 | 换一种元素再比一轮 · 同样按订单判。 | Compare another element · Judged by orders again. |
| 步骤：前两名再比一轮 | 前两名再比一轮 · 成绩最好的两组再比一次，钱集中在两组上。 | Rerun the top two · The two best groups compete again, with the money on just those two. |
| 步骤：换新主张重测 | 换新主张重测 · 先在广告想法里加主张、质检，再和成绩最好的两个比一轮。 | Test new claims · Add and review new claims on the ad ideas page, then compare them with the two best. |
| 先到这里 | 先到这里 | Stop here |
| 先到这里的说明 | 结束这个测试：还开着的这一轮会关上，已经传的报表照样算。结束以后不能再开下一轮。 | This ends the test: the round that's still open is closed, and the reports already sent still count. No further round can start afterwards. |
| 备注 | 想记下什么（可不填） | Anything to note (optional) |
| 确认 / 取消 | 结束这个测试 / 先不结束 | End this test / Keep going |
| 已经结束了 | 这个测试已经结束了。 | This test had already ended. |
| 页面刚更新过 | 这个测试刚有变化，请再看一遍。 | This test just changed. Take another look. |
| 前几轮 | 前几轮 | Earlier rounds |
| 结论：按订单达标 | 按订单达标的组合 | Combinations that met the goal by orders |
| 结论：还不能放量 | 还不是能放量的组合：要在后面一轮换上新图再达标一次才算。 | Not ready to scale yet: it has to meet the goal again, with new ads, in a later round. |
| 结论：按加购领先 | 按加购领先的组合：{{labels}}，还没用订单确认。 | Leading by adds to cart: {{labels}}, not yet confirmed by orders. |
| 结论：按点击率领先 | 按链接点击率领先的组合：{{labels}}，还没用订单确认。 | Leading by link click-through rate: {{labels}}, not yet confirmed by orders. |
| 结论：没有 | 这个测试没有找到领先的组合。 | This test found no leading combination. |
| 传报表的设置 | 这一轮按 {{currency}}、{{timezone}} 时区、“{{window}}”归因设置。导出报表时用同样的设置。 | This round is set up for {{currency}}, the {{timezone}} time zone and {{window}} attribution. Export the report with the same settings. |
| 加购列的提示 | 这一轮按加购判，报表里要有加购这一列。在广告管理工具的列设置里加上“加入购物车次数”（英文界面叫 Adds to cart 或 Website adds to cart），再导出一次。店铺没在 Meta 里记录加购的话，这一轮判不了。 | This round is judged by adds to cart, so the report needs an adds-to-cart column. In Ads Manager's column settings, add Adds to cart (or Website adds to cart), then export again. If your store doesn't record adds to cart in Meta, this round can't be judged. |
| 合并的归因问题 | {{count}} 行用的是“{{found}}”归因，这一轮用的是“{{expected}}”。用“{{expected}}”重新导出。 | {{count}} rows use the “{{found}}” attribution, but this round uses “{{expected}}”. Export again with “{{expected}}”.（`_one`：1 row uses …） |
| 主张卡片的标签 | 第 {{ordinal}} 轮赢了 / 输了 / 以后再试 / 还看不出来 / 进行中 | Round {{ordinal}} · won / lost / try again later / can't tell yet / in progress |

中文只用基本键；带 `{{count}}` 的中文句子在 1 时也要读得通。`{{labels}}` 是组名用列表分隔符（`list-comma`）连起来的。原因的每一句由实现者照代码的意思写，两套都写，文案测试钉住每个代码都有。

**Review Focus（这一块）：**
1. 一个标签页停在第 1 轮，第 2 轮已经开了：页面换到第 2 轮时修订号清零重来，看结果、传报表用的是第 2 轮的修订号；拿去测试的进度画面完成或取消时带着 `round_id`，停在旧一轮的得到 `stale_round_revision` 并重读，不会动到别的轮次。
2. 加购轮本轮无结论：没有“建议”，不出现“达标”，有一句为什么；还看不出来而 `remaining` 是 0 的组写原因，不写“还差 0 次”。
3. 评估过时（`current` 为假），或过了结果日期还没有评估：有“看结果 / 再看一次结果”，不是只剩“先到这里”；过时的时候下一步不列出可开的轮次（服务端此时只给 `end`）。
4. 开关打开，打开第 2 步按“留下”建的测试（梯子读出 404 `marketing_ladder_not_found`）：页面和今天一样，没有错误提示；梯子读取因别的原因失败：给“再试一次”，不退回今天的样子。
5. “先到这里”：要确认才结束；连点或没收到回答再点只结束一次（同一个幂等编号）；`ladder_ended`、`stale_marketing_revision` 都重读并说清楚。

### Task F3.1：后端：进行中数字的“还差几次加购”

**Files:** 改 `app/marketing/ad_test_schedule.py`、`app/marketing/ad_test_progress.py`、`app/marketing/ad_test_progress_contracts.py`、`app/marketing/ladder.py`、`app/marketing/ad_tests_api.py`；测试 `tests/test_marketing_adds_to_cart.py`；重新生成 `contracts/openapi/marketai-domain-v1.json`、`web/lib/domain-client/generated/`。

- [ ] **Step 1：写会失败的测试**（`AddsToCartProgressTests`）：
  - 带参数的加购轮：每组 `remaining_adds_to_cart == max(0, 20 − 这一组的加购)`，顶层 `min_adds_to_cart == 20`；加购凑够的组是 0。
  - 冻结协议里 `min_adds_to_cart` 是别的数（例如 30）时，按冻结的数算。
  - 订单轮带参数：两个新字段都是 `None`（现有的 `test_an_order_round_shows_no_adds_even_with_the_flag` 把它们和另外两个一起去掉后再比）。
  - 不带参数：键的集合仍是 `PROGRESS_KEYS`、`COMPARISON_KEYS`（现有断言不改）。
  - `remaining_adds_to_cart(protocol, adds)` 的单元测试：小数向上取整、超过时是 0、协议没有这一项时按 20。
- [ ] **Step 2：跑这几个测试，看它们失败。** `.venv/bin/python -m pytest tests/test_marketing_adds_to_cart.py -q`
- [ ] **Step 3：实现。** 照“这一块定下的”第 1 条；`ladder.outcomes` 改用共用函数，结果不变。两个新字段的文档字符串照 `adds_to_cart` 写（只在 `include_adds_to_cart=true` 时出现，只有加购轮有数），路由的说明里也提一句。
- [ ] **Step 4：重新生成并跑测试。** `python scripts/generate_openapi.py`、`scripts/generate_all.sh`（第二次退出码 0），再跑 `tests/test_marketing_adds_to_cart.py tests/test_marketing_test_progress.py tests/test_marketing_ladder.py tests/test_marketing_ladder_read.py` 和 `python scripts/generate_openapi.py --check`。
- [ ] **Step 5：提交。**

### Task F3.2：梯子测试页的数据

**Files:** 建 `web/lib/tests/ladder-run.ts`、`web/hooks/tests/useLadder.ts`、`web/hooks/ideas/useClaimResults.ts`；改 `web/hooks/tests/useTestInProgress.ts`、`web/hooks/tests/useTestStart.ts`；测试 `web/__tests__/lib/tests/ladder-run.spec.ts`、`web/__tests__/hooks/tests/ladder-run.spec.tsx`，以及拿去测试的进度画面的现有 hook 测试所在的文件（加用例）。

- [ ] **Step 1：写会失败的测试。**
  - `ladder-run.spec.ts`：`estimateText('cost_per_add_to_cart', '6.250000000000', 'USD', 'en')` 是 `$6.25`；`'cpa'` 同样写钱；`'ctr'` 的 `'0.012345000000'` 是 `1.23%`；`null` 是空。五个代码表各自的键和生成的类型（`LadderOutcome`、`MarketingLadderRound['result']`、`['why_not_separated']`、`LadderStep`）一一对应（`satisfies Record<…, true>`）。
  - `useLadder`：开关关掉时不请求；回应 → `ladder`；404 `marketing_ladder_not_found` → `notLadder`、不算 `failed`；500 → `failed`；`end('')` 调用 `endMarketingLadder`，`expectedRevision` 是 `ladder.revision`，`body` 是 `{note: ''}`；没收到回答再调，`actionInstanceId` 相同；成功后重读梯子。
  - `useTestInProgress`：开关打开时进行中数字的请求带 `includeAddsToCart: true`，关掉时不带（和今天一样）；`roundId` 变了以后，命令的 `expectedRevision` 是新一轮的修订号（例如第 1 轮看到过 5，第 2 轮是 1，发出去的是 1）。
  - `useClaimResults`：参数为假时不请求；有数据时返回 `claims`；出错时返回空，不抛。
  - `useStartProgress`：开关打开时完成、取消的 `body` 带 `round_id`；关掉时请求体和今天一样（现有测试不改也要过）。
- [ ] **Step 2：跑这几个测试，看它们失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 2、3、4、9、10、11 条。
- [ ] **Step 4：跑测试。** `npx jest __tests__/lib/tests __tests__/hooks`，再 `npx tsc --noEmit -p .`。
- [ ] **Step 5：提交。**

### Task F3.3：进度条和一轮的结果

**Files:** 建 `web/components/tests/LadderProgress.tsx`、`web/components/tests/LadderRoundResult.tsx`；改两套 `tests.json`、`web/__tests__/locales/ladder-copy.spec.ts`；测试 `web/__tests__/components/tests/ladder-round-result.spec.tsx`。

- [ ] **Step 1：写会失败的测试**（夹具用 Acme Charge 的组名，`MarketingLadderRound` 照生成的类型写全）：
  - `LadderProgress`：最近一轮比主张时“比主张”是 `aria-current="step"`；比讲法时比主张标为做过；下面一行有第几轮、已花、上限、还能开几轮（取 `cap`）；`ended` 时没有当前一步、写“已经结束”。
  - `LadderRoundResult`，加购轮：
    - `winner`：一句话有赢的组名；赢的组“赢了”、另一组“输了”或“以后再试”；有每次加购成本、区间、加购次数；整个结果里没有“goal”“Meets”（中文渲染时没有“达标”）。
    - `no_conclusion` + `uneven_spend`：一句话“没分出胜负”和“花的钱差得太多”那一句。
    - `not_yet` 且 `remaining` 为 3：“还差 3 次加购”；`not_yet` 且 `remaining` 为 0、`reason_codes: ['insufficient_spend']`：写花费的原因，不出现“0”次。
    - `limitations` 原样列出；范围一句在。
  - 点击率轮：`estimate` 写成百分比；没有加购和订单的数字；没有“还差”。
  - 订单轮：状态是“达标 / 没达标 / 还看不出来”；`outcome: 'won'` 的组多一句“和其他组分开了”；一句话 `passed` / `none_passed`。
  - 还没有结果：结果日期之前一句日期、没有按钮；过了结果日期“看结果”按钮，点了调用回调。`current: false`：结果照样显示，加“再看一次结果”。
  - 下一步：`recommended_step: 'expressions'` 时它排第一、标“建议”，没有“本轮无结论”；`next_steps: ['rerun_top_two', 'new_claims', 'end']` 且没有推荐：有“本轮无结论，不推荐哪一个”，两张说明卡，都没有“建议”；比元素的一轮 `['elements', 'end']`：“换一种元素再比一轮”，没有“无结论”的话；传了 `renderStep` 时每张卡里有它给的内容；不是最近一轮时没有下一步。
  - 每张图的数字在折叠里，只作参考。
  - 文案测试：五个代码表的每个代码两套都有。
- [ ] **Step 2：跑测试，看它失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 5.2 和第 6 条，文案照上表。手机宽度：组卡片一列，数字不横向溢出，按钮至少 `min-h-11`。
- [ ] **Step 4：跑测试。** `npx jest __tests__/components/tests __tests__/locales`，再 `npx tsc --noEmit -p .`。
- [ ] **Step 5：提交。**

### Task F3.4：梯子测试的页面

**Files:** 建 `web/components/tests/LadderRun.tsx`、`web/components/tests/LadderEnd.tsx`；改 `web/components/tests/TestInProgress.tsx`、`TestNumbers.tsx`、两套 `tests.json`；测试 `web/__tests__/components/tests/ladder-run.spec.tsx`，`test-in-progress.spec.tsx` 只加用例。

- [ ] **Step 1：写会失败的测试**（开关在 `beforeEach` 打开、`afterEach` 关上；网关模拟今天那几个，加 `getMarketingLadder`、`endMarketingLadder`）：
  - 梯子测试、第 1 轮在跑（加购轮）：有进度条、归因提示（“点击后 1 天”）、这一轮的概要；目前的数字写加购、每次加购成本、“还差 N 次加购才能判（至少 20 次）”，不出现目标、订单、`min_purchases` 的句子；进行中数字的请求带 `includeAddsToCart: true`。
  - 第 2 轮在跑、第 1 轮有结果：前几轮里有第 1 轮的一句话，展开有组卡片；归因提示和上一轮相同时没有“改过来”那一句；第 3 轮（比元素）时有“上一轮用的是……”。
  - 点击率轮：目前的数字只有花费和那一句说明。
  - 订单轮（比元素）：目前的数字和今天一样（目标、订单、还差几单）。
  - 第 1 轮有结果（赢了）：一句话、组卡片、下一步“比讲法”标“建议”；没有 `TestResult` 的“这个结果只关于这几张图”以外的旧句子（`run-result-not-yet` 等不出现）。
  - 过了结果日期没有评估：“看结果”调用 `evaluateMarketingRound`，带这一轮的修订号。
  - 先到这里：点了先出确认，没确认不请求；确认后调用 `endMarketingLadder`（`expectedRevision` 是梯子的修订号、带备注）；连点只发一次；`ladder_ended` 时重读并说已经结束；成功后显示结束后的结论（`standing` 的三种各一个用例）。
  - 开轮以后被打回：提示写张数。
  - `execution_mode: 'mock'`：有示例数据的提示。
  - 新的一轮还没有广告包：那张卡在，进度条和前几轮也在。
  - 第 2 步的测试（梯子 404）：页面和开关关掉时一样，没有进度条，没有错误。梯子读取 500：“再试一次”。
  - 开关关掉：`test-in-progress.spec.tsx` 现有用例不改也要过，`getMarketingLadder` 一次也没调。
- [ ] **Step 2：跑测试，看它失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 5、8 条。`TestInProgress` 在开关打开、读到梯子时放 `LadderRun`，其余照旧；这一轮的各部分从 `Running` 里拆出来给两边共用，第 2 步的输出一字不差。手机宽度：所有新块一列，不横向滚动，按钮至少 `min-h-11`。
- [ ] **Step 4：跑测试。** `npx jest __tests__/components/tests __tests__/hooks/tests __tests__/locales`，再 `npx tsc --noEmit -p .`。
- [ ] **Step 5：提交。**

### Task F3.5：传报表的提示、主张卡片的轮次，完整检查

**Files:** 改 `web/components/tests/ReportUpload.tsx`、`web/components/tests/LadderRun.tsx`（传 `ladder`）、`web/components/ideas/IdeasPage.tsx`、两套 `tests.json`、`ideas.json`；测试 `test-in-progress.spec.tsx`（加用例）、`ladder-run.spec.tsx`、`ideas-page.spec.tsx`。

- [ ] **Step 1：写会失败的测试。**
  - 梯子的加购轮传报表：设置那一句是梯子的说法（“点击后 1 天”归因，不说“下单”）；预检返回 `{row: 1, field: 'adds_to_cart', code: 'required_column_missing'}` 时有加购列的提示，写“加入购物车次数”。
  - 预检返回三行 `row_attribution_mismatch`（其中一行报了两次），`expected: '1-day click'`、`found: '7-day click or 1-day view'`：合并成一行，“2 行”（不同的行号数），两个值原样出现。
  - 第 2 步的测试（开关关掉，或梯子 404）：同样的问题仍一行一个，设置那一句和今天一样。
  - 广告想法页（开关打开）：`listMarketingClaimResults` 给第 1 个主张 `[{ordinal: 2, outcome: 'won'}, {ordinal: 1, outcome: 'retry_later'}]`（同一个测试）、第 2 个主张一个更早的测试的轮次：第 1 个主张有“第 2 轮赢了”“第 1 轮以后再试”；`outcome: null` 是“进行中”；读不到时没有标签、页面照常；开关关掉时不请求（现有测试不改也要过）。
- [ ] **Step 2：跑测试，看它失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 7、9 条。
- [ ] **Step 4：完整检查。** `make web-verify`（退出码 0）。
- [ ] **Step 5：提交。**

手机宽度和 F1、F2 一样证明：Jest 断言窄屏的样式类，另由主持人在本地 Compose 栈（两个开关都打开，Controlled Mock）用 375 px 走一遍梯子测试的测试页（进行中、传报表的提示、先到这里；能把这一轮挪到过去时也看结果和下一步），截图只留在本地。

## F4：前端：下一轮的出图、新图质检、开始第 N 轮、提高上限

开关 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` 打开时，梯子测试的测试页上，最近一轮出了结果以后，F3 的每张下一步说明卡多一个按钮；点开以后就在卡片里接着做这一步（设计 §5.5–§5.7、§5.9、§5.11）：
- **比讲法**：选再想几种讲法；一个按钮做完起草、出图（新讲法每种 2 张，已有的讲法补到 2 张）和自动检查。
- **比元素**：选换场景、人物还是标题；一个按钮写 2 个版本、从原样的每张图各出一张，再做自动检查。
- 新图出好以后，去广告想法页质检。
- **开始第 N 轮**：这一轮花多少、投多久，看报价；钱或轮数不够时就地提高上限；开始以后接上第 2 步的“拿去测试”进度画面，做检查和广告包。
- **前两名再比一轮**、**换新主张重测**：不出图，直接开始第 N 轮；换新主张时可以加回上一轮的其他主张。

开关关掉时，测试页和今天一字不差。开关打开时，第 2 步按“留下”建的测试也一字不差。

后端已有（L5、L6、L7）：`get_marketing_ladder_round_quote`、`start_marketing_ladder_round`、`raise_marketing_test_cap`、`get_marketing_ladder_generation_quote`，以及广告想法的起草、出图准备、预览、出图、检查接口；网关方法、生成的类型和网页这一层的放行都在。**这一块不改后端**，接口数仍是 292。

**这一块定下的：**
1. **入口。** `LadderRun` 给最近一轮的 `LadderRoundResult` 传 `renderStep`：每张下一步卡片（`expressions`、`elements`、`rerun_top_two`、`new_claims`；`end` 仍是 `LadderEnd`）多一个按钮，点了在这张卡片里展开 `LadderNextRound`，同一时间只展开一张。
   - 展开哪一步、选了哪种元素，写在网址的查询参数里（`next`、`element`，`router.replace` 浅替换）。刷新、从广告想法页按“返回”回来，都还展开着。
   - 只在 F3 给卡片的时候才有按钮：梯子没结束、最近一轮有结果、`current` 为真。
2. **出图的报价读两次。**
   - 第一次 `count=0`，看已经有什么：
     - 比讲法：有讲法的 `in_latest_round` 为假，就是已经起草过（多半是上次做到一半）；
     - 比元素：`versions` 不为空，就是这种元素的版本已经写过。
   - 没开始过：比讲法让用户选再想几种（1–3，默认 2；“加上已有的 N 种，第 M 轮比 N+k 种讲法”）；比元素固定 2 个版本。按选的数再读一次报价，按钮写它的 `maximum_cost`。
   - 开始过：不再起草，只做剩下的。按钮按报价里还要做的说：补图写“补出还差的 N 张图”；只剩检查时写“检查新图”。
   - 报价的 `steps` 里没有一项的 `quantity` 大于 0：图都做好了，只给质检入口。
   - 报价本身没有 hash，只是按钮上的数（L6 第 3 条）；每次付费调用各自确认自己的报价，这一块不改。
3. **一次点击做完一遍（`useLadderMake`）。** 每一步都按服务器现在的状态算，不在页面上记“做到哪了”：
   1. 要起草时（`count > 0`），读策划报价（`get_marketing_capabilities` 的 `paid.quote_hash`；演示模式传空字符串），调 `start_marketing_ideas_planning`。
      - If-Match 广告想法的修订号；`strategy_language` 用广告想法的；`execution_mode` 用出图报价的。
      - 比讲法的 `addition` 是 `{kind: "expression", angle_id: claim_id, count, executions: 2}`；比元素的是 `{kind: "element_versions", angle_id: claim_id, expression_id, element, count: 2}`。
      - 一直等到广告想法的 `latest_call` 不再是 `queued`、`running`。`failed` 就停下，写出它的 `error_code`。`uncertain`（结果要核对）不等：停下，用 `error-planning_in_progress` 的文案，用户之后再点时报价会说明情况。
   2. 重读广告想法和 `count=0` 的报价。
   3. 准备出图草稿 `prepare_marketing_ideas_generation`：
      - If-Match 广告想法现在的修订号；`provider`、`model` 取报价的 `image_provider`、`image_model`，不用用户在广告想法页上选的；`aspect_ratio: "4:5"`、`image_size: "1K"`、`variants: 1`；比元素加 `base_asset_version_ids`（报价的）。
      - 被拒 `ideas_drafts_already_prepared`：这个修订号已经用别的出图设置准备过草稿（多半是用户在广告想法页上出过图）。停下，写出这个拒绝的文案。
   4. 逐张出图，每张一次 `getGenerationDraft` → `createGenerationPreview`（If-Match 草稿修订号）→ `submitGenerationRun`（If-Match `preview.draft_revision`，带 `preview_id`、`preview_hash`）：
      - 比讲法：报价的每种讲法出 `missing` 张，都用这种讲法组合的草稿（同一份草稿再提交一次，就是“原样再出一张”）。
      - 比元素：每个版本，在它的 `missing_from` 里每张原样图出一张。草稿按“版本 × 请求里原样图的顺序”列出（L7 第 5 条），按这个顺序对上原样图，不再逐份读。
      - 找不到对应草稿的，算作“没出来”。
   5. 等图：重读广告想法，直到这一遍提交的组合在 `pending` 里没有 `queued`、`running`；有 `failed` 的，记下几张没出来。
   6. 检查：读检查报价（`execution_mode` 用出图报价的）。`quantity > 0` 时调 `start_marketing_ideas_checks`，带它的 `quote_hash`，不等检查做完。
   7. 重读 `count=0` 的报价。还有 `missing` 的图，就说“还有 N 张没出来，可以再试一次”，按钮回到补图。不自动再来一遍。

   其他约定：
   - 每个命令用 `useRunner`，身份里带上修订号、草稿编号或预览编号。没收到回答时，再点一次用同一个幂等编号。
   - 一遍没做完不能再点，组件里用一个 ref 挡住。
   - 等待时每 `IDEAS_POLL_MS`（3 秒）读一次 `get_marketing_ideas`，读到的写进 `ideasProjectKey` 的缓存。组件卸载就停。
   - 中途离开页面，这一遍就停了。回来时 `count=0` 的报价把正在出的图算作已有（L6），不会重复出图；起草还在跑时，报价说 `planning_in_progress`，广告想法会接着轮询，读完了报价跟着重读。
4. **演示模式（Controlled Mock）。** 梯子测试是演示模式（`ladder.execution_mode === "mock"`）时，每一步都按出图报价的 `execution_mode` 走：起草 `execution_mode: "mock"`、`quote_hash: ""`；出图用报价的 `mock` 模型；检查报价和检查都用 `mock`。广告想法页现有的 hooks 只走自己的密钥，不改；这一块直接调网关。L7 写过：演示模式里同一份草稿再提交一次，出来的图一模一样，会被复用。所以演示里第 2 张常常出不来。第 3 条第 7 步的“还有 N 张没出来”正好说明这件事，不循环。
5. **质检入口。** 图做好以后（第 2 条“只给质检入口”，或一遍做完）：一句“新图出好了，到广告想法页逐张质检：通过的才会进这一轮”，加一个链接到广告想法页。测试页不数质检的张数：开始第 N 轮的报价列出每组、每组几张图，那就是会进这一轮的。
6. **开始第 N 轮（`LadderRoundStart`）。**
   - **问题**：这一轮花多少（必填，大于 0）、投多久（默认 7 天，7–90）。开始日期不问，用服务器的默认（明天），报价写出起止日期和大约出结果的日期。比元素带上第 1 条选的元素，没选元素时不报价。换新主张时带上加回来的主张（第 8 条）。
   - **报价** `useLadderRoundQuote(testId, answers, signature)`：照 `useQuote` 防抖。`signature` 是梯子的修订号加一个“回到页面”的计数：窗口重新获得焦点、页面重新可见时加 1（照 `LadderStart` 的写法），从广告想法页质检回来时报价会重读。
   - **报价栏**：用 `QuotePanelShell`，新加两个可选参数 `startLabel(cost)`、`startFreeLabel`（不传时和今天一样）。按钮写“开始第 N 轮 · 最多 $X”，X 是 `checks.maximum_cost`。内容 `LadderRoundQuote`：
     - 这一轮比什么、几组；
     - 每组一行：名字、几张图、这组的预算；
     - “没通过质检的图不进这一轮”；
     - 判法和归因（`ladder-metric-*`、`ladder-window-*`）；
     - 起止和出结果的日期；
     - 钱够不够：`tier` 和 `needed_budget`、`suggested_subjects`，再加一句按什么估的（`estimate_source`）；
     - 整个测试的钱和轮数（报价里的 `cap`）；
     - 服务器的局限说明，照原文显示。
   - **不能开始时**：
     - `ads_not_exportable`：用现有的 `ladder-unavailable-ads_not_exportable`，链接到 `?check=1`；
     - `ads_not_passed`、`no_new_claims`、`ideas_not_ready`、`ladder_groups_too_few`：给原因的文案（`error-<code>`）和广告想法页的链接；
     - `ladder_budget_short`、`ladder_rounds_used_up`、`plan_invalid` 且 `plan_error = small_round_budget_exceeds_media_budget`：给原因，再在下面展开提高上限（第 7 条）；
     - 其余：只给原因。
   - **开始** `useLadderRoundStart(testId).start({quote, answers})`：
     - If-Match 是 `quote.test_revision`；`asset_version_ids` 是 `quote.subjects` 全部图编号的并集，排好序。
     - 成功：`run.refresh()`（会重读梯子），再 `router.push(takeHref)`。“拿去测试”的进度画面接着等检查、带 `round_id` 生成广告包，做完回到测试页，和第 1 轮一样。
     - 被拒 `ladder_round_quote_changed`、`stale_marketing_revision`：重读梯子和报价，用 `StartNotice` 说“变了，再看一遍”。其余拒绝写原因；没收到回答写 `run-no-answer`，再点用同一个幂等编号。
7. **提高上限（`LadderCap`）。** 只在第 6 条那三种原因下出现：
   - 输入整个测试的总预算和最多几轮，备注可不填（最多 1000 字）。
   - 预填（`capPrefill`）：
     - 总预算 = max(现在的总预算, 已花 + 这一轮的预算)，向上取整到元；
     - 轮数 = 现在的上限，`ladder_rounds_used_up` 时加 1。
   - 按钮“提高上限”（不花钱）。`useRaiseCap(testId).raise(...)`，If-Match 是 `ladder.revision`。
   - 成功后重读梯子（`ladderKey`）。报价的 `signature` 带梯子的修订号，所以报价也跟着重读。然后写一句“上限已提高到 …”。
   - 被拒：`cap_lowered`、`cap_not_raised`、`cap_below_spent` 写原因；`stale_marketing_revision` 重读梯子，说页面刚更新过。
   - 提高上限的回应只有 `MarketingLadderCap`，新的修订号只在 ETag 里，所以一定要重读梯子再开始。
8. **换新主张重测。**
   - 卡片里先说：先到广告想法页加新主张、给它的图质检；这一轮带上新主张和上一轮成绩最好的两个。给一个去广告想法页的链接。
   - 下面是开始第 N 轮。另外可以勾选加回上一轮的其他主张：上一轮不在 `top_two` 里的组，一组一个主张，名字用组的 `label`。主张编号用这组第一个组合的 `angle_id`，从广告想法的组合里查。
   - 勾了的主张编号作为 `claim_ids` 进报价和开始。前两名已经带上了，不再给勾（L5 的暂缓项）。
9. **前两名再比一轮。** 卡片里一句“成绩最好的两组原样再比一轮：A、B”，名字取 `top_two` 对应的组。下面直接是开始第 N 轮。
10. **比元素之后再比一种元素。** `next_steps` 在比元素的一轮之后还给 `elements`。服务器不记以前换过哪种元素，页面也不猜：照样三选一，报价列出这一轮的组，用户能看到。原样始终是比讲法赢的那种讲法（L5、L7）。
11. **取消后面几轮的说法。** “拿去测试”的进度画面（`TestStartProgress`）里，梯子测试的第 2 轮及以后（`useLadder(testId)` 读到的 `rounds.length > 1`），取消的说明换成新键 `ladder-cancel-ends-test`：取消这一轮整个测试就结束，前几轮的结果留着。第 1 轮仍用 F2 的 `ladder-cancel-help`。
12. **代码的文案都钉住。** `web/lib/tests/ladder-next.ts` 的 `LADDER_ELEMENTS`（`scene`、`person`、`headline`）照 `LADDER_COMPARES` 写成穷举的 `Record`，`ladder-copy.spec.ts` 加上 `ladder-element-*`、`ladder-element-in-sentence-*`。加购、点击率轮会用到的新文案（`ladder-round-start-*`、`ladder-make-*`）加进 `NO_GOAL_KEYS`，不出现“达标”和 goal。出图报价的 `openai_key_required` 没有 `error-` 文案，用新键 `ladder-make-openai_key_required`（不放在 `common.json`：没有接口抛这个代码，`error-codes.spec` 不收）。其余原因都用现有的 `error-<code>`。
13. **不在这一块：** 端到端（Z）；测试记录、总览上梯子测试的说法；广告想法页按主张过滤、只看没质检的图；后端的任何改动。

**这一块要防的**（每条的测试写在所属任务里）：
1. 连点出图按钮，或者没收到回答再点：只做一遍，同一个幂等编号（F4.2）。
2. 出图做到一半离开、再回来：不重复起草，正在出的图不再出一遍（F4.2：`count=0` 续做）。
3. 在广告想法页质检完回来：开始第 N 轮的报价重读，不拿旧报价开始（F4.4）。
4. 另一个标签页刚提高了上限，或刚开了下一轮：提高上限、开始都被 `stale_marketing_revision` 挡住，页面重读（F4.4）。
5. 演示模式的梯子：不发出 `byok` 的起草、检查，也不用用户的出图服务（F4.2）。

**Files:**
- Create：
  - `web/lib/tests/ladder-next.ts`；
  - `web/hooks/tests/useLadderNext.ts`（报价、开始、提高上限）、`web/hooks/tests/useLadderMake.ts`（出图的一遍）；
  - `web/components/tests/LadderMake.tsx`、`LadderRoundStart.tsx`（含 `LadderRoundQuote`）、`LadderCap.tsx`、`LadderNextRound.tsx`；
  - 测试：`web/__tests__/lib/tests/ladder-next.spec.ts`、`web/__tests__/hooks/tests/ladder-next.spec.tsx`、`web/__tests__/hooks/tests/ladder-make.spec.tsx`、`web/__tests__/components/tests/ladder-make.spec.tsx`、`ladder-round-start.spec.tsx`、`ladder-next-round.spec.tsx`。
- Modify：
  - `web/hooks/tests/useTestQuote.ts`（`useLadderRoundQuote`）；
  - `web/components/tests/TestQuotePanel.tsx`（两个可选参数）、`LadderRun.tsx`、`TestInProgress.tsx`（传 `ideasHref`）、`TestStartProgress.tsx`；
  - `web/locales/{en,zh-CN}/tests.json`；
  - 测试：`web/__tests__/locales/ladder-copy.spec.ts`、`web/__tests__/components/tests/ladder-run.spec.tsx`（只加）、“拿去测试”进度画面的测试（只加）。
- 没有迁移；后端不变；接口数不变。

**Interfaces:**
- Consumes：
  - L5：`gateway.getMarketingLadderRoundQuote({workspaceSlug, testId, query})`、`startMarketingLadderRound({workspaceSlug, actionInstanceId, testId, expectedRevision, body})`、`raiseMarketingTestCap({…, expectedRevision, body: {media_budget, max_small_rounds, note}})`（回应 `MarketingLadderCap`）；类型 `MarketingLadderRoundQuote`、`MarketingLadderRoundAnswers`、`MarketingLadderCap`。
  - L6、L7：`gateway.getMarketingLadderGenerationQuote({workspaceSlug, testId, query: {kind, count, element?}})`，类型 `MarketingLadderGenerationQuote`（`claim_id`、`expression_id`、`element`、`base_asset_version_ids`、`versions[{combination_id, value, images, missing, missing_from}]`、`ways_of_telling[{expression_id, combination_id, images, missing, in_latest_round}]`、`steps[{step, quantity, unit_maximum, maximum_cost}]`、`image_provider`、`image_model`、`execution_mode`、`maximum_cost`、`available`、`unavailable_reason`）；`IdeasAddition` 的 `count`、`executions`、`expression_id`、`element`；`PrepareIdeasGeneration.base_asset_version_ids`。
  - 新开头：`gateway.getMarketingCapabilities`、`startMarketingIdeasPlanning`、`getMarketingIdeas`、`prepareMarketingIdeasGeneration`、`getGenerationDraft`、`createGenerationPreview`、`submitGenerationRun`、`getMarketingIdeasChecksQuote`、`startMarketingIdeasChecks`；`ideasProjectKey`、`IDEAS_POLL_MS`、`useIdeasProject`；`costLabel`（`web/lib/ideas/first-batch-view.ts`）。
  - F2：`useRunner`、`problemParams`、`TestCommandOutcome`；`QuotePanelShell`、`TierBar`、`UnavailableNote`；`Question`、`MoneyInput`、`DaysQuestion`、`StartNotice`、`SECTION`（`TakeFormParts.tsx`）；`LADDER_METRICS`、`LADDER_WINDOWS`。
  - F3：`LadderRoundResult` 的 `renderStep`；`LadderRun`；`useLadder`、`ladderKey`；`useTestInProgress` 的 `refresh`；`useClaimResults` 不用（第 8 条用这一轮的组）。
- Produces（Z 用这些名字）：
  - `ladder-next.ts`：
    - `type NextKind = 'expressions' | 'elements' | 'rerun_top_two' | 'new_claims'`、`type LadderElement = 'scene' | 'person' | 'headline'`、`LADDER_ELEMENTS: Record<LadderElement, true>`；
    - `RoundForm {budget: string; days: string; claimIds: string[]}`、`ROUND_DEFAULT_DAYS = '7'`；
    - `roundFormProblems(form) -> {budget?: 'required' | 'invalid'; days?: 'required' | 'invalid'}`；
    - `roundAnswersOf(kind, form, element) -> MarketingLadderRoundAnswers | null`（有问题、或比元素没选元素时为 `null`）、`roundQueryOf(answers)`；
    - `capPrefill(cap, reason, roundBudget) -> {budget: string; rounds: string}`；
    - `type MakeMode = 'fresh' | 'resume' | 'done'`、`makeMode(kind, zero) -> MakeMode`；
    - `picturesToMake(quote, drafts) -> {combinationId: string; draftId: string}[]`（找不到草稿的不列，另给 `unmatched: number`）；
    - `addBackCandidates(latest, angleOf) -> {angleId: string; label: string}[]`。
  - `useLadderNext.ts`：`useLadderGenerationQuote(testId, query, signature) -> QuoteState<GenerationQuote>`、`useLadderRoundStart(testId).start({quote, answers}) -> Promise<TestCommandOutcome<MarketingLadder>>`、`useRaiseCap(testId).raise({revision, mediaBudget, maxRounds, note}) -> Promise<TestCommandOutcome<MarketingLadderCap>>`（成功后重读 `ladderKey`）。
  - `useTestQuote.ts`：`useLadderRoundQuote(testId, answers, signature) -> QuoteState<MarketingLadderRoundQuote>`。
  - `useLadderMake(ladder, kind, element, count) -> {zero, quote, mode, claimName, stage, made: {done, total}, missing, problem, uncertain, run()}`；`stage` 是 `'idle' | 'drafting' | 'preparing' | 'making' | 'waiting' | 'checking' | 'done' | 'stopped'`。
  - 组件：`LadderMake({ladder, kind, element})`、`LadderRoundStart({ladder, kind, element, run, takeHref, ideasHref})`、`LadderCap({ladder, quote})`、`LadderNextRound({ladder, step, run, takeHref, ideasHref})`；`LadderRun` 多一个参数 `ideasHref`。

**文案**（两套，键一一对应；中文照设计，英文是这里定的；`_one` 照 F3 的做法两套都写）：

| 键 | 中文 | English |
| --- | --- | --- |
| `ladder-step-open-expressions` | 比讲法 | Compare ways of telling |
| `ladder-step-open-elements` | 比元素 | Compare elements |
| `ladder-step-open-elements-again` | 换一种元素 | Change another element |
| `ladder-step-open-rerun_top_two` | 前两名再比一轮 | Rerun the top two |
| `ladder-step-open-new_claims` | 换新主张重测 | Test new claims |
| `ladder-step-close` | 收起 | Close |
| `ladder-element-scene` / `-person` / `-headline` | 场景（背景）/ 人物 / 标题 | Scene (background) / Person / Headline |
| `ladder-element-in-sentence-scene` / `-person` / `-headline` | 场景 / 人物 / 标题 | scene / person / headline |
| `ladder-element-question` | 换哪一种？ | What to change? |
| `ladder-make-count-question` | 再想几种讲法？ | How many new ways of telling? |
| `ladder-make-ways-total` | 加上已有的 {{existing}} 种，第 {{ordinal}} 轮比 {{total}} 种讲法。 | With the {{existing}} you have, round {{ordinal}} compares {{total}} ways of telling. |
| `ladder-make-expressions` | 给“{{claim}}”再想 {{count}} 种讲法，并补齐每种 2 张 · 最多 {{cost}} | Think of {{count}} more ways of telling “{{claim}}” and make 2 ads of each · at most {{cost}}（`_one`：1 more way） |
| `ladder-make-elements` | 换{{element}}做 2 个版本 · 最多 {{cost}} | Make 2 versions with a new {{element}} · at most {{cost}} |
| `ladder-make-elements-note` | 每个版本从原样的 {{count}} 张图各改一次，只换{{element}}，其余不变。 | Each version changes only the {{element}}, once in each of the {{count}} original ads; everything else stays.（`_one`） |
| `ladder-make-missing` | 补出还差的 {{count}} 张图 · 最多 {{cost}} | Make the {{count}} missing ads · at most {{cost}}（`_one`） |
| `ladder-make-checks` | 检查新图 · 最多 {{cost}} | Check the new ads · at most {{cost}} |
| `ladder-make-drafting-expressions` | 正在想新的讲法…… | Writing the new ways of telling… |
| `ladder-make-drafting-elements` | 正在写新版本…… | Writing the new versions… |
| `ladder-make-making` | 正在出图：{{done}} / {{total}} | Making ads: {{done}} of {{total}} |
| `ladder-make-waiting` | 等图出来…… | Waiting for the ads… |
| `ladder-make-checking` | 图出来了，正在做自动检查。 | The ads are made and being checked. |
| `ladder-make-still-missing` | 还有 {{count}} 张没出来，可以再试一次。 | {{count}} ads didn't come out. You can try again.（`_one`） |
| `ladder-make-done` | 新图出好了。到广告想法页逐张质检：通过的才会进这一轮。 | The new ads are made. Review them on the ad ideas page: only ads that pass go into the round. |
| `ladder-make-review` | 去质检新图 | Review the new ads |
| `ladder-make-openai_key_required` | 出图要先在设置里填上 OpenAI 的密钥。 | Add your OpenAI key in settings before making ads. |
| `ladder-round-start-title` | 开始第 {{ordinal}} 轮 | Start round {{ordinal}} |
| `ladder-round-start-budget` | 这一轮花多少 | This round's budget |
| `ladder-round-start-days` | 投多久（天） | How many days |
| `ladder-round-start-idle` | 填上这一轮的预算和天数，就能看到报价。 | Enter this round's budget and days to see the quote. |
| `ladder-round-start-element-needed` | 先在上面选换哪一种。 | Choose what to change above first. |
| `ladder-round-start-button` | 开始第 {{ordinal}} 轮 · 最多 {{cost}} | Start round {{ordinal}} · at most {{cost}} |
| `ladder-round-start-button-free` | 开始第 {{ordinal}} 轮 | Start round {{ordinal}} |
| `ladder-round-start-group` | {{title}} · {{count}} 张图 · {{budget}} | {{title}} · {{count}} ads · {{budget}}（`_one`） |
| `ladder-round-start-left-out` | 没通过质检的图不进这一轮。 | Ads that haven't passed review stay out of this round. |
| `ladder-round-start-dates` | {{start}} 开始，{{end}} 结束，大约 {{result}} 出结果。 | Runs {{start}} to {{end}}; the result is due around {{result}}. |
| `ladder-round-start-estimate-last_round` | 够不够按上一轮实际的花费估。 | “Enough” is estimated from the last round's actual costs. |
| `ladder-round-start-estimate-target` | 够不够按目标每单成本估。 | “Enough” is estimated from the target cost per order. |
| `ladder-round-start-tier-enough` | 这一轮的钱应该够把各组分开。 | This round's money should be enough to tell the groups apart. |
| `ladder-round-start-tier-direction` | 够看出方向，不一定分得出胜负。要分得开，这一轮大约要 {{needed}}。 | Enough to show a direction, maybe not a clear winner. Telling them apart needs about {{needed}}. |
| `ladder-round-start-tier-rough` | 多半太少，分不开。这一轮大约要 {{needed}}，或者少比几组（{{count}} 组）。 | Probably too little to tell them apart. It needs about {{needed}}, or compare fewer ({{count}}). |
| `ladder-round-start-cap` | 整个测试已花 {{spent}}，上限 {{budget}}，还剩 {{remaining}}；还能开 {{count}} 轮。 | {{spent}} of the {{budget}} cap spent, {{remaining}} left; {{count}} more rounds allowed.（`_one`） |
| `ladder-round-start-plan-cap-exceeded` | 这一轮的预算超过了整个测试的上限。提高上限，或者降低这一轮的预算。 | This round's budget is more than the test's total cap. Raise the cap, or lower this round's budget. |
| `ladder-round-new-claims-body` | 先到广告想法页加新主张，给它的图质检。这一轮带上新主张和上一轮成绩最好的两个。 | First add new claims on the ad ideas page and review their ads. This round takes the new claims and the last round's two best. |
| `ladder-round-new-claims-link` | 去加新主张 | Add claims |
| `ladder-round-add-back` | 加回上一轮的其他主张（可不选） | Add back other claims from the last round (optional) |
| `ladder-round-rerun-body` | 成绩最好的两组原样再比一轮：{{names}}。 | The two best groups compete again with the same ads: {{names}}. |
| `ladder-cap-title` | 提高上限 | Raise the cap |
| `ladder-cap-budget` | 整个测试的总预算 | Total budget for the whole test |
| `ladder-cap-rounds` | 最多几轮 | Most rounds |
| `ladder-cap-note` | 备注（可不填） | Note (optional) |
| `ladder-cap-help` | 提高上限会留一条记录；已经开过的轮次不变。 | Raising the cap is recorded; rounds already started don't change. |
| `ladder-cap-raise` | 提高上限 | Raise the cap |
| `ladder-cap-raised` | 上限已提高到 {{budget}}、最多 {{count}} 轮。 | The cap is now {{budget}} over at most {{count}} rounds.（`_one`） |
| `ladder-cancel-ends-test` | 这是梯子测试的后面一轮：取消它，整个测试就结束了，前几轮的结果留着，之后不能再开下一轮。 | This is a later round of the ladder: cancelling it ends the whole test. Earlier rounds' results stay, and no further round can start. |

### Task F4.1：数据：下一轮的表单、报价、开始和提高上限

**Files:** `web/lib/tests/ladder-next.ts`、`web/hooks/tests/useLadderNext.ts`、`web/hooks/tests/useTestQuote.ts`；测试 `web/__tests__/lib/tests/ladder-next.spec.ts`、`web/__tests__/hooks/tests/ladder-next.spec.tsx`。

- [ ] **Step 1：写失败的测试。**
  - `roundFormProblems`：空预算 `required`，`0`、`-1`、`abc` 是 `invalid`；天数 `6`、`91`、`7.5` 是 `invalid`，`7`、`90` 没问题。
  - `roundAnswersOf`：`elements` 没有元素时是 `null`；`new_claims` 带 `claim_ids`，其他种类不带；`rerun_top_two` 不带 `element`。
  - `roundQueryOf`：`claim_ids` 是数组，`round_budget`、`duration_days` 是字符串。
  - `capPrefill`：预算不够时 = 已花 + 这一轮，向上取整，且不低于现在的；`ladder_rounds_used_up` 时轮数 +1；其他原因不加。
  - `makeMode`：比讲法有 `in_latest_round: false` 的讲法、还有要做的步骤是 `resume`，没有要做的是 `done`，全是 `true` 是 `fresh`；比元素按 `versions` 是否为空，同理。
  - `picturesToMake`：
    - 比讲法：一种讲法 `missing: 2`，列两次同一份草稿；
    - 比元素：两个版本、两张原样图、`missing_from` 只有第二张，取每个版本的第二份草稿；
    - 草稿缺了算进 `unmatched`。
  - `addBackCandidates`：不列 `top_two` 里的组；名字是组的 `label`；编号查不到的跳过。
  - hooks（mock 网关）：
    - `useLadderRoundQuote` 以 `claim_ids` 数组查询；`signature` 变了重读。
    - `useLadderRoundStart.start` 的 If-Match 是 `quote.test_revision`，`asset_version_ids` 是 subjects 的并集、排好序；没收到回答再调，用同一个 `actionInstanceId`。
    - `useRaiseCap.raise` 的 If-Match 是传入的修订号；成功后重读 `ladderKey`。
    - `useLadderGenerationQuote` 的查询带 `kind`、`count`，比元素带 `element`。
- [ ] **Step 2：跑测试，确认失败。** `cd web && npx jest __tests__/lib/tests/ladder-next.spec.ts __tests__/hooks/tests/ladder-next.spec.tsx`。
- [ ] **Step 3：实现。** 照“这一块定下的”第 2、6、7、8 条和 Interfaces；`useLadderRoundQuote`、`useLadderGenerationQuote` 用 `useTestQuote.ts` 里的 `useQuote`（`useLadderGenerationQuote` 可以放在 `useTestQuote.ts` 再由 `useLadderNext.ts` 转出，免得把 `useQuote` 导出）。
- [ ] **Step 4：跑测试，确认通过。** 另跑 `cd web && npx tsc --noEmit -p .`。
- [ ] **Step 5：提交。**

### Task F4.2：出图的一遍（`useLadderMake`）

**Files:** `web/hooks/tests/useLadderMake.ts`；测试 `web/__tests__/hooks/tests/ladder-make.spec.tsx`。

- [ ] **Step 1：写失败的测试**（mock 网关，`jest.useFakeTimers()`）：
  - **比讲法，第一次**：调用依次是策划报价 → `startMarketingIdeasPlanning`，`addition` 是 `{kind: 'expression', angle_id, count: 2, executions: 2}`、If-Match 是广告想法的修订号 → 等 `latest_call` 做完 → `prepareMarketingIdeasGeneration`，`provider`、`model` 是报价的 → 每张图一次 `getGenerationDraft`、`createGenerationPreview`、`submitGenerationRun` → 等 `pending` 清空 → 检查报价 → `startMarketingIdeasChecks`。`stage` 最后是 `done`。
  - **比元素**：`addition` 是 `element_versions`，带 `expression_id`、`element`、`count: 2`；准备草稿带 `base_asset_version_ids`；只给 `missing_from` 里的原样图出图。
  - **续做**（`count=0` 的报价 `mode === 'resume'`）：不调策划，从准备草稿开始。
  - **演示模式**：报价 `execution_mode: 'mock'` 时，起草的 `execution_mode` 是 `'mock'`、`quote_hash` 是 `''`，检查报价和检查都用 `mock`，没有一个请求带 `'byok'`。
  - **起草失败**：`latest_call.state === 'failed'` 时停在 `stopped`，`problem.code` 是它的 `error_code`，不准备草稿。
  - **有图没出来**：`pending` 里有 `failed`，或一遍做完 `count=0` 的报价还有 `missing`，`missing` 是那个数，`stage` 是 `stopped`，不自动再来一遍。
  - **`ideas_drafts_already_prepared`**：停下，`problem.code` 是它。
  - **连点**：一遍没做完时再调 `run()`，不多发一个请求。
  - **没收到回答**：`submitGenerationRun` 抛错一次，再 `run()` 时用同一个 `actionInstanceId`。
  - **卸载**：等待中卸载后，不再读 `getMarketingIdeas`。
- [ ] **Step 2：跑测试，确认失败。** `cd web && npx jest __tests__/hooks/tests/ladder-make.spec.tsx`。
- [ ] **Step 3：实现 `useLadderMake(ladder, kind, element, count)`。** 照“这一块定下的”第 2–4 条。广告想法用 `useIdeasProject(ladder.source_project_id)`，两次报价的 `signature` 取广告想法的修订号、广告数、`pending` 的状态和 `latest_call` 的状态。
- [ ] **Step 4：跑测试，确认通过。** 另跑 `tsc`。
- [ ] **Step 5：提交。**

### Task F4.3：出图卡片（`LadderMake`）

**Files:** `web/components/tests/LadderMake.tsx`、两套 `tests.json`（`ladder-make-*`、`ladder-element-*`）；测试 `web/__tests__/components/tests/ladder-make.spec.tsx`。

- [ ] **Step 1：写失败的测试**（mock `useLadderMake` 的网关，或直接 mock 这个 hook）：
  - 比讲法、`fresh`：有 1–3 的选择，默认 2；“加上已有的 2 种，第 2 轮比 4 种讲法”；按钮文字带主张名和报价的最高费用；改成 3 时按钮跟着变。
  - `resume`：没有选择，按钮是“补出还差的 N 张图”；只剩检查时是“检查新图”。
  - `done`：没有按钮，有“新图出好了”和去广告想法页的链接。
  - 进行中的每个 `stage` 各一句（`role="status"`）；`stopped` 带“还有 N 张没出来”或拒绝的原因。
  - 不可用：按钮禁用，写原因；`openai_key_required` 用 `ladder-make-openai_key_required`。
  - 比元素：没选元素时不显示按钮；选了“场景”，按钮“换场景做 2 个版本 · 最多 $X”，下面一句原样几张。
  - 手机宽度：按钮 `min-h-11`、`w-full`（照 F2 的写法断言样式类）。
- [ ] **Step 2：跑测试，确认失败。**
- [ ] **Step 3：实现。** 文案照本节的表。
- [ ] **Step 4：跑测试，确认通过。** 另跑 `tsc` 和 `npx jest __tests__/locales`。
- [ ] **Step 5：提交。**

### Task F4.4：开始第 N 轮和提高上限（`LadderRoundStart`、`LadderCap`）

**Files:** `web/components/tests/LadderRoundStart.tsx`、`LadderCap.tsx`、`TestQuotePanel.tsx`、两套 `tests.json`（`ladder-round-start-*`、`ladder-round-*`、`ladder-cap-*` 的新键）；测试 `web/__tests__/components/tests/ladder-round-start.spec.tsx`。

- [ ] **Step 1：写失败的测试：**
  - 预算没填时报价栏写 `ladder-round-start-idle`，不请求报价；填了以后按钮“开始第 2 轮 · 最多 $X”。
  - 报价内容：每组一行（名字、几张图、预算）、日期、判法和归因、钱够不够（三种 `tier` 各一例）、`cap` 一行、局限说明原文。
  - 加购轮的内容里没有 “goal”“Meets”。
  - `ads_not_exportable` 有到 `?check=1` 的链接；`no_new_claims` 有到广告想法页的链接。
  - `ladder_budget_short` 时展开提高上限，预填照 `capPrefill`；提高成功后重读梯子，写“上限已提高到 …”，报价跟着重读。
  - `ladder_rounds_used_up` 时轮数预填加 1；`cap_below_spent` 写原因。
  - 开始：请求照 F4.1；成功后先 `run.refresh()` 再 `router.push(takeHref)`；`ladder_round_quote_changed` 显示 `StartNotice` 并重读；没收到回答写 `run-no-answer`。
  - 回到页面（派发 `visibilitychange`）后报价重读。
  - `QuotePanelShell` 不传新参数时，按钮文字和今天一样（第 2 步的报价栏测试不改，照样通过）。
- [ ] **Step 2：跑测试，确认失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 6、7 条。
- [ ] **Step 4：跑测试，确认通过。** 另跑 `tsc`、`npx jest __tests__/components/tests __tests__/locales`。
- [ ] **Step 5：提交。**

### Task F4.5：接到测试页上，完整检查

**Files:** `web/components/tests/LadderNextRound.tsx`、`LadderRun.tsx`、`TestInProgress.tsx`、`TestStartProgress.tsx`、两套 `tests.json`（`ladder-step-*`、`ladder-round-new-claims-*`、`ladder-round-add-back`、`ladder-round-rerun-body`、`ladder-cancel-ends-test`）、`web/__tests__/locales/ladder-copy.spec.ts`；测试 `web/__tests__/components/tests/ladder-next-round.spec.tsx`、`ladder-run.spec.tsx`（只加）、进度画面的测试（只加）。

- [ ] **Step 1：写失败的测试：**
  - 有结果的一轮，每张下一步卡片有自己的按钮；点了展开这一步，网址带 `next`；再点另一张，前一张收起。
  - 网址带 `next=elements&element=scene` 打开页面时，比元素已经展开，选着场景。
  - 比讲法、比元素展开后是出图卡片加开始第 N 轮；前两名再比一轮写出两组的名字，直接是开始第 N 轮；换新主张重测有说明、去广告想法页的链接和加回的勾选框（不含前两名），勾了以后报价带 `claim_ids`。
  - 梯子结束、没有结果、`current` 为假时没有这些按钮（F3 的断言不变）。
  - 开关关掉时，测试页的快照和今天一样（F3 已有的断言照样通过）。
  - 进度画面：梯子测试第 2 轮取消时写 `ladder-cancel-ends-test`；第 1 轮仍是 `ladder-cancel-help`；第 2 步的测试仍是 `take-cancel-help`。
  - `ladder-copy.spec.ts`：`LADDER_ELEMENTS` 的两组文案都在、不像代码；`NO_GOAL_KEYS` 加上 `ladder-make-*`、`ladder-round-start-*`。
- [ ] **Step 2：跑测试，确认失败。**
- [ ] **Step 3：实现。** 照“这一块定下的”第 1、8–12 条。
- [ ] **Step 4：完整检查。** `make web-verify`（退出码 0）。
- [ ] **Step 5：提交。**

手机宽度照 F1–F3 证明：Jest 断言窄屏的样式类。另由主持人在本地 Compose 栈（两个开关都打开，Controlled Mock）用 375 px 走一遍：
- 第 1 轮出结果后，展开下一步；
- 比讲法的出图（演示模式里第 2 张图可能出不来，第 4 条）；
- 去广告想法页质检，回来；
- 开始第 2 轮的报价，钱不够时提高上限；
- 开始以后接上进度画面。

截图只留在本地。

## Z：收尾：端到端、教程、验收记录、上线记录

用虚构的 Acme Charge，在本地 Compose 栈上（两个开关都打开，Controlled Mock）把三层走一遍，写成 Playwright 端到端；再补使用指南和新开头教程的一节、`docs/product/ai-marketing-production-release.md` 的上线和回滚一节、验收记录 `docs/product/test-ladder-acceptance.md`（设计 §8 的 13 条和本计划 Review Focus 的 5 种情况）。照第 2 步 T13（#259）的做法。

**这一块不改产品代码**：后端、`web/` 下的页面、组件、hooks 和文案都不动，接口数仍是 292。改的只有 `web/e2e/`、`Makefile`、`.github/workflows/ads-first-e2e-manual.yml` 和文档。

**这一块定下的：**
1. **怎么跑。**
   - `web/e2e/ads-first/journey.ts` 加 `testLadderEnabled()`（`E2E_TEST_LADDER === 'true'`）和跳过说明 `LADDER_SKIP_REASON`。
   - 新的端到端 `web/e2e/ads-first/test-ladder.spec.ts`：只有 `E2E_ADS_FIRST`、`E2E_TEST_LADDER` 都为 `true` 时跑。第 1 步、第 2 步的两份（`empty-to-download.spec.ts`、`take-to-test.spec.ts`）在 `E2E_TEST_LADDER` 为 `true` 时跳过：同一个网页构建里，要么是“留下”，要么是质检。
   - 新的端到端只有一个 `test()`，`test.setTimeout(30 * 60_000)`；浏览器时区固定 UTC（`test.use({ timezoneId: 'UTC' })`），报表的日子、断言的日子和页面用同一本日历，都从同一个 `today` 算。
   - `make test-ladder-e2e`：照 `ads-first-e2e`，Compose 项目叫 `test-ladder`，构建时导出 `NEXT_PUBLIC_MARKETAI_TEST_LADDER=true`（`docker-compose.ads-first.yml` 已经把它传给 web 的构建参数），只跑新的这一份。收尾的命令写在注释里（`docker compose -p test-ladder down -v --rmi local`）。
   - 手动工作流 `.github/workflows/ads-first-e2e-manual.yml` 加第二个 job `test-ladder`，和第一个 job 一样起栈，构建 web 时带这个开关，跑新的这一份；仍然只手动触发。
2. **一遍走哪些。** 每个画面都断言主区域没有内部编号（`INTERNAL_ID`）。
   1. 注册、贴 Acme Charge 的文字、Controlled Mock 首批（照 `journey.ts`），等广告想法出来。页面上没有“留下这张”、有“通过 / 打回”：没有就**失败**并写明“网页构建时没打开 `NEXT_PUBLIC_MARKETAI_TEST_LADDER`”，不跳过。
   2. 质检：一张“只打回”，选一个原因。演示模式里不能重出，页面这样说（`qc-reject-cant-redo-settings`）；打回的卡片写“打回”和原因。其余每个主张至少通过两张，每点一张都等它的 `POST …/qc` 回应。
   3. 下载前核对通过质检的图。
   4. 拿去测试（第 1 轮）：四个问题（目标每单 $30、店铺记录加购、这一轮预算、7 天）；报价写明比的是主张、每个主张一组；开始，等检查和广告包。
   5. 第 1 轮的报表：从测试页的“广告包里的广告名”读这一轮的广告名。第一份 4 天、第二份 7 天（覆盖前一份），归因 `1-day click`，带 `Adds to cart`；第一次传时把开始日期改成报表的第一天；确认对应。
   6. 看结果：有一个主张“赢了”；加购轮的结果里没有 Meets / goal 这类字（中文的“达标”由文案测试管）；下一步卡片里有“比讲法”。
   7. 比讲法：展开，再想 2 种讲法并出图；去广告想法页，新图全部通过质检；回到测试页，第 2 轮的报价列出 4 种讲法；`ads_not_exportable` 时做下载前核对；钱不够时提高上限；开始第 2 轮，等检查和广告包。
   8. 第 2 轮的报表（读这一轮自己的广告名），归因 `1-day click`；有一种讲法“赢了”。
   9. 比元素：选“标题”；出 2 个版本；新图全部通过质检；第 3 轮的报价写按订单判、`7-day click or 1-day view`；需要时核对、提高上限；开始第 3 轮。广告包里版本的广告带新标题（设计 §8 第 7 条“换标题的版本，广告包里的标题也跟着换”）。
   10. 第 3 轮的报表，归因 `7-day click or 1-day view`：原样一组、两个版本各一组，只有一个版本那组按订单达标。
   11. 看结果：那一组按订单达标，其他组没有。
   12. 先到这里：确认后页面写“这个测试结束了”，“按订单达标的组合”（英文 `Combinations that met the goal by orders`）列出那一组，演示数据的提示还在。
   13. 回到广告想法页：主张卡片上有轮次标签。
   - 375 像素宽量有没有横向滚动：广告想法页（质检）、拿去测试、第 1 轮的结果、展开的下一步、第 3 轮的报价、结束以后的测试页。
   - 设了 `E2E_ADS_FIRST_SHOTS` 时用 `shot()` 留教程截图，名字从 `20-` 起：`20-qc`、`21-qc-reject`、`22-ladder-start`、`23-round-1-result`、`24-make-ways`、`25-round-2-quote`、`26-cap`、`27-round-3-quote`、`28-round-3-result`、`29-ended`（可以增减，Z.4 按实际的写）。
3. **报表的数据。**
   - 列：`Day`、`Ad ID`、`Ad name`、`Amount spent (USD)`、`Impressions`、`Link clicks`、`Purchases`、`Purchases conversion value`、`Adds to cart`（加购轮才有）、`Attribution setting`。
   - 三轮的日子：第 1 轮 `today − 40` 到 `− 34`，第 2 轮 `− 33` 到 `− 27`，第 3 轮 `− 26` 到 `− 20`，每轮 7 天，都已过了出结果的日子。演示模式里开始日期往前改没有下限（`app/marketing/ad_test_schedule.py`）。
   - 每轮用自己的 Ad ID 段（第 1 轮 3001 起，第 2 轮 4001 起，第 3 轮 5001 起）：别的轮次对上过、日子重叠的 Meta 广告会被拒。
   - 每天的数字要有起伏：每天一样会让区间宽度为 0，评估写 `degenerate_daily_uncertainty`，分不出输赢。
   - 加购轮：每组至少 20 次加购，赢的那组每次加购明显便宜（照 F4 走查用过的写法）。
   - 订单轮（目标 $30）：7 天的系数 `[0.92, 1.05, 0.97, 1.08, 0.95, 1.03, 1.00]`；每组每天 4 单、2000 次展示、50 次点击；每组每天的花费 = 2 × P × 系数（P 是每条广告的基数）：原样 P = 70（每单约 $35，不达标），一个版本 P = 40（约 $20，达标），另一个 P = 64（约 $32，不达标）。哪条广告属于哪一组，按广告包里每条广告的标题分。
4. **结束原因。** 演示模式里“先到这里”以 `user_stopped` 结束：`asset_only` 只在 BYOK 模式下写（E10、`app/marketing/ladder.py` 的 `asset_only`）。这一块不改这条规则。端到端断言“按订单达标的组合”这一节（它按组的 `goal` 算，不看结束原因）；`asset_only` 由 L5 的后端测试证明，验收记录写明。
5. **上线和回滚一节**（`docs/product/ai-marketing-production-release.md`，“新开头上线”之后加“一层一层往下测上线（ADR 0020）”）：
   - 范围：依赖图 #313，每块的 Issue 和 PR；
   - 迁移：`zzx315a1b2c3`、`zzy318a1b2c3`、`zzz320a1b2c3`、`zzza321a1b2c3`，每个 downgrade 先查什么、有行就拒绝、通过后做什么（逐个读代码）；
   - 配置：web 构建参数 `NEXT_PUBLIC_MARKETAI_TEST_LADDER=true`，要 `NEXT_PUBLIC_MARKETAI_ADS_FIRST` 也打开；生产在自己的服务器上（`deploy/vps/`、`docs/operations/vps-runbook.md`），改 `build.env` 再跑 `deploy/vps/deploy.sh`；API、Worker 不加变量（逐项核对：出图、策划、检查都用已有配置）；
   - 上线顺序、打开以后怎样确认；
   - 回滚：先关开关（重新构建 web），说清楚关掉以后梯子测试、质检记录、上限记录怎样；不回滚 schema；
   - 只有维护者能验的：真实的 Key、带加购列和归因设置列的真实 Meta 报表、在生产上走一遍。
   不写生产的状态：这一块看不到生产。
6. **验收记录** `docs/product/test-ladder-acceptance.md`，照[第 2 步验收记录](../../product/ads-first-step-2-acceptance.md)的格式：
   - 在哪里验的、没验什么；结果的写法（通过 / 部分 / 自动测试）；
   - 13 条：怎么验的、结果、证据。后端测试写成 `文件::类::测试`，前端测试写成文件加测试标题，端到端写步骤；
   - Review Focus 的 5 种情况；
   - 看到、这次没改的（从 F1–F4 的 PR 里写的风险和终审的暂缓项里挑用户能碰到的）；
   - 和旧流程的衔接（`plan_first`、`ads_first` 的现有接口、第 2 步按“留下”建的测试）；
   - 上线前（维护者）。
   引用的每个测试名都要真的存在：用一个脚本逐个查，把输出写进报告。
7. **使用指南和教程。**
   - `docs/user-guide.md` 的“新开头”下加“一层一层往下测”：质检、第 1 轮、看结果和下一步、比讲法、比元素、提高上限、先到这里。现有的“拿去测试”“测试进行中”在开关关掉时仍然适用，写一句哪个开关下看哪一段。
   - `docs/tutorials/ads-first-tutorial.html` 加一章，图 20 起，用端到端的截图（1280×1100，转成 1000 像素宽的 JPEG，照现有的图内嵌）；更新开头、目录和页尾的“版本”。
   - `docs/tutorials/validation.json` 加 `ads_first_tutorial_test_ladder_<日期>`：范围、截图来源、每张图的 sha256 和字节数、`paid_calls: 0`、浏览器验证（Chromium 用 file 协议、断网，1440×1000 和 390×844：图片能解码、目录锚点都在、没有外部请求、没有横向滚动）。
   - `docs/tutorials/README.md` 开头加一条“教程更新”。

### Task Z.1：跑法和第 1 轮

**Files:** `web/e2e/ads-first/journey.ts`、`empty-to-download.spec.ts`、`take-to-test.spec.ts`（只加跳过的一行）、新建 `web/e2e/ads-first/test-ladder.spec.ts`、`Makefile`、`.github/workflows/ads-first-e2e-manual.yml`、`web/e2e/README.md`（有端到端清单时加一行）。

- [ ] **Step 1：写端到端，到第 1 轮出结果为止**（“这一块定下的”第 1 条，第 2 条的 1–6 步，第 3 条第 1 轮的数据）。
- [ ] **Step 2：在本地栈上跑。** 命令是 `make test-ladder-e2e`（或手动工作流 `.github/workflows/ads-first-e2e-manual.yml` 的 `test-ladder` job）。预期：通过，第 1 轮有一个主张“赢了”。
- [ ] **Step 3：类型检查。** `cd web && npx tsc --noEmit -p e2e`（或 `e2e/tsconfig.json` 实际的写法），以及 `npx eslint e2e/ads-first`。
- [ ] **Step 4：提交。**

### Task Z.2：第 2、3 轮和先到这里

**Files:** `web/e2e/ads-first/test-ladder.spec.ts`。

- [ ] **Step 1：接着写**第 2 条的 7–13 步、375 像素宽的检查、`shot()`，第 3 条第 2、3 轮的数据，第 4 条的断言。
- [ ] **Step 2：在本地栈上跑完整的一遍。** 预期：通过；第 3 轮只有一个版本那组按订单达标；结束以后列出它。
- [ ] **Step 3：再跑一遍，带 `E2E_ADS_FIRST_SHOTS`**（指向本地的临时目录），确认截图都在；截图不进仓库。
- [ ] **Step 4：类型检查和 lint，提交。**

### Task Z.3：上线和回滚一节、验收记录

**Files:** `docs/product/ai-marketing-production-release.md`、新建 `docs/product/test-ladder-acceptance.md`、`docs/README.md`（有产品文档索引时加一行）。

- [ ] **Step 1：写上线和回滚一节**（第 5 条）。迁移的 downgrade 逐个读代码写。
- [ ] **Step 2：写验收记录**（第 6 条）。证据取自 L1–L7、F1–F4 合并的代码和这一块的端到端。
- [ ] **Step 3：查引用。** 脚本列出文档里每个 `文件::类::测试` 和 Jest 标题，逐个在仓库里找到；输出写进报告，找不到的为 0。
- [ ] **Step 4：提交。**

### Task Z.4：使用指南和教程

**Files:** `docs/user-guide.md`、`docs/tutorials/ads-first-tutorial.html`、`docs/tutorials/validation.json`、`docs/tutorials/README.md`。

- [ ] **Step 1：在本地栈上带 `E2E_ADS_FIRST_SHOTS` 跑一遍端到端**，拿到截图。
- [ ] **Step 2：写使用指南的一节，改教程的 HTML**（第 7 条）。
- [ ] **Step 3：浏览器验证**（第 7 条），结果写进 `validation.json`。
- [ ] **Step 4：`make web-verify`**（退出码 0；文档不在里面，确认没碰坏别的）。
- [ ] **Step 5：提交。**
