# 接入出图平台 · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mage、Krea、Leonardo、Lovart 各自作为一个出图供应商接进营销和新开头的出图路径，用客户自己的 Key；首批用谁出图可以选。

**Architecture:** 这些平台都是先提交、过一会儿才出图，所以先在主出图路径（`app/generation/paid_execution.py`）里加一段共用办法：平台受理后立刻把请求号记成一条事件，没等到结果就把任务推迟、之后凭请求号接着查，绝不再提交。每个平台只写自己的收发格式（`app/providers/<平台>.py`），实现同一个“提交 / 查结果”接口。不加开关：一个平台只有在工作区绑定了 Key、并且部署里配了价格时才可选。

**Tech Stack:** FastAPI、SQLAlchemy、后台 Worker（`app/platform/jobs.py`）、httpx；Next.js pages router、SWR、next-i18next、Jest。

**Spec:** [`docs/superpowers/specs/2026-12-18-image-platform-suppliers-design.md`](../specs/2026-12-18-image-platform-suppliers-design.md)

**这份计划怎么用：** 拆成 8 块。一块对应一个 GitHub Issue、一个分支、一个 PR，按顺序做，不并行（它们改同一批清单）。本文给出全部分块、块与块之间的接口，以及 P0–P3 和 P5 的逐步计划（P2 一节在 #365 开工时按官方页面的核对结果重写过，P3 一节在 #366 开工时写，P5 一节在 #368 开工时写）；P4、P6 和 Z 在开工时再写逐步计划，写的时候以本文“各块说明”和 P1 定下的接口为准。设计 §7 的第 1 步在这里是 P1 加 P2 两块：共用办法单独一块，可以不依赖任何真实平台先合并。

## Global Constraints

- 一个 Issue 一个分支 `claude/issue-<编号>-<slug>`，一个 PR。
- 公开仓库只用 Acme Charge、Brightvolt、Northpeak、Kestrel Power 和 `*.example`。真实调用的记录只放本地 `data/measurements/<平台>/`；平台条款的核对记录不进这个仓库。
- 只接主出图路径（配方快照里有 `selection` 的那条）。`app/generation/capabilities.py` 的 `PLATFORM_ADAPTER_REGISTRY`、`worker_runtime._byok_adapters`、`app/generation/pricing.py` 都不改；另一条路径上选不到新平台。
- 现有三个供应商（OpenAI、Gemini、Seedream）和示例模式的行为不变，包括“任务重新领取时，没有请求号的进行中条目记为不确定”。
- **绝不再提交。** 对同一个条目，`submit` 返回过、或者抛出过 `may_have_dispatched` 之后，任何代码路径都不能再调用 `submit`。Mage 带幂等键，但不靠它重发。
- 付费调用只由 API 受理；不给 Worker 加数据库写权限。P1 只多写一种供应商调用事件，Worker 今天已经能写，`tests/test_postgres_runtime_wiring.py` 要继续通过。
- 最高费用来自 `MARKETAI_GENERATION_MAX_COSTS_JSON[供应商][模型][尺寸]`，单位美元。价格不写进代码。生产环境在某个平台过完设计 §5.14 的三道门槛之前不配它的价格。
- 现有接口的返回不加字段；请求里的供应商名可以多出新值。
- Key 和签名不进日志、事件和 `handle`。`handle` 只放查结果需要的、不保密的东西。
- 两套文案（`web/locales/zh-CN`、`web/locales/en`），键一一对应。用语：在等平台出图、没有发出、不确定、可以重出、估计。
- 每个按工作区存取的数据，都有“另一个工作区读不到、用不了”的负向测试；绑定和更换 Key 有“Member 做不了”的权限测试。
- 真实调用只在维护者在聊天里明确同意以后做，用维护者自己在设置页或终端里填的 Key；计划、脚本和代理都不替他填。
- P1 有一个迁移：供应商调用事件的类型在数据库里是一张固定名单（`ck_provider_attempt_event_type`），加 `provider_accepted` 要放宽它，文件是 `zzzb364a1b2c3_provider_accepted_event.py`（只放宽，旧版本照常运行；有这种事件时拒绝降级）。任务行不用改。P2 不需要迁移（数据库里没有哪条约束列出供应商的名字）。以后需要时：文件名 `zzz` + 下一个字母 + Issue 编号 + `a1b2c3`，下一个字母是 `c`，开工时先确认。
- Meta 写入保持关闭；`META_WRITE_ACCESS_TOKEN` 保持为空。
- 每块合并前跑 `make verify`；动了 `web/` 的块再跑 `npm run verify`。

## Review Focus

设计没有逐条写、但用户最可能撞上的五种情况。每条的测试写在所属任务里。

1. **平台已经受理，但请求号还没存下，Worker 就没了。** 没有请求号就没法查，应记为不确定、不再提交。测试在 Task 1.3。
2. **等结果期间 Owner 换了或撤销了这个平台的 Key。** 这张图可能已经扣费，不能记成“没有发出”并释放预留；应继续等到总时限，然后记为不确定。测试在 Task 1.3。
3. **同一张图的任务被两个 Worker 先后领到**（租约过期重排，原进程其实还活着）。两边都查到了图，只能存下一个素材版本，只结算一次。测试在 Task 1.3。
4. **等结果期间用户取消了这批图。** 平台那边可能照样出图并扣费，预留不能当作没花钱释放。测试在 Task 1.4。
5. **平台说完成了，但图片链接下载失败**（断网、链接暂时不可用）。这不是失败，应当下次接着取。测试在 Task 2.2。

## 分块总表

总览 Issue：#362。

| 块 | Issue | 内容 | 依赖 | 设计 |
| --- | --- | --- | --- | --- |
| P0 | #363 | 设计、计划入库；`CLAUDE.md` 加一条路由 | 无 | 全文 |
| P1 | #364 | 后端：提交后等结果的共用办法（用假平台测试，不碰真实平台） | P0 | §4.3、§5.4、§5.8 |
| P2 | #365 | Mage 供应商：官方页面核对、收发格式、登记、画布、`@` 检查、Key 检查、设置页、上线门槛 | P1 | §3.2、§5.2–§5.8、§5.10、§5.14 |
| P3 | #366 | 首批用谁出图可以选；梯子测试的新图跟首批 | P2 | §5.9 |
| P4 | #367 | Lovart 供应商；费用例外的 ADR 和费用契约修订 | P3 | §4.4、§5.6–§5.8、§5.10 |
| P5 | #368 | Krea 供应商 | P3（P4 搁置中；只依赖 P1 的接口，排在后面是为了不并行） | §3.2、§5.8 |
| P6 | #369 | Leonardo 供应商 | P5（同上） | §3.2、§5.8 |
| Z | #370 | 上线清单、进度、回滚写进 `docs/product/ai-marketing-production-release.md` | 各平台块 | §5.14 |

里程碑：

- **M1（P2 合并并部署后）**：绑定 Mage 的 Key、生产环境配好价格以后，可以在出图设置里用 Mage 追加、重出、按意见重出一张图。
- **M2（P3）**：可以用 Mage 完整跑一遍首批。
- **M3（P4）**：可以用 Lovart 完整跑一遍首批。
- **M4（P6）**：四个平台都可选。

## 跨块的共同决定

**D1 “在等平台出图”不加新状态。** 条目状态仍是 `running`，区别在于它最新一次调用上有一条 `provider_accepted` 事件、之后没有 `response_received` 或 `failure_classified`。页面和首批今天对 `running` 的处理（显示进行中、不停）直接适用。

**D2 平台接口（P1 定义，P2、P4、P5、P6 实现）。** `app/providers/deferred.py`：

```python
@dataclass(frozen=True)
class SubmittedCall:
    request_id: str                 # 平台给的请求号，非空
    handle: dict                    # 可序列化、不含秘密：collect 需要的东西
    metadata: dict                  # 至少含 reference_delivery_metadata(...) 的两项
    idempotency_key_accepted: bool = False

@dataclass(frozen=True)
class CollectPending:
    retry_after: float              # 平台建议多少秒后再查

@dataclass(frozen=True)
class CollectFinished:
    output_bytes: bytes
    reported: dict                  # 见 D4

@dataclass(frozen=True)
class CollectFailed:
    code: str                       # 例如 "mage_failed"
    said: str                       # 平台自己的话，最多 300 字，只作证据
    charge: Literal["none", "reported", "unknown"]
    reported: dict                  # 见 D4

class DeferredImageProvider(ImageProvider):
    deferred: bool = True
    single_wait_seconds: float      # 一次任务最多等多久
    total_wait_seconds: float       # 受理后总共等多久；超过就不确定
    async def submit(self, request: ProviderCallRequest) -> SubmittedCall: ...
    async def collect(self, handle: dict, credential: memoryview | None) -> CollectPending | CollectFinished | CollectFailed: ...
```

- `submit` 失败时抛 `ProviderDispatchError`：明确没受理是 `not_dispatched`，其余是 `may_have_dispatched`。
- `collect` 遇到网络问题、平台 5xx、图片下载失败时抛 `ProviderDispatchError`；主路径把它当成“这次没查到，下次再查”，不改条目状态。只有平台明确回答了才返回 `CollectFinished` 或 `CollectFailed`。
- `DeferredImageProvider.execute` 不实现（抛 `NotImplementedError`）；主路径看 `getattr(provider, "deferred", False)` 走哪条。

**D3 请求号存在哪里。** 一条事件 `provider_accepted`，payload 是 `{"request_id", "handle", "metadata", "idempotency_key_accepted", "accepted_at"}`，事件的 `request_id` 字段也填。任务行不用改：`selection` 配方的出图任务入队时已经标成“租约过期后可以安全回队”（`app/platform/job_policy.py` 里 `generation.run_item` 的 `requeue_when_fenced`），因为处理函数总是先查已提交的条目状态；回队后有请求号就接着查，没有就照旧记为不确定。

**D4 `reported` 的形状和可观测。** `{"model": str | None, "outputs": int, "charge": {"unit": str, "amount": str, "usd": str | None} | None}`。有 `charge` 时主路径追加一条 `usage_reported` 事件，payload 是 `{"usage": reported["charge"]}`。`usd` 大于这次预留的 `maximum_provider_amount` 时发一条运维告警：`ops_alerts.emit(Severity.WARNING, AlertCategory.BUDGET, "generation charge above maximum", workspace_id=..., job_id=..., details={"provider", "model", "run_item_id", "reported_usd", "maximum_usd"})`。`response_received` 和平台失败的 `failure_classified` 的 payload 都多一项 `waited_seconds`（从受理到有结果）。每个平台的成功、失败、不确定数量和等待时长从这些事件里数，不另建表。

**D5 终局失败的结算（和设计 §5.8 的一处差别）。** `charge="none"` 或 `reported` 且金额为零：释放预留。`charge="unknown"`：按上限结算（估计）。`reported` 且金额不为零：**这一版也按上限结算**，同时把平台报告的数记进 `usage_reported`。主路径今天只会“按上限结算”或“释放”；“按报告的数结算”要等 gpt-image-2 迁移那件事把它做出来，届时平台供应商一起改用。设计写的是“按它报告的数”，这里是暂时的近似，偏保守（多记不少记）。

**D6 没等到结果怎么办。** `execute_run_item` 抛 `StillWaiting(retry_after)`；Worker 的处理函数在通用的 `except Exception` 之前接住它，调用已有的 `jobs.defer(context, job_id, owner, code="waiting_on_provider", detail=..., delay_seconds=retry_after)`。`defer` 不消耗重试次数。

**D7 新的错误码。** 条目的 `error_summary` 多一种开头：`provider_reported_failure`（平台受理后回答失败，可以重出）。`web/lib/i18n/domain-errors.ts` 和两套文案在 P1 里加。

**D8 平台的计价单位只在前端显示。** `web/lib/ideas/platform-units.ts` 里一张静态表（文件名里不能有 billing：`web/__tests__/fork/disabled-capabilities.spec.ts` 不让源码路径带这个词）（P2 加 `mage: { unit: 'gems', perUsdDigits: 3 }`，即 1 美元 = 1000 点，按小数位换算、不做浮点乘法），预览用它把美元上限换算成点数显示。接口不加字段。

## 各块说明（P4 起开工时再写逐步计划；P3 的逐步计划在文末）

### P3 首批用谁出图可以选；梯子测试的新图跟首批

- `first_batch.image_choice(mode)` 改为接受这次选择；开始首批的命令多两个可选字段 `image_provider`、`image_model`，缺省是今天的 OpenAI 默认模型。选择存进批次的 `progress_json["image"]`（今天已经存在这里），继续时读它，不换。
- 所选的没有 Key、不在供应商目录里可用（`selection.provider_catalog` 的 `available`）或没有价格：拒绝开始，错误码说明缺什么。
- `ladder_generation.py` 的报价和 `web/hooks/tests/useLadderMake.ts` 的准备，改为读这个项目首批的 `progress_json["image"]`；那个供应商不再可选时沿用现有回退（`first_batch.py` 里 `_offered` 那一行），不改。
- 前端：确认总价那一步多一个“用谁出图”的选择，列出目录里可用的供应商和模型，记住这个工作区上一次的选择（照 `useImageSettings.ts` 的做法存在浏览器里）；总价随选择重算。
- Mage 首批里说明带 `@` 的图：P2 已经让它在出图那一步记为“没有发出”；P3 的测试要证明这样一张图不会让整批停住。
- P2 没有给 Mage 提交时的拒绝原因配页面文案（`mage_handle_in_prompt`、`mage_payment_required`、`mage_upload_failed`、`mage_<状态码>`，以及余额不足的 `quota_exhausted` 现在的说法只提 OpenAI）：P2 里没有页面显示它们。首批停下时按原因说话的那张表（`ReadingPage.tsx` 的 `STEP_FAILED_WHY`、`domain-errors.ts` 的 `provider_http_error` 一族）在 P3 一起补，并按供应商说话。
- 验收：设计 §9 的“首批”和“梯子”两条。

### P4 Lovart

- 先写 ADR（下一个可用编号）和 `docs/architecture/subscription-entitlement-usage-cost-ownership.md` 的修订：Lovart 不提供事先报价，按部署配置的估计上限预留和结算，页面标明是估计。
- 收发格式（`app/providers/lovart.py`）：`https://lgw.lovart.ai/v1/openapi`；每个请求用 AK、SK 做 HMAC-SHA256 签名；先 `/file/upload` 上传参考图，再 `POST /chat`（`prompt`、`project_id`、`attachments`、`tool_config`）；`handle` 是 `{"thread_id", "project_id"}`；查结果用 `/chat/status` 和 `/chat/result`。
- **任何代码路径都不调用 `/chat/confirm`。** 结果里出现 `pending_confirmation`：`CollectFailed(code="lovart_confirmation_required", charge="none")`。完成但没有图：`CollectFailed(code="lovart_no_image", charge="unknown")`，`said` 放平台回的话。多张图取第一张，`reported["outputs"]` 记总数。
- 凭据是 AK 和 SK 两段：存成一份凭据（一个 JSON 字符串），设置页两个输入框。
- 说明后面加的固定一段、每张图新开会话、每个广告想法项目对应一个 Lovart 项目（设计 §5.6）；项目号存在哪里由实现者定，需要表就按 Global Constraints 的迁移规则加，并带 RLS 和负向测试。
- 受理时查一次账号模式（`/mode/query`），记进 `metadata`；不调用 `/mode/set`。
- 前端：预览显示“估计”和“实际以你的 Lovart 账号为准”；广告上显示“Lovart（未报告模型）”。
- 验收：设计 §9 的 Lovart 一条，加上“全仓库搜不到对 `/chat/confirm` 的调用”的测试。

