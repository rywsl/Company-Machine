# Operator 执行与 Machine 收货

## 1. 目的与范围

业务 Operator 选择 Machine 工具、传递输入、报告信号并等待结果。Machine 负责业务实现与生成产物。Registry 工位另有基于快照的调用与转录接口。

## 2. 依赖

- 实现：`backend/src/operator.ts#OperatorCoordinator`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/operator-machines.ts#operatorTask`
- 实现：`backend/src/production-delivery.ts#evaluateDelivery`
- 实现：`backend/src/production-delivery.ts#deliveryAvailable`
- 实现：`backend/src/production-quality.ts#productionQuality`
- 实现：`backend/src/production-quality.ts#reviewerBinding`
- 实现：`backend/src/production-quality.ts#checkQualityNumbers`
- 实现：`backend/src/operator-machines.ts#reviewProducts`
- 实现：`backend/src/db.ts#recordMachineOutputs`
- 实现：`backend/src/legacy/operator.ts#buildInvocation`
- 实现：`backend/src/legacy/operator.ts#parseTranscript`

## 3. 接口

脚本输入和官方 Harness 的动态任务均包含 `productionTask`。当前领取者可无参数请求 `operator.task.get` 查看本阶段目的、主 Machine、可用工具、授权文件、待交端口和本次回执。用 `machine.list` 的 `machineId` 参数可直接查询主 Machine，结果标记 `primary=true`。主 Machine 不可用时，按任务中的申请说明联系厂长。

脚本和官方 Harness 通过邮箱 `machine.call` 请求工具。脚本输出的 `mao.machine_call` 只记录调用过程。`operator.signal` 将问题和执行状态交给厂长。Registry 用 `renderBrief` 渲染任务，`buildInvocation` 生成参数与环境，`parseTranscript` 读取执行摘要。

## 4. 数据格式

Machine 回执的 `products` 每项须有 `kind`、`summary`。`record_type` 可为 `artifact` 或 `material`，省略时按 `material` 处理。来源证明关联 Machine、可选 Operator、`runId`、`unitRunId`、`attempt`、`callId`，并按实际来源附带 `revisionId` 与 `ownershipDigest`。

## 5. 行为

1. 按工位绑定及本次执行配置准备输入，工具能力限定在有效领取期内。Machine 内部可组合多个工具并共享状态。
2. 收货时复核运行、项目归属、尝试次数、输入血缘和文件引用。控制面在事务内登记一批产物，将引用交给后续工位。
3. 需要处理的信号可以让工位等待厂长。Operator 不能直接登记 Artifact、Material、Conversion，不能通过 `MAO_OPERATOR_OUTPUT_DIR` 交付产物。
4. Registry 单独从配方和运行配置生成 `argv`、`env`、`timeoutS`，按 `stream-json` 或 `codex-jsonl` 汇总成本、会话、异常事件和结果。
5. 有生产契约时，主 Machine 的每个产品按 `portId` 和 `kind` 验收。未指定端口时，类型须唯一匹配。产品需保留本次输入及血缘，`requiredFiles` 中每个路径须有对应文件、摘要和授权。
6. 缺少必交产物时记录 `operator-output-gate-missing`，报告端口、类型、文件、已收到的引用和补交方式。故障核销依赖业务成功及匹配契约的实际生产证明，复用历史交付不证明 Machine 已恢复生产。
7. 工位输出和系统输出的 `acceptance` 同时生效。`criteria` 支持单条或多条条件。平台按点分路径读取产物 `evidence` 中的有限数值，逐条执行 `>=`、`<=`、`>`、`<`、`=`、`==` 或 `!=` 比较。缺失、字符串或任一比较失败均拒绝交付。兼容字段 `quality="checked"` 要求 `status="validated"` 且 `evidence.check="ok"`。
8. 主观条件须指定同系统内已发布、就绪且有独立标识的自编质检 Machine，字段为 `reviewMachineId` 和可选的 `reviewTool`。配置冲突、与主 Machine 相同、工具无效或缺少配置时阻止发布，并向厂长指出端口和修复方式。项目级操作只能使用项目可见的质检 Machine。运行固定质检源码、项目与定义摘要。
9. 主产物登记完成且基础条件满足后，平台向质检 Machine 发送 `input`，包含 `runId`、`unitRunId`、`attempt`、`contractDigest`、`portId`、`acceptance` 数组和 `artifact`。仅接受 `output.passed=true` 且 `output.evidence` 为非空对象的独立回执。任务预览和完成事务重新核对调用、尝试、冻结契约、产物及附件摘要。新尝试须重新质检。历史契约缺少必要质检绑定时，提示重新发布并新建运行。
10. 工位成功时输出只保留验收通过的引用。同批未通过项不会进入下游。手选上游产物和运行物料解析均核对收货结果，验收后被修改的受检产物不可再次选择。

## 6. 错误

直接输出 `mao.record` 触发 `operator-direct-product-forbidden`。运行上下文不匹配时报 `MACHINE_OUTPUT_CONTEXT_INVALID`。缺少必要字段或类型非法时报 `MACHINE_PRODUCT_INVALID`。

数值不合格返回 `quality-number-failed`。缺少、拒绝或失效的独立回执分别对应 `independent-review-required`、`independent-review-rejected`、`independent-review-invalid`。创建运行时如质检配置失效，返回 `BUSINESS_RUN_CONTRACT_INVALID`，连线记录配置故障，不要求补充运行参数。

## 7. 验收测试

- 验收：`backend/tests/production-delivery.test.ts#a normal ACP end without products fails the first stage without launching the downstream agent`
- 验收：`backend/tests/production-delivery.test.ts#quality publication rejects missing, self, unpublished, foreign and conflicting reviewers with a Foreman hint`
- 验收：`backend/tests/production-delivery.test.ts#numeric evidence must meet every frozen unit and system condition before downstream or manual selection`
- 验收：`backend/tests/production-delivery.test.ts#sync independent Machine reviews bind verified files and reject stale or changed products`
- 验收：`backend/tests/production-delivery.test.ts#async independent Machine reviews bind verified files and reject stale or changed products`
- 验收：`backend/tests/operator-faults.test.ts#a debug result verifies the original unit only when linked to the active fault and its output contract`
- 验收：`backend/tests/business-runtime.test.ts#rejects direct staged Operator products before downstream dispatch`
- 验收：`backend/tests/operator-recovery.test.ts#startup settles only Operator claims whose local owner has exited`
- 验收：`backend/tests/async-coordinators.test.ts#async Operator cannot bypass Machine output collection with records or staged files`
- 验收：`backend/tests/legacy-operator.test.ts#counts unknown or malformed Claude events and uses the last typed result`

同步和异步路径都应阻止绕过 Machine 收货。Linux 能确认本机领取进程已退出时，独立工位可继续调度。恢复后仍需拒绝由 Operator 自报的产物，同时保留原中断工位的已有输出。Registry 转录遇到坏行时应统计异常并使用最后一条有类型的结果。

## 8. 错误示范与正确示范

错误做法是让 Operator 自报已交付文档。正确做法是调用 Machine 生成文档并由控制面验收回执中的产物。

## 9. 风险与注意事项

Harness 成功退出只表明本次调用结束。是否产出、来源是否可信，以控制面已收货的记录为准。
