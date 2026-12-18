# 接入出图平台 · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mage、Krea、Leonardo、Lovart 各自作为一个出图供应商接进营销和新开头的出图路径，用客户自己的 Key；首批用谁出图可以选。

**Architecture:** 这些平台都是先提交、过一会儿才出图，所以先在主出图路径（`app/generation/paid_execution.py`）里加一段共用办法：平台受理后立刻把请求号记成一条事件，没等到结果就把任务推迟、之后凭请求号接着查，绝不再提交。每个平台只写自己的收发格式（`app/providers/<平台>.py`），实现同一个“提交 / 查结果”接口。不加开关：一个平台只有在工作区绑定了 Key、并且部署里配了价格时才可选。

**Tech Stack:** FastAPI、SQLAlchemy、后台 Worker（`app/platform/jobs.py`）、httpx；Next.js pages router、SWR、next-i18next、Jest。

**Spec:** [`docs/superpowers/specs/2026-12-18-image-platform-suppliers-design.md`](../specs/2026-12-18-image-platform-suppliers-design.md)

**这份计划怎么用：** 拆成 8 块。一块对应一个 GitHub Issue、一个分支、一个 PR，按顺序做，不并行（它们改同一批清单）。本文给出全部分块、块与块之间的接口，以及 P0–P2 的逐步计划；P3–P6 和 Z 在开工时再写逐步计划，写的时候以本文“各块说明”和 P1 定下的接口为准。设计 §7 的第 1 步在这里是 P1 加 P2 两块：共用办法单独一块，可以不依赖任何真实平台先合并。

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
- P1 有一个迁移：供应商调用事件的类型在数据库里是一张固定名单（`ck_provider_attempt_event_type`），加 `provider_accepted` 要放宽它，文件是 `zzzb364a1b2c3_provider_accepted_event.py`（只放宽，旧版本照常运行；有这种事件时拒绝降级）。任务行不用改。P2 预计不需要迁移。以后需要时：文件名 `zzz` + 下一个字母 + Issue 编号 + `a1b2c3`，下一个字母是 `c`，开工时先确认。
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
| P2 | #365 | Mage 供应商：真实调用核对、收发格式、登记、`@` 检查、Key 检查、设置页 | P1 | §3.2、§5.2–§5.8、§5.10 |
| P3 | #366 | 首批用谁出图可以选；梯子测试的新图跟首批 | P2 | §5.9 |
| P4 | #367 | Lovart 供应商；费用例外的 ADR 和费用契约修订 | P3 | §4.4、§5.6–§5.8、§5.10 |
| P5 | #368 | Krea 供应商 | P4（只依赖 P1 的接口；排在后面是为了不并行） | §3.2、§5.8 |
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

**D8 平台的计价单位只在前端显示。** `web/lib/ideas/provider-billing.ts` 里一张静态表（P2 加 `mage: { unit: 'gems', perUsd: 1000 }`），预览用它把美元上限换算成点数显示。接口不加字段。

## 各块说明（P3 起开工时再写逐步计划）

### P3 首批用谁出图可以选；梯子测试的新图跟首批

- `first_batch.image_choice(mode)` 改为接受这次选择；开始首批的命令多两个可选字段 `image_provider`、`image_model`，缺省是今天的 OpenAI 默认模型。选择存进批次的 `progress_json["image"]`（今天已经存在这里），继续时读它，不换。
- 所选的没有 Key、不在供应商目录里可用（`selection.provider_catalog` 的 `available`）或没有价格：拒绝开始，错误码说明缺什么。
- `ladder_generation.py` 的报价和 `web/hooks/tests/useLadderMake.ts` 的准备，改为读这个项目首批的 `progress_json["image"]`；那个供应商不再可选时沿用现有回退（`first_batch.py` 里 `_offered` 那一行），不改。
- 前端：确认总价那一步多一个“用谁出图”的选择，列出目录里可用的供应商和模型，记住这个工作区上一次的选择（照 `useImageSettings.ts` 的做法存在浏览器里）；总价随选择重算。
- Mage 首批里说明带 `@` 的图：P2 已经让它在出图那一步记为“没有发出”；P3 的测试要证明这样一张图不会让整批停住。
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
- Krea：每个模型一个提交地址，`job_id` 作请求号，`GET /jobs/{job_id}` 查；参考图随请求送；不报扣费，成功按上限结算，失败 `charge="none"`（文档写明失败不收费，P5 的真实调用要核对）；价格按“带满参考图”配置。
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