### P5 Krea、P6 Leonardo

- 各自一个 `app/providers/<平台>.py`，实现 D2；登记的地方和 P2 的 Task 2.3 相同。
- Krea：每个模型一个提交地址，`job_id` 作请求号，`GET /jobs/{job_id}` 查；参考图先上传再引用（第一版写的是随请求送，#368 核对后改）；不报扣费，成功按上限结算，失败 `charge="none"`（文档写明失败不收费，还没有用账单核对）；价格按“带满参考图”配置。逐步计划在文末“P5：Krea 供应商”。
- Leonardo：参考图先上传拿到图片 id；`generationId` 作请求号；响应里的 `cost` 进 `reported["charge"]`。
- 每块的第一个任务都是“真实调用核对”，和 Task 2.1 同一个做法。

### Z 收尾

- `docs/product/ai-marketing-production-release.md` 加“出图平台”一节：每个平台三道门槛的状态、生产环境要配的价格键、回滚办法（把该平台的价格从 `MARKETAI_GENERATION_MAX_COSTS_JSON` 里拿掉，它就不可选；已经在等的图照常取回）。

---

## P0：设计、计划入库

### Task 0.1：文档入库和路由

**Files:**
- Add: `docs/superpowers/specs/2026-12-18-image-platform-suppliers-design.md`（已写好，未提交）
- Add: `docs/superpowers/plans/2026-12-18-image-platform-suppliers.md`（本文）
- Modify: `CLAUDE.md`（“Contract routing”加一条）

- [ ] **Step 1：把设计的状态改成“已批准（2026-12-18）”。**
- [ ] **Step 2：在 `CLAUDE.md` 的 Contract routing 末尾加一条**，英文，照其他条目的写法：出图平台（Mage、Krea、Leonardo、Lovart 作为用客户自己 Key 的出图供应商；提交后等结果；首批用谁出图）→ 设计文档、本计划、map Issue 的链接。
- [ ] **Step 3：跑 `make verify`**，预期通过（只动了文档）。
- [ ] **Step 4：提交。** 只提交这两份文档和 `CLAUDE.md`；工作区里其他未提交的草稿不在这次提交里。

---

## P1：后端：提交后等结果的共用办法

用测试里的假平台驱动，不调用任何真实平台，不登记任何新供应商。合并后线上行为不变。

已随 #373 合并。实际落地和最初的计划有四处不一样，下文已经改成实际的样子：事件类型在数据库里是一张固定名单，所以有一个迁移（见 Global Constraints）；出图任务入队时已经可以安全回队，受理时不用再标（D3）；过了总时限先再查最后一次，还没有结果才记为不确定；推迟任务的时间不超过离总时限还剩的时间。

测试都放 `tests/test_deferred_image_call.py`，搭法照 `tests/test_generation_selection.py`（`LibraryFixtures`，`execute_run_item(self.context, job_id, item_id, self.blobs, adapter=adapter)`）。假平台是测试文件里的一个 `DeferredImageProvider` 子类 `FakePlatform`，记录 `submit` 被调用的次数，`collect` 按预先排好的一串结果依次返回。

### Task 1.1：平台接口

**Files:**
- Create: `app/providers/deferred.py`
- Test: `tests/test_deferred_image_call.py`

**Interfaces:**
- Produces: D2 的全部类型。

- [ ] **Step 1：写失败的测试** `test_deferred_provider_has_no_single_call_entry`：`FakePlatform().deferred is True`；`asyncio.run(FakePlatform().execute(request))` 抛 `NotImplementedError`。
- [ ] **Step 2：跑** `pytest tests/test_deferred_image_call.py -v`，预期因为模块不存在而失败。
- [ ] **Step 3：照 D2 写 `app/providers/deferred.py`。** `DeferredImageProvider` 继承 `app.providers.base.ImageProvider`。
- [ ] **Step 4：再跑，预期通过。提交。**

### Task 1.2：提交、记下请求号、等到结果

**Files:**
- Create: `app/generation/deferred_call.py`
- Modify: `app/generation/paid_execution.py`（`execute_run_item`）
- Test: `tests/test_deferred_image_call.py`

**Interfaces:**
- Consumes: D2。
- Produces（`app/generation/deferred_call.py`）：

```python
ACCEPTED_EVENT = "provider_accepted"

class StillWaiting(Exception):
    def __init__(self, retry_after: float): ...

def record_acceptance(session, ctx, *, attempt_id: str, submitted: SubmittedCall) -> None
async def wait_for(provider, handle: dict, credential, *, seconds: float,
                   sleep=asyncio.sleep, clock=time.monotonic) -> CollectFinished | CollectFailed
def as_result(request_id: str, metadata: dict, accepted: bool, finished: CollectFinished) -> ProviderCallResult
```

- [ ] **Step 1：写失败的测试。**

```python
def test_accepted_call_is_recorded_before_waiting_and_finishes_as_usual(self):
    platform = FakePlatform(collect=[CollectPending(0), CollectFinished(PNG_4x5, REPORTED)])
    job_id, item_id = self._queued_item(provider="fake")
    asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs, adapter=platform))
    assert platform.submits == 1
    assert self._item(item_id).state == "succeeded"
    events = self._attempt_events(item_id)
    assert [e.event_type for e in events] == ["dispatch_started", "provider_accepted", "usage_reported", "response_received"]
    accepted = events[1]
    assert accepted.request_id == "req-1"
    assert accepted.payload_json["handle"] == {"status": "/requests/req-1"}
    assert self._job(job_id).safe_to_retry_after_crash is True
    assert events[3].payload_json["provider_request_id"] == "req-1"

def test_refused_submit_is_not_dispatched_and_releases(self):
    platform = FakePlatform(submit_error=ProviderDispatchError(dispatch_certainty="not_dispatched", message="fake_402"))
    ...
    assert self._item(item_id).state == "failed"
    assert self._reservation(item_id).state == "released"
    assert "provider_accepted" not in self._event_types(item_id)

def test_lost_submit_answer_is_uncertain_and_never_sent_again(self):
    platform = FakePlatform(submit_error=ProviderDispatchError(dispatch_certainty="may_have_dispatched", message="timeout"))
    ... run twice ...
    assert platform.submits == 1
    assert self._item(item_id).state == "uncertain"
```

`REPORTED = {"model": "fake-1", "outputs": 1, "charge": {"unit": "credits", "amount": "9", "usd": "0.009"}}`。预留的状态值是仓库现有的四个：`reserved`、`settled`、`released`、`uncertain`（`paid_execution._settle`）。第一条测试再加一句：`events[3].payload_json["waited_seconds"] >= 0`。

- [ ] **Step 2：跑，预期失败**（`execute_run_item` 会去调 `execute`，抛 `NotImplementedError`）。
- [ ] **Step 3：实现。**
  - `record_acceptance`：按 D3 追加事件。不改任务行。
  - `wait_for`：循环调 `provider.collect`；`CollectPending` 就睡 `retry_after`（至少 1 秒）；`ProviderDispatchError` 当作 `CollectPending(2)`；用 `clock` 量到 `seconds` 仍未有结果，抛 `StillWaiting(最后一次的 retry_after)`。
  - `execute_run_item`：在今天调 `provider.execute(...)` 的地方分叉。平台是 `deferred` 时：`submitted = await provider.submit(request)`；开一个 `tenant_session` 调 `record_acceptance` 并提交；然后 `outcome = await wait_for(provider, submitted.handle, credential, seconds=provider.single_wait_seconds)`。`CollectFinished` 时用 `as_result(...)` 得到 `result`，有 `reported["charge"]` 就追加 `usage_reported`，之后完全走现有的成功路径。`submit` 抛的错走现有的 `except` 路径，不改它。
  - `CollectFailed` 和 `StillWaiting` 在 Task 1.3、1.4 处理；这一步先让它们原样抛出。
- [ ] **Step 4：跑，预期三条通过。再跑** `pytest tests/test_generation_selection.py tests/test_image_provider_faults.py -q`，预期和改动前一样全过。
- [ ] **Step 5：提交。**

### Task 1.3：没等到就推迟，之后接着查

**Files:**
- Modify: `app/generation/deferred_call.py`、`app/generation/paid_execution.py`（`_prepare`、`execute_run_item`）、`app/worker_runtime.py`（约 975–984 行，`selected_recipe` 分支）
- Test: `tests/test_deferred_image_call.py`

**Interfaces:**
- Produces：

```python
@dataclass(frozen=True)
class AcceptedCall:
    attempt_id: str
    reservation_id: str
    request_id: str
    handle: dict
    metadata: dict
    idempotency_key_accepted: bool
    accepted_at: datetime

def accepted_call(session, ctx, item_id: str) -> AcceptedCall | None
```

`accepted_call` 返回这个条目最新一次调用上“有 `provider_accepted`、其后没有 `response_received` 和 `failure_classified`”的那一条；没有就是 `None`。

- [ ] **Step 1：写失败的测试。**

```python
def test_job_that_ran_out_of_time_resumes_by_request_id_without_a_second_submit(self):
    platform = FakePlatform(single_wait_seconds=0, collect=[CollectPending(5), CollectFinished(PNG_4x5, REPORTED)])
    job_id, item_id = self._queued_item(provider="fake")
    with pytest.raises(StillWaiting) as waiting:
        asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs, adapter=platform))
    assert waiting.value.retry_after == 5
    assert self._item(item_id).state == "running"
    assert self._reservation(item_id).state == "reserved"
    asyncio.run(execute_run_item(self.context, job_id, item_id, self.blobs, adapter=platform))   # 第二次领取
    assert platform.submits == 1
    assert platform.collected_handles == [{"status": "/requests/req-1"}] * 2
    assert self._item(item_id).state == "succeeded"
    assert len(self._attempts(item_id)) == 1          # 没有新开一次调用

def test_running_item_without_a_request_id_is_uncertain_as_before(self):          # Review Focus 1
    ... 把条目置为 running、调用上只有 dispatch_started ...
    asyncio.run(execute_run_item(...))
    assert platform.submits == 0 and self._item(item_id).state == "uncertain"

def test_past_the_total_wait_one_last_lookup_decides(self):
    ... 受理事件的 accepted_at 早于 total_wait_seconds ...
    # 过了总时限先再查最后一次（不等待）：有结果照常收下；还没有结果、或 Key 打不开，才记为不确定
    assert self._item(item_id).state == "uncertain" and platform.collects == 1

def test_key_removed_while_waiting_keeps_waiting_and_never_releases(self):       # Review Focus 2
    ... 受理后撤销这个工作区对 "fake" 的绑定 ...
    with pytest.raises(StillWaiting): asyncio.run(execute_run_item(...))
    assert self._item(item_id).state == "running"
    assert self._reservation(item_id).state == "reserved"

def test_two_resumes_store_one_version_and_settle_once(self):                      # Review Focus 3
    ... 同一个已受理的条目连续执行两次，collect 两次都返回 CollectFinished ...
    assert len(self._versions(item_id)) == 1
    assert len(self._settlements(item_id)) == 1

def test_another_workspace_cannot_resume_the_item(self):
    ... 用另一个工作区的 context 执行 ...   # 预期和现有的跨工作区测试同样的拒绝

def test_worker_defers_a_waiting_job(self):
    ... 驱动 worker_runtime 的处理函数 ...
    assert self._job(job_id).state == "retry_wait"
    assert self._job(job_id).error_code == "waiting_on_provider"
    assert self._job(job_id).attempt == attempt_before
```

- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。**
  - `_prepare` 里 `item.state == "running"` 的分支最前面：`accepted = accepted_call(session, ctx, item.id)`。有、并且 `get_provider(recipe["provider"])`（或传进来的 `adapter`）是 `deferred`：
    - `utcnow() - accepted.accepted_at > total_wait_seconds`：再查最后一次，不等待；有结果照常收下，还没有结果才走原来的“记为不确定”（设计 §5.4 第 4 步）。
    - 否则返回 `{"resume": accepted, "attempt_id": accepted.attempt_id, "reservation_id": accepted.reservation_id, "run_id": run.id, "recipe": recipe, "credential_scope": ..., "prompt": None}`，不新开调用、不改条目状态。凭据打不开时 `credential_scope` 给一个产出 `None` 的上下文，不抛错、不改状态。
    - `_prepare` 需要知道平台对象：给它加一个仅限关键字的参数 `provider=None`，`execute_run_item` 传进来。
  - `execute_run_item`：`prepared.get("resume")` 存在时跳过 `submit` 和 `record_acceptance`，直接 `wait_for(provider, resume.handle, credential, ...)`；凭据是 `None` 时不调 `collect`，直接抛 `StillWaiting(60)`。成功时用 `resume` 里的 `request_id`、`metadata`、`idempotency_key_accepted` 组 `result`。
  - `StillWaiting` 不进 `execute_run_item` 里通用的 `except Exception`（那里会把条目记成不确定）。
  - `worker_runtime.py`：在 `except Exception` 之前加 `except StillWaiting as waiting: jobs.defer(job.context, job.id, self.owner, code="waiting_on_provider", detail="在等平台出图", delay_seconds=waiting.retry_after)`。推迟的时间不超过离总时限还剩的时间（至少 1 秒），任务在总时限到点时醒来，而不是之后很久。
  - 两次接着查只存一个版本：条目状态变更本来就是带版本号的比较后写入（`_transition_item`）。后到的那次写入失败时，丢弃它那份图、不结算、任务正常结束。
- [ ] **Step 4：跑，预期全过；`tests/test_postgres_runtime_wiring.py` 也过。**
- [ ] **Step 5：提交。**

### Task 1.4：平台回答失败是终局失败；取消

**Files:**
- Modify: `app/generation/paid_execution.py`、`web/lib/i18n/domain-errors.ts`、`web/locales/zh-CN/ideas.json`、`web/locales/en/ideas.json`
- Test: `tests/test_deferred_image_call.py`、`web` 里 `domain-errors` 现有的测试文件

- [ ] **Step 1：写失败的测试。**

