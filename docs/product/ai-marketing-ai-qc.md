# 营销 QC：AI 自动检查，人工确认与微调

状态：新版已上线，用真实客户产品做的生成/QC/修订/人工确认/导出另有验收记录（在私有仓库，不在本仓库）。2026-10-17 补齐已发布实物参考图选择及来源确认，同一冻结版本用于生图、QC 与反馈修订。AI 提供建议，用户确认和微调。2026-10-25 起拆成单图检查与对照检查（#229，规格 §9.1）。2026-10-26 起检查结论与结果解释按轮次方案的策略语言书写（#254，ADR 0013）。2026-10-27 起单图检查在同一次调用中逐字转写图中标题与正文，由服务端与已确认文案比对（#294）；被拒收的模型输出保留原因与有界原文（#295）。

## 用户流程

1. 一张图生成成功即可进入单图检查（`single`），无须等待整批：页面展示「检查已生成的」对象、视觉供应商/模型和费用上限，用户确认费用后后台分别检查每个精确版本。
2. 看板为每张图指定的比较对象（`compare_with`）都有可用图片后，才能运行对照检查（`paired`）；缺对象时显示「等待某组图」，不能冒充通过。两类分别报价、预留和结算。
3. AI 读取实际图片、配套文案、已确认事实、购买主张、表达和（对照检查时）具体对照版本，自动填写检查结果、画面依据、理由、信心与修改建议。两类结果分开显示，通过项默认收起，疑点优先显示。
4. 用户集中确认符合要求的素材，每张图需要单图与对照两类当前结果；也可展开单条调整建议，修改 AI 判断时填写依据。正常路径不要求重新填写所有检查项。需要时仍可显式选择人工审核后备路径。

5. 需要修正时直接准备反馈草稿，AI 疑点及已保存的人工意见自动带入；可以补充微调，准备草稿不产生图片费用。原版本保留，确认生成费用后产出新版本，两类检查都对新版本重跑并重新人工确认；旧检查记录保留可查。冻结后的投放清单不能原地换图。

AI 结果不是人工批准，更不构成投放有效证据。只有用户确认才写精确版本 QualityReview 和营销审核记录，并进入原有导出门禁。批量操作遇到未解决问题整批拒绝，不静默跳过失败项。

## 检查与证据范围

