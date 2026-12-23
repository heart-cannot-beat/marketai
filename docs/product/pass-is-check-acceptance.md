# 通过就算核对验收记录

对应 #384（通过就算核对的收尾块 Z，依赖图 [#378](https://github.com/heart-cannot-beat/marketai/issues/378)）。合同是 [ADR 0020](../adr/0020-test-one-layer-at-a-time-and-qc-only.md) 的“补充（2026-12-19，#378）”和[设计](../superpowers/specs/2026-12-18-pass-is-check-design.md) §8 的 14 条验收。逐条写明怎么验的、结果、证据在哪。上线清单和回滚见[生产上线记录](ai-marketing-production-release.md)的“通过就算核对上线（ADR 0020 补充）”。

## 在哪里验的，没验什么

- **本地栈。** 2026-12-22，一台 Mac，Docker Compose（`docker-compose.yml` 加 `docker-compose.ads-first.yml`），从提交 `2a3a703` 打包，三个开关都打开（网页的 `NEXT_PUBLIC_MARKETAI_ADS_FIRST`、`NEXT_PUBLIC_MARKETAI_TEST_LADDER`、`NEXT_PUBLIC_MARKETAI_PASS_IS_CHECK`，API 也拿到后两个的值）。本机的端口被别的程序占着，数据库和 API 映射到了别的端口。全程受控 Mock：没有 Key，没有调用任何供应商，没有花钱，没有 Meta 写入。只用虚构的 Acme Charge。
- **端到端。** 新加的 [`web/e2e/ads-first/pass-is-check.spec.ts`](../../web/e2e/ads-first/pass-is-check.spec.ts)，只有 `E2E_ADS_FIRST`、`E2E_TEST_LADDER`、`E2E_PASS_IS_CHECK` 都为 `true` 时才跑。提交进仓库的那份（`a72abc7`）在上面的栈上跑了三次，都通过：29.1 秒、26.1 秒（这两次同时拍教程的图）、30.7 秒。`9707295` 把它改严了几处（第一批的命令也比对；关页等待时一次读失败不结束等待），改过的那份在本地栈上又跑了一次，通过，31.2 秒。页面发出的命令从头记下来，每一步之后整份比对：“没有别的确认”“页面没有自己发起检查”就是这样证明的。下文用“步骤 N”指它的第 N 个 `test.step`，一共 10 步：
  1. 注册、MFA、工作区启用；
  2. 贴一段文字，受控 Mock 首批；页面上方要有“通过”是什么意思的说明，没有就**失败**（写明网页打包时没打开这个开关），不跳过；
  3. 六张广告（三个主张）的检查都有结果以后，每张都能通过；卡片上的图、标题、正文和服务端给的一致；没有“留下”，没有旧的检查清单；
  4. 产品资料：一条事实都没核对；Owner 加一条没有广告用到的事实；
  5. 两个主张各通过一张，每张点一次；第三张“只打回”并选原因；刷新后不变；
  6. 产品资料：通过的广告用到的事实、也只有它们，写“已核对（通过广告时）”；事实没有确认按钮；
  7. 底部点一次“只下载图片”：没有别的页面，请求和回答的正好是通过的两张，存下两个文件；
  8. 把打回的那张“打回并重出”，按钮写“up to $0.00 (check included)”；开始以后马上关掉页面，新图照样做出来，检查也有了结果，页面没有发起过检查；
  9. 重新打开页面：新图能通过，点一次就算；打回的那张仍是打回；
  10. 拿去测试：第 1 轮开始，带的正好是通过的三张，中间没有核对。