```python
NO_CHARGE = {"model": None, "outputs": 0, "charge": None}
ZERO_CHARGE = {"model": "fake-1", "outputs": 0, "charge": {"unit": "credits", "amount": "0", "usd": "0"}}

@pytest.mark.parametrize("charge,reported,reservation_state", [
    ("none", NO_CHARGE, "released"),
    ("reported", ZERO_CHARGE, "released"),
    ("reported", REPORTED, "settled"),      # 账本里是一条 estimated_settlement，金额是上限（D5）
    ("unknown", NO_CHARGE, "settled"),
])
def test_platform_failure_after_acceptance_is_terminal(self, charge, reported, reservation_state):
    platform = FakePlatform(collect=[CollectFailed("fake_moderation", "blocked", charge, reported)])
    ...
    item = self._item(item_id)
    assert item.state == "failed"
    assert item.error_summary.startswith("provider_reported_failure: fake_moderation")
    assert self._reservation(item_id).state == reservation_state
    classified = self._last_event(item_id, "failure_classified")
    assert classified.payload_json["classification"] == "terminal"
    assert classified.payload_json["provider"]["said"] == "blocked"

def test_reported_charge_above_the_maximum_raises_an_alert(self):
    ... 成功，reported["charge"]["usd"] 大于这次预留的上限；用 mock.patch 接住 app.platform.ops_alerts.emit ...
    (severity, category, summary), kwargs = emit.call_args
    assert category is AlertCategory.BUDGET and summary == "generation charge above maximum"
    assert kwargs["details"]["run_item_id"] == item_id
    assert self._item(item_id).state == "succeeded"      # 告警不改变这张图的结果

def test_cancelling_while_waiting_does_not_release_the_reservation(self):          # Review Focus 4
    ... 受理后取消这次运行（用现有的取消命令）...
    assert self._reservation(item_id).state != "released"
```

- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** `CollectFailed` 时：追加 `failure_classified`（`classification="terminal"`，`code="provider_reported_failure"`，`provider={"code", "said"}`）；有 `reported["charge"]` 追加 `usage_reported`；条目置 `failed`，`error_summary=f"provider_reported_failure: {code}"`；按 D5 结算；`record_provider_call`（调用确实发生了）；`_sync_operation`。告警按 D4。取消那条：先读现有取消路径对 `running` 条目的处理，它今天如果已经不释放，就只留测试；如果会释放，改成对“已受理”的条目不释放、记为不确定。
- [ ] **Step 4：前端。** `domain-errors.ts` 加 `provider_reported_failure` 的映射；两套 `ideas.json` 加对应文案（中文：“平台没有出这张图。可以重出，或换一个供应商。”），键一一对应。
- [ ] **Step 5：跑后端和前端的相关测试，预期通过。提交。**

### Task 1.5：首批不因为等待而停；不确定的提示写对平台

**Files:**
- Modify: `web/locales/zh-CN/ideas.json`、`web/locales/en/ideas.json`（`stop-uncertain-images-body`），以及渲染它的组件
- Test: `tests/test_marketing_first_batch.py`、渲染那条提示的组件的现有测试

- [ ] **Step 1：写失败的测试。**
  - `tests/test_marketing_first_batch.py`：`test_batch_keeps_running_while_an_image_waits_on_its_platform`：首批里一张图处在“`running` 且有 `provider_accepted`”时，批次状态不是 `needs_attention`，没有继续的提示；这张图之后取回，批次照常往下走。
  - 同一个文件：`test_batch_goes_on_after_a_platform_reported_failure`：一张图以 `provider_reported_failure` 失败时，批次对它的处理和今天对 `provider_rejected` 的失败图完全一样（不因为“不确定”停住），其余的图照常检查。
  - 前端：`stop-uncertain-images-body` 接受参数 `provider`；传 `Mage` 时文案里出现 `Mage`，不出现 `OpenAI`。
- [ ] **Step 2：跑。** 第一条如果直接通过（按 D1 应该如此），保留它作为回归测试；第二条预期失败。
- [ ] **Step 3：实现。** 文案改成带 `{{provider}}`；组件从这张图的供应商读名字（已有的供应商标签），读不到时用“出图平台”。
- [ ] **Step 4：跑，预期通过。`make verify`、`npm run verify`。提交。**

---

## P2：Mage 供应商

这一节在 #365 开工时（2026-12-19）按官方页面的核对结果和 #364 的交接重写过。原来的 Task 2.1 要做的真实调用现在做不了（账号要先付款，见下），改成上线前的门槛；其余任务据此调整并重新编号。

**这一块合并以后线上行为不变**：生产环境不配 Mage 的价格，它就不可选（Task 2.8）。总审查时补实的两条：没有任何模型配了价格的出图平台不进供应商名单（`selection.provider_catalog`，只对“先受理后出图”的平台，OpenAI、Gemini、Seedream 的名单不变）；设置页只在部署配了 Mage 的价格、或者工作区还有没作废的 Mage Key（可以更换、移除）时才显示 Mage 区块。这样没配价格的部署上，页面不会向客户要 Mage 的 Key。（保存 Key 的接口本身不看价格：直接调接口保存 Mage 的 Key 仍然会向 Mage 查一次账户。）

### 这一块的共同决定

**M1 上架三个模型**，都是 1K、2K 两档，都用 `image` 和 `additional_images` 两个字段送参考图：

| 我们的模型 id（就是 Mage 的 `model_id`） | 提交地址里的那一段 | 每一档固定送的参数 |
| --- | --- | --- |
| `mango-v4`（默认） | `mango` | `{"resolution": "1K"}`、`{"resolution": "2K"}` |
| `nano-banana-v3` | `nano_banana_v2` | 同上，另加 `"web_search": false, "image_search": false`（打开各加 20 Gem） |
| `seedream-5.5` | `seedream` | 同第一行 |

三个都收得下我们的参考图（产品照最多 3 张、Logo 1 张，按意见重出时再加 1 张广告图；它们的上限分别是 10、14、10）。默认选 `mango-v4`：设计 §5.2 要求优先我们没有单独接的模型，它只在 Mage 上有。2026-12-19 用免费额度在 Mage 网页里把这三个模型和现在的 gpt-image-2 并排比过（记录只在本地 `data/measurements/mage/`）。

**M2 等待。** `single_wait_seconds = 0.0`：一次运行只查一次，没有结果就让出出图通道、推迟任务。平台没出完时 `collect` 建议 4 秒后再查。`total_wait_seconds = 1800.0`：Mage 的图通常几十秒出完，结果保留 30 天。

**M3 幂等键仍是条目 id。** 被记下的拒绝会占用这个键（设计 §3.2），而我们对同一个条目只提交一次，所以不冲突。Task 2.3 有一条测试守住“同一个条目绝不提交第二次”。

**M4 查询凭据只有一项：** `handle == {"status_url": ...}`。平台回的 `status_url` 以 `{MAGE_BASE_URL}/requests/` 开头才用它，否则用请求号自己拼 `{MAGE_BASE_URL}/requests/{request_id}/status`。`collect` 发请求前再检查一次这个开头，不符合就不发：Key 只发给 Mage 的接口地址。上传凭条里的签名地址、结果图片的地址都不进 `handle`、`metadata`、错误信息和日志。

**M5 提交时的回答怎么归类**（`ProviderDispatchError` 一律用关键字参数；`message` 只写固定的英文短句，不带平台的原话和任何地址）：

| 平台的回答 | 归类 | `error_code` |
| --- | --- | --- |
| `200` 或 `202`，有请求号 | 受理（`200` 是幂等重放） | |
| `200` 或 `202`，没有可用的请求号 | `may_have_dispatched` | |
| `401` | `not_dispatched` | `credential_rejected` |
| `402`，`error.code` 是 `payment_required` | `not_dispatched` | `mage_payment_required` |
| `402` 其余（`insufficient_gems`） | `not_dispatched` | `quota_exhausted` |
| `403` 或 `451`，`error.code` 是 `content_blocked` | `not_dispatched` | `moderation_blocked` |
| `408`、`409`、`425`（Mage 的文档没有列出；都不能说明“什么都没做”） | `may_have_dispatched` | |
| 其余 `4xx`（`400`、`403`、`404`、`410`、`429`…） | `not_dispatched` | `mage_<状态码>` |
| `5xx`，回答里有可用的 `error.request_id` | 受理：存下请求号去查 | |
| `5xx` 其余、超时、连接错误、其他状态码 | `may_have_dispatched` | |

`diagnostics` 留 `http_status`、Mage 的 `error.code`（只在它是短标识时）和 `error.request_id`（有的话），不留 `error.message`。

**M6 查结果时的回答怎么归类：**

| 状态 | 返回 |
| --- | --- |
| `queued`、`in_progress` | `CollectPending(4.0)` |
| `completed`，有 `result.url` | 下载这张图（不带 Key），`CollectFinished` |
| `completed`，没有图 | `CollectFailed(code="mage_no_image", said="")` |
| `failed` | `CollectFailed(code="mage_<error.code>")`，`error.code` 不是短标识时是 `mage_failed`；`said` 是去掉地址、最多 300 字的 `error.message` |
| `cancelled` | `CollectFailed(code="mage_cancelled", said="")` |
| 其余（`401`、`402`、`404`、`5xx`、网络问题、读不懂的回答、不认识的状态、图片下载失败） | 抛 `ProviderDispatchError`：这次没查到，下次再查 |

扣费（成功和失败都一样算）：`billing.gems_charged` 减 `billing.gems_refunded`（没有就是 0），不小于 0。读得出来：`reported["charge"] == {"unit": "gems", "amount": "<整数>", "usd": "<Gem 数 ÷ 1000>"}`，`CollectFailed.charge == "reported"`；读不出来：`reported["charge"] is None`，`CollectFailed.charge == "unknown"`。`reported["model"]` 是回答里的 `model_id`，`reported["outputs"]` 是 `results` 的张数。

**M7 画布。** Mage 的像素事先不知道。图拿回来以后量比例：和所选的相差不到 1% 原样交付，否则用现有的模糊补边适配并留证据（Task 2.4）。发给 Mage 的说明里没有写给 OpenAI 的那句 `Frame:` 画布说明（今天已经如此，Task 2.4 加一条测试守住）。

**M8 保存 Key 时一定检查**，由服务端做，不看请求里的 `verify`：`GET {MAGE_BASE_URL}/account`。账号还没付过款（`402 payment_required`）时不保存，原因单独一种（Task 2.6）。

### #364 的交接事项在这一块怎么处理

| 交接事项 | 处理 |
| --- | --- |
| `single_wait_seconds` 要接近 0 | M2：`0.0` |
| `collect` 里的任何异常只算一次查询失败，程序错误不会马上暴露 | Task 2.2 的测试把 `collect` 的每一种回答都钉住；上线文档写明要看 `deferred_lookup_failed` 日志 |
| `handle`、`code`、原话原样进证据 | M4、M5、M6；Task 2.2 有“Key 和带签名的地址哪里都不出现”的测试 |
| 登记以后 `get_provider` 的旧调用方也拿得到它，它也出现在 `providers_info()` 里 | Task 2.3：`providers_info()` 跳过先受理后出图的供应商；`POST /api/runs` 因为 `available()` 是 `False` 照旧拒绝；两处都有测试 |
| `recovery_preview.py` 入队时不带“可以安全回队”的标记；Run 页“重试失败条目”对预留已经释放的条目以 `reservation_required` 结束 | 这一块不改那个入口。Task 2.3 加测试证明它不会让同一个条目提交第二次；“可以重出”走广告自己的重出（新条目）。写进上线文档，另开 Issue 跟进。实现时量到的现状：对 Mage 的条目，这个入口在重新预留时就以 `unpriced_call` 拒绝（它读 `app/generation/pricing.py`，里面没有 Mage），比 `reservation_required` 更早，什么都不入队 |
| 非 BYOK 模式下的延后调用不会去查结果 | Mage 只有 BYOK：`available()` 恒为 `False`，`selection` 里它的模式只能是 `byok` |
| 等图期间工作区授权版本变了，这张图记为不确定 | 这一块不改：Mage 的等待只有几十秒，窗口很小。写进 PR 的剩余风险和上线文档 |
| 每个新供应商要补 `image-provider-name-<id>` | `image-provider-name-mage` 已经随 #373 加好；Task 2.7 检查两套文案都有 |
| 过了总时限会再查最后一次；总时限按平台保留结果的时间定 | M2：1800 秒，远小于 30 天 |
| 改了 `app/` 下的代码要重跑前端整套检查；`XxxError("字符串", ...)` 按位置传的字符串会被当成要配文案的错误码 | 每个后端任务的最后一步都跑前端的错误码检查；`ProviderDispatchError` 一律用关键字参数 |
| PostgreSQL 测试不要把 `provider_accepted` 事件提交进共用的测试库 | 这一块新加的测试都在 SQLite 上跑；如果要加 PostgreSQL 用例，在一个事务里做完并回滚 |

### Task 2.1：官方页面核对（已完成）；真实调用推迟到上线门槛

- [x] 2026-12-19 对照官方页面逐格核对了设计 §3.2 的 Mage 一列，不相符的 7 处已经写进设计（§3.2 表后）和本节。
- [x] 用维护者自己放在本地的 Key 做了一次不花钱的读取（`GET /v1/account`）：回答 `402 payment_required`。账号成功付过一次款以前，接口上什么都做不了，注册赠送的 Gem 只能在网页里用。
- [ ] **没有做的**（上线门槛 1，见 Task 2.8）：接口上的一次真实出图、带参考图时的真实扣费、各模型在接口上的实际像素、真实的等待时间。要等账号付过款、维护者在聊天里同意以后做，记录只放本地 `data/measurements/mage/`。

### Task 2.2：收发格式

**Files:**
- Create: `app/providers/mage.py`
- Modify: `app/config.py`（`MAGE_BASE_URL = os.getenv("MAGE_BASE_URL", "https://api.mage.space/v1").rstrip("/")`）、`.env.example`（加一行注释掉的 `MAGE_BASE_URL` 例子）
- Test: `tests/test_provider_mage.py`（用 `httpx.MockTransport`，照 `tests/test_image_provider_faults.py` 的做法）

**Interfaces:**
- Consumes: D2（`app/providers/deferred.py`）、`ProviderCallRequest`、`ProviderDispatchError`（`app/providers/adapter.py`）、`validated_reference_inputs` 和 `reference_delivery_metadata`（`app/providers/base.py`）。
- Produces：

```python
@dataclass(frozen=True)
class MageModel:
    architecture: str               # 提交地址里的那一段
    params: dict[str, dict]         # {"1K": {...}, "2K": {...}}：这一档固定送的参数（M1）

MODELS: dict[str, MageModel]        # 键是 M1 表里的三个模型 id，顺序同表
POLL_SECONDS = 4.0

def unsupported_handle(prompt: str) -> str | None
    # 第一处“@ 后面紧跟一个字母”连同它后面的字母、数字、下划线、连字符，最多 16 个字符；没有就是 None

class MageProvider(DeferredImageProvider):
    name = "mage"; label = "Mage"; supports_ref = True
    models = list(MODELS); default_model = "mango-v4"
    single_wait_seconds = 0.0; total_wait_seconds = 1800.0
    def __init__(self, transport: httpx.AsyncBaseTransport | None = None): ...
    def available(self) -> bool: return False     # 没有平台自己的 Key，只用工作区绑定的
```

Mage 的接口（官方页面，2026-12-19）：