def test_past_the_total_wait_the_item_is_uncertain(self):
    ... 受理事件的 accepted_at 早于 total_wait_seconds ...
    assert self._item(item_id).state == "uncertain" and platform.collects == 0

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
    - `utcnow() - accepted.accepted_at > total_wait_seconds`：走原来的“记为不确定”。
    - 否则返回 `{"resume": accepted, "attempt_id": accepted.attempt_id, "reservation_id": accepted.reservation_id, "run_id": run.id, "recipe": recipe, "credential_scope": ..., "prompt": None}`，不新开调用、不改条目状态。凭据打不开时 `credential_scope` 给一个产出 `None` 的上下文，不抛错、不改状态。
    - `_prepare` 需要知道平台对象：给它加一个仅限关键字的参数 `provider=None`，`execute_run_item` 传进来。
  - `execute_run_item`：`prepared.get("resume")` 存在时跳过 `submit` 和 `record_acceptance`，直接 `wait_for(provider, resume.handle, credential, ...)`；凭据是 `None` 时不调 `collect`，直接抛 `StillWaiting(60)`。成功时用 `resume` 里的 `request_id`、`metadata`、`idempotency_key_accepted` 组 `result`。
  - `StillWaiting` 不进 `execute_run_item` 里通用的 `except Exception`（那里会把条目记成不确定）。
  - `worker_runtime.py`：在 `except Exception` 之前加 `except StillWaiting as waiting: jobs.defer(job.context, job.id, self.owner, code="waiting_on_provider", detail="在等平台出图", delay_seconds=waiting.retry_after)`。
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

### Task 2.1：真实调用核对（门槛，要维护者同意）

**Files:**
- Create（只在本地，不进仓库）：`data/measurements/mage/check.py`、`data/measurements/mage/results/`

- [ ] **Step 1：向维护者要同意**：说明要做的调用（见 Step 3）和预计花费（按设计 §3.2 的价目，几次 1K 出图合计不到 1 美元的 Gem），等他在聊天里说可以。Key 由他自己放到 `data/measurements/mage/mage.key`（或终端里粘贴），不经过聊天。
- [ ] **Step 2：不花钱的两次读取**：`GET /v1/account`（余额、鉴权方式）、`GET /v1/architectures`（每个模型的字段、默认值、每一档的 Gem 价）。把原始回答存进 `results/`。
- [ ] **Step 3：四次出图**，每次只发一遍、不重试，图片和文案都是虚构的 Acme Charge：
  1. 纯文字，4:5，1K：记下提交的回答（状态码、请求号、状态地址）、查结果的回答、图的像素尺寸、`billing.gems_charged`、从提交到完成的秒数。
  2. 同一个请求、同一个 `Idempotency-Key` 再提交一次：确认拿回的是同一个请求号、没有第二次扣费（余额对比）。
  3. 带 3 张产品照加 1 张 Logo（签名上传）：记下上传的步骤和字段、参考图字段名。
  4. 说明里带 `@acme`：确认是提交时就被拒绝（状态码和错误码）。