- **端到端里有一处是垫的。** 受控 Mock 没有出图设置，页面上不能重出。步骤 8 只在浏览器里把“有哪些出图设置”改成有，后面的报价、开始、出图、检查都是真的服务端在做。所以它证明的是流程，不证明金额。
- **简体中文走查（控制者，2026-12-22）。** 用一份没有进仓库的临时脚本，在同一个栈上按中文界面走了一遍并逐张看过：广告想法、通过以后、下载以后、带报价的打回页、产品资料、拿去测试、素材库（选中一张广告，再看大图），然后改一条事实，看三张通过了的广告怎样留在后面。375 像素宽看了广告想法、打回页、产品资料、拿去测试；深色主题看了打回页、产品资料、素材库、大图、拿去测试。每个画面都没有横向滚动，没有内部编号，没有露出文案的键，没有“下载前核对”“先核对”。主区域里的按钮和链接至少 44 像素高；素材库页的标签、筛选和“上传外部素材”是 20 到 32 像素，这一块之前就是这样。别人不能照仓库重跑这份走查。
- **自动测试。** 后端和网页的测试随各块的 PR 跑（#387、#390、#392、#397）。下文引用的后端测试写成“文件、类、测试名用两个冒号连起来”，同一个文件里接着引用时省去前面的部分；网页测试写成文件加测试标题，文件只写名字时在 `web/__tests__/components/ideas/` 下找。
  - 整套 Python 测试在 `a72abc7` 上（2026-12-22，本机）：6972 条通过，488 条跳过，1658 个子测试通过。需要 PostgreSQL 的测试由 CI 的 `domain-rls` job 跑。
  - 网页在 `9707295` 上（2026-12-22，本机）：5486 条测试通过，68 条跳过；打包和 `make verify` 网页部分的其他检查通过。之后的改动只有文字。
- **开关关着（2026-12-22）。** 梯子开着、这个开关空着，网页和 API 从 `a72abc7` 重新打包：
  - `web/e2e/ads-first/test-ladder.spec.ts` 这一块没有改过一个字，照样通过（1.4 分钟）；
  - `pass-is-check.spec.ts` 对着这个网页、告诉它开关开着：12 秒后在广告想法页以它自己那句话失败（“The ideas page does not say that passing an ad checks it…”），是有意这样的；用梯子那个 make 目标的环境变量跑，它跳过；
  - 另外打包一次，只开新开头、不开梯子：`empty-to-download.spec.ts`（16.4 秒）和 `take-to-test.spec.ts`（29.1 秒）都通过，这一块也没有改过它们；另外两份跳过。
- **没有验的。**
  - `make pass-is-check-e2e` 和手动工作流（`.github/workflows/ads-first-e2e-manual.yml`）里新加的第三个 job 都没有跑过。本地是对着已经起好的栈直接跑同一份 spec，环境变量用手给。
  - 端到端不在每次 PR 的 CI 里跑：CI 的黄金路径用三个开关都关着的构建。
  - 没有真实的出图，没有真实的检查，没有花过钱。生产上这个开关从来没有打开过。
  - 本地栈上没有用第二个工作区的账号点过（第 9 条）。
- **结果的写法。** “通过”是在本地栈上看到了要求的行为，自动测试也证明了；“部分”是本地栈上只走到一部分，写明哪些只由自动测试证明；“只有自动测试”是本地栈上没有走到。

## 14 条

14 条里：第 2、7、10 条是“通过”；第 1、3、6、8、11 条是“部分”；第 4、5、9、12、13、14 条只有自动测试。没有一条是完全没有覆盖的。最大的缺口是钱：第 11、12、13 条的金额和检查都用假的模型证明，没有真实的付费调用。