- 提交：`POST {MAGE_BASE_URL}/{architecture}/generate`，头 `Authorization: Bearer <key>`、`Idempotency-Key`，请求体是 JSON：`model_id`、`prompt`、`aspect_ratio`、这一档的参数；有参考图时 `image` 是第一张的地址，其余的放进 `additional_images`（没有其余的就不带这个字段）。不认识的字段平台会悄悄忽略，所以字段名一个都不能写错。
- 受理的回答（`202`；幂等重放是 `200`，形状一样）：

```json
{"request_id": "d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff", "status": "in_progress", "architecture": "mango",
 "model_id": "mango-v4", "billing": {"mode": "gems", "gems_charged": 64}, "result": null, "results": [], "error": null,
 "status_url": "https://api.mage.space/v1/requests/d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff/status",
 "cancel_url": "https://api.mage.space/v1/requests/d7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff/cancel"}
```

- 查结果：`GET <status_url>`，带 Key；回答是同一个形状。`completed` 时 `result` 是 `{"id", "type": "image", "url", "width", "height", "seed", "expires_at", "moderation"}`，`results` 是只有它的数组。`failed` 时 `billing` 多一项 `gems_refunded`，`error` 是 `{"code", "message"}`（可能还有 `reason`、`stage`），`error.code` 见过的有 `generation_failed`、`content_blocked`、`preprocess_refused`、`input_unusable`、`insufficient_gems`。
- 出错的回答：`{"error": {"code": "...", "message": "...", "request_id": "...", "gems_required": 338}}`，后两项不一定有。
- 上传参考图：`POST {MAGE_BASE_URL}/uploads`，带 Key，请求体 `{"content_type": "image/jpeg"}`（只收 `image/jpeg`、`image/png`），回答：

```json
{"upload_url": "https://storage.example/uploads/abc.jpg?X-Goog-Signature=sig", "method": "PUT",
 "headers": {"Content-Type": "image/jpeg", "x-goog-content-length-range": "0,104857600", "x-goog-if-generation-match": "0"},
 "url": "https://cdn.example/uploads/abc.jpg", "content_type": "image/jpeg", "max_bytes": 104857600}
```

  然后 `PUT <upload_url>`，请求体是图片的原始字节，头就是凭条里 `headers` 的每一项，原样、不多不少，**不带 Key**。之后把凭条里的 `url`（不是 `upload_url`）放进 `image` 或 `additional_images`。

- [ ] **Step 1：写失败的测试。** 假传输层按请求的方法和地址回答，并记下收到的每个请求。
  - `test_submit_sends_bearer_key_idempotency_key_and_fixed_params`：`POST {base}/mango/generate`；`Authorization: Bearer <key>`；`Idempotency-Key` 等于 `request.idempotency_key`；请求体正好是 `model_id`、`prompt`、`aspect_ratio`、`resolution` 这几项（没有参考图时没有 `image`、`additional_images`）；返回的 `SubmittedCall.request_id` 是平台的请求号，`handle == {"status_url": <回答里的 status_url>}`，`idempotency_key_accepted is True`，`metadata == reference_delivery_metadata(request.reference_inputs)`。
  - `test_each_listed_model_and_tier_sends_its_own_architecture_and_params`：参数化 M1 的三个模型乘两档。
  - `test_references_are_uploaded_then_referenced_in_order`：两张 JPEG 产品照加一张 PNG Logo。每张先 `POST /uploads`（`content_type` 是它自己的类型）再 `PUT`；`PUT` 的头正好等于凭条的 `headers`（比较时不分大小写，忽略 httpx 自己加的 `host`、`content-length`、`accept`、`accept-encoding`、`connection`、`user-agent`），没有 `Authorization`，请求体是这张图的原始字节；生成请求的 `image` 是第一张凭条的 `url`，`additional_images` 是后两张的，顺序不变。
  - `test_a_webp_reference_is_sent_as_png_with_the_same_pixels`：WebP 的参考图以 `image/png` 上传，解码后的像素和原图一样；`metadata` 里的哈希仍是原始字节的。
  - `test_a_failed_upload_is_not_dispatched_and_no_generation_is_sent`：参数化：要凭条时 `402 payment_required`（`error_code == "mage_payment_required"`）、`401`（`credential_rejected`）、`500`、连接错误、凭条缺 `upload_url` 或 `url`、凭条的地址不是 `https`；`PUT` 回 `403`、`PUT` 连接错误（这些都是 `mage_upload_failed`）。每种都是 `not_dispatched`，传输层没有收到 `/generate`。
  - `test_handle_in_prompt_is_refused_before_any_request`：`prompt` 里有 `@acme` 时抛 `ProviderDispatchError`，`dispatch_certainty == "not_dispatched"`，`error_code == "mage_handle_in_prompt"`，传输层一次请求都没收到。
  - `test_unsupported_handle`：`"mail a@b.example"` 返回 `"@b"`；`"follow @acme_charge now"` 返回 `"@acme_charge"`；`"50% @ 9am"`、`"@2x"`、`"no handle"` 返回 `None`；`"@é"` 开头的也算（任何语言的字母）。
  - `test_submit_refusals_are_not_dispatched`：参数化 M5 表里每一行 `not_dispatched`，核对 `error_code` 和 `diagnostics`（有 `http_status`、Mage 的 `error.code`，回答带请求号时有 `request_id`；没有 `error.message` 的内容）。
  - `test_a_lost_or_broken_submit_may_have_dispatched`：超时、连接错误、`500` 不带请求号、`502` 回的不是 JSON、`202` 但没有 `request_id`、`302`。
  - `test_a_5xx_that_carries_a_request_id_is_accepted`：返回 `SubmittedCall`，`handle` 是用请求号拼出来的状态地址。
  - `test_an_idempotent_replay_is_accepted_like_a_new_request`：`200` 和 `202` 一样。
  - `test_a_status_url_outside_the_api_base_is_not_kept`：回答里的 `status_url` 指向别的主机时，`handle` 里是自己拼的地址。
  - `test_collect_never_sends_the_key_anywhere_else`：`handle` 的 `status_url` 不以 `{base}/requests/` 开头时抛 `ProviderDispatchError`，传输层没有收到请求。
  - `test_collect_maps_states`：M6 表逐行。`completed`：下载请求没有 `Authorization` 头，`CollectFinished.output_bytes` 是下载到的字节，`reported == {"model": "mango-v4", "outputs": 1, "charge": {"unit": "gems", "amount": "64", "usd": "0.064"}}`。`failed` 且全额退回：`code == "mage_generation_failed"`，`charge == "reported"`，`reported["charge"]["amount"] == "0"`。`failed` 且没有退（`content_blocked`，没有 `gems_refunded`）：`amount == "64"`。`cancelled`：`code == "mage_cancelled"`。`billing` 读不出来（缺 `gems_charged`，或它不是数字）：`charge == "unknown"`，`reported["charge"] is None`。`completed` 但 `result` 是 `null`：`code == "mage_no_image"`。
  - `test_said_keeps_the_platforms_words_without_addresses`：`error.message` 里有 `https://…?sig=…` 时 `said` 里没有它，长度不超过 300。
  - `test_collect_download_failure_is_not_a_failure`（Review Focus 5）：状态是 `completed` 但图片下载超时、`503`、回的是空内容、`result.url` 不是 `https` 时，`collect` 抛 `ProviderDispatchError`，不返回 `CollectFailed`。
  - `test_collect_lookup_problems_are_raised_not_answered`：`401`、`402`、`404`、`500`、连接错误、回的不是 JSON、状态是不认识的词。
  - `test_key_and_signed_addresses_never_leave_the_request`：跑一遍带参考图的受理、完成、失败和各种拒绝，把得到的 `handle`、`metadata`、`reported`、`said`、每个异常的 `str()`、`diagnostics` 以及这期间的日志拼成一段文字，里面没有 Key、没有 `X-Goog-Signature`、没有上传地址和结果地址。
  - `test_image_tool_request_is_refused`：`request.edit_operation` 不为空时 `not_dispatched`，没有请求发出。
  - `test_without_a_key_nothing_is_sent`：`request.credential is None`，或 Key 里有请求头装不下的字符时，`not_dispatched`（`error_code == "credential_rejected"`），没有请求发出。
  - `test_mage_has_no_platform_key_and_waits_by_deferring`：`available() is False`，`deferred is True`，`single_wait_seconds == 0.0`，`total_wait_seconds == 1800.0`，`default_model == "mango-v4"`。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现 `app/providers/mage.py`。** `httpx.AsyncClient(transport=self._transport, trust_env=False, follow_redirects=False)`；调 Mage 接口的超时 30 秒，上传和下载 60 秒。下载到的内容超过 50 MB 当作下载失败。模块开头的说明写清 M4、M5、M6 和“为什么异常的文字是固定的”。
- [ ] **Step 4：跑，预期通过。再跑 `cd web && npx jest __tests__/locales/error-codes.spec.ts __tests__/lib/i18n/domain-errors.spec.ts`（前端会读后端的错误码）。提交。**

### Task 2.3：登记成可选的供应商

**Files:**
- Modify: `app/providers/router.py`、`app/generation/selection.py`（`PROVIDERS`、`selection_only_adapter`）、`app/generation/selected_preview.py`、`app/marketing/api.py`、`app/marketing/feedback.py`、`app/marketing/ideas_contracts.py`（两处）、`app/schemas.py`（注释）、`.env.example`（`MARKETAI_GENERATION_MAX_COSTS_JSON` 的例子加 `mage`，数字写明只是例子）
- Modify（生成的）：`web/lib/domain-client/generated/`（用 `scripts/generate_all.sh`，先读它）
- Test: `tests/test_marketing_provider_choice.py`、`tests/test_generation_selection.py`、`tests/test_generation_capabilities.py`，新建 `tests/test_mage_image_path.py`（搭法照 `tests/test_deferred_image_call.py` 的 `TestDeferredImageCall`，Key 绑在 `provider="mage"` 上，价格配置里加 `mage`，平台用 `MageProvider(transport=假传输)` 从 `adapter=` 传进去）

- [ ] **Step 1：写失败的测试。**
  - `test_mage_is_offered_only_with_a_bound_key_and_a_price`：没绑 Key → 目录里 `mage` 的 `available is False`、`unavailable_reason == "credential_required"`；绑了 Key 但没配价格 → `"price_unavailable"`；两样都有 → 可用，`maximum_costs` 等于配置里的数，`execution_mode == "byok"`。
  - `test_mage_cannot_use_another_workspaces_key`：工作区 A 绑了 Key，工作区 B 的目录里 `mage` 不可用，B 提交 `provider="mage"` 的草稿预览被拒绝。
  - `test_member_cannot_bind_a_mage_key`：照现有 Key 绑定的权限测试。
  - `test_mage_is_not_on_the_other_image_path`：`capabilities.PLATFORM_ADAPTER_REGISTRY` 里没有 `mage`；`GET /api/providers` 的返回里没有 `mage`，其余和登记前一样；`POST /api/runs` 带 `provider="mage"` 被拒绝（`400`）。
  - `test_mage_preview_is_admitted_without_joining_the_registry`：绑了 Key、配了价格时，Mage 的草稿预览成功（不再是 `mode_unavailable`）；之后 `PLATFORM_ADAPTER_REGISTRY` 里仍没有 `mage`，`get_capabilities` 的 `providers`、`models`、`modes`（另一条路的清单）里没有它，把它存成测试计划的默认出图设置被拒绝（`provider_unavailable`）。OpenAI 的预览和以前逐字节一样（同一份草稿的 `preview_hash` 不变）。
  - `test_mage_draft_runs_through_the_deferred_path`：第一次运行提交并抛 `StillWaiting`（等 4 秒）；第二次运行取回图片，条目 `succeeded`；全程只有一次 `/generate`，它的 `Idempotency-Key` 是条目 id；证据里供应商是 `mage`、有平台的请求号，`usage_reported` 记了 Gem 数。
  - `test_a_refused_mage_submit_releases_the_reservation`：`402 insufficient_gems` → 条目 `failed`，`error_summary` 以 `provider_rejected: quota_exhausted` 开头，预留释放。
  - `test_a_failed_mage_generation_that_was_refunded_releases_the_reservation`：`failed` 且全额退回 → 条目 `failed`，`error_summary == "provider_reported_failure: mage_generation_failed"`，预留释放。
  - `test_correction_with_mage_sends_the_ad_image_as_a_reference`：按意见重出选 Mage 时，草稿能准备出来，提交给平台的第一张参考图是这张广告图。
  - `test_mage_offers_no_image_tools`：`image_tools.supported_tools("mage", model) == []`；用 Mage 做放大、去背景、擦除的请求被拒绝。Mage 出的图用 OpenAI 的图片工具处理照常可以。
  - `test_a_retried_mage_item_is_never_submitted_twice`：一张 Mage 的图以平台失败结束以后，走 Run 页的“重试失败条目”（`recovery_preview`）再跑这个条目：传输层收到的 `/generate` 总共还是一次。失败时退了 Gem（预留已释放）和没有退（按上限结算）两种都测。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。**
  - `router._PROVIDERS` 加 `MageProvider()`；`providers_info()` 跳过 `deferred is True` 的供应商（那条旧路径用不了它）。
  - 预览（实现时发现，见设计 §3.1）：`selected_preview.create_preview` 会拿 `PLATFORM_ADAPTER_REGISTRY` 去问 `execution_policy.resolve_preview`，没登记的 BYOK 供应商得到 `mode_unavailable`。名单不改。`selection.py` 加 `selection_only_adapter(provider) -> dict | None`：供应商在 `PROVIDERS` 里、是先受理后出图的、而且不在名单里时，返回和名单条目同样形状的描述（`version`、`capabilities`、`advertised`、`cost_policy`、`models`，从供应商对象生成），否则 `None`。`create_preview` 在名单里找不到草稿的供应商时，用 `{**registry, provider: 描述}` 做这一次预览。名单里已有的供应商走原来的代码，一个字节都不变。
  - 五处名单各加 `"mage"`。
  - 如果 `test_a_retried_mage_item_is_never_submitted_twice` 在不改代码时就通过，把它留作回归测试。如果它失败（出现了第二次 `/generate`）：在 `paid_execution._prepare` 新开调用之前，对先受理后出图的供应商检查这个条目有没有带 `provider_accepted` 事件的旧调用；有就把条目记为 `failed`（`error_summary="already_submitted"`）、释放这次新做的预留、不调用平台，并补两套文案 `error-already_submitted`。
- [ ] **Step 4：跑，预期通过。重新生成前端的领域客户端，把生成结果一起提交。跑 `cd web && npx jest __tests__/locales/error-codes.spec.ts __tests__/lib/i18n/domain-errors.spec.ts` 和用到生成客户端的测试。提交。**

### Task 2.4：按拿回来的图适配画布

**Files:**
- Modify: `app/generation/canvas_fit.py`、`app/generation/paid_execution.py`（`execute_run_item` 里适配画布的那几行）
- Test: 现有的画布适配测试文件（先 `grep -rl canvas_fit tests`）、`tests/test_mage_image_path.py`

