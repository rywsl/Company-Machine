# Foreman 闭环治理与人工边界设计

> 日期：2026-11-26
> 状态：多 agent 评审后定稿，P0–P3 已落地，SQLite 兼容性 harness 和浏览器闭环已在当前工作树通过。PostgreSQL、MySQL 曾使用固定 digest 临时容器通过同版本 harness，但本轮环境没有 DSN 或运行中的容器，因此保留为历史证据。真实 Harness、跨数据库长期运行和旧 M11 兼容投影仍作为部署验收项保留
> 范围：活动 Bun 业务基座、同步控制面、异步控制面和 Web App
> 目标：让 Operator、Foreman、控制面和人类之间的等待、恢复、失败和人工边界形成可验证闭环

## 1. 定稿结论

当前系统的主要失效模式是等待失活和状态分叉。系统会把很多事项写入 Foreman 队列或 `waiting_resources`，但没有保证每个等待都有唯一恢复句柄、明确负责人和可回答的人类动作。

本方案采用四级处理链路。

```text
Operator 原始信号
    ↓ 归并和压缩
ActionRequest
    ↓ Foreman 自动处理
Foreman Resolution
    ↓ 只有需要人时
HumanActionCard
    ↓ 校验后的结构化回答
Deterministic Resume Action
```

普通成功路径不生成人工卡片。人工卡片只用于 Foreman 不可用、Foreman 失败、资源或密钥确实需要人提供、策略边界变化和用户主动接管。

宪法修改和 Registry epoch 的 `init`、`adopt`、`rollback` 保留在人或治理服务边界。业务图 release 的 `publish`、`shadow` 和 `rollback` 属于业务层能力，应补齐 Foreman mailbox 的受限入口。

`SANDBOX_GRANT_UNSUPPORTED` 的安全拒绝继续保留。它必须变成可处理的 capability resolution，而不能在权限已经授予后静默停留在 `waiting_resources`。

Foreman 可以生成结构化 `ActionPlan` 和 `ValidationPlan`。验证计划由固定镜像、固定能力清单、超时和输出 schema 约束的隔离 worker 执行。任意 Foreman 生成的代码不直接进入控制面。

### 1.1 厂长默认权限和硬边界

Foreman 默认拥有当前业务系统范围内的业务编排权限。它可以读取业务系统、项目、Operator、Machine、业务图、运行、产物和转换状态，可以登记项目来源、绑定 Operator Harness、创建和派发业务 Run、创建业务转换、写入产物引用、申请项目密钥、准备来源工具、创建运行时 revision 和 control，并通过 mailbox 执行 graph release 的 `shadow`、`publish` 和 `rollback`。每个写操作都经过 mailbox scope、参数 schema、幂等键、基线检查和审计事件约束。

Foreman 不直接读取密钥明文，不代替用户填写密钥，不修改 Constitution，不执行 Registry epoch 的 `init`、`adopt` 或 `rollback`，不直接合入 Git，也不能把任意模型生成脚本加载进控制面。Operator 的沙箱 grant 只有在能力预检通过后才会激活。没有固定 digest 镜像时由 capability resolver 生成卡片并暂停原 UnitRun。

Foreman 处理不了的事项先由确定性 resolver、重试和恢复调和处理。只有确实跨越人类边界的密钥值、策略或 Constitution 变更、Foreman 长时间不可用、耗尽重试的 Foreman 失败和用户主动接管才进入 HumanActionCard。Foreman 进程不可用时由控制面保留原 inbox 和 ActionRequest，并在 grace period 后创建唯一 `foreman_unavailable` 卡片。卡片答案只能使用声明的选项和字段，回答成功后由控制面执行恢复动作。