| # | 验收（设计 §8） | 怎么验的 | 结果 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | 开关打开后，卡片上有图、标题、正文；检查“没通过”的每项一行人话，拿不准的只写有几处，没有旧的清单；页面上方写明通过的意思 | 端到端：六张卡片上的图、标题、正文和服务端给的逐张比对；说明在页面上方；没有旧的清单。受控 Mock 的检查每张都是“有 9 处检查拿不准”，没有一项“没通过”。“没通过”的写法、“检查没发现问题”由网页测试和后端测试证明 | 部分。“没通过”的一行人话只有自动测试 | 步骤 2、3；`ad-review.spec.tsx`“shows the picture's headline, body and one line per failed check”、“says nothing is wrong only when nothing is failed or unsure”、“folds the unsure checks and the facts away, and passes without opening them”；`review-model.spec.ts`“falls back to what is wrong when the sentence is in another language”；`ideas-page.spec.tsx`“shows the notice once, above the cards”；`tests/test_marketing_ideas_review.py::ReviewTests::test_problems_and_unsure_are_split` |
| 2 | 点通过之后，引用的事实已核对，检查发现已接受，外观已确认；不再需要别的确认就能下载、拿去测试（用了未确认照片的除外） | 端到端：点一次，那张就写“可导出”；接着下载、开始第 1 轮，中间没有别的确认（命令整份比对）。后端测试：一次通过写一条质检记录和一条核对记录，核对记录里是这张引用的事实、它的外观和它最新检查的发现，别的事实不动。照片没确认时：通过照样记下，广告要等照片确认了才能导出 | 通过。照片的例外只有自动测试：本地栈的广告没有用产品照片 | 步骤 5、6、7、10；`tests/test_marketing_ideas_review.py::PassTests::test_a_pass_makes_the_ad_exportable`、`::PassTests::test_the_second_ad_on_the_same_facts_passes_without_a_refresh`、`::PhotoPassTests::test_a_pass_with_an_unchecked_photo_waits_for_the_photo`、`::PhotoPassTests::test_a_photo_ad_records_no_appearance`；`ad-review.spec.tsx`“links to the photo that is not confirmed” |
| 3 | 下载、拿去测试不再打开下载前核对。下载只给可导出的，其余的在按钮上方说清楚差什么；拿去测试在有通过但不能导出的广告时不开始，说清楚是哪几张、怎么处理 | 端到端：都能导出时，一次下载正好两张，第 1 轮正好三张。中文走查：改一条事实以后，底部写“3 张之前通过的图不能用了：先打回，想留就再重出”，拿去测试列出这三张，“开始测试”点不了。没有检查结果、要再确认、照片没确认这几种由网页测试证明；后端测试证明服务端也拒绝，并逐张列出 | 部分。四种原因里，本地栈上只看到“不能用了”这一种，而且是在没有进仓库的走查里 | 步骤 7、10；`ad-download.spec.tsx`“downloads the passed ads that can leave, without the check sheet”、“says which passed ads stay behind, why and where to fix each”、“downloads nothing and says so when none can leave”；`web/__tests__/components/tests/ladder-start.spec.tsx`“refuses to start and lists each ad, what it lacks and what to do”；`web/__tests__/components/tests/ladder-round-start.spec.tsx`同名的一条（第 2、3 轮）；`tests/test_marketing_ideas_qc.py::LadderDownloadTests::test_only_passed_ads_are_downloaded_and_the_refusal_names_the_others`；`tests/test_marketing_ladder_start.py::LadderPassIsCheckTests::test_take_to_test_names_a_passed_ad_whose_copy_changed` |
| 4 | 需要重出、还没检查、检查还没结果、检查失败、检查对照的事实后来变了的图不能通过，按钮旁说清楚原因 | 网页测试：七种原因逐个看，“通过”旁边有对应的一句，点了不发请求，“打回”照样能点；另有照片过期要续期的一种。后端测试：服务端对这些也拒绝。中文走查看到了“需要重出”一种：改了事实以后，这些广告写“需要重出”，不能通过 | 只有自动测试（“需要重出”另有走查） | `ad-review.spec.tsx`“says why each blocked ad cannot pass: %s”、“says to renew the photo when that is all an ad needs (U41)”；`tests/test_marketing_ideas_review.py::PlacementTests::test_what_stops_a_pass_is_named_by_the_first_thing_to_do`、`::RefusedPassTests::test_passing_is_refused_when_it_would_not_help`、`::RefusedPassTests::test_an_ad_to_make_again_or_checked_on_other_facts_is_refused`、`::PassOverHttpTests::test_a_refusal_says_what_is_in_the_way` |
| 5 | 开关打开之前的通过、之后改了文案的上传图的通过，都不算核对；“确认通过”之后才算 | 后端测试：旧命令记的通过不算核对，再点一次才算；上传图通过以后改了文案，就不能导出，要再确认。网页测试：这样的卡片写“已通过，之后有变化，要再确认一次”，按钮是“确认通过”。**有一个例外：** 旧的通过，如果这张图自己做过一次下载前核对（而且是在这张图做出来以后），就照样算，不用再点 | 只有自动测试 | `tests/test_marketing_ideas_review.py::PassTests::test_an_old_pass_is_confirmed_by_passing_again`、`::PassTests::test_an_old_pass_verified_before_download_already_counts`（例外）、`::NotPassedTests::test_a_pass_of_the_old_command_is_confirmed_by_passing_again`、`::ReviewTests::test_facts_back_to_unchecked_ask_to_confirm_again`；`tests/test_library_export_gate.py::QcExportGateTests::test_an_uploaded_ad_whose_copy_changed_after_the_pass_is_outdated`；`ad-review.spec.tsx`“confirms an old pass in place” |
| 6 | 最新一条是打回的广告，广告想法页、拿去测试和创意库都不能导出 | 端到端：打回的那张不在下载里，也不在第 1 轮和广告包里，刷新和重出以后仍是打回。后端测试：创意库不给它下载链接，也不把它装进导出包；再通过一次就恢复；已经冻结的一轮不受影响 | 部分。创意库拒绝打回的广告只有自动测试 | 步骤 5、7、9、10；`tests/test_library_export_gate.py::QcExportGateTests::test_a_rejected_ad_is_not_exportable_anywhere`、`::QcExportGateTests::test_passing_again_after_a_rejection_restores_it`；`tests/test_marketing_ladder_start.py::LadderPassIsCheckTests::test_a_frozen_round_is_not_affected_by_a_later_rejection`；`web/tests/assets/export-block.test.tsx`“names passing, not checking, while passing is checking (#384)” |
| 7 | 产品资料页的事实没有“还没核对”标记和确认按钮，受众的照旧；改一条事实后，它回到未核对，用到它的广告变成需要重出 | 端到端：没有按钮，通过以后才写“已核对（通过广告时）”。没有“还没核对”标记由网页测试证明，教程的图 35 上也看得到。中文走查：改了一条事实，用到它的广告都写“需要重出”。网页测试：受众的标记和按钮照旧；改了核对过的事实，那行小字消失 | 通过。改事实这一半是在没有进仓库的走查里看到的，加自动测试 | 步骤 4、6；`product-profile.spec.tsx`“a fact has no unchecked mark and no confirm button”、“a checked fact says so in small print”、“the audience keeps its mark and button”、“changing a checked fact drops the line and says which ads need making again”；`tests/test_marketing_ideas_export.py::FactChangeTests::test_changing_a_cited_fact_makes_its_ads_need_redoing_and_touches_no_other` |
| 8 | 关着开关时的通过不会产生核对记录；关掉开关后回到现在的流程，开关打开时记下的核对照样有效 | 后端测试：关着时新的通过命令被拒绝，旧的命令记的通过不带核对；打开时记下的核对，关掉以后照样让广告能导出。网页测试：关着时卡片、按钮、下载、产品资料和付费按钮都是原来的样子。本地栈：开关关着的构建上，梯子原来的端到端、新开头第 1、2 步的端到端都一字不改地通过 | 部分。打开时通过的广告，在关掉以后的页面上是什么样，没有在本地栈上看过 | `tests/test_marketing_ideas_review.py::RefusedPassTests::test_the_switch_off_refuses`、`::NotPassedTests::test_with_the_switch_off_it_leaves_as_today`、`::ReviewTests::test_the_switch_off_still_reads_and_nothing_is_written`；`tests/test_marketing_ideas_qc.py::IdeasQcServiceTests::test_a_mark_made_by_the_old_command_covers_nothing`、`::LadderDownloadTests::test_the_switch_the_app_reads_is_on_only_with_both`；`ad-review.spec.tsx`“keeps the old card, and asks for no review”；`product-profile.spec.tsx`“keeps the old page while the switch is off”；`ideas-actions.spec.tsx`“keeps the old submit while the switch is off: %s”；`web/e2e/ads-first/test-ladder.spec.ts`、`web/e2e/ads-first/empty-to-download.spec.ts`、`web/e2e/ads-first/take-to-test.spec.ts`（开关关着的构建）；`web/__tests__/lib/pass-is-check-switch.spec.ts`“is on only when all three switches are "true"” |
| 9 | 质检记录、核对记录都只追加；另一个工作区的成员和非成员看不到、也操作不了 | 后端测试：再判一次是再加一条，不改旧的；另一个工作区读、通过、报价、开始都读成“找不到”；不是成员的身份不能通过，也不能同意花费。PostgreSQL 测试：核对记录和检查单都留在自己的工作区，API 和 Worker 的角色都不能改、不能删 | 只有自动测试。PostgreSQL 的测试在 CI 里跑。质检记录表没有一条自己的“从不改写”的 PostgreSQL 测试，靠逐表清单的通用测试 | `tests/test_marketing_ideas_qc.py::AdQcMarkTableTests::test_marks_are_appended_not_overwritten`、`::IdeasQcServiceTests::test_another_workspace_cannot_change_a_mark`；`tests/test_marketing_ideas_review.py::RefusedPassTests::test_another_workspace_cannot_pass`、`::PassOverHttpTests::test_another_workspace_reads_nothing_and_passes_nothing`、`::PassOverHttpTests::test_an_identity_that_is_not_a_member_cannot_pass`；`tests/test_marketing_auto_checks.py::ImageRunAccessTests::test_another_workspace_neither_quotes_nor_confirms`、`::ImageRunAccessTests::test_only_a_member_agrees_to_a_cost`；`tests/test_postgres_rls.py::RowLevelSecurityTests::test_an_ideas_export_record_stays_in_its_workspace_and_is_never_rewritten`；`tests/test_postgres_runtime_wiring.py::PostgresRuntimeWiringTests::test_check_orders_stay_in_their_workspace` |
| 10 | 卡片上的检查说明和页面文字都不出现内部编号；手机宽度可用，英文和简体中文都完整 | 端到端（英文）：每个画面查一遍内部编号；375 像素宽看了广告想法、打回页、拿去测试。中文走查：见上面。自动测试：服务端把检查说明里的编号换成人话；广告自己的检查项、检查的理由、主张的理由里 AI 写的事实编号，显示时去掉（#403，上线后走清单时发现的，原来漏了）；两种语言的键和占位符一一对应；每种检查都有自己的一句 | 通过。中文走查的脚本不在仓库里，仓库里的端到端是英文的 | 步骤 2 到 10；`tests/test_marketing_ideas_review.py::PlainLineTests::test_internal_names_are_never_shown`；`ad-review.spec.tsx`“shows no internal ids”；“takes the facts' ids out of an ad's own checklist and its claim's reason (#403)”；`fact-ids.spec.ts`；`review-model.spec.ts`“has a line for every known check in %s”；`web/__tests__/locales/key-parity.spec.ts`“is mostly Chinese, not English copied across”和同一文件里逐个语言文件比对键的几条；`web/__tests__/locales/error-codes.spec.ts`“a wording for "passing is checking" is there for exactly the codes that ask for one (#384)” |
| 11 | 确认含检查的费用后出的图，图一出来就自动检查一次，关掉页面也继续；出图和检查各自结算，合起来不超过按钮上的数；同一张图不会检查两次 | 端到端：点开始以后马上关掉页面，新图做出来，检查也有了结果，页面没有发起过检查（只检查一次由后端测试证明）。后端测试（假的模型，非零的价格）：报价是出图上限加每张一次检查；出图和检查两笔加起来不超过按钮上的数；检查比同意的贵就不做；手动和自动碰到一起只检查一次。网页测试：五个付费按钮都走这一条 | 部分。金额只有自动测试；本地栈上是 $0.00，没有真实付费 | 步骤 8、9；`tests/test_marketing_auto_checks.py::ImageQuoteTests::test_the_quote_adds_one_check_per_image`、`::AutoCheckTests::test_an_ordered_image_is_checked_once_when_made`、`::AutoCheckTests::test_the_image_and_its_check_cost_no_more_than_the_button_said`、`::AutoCheckRefusalTests::test_a_dearer_check_is_not_admitted`、`::OneCheckPerImageTests::test_manual_and_automatic_do_not_check_twice`、`::ImageToolOrderTests::test_a_paid_image_tool_is_quoted_and_checked_the_same_way`；`tests/test_postgres_runtime_wiring.py::PostgresRuntimeWiringTests::test_a_check_started_by_hand_and_an_admission_at_once_make_one_check`；`ideas-actions.spec.tsx`“every paid button goes through it: %s” |
| 12 | 上传的图、裁剪和旋转的图、以前的图不会自动检查；检查失败不会自动重来；出图没成功时不产生检查费 | 后端测试：裁剪的图、放进来的上传图、用旧的命令确认的图都没有自动检查；检查失败以后不再发一次；没有图就没有检查 | 只有自动测试。旋转没有单独的测试，它和裁剪走同一条路 | `tests/test_marketing_auto_checks.py::OneCheckPerImageTests::test_images_without_an_order_are_left_alone`、`::ImageRunAccessTests::test_the_old_confirmation_orders_no_check`、`::AutoCheckTests::test_a_failed_check_is_not_sent_again`、`::AutoCheckTests::test_no_image_no_check` |
| 13 | 没有检查要用的 Key，或花费上限不够检查时，报价里说清楚，图照样能出，不受理检查 | 后端测试：两种情况都给出出图的报价，写明没有检查和原因；确认以后只出图，不记检查单。图做出来之前 Key 没了、上限用完了，也不做检查，图留着。网页测试：按钮上只写出图的数，下面写原因；是花费上限时，Owner 有去调上限的链接 | 只有自动测试 | `tests/test_marketing_auto_checks.py::ImageQuoteTests::test_no_key_for_checks_still_quotes_the_image`、`::ImageQuoteTests::test_no_room_for_the_check_still_quotes_the_image`、`::ImageRunTests::test_confirming_without_a_check_orders_nothing`、`::AutoCheckRefusalTests::test_key_gone_before_the_image_arrives`、`::AutoCheckRefusalTests::test_spend_limit_used_up_before_the_image_arrives`；`paid-image-gems.spec.tsx`“says why when the check is not included, and leaves it out of the number”、“leads to the spend limits when they are why (%s)” |
| 14 | Worker 只能在用户确认过的出图之后受理这一张图的检查，不能受理别的付费工作，也不能改花费上限 | PostgreSQL 测试：Worker 的角色写不了检查单，只能照 API 写下的单子受理；改花费上限被数据库拒绝。后端测试：单子只管自己那次出图、自己的广告想法、说好的次数；取消了的出图不检查；另一个工作区用不了这张单子。首批的下一步仍由 Worker 受理（#193），那是以前就有的例外，这一块没有动 | 只有自动测试 | `tests/test_postgres_runtime_wiring.py::PostgresRuntimeWiringTests::test_worker_cannot_order_an_image_check`、`::PostgresRuntimeWiringTests::test_worker_admits_an_ordered_check_under_its_own_role`、`::PostgresRuntimeWiringTests::test_runtime_roles_are_not_interchangeable`（花费上限）；`tests/test_marketing_auto_checks.py::AutoCheckRefusalTests::test_never_more_checks_than_ordered`、`::AutoCheckRefusalTests::test_an_order_checks_only_ads_of_its_own_ideas`、`::AutoCheckRefusalTests::test_a_run_cancelled_while_its_image_is_made_gets_no_check`、`::AutoCheckRefusalTests::test_another_workspace_cannot_use_the_order` |

## 看到、这次没改的

下面几条都在代码里核对过。第二条可能多花钱：刷新以后没有先看，就又点了一次。第四条后来由 #401 改好了。

- **通过的图多于 60 张时，不能一次全下载。** 页面把通过的图一次全要，接口一次最多收 60 张（`DownloadIdeas.asset_version_ids`，`app/marketing/ideas_contracts.py`），多了整次被拒绝。页面不会分批。素材库的导出不限张数（`ExportSelectorInput.version_ids`，`app/generation/v1_router.py`），可以从那里拿；没有用这么多图试过。
- **刷新页面会忘掉没等到回答的付费开始。** 它们只记在页面里（`web/hooks/ideas/usePaidStarts.ts`）。页面还开着时再点，发的是同一条命令，服务端不会做两次。刷新以后页面会重新报价：这时先看广告想法里有没有正在出的图，再决定要不要点。
- **改了两次文案时，第二次的报价可能不出来。** 第一份文案的图点了确认、还没有回答，这时又保存了第二份文案：页面只说第一份的图开始了，第二份没有报价。没有多花钱；要第二份文案的图，得再点一次出图。
- **用不上的图也算进“检查 N 张”的报价：已经改了（[#401](https://github.com/heart-cannot-beat/marketai/issues/401)）。** 现在给所有没检查的图报价时，打回的、要重出的（包括被出图自己的检查拦下的）都不算，也不会为它们付钱；一张都不剩时没有这个按钮。打回的图照旧可以在它的卡片上单独检查。
- **通过以后变成需要重出的图，要先打回，才会从底部那一行里消失。** 只重出不打回，旧图仍然是“通过”。页面的文字已经照这个写。
- **自动检查没受理成的时候，不会自己补。** 例如图做出来时花费上限用完了。卡片上会有“检查 · 最多 $X”，由用户点；还没收过这张图的检查费时，页面写明这一点。

和设计不一样、维护者定过的一处：**关着开关时也有一点变化。** 付费的报价，在它依据的东西变了以后（换了意见、换了处理办法、打开了另一个版本）会取消，不再留着旧的数。开关开着、关着都这样（`edit-ad.spec.tsx`“a paid offer goes when what it was quoted for changes (#383)”那一组）。

深色主题下，测试页上七处白底按钮（“去核对”“返回改广告”“刷新”等）的字改成了深色（`2a3a703`），原来是浅灰字配白底，看不清。这个改动不看开关，关着时也看得到。本地栈上打开量过的是名单里的“去广告想法页处理”，字是 `rgb(17, 24, 39)`，底是 `rgb(255, 255, 255)`；它在 #383 里就是这套样式，七处改成了和它一样，没有逐个在页面上打开。

## 打开开关前（维护者）

代码都在开关后面。2026-12-22 已经带着关掉的开关部署到生产，两个迁移都跑过，服务正常。打开开关、在生产上验，由维护者说了才做；完整的清单和回滚在[生产上线记录](ai-marketing-production-release.md)的“通过就算核对上线（ADR 0020 补充）”：

1. 合并并部署这一块，开关仍然关着，跑完发布检查。
2. 在 `/srv/ads/build.env` 加 `NEXT_PUBLIC_MARKETAI_PASS_IS_CHECK='true'`，重新部署。
3. 打开以后按清单走一遍不花钱的部分：说明、通过、产品资料、下载、旧的通过要再确认一次。
4. 第一次真实的付费验证是出一张图加一次检查。先报最高费用，等维护者同意，再点。
5. 证据和截图放私有仓库 `marketai-ops`，不进这个仓库。