**Interfaces:**
- Produces（`canvas_fit.py`）：

```python
#: 像素事先不知道、要量拿回来的图的供应商（#365）。
FIT_TO_OUTPUT = frozenset({"mage"})
#: 宽高比和所选的相差不超过这么多就原样交付。
RATIO_TOLERANCE = 0.01

def plan_for_output(provider: str | None, aspect_ratio: str | None, content: bytes,
                    image_tool: dict | None = None) -> CanvasFit | None
```

`plan_for_output`：有 `image_tool`、供应商不在 `FIT_TO_OUTPUT`、没有比例时返回 `None`；量出图的宽高，`abs(宽/高 - 比例) / 比例 <= RATIO_TOLERANCE` 时返回 `None`；否则返回 `CanvasFit(aspect_ratio, (宽, 高), _central((宽, 高), aspect_ratio))`，交给现有的 `fit`。

- [ ] **Step 1：写失败的测试。**
  - `test_an_output_within_one_percent_of_the_ratio_is_delivered_as_it_came`：895×1120、所选 4:5 → `None`。
  - `test_an_output_off_the_ratio_is_fitted_without_cutting`：896×1152、所选 4:5 → 适配成 896×1120，整张图缩小后放在中间，两边补模糊；证据里有 `provider_width == 896`、`provider_height == 1152`、`content_box`、原图的哈希。
  - `test_only_listed_providers_are_measured`：`openai`、`gemini`、`seedream`、`mock` 和有 `image_tool` 时都是 `None`；`canvas_fit.plan` 的返回和今天完全一样。
  - `tests/test_mage_image_path.py`：`test_a_mage_picture_off_the_chosen_ratio_is_fitted_and_recorded`（假平台回一张 896×1152 的 JPEG，存下来的图是 896×1120，`response_received` 事件里有 `canvas_fit`）；`test_a_mage_picture_in_the_chosen_ratio_is_stored_byte_for_byte`；`test_the_text_sent_to_mage_has_no_frame_note`（`dispatch_prompt(frozen, 0, "mage")` 里没有 `Frame:`，同一个 `frozen` 换成 `"openai"` 且比例是 4:5 时有）。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** `execute_run_item` 里：`fitted = canvas_fit.plan(recipe["provider"], fmt["aspect_ratio"]) or canvas_fit.plan_for_output(recipe["provider"], fmt["aspect_ratio"], content)`。OpenAI 那条路一个字节都不变。
- [ ] **Step 4：跑，预期通过。提交。**

### Task 2.5：预览时拒绝带 `@` 的说明

**Files:**
- Modify: `app/generation/selection.py`（`resolve_selection`）、`app/generation/selected_preview.py`（把 `SelectionError` 的 `params` 带进 `PreviewError`）、两套文案（`web/locales/zh-CN/common.json`、`web/locales/en/common.json`）
- Test: `tests/test_generation_selection.py`、`tests/test_mage_image_path.py`、`web/__tests__/locales/error-codes.spec.ts`（它自己会要求新错误码有两套文案）

- [ ] **Step 1：写失败的测试。**
  - `test_mage_preview_refuses_a_prompt_with_a_handle`：供应商是 `mage`、说明里有 `@acme` 时 `resolve_selection` 抛 `SelectionError`，`code == "prompt_handle_not_supported"`，`params == {"handle": "@acme"}`；同一个说明换成 `openai` 不抛。
  - `test_mage_preview_refuses_a_handle_in_the_product_facts`：说明里没有 `@`，但产品资料里有 `help@acme.example` 时同样拒绝（`handle == "@acme"`）。
  - `test_the_preview_refusal_reaches_the_page_with_the_handle`（`tests/test_mage_image_path.py`，走 HTTP 预览接口）：回 `422`，`code == "prompt_handle_not_supported"`，`params == {"handle": "@acme"}`；没有建出预览，没有任何请求发给 Mage。
  - 前端：`prompt_handle_not_supported` 有两套文案，都带 `{{handle}}`。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** `resolve_selection` 组好要返回的冻结内容以后，供应商是 `mage` 时对 `paid_execution.dispatch_prompt(冻结内容, 0, "mage")` 调 `mage.unsupported_handle`（在函数里导入，避免循环导入）。`selected_preview.create_preview` 今天把 `SelectionError` 转成 `PreviewError` 时丢掉了 `params`（`PreviewError` 和接口的错误处理本来就支持 `params`）：改成带上 `exc.params`，否则 `{{handle}}` 到不了页面。文案（中文）：
  - `prompt_handle_not_supported`：“Mage 会把“@”后面的字母当成引用，这张图的说明（包括产品资料）里有 {{handle}}。请改掉它，或换一个供应商出这张图。”

提交时被 Mage 拒绝的具体原因（`mage_payment_required`、`mage_upload_failed`、`mage_<状态码>` 等）这一块不配文案：现在的页面对一张失败的图只说“这张没出来”（广告卡片）或只按开头的错误码说话（Run 页），这些细分的码没有地方显示。首批停下时按原因说话的那张表是 P3 的事（设计 §5.6“原因写清楚”说的是首批），到时一起补。

- [ ] **Step 4：跑，预期通过；`cd web && npx jest __tests__/locales/error-codes.spec.ts __tests__/lib/i18n/domain-errors.spec.ts`。提交。**

### Task 2.6：保存 Key 时检查

**Files:**
- Modify: `app/entitlements/provider_key_check.py`、`app/entitlements/api.py`（新建和更换 Key 的两处 `body.verify` 判断）
- Test: `tests/test_provider_key_check.py`，以及测 Key 保存接口的现有测试文件（先 `grep -rl provider_key_rejected tests`）

**Interfaces:**
- Produces：`CHECKED_PROVIDERS == frozenset({"openai", "mage"})`；`ALWAYS_CHECKED = frozenset({"mage"})`；`def always_checked(provider: str) -> bool`；`ProviderKeyCheck.provider` 是被检查的那个供应商；被拒绝的原因多一种 `payment_required`。

- [ ] **Step 1：写失败的测试**（照文件里 OpenAI 的几条，用 `httpx.MockTransport`）：
  - `GET {MAGE_BASE_URL}/account`，头 `Authorization: Bearer <key>`。回 `200` 且 `{"gems": {"balance": 1250}}` → `valid`；`200` 但不是这个形状 → `unavailable`；`401` → `rejected` / `key_invalid`；`402` 且 `error.code == "payment_required"` → `rejected` / `payment_required`；`403` → `rejected` / `access_denied`；超时、连接错误、`429`、`5xx`、其余 `402` → `unavailable`。
  - Key 里有请求头装不下的字符 → `rejected` / `key_invalid`，没有请求发出。
  - 日志和审计证据里没有 Key，也没有 Mage 的原话；`provider` 是 `mage`。
  - 接口：Member 保存或更换 Mage 的 Key 在检查之前就被拒绝，没有请求发给 Mage。
  - 接口：保存 `provider="mage"` 的 Key 时，请求里没有 `verify` 也会检查；被拒绝时回 `422 provider_key_rejected`，`params == {"provider": "mage", "reason": "payment_required"}`，什么都没存；查不了时回 `503 provider_key_check_unavailable`，什么都没存；更换 Key 同样。保存 OpenAI、Gemini、Seedream 的 Key 的行为和今天完全一样（不带 `verify` 就不检查）。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** `check_key` 按供应商分派到各自的检查函数；`_result` 带上供应商名。OpenAI 的行为和测试不变。
- [ ] **Step 4：跑，预期通过；`cd web && npx jest __tests__/locales/error-codes.spec.ts __tests__/lib/i18n/domain-errors.spec.ts`。提交。**

### Task 2.7：设置页和出图设置

**Files:**
- Modify: `web/components/workspace/ProviderCredentialsSection.tsx`（`PROVIDERS` 加 `{ provider: 'mage', credentialKey: 'mage_api_key', copyKey: 'provider-mage', bindingScope: 'generation' }`）、`web/locales/zh-CN/settings.json`、`web/locales/en/settings.json`、`web/components/workspace/MarketingWorkspace.tsx`（供应商的类型）、显示出图最高费用的那几个组件（先 `grep -rl "maximum_costs\|unit_maximum" web/components web/hooks`）
- Create: `web/lib/ideas/platform-units.ts`
- Test: 这几个组件现有的测试文件；`web/__tests__/lib/ideas/platform-units.spec.ts`

**Interfaces:**
- Produces：`export function platformUnits(provider: string, usd: string): { unit: string; amount: number } | null`；`platformUnits('mage', '0.009')` 返回 `{ unit: 'gems', amount: 9 }`，`platformUnits('mage', '0.0645')` 返回 `{ unit: 'gems', amount: 65 }`（向上取整），`platformUnits('openai', '0.2')` 和读不出数字时返回 `null`。换算不能带进浮点误差（`0.009 × 1000` 不能变成 10）。

- [ ] **Step 1：写失败的测试。**
  - 设置页出现 Mage 区块。文案（中文）：“用你自己的 Mage 账号出图。图片和产品照片会进入你的 Mage 账号，Mage 怎么使用这些内容见它的使用条款。”，“使用条款”链接到 `https://www.mage.space/terms-and-conditions`（新窗口打开，`rel="noreferrer noopener"`）；另一句：“Mage 的接口要这个账号先成功付过一次款才开放；保存时会向 Mage 查一次账户（不花钱）。”
  - Member 看到“已绑定”而没有输入框（照现有供应商的测试）。
  - 保存 Mage 的 Key 被拒绝时按原因说话：`payment_required` →“Mage 接受了这个密钥，但这个 Mage 账号还没有成功付过款，接口暂不开放（注册赠送的 Gem 只能在 Mage 网页里用）。请先在 Mage 购买一次 Gem，再回来保存。没有保存。”；`key_invalid` →“Mage 不认识这个密钥，没有保存。请确认粘贴的是完整的密钥。”；`access_denied` →“Mage 拒绝了这个账号的访问，没有保存。”；查不了 →“暂时查不了这个密钥，没有保存。请稍后再试。”
  - `platformUnits` 的例子。
  - 出图预览选了 Mage 时，美元上限旁边显示“约 65 Gem”；选 OpenAI 时没有这一段。
  - 两套文案里都有 `image-provider-name-mage`，键一一对应。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** 文案两套、键一一对应。
- [ ] **Step 4：`npm run verify`、`npm run inventory:licenses:check`，预期通过。提交。**
- [ ] **Step 5（主持这次实现的会话做）：在浏览器里看一遍**（本地、假的 Mage Key、本地价格配置、只有虚构的 Acme Charge）：设置页的 Mage 区块、出图设置里的 Mage 选项、预览里的 Gem 数。

### Task 2.8：上线文档和三道门槛

**Files:**
- Modify: `docs/product/ai-marketing-production-release.md`（新增“出图平台”一节，先只写 Mage）

- [ ] **Step 1：写这一节。** 内容：
  - 现状：代码合并后生产环境不配 `mage` 的价格，所以它不可选；线上行为不变。
  - 三道门槛和各自的状态（设计 §5.14）：
    1. 真实调用核对：**没有过**。官方页面已核对（2026-12-19），用真实 Key 的不花钱读取回答 `402 payment_required`。还要做：账号成功付过一次款以后，经维护者在聊天里同意，用虚构的 Acme Charge 做几次出图（纯文字一张；带 3 张产品照加 Logo 一张；三个上架模型的 1K、2K 各一张），记下提交和查结果的回答、带满参考图时的 `billing.gems_charged`、实际像素、等待时间；同一个幂等键再提交一次确认不重复扣费；说明里带 `@acme` 确认提交时就被拒绝。记录只放本地 `data/measurements/mage/`。有不相符的先改设计、计划和代码。
    2. 条款：**没有过**。维护者确认 Mage 的条款允许客户通过第三方工具、用自己的 Key 调用，并知道 Mage 怎么使用上传的内容。确认的记录不进这个仓库。
    3. 价格：**没有过**。把门槛 1 量到的“带满参考图”的 Gem 数（美元 = Gem 数 ÷ 1000）配进生产环境的 `MARKETAI_GENERATION_MAX_COSTS_JSON` 的 `mage` 一段，每个上架模型 1K、2K 各一个数；按意见重出比平时多一张参考图，上限按 5 张参考图定。改生产环境文件和运行 `deploy.sh` 都要维护者在聊天里同意。
  - 部署后验证：维护者在设置页绑定自己的 Mage Key；经他同意，用 Acme Charge 在出图设置里选 Mage 出一张图，看到“在等平台出图”变成一张过了检查的广告，证据里有 Mage 的请求号和 Gem 数。
  - 要看的日志和告警：`deferred_lookup_failed`（查结果出错，包括适配代码自己的错误，只会在这里看到）、`deferred_lookup_key_unavailable`、`generation charge above maximum`。
  - 已知的限制：Run 页的“重试失败条目”对 Mage 的条目以 `unpriced_call` 拒绝（见上面的交接表），Mage 的失败图用广告自己的“重出”来补；Mage 不能存成测试计划的默认出图设置；等图期间工作区的成员或权限变了，这张图会记为不确定；Mage 的账号如果开了自动充值，余额不足时 Mage 会扣客户的卡；无限套餐不适用于接口；买的 Gem 90 天过期。
  - 回滚：把 `mage` 从价格配置里拿掉，它就不可选；已经在等的图照常取回。
- [ ] **Step 2：提交。**

---

## P3：首批用谁出图可以选；梯子测试的新图跟首批

这一节在 #366 开工时（2026-12-19）写。两份交接（#364、#365 留在 #366 评论里的）都在这一块处理。**这一块合并以后线上行为不变的部分**：请求里不带供应商时，报价、开始、继续和今天逐字节一样；页面上只有一种可选的供应商和模型时，不出现“用谁出图”。**会变的**：首批里个别图失败不再让整批停下（对所有供应商都一样，见 F4）；批次结束后，没出来的那张图可以换一个供应商重出（F9，做的时候加的）。没有迁移。

### 这一块的共同决定

**F1 选择怎么表示。** `first_batch.image_choice(mode, provider=None, model=None)`：示例模式永远是示例供应商；真实模式缺省是 `openai` 加部署的 `OPENAI_IMAGE_MODEL`（今天的值）；只给供应商不给模型时用它的 `default_model`。选择照旧存在批次的 `progress_json["image"]`，继续时由 `_next_image` 读它。`_offered` 不改；`_next_image` 对 OpenAI 和示例供应商不变（模型下线后用部署当前的模型，#311），对别的供应商改成用它自己的缺省模型（`_in_place_of`），因为批次中途不换供应商。

**F2 不能开始时说缺什么。** 报价的 `unavailable_reason`（开始被拒绝时是 `first_batch_unavailable` 的 `params.reason`）。缺 OpenAI 的 Key 仍然排第一（读产品、策划、检查都用它）；然后是策划的原因（原来就在出图价格之前）；出图这一项的原因放在原来查出图价格的位置，按这个顺序：

