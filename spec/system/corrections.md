# 候选变更验证与影子执行

## 1. 目的与范围

区分 Registry ChangeSet 和 Web 业务图两类候选验证。前者核对提交差异和真实运行样本，后者按声明的 Harness 绑定运行合成样本。

## 2. 依赖

- 实现：`backend/src/legacy/change-verification.ts#verifyChangeSet`
- 实现：`backend/src/legacy/change-shadow.ts#runShadowWith`
- 实现：`backend/src/legacy/change-stages.ts#ChangeSetStages`
- 实现：`backend/src/business-graph-harness-shadow.ts#runBusinessGraphHarnessShadow`

## 3. 接口

Registry 在批准的候选快照上执行契约与影子检查。业务图由 `runBusinessGraphHarnessShadow` 接收 Operator 绑定、样本和运行选项。两条路径独立产生证据。

## 4. 数据格式

Registry 报告含 `ok`、`runs`、`spent_usd`、`regressions`。业务图样本固定 `unitId`、`profileId`、`runtime`、`model`、`image`、网络、端点、任务和 `outputDigests`。结果为 `passed`、`failed` 或 `not_performed`。

## 5. 行为

1. 核对 Registry 实际差异、不可变项和兼容性。T1 未指定影子运行数时走 GoldenSet 检查，其他回放从活动版本成功且实际执行 Sink 的运行中取样。
2. 回放复用输入和变体，禁用缓存，设置 `sinkMode=dry-run`。按原预算和剩余影子预算中的较小值限制运行。比较同名完成节点各输出端口的类型，记录失败与类型回归。
3. 发布判断同时要求报告成功、开销为有限非负数且未超预算、无回归。
4. 业务图按实际绑定启动合成任务并比较输出摘要。外部 `egress` 样本要求匹配的部署批准、端点与独立凭据。缺少绑定或授权时不得启动。

## 6. 错误

非法回放数量触发 `SHADOW_CONFIG_INVALID`。业务图绑定不符返回 `offline_binding_unavailable`，外部授权缺失返回 `shadow_provider_unapproved`。运行中申请密钥或发送 Operator 信号按 `shadow_resource_requested` 失败。

## 7. 验收测试

- 验收：`backend/tests/changesets.test.ts#executes real diff and GoldenSet jobs before recording a successful shadow`
- 验收：`backend/tests/changesets.test.ts#verifies a T1 Station with contract results and rejects a shadow regression`
- 验收：`backend/tests/business-graph-harness-shadow.test.ts#offline Harness shadow rejects missing, changed, and side-effectful records`
- 验收：`backend/tests/business-graph-harness-shadow.test.ts#async external shadow launches only a deployment-approved synthetic fixture with an isolated credential`

检查实际执行、回归拒绝、产物摘要变化和外部样本授权，防止以空报告证明通过。

## 8. 错误示范与正确示范

错误做法是只读取 `ok` 就放行。正确做法是同时检查回归列表和实际开销，对未执行的业务样本保留原因。

## 9. 风险与注意事项

Registry 回放中的端口类型相同不证明业务内容相同。需要内容保证的场景必须另有契约断言或样本摘要。