- 单图检查：文件有效（系统解码与哈希核对，不是视觉通过）、产品可见表现、广告语言、文字可读性、事实支持、品牌风格、购买主张、表达落实和图文一致，以及组合自带的意图检查。
- 对照检查：属于原定角度/表达（`belongs_to_intended_combination`）、同角度不同表达在画面中确有区分（`expressions_distinct`，仅当方案的比较范围包含同角度其他表达时）、该变的变了/该保持的保持（`comparison_faithful`；测试项目里不比较的轮次，即 `business_retest`，不问这一项，#302）。输入为待检图与看板 `compare_with` 中每个对照组合最早的可用版本，同角度其他表达优先，最多四张；超出的组合在输入中写明未发送。方案在表达三要素之前冻结的轮次不增加前两项。确认时沿用这些具体版本，具体因素测试导出必须包含所核对的版本。
- 单图通过不能代替对照通过：审批需两类当前结果，缺少一类时只能人工覆盖并写明依据。拆分前一次性完成的检查（`kind` 为空）保留可读，按其原输入判断是否仍为当前结果，并同时计作两类。
- 受众和投放时期等不可见条件仍在 Meta 广告对应时确认，视觉检查不会把它们标成已经核验。
- 没有真实产品参考图时，其他生成图不能充当外观真值。现在可选择最多三张已发布、有有效使用权的实物参考图，记录准确产品/变体、来源与人工身份确认。检查输入保留版本与哈希；参考图不是认证或隐藏性能的依据，也不能替代广告间的具体因素对照。未选择参考图时 AI 不会自动确认产品身份；可将仅剩外观待确认的素材集中核对一次。清楚观察到的产品错误仍保留失败，不能被“缺少参考”降为可整批忽略的疑点。
- 低信心、没有支持事实或没有必要对照时保留 unknown。事实引用只允许已确认事实 ID；不接受推测作为事实依据，不接受遗漏、重复或额外检查项。
- 真实验收发现模型可能用“产品名称”支持画面中的认证和参数。补充 `marketing-evidence-gates-v3`：对检查中观察到的常见认证编号、量化参数和价格，核对所引用事实是否包含对应声明；不支持时保留模型原判但将有效判断设为 unknown。不会把 1500 A 当作 500 A 的依据。这是保守的附加门禁，并不声称能够证明所有语义关系。
- 图中文案不由模型自由判断（#294，`marketing-vision-qc-single-v3`）：同一次单图调用先把图中实际渲染的标题与正文逐字写入 `rendered_text`（错字照抄，看不清或没有时为空字符串），不增加调用次数。服务端在 `normalize_report` 中把它与该组合已确认的 `headline` / `body_copy` 比对，忽略大小写、空白和 Unicode 标点（`%` 例外，仍需一致）：任一字段不一致时 `copy_consistent` 判 fail（`gate_reason=rendered_text_mismatch`），`rendered_text_diff` 记录字段、已确认文本、图中文本和逐词差异（中日文按字），修改建议列出 “Vortes” → “Vortex” 这样的改正；转写缺失时，模型的 pass 改为 unknown（`rendered_text_missing`），模型自己的 fail 保持不变。转写一致从不把其他判断升为 pass。人工审核仍可改判，覆盖记录冻结差异与理由。Mock 占位图没有文字，转写为空，因此文案检查保持 unknown。
- `summary` 是模型自己的话：只有全部检查为 pass（`quality_suggestion=ready_to_confirm`）时界面才把它当结论显示；任一项 fail 或 unknown 时改为服务端按检查结果计数的状态句（未通过 / 待确认 / 通过各几项），不显示模型 summary，审核备注也不再用它预填。记录中的 summary 保持原样。
- #294 之前的 `marketing-vision-qc-single-v2` 调用按自己的策略重建输入（提示词与 Schema 字节不变），因此仍是当前结果，按原样显示、不做比对，也不会为补转写重新收费；新图与修订版用 v3。对照检查（`marketing-vision-qc-paired-v2`）的 Schema 不变，带 `rendered_text` 的对照输出会被拒收。证据门禁版本升为 `marketing-evidence-gates-v4`。
- 已保存的模型输出可重新应用确定性证据门禁，不重发付费请求。原始模型回执保持不变；人工确认记录另冻结有效检查结果、门禁版本和调整依据。
- AI 报告与人工判断分开保存。批量共同确认只能解决公共基础检查的 unknown；AI 标为 fail 的项目必须单独查看并明确调整理由，不能用批量勾选跳过。不同组合的 intent_n 不支持共同覆盖。

明确选择 Mock 时只替代外部视觉服务，输出清楚标记为受控模拟，不把占位图当成视觉通过。真实检查失败不会自动回落 Mock。

## 输出语言

- 单图与对照检查的 summary、画面依据、理由和修改建议，以及证据门禁写入的修改建议、文件检查和集中确认的默认备注，按轮次快照中方案的 `strategy_language`（`en-US` / `zh-CN`）书写；方案没有该字段时用请求方界面语言（报价 `strategy_language` 参数、启动请求体同名字段），两者都没有时沿用旧的中文。结果解释的证据目录同样按该语言生成，模型仍只选择证据和解释键。
- 两种语言的提示词逐句对应、规则一致，检查项的 key、单图/对照划分和输出 Schema 不变；英文提示词明确要求用英文书写，引用的可见文字、品牌名和型号保持原样。
- 语言写入冻结输入并进入 `input_hash`，因此同一张图换语言检查是一条新的、需报价和预留的调用；已有当前结果不会为了翻译而重新收费。调用与解释记录保存其语言，界面语言不同时只加一行「以某语言生成」提示，不自动翻译，也不改写历史证据。
- #254 之前的记录没有 `strategy_language`，按原中文提示词重建输入并保持原 `input_hash`，因此仍是当前结果，并以 `zh-CN` 显示。读取轮次或工作流时带 `include_languages=true` 才返回调用与解释的 `language`。
- 审核界面按 `check_id` 显示检查项名称（#308）：标准检查项（`CHECKS` 的 key 和 `file_valid`）显示界面语言文案，英文文案与 `CHECKS` 原文逐字相同；`intent_n` 显示方案原文。`required_checks` 中的英文标准是 AI 的检查依据，会进入 `input_hash`；审核记录、AI 调用输入和导出中的这些原文都不改。