| 情况 | 原因码 |
| --- | --- |
| 真实模式选了示例供应商（反过来也一样） | `provider_unavailable` |
| 这个供应商没有这个模型 | `model_unavailable` |
| 部署没有给这个模型的 1K 配价格 | `price_unavailable` |
| 这个工作区没有绑定所选供应商的 Key（OpenAI 以外的） | `image_key_required` |

之后是原有的原因（检查、权益、花费上限）。这样排是为了不带选择的报价和它的 `quote_hash` 与今天逐字节相同。请求里的供应商不是我们有的那几个时，请求本身不合格（`422`），不到报价这一步。`image_key_required` 是新的原因码，只出现在首批报价和梯子出图报价里，不是接口的错误码。

**F3 同一个链接换一个供应商，是另一次开始。** 今天同一份输入 24 小时内再开始，返回原来那一批。请求里明确带了供应商或模型、而且和原来那一批用的不一样时，不算同一次，开新的一批。请求里不带时和今天一样（返回原来那一批，不管它是用谁出的）。

**F4 失败的图什么时候让首批停下。** 对所有供应商一样：

- 只要有一张图出来了，失败的图不让首批停下：出来的照常检查，批次照常结束；失败的图在广告想法页上是“这张没出来”，批次结束后用现有的重出来补。
- 一张都没出来时，和今天一样停下（`step_failed`，步骤 `images`），说明原因；继续就是把这几张重出一遍。例外是“这张图自己的文字违反了供应商的文字规则”（今天只有 `mage_handle_in_prompt`）：原样再出一遍还是一样，而首批中途不换供应商，所以不停下，批次照常结束，由用户在出图设置里换一个供应商重出。继续时也不重出这一类。
- 从别的步骤的停下继续（比如检查那一步），不重出失败的图。只有停在出图那一步的那次停下，继续时才重出（重出的是失败的图里除了文字规则那一类以外的全部）。

**F5 Mage 首批里带 `@` 的图。** 首批自己受理出图时，预览不做 `@` 检查（`resolve_selection(..., prompt_rule=False)`，只有首批这样调）：否则一张带 `@` 的图会让整批的受理一起失败。这张图照常预留、入队，Worker 提交前被 Mage 适配器拒绝（`mage_handle_in_prompt`，没有任何请求发出），条目记为没有发出，预留释放。用户重出这张图时走平常的预览，在那里看到原因。

**F6 Mage 同时最多 20 个请求（#365 的交接）。** 选第 1 种办法，不做第 2 种：

- 同一个工作区、同一个平台，同时“已经发出、还没有结果”的图不超过 `max_in_flight`（`DeferredImageProvider` 的属性，缺省 `None` 即不限；Mage 是 16）。超过的条目留在排队状态，任务推迟 10 秒再看（`jobs.defer`，不消耗重试次数，原因码 `waiting_for_platform_slot`），轮到了才提交。首批和页面今天对排队中的图的处理（显示进行中、不停）直接适用。
- 数的是这个工作区里状态是 `running`、供应商是这个平台的条目。数和“把这一条改成 `running`”在同一个事务里，PostgreSQL 上先拿一把按（工作区、平台）的事务级咨询锁，所以几个 Worker 通道同时来也不会超。读参考图之前先不加锁数一次，满了就不去读图。
- 16 而不是 20：留 4 个给客户自己在 Mage 网页里的使用，和结果不确定、可能还在 Mage 那边跑的图。
- `429` 仍然是“没有发出”（不扣费，预留释放），不自动再提交。理由：再提交要换幂等键、要让一个已经开过调用的条目重新排队，改的是“绝不再提交”那一段最要紧的代码；有了上限以后 `429` 只会在客户同时在别处用同一个 Mage 账号时出现，这时这张图是“这张没出来”，可以重出。幂等键仍然是条目 id。
- 不处理的：两个工作区绑了同一个 Mage 账号的 Key（各数各的）。写进上线文档。

**F7 梯子测试跟首批。** `first_batch.project_image(session, ctx, project_id, mode)`：示例模式是示例供应商；真实模式读这个项目首批的 `progress_json["image"]`，没有首批或首批是示例模式时，回到今天的缺省；那个模型已经不在供应商的清单里（`_offered`）时和批次自己继续时一样（`_in_place_of`）：OpenAI 用部署当前的模型，别的供应商用它自己的缺省模型，不换供应商。`ladder_generation.quote` 用它定供应商、模型和单价。缺这个供应商的 Key 时：OpenAI 仍是 `openai_key_required`，其余是 `image_key_required`。前端的准备本来就按报价里的 `image_provider`、`image_model` 做，不用改逻辑。

**F8 页面。** “用谁出图”只在可选的（供应商、模型）不止一种时出现；选项来自 `get_generation_capabilities` 里可用的真实供应商和它们有 1K 价格的模型。用户选过的记在浏览器里（按工作区）；从没选过时请求里不带这两个字段，由服务端用缺省。总价跟着选择重新报价。

**F9 没出来的图换一个供应商重出（做的时候加的，原计划没有）。** 写 Task 3.2 的测试时发现：同一版广告想法的出图草稿只有一套，用别的设置再准备会被拒绝（`ideas_drafts_already_prepared`），页面随后悄悄换回首批的设置。这样首批用 Mage、有一张带 `@` 的图时，这张图永远重出不了。改法：

- 准备草稿的请求（`PrepareIdeasGeneration`）多一个可选字段 `combination_id`，说明这次是为哪一张广告准备的。带上它时，只要求这一张的草稿和请求里的设置一致，别的广告已有的草稿原样不动（缺的照旧补上）。
- 这张广告最近一次没出来、首批已经结束、执行模式没变时，它的草稿改用请求里的设置，并记一条审计事件 `marketing.ideas_draft_settings_replaced`（原来和现在的供应商、模型）。出好了的广告仍然按原来的规则：设置不同就拒绝。
- 不带 `combination_id` 时和今天完全一样。它不能和 `base_asset_version_ids`（出元素版本）一起用。
- 页面上“出这一张”的请求都带上这个字段；页面另外按广告记住它的草稿是用哪套设置准备的（记在浏览器里），下次先试这一套，不行再试这一版的、首批的。

### Task 3.1：开始和报价带上选择

**Files:**
- Modify: `app/marketing/first_batch.py`（`image_choice`、`quote`、`start`）、`app/marketing/first_batch_api.py`、`app/marketing/ideas_contracts.py`（`StartFirstBatch` 加 `image_provider`、`image_model`，都可以不给）
- Modify（生成的）：`contracts/openapi/marketai-domain-v1.json`、`web/lib/domain-client/generated/`
- Test: 新建 `tests/test_first_batch_supplier.py`（搭法照 `tests/test_marketing_first_batch.py` 的 `FirstBatchFixtures`，Mage 用 `tests/test_mage_image_path.py` 的 `FakeMage`）

- [x] **Step 1：写失败的测试。** 都在 `tests/test_first_batch_supplier.py`：
  - `FirstBatchChoiceQuoteTests`：报价带 `image_provider=mage` 时 `images` 一步的单价是 Mage 的，`image_provider`、`image_model` 是所选的，总价跟着变，`quote_hash` 和缺省的不同；不带时和今天一样。缺 Key（`image_key_required`）、缺价格（`price_unavailable`）、模型不存在（`model_unavailable`）、示例和真实混用（`provider_unavailable`）时报价 `available is False`，开始回 `409 first_batch_unavailable`，`params.reason` 相同，什么都没建；不认识的供应商是 `422`；缺 OpenAI 的 Key 仍然排第一。
  - `FirstBatchChoiceTenantTests`：工作区 A 绑了 Mage 的 Key，工作区 B 选 Mage 的报价是 `image_key_required`，开始被拒绝；角色不是 Owner、Member 时 `403 first_batch_forbidden`；Member 不能绑 Key（`403`），Owner 绑好以后 Member 可以选。
  - `FirstBatchChoiceStartTests`：用 Mage 从头到尾出完一批（假传输层），批次和每个 run 的供应商、模型都是所选的；缺省不变；拿别的选择的报价来开始是 `first_batch_quote_changed`；同一个链接换供应商或模型是另一批，各自再开始时找回各自的那一批（F3）。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现。** 重新生成接口描述和前端的领域客户端。
- [x] **Step 4：跑，预期通过；`tests/test_marketing_first_batch.py` 里只改 #364 留的那一条回归测试（Task 3.2）。提交。**

### Task 3.2：个别图失败不让首批停下

**Files:**
- Modify: `app/marketing/first_batch.py`（`_generate`、`advance`、`resume`）、`app/generation/selection.py`（`resolve_selection` 加 `prompt_rule`）、`app/generation/selected_preview.py`、`app/generation/preview.py`（把这个参数带下去）
- Modify（F9）：`app/marketing/ideas_contracts.py`（`PrepareIdeasGeneration.combination_id`）、`app/marketing/ideas_api.py`、`app/marketing/ideas.py`（`generation_drafts`、`_prepared_again`）
- Test: `tests/test_marketing_first_batch.py`（改 #364 留的回归测试）、`tests/test_first_batch_supplier.py`

- [x] **Step 1：写失败的测试。**
  - `tests/test_marketing_first_batch.py`：#364 留的那一条改成 `test_a_platform_reported_failure_does_not_stop_the_batch`（批次 `done`，五张广告，失败的那张在 `pending` 里是 `failed`，五次检查；再推进一次什么都不变）；新增 `test_every_image_failed_by_the_platform_still_stops_and_says_why`（六张都被平台回答失败：停在出图那一步，原因码 `provider_reported_failure`，继续就是重出这六张）。现有的“一张都没出来就停下”三条（Key 被拒、内容审核、`openai_400`）不改，保持通过。
  - `tests/test_first_batch_supplier.py` 的 `FirstBatchFailedImageTests`（Mage，假传输层）：
    - 一条广告的文字里有 `@acmecharge`，其余照出：批次 `done`；这一条没有发出，预留释放；发给 Mage 的出图请求是五次。
    - 用 Mage 重出这一条被预览拒绝（`422 prompt_handle_not_supported`，带上那个 `@` 名字）；换 OpenAI 重出，出来了（F9）。
    - 只有没出来的广告能换设置：出好了的广告用别的设置准备，仍然是 `409 ideas_drafts_already_prepared`。
    - 平台受理后回答失败的那一张不让批次停下，批次结束后重出：前后七个不同的幂等键，没有一张提交两次。
    - 六张都因为文字规则没有发出：批次 `done`，没有任何请求发给 Mage。
    - 一张都没出来（六张都被 `402` 拒绝）：停下，原因码 `mage_payment_required`；继续后新的 run 仍然是 Mage。
    - 停下时只点名能重试的那几张；从检查那一步的停下继续，不再出图。
    - 停下期间 Mage 不再提供开始时选的模型：继续后用 Mage 的缺省模型出，不换到 OpenAI。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现**（F4、F5、F9）。
- [x] **Step 4：跑，预期通过。提交。**

### Task 3.3：同一个平台同时在等的图有上限

**Files:**
- Modify: `app/providers/deferred.py`（`max_in_flight`）、`app/providers/mage.py`、`app/generation/deferred_call.py`（`StillWaiting` 带原因码、`WaitingForSlot`、`wait_for_slot`）、`app/generation/paid_execution.py`（`execute_run_item`、`_prepare`）、`app/worker_runtime.py`（推迟时用异常带的原因码）
- Test: `tests/test_deferred_image_call.py`、`tests/test_mage_image_path.py`

- [x] **Step 1：写失败的测试。**
  - `tests/test_deferred_image_call.py`：
    - `test_an_item_past_the_platforms_limit_waits_in_the_queue_and_is_submitted_once_later`：平台上限是 2，已有两条在等；第三条执行时抛 `WaitingForSlot`，没有 `submit`，条目没有开始，预留仍是 `reserved`，没有开调用；前面的一条出完以后再执行，第三条提交。全程每条只提交一次；平台已经接下的图不受上限影响，只是去取。
    - `test_the_place_is_decided_again_when_the_item_is_prepared`：两个通道都看到有位置时，后准备的那个在开调用的同一个事务里发现位置没了。
    - `test_only_this_workspaces_images_with_this_supplier_take_a_place`：别的工作区、别的供应商的图不占位置。
    - `test_a_platform_without_a_limit_is_never_held_back`、`test_a_supplier_that_answers_at_once_has_no_limit`。
    - `test_worker_defers_a_job_waiting_for_a_place_without_spending_an_attempt`：任务 `retry_wait`，原因码 `waiting_for_platform_slot`，`attempt` 不变。
    - `test_a_cancelled_run_is_closed_even_while_the_platform_is_full`。
  - `tests/test_mage_image_path.py`：`test_mage_takes_sixteen_of_a_workspaces_images_at_once`。
  - `tests/test_first_batch_supplier.py` 的 `FirstBatchPlatformLimitTests`：上限是 2 的首批，先发两张，其余四张排队，不停；位置空出来一张补一张，六张都出来，每张只提交一次。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现**（F6）。
- [x] **Step 4：跑，预期通过；`tests/test_postgres_runtime_wiring.py` 的清单不变（Worker 没有新的写权限）。提交。**
- [x] **Step 5：PostgreSQL 下的证据。** `tests/test_postgres_runtime_wiring.py` 的 `test_worker_lanes_take_a_platforms_places_one_at_a_time`：用 Worker 的数据库身份，在它的租户上下文里数这个工作区在 Mage 那里的图（别的供应商、别的工作区的不算），占位置时拿的锁到事务结束才放，同一个工作区同一个平台的另一个通道要等，别的平台、别的工作区不用等。用到的只有 Worker 已有的读权限和一把不需要授权的咨询锁；测试结束把自己放进去的行删掉。

### Task 3.4：梯子测试的新图跟首批

**Files:**
- Modify: `app/marketing/first_batch.py`（`project_image`）、`app/marketing/ladder_generation.py`
- Test: 梯子出图报价现有的测试文件（先 `grep -rl ladder_generation tests`）

- [x] **Step 1：写失败的测试。** `tests/test_marketing_ladder_generation.py` 的 `FirstBatchSupplierTests`。首批用 Mage 的项目：梯子报价的 `image_provider`、`image_model` 是首批的，`images` 一步的单价是 Mage 的（换一个模型也跟着换）；这个工作区没有 Mage 的 Key 时是 `image_key_required`（别的工作区的 Key 不算）；价格没了是 `price_unavailable`；首批的模型不在清单里时，Mage 换成 Mage 的缺省模型，OpenAI 换成部署当前的模型；示例模式和没有首批的项目和今天一样；另一个工作区读不到这个项目的首批。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现**（F7）。
- [x] **Step 4：跑，预期通过。提交。**

### Task 3.5：页面

