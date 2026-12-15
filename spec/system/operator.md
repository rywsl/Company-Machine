# Operator 执行与 Machine 收货

## 1. 目的与范围

业务 Operator 选择 Machine 工具、传递输入、报告信号并等待结果。Machine 负责业务实现与生成产物。Registry 工位另有基于快照的调用与转录接口。

## 2. 依赖

- 实现：`backend/src/operator.ts#OperatorCoordinator`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/db.ts#recordMachineOutputs`
- 实现：`backend/src/legacy/operator.ts#buildInvocation`
- 实现：`backend/src/legacy/operator.ts#parseTranscript`

## 3. 接口

脚本和官方 Harness 通过邮箱 `machine.call` 请求工具。脚本输出的 `mao.machine_call` 只记录调用过程。`operator.signal` 将问题和执行状态交给厂长。Registry 用 `renderBrief` 渲染任务，`buildInvocation` 生成参数与环境，`parseTranscript` 读取执行摘要。

## 4. 数据格式

Machine 回执的 `products` 每项须有 `kind`、`summary`。`record_type` 可为 `artifact` 或 `material`，省略时按 `material` 处理。来源证明关联 Machine、可选 Operator、`runId`、`unitRunId`、`attempt`、`callId`，并按实际来源附带 `revisionId` 与 `ownershipDigest`。

## 5. 行为

1. 按工位绑定及本次执行配置准备输入，工具能力限定在有效领取期内。Machine 内部可组合多个工具并共享状态。
2. 收货时复核运行、项目归属、尝试次数、输入血缘和文件引用。控制面在事务内登记一批产物，将引用交给后续工位。
3. 需要处理的信号可以让工位等待厂长。Operator 不能直接登记 Artifact、Material、Conversion，不能通过 `MAO_OPERATOR_OUTPUT_DIR` 交付产物。
4. Registry 单独从配方和运行配置生成 `argv`、`env`、`timeoutS`，按 `stream-json` 或 `codex-jsonl` 汇总成本、会话、异常事件和结果。

## 6. 错误

直接输出 `mao.record` 触发 `operator-direct-product-forbidden`。运行上下文不匹配时报 `MACHINE_OUTPUT_CONTEXT_INVALID`。缺少必要字段或类型非法时报 `MACHINE_PRODUCT_INVALID`。

## 7. 验收测试

- 验收：`backend/tests/business-runtime.test.ts#rejects direct staged Operator products before downstream dispatch`
- 验收：`backend/tests/async-coordinators.test.ts#async Operator cannot bypass Machine output collection with records or staged files`
- 验收：`backend/tests/legacy-operator.test.ts#counts unknown or malformed Claude events and uses the last typed result`

同步和异步路径都应阻止绕过 Machine 收货。Registry 转录遇到坏行时应统计异常并使用最后一条有类型的结果。

## 8. 错误示范与正确示范

错误做法是让 Operator 自报已交付文档。正确做法是调用 Machine 生成文档并由控制面验收回执中的产物。

## 9. 风险与注意事项

Harness 成功退出只表明本次调用结束。是否产出、来源是否可信，以控制面已收货的记录为准。