- [ ] **Step 4：写核对结果** `data/measurements/mage/findings.md`：设计 §3.2 里 Mage 那一列逐格写“相符 / 不相符（实际是什么）”；定下上架的 2 到 3 个模型（条件：设计 §5.2），每个模型 1K、2K 各用哪组参数、各多少 Gem；定 `single_wait_seconds` 和 `total_wait_seconds`（建议起点 120 和 1800，按量到的时长调整）；记下每个模型 4:5 的实际像素，不是 4:5 的在 Task 2.3 里登记进 `canvas_fit.RENDERED_CANVAS`。
- [ ] **Step 5：有不相符的地方，先改设计文档 §3.2 和本计划后面的任务，再继续。**

### Task 2.2：收发格式

**Files:**
- Create: `app/providers/mage.py`
- Modify: `app/config.py`（`MAGE_BASE_URL = os.getenv("MAGE_BASE_URL", "https://api.mage.space/v1")`）
- Test: `tests/test_provider_mage.py`（用 `httpx.MockTransport`，照 `tests/test_image_provider_faults.py` 的做法）

**Interfaces:**
- Consumes: D2。
- Produces：

```python
@dataclass(frozen=True)
class MageModel:
    architecture: str               # 提交地址里的那一段
    model_id: str                   # 请求体里的 model_id
    label: str                      # 页面上的名字，以“（经 Mage）”结尾
    params: dict[str, dict]         # {"1K": {...}, "2K": {...}}：这一档固定送的参数（Task 2.1 定）
    primary_image_field: str | None
    more_images_field: str | None

MODELS: dict[str, MageModel]        # 键是我们的模型 id，用 Mage 的 model_id

def unsupported_handle(prompt: str) -> str | None      # 返回第一处 "@字母…"，没有就是 None

class MageProvider(DeferredImageProvider):
    name = "mage"; label = "Mage"; supports_ref = True
    models = list(MODELS); default_model = <Task 2.1 定的第一个>
```

- [ ] **Step 1：写失败的测试**（请求和回答的具体字段以 Task 2.1 的记录为准，下面是要钉住的行为）：
  - `test_submit_sends_bearer_key_idempotency_key_and_fixed_params`：`POST {base}/{architecture}/generate`；`Authorization: Bearer <key>`；`Idempotency-Key` 等于 `request.idempotency_key`；请求体含这一档的 `params`、`aspect_ratio`、`prompt`；返回的 `SubmittedCall.request_id` 是平台的请求号，`handle == {"status_url": ...}`，`idempotency_key_accepted is True`，`metadata` 含 `reference_delivery_metadata(inputs)` 的两项。
  - `test_references_are_uploaded_then_referenced_in_order`：产品照在前、Logo 最后；每张都先走上传；上传失败抛 `not_dispatched`，并且没有发出生成请求。
  - `test_handle_in_prompt_is_refused_before_any_request`：`prompt` 里有 `@acme` 时抛 `ProviderDispatchError(dispatch_certainty="not_dispatched")`，`error_code == "mage_handle_in_prompt"`，传输层一次请求都没收到。`unsupported_handle("mail a@b.example")` 返回 `"@b"`；`unsupported_handle("50% @ 9am")` 返回 `None`。
  - `test_submit_refusals_are_not_dispatched`：参数化 400、401、402、403、422、429。
  - `test_submit_timeout_or_5xx_may_have_dispatched`。
  - `test_collect_maps_states`：`queued`、`in_progress` → `CollectPending`；`completed` → 下载第一张图，`CollectFinished`，`reported == {"model": ..., "outputs": n, "charge": {"unit": "gems", "amount": "9", "usd": "0.009"}}`（`usd` = Gem 数 ÷ 1000）；`failed` → `CollectFailed(code="mage_failed", charge="reported", ...)`；`cancelled` → `CollectFailed(code="mage_cancelled", charge="reported", ...)`。
  - `test_collect_download_failure_is_not_a_failure`（Review Focus 5）：状态是 `completed` 但图片下载超时或 5xx 时，`collect` 抛 `ProviderDispatchError`，不返回 `CollectFailed`。
  - `test_key_never_appears_in_handle_metadata_or_errors`。
  - `test_image_tool_request_is_refused`：`request.edit_operation` 不为空时 `not_dispatched`。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现 `app/providers/mage.py`。** `httpx.AsyncClient`，构造函数可注入 `transport`；`available()` 恒为 `False`（没有平台自己的 Key，只用工作区绑定的）；`single_wait_seconds`、`total_wait_seconds` 用 Task 2.1 定的值。