**Files:**
- Modify: `web/components/ideas/StartForm.tsx`、`web/hooks/ideas/useFirstBatch.ts`、`web/lib/domain-client/gateway.ts`（报价多两个查询参数）、`web/components/ideas/ReadingPage.tsx`、`web/components/tests/LadderMake.tsx`、`web/lib/i18n/domain-errors.ts`、两套 `ideas.json`、`tests.json`、`common.json`
- Modify（F9）：`web/hooks/ideas/useIdeasCommands.ts`（`draftFor` 带上 `combination_id`）、`web/hooks/ideas/useImageSettings.ts`（按广告记住设置）、`web/components/ideas/IdeasPage.tsx`、`EditAd.tsx`、`EditCopy.tsx`
- Modify: `app/providers/mage.py`（Mage 自己的三个拒绝码写成常量，页面的错误码检查才读得到）
- Create: `web/hooks/ideas/useFirstBatchImageChoice.ts`
- Test: `web/__tests__/components/ideas/start-page.spec.tsx`、`reading-page.spec.tsx`、`ideas-actions.spec.tsx`、`edit-ad.spec.tsx`、`web/__tests__/components/tests/ladder-make.spec.tsx`、`web/__tests__/hooks/ideas/use-image-settings.spec.tsx`（新）、`web/__tests__/lib/i18n/domain-errors.spec.ts`、`web/__tests__/domain-client/marketing-first-batch-contracts.spec.ts`

- [x] **Step 1：写失败的测试。**
  - 开始页：有两种可选时出现“用谁出图”，没选过时显示报价里的那一家；换一个，报价带着所选的再问一次，按钮上的总价变成新的；开始的请求带 `image_provider`、`image_model`；下次打开记得上次选的，而且不先问一次缺省的报价；只有一种可选时不出现，请求里不带这两个字段；记住的那一家后来不能选了就丢掉；没有 1K 价格的模型不列出来；读不到可选的供应商时照常用缺省开始。
  - 不能开始的原因：`image_key_required`、`provider_unavailable`，以及选了以后的 `price_unavailable`、`model_unavailable` 有自己的话，都能换一家。
  - 首批停下时按供应商说话：Mage 的 `credential_rejected`、`credential_required`、`quota_exhausted`、`moderation_blocked`、`mage_payment_required`、`mage_upload_failed`、`mage_429`、其余 `mage_<状态码>`；`provider_reported_failure` 的话不说“没有扣费”。OpenAI 的话不变。
  - 梯子：`image_key_required` 的话里是那个平台的名字。（准备草稿本来就用报价里的供应商和模型，没有改。）
  - `mage_429` 这样的码归到 `provider_http_error`。
  - 出某一张广告的请求带上 `combination_id`；按广告记住的设置排在这一版的、首批的前面。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现。** 两套文案，键一一对应。
- [x] **Step 4：`npm run verify`、`npm run inventory:licenses:check`。提交。**

### Task 3.6：文档

- [x] 设计 §5.9、§9 和本文“各块说明”对齐实际做法；上线文档“出图平台：Mage”的“已知的限制”把 20 个请求那一条改成实际做法，另加“首批用谁出图（#366）”一节（现状、要看的日志、已知的限制、回滚）。
- [x] `make verify`、`npm run verify`。提交，开 PR。

---

## P5：Krea 供应商

这一节在 #368 开工时（2026-12-21）写。开工前按维护者的规则先做了真实对比（记录只在本地 `data/measurements/`），维护者看过后决定接；对比同时就是这一块的真实调用核对（Task 5.1）。P4（Lovart）搁置中，这一块接在 P3 后面。

**这一块合并以后线上行为不变**：生产环境不配 `krea` 的价格，它就不进供应商名单，设置页也不显示 Krea 区块（和 Mage 同一条规则，Task 5.6）。

### 这一块的共同决定

**K1 先上架一个模型。** 设计 §5.2 写的是每个平台 2 到 3 个；维护者看过真实对比后定先上一个，其余的要加时各自先过一次真实调用。

| 我们的模型 id | 提交地址 | 每一档固定送的参数 | 收得下的比例 |
| --- | --- | --- | --- |
| `nano-banana-3`（默认） | `/generate/image/google/nano-banana-3` | `{"resolution": "1K"}`、`{"resolution": "2K"}` | `1:1`、`4:5`、`9:16`、`16:9`（平台的清单更长，这里只列我们会选的） |

**K2 参考图先上传再引用**（和设计第一版不同，已写回设计 §3.2、§5.5）。`image_urls` 每一项是链接、最长 1024 个字符，放不下 base64。每张参考图：`POST {KREA_BASE_URL}/assets`，带 Key，`multipart/form-data`，字段名 `file`，文件名 `reference-<序号>.<扩展名>`，类型是这张图自己的（JPEG、PNG、WebP 原样送，不转码）；回答 `200`，取 `image_url`。它必须是 `https` 开头、不超过 1024 个字符，否则算上传失败。上传失败一律 `not_dispatched`，不提交生成：`401` 是 `credential_rejected`，`402` 是 `quota_exhausted`，其余是 `krea_upload_failed`。**上传得到的链接不带 Key 就能打开**（真实调用里看到的），所以它只出现在提交的请求体里，不进 `handle`、`metadata`、`diagnostics`、异常的文字和日志。

**K3 提交。** `POST {KREA_BASE_URL}{提交地址}`，头 `Authorization: Bearer <key>`、`Accept: application/json`；请求体正好是 `prompt`、`aspect_ratio`、这一档的参数，有参考图时加 `image_urls`（顺序和 `request.reference_inputs` 一样）。平台拒绝不认识的字段，所以一个都不能多。没有幂等键：不带这个头，`idempotency_key_accepted is False`，`capabilities` 里 `accepts_idempotency_key=False`、`supports_result_lookup_by_request_id=True`。比例不在 K1 那一列里时，什么都不发，`not_dispatched`，`error_code == "krea_aspect_ratio_unsupported"`。

| 平台的回答 | 归类 | `error_code` |
| --- | --- | --- |
| `200`、`201`、`202`，`job_id` 是可用的请求号（`[A-Za-z0-9_-]{1,100}`，最长 100 个字符，因为存进 `provider_attempt_events.request_id`） | 受理 | |
| `2xx`，没有可用的 `job_id` | `may_have_dispatched` | |
| `401` | `not_dispatched` | `credential_rejected` |
| `402`（真实调用里看到的：API 余额为空，`{"status": 402, "message": …}`） | `not_dispatched` | `quota_exhausted` |
| `408`、`409`、`425` | `may_have_dispatched` | |
| 其余 `4xx`（`400`、`403`、`404`、`410`、`422`、`429`…） | `not_dispatched` | `krea_<状态码>` |
| `5xx`、超时、连接错误、其他状态码 | `may_have_dispatched` | |

`ProviderDispatchError` 一律用关键字参数，`message` 是固定的英文短句。`diagnostics` 只留 `http_status` 和平台的短错误码（回答里的 `code` 或 `error.code` 是 `[A-Za-z0-9_]{1,64}` 时），不留平台的原话。

**K4 查结果。** `handle == {"job_id": <请求号>}`。`collect` 先再检查一次请求号的形状，不符合就不发请求；然后 `GET {KREA_BASE_URL}/jobs/{job_id}`，带 Key。Key 只发给 `KREA_BASE_URL`。

| 状态 | 返回 |
| --- | --- |
| `backlogged`、`queued`、`scheduled`、`processing`、`sampling`、`intermediate-complete`、`finalizing` | `CollectPending(3.0)` |
| `completed`，`result.urls` 的第一项是 `https` 链接 | 下载这张图（**不带 Key**），`CollectFinished` |
| `completed`，没有图（没有 `result`、`urls` 为空） | `CollectFailed(code="krea_no_image", said="", charge="unknown")` |
| `failed` | `CollectFailed(code="krea_<error.code>", charge="none")`，`error.code` 不是短标识时是 `krea_failed`；`said` 是去掉地址、最多 300 字的 `error.message` |
| `cancelled` | `CollectFailed(code="krea_cancelled", said="", charge="none")` |
| 其余（`401`、`402`、`403`、`404`、`5xx`、网络问题、读不懂的回答、不认识的状态、第一项不是 `https` 链接、下载失败、下载到的不是图片或超过 50 MB） | 抛 `ProviderDispatchError`：这次没查到，下次再查 |

`reported == {"model": None, "outputs": <urls 的个数>, "charge": None}`：Krea 不报模型也不报扣费，所以没有 `usage_reported` 事件，成功按上限结算（D5）。失败按文档“失败和取消的任务不收费”记 `charge="none"`、释放预留；**这一条还没有用账单核对过**（上线门槛 1）。结果图的地址不进 `handle`、`metadata`、`reported`、`said`、异常和日志。

**K5 等待。** `single_wait_seconds = 0.0`，没出完时建议 3 秒后再查，`total_wait_seconds = 1800.0`（真实调用里 12 到 41 秒出完；结果链接保留多久文档没写，所以一查到完成就下载）。

**K6 同时在等的图。** `max_in_flight = 4`。Krea 的并发上限按模型、按账号、按套餐定，数字没有公布；超过时回 `429`（`not_dispatched`，不自动重发）。4 是保守的数，真实调用核对并发以后再调。

**K7 画布。** `canvas_fit.FIT_TO_OUTPUT` 加 `krea`：真实调用里 1K 的 4:5 回来是 895×1120（差不到 1%，原样交付），别的模型回过 912×1152，所以按拿回来的图量。发给 Krea 的说明里不加写给 OpenAI 的 `Frame:` 画布说明。

**K8 保存 Key 时一定检查**（`CHECKED_PROVIDERS`、`ALWAYS_CHECKED` 都加 `krea`）：`GET {KREA_BASE_URL}/jobs?limit=1`，带 Key，是不花钱的读取。`200` 且回答是 JSON → `valid`；`401` → `rejected` / `key_invalid`；`403` → `rejected` / `access_denied`；超时、连接错误、`429`、`5xx`、其余 → `unavailable`。Krea 没有查余额的接口，所以这次检查说明不了余额够不够；设置页把这一点和“API 余额和网页端额度分开”写明。

**K9 钱和显示。** 美元计价，`web/lib/ideas/platform-units.ts` 不加 Krea。价格只在部署配置里（`MARKETAI_GENERATION_MAX_COSTS_JSON["krea"]["nano-banana-3"]["1K" | "2K"]`），按“带满参考图”量到的扣费定；`.env.example` 的例子加一段 `krea`，写明数字只是例子。

### Review Focus（这一块）

1. **API 余额为空**（和网页端额度分开，客户最容易撞上）：提交回 `402` → 没有发出、预留释放，页面的说法点名 Krea 的 API 余额。测试在 Task 5.3、Task 5.5。
2. **参考图传到一半失败**：第二张上传失败时不提交生成，是“没有发出”。测试在 Task 5.2。
3. **拿回来的图不是 4:5，或是 WebP**：量比例后适配；WebP 能照常存下来。测试在 Task 5.2、Task 5.3。
4. **平台说完成了，但没有图，或链接不是 `https`**：前者是终局失败（`krea_no_image`），后者下次再查。测试在 Task 5.2。
5. **等结果期间令牌失效**（个人令牌的主人离开了 Krea 工作区）：`collect` 得到 `401` 不是失败，接着查到总时限。测试在 Task 5.2。

### Task 5.1：真实调用核对（已完成）

- [x] 2026-12-21，维护者同意后：上传 2 张参考图，4 个模型各提交 2 次（每个请求只发一次），7 张出图、1 张平台回答失败（`content_policy`）。对照设计 §3.2 的结果记在 #368 的评论里，不相符的地方已写回设计（§3.2 表和表后、§5.2、§5.5、§5.7）和本节。
- [ ] **没有核对的**（上线门槛 1，见 Task 5.6）：每张图的实际扣费、失败的任务是否不收费、带满参考图（5 张）时的价格、并发上限，以及适配代码自己的第一次真实调用（上面的核对是用单独的本地脚本做的，那时 `app/providers/krea.py` 还不存在）。

### Task 5.2：收发格式

**Files:**
- Create: `app/providers/krea.py`
- Modify: `app/config.py`（`KREA_BASE_URL = os.getenv("KREA_BASE_URL", "https://api.krea.ai").rstrip("/")`，放在 `MAGE_BASE_URL` 下面）、`.env.example`（一行注释掉的 `KREA_BASE_URL` 例子）
- Test: `tests/test_provider_krea.py`（搭法照 `tests/test_provider_mage.py`：`httpx.MockTransport`，记下收到的每个请求）

**Interfaces:**
- Consumes: D2（`app/providers/deferred.py`）、`ProviderCallRequest`、`ProviderDispatchError`、`ProviderCapabilities`（`app/providers/adapter.py`）、`validated_reference_inputs` 和 `reference_delivery_metadata`（`app/providers/base.py`）。先读 `app/providers/mage.py`：结构、超时、`_refuse`、`_picture`、`said` 的清理照它的做法。
- Produces：

```python
@dataclass(frozen=True)
class KreaModel:
    path: str                       # 提交地址（K1）
    params: dict[str, dict]         # {"1K": {...}, "2K": {...}}
    aspect_ratios: frozenset[str]   # K1 的最后一列

MODELS: dict[str, KreaModel]        # 只有 "nano-banana-3"
POLL_SECONDS = 3.0

class KreaProvider(DeferredImageProvider):
    name = "krea"; label = "Krea"; supports_ref = True
    models = list(MODELS); default_model = "nano-banana-3"
    single_wait_seconds = 0.0; total_wait_seconds = 1800.0; max_in_flight = 4
    def __init__(self, transport: httpx.AsyncBaseTransport | None = None): ...
    def available(self) -> bool: return False     # 只用工作区绑定的 Key
```

