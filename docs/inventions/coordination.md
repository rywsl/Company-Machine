# 计划审批、工位交付与运行时选择 / Plan approval, delivery and runtime selection

以下机制和示例对应 MAO 源码版本 `36239c0e`。文末链接指向该版本的实现与测试用例。

## 1. 厂长计划审批与执行反馈

计划可能在审核期间被修改，审批后进程也可能中断。为防止旧轮次按过期计划写入，厂长在原生审批流程中将计划正文、步骤和版本保存为 `ready`。此时邮箱允许查询 `factory.links`，尝试启动 `business.run` 会收到 `FOREMAN_PLAN_READ_ONLY`。

审核者批准后，等待中的轮次检查审核归属、领取权、版本和 `executing` 状态。控制面接受对应版本后，轮次才可提交写请求。执行中，平台将脱敏后的步骤和完成状态写回计划，并在回复中附上计划正文。例如，用户可以核对已批准的检查步骤是否从 `pending` 更新为 `completed`。恢复时若执行权已转给另一轮次，原轮次保持只读。

## 2. Operator、Machine 与资源绑定

工位等待资源期间，管理员可能更换同名工具。平台用运行时冻结的主 Machine 标识约束资源恢复，用交付回执判断工作是否完成。Operator 的单次交付程序先读取工位任务，仅在仍有待交付项时，才用稳定的请求标识通过 `machine.call` 调用主 Machine。随后重读任务，若仍缺交付或没有回执，以 `delivery_incomplete` 交回 Agent 处理。

例如，工位等待 `render` 时，平台核对资源申请、绑定和主 Machine 就绪状态。发布原主 Machine 可以恢复本次等待，已暂停的运行保持暂停。若当前架构已将主 Machine 换成另一个标识，沿用名称也会被阻止，需重建运行。恢复更新还要匹配运行、工位尝试和等待中的厂长请求，旧申请不能释放新尝试。

## 3. 多 Harness 适配与故障切换边界

同一任务经不同入口重复提交，可能重复触发外部操作。厂长在启动前为统一会话请求选择传输方式。默认使用 ACP，同时提供两种启动器时也选择 ACP，只有单独提供 CLI 启动器时才使用 CLI。

ACP 通过标准输入输出交换 JSON-RPC 消息。初始化并创建或恢复会话后，适配器按对端能力使用 `session/set_config_option` 或旧版 `session/set_model` 切换模型。若对端返回的模型与所选模型冲突，适配器在发送 `session/prompt` 前报错。例如，测试让 Kimi 的 ACP 进程启动后立即关闭输出流。厂长将该轮标为失败，预先提供的 CLI 启动器调用次数为零。

---

The mechanisms and examples below refer to MAO revision `36239c0e`. The references point to its implementation and test cases.

## 1. Foreman plan approval and execution feedback

A plan may change during review, and a process may stop just after approval. To prevent an older turn from acting on a stale plan, the native review flow persists the plan body, steps and version in the `ready` state. The mailbox allows `factory.links` queries and returns `FOREMAN_PLAN_READ_ONLY` for `business.run`.

After approval, the waiting turn checks review ownership, its claim, the plan version and the `executing` state. Writes become available once the control plane accepts that version. The platform records redacted steps and their progress and includes the plan in the reply. For example, a user can check whether an approved inspection step moved from `pending` to `completed`. If execution moved to another turn, the original turn remains read-only on recovery.

## 2. Operators, Machines and resource bindings

An administrator may replace a tool under the same name while a work unit waits for resources. The platform checks the primary Machine ID frozen for the run when resuming work and checks receipts for delivery. The Operator’s single-delivery routine reads the task and calls the primary Machine through `machine.call` with a stable request ID only if work remains outstanding. It reads the task again. Outstanding items or missing receipts return control to the Agent with `delivery_incomplete`.

For example, when a unit waits for `render`, the platform checks the resource request, binding and primary Machine readiness. Publishing the original primary can release this wait. A paused run stays paused. If the current architecture names a different primary ID, reusing the binding name still requires rebuilding the run. The update also matches the run, unit attempt and pending Foreman request so an earlier request cannot release a later attempt.

## 3. Harness adapters and failover boundaries

Submitting a task through multiple entry points can repeat external actions. Before launch, the Foreman selects a transport for a common session request. ACP is the default and takes precedence when both launchers are supplied. The CLI transport is selected only when a CLI launcher alone is supplied.

ACP exchanges JSON-RPC messages over standard input and output. After initialization and session creation or recovery, the adapter switches models through `session/set_config_option` or the legacy `session/set_model` according to peer capabilities. A conflicting model response raises an error before `session/prompt`. In one test, the simulated Kimi ACP process closes its output stream immediately after launch. The Foreman marks the turn as failed. The supplied CLI launcher receives zero calls.

## 实现与验证 / Implementation and tests

| 主题 / Topic | 源码 / Source | 测试 / Tests |
| --- | --- | --- |
| 1 | [审批与步骤 / Review and steps](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/foreman-plan-turn.ts#L158-L218) · [恢复 / Recovery](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/foreman-plan-turn.ts#L47-L69) | [读写与反馈 / Writes and feedback](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/foreman-plan-turn.test.ts#L265-L295) · [转交 / Transfer](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/foreman-plan-turn.test.ts#L321-L347) |
| 2 | [交付 / Delivery](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/operator-machine-client.mjs#L33-L45) · [资源恢复 / Resumption](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/operator-resource-proof.ts#L137-L173) | [回执 / Receipts](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/operator-machine-client.test.ts#L96) · [绑定与尝试 / Bindings and attempts](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/operator-handoff.test.ts#L171-L241) |
| 3 | [选择 / Selection](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/harness.ts#L351-L354) · [启动 / Launch](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/foreman.ts#L580-L590) · [协商 / Negotiation](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/acp.ts#L544-L708) | [模型 / Model](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/harness.test.ts#L1072) · [启动失败 / Startup failure](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/foreman.test.ts#L2843-L2863) |