- [ ] **Step 4：跑，预期通过。提交。**

### Task 2.3：登记成可选的供应商

**Files:**
- Modify: `app/providers/router.py`、`app/generation/selection.py`（`PROVIDERS`）、`app/marketing/api.py`、`app/marketing/feedback.py`、`app/marketing/ideas_contracts.py`（四处 `Literal`）、`app/schemas.py`（注释）、`.env.example`（`MARKETAI_GENERATION_MAX_COSTS_JSON` 的例子加 `mage`）
- Test: `tests/test_marketing_provider_choice.py`、`tests/test_generation_selection.py`、`tests/test_generation_capabilities.py`

- [ ] **Step 1：写失败的测试。**
  - `test_mage_is_offered_only_with_a_bound_key_and_a_price`：没绑 Key → 目录里 `mage` 的 `available is False`、`unavailable_reason == "credential_required"`；绑了 Key 但没配价格 → `"price_unavailable"`；两样都有 → 可用，`maximum_costs` 等于配置里的数。
  - `test_mage_cannot_use_another_workspaces_key`：工作区 A 绑了 Key，工作区 B 的目录里 `mage` 不可用，B 直接提交 `provider="mage"` 的草稿被拒绝。
  - `test_member_cannot_bind_a_mage_key`：照现有 Key 绑定的权限测试。
  - `test_mage_is_not_on_the_other_image_path`：`capabilities.PLATFORM_ADAPTER_REGISTRY` 里没有 `mage`。
  - `test_mage_draft_runs_through_the_deferred_path`：用 `MageProvider(transport=假传输)` 走完一张图，条目 `succeeded`，素材版本的证据里供应商是 `mage`。
  - `test_correction_with_mage_sends_the_ad_image_as_a_reference`：按意见重出选 Mage 时，草稿能准备出来，提交给平台的参考图里有这张广告图。
  - `test_mage_offers_no_image_tools`：`image_tools.supported_tools("mage", model) == []`；用 Mage 做放大、去背景、擦除的请求被拒绝。Mage 出的图用 OpenAI 的图片工具处理照常可以。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** `router._PROVIDERS` 加 `MageProvider()`；五处名单各加 `"mage"`。
- [ ] **Step 4：跑，预期通过。重新生成前端的领域客户端**（`web/lib/domain-client/generated/`，用仓库里现有的生成脚本；先看 `web/package.json` 和 `Makefile` 找到它），把生成结果一起提交。

### Task 2.4：预览时拒绝带 `@` 的说明

**Files:**
- Modify: `app/generation/selection.py`（`resolve_selection`）、`web/lib/i18n/domain-errors.ts`、两套文案
- Test: `tests/test_generation_selection.py`

- [ ] **Step 1：写失败的测试** `test_mage_preview_refuses_a_prompt_with_a_handle`：供应商是 `mage`、说明里有 `@acme` 时 `resolve_selection` 抛 `SelectionError`，`code == "prompt_handle_not_supported"`；同一个说明换成 `openai` 不抛。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** 供应商是 `mage` 时对最终的出图说明调 `mage.unsupported_handle`。文案（中文）：“Mage 会把“@”后面的字母当成引用，这段说明里有 {{handle}}。请改文案，或换一个供应商出这张图。”
- [ ] **Step 4：跑，预期通过。提交。**

### Task 2.5：保存 Key 时检查

**Files:**
- Modify: `app/entitlements/provider_key_check.py`
- Test: `tests/test_provider_key_check.py`