- [x] **Step 1：写失败的测试。**
  - `test_submit_sends_bearer_key_and_exactly_the_listed_fields`：`POST {base}/generate/image/google/nano-banana-3`；`Authorization: Bearer <key>`；没有 `Idempotency-Key` 头；请求体正好是 `prompt`、`aspect_ratio`、`resolution`（没有参考图时没有 `image_urls`）；`SubmittedCall.request_id` 是 `job_id`，`handle == {"job_id": …}`，`idempotency_key_accepted is False`，`metadata == reference_delivery_metadata(request.reference_inputs)`。
  - `test_each_tier_sends_its_own_resolution`：1K、2K。
  - `test_references_are_uploaded_then_referenced_in_order`：两张 JPEG 加一张 PNG。每张一次 `POST /assets`，multipart 里只有一个字段 `file`，内容是这张图的原始字节、类型是它自己的，带 Key；生成请求的 `image_urls` 是三次回答里的 `image_url`，顺序不变。
  - `test_a_webp_reference_is_uploaded_as_it_is`：WebP 原样上传（`image/webp`），`metadata` 里的哈希是原始字节的。
  - `test_a_failed_upload_is_not_dispatched_and_no_generation_is_sent`（Review Focus 2）：参数化：第二张上传回 `401`（`credential_rejected`）、`402`（`quota_exhausted`）、`500`、连接错误、回答缺 `image_url`、`image_url` 不是 `https`、超过 1024 个字符（后五种是 `krea_upload_failed`）。每种都是 `not_dispatched`，传输层没有收到 `/generate/`。
  - `test_an_unlisted_aspect_ratio_is_refused_before_any_request`：`aspect_ratio="3:2"` → `not_dispatched`，`krea_aspect_ratio_unsupported`，一次请求都没有。
  - `test_submit_refusals_are_not_dispatched`：K3 表里每一行 `not_dispatched`，核对 `error_code` 和 `diagnostics`（有 `http_status`；回答带短错误码时有它；没有平台的原话）。`402` 用真实调用里看到的回答形状。
  - `test_a_lost_or_broken_submit_may_have_dispatched`：超时、连接错误、`500`、`502` 回的不是 JSON、`200` 但没有 `job_id`、`200` 但 `job_id` 里有 `/`、`302`、`409`。
  - `test_collect_maps_states`：K4 表逐行。`completed`：下载请求没有 `Authorization` 头，`output_bytes` 是下载到的字节，`reported == {"model": None, "outputs": 1, "charge": None}`。`failed`（真实调用里看到的 `{"code": "content_policy", "message": …}`）：`code == "krea_content_policy"`，`charge == "none"`。`cancelled`：`krea_cancelled`。`completed` 但没有 `result`、`urls` 是空数组（Review Focus 4）：`krea_no_image`，`charge == "unknown"`。
  - `test_said_keeps_the_platforms_words_without_addresses`：`error.message` 里有 `https://…` 时 `said` 里没有它，长度不超过 300。
  - `test_collect_download_failure_is_not_a_failure`：状态是 `completed`，但下载超时、`503`、回的是空内容、回的不是图片、第一项不是 `https` 链接（Review Focus 4）→ 抛 `ProviderDispatchError`。
  - `test_collect_lookup_problems_are_raised_not_answered`（Review Focus 5）：`401`、`402`、`403`、`404`、`500`、连接错误、回的不是 JSON、状态是不认识的词。
  - `test_collect_never_sends_a_request_for_a_malformed_job_id`：`handle` 里的 `job_id` 带 `/` 或不是字符串时抛 `ProviderDispatchError`，传输层没有收到请求。
  - `test_a_webp_picture_is_delivered`（Review Focus 3）：平台回的是 WebP 时 `CollectFinished`。先看主路径存图时认哪些类型（`paid_execution` 里交付那一段）：认 WebP 就原样返回；不认就在 `collect` 里转成 PNG，并让这条测试核对转出来的像素和原图一样。
  - `test_key_and_addresses_never_leave_the_request`：跑一遍带参考图的受理、完成、失败和各种拒绝，把 `handle`、`metadata`、`reported`、`said`、每个异常的 `str()`、`diagnostics` 和这期间的日志拼成一段文字：里面没有 Key、没有上传得到的链接、没有结果图的链接。
  - `test_image_tool_request_is_refused`、`test_without_a_key_nothing_is_sent`：照 Mage 的同名测试。
  - `test_krea_has_no_platform_key_and_waits_by_deferring`：`available() is False`，`deferred is True`，`single_wait_seconds == 0.0`，`total_wait_seconds == 1800.0`，`max_in_flight == 4`，`default_model == "nano-banana-3"`，`capabilities.accepts_idempotency_key is False`。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现 `app/providers/krea.py`。** `httpx.AsyncClient(transport=self._transport, trust_env=False, follow_redirects=False)`；调接口的超时 30 秒，上传和下载 60 秒；下载超过 50 MB 当作下载失败。测试里的假 Key 写成 `b"fixture-krea-key"` 这类字节（CI 的密钥扫描会拦像真的字符串）。模块开头的说明写清 K2、K3、K4。
- [x] **Step 4：跑，预期通过。再跑 `cd web && npx jest __tests__/locales/error-codes.spec.ts __tests__/lib/i18n/domain-errors.spec.ts`。提交。**

### Task 5.3：登记成可选的供应商；画布；首批

**Files:**
- Modify: `app/providers/router.py`、`app/generation/selection.py`（`PROVIDERS`）、`app/generation/canvas_fit.py`（`FIT_TO_OUTPUT`）、`app/marketing/api.py`、`app/marketing/feedback.py`、`app/marketing/ideas_contracts.py`（三处）、`app/marketing/first_batch_api.py`、`app/schemas.py`（注释）、`.env.example`（价格例子加 `krea`）
- Modify（生成的）：`contracts/openapi/marketai-domain-v1.json`、`web/lib/domain-client/generated/`（用 `scripts/generate_all.sh`，先读它；它跑完之前不要开始前端的检查）
- Test: 新建 `tests/test_krea_image_path.py`（搭法照 `tests/test_mage_image_path.py`，Key 绑在 `provider="krea"` 上，价格配置里加 `krea`，平台用 `KreaProvider(transport=假传输)`）；`tests/test_marketing_provider_choice.py`、`tests/test_generation_selection.py`、`tests/test_generation_canvas_fit.py` 里列举供应商的地方

- [x] **Step 1：写失败的测试**（每条照 `tests/test_mage_image_path.py` 里对应的那条，名字里的 `mage` 换成 `krea`）：
  - `test_krea_is_offered_only_with_a_bound_key_and_a_price`；`test_krea_cannot_use_another_workspaces_key`；`test_member_cannot_bind_a_krea_key`。
  - `test_krea_is_not_on_the_other_image_path`：`PLATFORM_ADAPTER_REGISTRY` 里没有 `krea`；`GET /api/providers` 里没有；`POST /api/runs` 带 `provider="krea"` 被拒绝。
  - `test_krea_preview_is_admitted_without_joining_the_registry`；OpenAI 和 Mage 的预览和以前逐字节一样。
  - `test_krea_draft_runs_through_the_deferred_path`：第一次运行上传参考图、提交并抛 `StillWaiting`（等 3 秒）；第二次运行取回图片，条目 `succeeded`；全程只有一次 `/generate/`，没有 `Idempotency-Key`；证据里供应商是 `krea`、有 `job_id`；没有 `usage_reported` 事件。
  - `test_an_empty_api_balance_releases_the_reservation`（Review Focus 1）：提交回 `402` → 条目 `failed`，`error_summary` 以 `provider_rejected: quota_exhausted` 开头，预留释放。
  - `test_a_failed_krea_generation_releases_the_reservation`：`failed`、`content_policy` → `error_summary == "provider_reported_failure: krea_content_policy"`，预留释放。
  - `test_correction_with_krea_sends_the_ad_image_as_a_reference`；`test_krea_offers_no_image_tools`；`test_a_retried_krea_item_is_never_submitted_twice`。
  - `test_a_krea_picture_off_the_chosen_ratio_is_fitted_and_recorded`（912×1152 → 适配并留证据）；`test_a_krea_picture_within_one_percent_is_stored_byte_for_byte`（895×1120）；`test_the_text_sent_to_krea_has_no_frame_note`（Review Focus 3）。
  - `test_a_first_batch_can_be_quoted_and_started_with_krea`：照 #366 给 Mage 写的那条（先 `grep -n "mage" tests/test_marketing_first_batch*.py tests/test_first_batch*.py`）；没有 Key 或没有价格时拒绝并说明缺什么。
  - `tests/test_generation_canvas_fit.py`：`test_only_listed_providers_are_measured` 的清单加 `krea`。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现。** `router._PROVIDERS` 加 `KreaProvider()`（放在 `MageProvider()` 后面）；名单各加 `"krea"`（放在 `"mage"` 后面）。`selection.has_prompt_rule` 不动：Krea 没有关于说明文字的规则。
- [x] **Step 4：跑，预期通过。`rm -rf data` 以后跑 `tests/test_krea_image_path.py`、`tests/test_mage_image_path.py`、`tests/test_deferred_image_call.py` 和上面改过的测试文件。重新生成接口说明和前端的领域客户端，生成结果一起提交。跑 `cd web && npx jest __tests__/locales/error-codes.spec.ts __tests__/lib/i18n/domain-errors.spec.ts`。提交。**

### Task 5.4：保存 Key 时检查

**Files:**
- Modify: `app/entitlements/provider_key_check.py`
- Test: `tests/test_provider_key_check.py`，以及测 Key 保存接口的现有测试（先 `grep -rln "mage" tests | xargs grep -ln "provider_key_rejected"`）

- [x] **Step 1：写失败的测试**（照文件里 Mage 的几条）：K8 的每一种回答；Key 里有请求头装不下的字符 → `rejected` / `key_invalid`，没有请求发出；日志和审计证据里没有 Key、没有 Krea 的原话，`provider` 是 `krea`；接口：Member 保存或更换 Krea 的 Key 在检查之前就被拒绝；保存 `provider="krea"` 的 Key 不带 `verify` 也检查，被拒绝时回 `422 provider_key_rejected`、`params == {"provider": "krea", "reason": …}`、什么都没存，查不了时回 `503 provider_key_check_unavailable`、什么都没存。OpenAI、Gemini、Seedream、Mage 的行为不变。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现 `_check_krea`；`check_key` 多一个分支；两份名单加 `krea`。**
- [x] **Step 4：跑，预期通过；跑前端的错误码检查。提交。**

### Task 5.5：设置页、出图设置和按 Krea 说话的原因

**Files:**
- Modify: `web/components/workspace/ProviderCredentialsSection.tsx`（`PROVIDERS` 加 `{ provider: 'krea', credentialKey: 'krea_api_key', copyKey: 'provider-krea', bindingScope: 'generation' }`；显示规则和按原因说话的地方照 Mage 的做法扩到 Krea）、`web/components/workspace/MarketingWorkspace.tsx`（供应商的类型）、`web/components/ideas/ReadingPage.tsx`（`STEP_FAILED_WHY`）、`web/lib/i18n/domain-errors.ts`（如果 Mage 的码在里面登记过）、`web/locales/{zh-CN,en}/{settings,common,ideas}.json`
- Test: 这几个组件现有的测试文件（`web/__tests__/components/workspace/ProviderCredentialsSection.spec.tsx` 等）；`web/__tests__/lib/ideas/platform-units.spec.ts` 加一条“Krea 没有换算单位”

文案（中文；英文一一对应）：

- `provider-krea`：“Krea”；`provider-krea-add`：“添加 Krea 密钥”；`provider-krea-source`：“你的 Krea 账号”。
- `provider-krea-terms`：“用你自己的 Krea 账号出图。图片和产品照片会进入你的 Krea 账号，Krea 怎么使用这些内容见它的<terms>使用条款</terms>。”，链接 `https://www.krea.ai/terms`（新窗口，`rel="noreferrer noopener"`）。
- `provider-krea-hint`：“在 Krea 的 API Keys 页创建令牌。Krea 的接口用单独的 API 余额，和网页端的额度分开，要先在 Krea 的 API 账单页充值。保存时会向 Krea 查一次令牌（不花钱），查不出余额够不够。”
- `krea-key-invalid`：“Krea 不认识这个密钥，没有保存。请确认粘贴的是完整的令牌。”；`krea-key-access-denied`：“Krea 拒绝了这个账号的访问，没有保存。请确认这个 Krea 工作区已经开通 API 访问。”；`krea-key-check-unavailable`：“暂时查不了这个密钥，没有保存。请稍后再试。”
- `image-provider-name-krea`：“Krea”。
- `error-krea_upload_failed`：“产品照片没能传给 Krea，所以这张图没有发出，也没有扣费。可以重出；还是这样的话，请告诉管理员。”
- 余额不足（Review Focus 1）：页面在首批停下的原因上用键 `stop-why-krea-quota`，文字：“Krea 的 API 余额不足，所以这些图没有被受理，也没有扣费。API 余额和 Krea 网页端的额度是分开的；在 Krea 的 API 账单页充值后可以重试。”单张图失败时仍然用通用的说法：页面在那里不知道是哪个供应商，也没有让任何回答多一个字段。

- [x] **Step 1：写失败的测试。** 设置页出现 Krea 区块（文案和链接如上）；部署没配 Krea 的价格、工作区也没有 Krea 的 Key 时不显示（照 Mage 的同一条测试）；已绑定 Krea 密钥时显示更换和移除、没有输入框（密钥这一栏只给 Owner 画，所以原先写的“Member 看到已绑定”换成了这一条；Member 不能绑定或更换 Krea 的 Key，由 API 一层证明，见 Task 5.3 和 5.4）；保存被拒绝时按原因说话（三种）；出图设置选了 Krea 时只显示美元、没有换算的单位；两套文案键一一对应，都有 `image-provider-name-krea`；首批因为 Krea 的余额不足或上传失败停下时，页面的原因点名 Krea。
- [x] **Step 2：跑，预期失败。**
- [x] **Step 3：实现。**
- [x] **Step 4：`npm run verify`、`npm run inventory:licenses:check`，预期通过。提交。**

### Task 5.6：上线文档和三道门槛

**Files:**
- Modify: `docs/product/ai-marketing-production-release.md`（“出图平台：Mage（#365）”后面加“出图平台：Krea（#368）”）

- [x] **Step 1：写这一节。** 现状（不配价格就不可选，线上行为不变）；三道门槛的状态：1 真实调用核对**过了一部分**（2026-12-21：上传、提交、轮询、下载、余额为空的 `402`、平台回答失败都见过；没核对的五项见 Task 5.1），2 条款**没有过**，3 价格**没有过**（按 Krea 用量页上“带满参考图”的实际扣费定，1K、2K 各一个数；按意见重出多一张参考图）；部署后验证；要看的日志和告警（和 Mage 相同的三条）；已知的限制（Krea 不报扣费，成功按上限结算；失败按“不收费”释放预留，这一条没用账单核对过；上传的产品照片和结果图的链接不带 Key 就能打开；API 余额和网页端额度分开，查不了余额；并发上限没有公布，同时在等的图最多 4 张；个人令牌的主人离开 Krea 工作区后令牌失效；Krea 账号如果开了自动充值，余额不足时 Krea 会扣客户的卡；Run 页“重试失败条目”和 Mage 一样用不了）；回滚（把 `krea` 从价格配置里拿掉）。
- [ ] **Step 2：`make verify`、`npm run verify`。提交，开 PR。**

### 做的过程中定下的

- 请求号最长 100 个字符，和 `provider_attempt_events.request_id` 一致（已写进 K3）。
- `krea_aspect_ratio_unsupported` 没有对应的页面文字：产品只提供 K1 列出的四种比例，用户选不到别的。
- Task 5.5 的“Member 看到已绑定而没有输入框”换成“已绑定 Krea 密钥时显示更换和移除、没有输入框”，因为密钥这一栏只给 Owner 画；Member 不能绑定或更换 Krea 的 Key 由 API 一层证明（Task 5.3、5.4）。
- 不让图片平台的日志行带出私有地址的过滤器现在放在 `app/providers/private_log.py`，Mage 和 Krea 共用，不论先导入哪一个都只装一次。
- `_key`、`_download`、`_picture`（和它们周围的小函数）在 `mage.py` 和 `krea.py` 里各有一份，Krea 的路径测试也借用 Mage 的测试脚手架；这两处都要在做下一个平台（#369）时合并成共用的，在那之前改了一份要在另一份里同样改。
