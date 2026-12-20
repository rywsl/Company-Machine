# 调度恢复与跨主机检查点 / Scheduler recovery and cross-host checkpoints

以下机制对应 MAO 版本 `36239c0e`。两个场景分别处理错过的触发时刻和已经开始的计算，恢复依据不同。

## 宿主确认后恢复 Registry 调度

历史备份可能包含排队作业和过期的定时游标。恢复时若存在活动 Registry 指针，系统生成新的恢复代次，旧确认失效。在当前代次缺少确认人或有效确认时间时，调度器保留队列、Bean 事件和游标，暂停自动派发。异步路径在触发事务和认领事务内分别复核，防止扫描后再次恢复导致误派发。

确认后，按当前规则处理积压队列和事件。对定时触发，以最后一次实际触发为起点，按当前间隔找出严格晚于确认时刻的首个时段。例如上次触发为 09:00、当前间隔为 10 分钟，09:30 确认后最早在 09:40 触发。无历史时等待一个完整间隔。系统不为跳过的时段生成运行或推进游标。

## 跨主机独占接管与未知结果核对

纯计算 Bun Machine 经明确授权后，可在一步结束时把状态写入内容寻址存储（CAS）。控制面校验步号恰好加一，把状态摘要、输入、发布版本、运行环境指纹和授权绑定写入检查点。合格的新分配在事务内复核约束，把 `sealed` 改为 `adopted` 并登记唯一接管者。环境或授权不相容时拒绝接管。

例如第一步封存部分和 7，第二步加 8 时失联，任务进入 `result_unknown`。节点重连不会自动重算。若资源仍被冻结，管理员先凭停止证据解除占用，再提交原分配标识、检查点标识及未生效的 CAS 证据。核对时如发现暂存回执或权威代次变化，则拒绝重排。通过后重新封存检查点并入队，后续执行从 7 恢复，得到 15。旧分配不能补交完成结果。

## Resuming Registry scheduling after host acceptance

A backup may contain queued jobs and an outdated timer cursor. When a historical restore includes an active Registry pointer, it creates a new recovery generation and invalidates prior acceptance. Until the current generation records who accepted it and when, automatic dispatch stops while the queue, Bean events and cursors remain intact. The asynchronous trigger and claim transactions each recheck this condition in case another restore followed the initial scan.

After acceptance, the scheduler applies current rules to queued jobs and events. For a timer, it counts forward from the last actual firing using the current interval until it reaches the first slot strictly after acceptance. With a last firing at 09:00, a ten-minute interval and acceptance at 09:30, the earliest eligible slot is 09:40. A timer with no history waits a full interval after acceptance. Skipped slots produce no runs or cursor updates.

[恢复判定与时间计算 / Timer calculation](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/registry-recovery.ts#L9-L36) · [触发 / Triggers](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/legacy/async-registry-triggers.ts#L52-L65) · [认领 / Claims](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/legacy/async-scheduler.ts#L135) · [同步测试 / Synchronous tests](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/legacy-scheduler.test.ts#L405-L510) · [异步测试 / Asynchronous test](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/async-kernel.test.ts#L55)

## Exclusive cross-host takeover and uncertain outcomes

An explicitly authorized pure-compute Bun Machine can save state in content-addressed storage (CAS) at the end of a step. The controller checks that the step advanced by exactly one and records the state digest, inputs, release, runtime fingerprint and grant bindings. An eligible allocation rechecks these constraints in a transaction, changes the checkpoint from `sealed` to `adopted` and records itself as the sole adopter. Incompatible runtimes or grants prevent takeover.

For example, a first step saves a partial sum of 7. If the node disconnects while adding 8, the task enters `result_unknown`. Reconnecting does not restart the computation. If a resource hold remains, an administrator first supplies evidence that execution stopped to release the hold. The administrator then submits the allocation and checkpoint IDs with CAS evidence that the operation had no effect. A staged receipt or a changed authority epoch blocks requeuing. Successful reconciliation reseals the checkpoint and queues the task. A subsequent allocation resumes from 7 and returns 15. The old allocation cannot submit a late completion.

[封存与接管 / Seal and adopt](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/execution-ledger.ts#L1067-L1115) · [核对 / Reconciliation](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/execution-ledger.ts#L1169-L1195) · [跨主机测试 / Cross-host test](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/execution-plane.test.ts#L801-L871) · [算例 / Worked example](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/execution-plane.test.ts#L1155-L1199) · [拒绝恢复 / Rejected recoveries](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/execution-plane.test.ts#L1262-L1336)
