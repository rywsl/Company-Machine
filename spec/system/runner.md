# Registry 工位 Job 状态机

## 1. 目的与范围

Runner 负责单工位的准入、执行、收货、质检和封存。业务图生产路径还要求 Machine 执行证明。Operator 通过 Machine Gateway 调用工具，自身进程结束不能作为业务产物的生产凭证。

## 2. 依赖

- 实现：`backend/src/legacy/jobs.ts#ensureEdge`
- 实现：`backend/src/legacy/jobs.ts#JobStore`
- 实现：`backend/src/legacy/runner.ts#Runner`
- 实现：`backend/src/legacy/async-runner.ts#AsyncRunner`
- 实现：`backend/src/legacy/async-repositories.ts#AsyncJobRepository`

## 3. 接口

`Runner.submit` 接收工位引用、输入和参数，`run(id)` 推进已登记 Job。异步入口 `AsyncRunner.run(jobId, snapshot, signal?, ownership?)` 允许取消及写入前的执行权核对。CLI 提供 `job run STATION --input PORT=BEAN` 和 `job exec JOB`。

## 4. 数据格式

Job 持久化 `station、epoch、state、phase、attempt`，输入与输出均按端口保存有序 Bean ID 数组，另存参数、费用、错误、反馈、时间及可选幂等键。阶段为 `propose` 或 `execute`。仅 `SEALED` 和 `DEAD` 是终态。

## 5. 行为

1. 提交前先检查来料和参数。常规执行从 `PENDING` 到 `PROVISIONING` 再到 `RUNNING`。使用提供方准备沙箱并执行配方，列表来料即使只有一项也写入 `in/<端口>/0/`。
2. `AWAITING_APPROVAL` 或 `AWAITING_FOREMAN` 表示暂停。持久化方案获批后可在原尝试继续。仅试方案的 Job 不能转为正式发布。
3. 进入 `GATING` 后恢复时只进行收货和质检，不能重跑配方。成功路径把输出封存、血缘、作业终态与相关事件一起提交。
4. `FAILED` 与 `REJECTED` 分别按事件次数对照 `limits.retries.failed` 与 `limits.retries.rejected`，默认不重试。允许重试时回到 `PENDING`，耗尽后转 `DEAD`。Harness 费用超限时直接终止，不封存输出。

## 6. 错误

非法状态转换为 `JOB_STATE_INVALID`。收货失败为 `HARVEST_FAILED`，质检拒绝为 `GATE_REJECTED`，设施错误为 `GATE_ERROR`。Sink 外部结果不确定时保留认领并报告 `SINK_OUTCOME_UNKNOWN`，禁止按一般失败重复发布。

## 7. 验收测试

- 验收：`backend/tests/legacy-runner.test.ts#treats only SEALED and DEAD jobs as terminal`
- 验收：`backend/tests/legacy-runner.test.ts#materializes a single-element list under its indexed directory and executes once`
- 验收：`backend/tests/legacy-runner.test.ts#retries operation failures to the configured limit and retains both attempt logs`
- 验收：`backend/tests/legacy-runner.test.ts#harvests official-shaped Harness outputs and stops over-budget jobs before sealing`
- 验收：`backend/tests/legacy-runner.test.ts#Promise-only Runner gates and seals real output with lineage and fences a lost claim`

核验终态、目录基数、失败重试日志、费用超限无封存及异步执行权失效时的写入保护。

## 8. 错误示范与正确示范

- 错误示范：进程退出码为零便把 Job 记为成功，或在恢复 `GATING` 时重新执行配方。
- 正确示范：读取当前尝试已有输出，完成收货和 Gate。退回时保存反馈并按退回次数决定是否再试。

## 9. 风险与注意事项

工位 Job 的终态只说明该工位的结果。产线还须处理其余节点、结算预留和汇总输出。
