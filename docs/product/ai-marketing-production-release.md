# 营销测试新版上线记录

日期：2026-10-17。生产入口：[MarketAI](https://ads.clinkai.app)（2026-12-03 起；之前在 Railway，Railway 的订阅已经取消，旧地址打不开了）。

## 广告想法页的五处卡点（#377）

2026-12-19 在本机把产品从登录走到“拿去测试”（虚构的产品、假的 Key、假的平台回答，没有真实调用）时发现的五处。随合并部署生效，没有数据库变化，没有开关。这一节看不到生产，只写部署以后会怎样。

- **结果不确定的图。** 广告想法页不再把它显示成“正在出图”。卡片上写“不确定这张出来没有”，说明系统不会自动重发，并给“去核对”，打开这次出图的记录（和首批进度页是同一个地方）；提示里写的是它发给的那个供应商。页面顶上的“还有 N 张在出图”不再把它算进去，页面也不再为它每隔几秒刷新一次。**没变的**：核对仍然只记一条备注，不改变这张图的状态，这张广告之后怎么再出不在这次范围；梯子测试页等新图时仍然把它当成在路上。
- **登录后的落点。** 新开头打开时落在总览，和打开 `/w/{slug}` 一样；关掉时仍是营销测试。
- **没出来的图。** 因为供应商的文字规则没发出去的图（现在只有 Mage 的 `@`），卡片上直接写原因，并有“改出图设置”，点了展开右边的出图设置。别的失败原因仍然不在卡片上。重试被拒绝（说明或产品资料里有 `@`）时，提示旁边也有这个按钮。
- **由谁出图。** 所有花钱出图的按钮，报出最高费用时下面多一行“由 OpenAI · gpt-image-2 出图”，供应商和模型来自这次报价；受控 Mock 不显示。出图设置下面的说明改成和实际一致：已经出过图的广告再出一张，按原来的设置；没出来的再试一次、打回并重出、按意见改图，用现在的设置。
- **打回并重出。** 开始以后回到来的那一页（广告想法、下载前核对或修改页），新图在那里显示为正在出。
- **接口。** `PendingAd` 多一个状态 `uncertain` 和三个可以为空的字段（`run_id`、`provider`、`reason`）。部署前就打开着的旧页面读到 `uncertain` 会照旧显示成“正在出图”，刷新后正常。网页和 API 要一起换（`deploy.sh` 就是这样做的）：只换了 API 时，旧的网页服务会因为回答里多了字段而读不出还有图没出来的广告想法。
- **核对。** 部署后登录，落在总览（工作区还没有产品时，总览照旧转到“新产品”页）。在有“没出来”的图的产品上看卡片上的原因和按钮。对一张图点“打回并重出”，看按钮下面写的供应商，确认后回到广告想法页。不确定的图只有真的出现时才看得到。
- **回滚。** 回到上一个镜像就行。

## 首批用谁出图（#366）

出图平台的第三块（总览 [#362](https://github.com/heart-cannot-beat/marketai/issues/362)，设计 §5.9，逐步计划在 `docs/superpowers/plans/2026-12-18-image-platform-suppliers.md` 的“P3”一节）。2026-12-19 整理。这一块看不到生产：本节只写合并、部署以后会怎样，不写生产现在的状态。

- **现状。** 没有开关。部署以后：
  - **不变的**：页面上只有一种可选的供应商和模型时（生产没有配 `mage` 的价格时就是这样），开始页不出现“用谁出图”，请求里不带选择，报价、开始、继续和以前一样，报价的 `quote_hash` 也一样（部署前打开的开始页点开始不会被说“费用变了”）。
  - **对所有供应商都变的**：首批里只要有一张图出来，没出来的图不再让整批停下。出来的照常检查，批次照常结束；没出来的在广告想法页上是“这张没出来”，用重出来补。一张都没出来时和以前一样停下，继续就是把这几张重出一遍。
  - **有第二个可选的供应商时才有的**：开始页多一个“用谁出图”，总价按所选的重新算；选择记在浏览器里（按工作区）。所选的缺 Key、没有价格或模型不存在时不能开始，页面说明缺什么。批次中途不换供应商。梯子测试后面几轮的新图跟这个产品的首批用同一个供应商和模型，报价也按它算。
  - **批次结束后换一个供应商重出没出来的图**：在出图设置里换一个供应商再点重出。只有“最近一次没出来”的广告能这样换；出好了的广告在同一版广告想法里仍然用原来的设置。
- **迁移。** 没有。
- **配置。** 没有新的配置项。同时在出的图数上限写在代码里（Mage 16），不是环境变量。
- **接口。** 三处多了可选的请求字段，回答都没有新字段：首批报价的查询参数 `image_provider`、`image_model`；开始首批的 `image_provider`、`image_model`；准备出图草稿的 `combination_id`（说明是为哪一张广告准备的）。都不带时行为和以前一样。
- **部署后验证。**
  1. 开始页：没有第二个可选的供应商时没有“用谁出图”；点开始照常。
  2. 有了第二个可选的供应商以后（Mage 要等它的三道门槛过了、配了价格），开始页出现“用谁出图”；换一个，按钮上的最高费用跟着变；用它开始，读产品页和广告想法页上“谁出的图”是所选的那一家。真实出图要花钱，要维护者在聊天里同意。
  3. 广告想法页上一张“这张没出来”的广告：在出图设置里换一个供应商，点重出，出来的图是新选的那一家出的。
- **页面长什么样**（本机演示环境、虚构的 Acme Charge、假的 Key、假的平台回答，没有调用任何真实平台，2026-12-19 截的；图上的价格是演示用的数）：开始页[只有一种可选时没有“用谁出图”](images/issue-366/start-one-supplier.png)、[有两种可选时的缺省](images/issue-366/start-choice-openai.png)、[换成 Mage 以后按钮上的最高费用跟着变](images/issue-366/start-choice-mage.png)、[刷新以后还是上次的选择](images/issue-366/start-choice-after-reload.png)、[所选的那一家没有 Key](images/issue-366/start-key-missing.png)、[所选的模型没有价格](images/issue-366/start-price-missing.png)；读产品页[一张图都没出来而停下时的原因](images/issue-366/reading-stopped-mage.png)；广告想法页[没出来的那张用 Mage 重试被拒绝](images/issue-366/ideas-retry-refused-by-mage.png)、[在出图设置里换成 OpenAI](images/issue-366/ideas-settings-openai.png)、[重试的最高费用按 OpenAI 算](images/issue-366/ideas-retry-quote-openai.png)、[出来了](images/issue-366/ideas-redone-by-openai.png)。
- **要看的日志和记录。**
  - 任务（`jobs`）状态 `retry_wait`、原因码 `waiting_for_platform_slot`：这张图在等平台空出位置。它不消耗重试次数，每 10 秒再看一次；正常情况下几十秒内消失。一直不消失说明这个工作区在这个平台上有 16 张图一直没有结果：看 `deferred_lookup_failed`，它们到 30 分钟的总时限会记为不确定并让出位置。
  - 审计事件 `marketing.ideas_draft_settings_replaced`：一张没出来的广告的出图草稿换成了别的供应商或模型（记着原来和现在的）。
  - 首批开始的审计事件 `marketing.first_batch_started` 里多了 `image_provider`、`image_model`。
- **已知的限制。**
  - 记住的选择在浏览器里，不在服务端：换一台电脑或换一个同事，看到的是缺省。
  - 首批照常结束而有图没出来时，读产品页不说原因（批次没有停下，接口的回答不加新字段）。原因在重出被拒绝时、或 Run 页的记录里看得到。
  - 一批六张都因为说明里有 `@` 没有发给 Mage 时，批次照常结束，一张广告都没有；每张都要在出图设置里换一个供应商重出，或改掉文字。
  - Mage 的 Key 在首批之后被移除时，梯子测试的出图报价不回退到别的供应商，而是说明缺 Mage 的 Key（一轮里互相比较的图要是同一家出的）。首批用的模型已经不在供应商的清单里时：OpenAI 用部署当前的模型，和以前一样；Mage 用 Mage 自己的缺省模型，不换供应商（停下的首批继续时也一样）。
  - 同时在出的图数是按工作区数的：两个工作区绑了同一个 Mage 账号的 Key 时各数各的。
  - 一张图在同一版广告想法里换过供应商重出以后，页面在浏览器里记着它用的是哪套设置；换一个浏览器再出这一张、而当前的出图设置又是另一套时，会被告知“已经按别的出图设置准备过”，把出图设置改回去就能出。
- **回滚。** 回到上一个镜像就行，没有数据要改。回滚以后：批次上记着的供应商照常被读到（那个字段以前就有）；正在等位置的任务按普通的排队任务继续，只是不再受上限约束；请求里多带的字段会被旧代码拒绝（`422`），所以回滚后要让用户刷新开始页。

## 出图平台：Mage（#365）

出图平台作为供应商接进来（总览 [#362](https://github.com/heart-cannot-beat/marketai/issues/362)，设计 `docs/superpowers/specs/2026-12-18-image-platform-suppliers-design.md`）。先受理后出图的路径在 #364（PR #373，合并提交 `392690f`）；这一节写第一个平台 Mage（#365）。2026-12-19 整理。这一块看不到生产：本节只写清单和门槛，不写生产现在的状态。

- **现状。** 代码合并、部署以后线上行为不变：没有开关，Mage 只有在工作区绑了自己的 Mage Key、**并且**部署配了它的价格时才可选。生产环境不配 `mage` 的价格时：供应商名单里没有 Mage，设置页也没有 Mage 区块，页面不会向客户要 Mage 的 Key。（工作区还有没作废的 Mage Key 而价格后来被拿掉时，区块还在，可以更换或移除。保存 Key 的接口本身不看价格：绕过页面直接调接口保存 Mage 的 Key，仍然会向 Mage 查一次账户并保存。）只接了主出图路径（广告想法的出图、重出、按意见重出）；另一条出图路径、首批用谁出图（#366）不在这一块。
- **迁移。** 这一块没有。#364 的迁移 `zzzb364a1b2c3_provider_accepted_event`（`provider_attempt_events.event_type` 的固定名单多一个 `provider_accepted`，只放宽）随 `392690f` 之后的第一次部署执行；存在 `provider_accepted` 事件时它拒绝降级。
- **配置。**
  - `MARKETAI_GENERATION_MAX_COSTS_JSON` 加 `mage` 一段（三个上架模型 `mango-v4`、`nano-banana-v3`、`seedream-5.5`，1K、2K 各一个数，单位美元，1 Gem = $0.001）。门槛 3 过了才加。`.env.example` 里的数字只是格式的例子，不是价格。
  - `MAGE_BASE_URL` 不用配（默认 `https://api.mage.space/v1`）。
  - 没有平台自己的 Mage Key：只用工作区在设置页绑定的 Key。保存时服务端一定向 Mage 查一次账户（不花钱）；Mage 账号还没成功付过款时不保存，并单独说明原因。
- **三道门槛**（设计 §5.14），三道都过了才配价格：
  1. **真实调用核对：没有过。** 已做的：2026-12-19 逐格对照 Mage 的官方页面改正了设计和适配代码；用维护者自己放在本地的 Key 做了一次不花钱的读取（`GET /v1/account`），回答 `402 payment_required`，也就是账号成功付过一次款以前接口上什么都做不了，注册赠送的 Gem 只能在 Mage 网页里用。还要做的（要账号先付过款，并经维护者在聊天里同意）：
     - 用虚构的 Acme Charge 出图：纯文字一张；带 3 张产品照加 Logo 一张；三个上架模型的 1K、2K 各一张。记下提交和查结果的回答、带满参考图时的 `billing.gems_charged`、实际像素、等待时间。
     - 同一个幂等键再提交一次，确认回答 `200`、不重复扣费。
     - 说明里带 `@acme`，确认提交时被拒绝、没有扣费。
     - 让一张图失败一次（比如触发内容审核），确认 `billing.gems_refunded` 的读法。
     - 确认同一个幂等键还在处理中时再提交会得到什么：Mage 的文档没有列出 `408`、`409`、`425`，现在这三种回答按“可能已经发出”处理（预留不释放，这张图记为不确定，不再提交）。如果 `409` 的意思是“已经有一个在处理”而且回答里带着那一个的请求号，可以改成凭请求号去查。
     - 看 `5xx` 回答里的请求号是不是真的能查到结果（现在按“已受理”去查）。
     - 记下 Mage 实际交付的图片格式：取回的图片现在要能被我们的图片库完整解开才算拿到，解不开会一直重查到总时限再记为不确定。
     - 记录只放本地 `data/measurements/mage/`，不进仓库。有不相符的先改设计、计划和代码。
  2. **条款：没有过。** 维护者确认 Mage 的条款允许客户通过第三方工具、用自己的 Key 调用，并知道 Mage 怎么使用上传的图片和产品照片。确认的记录不进这个仓库。
  3. **价格：没有过。** 把门槛 1 量到的“带满参考图”的 Gem 数配成上限。按意见重出比平时多一张参考图，上限按 5 张参考图定。Mage 网页里看到的扣费只作参考，不作为定价依据。改生产环境文件和运行 `deploy.sh` 都要维护者在聊天里同意。
- **部署后验证**（三道门槛过了以后）：
  1. Owner 在设置页的 Mage 区块绑定自己的 Key：保存成功，显示“密钥已用于生成”。Member 的设置页没有密钥这一栏。
  2. 出图设置里出现 Mage 和三个模型；预览里美元上限旁边有“约 N Gem”。
  3. 经维护者同意，用 Acme Charge 选 Mage 出一张图：先看到“在等平台出图”，然后是一张过了检查的广告；这张图的证据里有 Mage 的请求号和实际扣的 Gem 数。
  4. 另一个工作区（没绑 Mage Key）选不到 Mage：广告想法页的出图设置里没有它；旧的生成页和营销测试页的供应商下拉里它显示为还不能用（要先绑定 Key）。
- **页面长什么样**（本机演示环境、虚构数据、假的 Key，2026-12-19 截的；演示用的上限 $0.071 不是价格）：设置页的 Mage 区块[还没绑 Key](images/issue-365/settings-mage-add.png)、[绑了之后](images/issue-365/settings-mage-bound.png)；广告想法页的[出图设置里选 Mage](images/issue-365/image-settings-mage.png)；[付费按钮上的美元上限和 Gem 数](images/issue-365/paid-button-mage-gems.png)。
- **要看的日志和告警。**
  - `deferred_lookup_failed`：查结果出错。适配代码自己的错误也只会在这里出现（任何查询异常都只算“这次没查到”，过一会儿再查，到总时限 30 分钟才记为不确定），所以上线头几天要看这一行。
  - `deferred_lookup_key_unavailable`：存着的 Key 打不开（解密出错）时才有这一行。等图期间 Key 被移除**没有**日志：任务每 60 秒再问一次，到总时限（30 分钟）这张图记为不确定；Key 被换成另一个时，直接用新的去查。
  - 运维告警 `generation charge above maximum`：Mage 报告的扣费高于这张图预留的上限，说明上限配低了。
  - 日志里不会有 Key、上传凭条的签名地址和结果图片的地址；Mage 自己接口的请求行（提交、要凭条、查状态）照常有。
- **已知的限制。**
  - **Mage 同一个账号同时最多 20 个请求（设计 §3.2）：#366 处理了，办法是限制同时在出的图数。** 同一个工作区在 Mage 上“已经发出、还没有结果”的图最多 16 张（留 4 个给客户自己在 Mage 里的使用和结果不确定的图）；超过的留在排队里，每 10 秒看一次有没有位置，轮到了才提交，每张图仍然只提交一次。没有把 `429` 改成“稍后再提交”：`429` 仍然是没有发出（`mage_429`，不扣费，预留释放），这张图用重出来补。还会碰到 `429` 的两种情况：客户同时在别处大量使用同一个 Mage 账号；两个工作区绑了同一个 Mage 账号的 Key（各数各的，加起来可以超过 20）。详见下面“首批用谁出图（#366）”。
  - Mage 把说明里“@ 加字母”当成引用。预览时就拒绝并说明原因；检查的是真正发出去的整段文字，包括产品资料（里面有邮箱也算）。
  - Mage 出的图不保证正好是所选的比例：量到的比例和所选的相差超过 1% 时，用现有的模糊补边适配，证据里留原图的尺寸。
  - Mage 不能存成测试计划的默认出图设置（`app/plans/defaults.py` 只认另一份适配器名单，Mage 不在里面）；在出图设置里每次可以选它。
  - Mage 没有接图片工具（放大、去背景、擦除）；Mage 出的图照常可以用 OpenAI 的图片工具处理。
  - Run 页的“重试失败条目”对 Mage 的条目不可用：它按另一条路径的价格表（`app/generation/pricing.py`）重新预留，里面没有 Mage，所以以 `unpriced_call` 拒绝，什么都不入队，也不会向 Mage 提交第二次（有回归测试）。Mage 的失败图用广告自己的“重出”来补（新条目、新预留）。让这个入口对新平台可用、并补上“已经受理过的条目绝不再提交”的保护，另开 Issue 跟进；在那之前这个入口对 Mage 的条目一直是拒绝。
  - 预览快照里 `cost_policy.estimated_per_call` 对 Mage 是 `"0"`（它读的也是那张价格表）。这只是内部证据：页面显示的最高费用和预留的金额都来自部署配置的上限。
  - 等图期间工作区的成员或权限变了，这张图记为不确定，需要用户核对（#364 的已有行为；Mage 的等待通常只有几十秒）。
  - 查结果一直出错时（Key 换成了别的账号的、平台一直报错），每 2 秒重查一次，直到 30 分钟的总时限才记为不确定：一张卡住的图大约 900 次带 Key 的查询（#364 的已有设计）。要不要加退避，等门槛 1 量过真实情况再定。
  - 上传凭条和结果图片的地址只检查是不是 `https://`，没有再挡内网地址：地址来自 Mage 带 Key 的接口，请求不带 Key、不跟随跳转。取图的超时是按每次读取算的，慢慢滴的下载只受 50 MB 的大小上限约束。
  - 按钮上的美元上限按现有规则向上取整到分，Gem 数按配置的上限换算，所以会看到“最多 US$0.08（约 71 Gem）”这样的组合（配的是 $0.071）。
  - 失败的图在广告卡片上只说“这张没出来”，不说原因（所有供应商都这样；#377 以后，因为供应商文字规则没发出去的图在卡片上直接写原因）。原因在三个地方看得到：首批一张都没出来而停下时，停下的那张卡片按供应商说明原因（#366）；重出被预览拒绝时（比如说明里有 `@`）当场说明；Run 页上这张图的记录里。
  - 客户自己要知道的：Mage 账号如果开了自动充值，余额不足时 Mage 会扣客户的卡；Mage 的无限套餐不适用于接口；买的 Gem 90 天过期；结果图片在 Mage 那边保留 30 天（我们取回后存自己的）。
- **回滚。** 把 `mage` 从 `MARKETAI_GENERATION_MAX_COSTS_JSON` 里拿掉并重新部署：新的预览选不到 Mage；拿掉之前已经做好的预览在过期前（最长 30 分钟）仍然可以提交，因为提交时不再查价格；已经受理、还在等的图照常取回和结算。代码不用回退。要连代码一起回退时，先确认没有还在等的 Mage 图（`provider_attempt_events` 里有 `provider_accepted` 而没有终局事件的调用），否则回退后没有代码去取它们。

## 元素不是英文时说清楚是哪一项（#360）

#358 部署以后，策略语言是中文的广告想法上“再加一种讲法”仍常失败：模型常把广告的 `elements` 写成中文。元素会原样交给出图模型，所以要求英文，这条规则本身没错。但拒收时错误只说 `image_brief`（那一次的 `image_brief` 其实是英文），显式重试时模型去改本来就对的地方，很可能再错。2026-12-16、17 的四次失败里有三次是元素写成了中文。

- **代码（随合并部署生效）**：起草广告想法、追加主张或讲法、写版本时，英文检查的错误指到真正不是英文的那一项（`visual_brief`、`elements`、缺少的 `image_brief` 或它的某一项；版本的元素是 `versions.N.value`），说明里列出要改成英文的项。发给 OpenAI 的格式说明和追加内容的重试说明都写明：elements 的 key 和 value 用英文。错误码不变，页面文案不变。
- **服务器**：不用改。没有数据库变化。
- **核对**：部署后在策略语言是中文的产品上点一次“再加一种讲法”，新的讲法出现在主张下；如果还是被拒，`marketing_planning_calls.output_json.validation_errors` 指到真正不是英文的那一项，再点一次会带着这条错误重写。
- **回滚**：回到上一个镜像就行。

## 再加一种讲法用真实模型失败（#358）

广告想法页上“再加一种讲法”用 OpenAI 时每次都失败（`planner_output_invalid`）。OpenAI 的严格格式把广告的 `elements` 写成键/值对数组，服务端本该还原成字典，但只还原了 `combinations` 里的广告；只加一种讲法时回答里是单个 `combination`，没被还原，整个回答就被校验丢掉了。这个问题从 #200 起就在；加新主张、一次加多种讲法不受影响。失败的调用照样按用户的 Key 计费（每次不到 $0.002）。

- **代码（随合并部署生效）**：单个 `combination` 的键/值对也还原成元素，规则和 `combinations` 一样（重名、格式不对照样拒绝）。
- **页面**：“再加一种讲法”旁边的提示跟着这次调用变：进行中显示 Started；失败时就在按钮旁说原因（以前只在页面最上面说，按钮旁一直显示 Started）；加好以后提示消失，新的讲法出现在主张下。“再想一个主张”旁的提示也跟着变，它的失败原因还是只在页面顶部说（就在按钮上方）。
- **服务器**：不用改。没有数据库变化。
- **核对**：部署后在一个已经出完图的产品上点一次“再加一种讲法”，新的讲法出现在这个主张下。
- **回滚**：回到上一个镜像就行。

## 比主张、比讲法只带原样（#334）

同一份广告想法上开第二个梯子测试时，以前比元素做出的版本图也通过了质检，会被带进比主张、比讲法的轮次：一种讲法的组里多出版本的图，各组张数不一样。维护者 2026-12-16 定下只带原样。

- **代码（随合并部署生效）**：比主张（第 1 轮和“换新主张重测”）、比讲法的轮次只带每种讲法的原样（它在广告想法里的第一张广告）通过质检的图；版本图留到比元素。只有版本通过、原样没通过的主张不算有通过的图。比讲法前“补齐每种 2 张”也只数原样的图。比元素的生成报价在原样的图被重新打回时直接说 `ads_not_passed`；原样在上一轮有 4 张以上的图时直接说 `original_pictures_too_many`（版本最多从 4 张图做），按钮不再走到死路。已经冻结的轮次不变。
- **页面**：第 1 轮的说明写明比元素做出的版本不算；生成卡片有新原因的中英文文案。
- **服务器**：不用改。没有数据库变化。
- **核对**：部署后在已经比过元素的产品上看第 1 轮报价，每个主张的组里只有原样的图。
- **回滚**：回到上一个镜像就行。

## 缓存写入价：gpt-6-luna（#353）

`gpt-6-luna` 默认把 1,024 token 以上的提示词写进 OpenAI 的提示词缓存。写进去的每个输入 token 收 $0.125（输入价的 1.25 倍），不是 $0.10（[提示词缓存说明](https://developers.openai.com/api/docs/guides/prompt-caching)，2026-12-15 读取）。2026-12-15 在线上用真实 Key 跑了一次新开头。每次调用的回执里，几乎整段提示词都算作缓存写入。#349 的报价没算这一项，所以最高费用的输入部分最多少算 25%。

- **代码（随合并部署生效）**：模型登记表给 `gpt-6-luna` 记上缓存写入价 $0.125。报价时，每个输入 token 都按可能收的最贵那种价算。结算时，回执里的 `cache_write_tokens` 按写入价算。`gpt-5.4-mini` 等更早的模型写缓存不另收钱，报价不变。价格规则版本是 `openai-chat-2026-12c`：部署时还没提交的报价会失效，要重新报价。
- **报价变化**：读取一步的最高费用从 $0.016421 变成 $0.01902625，开始按钮仍显示约 US$2.82。生成图的自动检查，只有生成图时从 $0.004723 变成 $0.005404，加 3 张参考图时从 $0.007123 变成 $0.008404。
- **服务器**：不用改。策划和营销视觉检查每次的上限还是 $0.10，按缓存写入价算也够：一次策划最多约 $0.016（96,000 输入 + 8,192 输出），一次视觉检查最多约 $0.024（160,000 输入 + 8,192 输出）。
- **核对**：部署后在开始页看报价，读取一步约 $0.019。
- **回滚**：回到上一个镜像就行，没有数据库变化。

## 换对话模型：gpt-6-luna（#349）

OpenAI 在 2027-01-14 停用 `gpt-4.1-mini`。线上的策划和营销视觉检查都用它，到期后会像 #348 那样被 404 拒绝：新开头读完产品停在理解一步，图的检查做不了。换成 OpenAI 推荐的替代 `gpt-6-luna`。它的[模型页](https://developers.openai.com/docs/models/gpt-6-luna)（2026-12-15 读取）写明：每百万 token 输入 $0.10、缓存输入 $0.01、输出 $0.50；能看图，支持结构化输出和 Chat Completions。

- **代码（随合并部署生效）**：模型登记表加 `gpt-6-luna`，并把它设成默认对话模型。产品读取、生成图的自动检查和竞品扫描原先用 `gpt-5.4-mini`（#348），现在改用它，报价跟着变低。价格规则版本是 `openai-chat-2026-12b`。推理强度发 `none`：它默认是 `medium`，推理会占掉答案要用的输出上限。策划和营销视觉检查的请求也按登记表发这个推理强度。读取时的图片按 `detail: high` 发，每张图的上限按 4,000 token 算。超过 272K 输入 token 的请求按 2 倍输入、1.5 倍输出计价。
- **服务器（合并部署以后手动改）**：在 `/srv/ads/api.env` 和 `/srv/ads/worker.env` 里，把 `MARKETAI_PLANNING_MODEL` 和 `MARKETAI_MARKETING_QC_MODEL` 改成 `gpt-6-luna`；如果设了 `*_MODELS_JSON`，里面的 `openai` 条目也改。然后执行 `c up -d --wait api worker`（见 `docs/operations/vps-runbook.md`）。两项每次最高费用（`*_MAX_COST_USD=0.10`）不用改：按 `gpt-6-luna` 的价格，一次策划最多约 $0.016，一次视觉检查最多约 $0.024（按缓存写入价算，见 #353）。
- **核对**：在开始页看报价，然后用真实 Key 跑一次新开头（读取 → 理解 → 想广告 → 出图 → 检查）。跑之前先确认费用上限。
- **回滚**：2027-01-14 以前，可以把这两个变量改回 `gpt-4.1-mini-2025-04-14`，再执行同一条命令。代码回到上一个镜像后，默认对话模型回到 `gpt-5.4-mini`。

## 新开头上线（ADR 0018、ADR 0019）

本节写上线要做什么、打开后怎样确认、出问题怎样关回去。2026-11-30 先按 main `802c545` 整理，当时 #289 还没合并、开关还关着；同一天开关打开后，按 main `b30ec96` 补上了“现状”和“上线进度”。核对时看了 Railway 控制台、生产的公开页面和首批报价接口，没有连生产库。生产上的证据（工作区、产品、截图、首批编号）放私有仓库 `marketai-ops`，不进本仓库。

- **范围。**
  - 第 1 步（依赖图 [#187](https://github.com/heart-cannot-beat/marketai/issues/187)）：贴链接 → 广告想法 → 核对 → 下载。验收见[第 1 步验收记录](ads-first-step-1-acceptance.md)。
  - 第 2 步（依赖图 [#245](https://github.com/heart-cannot-beat/marketai/issues/245)）：留下的广告 → 拿去测试 → 广告包 → 传回报表 → 看结果、测试记录。验收见[第 2 步验收记录](ads-first-step-2-acceptance.md)。
  - 之后的修复：
    - #286（修 #285，连点“留下这张”少算一张）；
    - #288（修 #268，GPT-Image 出的 4:5 图真的是 4:5）；
    - #289（修 #267，整理事实被拒时自动重来一次）；
    - #292（修 #291，读产品被 Key 挡住时说清楚是 Key 的问题）；
    - #294（修 #293，引用末尾多一个原文没有的句号不再被拒）；
    - #296（修 #295，4:5 图整张保留、左右补模糊的边，不再切掉顶部的标题）；
    - #298（修 #297，事实出处检查不再拦下首批，对不上的事实自动挪进“没有出处的说法”）；
    - #300（修 #299，用读产品照片出的广告打包后，这一轮能读出来）；
    - #302 的修复：只测一张广告时，“一起看”不再问“对比是否成立”，不用再写理由。
  - 不含第 3 步：产品里的“结论”仍然链到改版前的测试页。
- **现状（2026-11-30）。** 开关已经在生产上打开，所有工作区的用户都看到新开头；改版前的营销测试在左边栏“更多功能 → 改版前的测试”。
  - 生产跑的是 main `b30ec96`（#289）：Railway 上 web、api、worker 在线，Release 服务执行完成；worker 当前生效的部署是这个提交，api 的首批报价已是 7 步。
  - 开关是在 Railway 的 web 服务上加 `NEXT_PUBLIC_MARKETAI_ADS_FIRST=true`、重新构建后打开的，api、worker 和其他变量都没动。生产登录页加载的公开脚本里，开关从 `adsFirstEnabled:!1` 变成了 `adsFirstEnabled:!0`。
  - 开关是全站统一的，没有只给一个工作区先开的办法，所以第 5 步“告诉用户之前先走一遍”做不到：打开那一刻起，用户就都能看到。
  - 上线顺序走到哪一步、还差什么，见“上线进度”。
- **来源。** 第 1 步的上线清单原来写在 [#204 的评论](https://github.com/heart-cannot-beat/marketai/issues/204)里，第 2 步的写在第 2 步验收记录的最后。本节把两份合在一起，按 #289 改了最高费用的算法，并补上迁移和回滚。

### 迁移

12 个迁移随各自的 PR 合并，由 Release 服务自动执行。库的 head 是 `zzw250a1b2c3`；#286、#288、#289 都没有迁移。

| 迁移 | Issue | 合并提交 | 做了什么 |
| --- | --- | --- | --- |
| `zzm189a1b2c3` | #189 | `dc58f7f` | `marketing_projects` 加 `flow`（默认 `plan_first`）、`market`、`ad_language`、`ideas_json`；新表 `marketing_ad_keeps` |
| `zzn193a1b2c3` | #193 | `698b695` | 新表 `marketing_first_batches`；给 Worker 加 16 项现有表的权限 |
| `zzo197a1b2c3` | #197 | `2fd4fb8` | `marketing_ai_qc_calls` 的 `round_id` 改为可空，加 `project_id` 和两条 CHECK |
| `zzp198a1b2c3` | #198 | `30852b5` | 新表 `marketing_ideas_export_records` |
| `zzq200a1b2c3` | #200 | `f1076e0` | `marketing_feedback_drafts`、`marketing_image_edits` 的 `round_id` 改为可空，加 `project_id`；新表 `marketing_ideas_uploads` |
| `zzr233a1b2c3` | #233 | `d83bdf7` | 新表 `marketing_product_photos`；`reference_objects` 加一条唯一约束 |
| `zzs241a1b2c3` | #241 | `0f0e008` | 只加授权：Worker 读 `workspace_provider_bindings` |
| `zzt247a1b2c3` | #247 | `07d9a41` | `marketing_projects` 加 `source_project_id` 和一条只约束 `ads_test` 行的 CHECK |
| `zzu253a1b2c3` | #253 | `a5cd68a` | 新表 `marketing_round_schedule_changes` |
| `zzv254a1b2c3` | #254 | `8fad842` | 新表 `marketing_round_deviations` |
| `zzv252a1b2c3` | #252 | `d1b0c9b` | `marketing_ad_bindings` 加 `replaces_id`、`removed`、`actor_id`；唯一约束换成只约束首条记录的部分唯一索引 |
| `zzw250a1b2c3` | #250 | `30934ee` | `marketing_qc_reviews.quality_review_id` 改为可空 |

- 链的顺序是 `zzv254` 在 `zzv252` 之前（看各文件的 `down_revision`），和 Issue 号的顺序相反。
- 新表都开了强制 RLS、带 `tenant_isolation` 策略，授权同步写在 `deploy/postgres/domain-tenant-roles.sql`。
- 改版前的代码不写这些新列和新 `flow`，各迁移的注释写明了旧版本在迁移期间照常运行。
- **部署记录。** GitHub 上 Railway 的部署记录里，这 12 个提交都有 `success`，但记录不分服务，不能据此确认 Release 服务执行了迁移；`802c545`（#288）当时也只有一个服务报了 `success`。#289 合并后在 Railway 控制台上核对：`b30ec96` 这一轮 web、api、worker 都在线，Release 服务执行完成。Release 跑的是 `alembic upgrade head`，这个提交的 head 是 `zzw250a1b2c3`，所以库应当在这个版本；没有连生产库直接查 `alembic current`。

### 配置清单

API 和 Worker 两个服务都要配，值一样。

| 用途 | 变量 | 要求 | 缺了会怎样 |
| --- | --- | --- | --- |
| 出图 | `OPENAI_IMAGE_MODEL` | 首批用的 OpenAI 图片模型 | — |
| 出图价格 | `MARKETAI_GENERATION_MAX_COSTS_JSON` | 有这个模型的 `1K` 上限，例如 `{"openai":{"<模型>":{"1K":"<部署报价>"}}}` | 报价是 `price_unavailable`，开始页的按钮点不了 |
| 策划（整理事实、想主张） | `MARKETAI_PLANNING_PROVIDER` / `_MODEL` / `_MAX_COST_USD` 已经是 `openai` 就不用改；否则加 `MARKETAI_PLANNING_MODELS_JSON` 的 `openai` 条目 | 模型支持 JSON 输出；`max_cost_usd` 大于 0、不超过 10，是部署报价，不是供应商现价 | `planner_not_configured`，开始不了 |
| 视觉检查（首批的单图检查、第 2 步的“一起看”） | `MARKETAI_MARKETING_QC_PROVIDER` / `_MODEL` / `_MAX_COST_USD` 已经是 `openai` 就不用改；否则加 `MARKETAI_MARKETING_QC_MODELS_JSON` 的 `openai` 条目 | 模型支持图片输入和结构化 JSON；上限的要求同上 | 首批是 `qc_not_configured`，整个开始不了；“拿去测试”的按钮写“这个站点还没把设置配好” |
| 读产品 | 不用配 | 用 OpenAI 默认的读产品模型，费用上限由代码里的模型登记算出 | — |
| Meta 写入 | `META_WRITE_ACCESS_TOKEN` | 保持为空；广告由人在 Meta 后台建 | — |
| 网页开关 | web 服务的 `NEXT_PUBLIC_MARKETAI_ADS_FIRST` | `true` 才打开。它在构建时写进页面（`deploy/railway/Dockerfile.web` 的 ARG），改了要重新构建 | 不设就是关着 |

格式见根目录的 `.env.example`、`docs/development.md`、`docs/product/ai-marketing-planning-slice.md`（“正式 AI 策划配置”）和 `docs/product/ai-marketing-ai-qc.md`。

### 花费上限够不够首批

- **首批最高费用** = 读产品上限 + 策划上限 × 4 + 1K 出图上限 × 6 + 检查上限 × 6。
  - 策划的 4 次是：整理事实、想主张，以及两者各一次被拒后重新起草的额度（#193、#267）。没用上的额度不收费。
  - #289 合并之前是 × 3。
- 报价拿这个总数和工作区的**单次**、24 小时、每期上限逐项比，任何一项不够，开始页就写“这次会超过工作区的花费上限”，按钮点不了。
- 新工作区默认单次 $5、24 小时 $20、每期 $100。按 `.env.example` 的示例价格（策划 0.10、1K 出图 0.30、检查 0.10），总价约为读产品 + 0.40 + 1.80 + 0.60 ≈ $2.9，单次上限够用。
- **用生产的真实配置算一遍。** 超过 $5 时，要么调低部署报价，要么调高新工作区的默认单次上限（`MARKETAI_PLATFORM_MAX_PER_OPERATION`，这是另一个决定）。
- 第 2 步的费用另算：每次“开始测试”的按钮写这一次“一起看”检查的最高费用，用户点一次就是确认。

### 上线顺序

每一步都只能由维护者做：要改 Railway 配置、用真实的 Key、在生产上操作。

1. **确认生产在跑最新的 main。**
   - 在 Railway 上看 api、worker、web 和 Release 服务都部署到了同一个 main 提交（包含 #289）。
   - 在领域库上，`alembic current` 是 `zzw250a1b2c3`。
   - 第 2 步的两张新表 `marketing_round_schedule_changes`、`marketing_round_deviations` 开了 RLS，三种角色的授权和 `deploy/postgres/domain-tenant-roles.sql` 一致。
2. **按“配置清单”核对 API 和 Worker 的设置**，两边的值要一样。
3. **先确认报价（开关还关着时就能做，接口不受开关控制）。** 用一个只绑了 OpenAI Key 的测试工作区登录，在浏览器打开 `/api/domain/v1/w/<测试工作区 slug>/marketing/first-batch-quote`。要看到：
   - `"available": true`；
   - `maximum_cost` 和上面算的一样；
   - `steps` 有 7 步，其中包括 `understanding_retry`；
   - `image_model` 是预期的模型。

   `unavailable_reason` 是什么，就回到第 2 步补什么。
4. **打开开关。** 在 Railway 的 web 服务上加 `NEXT_PUBLIC_MARKETAI_ADS_FIRST=true`，然后触发重新构建。API 和 Worker 不用动。发布那一刻已经打开、还没刷新的页面，新开头的图会显示不出来，刷新即好（#222）。
5. **打开后，告诉用户之前，用测试工作区走一遍第 1 步。** 贴一个可以公开的产品页：
   1. 空工作区打开 `/w/<slug>`，直接是开始页；按钮写“开始 · 最多 $X”，和第 3 步的报价一致。
   2. 点一次开始，之后不用再点：读产品页依次出现事实、主张，6 张图出来，检查跑完，自动打开广告想法页。
   3. 全程不出现 `credential_required`、`planner_not_configured`、`qc_not_configured`，也不出现任何错误码或内部编号。
   4. 下载的图是 1024×1280（4:5）。模型画的整张都在图里，顶部的标题和底部的字没有被切掉，左右两条是同一张图模糊后的边（#268、#295）。
   5. 如果整理事实时有一条引用被拒，首批会自己再起草一次，不停下（#267）。被拒的原因记在领域库 `marketing_planning_calls` 那次调用的 `output_json` 里，`validation_errors` 写明是哪条事实。
   6. 留下两张 → 只下载图片 → 下载前核对勾完 → 下载到 2 个文件。
   7. 设置里本月用量增加的金额，不超过按钮上的最高费用。
   8. 另一个工作区的成员看不到这个产品。
   9. 已有的营销测试，从左边栏“更多功能 → 改版前的测试”照常打开。
   10. 如果 Key 所在的 OpenAI 组织还没通过图片模型的验证，出图会停下，读产品页会说明要去 OpenAI 后台处理。这是 OpenAI 的限制，不是故障。
6. **接着走第 2 步。**
   1. 留下两张核对过的广告 → 拿去测试 → 三个问题。
   2. 按钮应写“开始测试 · 最多 $X”，X 大于 0；如果写的是“这个站点还没把设置配好”，回到第 2 步核对视觉检查的配置。
   3. 点开始 → “一起看”的检查 → 下载广告包。实际花费不超过按钮上的金额。
7. **几天后，用真实的报表走完第 2 步。**
   1. 在 Meta 后台用广告包里的广告名建广告。MarketAI 里 Meta 写入保持关闭。
   2. 投出去以后，导出真实报表传回来：看列名、币种、时区、归因窗口能不能认出来，广告名里的短键能不能自动预填对应。
   3. 到期后看一次结果；测试记录里列出这次测试和每一份上传。

任何一步不对，就按下面的“回滚”关回去，查清原因、修好以后，从第 3 步重新开始。

### 上线进度

截至 2026-12-01，对照上面的“上线顺序”：

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 生产在跑最新的 main | 部分确认 | api、worker、web 在线，Release 执行完成，见“迁移”的部署记录。没有连生产库，`alembic current` 和两张新表的 RLS、授权都没有直接查。 |
| 2. 核对配置 | 由报价间接确认 | 没有逐个看变量。第 3 步的报价可用，说明出图模型、出图价格、策划和视觉检查都已配好，否则报价会写对应的 `unavailable_reason`。 |
| 3. 先确认报价 | 完成 | 开关关着时，用维护者的工作区看报价：`available: true`，6 步。#289 部署后变成 7 步（含 `understanding_retry`），`maximum_cost` 和“花费上限”的算法一致，开始按钮写“最多 $2.86”，在新工作区默认的单次上限 $5 以内。 |
| 4. 打开开关 | 完成 | 见“现状”。打开后，登录的工作区首页直接是新的总览页。 |
| 5. 走第 1 步 | 完成 | 第 1 次：读产品停下，工作区绑定的 OpenAI Key 已经过期，没有收费；页面提示有误导，#292 已修（#291）。第 2 次（换 Key 后）：整理事实连续两次被拒，原因是模型在引用末尾补了原文没有的句号；#294 修好（#293）后点“再试一次”，事实、主张、6 张图、检查都走完，图是 1024×1280，记账约 $2.81，在“再试一次”后的上限 $2.95 以内，全程没有错误码。但 6 张里 5 张顶部的标题被 #268 的居中裁切切掉，模型还在图上加了没有依据的字（检查都标了出来），所以没有留下、没有下载。第 3 次（#296 补边部署后，换一个产品页）：整理事实又连续两次被拒。每份草稿里，一条是模型真的写错了（自己算出页面上没有的数；把小标题和别处的问答拼在一起），一条只是把规格表几格用空格连成一行。维护者决定检查不再拦下首批（#297）。#298 部署后在第 3 批上点“再试一次”：拼接的那条事实挪进了“没有出处的说法”，只差空白的那条算对上，首批没有停；6 张图都是 1024×1280，标题完整，左右是模糊的补边；记账约 $2.81，全程没有错误码。留下两张：一张图上加了事实里没有的部件说明，这次没有下载；另一张勾了它用到的 3 条事实和产品照片的确认，检查意见“缺一句速度因车而异”按维护者的决定算没问题，下载了 1 个文件。 |
| 6. 走第 2 步 | 完成，只有一张广告 | 第 5 步只下载了一张，所以用这一张开始测试，不是清单里的两张：每单成本 $40 算成功，这一轮记录 $800，跑 7 天（12 月 2 日到 8 日，12 月 17 日起看结果）。按钮写“开始测试 · 最多 $0.10”。“一起看”的检查跑完；这一轮只有一张广告，没有可比的图，“对比是否成立”一项是“看不出来”，写了理由后继续。打包请求成功，但之后这一轮读不出来（500）：广告用的是读产品时抓到的照片，记录里没有创意库版本，接口不收空值。#300 修好（#299），部署后这一轮照常打开，广告包能下载。包里 5 个文件：1 张 1024×1280 的图，文件名是它的 SHA-256，和记录一致；`ads.csv` 1 行，广告名带 `MA-` 短键，标题、正文和第 1 步核对过的一致；每日数据模板；`README.txt` 写明币种、时区、归因窗口（点击后 7 天或浏览后 1 天）和报表日期；`manifest.json`。这次检查的实际花费没有单独核对，按钮上限是 $0.10。 |
| 7. 用真实报表走完第 2 步 | 没开始 | 等维护者在 Meta 后台用广告包里的广告名建广告、投出去。 |

还没处理的已知问题：

- 开始前的报价只检查工作区“有没有” OpenAI Key，不检查它是否还有效。Key 过期时，用户要先点一次开始，读产品停下后才知道（不收费）。要不要在开始前先校验 Key，还没定。
- #266：没有产品照片时，同一批 6 张图里的产品长得不一样。
- 产品页的参数只写在小标题里时（如防护等级、线长、认证编号），整理事实可能漏掉它们。图上出现这些字时，检查会报“没有事实依据”，虽然页面上写着。
- Key 过期那一次，读产品预留的 $0.05 在 24 小时账目里既没有结算也没有释放，可能一直占着“未结算”额度。还没查清。
- 挪进“没有出处的说法”的内容，主张、文案和出图都不能用；但模型换个说法再写进去时，按字面比对拦不住，要靠下载前的检查和核对。
- 第 3 步“结论”还没做，见“范围”。

### 回滚

**先关开关，不动数据。**

1. 把 web 服务的 `NEXT_PUBLIC_MARKETAI_ADS_FIRST` 删掉或设为空，重新构建 web。
2. 开关只在网页上起作用，后端不受它控制。所有新开头的接口照常挂载，服务端没有对应的开关。关掉以后：
   - 新开头的页面返回 404：总览、开始页、竞品页，以及产品下的广告想法、产品资料、结论、拿去测试、测试记录（页面带 `adsFirstOnly`，见 `web/lib/workspace-bootstrap.ts`）；
   - 左边栏换回改版前的功能列表，`/w/{slug}` 落到 `/experiments`；
   - 改版前的接口看不到新开头的项目：`get_project` 默认只找 `plan_first`，营销测试列表也只列 `plan_first`。按轮次编号操作的接口还认 `ads_test`，但不认 `ads_first`；
   - 新开头建的产品、广告和测试都留在库里，接口也照常返回；产品本身仍出现在改版前的产品页里（第 1 步上线清单在本地栈核实过）。
3. 已经开始的首批，会在 Worker 里照常跑完、照常结算。关开关不会中断它，也不会重复收费。
4. 进行中的测试项目在关掉期间没有页面可看，数据不受影响。重新打开开关以后，可以接着传报表、看结果。

**不回滚 schema。** 生产一旦有了新开头的数据（首批、留下的广告、核对和下载记录、测试项目），就保留表和证据，用前向迁移或修代码来处理。各迁移的 downgrade 如下（逐个读过代码），按执行顺序从 head 往下列：

| 迁移 | downgrade 前先查什么，有行就拒绝 | 检查通过后 |
| --- | --- | --- |
| `zzw250a1b2c3` | `marketing_qc_reviews` 里 `quality_review_id` 为空的行 | 把这一列改回 NOT NULL |
| `zzv252a1b2c3` | `marketing_ad_bindings` 里 `replaces_id` 不为空或 `removed` 的行 | 删三列，恢复原唯一约束。**`actor_id` 会直接丢掉，不检查**；确认人仍留在 `marketing.test_bindings_confirmed` 审计事件里 |
| `zzv254a1b2c3` | `marketing_round_deviations` 有行 | 删表 |
| `zzu253a1b2c3` | `marketing_round_schedule_changes` 有行 | 删表 |
| `zzt247a1b2c3` | `marketing_projects` 里 `flow = 'ads_test'` 的行 | 删 CHECK、索引、外键和列 |
| `zzs241a1b2c3` | 不查 | 撤销 Worker 读 `workspace_provider_bindings` 的权限 |
| `zzr233a1b2c3` | `marketing_product_photos` 有行 | 删表和那条唯一约束 |
| `zzq200a1b2c3` | `marketing_ideas_uploads` 有行；两张表里 `project_id` 不为空的行 | 删表，把 `round_id` 改回 NOT NULL |
| `zzp198a1b2c3` | `marketing_ideas_export_records` 有行 | 删表 |
| `zzo197a1b2c3` | `marketing_ai_qc_calls` 里 `project_id` 不为空的行 | 撤销 Worker 的 INSERT，删约束和列，把 `round_id` 改回 NOT NULL |
| `zzn193a1b2c3` | `marketing_first_batches` 有行 | 撤销 Worker 的 16 项权限后删表。按列授的 `UPDATE (…)` 是按整表撤销的（`privilege.split(" ")[0]`），见下面第三条 |
| `zzm189a1b2c3` | `marketing_projects` 里 `flow = 'ads_first'` 的行；`marketing_ad_keeps` 有行 | 删表和四列 |

- **事务。** 迁移在一个事务里执行（`migrations/env.py`），有一步拒绝，整条 downgrade 都回滚，库停在原版本。在 PostgreSQL 上，每个带检查的 downgrade 都先关掉本事务的行级安全，免得强制 RLS 让计数变成 0、检查被跳过。
- **测试。** 9 个迁移在 SQLite 上有“空库能降、有行就拒绝”的测试。`zzn193`、`zzo197` 没有拒绝的测试，`zzs241` 没有直接的测试。没有在 PostgreSQL 上测过任何一条拒绝。
- **`zzn193` 降级后的 Worker 权限。** 降级把 `resolution_previews`、`spend_guardrails` 上按列授的 UPDATE 按整表撤销。`deploy/postgres/domain-tenant-roles.sql` 在迁移前后都会重新执行，所以降级后 Worker 到底有哪些权限，取决于当时用的是哪一版角色文件。这一条按代码推断，没有演练。

**代码回退**（按代码推断，没有演练）：

- **做法。** 在 Railway 上把 api、worker、web 重新部署到更早的成功部署，库保持在 `zzw250a1b2c3`。
- **不要让 Release 服务用更早的代码再跑一次。** 旧代码里没有当前库版本的迁移文件，`alembic upgrade head` 会找不到 `zzw250a1b2c3`，Release 会失败。
- 只是想停掉新开头，关开关就够了，不需要回退代码。

### 已知未覆盖与待分诊

- **只有维护者能验的：**
  - 用真实的 Key 跑完首批和“一起看”；
  - 真实的出图供应商用上自己上传的产品照片；
  - 真实 Meta 导出的报表。

  见“上线顺序”第 5–7 步，以及两份验收记录里标“留给维护者”的条目。
- **#266（待分诊）：** 没有产品照片时，同一批 6 张图里的产品每张都长得不一样。有照片时没有这个问题；在定下做法之前，可以先请用户上传产品照片。
- **两步验收时看到、没改的：** 见第 1 步验收记录的“复验时看到、这次没改的”，和第 2 步验收记录的“看到、这次没改的”。
- **教程：** [新开头教程](../tutorials/ads-first-tutorial.html)的截图是本地栈 Controlled Mock 拍的；`validation.json` 记的是 #259 那一版。

## 一层一层往下测上线（ADR 0020）

本节写上线要做什么、打开后怎样确认、出问题怎样关回去。2026-12-13 按 main `8d646d0` 整理（依赖图里的 12 块都已合并）。这一块看不到生产：本节只写清单，不写生产现在的状态；生产上的证据（工作区、产品、截图、真实报表）放私有仓库 `marketai-ops`，不进本仓库。生产从 2026-12-03 起在维护者自己的服务器上（`deploy/vps/`，日常操作见 [`docs/operations/vps-runbook.md`](../operations/vps-runbook.md)）；上面“新开头上线”一节里讲 Railway 的地方已经过时，本节照服务器的做法写。

- **范围。** 依赖图 [#313](https://github.com/heart-cannot-beat/marketai/issues/313)，设计 `docs/superpowers/specs/2026-12-07-test-ladder-design.md`，合同 [ADR 0020](../adr/0020-test-one-layer-at-a-time-and-qc-only.md)。验收见[一层一层往下测验收记录](test-ladder-acceptance.md)。
  - 广告想法页的“留下这张”换成质检“通过 / 打回”；通过质检的广告进一个测试，在同一个测试里一轮比主张、一轮比讲法、一轮比元素。前两轮按每次加购成本判（点击后 1 天），第 3 轮按订单判（点击后 7 天、浏览后 1 天）；每轮给出赢了、输了、以后再试或本轮无结论，以及下一步；可以提高上限、先到这里。
  - 12 块，每块一个 Issue、一个 PR（都已合并）：

    | 块 | 内容 | Issue | PR | 合并提交 |
    | --- | --- | --- | --- | --- |
    | L0 | 合同、ADR 0020、设计和计划 | #314 | #327 | `1ccff8a` |
    | L1 | 质检记录（通过 / 打回） | #315 | #328 | `8079db3` |
    | L2 | 每次加购成本：读报表、判断、目前的数字 | #316 | #329 | `cf412c9` |
    | L3 | 比主张的第 1 轮：报价、开始、广告包说明 | #318 | #330 | `54cd336` |
    | L4 | 梯子的读模型：每轮输赢、下一步、主张标签 | #319 | #331 | `b4941c9` |
    | L5 | 开下一轮、提高上限、先到这里 | #320 | #332 | `b78c4a8` |
    | L6 | 比讲法的出图 | #317 | #333 | `8d143ef` |
    | L7 | 比元素的版本 | #321 | #335 | `cc3ace9` |
    | F1 | 广告想法页的质检、新开关 | #322 | #336 | `708c4ae` |
    | F2 | 比主张的“拿去测试” | #323 | #337 | `9f5a8fb` |
    | F3 | 测试页的梯子 | #324 | #338 | `f657519` |
    | F4 | 比讲法、比元素的出图和开下一轮、提高上限 | #325 | #339 | `8d646d0` |

  - 收尾（Z，[#326](https://github.com/heart-cannot-beat/marketai/issues/326)）：端到端 `web/e2e/ads-first/test-ladder.spec.ts`、本节、验收记录。
  - 接口从 281 个变成 292 个（11 个新接口，见设计计划的 E13）；已有接口的返回没有加字段，只有 `get_marketing_test_progress` 多了一个可选的查询参数 `include_adds_to_cart`。
  - 不含：产品里的“结论”页和放量（第 3 步）。第 3 轮达标的组合只写成“按订单达标的组合”，不进 `confirmed_combinations`。后来的测试把以前的版本图带进比主张、比讲法的轮次的问题 [#334](https://github.com/heart-cannot-beat/marketai/issues/334) 已修，见本文开头的“比主张、比讲法只带原样”。
- **开关。** 新画面都在网页开关 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` 后面，而且只在 `NEXT_PUBLIC_MARKETAI_ADS_FIRST` 也打开时有意义。关着时，广告想法页、拿去测试、测试进行中都是现在的“留下”流程。API 读同一个开关（[#340](https://github.com/heart-cannot-beat/marketai/issues/340)）：服务器的 compose 把 `build.env` 里同一个值交给 API 的 `MARKETAI_TEST_LADDER`，打开时广告想法的下载只给质检“通过”的图（别的拒绝，`ads_not_passed`），关着时下载不看质检。新接口照常挂载，关着时只是没有页面去调它们。
- **来源。** 清单照“新开头上线”那一节的写法，迁移的 downgrade 逐个读过代码。

### 迁移

4 个迁移，随各自的 PR 合并，由 Release 执行。库的 head 从 `zzw250a1b2c3` 变成 `zzza321a1b2c3`；链是 `zzx315` → `zzy318` → `zzz320` → `zzza321`。

| 迁移 | Issue | 合并提交 | 做了什么 |
| --- | --- | --- | --- |
| `zzx315a1b2c3` | #315 | `8079db3` | 新表 `marketing_ad_qc_marks`：每张图的通过 / 打回记录，只追加；`decision` 只能是 `passed` 或 `rejected` |
| `zzy318a1b2c3` | #318 | `54cd336` | `marketing_projects` 加可空的 JSON 列 `ladder_json`（梯子测试的条款，开始时写一次，不再改），加一条 CHECK：不为空时 `flow` 必须是 `ads_test`。已有的行都是空 |
| `zzz320a1b2c3` | #320 | `b78c4a8` | 新表 `marketing_test_cap_changes`：每次提高上限一条，只追加；一条 CHECK 保证只往上提 |
| `zzza321a1b2c3` | #321 | `cc3ace9` | 新表 `marketing_element_drafts`：比元素时，每个版本、每张原样图各一份出图草稿，只追加 |

- 三张新表都开了强制 RLS、带 `tenant_isolation` 策略，项目用“工作区加编号”的复合外键。API 可读可写（只 SELECT、INSERT），Worker 和只读角色只读，没有人能改或删一行。授权同步写在 `deploy/postgres/domain-tenant-roles.sql`，三张表都登记在 `tests/test_postgres_rls.py`。`zzy318` 不用加授权：`marketing_projects` 本来就按整张表授权。
- 新表上 Worker 只读，没有新的写权限；付费工作都由 API 受理，不让 Worker 受理新的付费工作。
- 各迁移的注释写明：旧版本在迁移期间照常运行。旧代码不读新表和新列，新表在有人通过或打回之前没有行，`ladder_json` 在开梯子之前都是空的。
- 迁移文件里没有数据迁移：现有的“留下”不迁移成“通过”（设计 §5.2）。开关打开时，以前留下的广告在质检里都是“还没看”，要重新通过。

### 配置清单

Worker **不加变量**。API 只多一个 `MARKETAI_TEST_LADDER`（#340），在服务器上不用手动设：compose 从 `build.env` 里网页开关的同一个值给它。逐项核对过：

| 用途 | 现有设置 | 这次怎么用 | 缺了会怎样 |
| --- | --- | --- | --- |
| 出图（第 2、3 轮的新图，补第 2 张，打回后重出） | `OPENAI_IMAGE_MODEL`、`MARKETAI_GENERATION_MAX_COSTS_JSON` | 和首批同一份；按钮上的最高费用是这一次几次付费调用的上限之和 | 报价写 `price_unavailable`；自带 Key 的工作区没有 OpenAI Key 时写 `openai_key_required`，不显示付费按钮 |
| 策划（再想几种讲法、写元素版本） | `MARKETAI_PLANNING_PROVIDER` / `_MODEL` / `_MAX_COST_USD`（或 `MARKETAI_PLANNING_MODELS_JSON`） | 和首批同一份，模型要支持 JSON 输出 | `planner_not_configured`，这一步做不了 |
| 视觉检查（每一轮的“一起看”，新图的自动检查） | `MARKETAI_MARKETING_QC_PROVIDER` / `_MODEL` / `_MAX_COST_USD`（或 `MARKETAI_MARKETING_QC_MODELS_JSON`） | 和第 2 步同一份 | 开始按钮写“这个站点还没把设置配好” |
| 花费上限 | 工作区的单次、24 小时、每期上限（新工作区的默认值来自 `MARKETAI_PLATFORM_MAX_PER_OPERATION` 等） | 比讲法、比元素出图的报价：最贵的一次调用比单次上限，总数比工作区上限 | 报价说超过上限，按钮点不了 |
| Meta 写入 | `META_WRITE_ACCESS_TOKEN` | 保持为空；广告由人在 Meta 后台建，Scale 不写 Meta | — |
| 网页开关 | web 的构建参数 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` | `true` 才打开，要求 `NEXT_PUBLIC_MARKETAI_ADS_FIRST` 也是 `true`。它在构建时写进页面，改了要重新打包 web | 不设就是关着 |
| API 上的同一个开关 | API 的 `MARKETAI_TEST_LADDER`，由 `deploy/vps/compose.yml` 从 `build.env` 的 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` 给（本机的 `docker-compose.ads-first.yml` 一样） | 打开时广告想法的下载只给质检通过的图；在容器创建时读，`deploy.sh` 最后的 `up -d` 看到值变了会重建 api | 不设就是关着：下载不看质检 |

- **怎么改网页开关。** 在服务器上，开关是 `deploy/vps/compose.yml` 里 web 的构建参数（已经接好，默认空），值从 `/srv/ads/build.env` 读：加一行 `NEXT_PUBLIC_MARKETAI_TEST_LADDER=true`，保存后运行 `/srv/ads/src/deploy/vps/deploy.sh`。改了 `build.env` 里的 `NEXT_PUBLIC_*`，光重启没用，一定要重新打包 web（runbook 的“部署”一节）。同一个值也交给 API，网页和 API 一起开、一起关，不会一边开一边关。`build.env` 里要同时有 `NEXT_PUBLIC_MARKETAI_ADS_FIRST=true`。
- 本机和 CI 的做法在 `docker-compose.ads-first.yml`、`make test-ladder-e2e` 和 `.github/workflows/ads-first-e2e-manual.yml`（手动触发）里，和生产无关。
- **钱。** 这次新增的花费都是用户点一次按钮、按钮上写最高费用的那种：比主张的第 1 轮是这一轮每张广告一次“一起看”的检查；比讲法、比元素是再想讲法或版本（策划）、出图、新图的检查，几次调用各自预留、各自结算。打回后“重出”的最高费用也写在按钮上。用生产的真实价格算一遍这几个按钮上写的数，看有没有超过新工作区默认的单次 $5 / 24 小时 $20：是维护者的决定（见“新开头上线”一节的“花费上限够不够首批”）。

### 上线顺序

每一步都只能由维护者做：要在服务器上改配置、用真实的 Key、在生产上操作。

1. **确认生产在跑最新的 main。**
   - 在服务器上运行 `deploy.sh`，日志里 `at …` 那一行的提交包含 #339（`8d646d0` 或之后）。
   - 在领域库上，`alembic current` 是 `zzza321a1b2c3`。
   - 三张新表 `marketing_ad_qc_marks`、`marketing_test_cap_changes`、`marketing_element_drafts` 开了 RLS，三种角色的授权和 `deploy/postgres/domain-tenant-roles.sql` 一致。
2. **按“配置清单”核对。** API 和 Worker 的值要一样；确认 `build.env` 里 `NEXT_PUBLIC_MARKETAI_ADS_FIRST=true`。
3. **挑个时间打开开关。**
   - 开关是全站统一的，没有只给一个工作区先开的办法：打开那一刻起，所有工作区的用户都看到“通过 / 打回”，不再有“留下这张”。
   - 以前留下的广告不会变成“通过”，用户要重新通过。已经按“留下”建的、正在跑的测试照常跑完，不受影响。
   - 打包要 15–25 分钟：窗口前先运行 `deploy/vps/deploy.sh --build-only` 打好四个镜像（它不动正在跑的服务），到了窗口再运行 `deploy/vps/deploy.sh --no-pull --skip-build`（不再拉代码、不再打包，只做环境检查、Release 和重启）。发布那一刻已经打开、还没刷新的页面，刷新即好。
   - **不要在 `--build-only` 之后直接运行不带参数的 `deploy.sh`。** 它的第 3 步会先把 `latest` 重新标成 `:previous`，而这时的 `latest` 已经是还没部署的新镜像，于是 `:previous` 不再是正在跑的旧镜像；接着它又打包一遍，最后清掉旧镜像。之后按下面的“代码回退”把 `:previous` 标回 `latest`，回到的是新镜像，不是旧的。`--no-pull --skip-build` 不碰 `:previous`，回退还能用。
4. **打开后，告诉用户之前，用测试工作区、自己的 Key 走一遍。** 贴一个可以公开的产品页，走到出广告想法，然后：
   1. 广告想法页没有“留下这张”，每张图有“通过”“打回”；打回一张，选原因，选“打回并重出”：按钮上写重出的最高费用，大于 $0；写的是没有出图设置时，回到“配置清单”的出图一行。重出的新图要重新质检。
   2. 每个主张至少通过两张，去“下载前核对”，勾完下载；被打回的那张不在里面。
   3. 拿去测试：四个问题（目标每单成本、店铺在 Meta 里记不记录加购、这一轮预算、几天）；页面写明比的是主张、每个主张一组；按钮写“开始测试 · 最多 $X”，X 大于 0，实际花费不超过它。
   4. 下载广告包，包里 `README.txt` 写明每个主张一个广告组、相同预算、不用广告系列预算优化，归因“点击后 1 天”。
   5. 在 Meta 后台用广告包里的广告名建广告，投出去。
   6. 第 1 轮到期（开始后第 10 天）：传真实报表（见下面“只有维护者能验的”），看结果：赢了 / 输了 / 以后再试，没有“达标”两个字；下一步里有“比讲法”。
   7. 比讲法：再想 2 种讲法并出图（按钮上有最高费用），新图通过质检，第 2 轮的报价列出 4 种讲法，开始；报表同样用“点击后 1 天”。
   8. 比元素：选一种（场景、人物、标题）出 2 个版本，新图通过质检，第 3 轮的报价写“按订单判”和“点击后 7 天、浏览后 1 天”，开始；到期是第 16 天；换标题的版本，广告包里的标题跟着换。
   9. 钱不够时页面写还剩多少、这一轮要多少，“提高上限”留下记录；“先到这里”确认后，页面写“这个测试已经结束”，列出按订单达标的组合（有的话）。
   10. 全程不出现错误码或内部编号；另一个工作区的成员看不到这些记录。
5. **打开后看日志。** 在服务器上 `c logs --tail 200 api`（`c` 是 runbook 里的别名）会有一些 `marketing_ladder_not_found`（404）：按“留下”建的测试页去读梯子，得到 404，页面据此认出它不是梯子测试，是正常的（见验收记录）。别的错误要看。
6. **到期后用真实报表走完三轮。** 每一轮传的报表，归因设置要和这一轮一致：第 1、2 轮是“点击后 1 天”，第 3 轮是“点击后 7 天、浏览后 1 天”，每一轮在 Meta 里换一次。
7. 证据和截图放私有仓库 `marketai-ops`。

任何一步不对，就按下面的“回滚”关回去，查清原因、修好以后从第 3 步重新开始。

### 回滚

**先关开关，不动数据。**

1. 把 `/srv/ads/build.env` 里的 `NEXT_PUBLIC_MARKETAI_TEST_LADDER` 删掉或设为空，重新打包 web（改了 `NEXT_PUBLIC_*` 要重新打包；脚本不能只打包 web，四个镜像都会打）。运行 `deploy.sh <已部署的那个提交>`（`deploy.sh` 接受一个提交或分支，开头 `at …` 那一行写的就是它部署的提交），不要运行不带参数的 `deploy.sh`：那样会拉最新的 main，把这段时间 main 上多出来的东西一起部署。
   - 不想重新打包时，有一条快路：只改了开关这一个构建参数、之后什么也没部署过的话，`ads-web:previous` 就是关着开关的那个 web 镜像，`docker image tag ads-web:previous ads-web:latest` 再 `c up -d --wait web`（`c` 是 runbook 里的别名）就关回去了，不用打包。这样回去以后 `build.env` 里还是打开的，下一次 `deploy.sh` 会把它又打开，所以要同时把 `build.env` 里那一行删掉。删掉那一行以后再运行 `c up -d --wait --no-deps api`，让 API 也按关着的开关重建（不打包）：不这样做，API 还按质检挡下载，“留下”流程里没有质检记录的图下载不了（#340）。这条路按代码推断，没有演练。
2. 开关管网页，也管 API 下载时看不看质检；别的后端行为不受它控制。关掉以后（网页和 API 一起）：
   - **下载**回到不看质检：能导出的图都能下载，和打开之前一样。
   - 广告想法页回到“留下”，拿去测试、测试进行中、测试记录回到第 2 步的写法。
   - **质检记录**留在 `marketing_ad_qc_marks` 里，没有页面读它，也不会被改写；重新打开开关就都回来。
   - **上限记录**留在 `marketing_test_cap_changes` 里，同样不会被改写。
   - **正在跑的梯子测试**留在库里，数据不受影响。关着开关时，打开它会得到第 2 步的“测试进行中”页：没有进度条、每轮结果和下一步，也没有加购次数；不能开下一轮、提高上限、先到这里，因为这些按钮只在梯子的页面里。报表仍可以传，服务端按这一轮冻结的指标读。这一条按代码推断，没有关着开关演练。
   - 一个产品同时只有一个进行中的测试：梯子测试在跑时，关着开关也不能给这个产品开新的测试。要开新的，先把开关打开，在梯子里“先到这里”。
   - 已经收费的检查和出图照常结算，关开关不会重复收费。
3. 重新打开开关后，梯子测试从离开的地方接着做。

**不回滚 schema。** 生产一旦有了质检记录、梯子测试、上限记录或元素版本的草稿，就保留表和证据，用前向迁移或修代码来处理。各迁移的 downgrade 如下（逐个读过代码），按执行顺序从 head 往下列：

| 迁移 | downgrade 前先查什么，有行就拒绝 | 检查通过后 |
| --- | --- | --- |
| `zzza321a1b2c3` | `marketing_element_drafts` 有行 | 删两个索引和表 |
| `zzz320a1b2c3` | `marketing_test_cap_changes` 有行 | 删两个索引和表 |
| `zzy318a1b2c3` | `marketing_projects` 里 `ladder_json` 不为空的行 | 删那条 CHECK 和列 |
| `zzx315a1b2c3` | `marketing_ad_qc_marks` 有行 | 删两个索引和表 |

- **事务。** 迁移在一个事务里执行（`migrations/env.py`），有一步拒绝，整条 downgrade 都回滚，库停在原版本。在 PostgreSQL 上，每个 downgrade 都先关掉本事务的行级安全（`row_security` 设为 off），免得强制 RLS 让计数变成 0、检查被跳过。
- **测试。** 只有 `zzy318` 有“空库能降、有梯子就拒绝”的测试（SQLite，`tests/test_marketing_ladder.py::LadderMigrationDowngradeTests`）。`zzx315`、`zzz320`、`zzza321` 没有降级的测试，也没有在 PostgreSQL 上测过任何一条拒绝；代码是按“有行就拒绝、没有就删表”读出来的。
- **用过以后就降不下去。** 用户通过或打回过一张图，`zzx315` 就会拒绝；开过梯子，`zzy318` 也会拒绝。所以只要有人用过，这条链往下走不通，只能往前修。

**代码回退**（按代码推断，没有演练）：

- **做法。** 照 runbook 的“回滚”：`docker image tag ads-web:previous ads-web:latest`（api、worker 同样），再 `c up -d --wait web api worker`；库保持在 `zzza321a1b2c3`。
- **有梯子测试在跑时，不要回退代码，只关开关。** 更早的代码不认识“每次加购成本”这个指标，那一轮在旧代码下读不出结果。
- **不要让 Release 服务用更早的代码再跑一次。** 旧代码里没有当前库版本的迁移文件，`alembic upgrade head` 会找不到 `zzza321a1b2c3`，Release 会失败。

### 已知未覆盖与待分诊

- **只有维护者能验的：**
  - 用真实的 Key 走完整个梯子：打回后重出的真实花费、再想讲法、版本图的真实检查结果和花费，对照按钮上的最高费用；
  - 真实 Meta 导出的报表：带“加购”列和“归因设置”列的表。2026-12-09 在广告管理工具里只确认了中文界面的列名“加入购物车次数”“归因设置”和归因写法“点击后1天内”“点击后7天内”“浏览后1天内”，那个账户还没投放过广告，导不出带数据的表。**没有确认的：** 英文导出里这两列的写法（代码按 `Adds to cart`、`Attribution setting`、`1-day click`、`7-day click or 1-day view` 读）；中文导出里“归因设置”那一格写的是什么；某天加购为 0 时 Meta 导出的是空格还是 “0”。如果是空格，每个没有加购的日子都会因为“空格算缺数据”挡住报表。写法不对时只改 `META_EXPORT` 和对应测试里的字；
  - 测试报表的其他列（日期、广告编号、花费、展示、点击）仍只认英文表头，中文界面导出的报表要手动对应；中文的“归因设置”列不会被读到，所以中文报表不检查归因（原来就这样，不是这次加的）；
  - BYOK 下“先到这里”以 `asset_only` 结束：本地只有 Controlled Mock，它以 `user_stopped` 结束，`asset_only` 只有后端测试证明；
  - 在生产上按“上线顺序”走一遍。
- **验收时看到、没改的：** 见[验收记录](test-ladder-acceptance.md)的“看到、这次没改的”，包括 Controlled Mock 下比元素的一轮会停在“一起看”（真实图不受影响）。
- **本地没有跑的：** `make test-ladder-e2e` 和手动工作流（`.github/workflows/ads-first-e2e-manual.yml`）的 `test-ladder` job：本地用同一份 spec 对已经起好的栈跑过，没有走 make 目标，也没有跑工作流。`make ads-first-e2e`（关着梯子开关的流程）同样没有走 make 目标，但 2026-12-13 控制者在本地栈上用同一批 spec 跑过（网页只开 `NEXT_PUBLIC_MARKETAI_ADS_FIRST`）：`empty-to-download.spec.ts` 和 `take-to-test.spec.ts` 通过，`test-ladder.spec.ts` 自己跳过。**CI 的黄金路径两个开关都关着，不跑任何一份 ads-first 的 spec：** 开关打开、梯子关着的状态（回滚后的状态）由 `make ads-first-e2e` 和手动工作流的第一个 job `ads-first` 覆盖，每个 PR 的 CI 并不跑它。
- **简体中文界面：** 2026-12-13 控制者在本地栈上把梯子的 11 个画面在中文界面、375×812 下各打开一遍，没有横向滚动，没有露出文案的键；梯子冻结的文字（问题、限制、组名）按广告想法的语言写，不跟界面语言走，所以广告想法是英文时中文界面里它们仍是英文。走查的脚本不在仓库里。
- **[#340](https://github.com/heart-cannot-beat/marketai/issues/340)（验收第 2 条的缺口）：** 服务端的下载接口（`download_ideas`，`app/marketing/ideas_api.py`）只查能不能导出，不看质检记录；没看的、打回的图，页面上下载不了，直接调接口能下。开关打开以后，这一条只靠页面守着。
- **[#341](https://github.com/heart-cannot-beat/marketai/issues/341)（已修）：** 演示模式（Controlled Mock）里同一种讲法的两张图曾经一模一样，比元素的一轮会一直停在“正在一起看这 N 张广告”。现在演示的出图模型按每张图（生成项）画，同一个提示词的两张图也不一样，同一张图重试还是同一张；真实的出图模型本来就不受影响。

## Usage 开始记录（#8）

2026-11-12 整理。本节的编号都指本仓库 `heart-cannot-beat/marketai`；本文其余各节的裸编号指 `heart-cannot-beat/marketai-archive`。

[#8](https://github.com/heart-cannot-beat/marketai/issues/8) 迁自 heart-cannot-beat/marketai-archive#351：`usage_events` 没有写入方，`GET /api/v1/usage` 只返回 0。写入方分两片上线，都在合并后随 main 自动部署。#8 已于 2026-11-12 关闭，余下工作拆成 [#145](https://github.com/heart-cannot-beat/marketai/issues/145)–[#151](https://github.com/heart-cannot-beat/marketai/issues/151)。

### 起算日

每个 metric 从它上线的部署日开始记录，之前的事实都不回填。起算日当天只有部署之后的事实，更早的时间窗口里这个 metric 为 0。契约 §3.2 的“连续 30 天真实 Usage”按各 metric 的起算日算。

| metric | 单位 | 起算日（部署日） | PR | 合并提交 | 合并时间（UTC） |
| --- | --- | --- | --- | --- | --- |
| `provider_calls` | `call` | 2026-11-08 | [#69](https://github.com/heart-cannot-beat/marketai/pull/69)（S1） | `c0c7040a` | 11-08 15:39 |
| `asset_versions_generated` | `asset_version` | 2026-11-09 | [#87](https://github.com/heart-cannot-beat/marketai/pull/87)（S2） | `aabd3f5b` | 11-09 14:02 |
| `generation_items_failed` | `run_item` | 2026-11-09 | #87（S2） | `aabd3f5b` | 11-09 14:02 |
| `operations` | `operation` | 2026-11-09 | #87（S2） | `aabd3f5b` | 11-09 14:02 |
| `processing_seconds` | `second` | 2026-11-09 | #87（S2） | `aabd3f5b` | 11-09 14:02 |
| `storage_bytes` | `byte` | 待合并后补记 | [#148](https://github.com/heart-cannot-beat/marketai/issues/148)（S5） | 待合并后补记 | 待合并后补记 |

- 前五个 metric 都是 `delta` / `increase` / 求和。每条事实按执行模式分进 `byok`、`sandbox`、`mock`、`not_applicable` 四个桶；`mock` 不进 `total`。
- `storage_bytes` 是 `gauge` / `set`，只记 `not_applicable`，每个 Workspace 每个 UTC 日一条；`GET /api/v1/usage` 对它返回窗口内最新的一条，不求和。见下文“存储字节数”。
- 已知偏差：Meta 侧受控 Mock 的 Operation 记成 `not_applicable`，计入了 `total`（[#146](https://github.com/heart-cannot-beat/marketai/issues/146)）。
- 契约 §9 的私有存储字节数由 #148 记录（见下文）；成员和预留邀请数还没有写入方，见 [#149](https://github.com/heart-cannot-beat/marketai/issues/149)。

### 数据库约束（#145，迁移 `zzk145a1b2c3`）

迁移 `zzk145a1b2c3`（`down_revision` 为 `zzj113a1b2c3`）给 `usage_events` 加上规格 §2.12 的四条 CHECK：

| 约束 | 条件 |
| --- | --- |
| `ck_usage_events_measurement_kind_valid` | `measurement_kind` 是 `delta` 或 `gauge` |
| `ck_usage_events_direction_matches_kind` | `delta` 只配 `increase` 或 `decrease`，`gauge` 只配 `set` |
| `ck_usage_events_quantity_nonnegative` | `quantity >= 0` |
| `ck_usage_events_execution_mode_valid` | `execution_mode` 是 `byok`、`sandbox`、`mock` 或 `not_applicable` |

- **单位与 metric**：每个 metric 的单位和 kind 仍由代码注册表（`app/entitlements/usage.py` 的 `METRICS`）校验，不进数据库。
- **PostgreSQL**：每条约束先以 `NOT VALID` 加上，再在同一迁移里 `VALIDATE`。已有的行违反任何一条，Release 失败，整个迁移回滚，库停在 `zzj113a1b2c3`。按 S1、S2 的写法写出的行都满足四条：本机 `tests/test_usage_pg.py` 以 API 与 Worker 角色验证过；整理本节时没有读生产数据。
- **锁**：Alembic 把一次 upgrade 放在一个事务里，`ADD CONSTRAINT` 的 `ACCESS EXCLUSIVE` 锁一直持有到提交，期间写 Usage 的结算事务要等。按起算日推算，表里只有几天的 Beta 数据，扫描很短。
- **不变的部分**：append-only 触发器 `trg_usage_events_immutable`、RLS 和各角色授权都不改。
- **SQLite**：用 batch 重建表。重建前先数违反约束的行，有就拒绝升级，库不变。
- **回滚**：downgrade 只删这四条约束，行不动。旧代码写出的行也满足约束，所以只回退代码时不需要降库。
- **Release 结果**：本迁移在 PR 合并后由 Release 服务执行；执行结果待合并后补记。

### 存储字节数（#148，迁移 `zzl148a1b2c3`）

迁移 `zzl148a1b2c3`（`down_revision` 为 `zzk145a1b2c3`）只在 PostgreSQL 上加一个窄函数 `marketai_storage_usage_workspaces_v1(date, integer)`：SECURITY DEFINER、`search_path` 为空、只有 `marketai_domain_worker` 能执行，只返回当天还没有测量 Job 的 active、未暂停 Workspace 的 id 和当前 `authorization_epoch`。不改表、不改 RLS、不加表授权。

- **怎么算**：只读数据库里的字节列（`asset_versions`、`reference_objects`、`external_creatives`、`localization_attempt_outputs`、`export_packages`），不列 BlobStore。同一 Workspace 里多行指向同一个对象 key 时只算一次，按其中最大的字节数。已清除的原件、被拒的外部素材上传、还没打包的导出不算。规则写在 `app/entitlements/storage_usage.py` 的模块说明里。
- **什么时候写**：Worker 主通道启动后等一个间隔（5 分钟），之后每 5 分钟问一次窄函数，给还没有当天 Job 的 Workspace 各建一个 `usage.storage_bytes` Job。Job 在该 Workspace 的签名上下文里、RLS 下求和并写一条。同一 UTC 日再跑只记为重复，不写第二行；当天第一次测量为准。
- **起算**：部署后约 5 分钟出现第一批行（Worker 启动后的第一个间隔，再加排队时间）。之后每个 UTC 日在 00:00 后约 5 分钟内测量。之前的日子不回填；Worker 停摆的日子没有行。
- **回滚**：只回退代码时不需要降库，函数留着没人调用。downgrade 删除函数；如果新代码还在跑，它的调度每个间隔报一次失败（告警，不中断 Worker），已写的行不动。
- **不执行上限**：10 GiB 上限由 [#147](https://github.com/heart-cannot-beat/marketai/issues/147) 执行。
- **Release 结果**：本迁移在 PR 合并后由 Release 服务执行；起算日和执行结果待合并后补记。

## Beta 上限的平台默认值（#156）

2026-11-12 整理。本节的编号都指本仓库。

[#156](https://github.com/heart-cannot-beat/marketai/issues/156) 让控制面解析权益时，给 `members.max`、`provider_calls.concurrent.max`、`storage.bytes.max` 补上契约 §8 的 Beta 值（5、2、10 GiB），规则写在契约 §4.2。只改控制面代码：没有迁移，不发布新 PlanVersion，不重新绑定。

- **已有 Workspace 怎么拿到**：不需要手动步骤。Dispatcher cron 每 5 分钟运行一次，先给最新 Snapshot 已超过 6 小时的 ACTIVE、SUSPENDED Workspace 续租。续租走同一个发布模块，每次都重新解析；解析结果多了三个 key，semantic hash 随之改变，所以发出的是下一个 `entitlement_version`，不是只延长租约的续租。部署后约 6 小时再加一个 cron 间隔内，这些 Workspace 都会拿到新版本，之后的续租保持这个版本和值。领域侧按“下一个版本”正常应用。
- **其他 Workspace**：PROVISIONING 的在激活时的发布里带上；DELETION_PENDING、DELETED 不续租，也不需要。
- **不变的部分**：PlanVersion 或附加来源给了值的 key 保持原值；三个 key 都已给出的 Workspace 续租时版本不变。
- **还不执行上限**：席位由 [#157](https://github.com/heart-cannot-beat/marketai/issues/157)、存储由 [#158](https://github.com/heart-cannot-beat/marketai/issues/158) 执行，并发见 [#159](https://github.com/heart-cannot-beat/marketai/issues/159)。领域侧只原样保存这三个数值。
- **核对（只读；整理本节时没有连生产）**：部署 6 小时后，在控制面库执行下面的查询，结果应为 0。不为 0 时看 Dispatcher 输出里的 `renewal_failed`。

  ```sql
  SELECT count(*)
  FROM "Team" t
  JOIN "CommercialAccessProjection" p ON p."teamId" = t."id"
  JOIN "EntitlementSnapshot" s ON s."id" = p."currentSnapshotId"
  WHERE t."lifecycle" IN ('ACTIVE', 'SUSPENDED')
    AND NOT (s."resolvedEntitlements" ? 'members.max');
  ```

- **回滚**：只回退代码即可。回退后的下一次续租不再带这三个 key，又会发出一个新的 `entitlement_version`。#157、#158 上线后，它们在缺 key 时失败关闭，所以要先回退它们。
- **Release 结果**：随 PR 合并后的自动部署生效；核对结果待合并后补记。

## Workspace 席位上限（#157）

2026-11-13 整理。本节的编号都指本仓库。

[#157](https://github.com/heart-cannot-beat/marketai/issues/157) 在控制面执行契约 §8 的席位上限：Owner、Member 和有效的待接受邀请（未接受、未撤销、未过期）合计不超过 `members.max`。只改控制面代码：控制面和领域侧都没有迁移，不发布新 PlanVersion，也不改 Snapshot。

- **检查点**：上限读自 Workspace 当前 Snapshot 的 `resolvedEntitlements`，和计数放在同一个 SERIALIZABLE 事务里，冲突时整笔重试。
  - 发出邀请：已占席位 + 1 超过上限时拒绝，409 `seat_limit_reached`。
  - 接受邀请（已登录账户接受、新账户注册时接受）和把 Member 提升为 Owner：只在已经超限时拒绝，409 `seat_limit_exceeded`。这只会在降级之后出现。
- **不检查**：移除成员、成员退出、撤销邀请、把 Owner 降为 Member，以及首个 Owner 的开通邀请（`FIRST_OWNER`）。超限的 Workspace 不会自动移除任何人。
- **失败关闭**：Workspace 没有当前 Snapshot、Snapshot 里没有 `members.max`，或者值不是非负整数时，上面三种操作都返回 503 `seat_limit_unavailable`。
- **页面**：这三个路由的错误体多了 `code` 和 `params`，页面按 `error-<code>` 显示中英文案；其他错误仍只有 `message`。
- **日志**：拒绝时记 `control_plane.seat_limit_refused`（`workspace_id`、`claim`、`limit`、`occupied`）；失败关闭时记 `control_plane.seat_limit_unavailable`（`workspace_id`、`reason`）。
- **上线前核对（只读；整理本节时没有连生产）**：
  1. 上一节 #156 的核对查询结果应为 0，否则那些 Workspace 上线后会失败关闭。
  2. 下面的查询列出已经占满或超限的 ACTIVE Workspace。`occupied >= seat_limit` 的不能再发邀请；`occupied > seat_limit` 的也不能接受邀请或提升角色。现有成员都不受影响。

  ```sql
  SELECT *
  FROM (
    SELECT t."id",
           (s."resolvedEntitlements" ->> 'members.max')::int AS seat_limit,
           (SELECT count(*) FROM "TeamMember" m WHERE m."teamId" = t."id")
         + (SELECT count(*) FROM "Invitation" i
            WHERE i."teamId" = t."id" AND i."consumedAt" IS NULL
              AND i."revokedAt" IS NULL AND i."expires" >= now()) AS occupied
    FROM "Team" t
    JOIN "CommercialAccessProjection" p ON p."teamId" = t."id"
    JOIN "EntitlementSnapshot" s ON s."id" = p."currentSnapshotId"
    WHERE t."lifecycle" = 'ACTIVE'
  ) seats
  WHERE occupied >= seat_limit;
  ```

- **回滚**：只回退代码即可，没有数据要处理。要回退 #156 时，先回退本节的改动。
- **Release 结果**：随 PR 合并后的自动部署生效；核对结果待合并后补记。

## 存储上限（#158）

2026-11-13 整理。本节的编号都指本仓库。

[#158](https://github.com/heart-cannot-beat/marketai/issues/158) 在领域准入时执行 `storage.bytes.max`（Beta 10 GiB），规则见契约 §8。没有迁移，不加授权，不改 OpenAPI。

- **上传**：`POST /api/v1/upload-intents` 在现有用量、未完成上传意图声明的字节数与本次声明的字节数之和超过上限时，返回 409 `storage_limit_exceeded`。同一 Workspace 的上传准入在一把事务级 advisory lock 上排队。
- **生成**：v9 与营销生成提交、失败重试与暂停恢复、图片修改、本地化确认与单项重试，在现有用量已达到上限时返回 409 `storage_limit_reached`。导出和上传后的入库命令不拦。
- **失败关闭**：Workspace 的 Entitlement Projection 没有 `storage.bytes.max` 时，上传和上述生成都返回 403 `entitlement_unavailable`。
- **合并前核对（只读；整理本节时没有连生产）**：先按 #156 一节核对控制面结果为 0，再以领域库 owner 执行下面的查询，结果也应为 0。不为 0 时先不要合并，等续租补上。

  ```sql
  SELECT count(*)
  FROM workspaces w
  LEFT JOIN entitlement_projections p ON p.workspace_id = w.id
  WHERE w.lifecycle = 'active' AND NOT w.suspended
    AND (p.workspace_id IS NULL
         OR NOT (p.resolved_entitlements_json::jsonb ? 'storage.bytes.max'));
  ```

- **观测**：每次拒绝写一条 INFO 日志 `storage_admission_refused`，带 `workspace_id`、`admission`（`upload` 或 `generation`）、上限、现有用量、未完成上传和本次字节数。
- **回滚**：只回退代码即可，数据不需要处理。回退 #156 之前先回退本项。
- **Release 结果**：随 PR 合并后的自动部署生效；核对结果待合并后补记。

## 竞品广告扫描上线（Epic #265）

2026-11-02。[Epic #265](https://github.com/heart-cannot-beat/marketai-archive/issues/265) 的切片已全部合并，并随 main 自动部署到生产：

- 功能在 2026-10-29 至 10-31 逐个上线；
- 2026-11-02 07:31 UTC 设置价格表之后，真实解析与扫描才可用，同日完成真实验收；
- 收尾工单 C-51 [#278](https://github.com/heart-cannot-beat/marketai-archive/issues/278) 只补本节，不改代码、迁移或 OpenAPI。
- 2026-11-03 又合并了 5 个修复 PR（#356–#360），修复 #354、#346、#353、#355，都没有迁移，也不改 OpenAPI。本节在同日按 main `f4ef97d8` 更新，见下表最后五行和“已知未覆盖与待分诊”。

产品边界见[竞品广告扫描规格](competitor-scan-spec.md)，逐场景证据见 [C-50 验收记录](competitor-scan-acceptance.md)。

### 与工单原文的差异

- **迁移随切片上线，没有在 C-51 一次性发布。** 每个切片合并后，Railway 的 Release 服务按 `deploy/release/release.sh` 自动执行迁移，领域库部分就是 `make db-release` 用的 `deploy/postgres/release.sh`。每次合并后，总控都只读核对过：迁移已执行、`alembic check` 无漂移、api / web / worker 都部署了合并后的提交。
- **C-11 没有迁移**，只改了 `contracts/openapi/marketai-domain-v1-policy.json`。有迁移的是 C-13、C-21、C-22、C-23、C-33。
- **部署配置在 C-50 期间设置**：C-50 会话经维护者授权，于 2026-11-02 07:31 UTC 在 api 与 worker 上设置；总控已只读核对两边一致。C-51 没有再改。

### 切片、合并提交、迁移与 Release 部署

- PR 号、合并提交和合并时间以 `git log` 与 `gh pr view` 为准。
- Release 部署结果取自总控的派发记录（私有，未入库）。记录里没有的写“未记录”；部署编号在私有仓库，不在本仓库。
- 11-03 五个修复的 Release 结果，由总控在派发文档更新时提供。
- 整理本节时没有访问 Railway 或生产。

| 切片 | Issue | PR | 合并提交 | 合并时间（UTC） | 迁移 | Release 部署 |
| --- | --- | --- | --- | --- | --- | --- |
| C-01 规格与 ADR 0014 | #266 | #280 | `26cebc6e` | 10-27 02:15 | — | 未记录（文档） |
| 扫描内 LLM 调用名 | #265 | #291 | `c5f757fc` | 10-27 02:57 | — | 未记录（文档） |
| C-11 `market_data` 凭据与价格表 | #267 | #312 | `df3e2fdc` | 10-29 09:38 | — | 未记录 |
| C-12 ScrapeCreators 适配器与 Mock | #268 | #311 | `824a10ee` | 10-29 09:39 | — | 未记录 |
| C-13 OpenAPI 先行 | #269 | #313 | `660cad5e` | 10-29 12:58 | — | 未记录 |
| C-13 竞品清单、解析与确认 | #269 | #314 | `941565d5` | 10-29 12:59 | `zz1a2b3c4d5e` | 未记录；迁移由下一行的 Release 执行 |
| Release 镜像补上 `app/competitors` | — | #317 | `d5573b5f` | 10-29 14:10 | 执行 `zy0f1a2b3c4d → zz1a2b3c4d5e` | 已执行（14:12:43） |
| C-21 OpenAPI 先行 | #270 | #319 | `b11f7df2` | 10-30 05:41 | — | 未记录 |
| C-21 扫描任务 | #270、#318 | #320 | `ad76cc69` | 10-30 09:27 | `zz2b3c4d5e6f` | SUCCESS（09:29:21） |
| C-31 竞品面板 | #274 | #321 | `57bac235` | 10-30 09:36 | — | 未记录 |
| C-22 相关性与翻转 | #271 | #322 | `afaca4e0` | 10-30 17:40 | `zz3c4d5e6f7a` | SUCCESS（17:41:59） |
| C-23 标签、聚类与快照 | #272 | #323 | `347282b4` | 10-31 05:51 | `zz4d5e6f7a8b` | SUCCESS（05:54:48） |
| C-24 起草引用快照 | #273 | #324 | `a58e71d7` | 10-31 06:54 | 无（改 OpenAPI） | SUCCESS |
| C-32 竞品看板 | #275 | #325 | `01a8d95f` | 10-31 07:44 | — | 未记录 |
| C-33 竞品发现 | #276 | #326 | `8d0c6503` | 10-31 08:19 | `zz5e6f7a8b9c` | SUCCESS（08:20:13） |
| 修复：租约丢失后重投扫描与解析 | #327 | #331 | `8d8f9296` | 10-31 13:20 | — | SUCCESS |
| 修复：已归档竞品的主页重新推荐 | #330 | #334 | `297cd752` | 10-31 14:55 | — | SUCCESS |
| 修复：只经关键词抓到的自家广告 `role=self` | #328 | #333 | `27410333` | 10-31 15:09 | — | SUCCESS |
| C-31 后续：主页名称、头像 | #332 | #335 | `0be1200d` | 10-31 15:36 | — | SUCCESS |
| 表达机制目录作为打标词表 | #329 | #342 | `8d2fe19f` | 11-02 06:04 | — | SUCCESS |
| 修复：聚类重复分簇 | #345 | #348 | `c2bd35a8` | 11-02 09:04 | — | SUCCESS |
| C-50 真实验收记录 | #277 | #349 | `8c39e3f9` | 11-02 11:09 | — | SUCCESS |
| 修复：真实起草的方案由服务端补齐风格字段（与竞品无关） | #354 | #356 | `c836839a` | 11-03 02:29 | — | SUCCESS |
| 修复：报价明细改为“次数 · 额度” | #346 | #357 | `f06d107b` | 11-03 03:55 | — | SUCCESS |
| 修复：成功的重新聚类取代扫描内没有作答的聚类步骤 | #353 | #359 | `f18babd1` | 11-03 03:56 | — | SUCCESS |
| 修复：重新聚类时不再请求报价（控制台 409） | #355 | #358 | `60c49909` | 11-03 04:21 | — | SUCCESS |
| 修复：主页 ID 可能填错时在行内提示 | #355 | #360 | `f4ef97d8` | 11-03 04:30 | — | SUCCESS |

- 同一条迁移链上还有两个与竞品无关的迁移：`zz6f7a8b9c0d`（#284，PR #339）和 `zz7a8b9c0d1e`（#347，PR #350）。
- 当前 main `f4ef97d8`（2026-11-03），库 head 仍是 `zz7a8b9c0d1e`：C-51 核对时的 main 是 `97343c8e`，此后合并的五个修复都没有迁移。
- RLS、追加表触发器与权限矩阵：由各切片的 `*_pg` 测试覆盖，CI `domain-rls` 任务里有六步竞品专项（“Competitor … hold under the real roles”等）；授权同步写在 `deploy/postgres/domain-tenant-roles.sql`。

### C-51 的核对（main `97343c8e`，本机，未连生产）

- **OpenAPI**：`python scripts/generate_openapi.py --check` 通过；不带 `--check` 重写一次，`contracts/openapi/` 没有差异。
- **生成文件与 allowlist**：`scripts/generate_all.sh` 重新生成 `web/lib/domain-client/generated/` 下的七个文件（含 `allowlist.ts`、`allowlist-binding.ts`），脚本末尾的 `git diff --exit-code` 没有差异。
- **迁移**：`alembic heads` 只有 `zz7a8b9c0d1e`；`make verify` 里的 `alembic upgrade head`、`current`、`check` 在 SQLite 上无漂移。
- **测试**：`make verify` 通过，4243 项及 483 个子场景通过，332 项按环境跳过。

### 配置清单

api 与 worker 的设置相同。三项都不是密钥。

```text
MARKETAI_MARKET_DATA_MAX_COSTS_JSON={"scrapecreators":{"page_search":{"credits":1,"credit_usd":"0.00188"},"probe":{"credits":1,"credit_usd":"0.00188"},"page":{"credits":1,"credit_usd":"0.00188"},"keyword_page":{"credits":1,"credit_usd":"0.00188"},"ad_refresh":{"credits":1,"credit_usd":"0.00188"}}}
MARKETAI_PRICE_REGISTRY_VERSION=competitor-scan-2026-11
MARKETAI_MARKET_COUNTRY_ALIASES_JSON={"north america":"US","usa":"US","united states":"US","美国":"US","北美":"US","uk":"GB","united kingdom":"GB","英国":"GB","canada":"CA","加拿大":"CA","australia":"AU","澳大利亚":"AU","germany":"DE","德国":"DE"}
```

- **`MARKETAI_MARKET_DATA_MAX_COSTS_JSON`**：ScrapeCreators 的五种操作（`page_search`、`probe`、`page`、`keyword_page`、`ad_refresh`）各 1 额度，每额度 US$0.00188。
  - 报价和预留按它算，结算按供应商回报的 `credits_charged` 计。
  - 五种操作缺任何一种，真实报价都会被拒；受控 Mock 不需要这张表。
- **`MARKETAI_PRICE_REGISTRY_VERSION`**：原值 `marketing-image-ceilings-2026-10-17`。以后改竞品单价，要同时换版本号。
- **`MARKETAI_MARKET_COUNTRY_ALIASES_JSON`**：14 个别名，映射到 US、GB、CA、AU、DE。起草时按它把方案的市场文本规范化成国家码，再选同市场的快照。“北美”映射到 US 是第一版的简化。
- **来源**：上面的值与 C-50 会话留下的设置后记录逐字一致（api、worker 各一处；记录在私有仓库，不在本仓库）。

### 价格版本号改动的影响

- 版本号是全局的：竞品的解析与扫描报价、生图的费用预览都带它。
- 生图的单价上限来自生成自己的配置，不随版本号变。
- 唯一的影响：改动前已冻结、还没提交的生图预览，提交时因版本号不同被拒，返回 `preview_dependencies_changed`（“报价已变化，请重新预览。”，见 `app/generation/selection.py`）。重新预览即可；已提交的生成和历史记录不受影响。

### 真实验收

C-50（#277，PR #349）的结论是：竞品扫描可以面向真实用户使用。详见[验收记录](competitor-scan-acceptance.md)。

- **场所**：真实解析与扫描在生产、维护者自己的 Workspace 完成（不是新建的空 Workspace）。故障与权限场景在本机 compose 栈完成，跑的是同一 main 的生产构建。
- **结果**：规格 16 个场景里 12 个通过。
  - 场景 4（真实 402）和场景 6（素材过期补拉）未覆盖；
  - 场景 7、9、13 各有一条子项受真实数据限制。
- **7d**（翻转的广告重新聚类后仍在“未归类”）：维护者在 PR #349 判定不是缺陷；规格 §13 场景 7 已改为“可以归入某簇”。
- **花费**：ScrapeCreators 额度与 OpenAI 费用都在维护者批准的范围内，额度用两种方式核对过；明细在私有仓库，不在本仓库。
- **缺陷**：真实运行发现的阻塞缺陷 #345 已由 PR #348 修复，并在生产上验证。

### 线上 Mock 验收（维护者已接受本机证据）

Issue 验收的第一条是“线上空 Workspace：无凭据走 Mock 解析 + 扫描成功”。为了不在生产新建 Workspace，这一条没有在线上做，改用 C-50 本机 compose 栈的 Mock 结果作证据。本机栈跑的是同一 main 的生产构建（`efe89fc4` / `c2bd35a8`，见验收记录的“环境与口径”）：

- 没有 Key 时，preview 只给 `mock`；指定 byok 的预览与创建返回 409；页面标“模拟”（场景 10，`api/018`–`021`）。
- Mock 解析完成并自动确认，形态与真实一致（`api/022`–`025`）。
- Mock 全量扫描得到 128 条观察，夹具覆盖项都通过（场景 11，`db/032`、`037`）。

维护者在 2026-11-03 合并 PR #352 时接受了这份证据，用它代替线上空 Workspace 的 Mock 验收（见 PR #352 的“合并决定”评论）。生产上没有另建 Workspace 补做。

### 回滚说明

**原则：只回退代码，不回滚 schema。**

- 生产已经有竞品的付费证据：C-50 的真实解析与扫描留下了 `market_data` 调用尝试、预留与结算、扫描、观察、判断、聚类修订、快照和发现决定。
- entitlements 设计规格 §6.4（[`2026-08-31-entitlements-byok-credentials-usage-cost-design.md`](../superpowers/specs/2026-08-31-entitlements-byok-credentials-usage-cost-design.md) 第 2807 行）写明：“After any credential or payable evidence exists — schema rollback is prohibited”。
- 出问题时保留表和证据，用前向迁移或代码修复。

**五个迁移的 downgrade**（逐个读代码核对）。每个都先查相关表，有行就抛 `RuntimeError` 拒绝。迁移以 `marketai_domain_owner`（BYPASSRLS）运行，所以这个检查能看到所有 Workspace 的行。下表按 downgrade 的执行顺序排列：

| 迁移 | 切片 | 先查什么，有行就拒绝 | 检查通过后做什么 | 生产现状 |
| --- | --- | --- | --- | --- |
| `zz5e6f7a8b9c` | C-33 | `competitor_discovery_decisions` | 删表，撤触发器、策略与授权 | 有行（C-50 接受并拒绝过推荐的广告主），拒绝 |
| `zz4d5e6f7a8b` | C-23 | `competitor_scan_assessments`、`competitor_scan_snapshots` | 先删 `products.competitor_snapshot_in_drafts` 列，再删两张表 | 有行，拒绝 |
| `zz3c4d5e6f7a` | C-22 | `competitor_ad_assessments` | 删表 | 有行，拒绝 |
| `zz2b3c4d5e6f` | C-21 | `competitor_scans` | 删 `competitor_scans`、`competitor_ads`、`competitor_ad_origins` | 有行，拒绝 |
| `zz1a2b3c4d5e` | C-13 | `competitors`，以及 `provider_call_attempts` 里 `step_kind='market_data'` 的行 | 删三张表，把 `step_kind` 的 CHECK 收窄回去 | 有行，拒绝 |

- **前面还有两步**：要降到这五个之下，先得经过 `zz7a8b9c0d1e`（只撤 API 对 `usage_events` 的 SELECT）和 `zz6f7a8b9c0d`（有已移除的实验条目时拒绝），两者与竞品无关。
- **事务**：Alembic 在线迁移把一条命令的全部步骤放在一个事务里（`migrations/env.py`），PostgreSQL 的 DDL 可以回滚。所以任何一步拒绝，整条 downgrade 都回滚，库停在原版本。这一条按代码推断，没有在生产演练。
- **空库**：`tests/test_localization_migration.py::TestLocalizationMigration::test_downgrade_and_upgrade` 在 SQLite 空库上从 head 降到 `t1a2b3c4d5e6` 再升回，途经这五个迁移。没有找到在 PostgreSQL 上演练这五个 downgrade 的测试。
- **`zz4d5e6f7a8b` 的列**：迁移注释说，`products.competitor_snapshot_in_drafts` 的值“在 C-32 让成员修改之前”可以由默认值重建。C-32 已上线，成员已能关掉这个开关；所以即使两张表为空，downgrade 也会丢掉这些设置。

**与 Issue 原文的冲突（维护者已接受本节写法）**：Issue 写的是“迁移可逆”。按代码，只有相关表为空时才可逆；生产已有数据，downgrade 会被拒绝，按规格也不允许。本节按事实写。维护者在合并 PR #352 时接受了这一写法：回滚只回退代码，用前向修复；下面几条“没有演练”的推断保留原标注，真要回滚时先演练。

**代码回退**（按代码推断，没有演练）：

- **做法**：在 Railway 把 api、worker、web 重新部署到更早的成功部署，库保持在 `zz7a8b9c0d1e`。
- **不要让 Release 服务用更早的代码再跑一次**：旧代码里没有当前库版本的迁移文件，`alembic upgrade head` 找不到 `zz7a8b9c0d1e`，Release 会失败。
- **回退到 C-24（`a58e71d7`）之前有风险**：那时的 `TestPlan` 拒绝未知字段（`extra="forbid"`），不认识 `competitor_snapshot_id`、`competitor_overlap` 和竞品审查项。生产上 C-50 的起草方案已经引用快照，在旧代码的生图准备路径（`creative_intent`、`generation_drafts`）上会校验失败。
- **只暂停新的付费解析与扫描**：清空 api 的 `MARKETAI_MARKET_DATA_MAX_COSTS_JSON` 即可。
  - api 缺价格表时，解析与扫描只开放受控 Mock，真实报价（含续跑）被拒；2026-11-02 设置价格表之前，生产就是这个状态（总控 10-31 只读核对过）。
  - 已有记录照常可读。
  - worker 保留这张表，在途扫描照常结算；Owner 的手动对账在 api 只记录判断，由 worker 的 Job 结算，也不受影响。

**`competitor_snapshot_id`**（已按代码核实）：

- 它是 `TestPlan` 的可选字段，默认 `None`（`app/marketing/contracts.py`），存在方案的 JSON 里（项目当前态的 `plan_json` 与追加的 `marketing_revisions.content_json`），没有加列。
- 没有引用快照的方案，存储时会去掉这个字段和各角度的 `competitor_overlap`，与竞品审查之前完全相同（`app/marketing/competitor_review.py` 的 `compact`）。
- 不带 `include_competitor_review` 的旧客户端读到的方案里也没有这些字段（同文件的 `legacy_projection`）。
- 所以旧方案在新代码下照常读取、确认和生图，不受影响。反方向（新方案在 C-24 之前的旧代码下）见上面“代码回退”。

### 已知未覆盖与待分诊

按 main `f4ef97d8`（2026-11-03）整理。

**C-50 之后已修复**（除 #347 外都没有迁移，也都不改 OpenAPI）：

- **#347**（中，与竞品无关）：`GET /api/v1/usage` 返回 500。2026-11-02 由 PR #350（`97343c8e`）修复：迁移 `zz7a8b9c0d1e` 给 API 角色加上 `usage_events` 的读权限。
- **#346**（低）：报价明细原来用“×”把调用次数和总额度连在一起，容易读成两者相乘。PR #357（`f06d107b`）改成“次数 · 额度”：中文界面显示“竞品主页：9 次调用 · 9 额度”，英文界面显示 “Competitor pages: 9 calls · 9 credits”。
- **#353**：重新聚类成功后仍提示续跑。PR #359（`f18babd1`）修复：一次成功的重新聚类就取代扫描内没有作答的聚类步骤，续跑不再预留或调用 `cluster:1`；扫描进度把聚类步骤显示为“已由重新聚类完成（第 N 版聚类）”，接口里的步骤记录不变。S1 上线后仍可能提示续跑，但报价里只有为翻转广告补打标签的 1 次 `tag`，没有 `cluster`（C-32 的设计）。
- **#354**（与竞品无关）：真实起草的方案在确认时被 `style_not_held` / `group_style_not_held` 拒绝。PR #356（`c836839a`）修复：起草后服务端按方案的风格设置补齐风格字段（`with_style_variation`），真实起草不再因这两条规则被拒。
  - 修复部署前已经起草的方案，确认被拒时，品牌与风格区会出现“按当前风格设置整理”按钮。
  - 契约不接受整理结果时，起草保持原样，例如风格是唯一的改变项。
- **#355**（C-50 的两条观察，两个 PR）：
  - 点“重新聚类”时控制台有一条 409：确认后页面又请求了一次重新聚类报价，这时重新聚类已在排队，接口返回 409 `competitor_scan_busy`。PR #358（`60c49909`）修复：刚确认的重新聚类不再请求报价。
  - 错误的主页 ID 不报错，表现为 0 条广告：供应商仍对错误 ID 返回 0 条广告、不扣费，扫描仍是 `completed`。PR #360（`f4ef97d8`）修复：扫描进度里，按主页抓取、已完成、0 条广告且没有主页名的那一行，提示“没有返回广告。可能这个主页现在没有在投广告，也可能主页 ID 填错了。”，并给出“在 Meta 广告库查看”；这个竞品还在清单里时，还有“更换主页”。竞品清单里的这一行，确认后扫描过仍没有名称时，也改为提示主页 ID 可能有误。

**仍是观察**（未开 Issue）：

- “北美”只映射到 US，是第一版的简化；
- 翻成“相关”的广告不会补打标签，符合规格。

**待分诊**：

- **#351**（与竞品无关）：`usage_events` 没有写入方，`GET /api/v1/usage` 只返回 0。**2026-11-12 更正**：已不再待分诊。它迁到 `heart-cannot-beat/marketai` 成为 #8；写入方随该仓库的 PR #69（2026-11-08 部署）和 #87（2026-11-09 部署）上线，#8 已关闭。各 metric 的起算日见上文“Usage 开始记录”。

**未覆盖的场景**：真实 402、素材过期补拉、差额为 1 与手动标记的对账、`competitor_crowded`、单 Key 状态、一家失败其余完成的 `partial`、换 Key 续跑、“北美”与无法映射的市场。逐条见验收记录的“未覆盖”。

## 能力与验证范围快照（2026-10-27）

> 这一节原在仓库根目录 README，2026-11-09 重写 README 时原样移到这里，只调整了相对链接。此后的变化见上面的竞品扫描一节和各 Issue。

截至 2026-10-27，生产运行 `main` 提交 `b570d43c`：Release、Worker、API、Web、Dispatcher 均为 SUCCESS，领域库 `zy0f1a2b3c4d`，控制面 `20261026090000_user_locale`。生产随 `main` 合并自动部署，迁移由 Release 服务在备份后执行。线上已在专用验收工作区用受控 Mock 走完产品卡 → 方案 → 生成 → 看板 → 单图/对照 QC → 人工审核 → 导出 → 广告绑定 → 日报回传 → 评估，三个服务重启后恢复同一小轮；旧小轮只读打开正常。详见[本版上线记录](../operations/board-image-quality-release-2026-10-27.md)，更早的发布与验收见下文各节。

| 能力                                              | 当前状态                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------ |
| 产品理解、动态角度/表达、问题驱动的小轮与大轮     | 已接通；表达按角度组织，共享与独有表达可并存                       |
| 角度/表达看板、多执行版本、外观待核实、品牌底线   | 2026-10-27 上线；线上受控闭环与旧小轮只读兼容已验收                |
| 单图/对照 AI QC、图中文字转写比对、无效输出留证   | 已上线；线上为 Mock 验收，真实模型逐字转写尚未在线上复核           |
| 界面与 AI 输出语言（en / zh-CN）、广告语言独立    | 已上线；部分方案检查项名称在中文界面仍为英文                       |
| 生图、AI QC、反馈再生成、人工确认、精确版本 ZIP   | 已上线；真实客户产品的权威参考图与真实 OpenAI 流程已验收           |
| OpenAI、Gemini、Seedream 自助 Key 设置            | Owner 可添加、启用、替换、移除；需 MFA，保存不验证 Key 有效性      |
| Gemini、Seedream 真实附图调用                     | 代码及受控契约已验证；等待 Key、最大报价及真实调用验收             |
| Meta 广告对应、CSV 预检/确认/更正、评估和 AI 解读 | 受控闭环已验收；实际业务效果等待真实 Meta 报表                     |
| 营销证据用于本地化和放量准备                      | 已接通显式交接；达标素材、组合复用、商业真值与实际投放对象各有门槛 |
| 刷新、断连恢复、不可变导出和桌面 Safari 下载      | 隔离及线上分层验收通过；不代表所有设备、iOS 或全部故障均已覆盖     |

[12 个验收场景](ai-marketing-testing-spec.md) 最新映射至 47 项检查，详见[再次复核](ai-marketing-final-reaudit.md)、[隔离故障验收](marketing-isolated-fault-acceptance.md)与[部署及 Safari 复验](marketing-fault-release-verification.md)。视频、更广设备覆盖、多产品真实 AI 质量和真实 Meta 业务效果仍分别待验。

## main 合并与自动部署复核（2026-10-18）

[PR #201](https://github.com/heart-cannot-beat/marketai-archive/pull/201) 已合并到 `main`，合并提交为 `17c6632146005677f1ddc97a7e5d08aab1da39f8`。GitHub 与 Railway 只读复核确认 marketai-worker、marketai-api、marketai-web 三个服务均已成功部署该提交（部署编号在私有仓库，不在本仓库）。

此前从发布分支部署的 `02fc0e21` 故障修复及 `39562f1e` 文档现已包含在 main。以下按日期保留原部署/验收证据，不把本次合并后的部署状态核对写成再次运行真实模型或完整业务验收。新版入门见[操作教程](../user-guide.md)；没有新增付费调用或发布广告。

## 最新补丁：故障恢复保留输入与不可变文件提交

2026-10-18。Worker/API/Web 均已更新到 `02fc0e21`，全部 `SUCCESS`。没有迁移、角色、凭据、存储适配器选择或费用配置变更。

上线修复营销页后台刷新失败丢失 CSV，以及本地文件提交重试覆盖问题。API/Worker 七个源码摘要与验收源一致，正式网页实际脚本与运行产物哈希一致。正式存储仍为 Railway Bucket；本地文件修复另在已部署 Worker 的临时目录验证，不在生产 Bucket 注入故障。

正式登录后查看当前/历史小轮，并从页面重新下载真实客户产品项目的原精确 A/B 包：大小与 SHA-256 均未变，CRC、媒体及空回传模板通过。两项目仍为 0 广告对应/0 回传批次，参考项目调用仍为 4/4/4，凭据/绑定/供应商目录元数据前后一致，Meta 写入继续关闭。

实际桌面 Safari 18.6 已在隔离环境补齐后台断连保留 CSV/勾选、恢复原文件预检、私有包下载及页面重载。Safari 自动解压后的 7 个文件与冻结 ZIP 逐一一致；原历史有效数据、收尾、导出和调用数量未改变。没有新增模型/付费调用或发布广告。详细分层、回执与未验范围见 [部署及 Safari 复验](marketing-fault-release-verification.md)。

## 前次补丁：审核版本失效、导出保护与已结束小轮追加证据

2026-10-18。Worker/API 运行 `6db4b2ab`，Web 运行 `82642412`；三个服务均为 `SUCCESS`，没有数据库迁移、角色、凭据或模型费用配置变更。

本轮核对发现并修正三个软件缺口：撤回后恢复或用新审核替代通过时，旧评估/解释/下游交接保持历史；ZIP 完成前和新下载意图重验审核与参考资格；已结束小轮可以追加广告对应、明确替代报表、评估及明确请求的解释，同时保留 closed 和原收尾。确认导入后清空旧文件和替代选择，避免残留误重提。

12 场景 42 项映射、营销后端 87 项、前端 8 组/98 项、PostgreSQL 50 项及 178 子场景通过；最小权限 API 的审核恢复、下游失效及闭轮追加评估另验。类型、定向 lint、最终构建、OpenAPI 无漂移通过。原生本地既有 Mock 工作区在历史视图完成 35 行 CSV 的预检/替代/新评估，490 → 491，原记录及 ZIP 保留、仍已结束，无新生图/策划调用；两个新状态各七种尺寸通过。原生版本及后续表单修复的区别见 [完整复核](ai-marketing-final-reaudit.md)，本次不冒充从空工作区重跑所有历史闭环。

上线后，API/Worker 的六个相关源码摘要各自与验收源一致。正式登录页面保留同一真实客户产品小轮和两条等待 Meta Ad ID 的精确批准版本，下载资格正常；历史小轮显示新增 closed 证据追加说明，可返回当前小轮。正式参考图项目的状态与 revision 不变，策划/图片/QC 仍为 4/4/4；原包的存储冻结校验值与大小不变。本次没有重新下载 ZIP 来重复 CRC 验收。原正式无数据评估和解释仍为当前有效。两个正式项目仍为 0 广告对应、0 回传批次；凭据/绑定元数据前后摘要完全一致。

本轮新增真实模型和付费调用为 0，未创建、启用或发布广告。真实 Key/模型最大报价/附图流程、真实 Meta 业务效果仍待；另未完成实机/其他内核、多产品真实 AI 质量和更广生产故障。Safari 原生控制尝试超时，未记通过。视频和跨产品学习仍属扩展。

私有证据（最终分组回执、42 项映射、最小权限检查、原生更正/布局截图、生产只读/源码/部署回执）在私有仓库，不在本仓库，不提交配置或客户材料。

## 前次补丁：Gemini、Seedream 自助密钥配置

2026-10-17。Web 实现版本 `c2859db2bd23418738a29021e806329f65bbae1f`，部署为 `SUCCESS`。仅部署 Web；API、Worker 保持前次成功版本，没有迁移、角色、密钥或模型费用配置变更。

Settings → Provider credentials 现在分别提供 OpenAI、Google Gemini、Seedream（火山方舟）的添加、启用、替换与移除。沿用工作区加密存储、Owner 与一次性 MFA step-up，按 `generation` 分供应商绑定。保存后清空明文；保存成功但启用失败可恢复已存版本，结果不明时停止写入并重新加载状态。状态只表示 Key 已绑定，不承诺真实鉴权或模型可用。

定向前端 9 组/157 项（组件 57 项）、后端 83 项及 11 个子场景通过；类型、lint 与生产构建通过。本机真实登录页在七种尺寸下检查空表单、禁用空提交、取消、键盘操作与刷新；创建/旋转/撤销和 MFA 恢复使用隔离组件及领域 HTTP 契约验证。未向原生页面输入或提交任何密钥。

新部署后的正式登录页已显示三家设置区；Gemini、Seedream 的空添加表单、来源、密码型输入、禁用空提交、取消与刷新在桌面和手机视口通过。生产凭据及绑定的只读元数据摘要在上线前后完全一致，现有 OpenAI 未修改，两家仍未配置。正式的真实客户产品项目的精确批准版本、导出和 4/4/4 调用记录未变，两个正式项目仍为 0 广告关联、0 回传批次。

本轮新增供应商调用与付费调用为 0，未创建、启用或发布广告。用户暂无 Gemini/Seedream Key，真实鉴权、最大报价和真实附图流程继续待验；真实 Meta 效果等待报表。完整边界见 [自助配置验收](provider-credentials-self-service-acceptance.md)。私有回执与截图在私有仓库，不在本仓库。

## 前次补丁：供应商故障与尺寸/恢复补验

2026-10-17。Worker/API 运行 `6fbaf153`，Web 运行 `ba955b1f`，三个服务均为 `SUCCESS`。这次没有数据库迁移、角色授权或价格配置变更。

修正 Seedream 4.5 默认分辨率、三家图片适配器对模糊故障的费用判定、缺失参考图的静默丢弃，以及营销页首次加载/保存断连提示。API/Worker 的四个供应商源文件分别核对哈希一致。225 项定向后端、9 个子场景及 7 组/38 项营销前端通过；12 场景的 36 项映射重新通过，类型、定向 lint 和最终生产构建通过。七种浏览器尺寸 × 五类界面状态和本地真实进程恢复范围见 [补充验收](provider-device-fault-acceptance.md)，没有以这些检查冒充实机或全部生产故障验收。

新部署后的正式登录态页面恢复同一真实客户产品小轮与就绪导出，完成七种实际生效视口的边界检查。通过页面提供的私有文件链接重新下载原包，CRC、两个精确批准版本、媒体 hash、两条广告文案及空回传模板通过；ZIP 大小与 SHA-256 均未变。两张错误初稿仍需修改，无广告对应或绩效批次；原正式无数据解释仍为当前记录。没有在生产注入故障。

用户目前没有 Gemini/Seedream Key，两家真实附图调用暂停；当时 Owner 原生密钥设置仅支持 OpenAI；两家的自助入口已由后续 [配置验收](provider-credentials-self-service-acceptance.md) 补齐，正式最大报价仍待配置。这次新增付费模型调用为零，用户原有的费用授权未增加；真实 Meta 业务效果按用户要求等待报表，未创建、启用或发布广告。

私有回执（部署回执、两个运行源哈希回执、生产只读核对、生产导出核验、视口测量与验收结果）在私有仓库，不在本仓库。最终页面截图不包含私有链接参数；临时标签页、本地服务和视口覆盖已清理，保留原正式页面。

## 发布版本

- 生产基线：`5b23bb934711916f9a3b103256b237e7733b51ce`。新版在独立发布分支中合入，保留生产已有认证、MFA、BYOK、Railway Bucket 和后台功能。
- 默认入口：登录、工作区首页、切换回退、邀请接受与 MFA 完成后进入 `/w/{slug}/experiments`。图片生成和创意库继续可用；历史实验页面保留在 `/w/{slug}/legacy-experiments`。
- 数据库：从 `zm8b9c0d1e2f` 接续六个新迁移至 `zs4f5a6b7c8d`。新增表、解释结果列及签名投影初始化函数；不删除历史测试或素材。
- 发布按线上标准顺序：私有存储检查 → 线上数据库备份（保留于原有私有 Bucket，不导出本机）→ Prisma → 角色收敛/目标核验/Alembic/权限复核 → API/Worker/Web。

## 发布前验证

- 生产 Web 构建通过；199 组前端测试通过，1841 项通过、47 项按既有环境条件跳过。
- 完整后端回归 3451 项及 415 个子场景通过，299 项因环境条件跳过；PostgreSQL 最小权限/租户隔离 50 项及 178 个子场景通过。
- 私有 Bucket/发布流程/备份持久化 41 项及 6 个子场景通过。
- 全新 PostgreSQL 完整迁移、重复发布及 Alembic 无结构漂移通过。
- 合并后的生产构建通过真实登录 → 空工作区 → 理解与方案 → 生成 5 张 → 自动 QC → 人工修改 → 新版本 → 再 QC/确认 → 私有 ZIP → 广告 ID 绑定 → CSV/更正 → 评估/解释 → 结束；同时验证租户隔离和手机布局。所有外部调用为明确标记的受控 Mock。

## 线上执行状态

已上线并通过专用工作区验收。API、Worker、Web 和 Release 均为 `SUCCESS`；既有分发服务保持健康。

线上验收使用正式邀请、真实注册、MFA 及真实成员关系。产品粘贴、事实确认、方案确认、5 套创意的预览与生成、QC 反馈再生成及首条结果解释均实际操作网页；QC 命令、广告 ID 对应和 CSV 回传通过同一登录态下的正式 BFF 执行。业务数据没有通过数据库预置。

- 生成并保存 6 个精确版本；最终导出 5 个通过 AI 辅助人工审核的版本。
- 17 个原生后台任务全部成功，每个仅执行 1 次。包括 6 次生图、6 次视觉 QC、1 次导出和 4 次理解/策划/解释任务。
- 原图保留，新版本指向原图；导出包含新版本和完整 QC 反馈来源，文件哈希全部匹配。
- 两批 CSV（原始回传和显式更正）、两次评估、两次解释均持久化；更正后旧解释失效。
- 新浏览器会话重新 MFA 登录，恢复完全相同的已结束小轮、导出包、评估哈希及解释。
- 不同工作区访问被拒绝；390 像素手机页面无整页横向溢出。
- 实际付费 Provider 调用 0；实际 Meta 发布 0。模拟数据没有产生真实效果资格。

私有证据（闭环结果、重新登录结果、运行时证据、导出核验、部署回执、运行版本和桌面/手机截图）在私有仓库，不在本仓库。API/Worker 源码哈希均与发布源一致。数据库备份仅保留于原有私有 Railway Bucket，存在性与大小回执单独保存，没有整库导出到本机。

线上点击曾发现内嵌生图预览丢失父测试地址、准备草稿后被新 revision 清空两处问题，均已修复并增加回归测试，再从同一持久化测试继续完成验收。当前实际部署的网页已包含修复。

发布代码在 [PR #201](https://github.com/heart-cannot-beat/marketai-archive/pull/201)，在本机独立的持久工作树中发布。原开发目录及其未提交内容保留。


模型固定为 `gpt-4.1-mini-2025-04-14`；策划/结果解释与视觉 QC 每次最大预留均为 US$0.10。生图页面 OpenAI 每张预留上限为 1K US$0.30、2K US$0.50；这不是供应商实际账单价格。所有付费调用仍要求 Workspace 自有凭据、有效访问快照、Owner 配置的费用额度及用户确认。

线上验收已在专用空工作区完成，真实执行登录、数据库、队列和文件存储，AI/Meta 外部服务使用受控 Mock，不发布广告、不新增真实付费模型调用，也不据模拟指标认定广告有效。


## 正式工作区真实模型验收（2026-10-17）

此前专用工作区验收使用受控 Mock。以下为独立的真实模型验收，不替换前述历史记录。用户自行完成正式工作区登录及 MFA，使用已有工作区 BYOK；业务创建、付费确认、生成及 QC 均通过正式网页。产品依据为一位真实客户的官方产品资料；只验收制作和质量，不启动 Meta 投放或认定营销效果。真实验收记录在私有仓库，不在本仓库。

截至素材导出阶段：真实理解/策划、两套初始广告、两次 QC 反馈修订、四张图片的视觉 QC、人工确认和正式 ZIP 导出已完成。用户明确确认 A、B 两张符合实物后，仅批准 A 补能选择图与 B 高质量认证修订图；两张有错字的认证旧版本未批准、未导出。线上重新加载后恢复同一测试及“准备 Meta 投放”状态，两条素材均等待真实 Meta Ad ID；没有发布广告。

真实模型验收发现并修复：

- 策划模型反复将数值填成“待确认”。OpenAI 输出改为严格结构化 JSON；动态元素仍允许新键，回到领域对象后继续执行原有关系和证据校验。付费无效响应保留有界诊断与请求回执，便于定位，不自动重复扣费。
- 生产 API 角色无预留记录 UPDATE 权限。生成关联改为预留首次 INSERT 时原子写入，没有扩大数据库授权。
- BYOK 调用尝试的旧默认收费状态违反生产 PostgreSQL 约束。按实际费用模式记录；派发前失败可原生释放未使用预留，已越过派发边界则保持不确定状态和费用敞口。两个未调用 Provider 的失败任务已核对并释放预留，失败历史保留。
- 审核页私有原图被生产 CSP 拦截。改用现有受限私有下载通道取得 Blob 后预览，保留 CSP 和私有存储边界。线上已验证本地 Blob URL 及真实图片尺寸。
- 方案确认前可直接修改广告文案、动态元素和候选数量；删减后显式保留表达覆盖不足的结论限制。本轮每个角度只保留一种表达，不能据此排除整个角度。

质量边界：初始认证图有错字，真实 QC 检出；第一次修订的小字仍有错字，AI 漏检，人工视觉复核拦下。第二次使用高质量图和三行短文案，实看文字正确并完成新 QC。AI 检查不能作为自动批准。此次生成没有发送权威产品照片，产品身份检查保持 unknown，必须由人确认新图外观；此前旧广告的人工确认不能代替这次确认。

费用为调用前预留上限，非实际账单：6 次文本调用（含 4 次被拒收的付费方案）、4 次成功生图和 4 次真实视觉 QC，累计在用户为本轮批准的上限内。两个派发前失败任务的预留已释放，不算作 Provider 调用费用。

新增回归通过：完整后端 tests/ 范围 3373 项及 415 个子场景通过，299 项按环境条件跳过；最新相关前端三组共 16 项通过，TypeScript 与生产构建通过。此前发布前全仓统计范围不同，不能直接用两次总数判断增减。

代码修复已推送至 PR #201；API、Worker 和 Web 均已成功部署。真实素材、供应商回执、预留释放凭据在私有仓库，不在本仓库。未创建真实 Meta 广告、未绑定广告 ID、未导入虚构投放数据。


### 真实导出核验

- 原生导出任务完成，私有 ZIP 已从正式网页下载。
- 精确选中 A 和最终 B 两个版本。ZIP CRC 完整，两个媒体文件的 SHA-256 与 manifest 及已展示原图逐字节一致，错误旧版本不在包内。
- 两条均保留真实 AI QC ID、原始 unknown finding、用户将产品身份确认为 pass 的原因、人工审核备注；B 保留 QC 反馈及源版本关系，未用人工确认覆盖原始 AI 报告。
- ZIP 含两张原图、两条配套广告文案/命名、manifest、说明与零数据行的每日回传 CSV 模板。不添加假广告 ID 或虚构效果数据，质量通过仍不代表营销有效。
- 导出包、导出核验和就绪截图仅用于用户私有交付，在私有仓库，不在本仓库。导出没有新增模型调用，本轮预留上限累计不变（非账单金额）。


## 2026-10-17：按规格补齐与第二次逐项复验

源代码变更 `29b3a687`、`8169729f`、`43df1338` 已推送 PR #201。补齐后续小轮 AI 起草、可读组合选择、历史素材私有预览与新轮重审、可选表达对照、完整 QC 反馈备注和检查、首轮预算/次数门槛以及缺失指标保持未知。没有新增迁移或扩大数据库、凭据、CSP 权限；本地测试的精确 loopback 存储来源配置不用于 Railway。

最终 API、Worker、Web 均成功部署，Release/Dispatcher 沿用前次部署。API/Worker 的本次相关源码已只读逐文件核对；网页重新加载后实际显示新的无数据提示及未知指标，恢复同一真实模型解释。

新的空隔离工作区从真实登录经原生页面走通产品理解、五套草稿及生成、受控 QC、失败反馈、新版重审、五个批准版本的私有 ZIP、稳定映射、报表改名/重放/更正、两次评估/解释、证据不足结束及第二小轮表达匹配/素材复用。三服务重启并退出后重新登录，仍恢复相同历史评估和第二小轮待审素材；全部 19 个任务均成功且只执行一次。此路径无真实付费 Provider 调用，无 Meta 写操作。

规格 12 场景的 32 项去重映射通过，脚本返回 `passed_controlled_acceptance`；本次 PostgreSQL 65 项及 195 子场景通过；全量后端 3380 项及 415 子场景通过，299 项环境跳过；全量前端 200 组、1850 项通过，47 项跳过；类型、lint 和最终生产构建通过。新增界面已在当前显示标签页实际验证 390×844，文档宽度 390；真实无数据结果、私有素材预览/组合选择、可选对照及历史更正结果通过，结果表仅在自身容器内滚动。后台标签页此前仍为 1280px 的尝试不计为手机证据；其余未覆盖范围见实施计划。

### 真实无数据结果解释

正式项目原有 A/B 导出包、素材批准及两张被拦下的旧版本保持不变。本次没有广告对应和绩效行；通过正式页面创建无数据评估与一次真实 GPT-4.1 mini 解释，保留供应商回执。模型选择并解释了“尚未回传投放数据”，明确没有数据不代表失败、有效或实际花费为零；没有赢家、达标素材或可复用组合。

解释调用按单次上限预留，连同此前理解/策划/生成/QC，本轮调用前预留上限累计仍在用户批准的额度内；不是实际账单。无额外生图或视觉 QC，无真实 Meta 发布。正式小轮维持证据不足的未验证状态，用户可在未来真实投放后回传资料；此次软件验收不代替真实业务成效。

本次私有证据和正式回执、原图在私有仓库，不在本仓库。12 场景通过不表示 S7 的新证据到本地化/放量衔接已开放，也不表示已取得真实客户 Meta 报表。


## 2026-10-17：实物参考图与营销证据衔接补充上线

实现版本 `df550759b23ee9aae706e1b1733078933d8f7e9d`（含 `f22344b1`）。按 Worker → API → Web 顺序部署，三个服务均为 `SUCCESS`；本次不新增迁移、不扩大数据库权限、不更改费用额度。API 与 Worker 的七个关键源码摘要逐项匹配验收源。

新增能力：营销页同处上传/选择最多三张有权利依据的实物参考图，记录来源与准确产品身份；冻结版本用于生图、QC、反馈和导出。新增显式营销证据交接，精确达标素材可准备本地化；新增执行与另一轮证据支持的组合可进入放量发现，仍需市场真值/权利及匹配投放对象，结果只到草稿/建议。更正和撤回使旧交接失效。旧实验、原素材和审核保持原含义。

验收分层：最终 `tests/` 后端 3394 项及 415 子场景通过，299 项按环境跳过；前端 202 组/1855 项通过，47 项跳过；生产构建、类型、lint、契约无漂移通过。后端专项 110 项及 7 子场景、晚期营销/身份/放量 75 项及 3 子场景通过。原生本机上传/私有预览、未确认实物身份时禁用生成、390px 手机与 PostgreSQL 最小权限/RLS 通过。正向放量是明确隔离的沙盒契约样本，经原真值/源素材复用流程创建真实 Candidate 和 draft Enrollment，不是客户放量表现。新增参考图外部调用使用受控替身，没有追加真实付费调用。

上线后使用现有正式登录态重新加载真实客户产品测试：新证据交接区正常读取并显示未达资格，继续显示 0 条真实投放支持的广告、0 套可复用组合；原两张导出素材仍等待 Meta Ad ID，下载入口保留。租户范围只读核对仍为 `evaluated`，0 广告关联、0 回传批次、0 合格交接素材；没有把旧质量通过变成效果成功。新交接区在实际 390×844 视口 document width 仍为 390，无整页横向溢出。

实物图入口只在准备素材阶段显示；正式的真实客户产品项目已在结果阶段，本次没有回退方案或为演示创建额外正式项目。该入口的原生操作在本机隔离工作区验收；线上新交接区、BFF 与保留的正式导出在真实登录态复验。没有将红色软件样本认定为实物，没有把测试报表导入正式工作区。所有本机收据与截图在私有仓库，不在本仓库。

未创建、启用或发布 Meta 广告。本轮新增真实模型调用为 0；历史预留上限仍在用户授权的额度内，非供应商实际账单。尚无客户真实绩效，不能声称广告商业达标或组合已获真实复用验证。固定视觉模型的六图费用边界已按官方文档复核，单条 US$0.10 上限保持，见 [AI QC 说明](ai-marketing-ai-qc.md)。


## 2026-10-17：权威参考图的真实发送与反馈修订验收

本次为新的独立真实客户产品项目，不改变原已导出项目。用户明确授权将已核对的实物参考图、产品资料及广告图文发送至 OpenAI，并为本轮批准了新增预留上限；这不是供应商实际账单。没有创建或发布广告。

参考图复用已发布的 Library 版本，来源与客户官网当前白底主图视觉核对相符；其已有权利记录在有效期内，仅支持可见外观，不支持据照片推断认证、性能或实际车辆连接。官网主图和 Library 文件不称为逐字节相同。

真实验收发现并修复：

- AI 将全部候选装入单组，连续两次付费方案被拒收。显式重试保留有界错误与拒收草稿，按“原始资料 → 拒收草稿 → 明确修正要求”组织对话；真实第三次方案通过原有关系校验，没有自动付费重试或放宽门槛。
- AI 多提出一个候选，界面原先不能删除整个角度。新增移除角度操作，同时清理组合与分组，仍保留足够比较组。未投放的三候选轮次以证据不足结束，两个实付初稿免费复用到两候选新轮次，没有为第三候选生图。
- **旧 Provider.execute 丢弃了 reference_inputs**。前两张虽然冻结并读取了参考图，实际仍走无图生成；当时的旧 lineage 不能证明图片已发送。两张图的外观明显错误，不作为参考图生图通过证据，均保留为需修改。修复 OpenAI、Gemini、Seedream 的实际字节输入路径，损坏字节在网络前失败；真实请求测试直接断言文件或内联图像载荷。新输出必须具有匹配的适配器发送凭据才可发布为素材，并记录请求编号及源图哈希。源图经 JPEG 转换发送，不宣称线上载荷与源文件逐字节相同。
- 初次视觉 QC 漏检两张明显外观差异。保留原始 AI 通过报告，人工异常复核将产品身份、可见对照及对应视觉项改为失败，并记录具体接口、机身与互锁差异；没有批准旧图。补强逐项形态对照提示；已有人工修正/拒绝不能被旧 AI 通过结论批量覆盖。修订检查优先选择未被要求修正的对应新执行，旧失败版本不自动重复计费。

两张反馈修订已用 **GPT Image 1.5 标准质量真实附图生成**，源版本关系及发送凭据核对通过。两张均经 **GPT-4.1 mini** 新视觉 QC，所有检查建议通过；互为对照，均使用上述同一参考版本与源图哈希。用户查看最终原图后明确确认 A、B 符合实物，随后通过正式页面逐张记录人工确认并批准。不能声称身份核对永不漏检，更不表示营销有效。

最终候选为 A（认证与互锁依据）和 B（补能选择）；两者的精确版本、原图 SHA-256 与 AI QC 编号在私有仓库，不在本仓库。

本轮完成真实附图生成 → AI QC → 反馈修订 → 新 QC → 最终用户确认 → 私有导出。正式页面冻结两张已批准修订版，交付为 `ready`，小轮为 `handoff`。此前项目的 A/B 确认没有被用于本次批准。

通过页面私有链接下载导出包。ZIP CRC 通过，仅包含两张上述精确 PNG、`ads.csv`、空行指标模板、`manifest.json` 和操作说明；包内图片与展示给用户的最终原图逐字节一致，文案与 manifest 一致。导出 manifest 保留权威参考版本与源图哈希、实际发送凭据、反馈来源版本、最新 QC 报告和用户确认备注；内部存储定位转换为包内路径，其他字段与冻结记录一致。

两张旧错误初稿保持 `needs_changes`，没有作为媒体导出。生产租户只读复核为 0 广告关联、0 指标回传批次，CSV 模板无绩效行；页面两条均等待真实 Meta Ad ID。没有创建、启用或发布广告。不得将计划日期或 CTR 探索建议认定为实际投放或业务成功。

实付调用前预留：4 次文本（含 2 次无效方案）、4 次图片（含两张错误初稿及两张标准质量修订）、4 次视觉 QC；本轮额度已用满，不再追加模型调用。实际供应商账单尚未核对。

修复提交：`74030706`、`edcb1961`、`d7dba78d`、`52d76fb3`、`7f0ac50d`，均在 PR #201。相关后端分组验证 37 项、29 项、60 项及最后 QC 防护 31 项通过（范围有重叠，不相加为全仓总数）；前端两组 14 项、类型及定向 lint 通过。Worker、API、Web 均已成功部署。无需迁移，没有扩大凭据或数据库权限。

批准及导出阶段新增付费模型调用为 0。真实原图、私有导出 ZIP、导出核验、预算收据与原生截图在私有仓库，不在本仓库；线上页面保留准确的已批准导出记录，未进行 Meta 发布。

## 2026-10-17：再次对照规格补齐共享表达与失效结论

实现版本 `c3d38a54`。本次补齐显式共享表达身份、角度独立适配理由及可选对照；新 Prompt 带入表达理由、所需依据、具体问题与变化条件。质量/参考资格或跨轮支持变化后，旧结果和解释转为历史；付费解释在准入前或派发前被阻断；重新评估追加记录，撤回后恢复批准也可正常重评。历史配方与结论不被覆盖。

12 场景现有 36 项去重映射全部通过；营销后端 81 项、前端相关四组 25 项、类型、定向 lint、生产构建及 OpenAPI 无漂移通过。PostgreSQL RLS 专项 50 项及 178 子场景通过；另在真实最小权限 API 角色下验证撤回批准、旧评估失效、新评估追加、恢复批准后重评和跨租户拒绝。后者是明确隔离的契约样本，不是客户绩效。

新空本机工作区通过原生页面创建产品/理解/方案，先保留 2/3 个独有表达，再显式共享得到 2/4 个搭配；对照仍是五种表达，共享行有两个搭配，独有表达与未知格未丢失；刷新恢复独立理由。此次重跑自动化和新界面验收，没有将以前的完整闭环、重启或手机记录称作本次重跑，详见逐项验收记录。

按 Worker → API → Web 顺序上线，三者均为 `SUCCESS`；API 与 Worker 的六个营销源码文件摘要与验收源一致。没有新增迁移、扩大权限或调整模型费用上限。正式登录态重新加载本次真实客户产品测试，原导出及两条待 Meta Ad ID 记录正常恢复。

租户只读复核：本次参考图项目仍为 `handoff`，精确 A/B 批准、旧两张需修改、私有导出包保持不变；策划/生图/视觉 QC 记录仍为 4/4/4，没有新增付费模型调用。前次正式项目的无数据评估与真实 AI 解释仍为当前有效。两个项目均为 0 广告关联、0 数据回传批次；未创建、启用或发布广告。

当前回执（用例矩阵、后端 JUnit、PostgreSQL 记录、原生共享对照截图、API/Worker 源摘要、生产只读核对、部署回执和恢复导出截图）在私有仓库，不在本仓库。本轮仍没有真实客户报表，业务达标、相对优势、组合复用及其本地化/放量业务资格不能认定已实测。
