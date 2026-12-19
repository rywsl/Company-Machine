# 异步 Registry 执行权与中断恢复

## 1. 目的与范围

约束异步 Registry 内核在多工作进程、进程退出及重启后的执行权。恢复以持久化的计划、作业状态、认领和外部操作记录为依据。业务运行与 Registry Run 的绑定不改变 Job 的状态机。

## 2. 依赖

- 实现：`backend/src/async-kernel.ts#AsyncBusinessKernel`
- 实现：`backend/src/registry-recovery.ts#registryRecovery`
- 实现：`backend/src/legacy/async-scheduler.ts#AsyncSchedulerRepository`
- 实现：`backend/src/legacy/async-runner.ts#AsyncRunner`
- 实现：`backend/src/legacy/async-repositories.ts#AsyncJobRepository`

## 3. 接口

`AsyncBusinessKernel.recover` 检查过期认领及未完成运行。调度仓库提供 `claim、heartbeat、expired、assertOwner、release`。Runner 通过所有权回调在事务内核对执行权。服务型作业用 `prepareServiceOperation` 和 `recordServiceTask` 持久化外部操作。

## 4. 数据格式

- `async_schedule_queue` 保存排队状态，`async_schedule_claims` 用 Job ID 唯一记录工位、owner、资源池、资源占用和 `claimed_at`。`async_dispatches` 记录派发次数及结果。
- 服务操作关联请求摘要、提供方摘要、提交尝试和任务 ID。轮询、取回和完成进度与输出检查点用于区分可续查的任务和结果未知的提交。

## 5. 行为

1. 在事务内校验容量，只有 `queued` 记录可以转成 `claimed` 并写入认领。工作进程每 30 秒尝试刷新时间。写入时检查运行仍允许推进且 owner 有效。
2. 恢复扫描最后刷新早于 15 分钟前的认领。在同一事务内重新比对 Job、owner 和扫描到的时间，跳过已续期或已转移的记录。
3. 回收时 `SEALED` 对应 `completed`，`DEAD` 对应 `failed`，其他状态回到 `queued`。释放仅能删除匹配 owner 的认领。恢复运行时使用对应 epoch 的冻结数据。
4. 已知服务任务继续轮询或取回，已收货的尝试按现有状态质检。请求或提供方摘要变化时禁止接续旧操作，未确定外部结果时禁止重复提交。
5. 等待宿主确认恢复代次时，自动恢复扫描暂停。确认后按[调度规则](scheduler.md)计算下一次定时触发，错过的时段不补发。

## 6. 错误

执行权已结束可报 `JOB_STATE_INVALID`，运行取消或失去执行权可报 `RUN_CANCELLED`。服务身份或尝试冲突为 `SERVICE_OPERATION_CONFLICT`，提交结果未知为 `SERVICE_OUTCOME_UNKNOWN`。

## 7. 验收测试

- 验收：`backend/tests/async-kernel.test.ts#Registry recovery waits for the current host acceptance and skips missed cron intervals`

- 验收：`backend/tests/legacy-async-scheduler.test.ts#Promise-only scheduler repository persists queue, claims, dead letters and dispatch state`
- 验收：`backend/tests/legacy-async-scheduler.test.ts#independent workers share Registry resource, WIP and Run capacity`
- 验收：`backend/tests/legacy-runner.test.ts#Promise-only Runner gates and seals real output with lineage and fences a lost claim`
- 验收：`backend/tests/legacy-runner.test.ts#Promise-only Runner preserves service operations through read failures, Gate retries and claim loss`

检查并发认领、资源共享、旧执行者无法封存，以及服务读取失败与质检重试不会创建重复外部任务。

## 8. 错误示范与正确示范

- 错误示范：扫描到旧时间后直接按 Job ID 删除认领，覆盖扫描期间已完成的心跳。
- 正确示范：在事务中调用 `assertOwner(db, jobId, owner, claimedAt)`，仅返回真时才能按当前作业状态回收。

## 9. 风险与注意事项

认领只约束本地提交权限，无法撤销已发送的外部请求。网络中断后的重新排队必须保留服务检查点或 Sink 回执。