- [ ] **Step 1：写失败的测试**（照文件里 OpenAI 的几条）：`GET {MAGE_BASE_URL}/account` 返回 200 → `valid`；401 → `rejected` / `key_invalid`；403 → `rejected` / `access_denied`；超时、429、5xx → `unavailable`；日志和审计证据里没有 Key。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** `CHECKED_PROVIDERS` 加 `"mage"`；按供应商分派到各自的检查函数。OpenAI 的行为和测试不变。
- [ ] **Step 4：跑，预期通过。提交。**

### Task 2.6：设置页和出图设置

**Files:**
- Modify: `web/components/workspace/ProviderCredentialsSection.tsx`（`PROVIDERS` 加 `{ provider: 'mage', credentialKey: 'mage_api_key', copyKey: 'provider-mage', bindingScope: 'generation' }`）、`web/locales/zh-CN/settings.json`、`web/locales/en/settings.json`、`web/components/workspace/MarketingWorkspace.tsx`（供应商的类型）、`web/lib/i18n/domain-errors.ts`（`^(?:openai|gemini|seedream)_\d{3}$` 那条加 `mage`）
- Create: `web/lib/ideas/provider-billing.ts`
- Test: 这几个组件和 `domain-errors` 现有的测试文件；`web/lib/ideas/provider-billing.test.ts`

**Interfaces:**
- Produces：`export function platformUnits(provider: string, usd: string): { unit: string; amount: number } | null`；`platformUnits('mage', '0.009')` 返回 `{ unit: 'gems', amount: 9 }`，`platformUnits('openai', '0.2')` 返回 `null`。

- [ ] **Step 1：写失败的测试。** 设置页出现 Mage 区块，文案含“图片和产品照片会进入你的 Mage 账号”和 Mage 使用条款的链接；Member 看到“已绑定”而没有输入框；`platformUnits` 的两个例子；出图预览选了 Mage 时在美元上限旁边显示“约 9 Gem”。
- [ ] **Step 2：跑，预期失败。**
- [ ] **Step 3：实现。** 文案两套、键一一对应。
- [ ] **Step 4：`npm run verify`、`make verify`，预期通过。提交。**
- [ ] **Step 5：在浏览器里看一遍**（本地示例模式加假的 Mage Key 和本地价格配置）：设置页的 Mage 区块、出图设置里的 Mage 选项、预览里的 Gem 数。截图留在 PR 里，画面里只有虚构品牌。

### Task 2.7：Mage 上线（三道门槛，每一步都要维护者同意）

**Files:**
- Modify: `docs/product/ai-marketing-production-release.md`（新增“出图平台”一节，先只写 Mage）

- [ ] **Step 1：门槛 1 已过**：Task 2.1 的核对结果没有未处理的不相符。
- [ ] **Step 2：门槛 2**：请维护者确认 Mage 的条款允许客户通过第三方工具、用自己的 Key 调用，并知道 Mage 默认会用内容做训练。他确认以后才往下走；确认的记录不进这个仓库。
- [ ] **Step 3：门槛 3**：把要加进生产环境 `MARKETAI_GENERATION_MAX_COSTS_JSON` 的 `mage` 那一段（每个上架模型的 1K、2K 上限，美元 = Gem 数 ÷ 1000）交给维护者过目；改生产环境文件和运行 `deploy.sh` 都要他在聊天里同意。
- [ ] **Step 4：部署后验证**：维护者在设置页绑定自己的 Mage Key；经他同意，用虚构的 Acme Charge 产品在出图设置里选 Mage 出一张图，看到“在等平台出图”变成一张过了检查的广告，证据里有 Mage 的请求号和 Gem 数。
- [ ] **Step 5：把进度、要配的键和回滚办法写进上线文档**（回滚：把 `mage` 从价格配置里拿掉，它就不可选；已经在等的图照常取回）。提交。