## 配置与费用

API 与 Worker 使用相同配置：

```dotenv
MARKETAI_MARKETING_QC_PROVIDER=openai
MARKETAI_MARKETING_QC_MODEL=gpt-6-luna
MARKETAI_MARKETING_QC_MAX_COST_USD=0.10
```

`MARKETAI_MARKETING_QC_MODELS_JSON` 按供应商给模型和每条最高费用，形状和规则与 [AI 策划的 `MARKETAI_PLANNING_MODELS_JSON`](ai-marketing-planning-slice.md#正式-ai-策划配置) 相同（#192）：Workspace 没有部署那家的 Key、但有 OpenAI Key 时改用表里的 `openai` 条目；两家都没有有效配置时报 `qc_not_configured`。

支持 Gemini 与 OpenAI 的视觉协议。最大费用为每条检查的大于零、不超过 10 USD 的部署报价，必须覆盖实际图片和输出上限，不是内置供应商现价。Workspace 需要该供应商的 `binding_scope=generation` 凭据、有效生成权益和 USD Spend Guardrail；不会借用全局 Key 或其他 Workspace 凭据。

上述固定版本及单条 0.10 USD 配置已用于当前线上 API/Worker，整批仍先预览并显式确认。参考图选择不自动产生模型调用，本次扩展没有追加真实付费检查。

2026-12-15 起换成 `gpt-6-luna`（#349，OpenAI 在 2027-01-14 停用 `gpt-4.1-mini`）。依据它的[模型页](https://developers.openai.com/docs/models/gpt-6-luna)：支持图片、Responses 和结构化输出；标准价格为输入 0.10 USD / 百万 tokens、输出 0.50 USD / 百万 tokens；输入写进提示词缓存时是 0.125 USD / 百万 tokens（[提示词缓存说明](https://developers.openai.com/api/docs/guides/prompt-caching)，默认 30 分钟有效期；它默认写缓存，所以按这个价算，#353）。请求按模型登记表发 `reasoning.effort=none`，推理不占用 8192 的输出上限。视觉输入规则还没有列出它的分块乘数，按下面同样保守的 160,000 输入 tokens 与 8192 输出 tokens 计，上界约 0.0241 USD；就算乘数是旧的 1.62，也在这个预算内。单条 0.10 USD 的报价仍然覆盖。下面一段是换模型前的依据。

费用依据于 2026-10-17 重新核对：官方 [GPT-4.1 mini 模型页](https://developers.openai.com/api/docs/models/gpt-4.1-mini)确认 `gpt-4.1-mini-2025-04-14` 支持图片、Responses 和结构化输出；[标准价格](https://developers.openai.com/api/docs/pricing)为输入 0.40 USD / 百万 tokens、输出 1.60 USD / 百万 tokens。按[视觉输入规则](https://developers.openai.com/api/docs/guides/images-vision)，32px 分块乘数为 1.62；本地最长边 2048 的每张图最多 4096 个分块，保守计 6636 输入 tokens。六张图与 96,000 字节完整文本合计约 135,816 tokens，另留协议余量后按 160,000 输入 tokens 与 8192 输出 tokens 预算，上界约 0.0772 USD，现有单条 0.10 USD 报价仍覆盖。该推算只适用于固定模型、当前图像预处理与标准服务档位，不能套用到其他模型或新价格。请求显式使用 `service_tier=default`，不自动切换加速档位；账本按上限保守估算结算，报告另存供应商请求编号与实际 token 回执，不把估算声称为供应商账单。

每类一批最多 60 条检查。单图检查每条最多一张目标图、三张实物参考图和一张品牌 Logo；对照检查每条最多一张目标图和四张对照图；拆分前的旧检查为一张目标图、两张对照图和三张参考图。每条不超过六张；原文件每张最多 20MB、16MP，输入采用固定规则处理为最长边 2048 的 JPEG，每张编码结果最多 2MB，保留源文件哈希、派生哈希、尺寸及转换版本。完整文本输入含 Schema 最多 96KB，输出最多 8192 tokens，报告内容有额外长度限制。最大费用必须覆盖这些边界。

按类型预览整批费用后再提交。服务端重新计算对象、检查上下文与报价，原子预留成本，并使用现有费用账本按上限估算结算或释放。重复请求不重复创建调用；已完成且上下文一致的检查不会重复收费。图片不可用或调用前资格变化会释放未调用预留。未知网络结果保留费用暴露，禁止自动重新发送；已知失败后重试是一次新的显式付费意图。

## 实现与恢复

新增 `marketing_ai_qc_calls`，迁移为 `t1a2b3c4d5e6`；`zx9e0f1a2b3c` 增加可空 `kind`（`single`/`paired`，旧记录为空），策略版本分别为 `marketing-vision-qc-single-v1` 与 `marketing-vision-qc-paired-v1`，拆分前为 `marketing-vision-qc-v1`；按策略语言书写的检查（#254）为 `marketing-vision-qc-single-v2` 与 `marketing-vision-qc-paired-v2`，不新增数据库结构；包含 Workspace 复合引用与强制 RLS。API 只能创建/读取检查，Worker 更新执行结果；重复角色发布脚本保留相同权限。

`zy0f1a2b3c4d` 为调用增加可空 `error_detail`（#295）：模型输出被拒收（`qc_output_invalid`）时保存原因代码（`qc_output_not_json`、`qc_output_schema_invalid`、`qc_check_coverage_invalid`、`qc_fact_reference_invalid`、`qc_output_too_large`）、字段路径（如 `findings.0.visual_evidence`）与校验问题（如 `string_too_long`）、原始输出前 2000 个字符及完整输出的 SHA-256 与长度；只保存供应商返回的内容，从不保存请求、请求头或 Key。供应商拒绝或未返回内容时没有该记录。界面在「重新检查」按钮前列出上次失败的原因，单图结果处可展开查看片段与哈希。

当前迁移头为 `zy0f1a2b3c4d`；本次参考图不新增数据库结构。已有 `u1a2b3c4d5e6` 迁移新增 `marketing_creative_reuses` 将本产品的历史图片精确版本关联到冻结组合；只增加关联，不改写原生成模式、来源或生成意图，不继承旧审核。API `POST /marketing/rounds/{round_id}/creatives/reuse` 使用原有 If-Match 和幂等规则。跨租户、跨产品、真实/模拟混用、同版本改归属、缺少已提交文件均拒绝。关联来源、原 prompt、当前意图和图片哈希进入 AI 输入与导出清单。历史资产若已保存 committed key / storage version，读取使用该精确指针和内容校验；新生成仍兼容已有响应事件中的存储版本。

检查冻结精确图片、配方、文案、事实、对照版本、完整系统提示词、输出 Schema、模型、策略和输入哈希。AI 与人工修改记录均可回溯，过期结果不能用于确认。已审核历史素材的旧人工含义继续保留。

Worker 先读取并校验实际存储版本，再提交付费调用边界，之后才发送多模态请求。调用边界后中断的恢复只标记结果不确定，不重复发送。晚到的已知响应可以结算并保存原调用结果；不会自动批准素材。图片数据通过 Worker 直接发送到所选视觉供应商，不把客户指定 URL 交给模型抓取，不经 Next/FastAPI 中转图片字节。

接口：

- `GET /marketing/rounds/{round_id}/ai-qc/quote?kind=single|paired&strategy_language=en-US|zh-CN`：该类待检查对象、费用及等待对照的图片（`waiting`）；不带 `kind` 时为旧形状的单图报价；`strategy_language` 仅在方案没有策略语言时使用。
- `POST /marketing/rounds/{round_id}/ai-qc`：确认某类报价（`kind`，默认 `single`；`strategy_language` 同上）、排队整批检查，使用 If-Match 和幂等键。
- `POST /marketing/rounds/{round_id}/ai-qc/confirm`：集中确认，每张图需同时给出单图与对照结果，记录公共待确认项的人工依据。
- 原 `reviews` 接口支持 `ai_qc_id`（单图）、`paired_ai_qc_id`（对照）和 `override_note`，关联 AI 证据及单项调整。
- 读取轮次或工作流时带 `include_qc_kinds=true` 才返回 `paired_ai_qc`、调用 `kind` 与看板的 `single_qc_*`/`paired_qc_*` 阶段；旧 BFF 读取保持拆分前的形状。
- 带 `include_qc_evidence=true` 才返回结果的 `rendered_text`、检查项的 `rendered_text_diff`（含人工审核冻结的有效检查结果）与调用的 `error_detail`；不带时 fail / unknown 结论相同，只是不含这些字段。

### 新开头的广告草稿检查（#197）

新开头（[ADR 0018](../adr/0018-ads-before-test-setup.md)）的广告没有小轮，检查挂在广告想法项目上：迁移 `zzo197a1b2c3` 把 `marketing_ai_qc_calls.round_id` 改为可空并加 `project_id`（复合外键指向同一工作区的 `marketing_projects`），每条调用二选一；项目上的调用只能是单图检查。表原有的强制 RLS、`tenant_isolation` 策略和三种角色的整表授权不变，Worker 没有新增权限。

- 只做单图检查，策略 `marketing-ideas-qc-single-v2`（#265 之前是 v1）；对照检查留到第 2 步冻结小轮之后。
- 标题和正文以外的字（#265）：出图模型会自己往图里加字，比如仪表盘上的续航、账单上的金额、徽章，这些不是广告说的，也没有事实撑着。
  - 出图说明（`ideas-brief-v2`，草稿的 `selectors.prompt_policy`；修改和图片工具是 `ideas-feedback-brief-v2`）要求图里除了标题和正文不要别的字，只允许产品本身的品牌标记或提供的 Logo。
  - v2 检查在同一次调用里把图中其他所有文字逐条原样写进 `rendered_text.other_text`。服务端去掉重复项，也去掉标题、正文或产品名里本来就有的片段，剩下的按这张广告引用的事实检查，结果记在 `facts_supported` 上：有事实里没有的数字、价格或认证时判 `fail`（`gate_reason=extra_text_unsupported`，列进 `unsupported_claims`）；其他多出来的字没法按字面判断有没有出处，模型的 pass 改为 `unknown`（`extra_text`），要用户看过。模型自己判的 `fail` 保持原因不变。多出来的字都列在发现的 `extra_text` 上，广告卡片和下载前核对都显示。
  - 之前的草稿、修改请求和 v1 检查按各自的版本重建提示词和输入，字节不变，仍算当前的，不会为这条规则重新收费。证据门禁版本不变（`marketing-evidence-gates-v4`）：v1 和小轮的检查结果没有变化。
- 输入取自这张图的出图意图：主张想法里的组合、主张和讲法，出图时的产品理解快照（记下 `understanding_hash`）和这张广告引用的事实（`evidence_fact_ids`）。事实还没核对也照样作为依据，只有这些事实能支持图里和文案里的说法；图里的字照常逐字转写，由服务端和这张广告的文案比对。
- 结果是建议，不写质量审核记录。读广告想法时每张广告带最新一次检查（`ads[].check`），只列需要注意的发现（`fail` 或 `unknown`），通过的不列。
- 发现怎样算处理过（#198）：用户在下载前核对时接受它（“这样可以”），核对接口按“哪张广告、哪次检查、哪几条发现”记录；这张广告换了一次检查，就要重新看。没用产品照片的广告，用户确认图里的产品外观，同时算处理了“没有照片、看不出外观对不对”的那条发现（`product_fidelity` 为 `unknown`）；判为 `fail` 的外观问题仍要单独接受。重出这张、或不再留下这张，不需要记录。检查没有结果（没查、在查、失败、结果不确定）或还有没处理的发现时，这张广告是草稿，不能下载。
- 图和它的出图意图不会变，所以一张图检查成功后不再计费重查；已知失败可以按新报价再查；结果不确定的不重发。Mock 图只用 Mock 检查，真实图只用真实检查。
- 修改和追加得到的新图（#200：按意见重出、图片工具、裁剪旋转、上传后放在某个讲法下的图）都是新的图，各自要检查；报价接口把它们和别的没查过的图一样算进去。新图出来后不自动检查，由用户在画面上点“检查”并确认报价：自动检查要在新图出来之后受理，只能由 Worker 受理，而 Worker 受理付费工作的例外只限首批（费用合同 §11）。上传的图没有出图模式，按真实图检查，不用 Mock。
- 接口：`GET /marketing/ideas/{project_id}/checks/quote?execution_mode=byok|mock`（报价，列出要检查的图和不能按原样检查的图）；`POST /marketing/ideas/{project_id}/checks`（确认报价并排队，幂等）。没有 Key 时报价不可用（`credential_required`），提交返回 409 `checks_unavailable`。
- 首批流水（#193）出完图后自己受理这一批图的检查（状态 `checking`），计入用户点开始时确认的总价；由 Worker 受理是 #197 上维护者的决定，范围写在[费用合同 §11](../architecture/subscription-entitlement-usage-cost-ownership.md#11-spend-guardrail)。检查进行中图已经在广告想法页上；检查失败、超出总价或结果不确定时首批停下，`resume` 只重查没查成的图。

图片输入和结构化输出协议依据 [OpenAI Images and vision](https://developers.openai.com/api/docs/guides/images-vision)、[OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)、[Gemini generateContent](https://ai.google.dev/api/generate-content)。部署方仍须核实所配置模型与账户支持情况。

## 验证

自动化测试覆盖实际图片读取和转换、两家多模态请求负载、付费预留/结算/释放、幂等、租户隔离、超时/崩溃恢复、报告校验、失败保留、无自动批准、集中确认、单项调整留痕及接入原有导出。自动化测试中的外部图片/视觉适配器使用受控返回；真实调用单独验收。

实际页面浏览器检查覆盖批量费用确认、通过项收起、共同确认、单项调整原因、导出就绪，以及桌面与手机无溢出。此前前端全量 66 套测试、492 项通过、38 项跳过；类型、lint、生产构建、OpenAPI 一致性和 SQLite 升降级/模型漂移检查通过。本次追加真实凭据与素材检查见下。PostgreSQL 专项因缺测试配置跳过，新版 S3 与真实登录跨服务环境尚未实测。

### 本次真实验收

2026-10-16 用一位真实客户产品的两张 BYOK 生成图做了真实 QC 验收：直接读取私有存储原件并验证原始哈希，线上业务记录保持原样；在 Worker 私有临时目录建立新版隔离副本，使用原有凭据、精确图片副本及原生成资料运行原生 HTTP 接口与真实 QC Worker。线上当时仅有 `controlled_mock` 权益，隔离副本按用户明确授权临时限定检查次数、预算和有效期；没有调整线上套餐、权限或签发虚构的线上权益。

用户明确同意把原图、对应广告文案和产品资料发送到 OpenAI 后，两个调用均成功，保留供应商请求编号与用量，未重发检查。内部成本账本按每次上限估算结算，未结算暴露为零。

两张的初始有效结果均保留产品外观待确认；第一张另有事实依据待确认。第二张认证/参数原被模型判通过，但其引用只有产品名称，新增确定性门禁将该项也转为待确认，原始输出未改写。用户随后明确确认外观、接口/连接情境与认证/参数依据后，调用原生审核接口写入两条 `ai_assisted_human_review`，保留 AI 原判、有效证据门禁、人工调整与确认原话。目前未产生实际投放数据或投放有效结论。

原生导出任务成功，两个 QC 任务与一个导出任务均为 succeeded，付费调用仍为两次。通过原生下载意图获取签名链接，传输结果与已提交 ZIP 完全一致；ZIP CRC、两张原图哈希、广告命名/文案与 entry 对应、人工确认留痕均通过，数据回传模板只有表头，没有伪造投放行。包内包含两张 PNG、`ads.csv`、`manifest.json`、`daily-metrics-template.csv` 和 `README.txt`。

此验收不等同于新版线上发布、真实登录/BFF、生产 QC 队列消费或新版 S3 写入验收。客户原图、供应商用量与费用、审核回执、人工确认原话和导出包等真实验收记录在私有仓库，不在本仓库。

本轮反馈再生成与重新检查/审核的完整跨服务受控验收见 [改版验收记录](ai-marketing-testing-acceptance.md)。