被动输入全部使用结构化卡片。密钥使用受控输入框，镜像、权限和治理事项使用固定选项与 schema，校验失败保持卡片 open。用户主动发起的 Talk、产物反馈和接管意图仍可使用自由文本。普通成功路径只更新状态、receipt 和审计证据，不主动打扰用户。自动生成且源自 Operator action 的阻塞卡片都能穿透到 correlation、ActionRequest、receipt、Run、validator evidence 和审计事件。直接源自 Foreman inbox 的 unavailable/failed 卡片以 inbox、Foreman turn 和审计事件作为证据锚点。用户主动提交的宪法申请卡片没有上游 Operator ActionRequest，它以自身 correlation、卡片答案和 `constitution.request.submitted` 审计事件作为证据锚点，治理服务接手后再产生治理侧 receipt。

## 2. 实施前现状基线和已确认缺口

本节保留多 agent 评审开始时的缺口证据，用来说明为何需要后续闭环设计。当前实现状态以第 13 节为准。

### 2.1 Foreman 不可用

没有 Foreman profile 时，异步协调器保留 queued inbox 并记录等待事件。现有测试验证了之后配置 profile 可以恢复，未验证系统会生成可回答的人类事项、通知负责人或在超时后改变路由。 [async-coordinators.ts](../backend/src/async-coordinators.ts#L315)

可信容器缺少 digest 镜像时，轮次进入 `blocked_environment` 或 `waiting_foreman_runtime`。当前 Web 只展示配置状态，没有统一的 `configure`、`replace`、`retry` 人工动作卡片。 [foreman.ts](../backend/src/foreman.ts#L153) [App.tsx](../frontend/src/App.tsx#L387)

### 2.2 Foreman 失败和文字回复

异步 Foreman 失败只更新 Foreman outbox 并记录失败事件，未将关联 Operator signal 转换为人类事项。UnitRun 可能继续停在 `waiting_resources`。这一类对话终态和失败反馈缺口也出现在既有闭环审计中，后续实现应区分已经修复的前端事件问题与仍待复验的恢复语义。 [async-db.ts](../backend/src/async-db.ts#L2350) [closure-gaps-2026-11-25.md](closure-gaps-2026-11-25.md#L110)

文字回复没有业务副作用时，异步路径保留 `no_change`，不恢复 UnitRun。同步路径可能把 signal 标成 resolved，却仍然让 UnitRun 等待，形成 signal、turn 和 UnitRun 状态不一致。 [async-coordinators.ts](../backend/src/async-coordinators.ts#L429) [foreman.ts](../backend/src/foreman.ts#L424) [db.ts](../backend/src/db.ts#L2281)

### 2.3 沙箱权限

权限授予会激活 Operator revision，应用 control 并重新排队等待中的 UnitRun。重新派发后如果 Operator 没有固定镜像，执行器只写入 `SANDBOX_GRANT_UNSUPPORTED` 并返回。原权限 signal 已经可能被标成 resolved，后续没有新的恢复动作。 [async-db.ts](../backend/src/async-db.ts#L2732) [async-coordinators.ts](../backend/src/async-coordinators.ts#L692)

### 2.4 密钥和人工输入

当前代码会按项目和精确密钥名复用 `requested` 或 `available` 请求。Web 已有资源抽屉和密钥输入框，但写入后直接标记 available 并恢复运行，没有验证、确认、拒绝、延期或澄清动作。 [async-db.ts](../backend/src/async-db.ts#L1717) [App.tsx](../frontend/src/App.tsx#L849) [server.ts](../backend/src/server.ts#L1786)

Operator signal、产物反馈和宪法冲突主要以只读摘要或自由文本呈现。当前活动 Bun 没有接入旧 M15 的结构化 talk card 和人工回答路径。 [App.tsx](../frontend/src/App.tsx#L365) [App.tsx](../frontend/src/App.tsx#L624) [App.tsx](../frontend/src/App.tsx#L931) [design-talk.md](design-talk.md#L1)

### 2.5 治理和业务图版本

宪法修改和 Registry epoch 操作属于人或治理服务边界。业务图 release API 支持 Foreman 和完整业务系统范围的用户发布、影子验证和回滚，但 Foreman mailbox 只支持直接写业务图，缺少历史 release 的显式操作。 [governance.md](../spec/system/governance.md#L36) [web-app.md](../spec/system/web-app.md#L136) [foreman-mailbox.ts](../backend/src/foreman-mailbox.ts#L149)

## 3. 目标和非目标

### 3.1 目标

- 每个等待中的 `waiting-foreman-action` 都有且只有一个 active `ActionRequest`。
- 每个恢复动作都有 receipt，恢复和派发保持幂等。
- Foreman 失败、不可用和超时都有确定的重试或人工卡片路径。
- 被动输入只进入结构化卡片。自由文本保留给用户主动表达目标、反馈和接管意图。
- 人类回答先通过 schema 和权限校验，再转成确定性控制动作。
- 密钥值只进入 SecretProvider，Foreman、普通 talk、事件和卡片只看到引用、用途、验证摘要和状态。
- 正常运行保持安静，同时提供从摘要穿透到 signal、receipt、Run、审计事件和验证证据的入口。
- 同步和异步控制面使用相同的状态语义和恢复规则。

### 3.2 非目标

- 不向 Foreman 增加修改宪法、移动 Registry epoch 指针或直接合入 Git 的权限。
- 不把用户变成每个风险动作的审批人。
- 不把任意模型生成代码加载进控制面进程。
- 不重建旧 M11 全部审批、handoff 和 legacy Runner 语义。
- 不把所有 Operator 信息转发给人。

## 4. 不变量

1. `ActionRequest`、`ForemanTurn`、`HumanActionCard`、`UnitRun` 和最终 receipt 共享 `correlation_id`。
2. 每个 `waiting-foreman-action` 必须引用一个 active `ActionRequest`。
3. `ActionRequest` 进入 `applied` 前必须存在成功 receipt。
4. 文字回复只能产生 `no_change`。它不能把需要动作的 signal 标成 resolved，也不能伪造 Run 已恢复。
5. 只有 `applied` 的 ActionRequest 可以恢复 UnitRun。`failed` 必须进入重试、人工卡片或明确终止。
6. 同一个 `idempotency_key` 的重复动作只返回原 receipt，不重复应用 revision、control、secret verification 或 dispatch。
7. 人工卡片回答不会直接拼入 Foreman prompt。回答先校验，再转为确定性 command。
8. 卡片、日志、事件和回复正文不得包含密钥值、完整凭据、宿主绝对路径或原始秘密 transcript。
9. 取消、超时、控制面重启和租约丢失都必须保留原始证据，并使未完成 ActionRequest 可恢复或明确结束。
10. 人工卡片只能由策略允许的路由创建。普通可自动处理 signal 不创建人工卡片。

## 5. 统一状态机

### 5.1 ActionRequest

```text
queued
  ├─ claimed
  │   ├─ applied ───────────────→ UnitRun queued 或 completed
  │   ├─ needs_human ──────────→ HumanActionCard open
  │   ├─ retryable_failure ────→ queued，带退避
  │   └─ terminal_failure ─────→ failed
  ├─ cancelled
  └─ expired ──────────────────→ retryable_failure 或 HumanActionCard
```

`ActionRequest` 是唯一的恢复句柄。Operator signal 只作为来源事实，Foreman turn 只作为处理尝试，HumanActionCard 只作为人类回答入口。

建议字段如下。

```json
{
  "id": "act-...",
  "correlation_id": "corr-...",
  "source_signal_id": "sig-...",
  "run_id": "run-...",
  "unit_run_id": "unit-run-...",
  "kind": "permission_resolution",
  "state": "queued",
  "attempt": 1,
  "owner": "foreman",
  "resume_action": "dispatch_unit_run",
  "idempotency_key": "...",
  "evidence_refs": ["signal://...", "run://..."],
  "created_at": "...",
  "updated_at": "...",
  "deadline": "..."
}
```

### 5.2 ForemanTurn

ForemanTurn 继续使用 queued、claimed、done、failed、cancelled，但必须关联 ActionRequest。`done` 只表示 Harness 轮次完成，业务结果由 `business_status` 和 ActionReceipt 决定。

当轮次失败时，系统根据 ActionRequest 的 `failure_policy` 选择重试或创建 HumanActionCard。失败事件必须包含 `correlation_id`、`action_request_id`、脱敏原因和证据引用。

### 5.3 HumanActionCard

```text
open → claimed → answered → validated → applied
  ├─ cancelled
  ├─ expired
  └─ rejected
```

回答校验失败时卡片保持 open，记录字段级错误。回答成功但恢复动作失败时卡片保持 `answered`，ActionRequest 进入 `retryable_failure`，避免用户重复填写秘密或重复确认。

## 6. HumanActionCard 设计

### 6.1 公共数据模型

```json
{
  "id": "hac-...",
  "correlation_id": "corr-...",
  "source_action_id": "act-...",
  "scope": {"business_system_id": "...", "project_id": "..."},
  "kind": "secret_request",
  "state": "open",
  "summary": "项目需要一个可验证的 OpenAI API key",
  "impact": "当前 UnitRun 等待资源",
  "evidence_refs": ["signal://...", "unit-run://..."],
  "options": [
    {"id": "use_existing", "label": "选择已有项目凭据", "requires_input": true},
    {"id": "set_new", "label": "填写新凭据", "requires_input": true},
    {"id": "deny", "label": "拒绝并让 Operator 改写任务", "requires_input": false},
    {"id": "defer", "label": "稍后处理", "requires_input": false}
  ],
  "input_schema": {"type": "object"},
  "validator": {"id": "project-secret-validator@1", "version": 1},
  "resume_action": "resume_unit_run",
  "owner": "human:project-admin",
  "deadline": "...",
  "idempotency_key": "...",
  "created_at": "...",
  "updated_at": "..."
}
```

`options`、`input_schema` 和 `validator` 必须由控制面或受信任的 Registry 记录提供。Foreman 只能选择已有动作和验证器，不能把任意 schema 或 command 注入控制面。

### 6.2 回答规则

- `answer` 只接受卡片声明的 option 和 schema。
- 选项、字段、范围、业务系统和项目权限在事务内校验。
- 结构化回答生成 deterministic command，并记录 `answer_digest`。
- Secret value 只写 SecretProvider。卡片和事件只写 secret request id、状态和 verification digest。
- 成功回答后由系统自动执行 `resume_action`。用户不需要再次发送自由文本命令。
- 人可以主动打开 Foreman talk，创建新的用户意图或要求查看完整 evidence，但不能通过自由文本绕过卡片校验。

### 6.3 人工路由条件

下列条件允许创建卡片。

1. Foreman profile 缺失、不可用或超过配置的 grace period。
2. Foreman session 失败且可重试次数耗尽。
3. 需要人提供项目密钥、项目工具或外部资源。
4. 需要改变策略边界、宪法、业务图发布历史或其他明确的人类治理边界。
5. capability resolver 无法在批准能力集合中找到可行方案。
6. 用户主动选择接管或要求查看完整决策证据。

普通 Operator 失败、Harness mismatch、可重试的来源准备失败和普通产物反馈先回到 Foreman，不直接创建人工卡片。

## 7. 关键场景闭环

### 7.1 Foreman 不可用

1. 保留原用户消息和 ActionRequest。
2. 超过 grace period 后创建 `foreman_unavailable` 卡片。
3. 卡片提供配置 Harness、替换 profile、重试、查看诊断和暂停本项目五个选项。
4. 配置或替换成功后，卡片回答转为确定性 `recover_foreman_queue`，恢复原 inbox，不创建重复轮次。
5. 运行继续等待时，页面显示负责人、等待时长、阻塞范围和下一动作。

### 7.2 Foreman 失败

1. 将关联 ActionRequest 置为 `retryable_failure` 或 `needs_human`。
2. 保持 UnitRun `waiting_resources`，不要标记 completed 或 resolved。
3. 创建 `foreman_failed` 卡片时携带脱敏 Harness 原因、最近副作用、session id 摘要和重试次数。
4. 人选择重试、换 Harness、查看证据或暂停。回答后只恢复原 correlation。

### 7.3 文字回复没有业务副作用

文字回复写入 talk，但 ActionRequest 保持 `needs_human` 或 `queued`，signal 保持 acknowledged。系统必须在 UI 上显示“已回复但没有恢复动作”，不能显示“已解决”。

### 7.4 沙箱权限

在 Operator 发送 permission request 前执行 deterministic capability preflight。若 profile 没有固定镜像，系统在授权前生成 `capability_resolution`，选项包括：

- `provision_trusted_image`
- `narrow_grant`
- `deny_and_adapt_operator`
- `human_policy_change`
- `defer`

只有 capability resolver 返回可执行的 grant 时，才创建 revision、应用 control 和恢复 UnitRun。重新派发后仍不兼容时，必须创建新的 capability resolution，不能只写 `SANDBOX_GRANT_UNSUPPORTED`。

### 7.5 项目密钥

1. 按项目和精确 key name 查找可用凭据引用。
2. 展示候选凭据的名称、来源、用途和状态，不展示值。
3. 选择已有凭据或填写新值后，先由隔离 validator worker 使用 vault 引用进行验证。
4. 验证通过后展示摘要和 verification digest，用户确认后才标记 available。
5. 验证失败保留卡片 open，显示脱敏原因，UnitRun 继续等待。
6. 验证成功后通过同一 ActionRequest 恢复 UnitRun。

### 7.6 业务图 release

增加受限 mailbox 操作：

- `business.graph.release.shadow`
- `business.graph.release.publish`
- `business.graph.release.rollback`

这些操作必须复用已有 graph release API，要求完整业务系统 scope、基线检查、影子证据、幂等键和审计事件。rollback 创建新的生效业务图版本，不移动 Registry epoch。

### 7.7 宪法和 Registry epoch

Foreman 可以读取、解释和提出变更摘要。宪法写入、签名、epoch `init`、`adopt` 和 `rollback` 由人或治理服务完成。若业务运行因此阻塞，创建带 diff、影响范围、验证结果和明确选项的人类卡片。人类回答进入治理 CLI 或治理服务，不通过 Foreman mailbox 伪装成普通业务写操作。

## 8. 验证计划和动态代码边界

Foreman 输出 `ValidationPlan`，字段包含验证器 id、输入引用、所需 secret request、固定镜像、能力集合、超时、输出 schema 和 evidence policy。

Validator worker 执行时：

- 使用固定 digest 镜像。
- 只挂载声明的输入和验证工作区。
- 通过 vault 引用读取秘密，禁止把秘密写入 stdout、事件或结果。
- 返回 `passed`、`failed` 或 `inconclusive`，并附证据 digest 和脱敏原因。
- 执行超时、崩溃和输出 schema 不匹配都进入可重试 ActionRequest。

Foreman 生成的任意脚本、网络请求或控制面调用不会直接执行。需要新增验证器时，应先登记版本化的 validator contract，再由固定 worker 执行。

## 9. 数据和 API 变更

### 9.1 新增持久对象

- `action_requests`
- `action_receipts`
- `human_action_cards`
- `human_action_answers`
- `validator_runs`

现有 `operator_foreman_signals`、`foreman_outbox` 和 `unit_runs` 保留。新增对象通过 `source_signal_id`、`foreman_inbox_id`、`unit_run_id` 和 `correlation_id` 关联，不直接复用 UnitRun status 表达人工事项。

### 9.2 新增服务入口

- `GET /api/v1/action-requests`
- `GET /api/v1/human-action-cards`
- `POST /api/v1/human-action-cards/<id>/claim`
- `POST /api/v1/human-action-cards/<id>/answer`
- `POST /api/v1/human-action-cards/<id>/cancel`
- `POST /api/v1/business-systems/<id>/runtime/capability-resolutions`
- Foreman mailbox 的 `business.graph.release.*`
- Foreman mailbox 的 `capability.resolve`

所有写入口必须支持 idempotency key、范围检查、schema 校验和审计事件。答案不能通过普通 talk 入口代替。

### 9.3 启动恢复和调和

服务启动时按以下顺序检查。

1. `waiting-foreman-action` 是否都有 active ActionRequest。
2. `applied` ActionRequest 是否有 receipt。
3. `HumanActionCard answered` 是否已生成或完成 resume action。
4. 过期 claim 是否回收，是否需要重新创建 Foreman turn。
5. UnitRun、signal、turn、card 和 receipt 的状态是否满足不变量。

发现不一致时写一条 reconciliation event，优先恢复确定性状态。不能通过猜测自动标记业务完成。

## 10. 分阶段实施

### P0 统一状态协议和恢复句柄

范围包括 `correlation_id`、ActionRequest、ActionReceipt、signal/turn/UnitRun 对齐、文本回复语义、失败语义和启动调和。

重点文件包括 `backend/src/async-db.ts`、`backend/src/db.ts`、`backend/src/async-coordinators.ts`、`backend/src/foreman.ts`、`backend/src/models.ts`。

完成条件是同步和异步路径对同一组状态转移产生相同结果。先修复 Foreman 失败、文字回复和控制面重启后的等待恢复。

### P1 Foreman mailbox 与业务 API 对齐

增加 graph release shadow、publish、rollback 和 capability resolution。复用已有 API 和权限边界，不增加 Registry epoch 或宪法写权限。

重点文件包括 `backend/src/foreman-mailbox.ts`、`backend/src/server.ts`、`backend/src/async-server.ts`、`backend/src/async-coordinators.ts`。

完成条件是 mailbox 能力集合与 Foreman 业务契约一致，所有操作可重放、可审计、可回滚到业务层历史版本。

### P2 结构化人工卡片和密钥闭环

增加 HumanActionCard、answer schema、claim、answer、cancel、expire 和 resume action。将 secret、Foreman unavailable、Foreman failed、capability resolution 和 constitution request 接入卡片。

重点文件包括 `backend/src/async-db.ts`、`backend/src/db.ts`、`backend/src/server.ts`、`backend/src/async-server.ts`、`frontend/src/App.tsx`、`frontend/src/api.ts`、`frontend/src/types.ts`。

完成条件是所有被动输入都有结构化回答入口，回答失败不会修改业务状态，回答成功只恢复原 correlation。

### P3 Capability resolver 和隔离 validator worker

增加 profile 能力预检、grant 兼容性解析、可信镜像 remediation、项目密钥 validator 和 validator receipt。

完成条件是 `SANDBOX_GRANT_UNSUPPORTED` 不再作为无动作终态，密钥只有经过验证和确认才会恢复运行，秘密值不出 Vault。

### P4 跨后端和生产验收

同步、异步、SQLite、PostgreSQL 和 MySQL 运行相同闭环测试。覆盖控制面重启、租约丢失、重复回答、重复 grant、超时、SSE 断线和卡片过期。

完成条件是不存在无 ActionRequest 的等待、无 receipt 的 applied、无恢复动作的 answered 或没有归属的人工卡片。

## 11. 验收矩阵

### 状态和恢复

- Foreman profile 缺失超过 grace period 创建唯一 `foreman_unavailable` 卡片。
- Foreman session 失败进入 retry 或 human card，不遗留无主 waiting UnitRun。
- 文字回复保持 no-change 语义，signal、turn 和 UnitRun 状态一致。
- side effect 成功后同一事务写 receipt、恢复 UnitRun 并只派发一次。
- 重复 signal、重复 answer、重复 permission grant 和重复 dispatch 都返回原结果。
- 控制面重启后可以通过 correlation 和 receipt 恢复未完成事项。

### 权限和资源

- 没有固定镜像的 grant 在授权前进入 capability resolution。
- trusted image、narrow grant、deny/adapt 和 human policy change 选项分别有闭环结果。
- 同项目已有密钥先进入验证流程，验证失败不恢复 Run。
- 新密钥值只进入 Vault，验证日志和卡片不包含值。
- source-tool、项目密钥和 Harness 缺失使用不同的卡片 kind 和 answer schema。

### 治理边界

- Foreman 不能写 constitution，不能执行 epoch init、adopt、rollback。
- human constitution card 需要签名或治理服务确认，且回答不能直接写 Registry。
- graph release rollback 必须复用 shadow、基线、scope 和幂等校验。
- mailbox 的 graph release rollback 不改变 Registry epoch。

### 人机交互

- 被动事项显示结构化选项、输入 schema、负责人、等待时长、截止时间和恢复动作。
- 用户主动 talk 可以创建新意图，但不能替代 pending card 的回答。
- 正常成功运行不产生人类卡片。
- 自动生成且源自 Operator action 的阻塞卡片都能从摘要穿透到 signal、Run、receipt、validator evidence 和审计事件。Foreman inbox 卡片能穿透到 inbox、Foreman turn 和审计事件。用户主动提交的宪法申请卡片至少能穿透到自身 correlation、答案和治理审计事件。
- SSE 断线、刷新和跨页面切换后，卡片状态和答案不会丢失或重复应用。

## 12. 多 agent 评审和最终取舍

### 状态机评审

评审 agent `/root/state_machine_design` 识别了三类核心问题。

- `waiting-foreman-action` 缺少唯一恢复句柄。
- Foreman 失败和文字回复在同步、异步后端的 signal 状态处理不一致。
- `SANDBOX_GRANT_UNSUPPORTED` 会在授权后重新派发，形成无新 signal 的等待。

采纳结果是引入 ActionRequest、ActionReceipt、统一 correlation 和启动调和。文字回复不得标记 resolved。

### 人机交互和安全评审

评审 agent `/root/human_interaction_design` 确认当前 UI 只有自由文本、只读信号和基础 SecretDrawer。它建议 HumanActionCard、项目密钥验证、拒绝和延期动作，以及从摘要穿透到证据。

采纳结果是所有被动输入使用结构化卡片。自由文本保留给用户主动目标、反馈和接管。Secret value 只写 Vault。

### 治理和实施评审

评审 agent `/root/governance_implementation_review` 确认宪法和 Registry epoch 边界应保留，同时指出 graph release API 和 Foreman mailbox 存在能力不一致，并反对任意动态代码进入控制面。

采纳结果是补齐 graph release mailbox，保留宪法和 epoch 边界，使用隔离 validator worker 执行版本化验证计划。

### 最终未采纳项

- 不把所有失败都直接丢给人。先由 Foreman 和确定性 resolver 处理，只有明确的人类边界才建卡片。
- 不把 Registry epoch rollback 放进 Foreman mailbox。它继续由治理服务或人执行。
- 不让 Foreman 生成任意控制面脚本。验证逻辑必须经过固定 worker 和 output schema。
- 不用自由文本回答代替结构化卡片。用户可以主动开启 talk，但 pending action 的恢复必须来自经过校验的 answer。

## 13. 实现状态和未验证事项

当前代码已经落地 P0、P1、P2 和 P3 的可运行基线，并保留同步 SQLite 与异步控制面的相同状态语义。具体结果如下。

- P0 已实现 `ActionRequest`、`ActionReceipt`、`correlation_id`、文字回复 `no_change`、失败 receipt、启动恢复和按 inbox 精确恢复。
- P1 已实现 graph release 的 `shadow`、`publish`、`rollback` mailbox 操作，并保留宪法和 Registry epoch 边界。
- P2 已实现人工卡片持久化、幂等 key、claim、answer、cancel、延期、租约回收、过期状态、Secret Vault 写入、Foreman unavailable/failed、constitution request 和 Web 卡片面板。
- P2 补齐同步/异步 `/api/v1` 人工卡片与宪法申请入口、人工事项证据穿透接口，以及 Web 面板的关联 ActionRequest、receipt、validator evidence 和审计事件摘要展示。Web 面板保留最近已处理事项的折叠审查入口。异步 Secret metadata 与宪法申请 comment/by 在写入卡片前脱敏。
- P3 已实现 `SANDBOX_GRANT_UNSUPPORTED` 的 capability resolution 卡片、固定 digest 镜像填写校验、无沙箱收窄、拒绝改写、策略变更事件和配置后恢复等待 UnitRun。项目密钥使用固定 `project-secret-structure@1` validator，并将验证摘要写入 `validator_runs`。
- 沙箱权限已增加授权前预检。没有固定镜像时不会创建 revision、激活 control 或派发 Operator，系统先暂停 UnitRun、写入 `no_change` receipt、建立唯一 capability card，并在启动调和时补建缺失卡片。
- capability card 的回答会把 `narrow_grant`、`deny_and_adapt_operator` 和 `human_policy_change` 写成来源 ActionRequest 的 `applied` receipt。卡片证据入口返回脱敏的 ActionRequest、receipt、validator runs 和关联事件摘要。
- 卡片租约丢失会回收到 open。卡片 TTL 到期会保留旧卡的 expired 证据并自动生成新的 open 卡，避免人未及时回复时出现无卡等待。
- 宪法申请卡片只产生治理事件和人工待办，回答不会直接写入 Constitution 或 Registry。
- P4 的同步/异步回归、SQLite 兼容性路径、卡片租约回收和 grace period 已验证。PostgreSQL、MySQL 的固定 digest 运行保留为历史证据，本轮未复验。真实固定 Operator 镜像、浏览器断线重连、旧 M11 投影和部署级 Foreman 长期运行仍属于部署验收项。

### 13.1 跨数据库验证边界（2026-11-26）

`tools/sql-compatibility-harness.ts` 会为 SQLite、PostgreSQL 和 MySQL 分别创建异步控制面，执行迁移、幂等、事务、入站、投递、可移植性、Legacy 适配器和 Kernel 业务路径。PostgreSQL 与 MySQL 只有在提供可达 DSN 和 `MAO_*_IMAGE_DIGEST=sha256:...` 时才进入真实路径，缺少固定镜像摘要会在业务测试前失败。测试文件中的 `PostgreSQL unavailable` 用例属于故障闭合测试，不代表 PostgreSQL 已通过。

初次运行曾暴露 PostgreSQL delivery webhook 路径和 MySQL 复合键长度问题。修复 schema 方言转换和索引长度后，使用固定 digest 临时容器重新运行，结果如下。

- SQLite 使用 Bun 内置 SQLite，`54` 个 harness 测试、`52` 条业务路径和四项安全检查全部通过，数据库版本为 `3.53.0`。
- PostgreSQL 容器真实可达，版本为 `16.16`，固定镜像摘要为 `sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d`。`54` 个 harness 测试、`52` 条业务路径和四项安全检查全部通过。
- MySQL 容器真实可达，版本为 `8.4.13`，固定镜像摘要为 `sha256:a81d043930e51745522bd5c430961cf8286f0a23f0a9a2a6e0108f7ea71b0902`。`54` 个 harness 测试、`52` 条业务路径和四项安全检查全部通过。

此前固定 digest 临时容器运行的结果表明，SQLite、PostgreSQL 和 MySQL 的异步控制面兼容性 harness 均可通过。当前工作树本轮重新运行了 SQLite，结果为 `tests.failed=0`、`business_paths.failed=0`、`provider.available=true`。本轮没有 `MAO_POSTGRES_DSN`、`MAO_MYSQL_DSN` 或运行中的对应容器，因此没有重新宣称 PostgreSQL、MySQL 当前 live verified。任何后续跨数据库完成声明仍需附带同一版本 harness 的 `tests.failed=0`、`business_paths.failed=0`、`provider.available=true` 和固定镜像摘要。

以下事项在本地回归之外仍未验证。

- PostgreSQL 和 MySQL 生产部署入口的长期运行、故障切换和容量行为。
- 真实固定镜像中的 capability resolver 和 validator worker 执行环境。
- 浏览器断线重连时卡片答案和 SSE 游标的一致性。
- 旧 M11 talk card、Inbox 和活动 Bun HumanActionCard 的兼容投影。
- 真实 Foreman Harness 在配置缺失、session timeout、换 profile 和恢复 cursor 下的完整闭环。

本轮浏览器验收覆盖了 Web 卡片刷新、证据展开、结构化宪法申请提交和答案幂等后的页面状态。SSE 断线重连与游标连续性仍需要部署级浏览器验收。
