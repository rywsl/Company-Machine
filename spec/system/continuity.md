# Objective 周期结算、证据与恢复

## 1. 目的与范围

周期完成须能从受控派工追溯到真实 Job、输入和验收事实。离线周期结算、迁移来源检查与协议见证各自报告结果。

## 2. 依赖

- 实现：`backend/src/objective-closeout.ts#OfflineObjectiveCloseout`
- 实现：`backend/src/foreman-host.ts#objectiveLogin`
- 实现：`backend/src/objective-worker.ts#OfflineObjectiveWorkers`
- 实现：`backend/src/objective-dispatch.ts#ObjectiveTaskDispatchStore`
- 实现：`backend/src/objective-plan-store.ts#commitObjectivePlan`
- 实现：`backend/src/async-server.ts#createAsyncApp`
- 实现：`backend/src/objective-evaluation.ts#evaluateObjectiveContract`
- 实现：`backend/src/objective-source-closure.ts#inspectObjectiveSourceClosure`
- 实现：`backend/src/objective-source-release.ts#releaseObjectiveSource`
- 实现：`tools/m17-live-resources.ts#inspectM17LiveResources`
- 实现：`tools/m17-witness.ts#runM17ProtocolWitness`
- 实现：`tools/m17-witness.ts#pinSource`

## 3. 接口

结算器领取已派工且任务均已结算的活动周期，按契约用例选择候选 Job。评价器从存储读取执行事实并求值。迁移前检查来源闭包，目标端恢复须经过接纳。

## 4. 数据格式

`ObjectiveCloseoutRequest` 含 `cycle_id`、`objective_id`、`plan_asset`、`epoch`、`task_results`、`cases` 和 `candidates`。异步入口按平台语言渲染 `foreman.objective-evidence`，厂长从本轮候选 Job 中选择证据。每项证据按用例名指向 `{kind:"job",id}`。结果包含 `state`、`checks`、`evidence` 与 `reason`。

## 5. 行为

HA 下原生目标规划和证据选择需要厂长在本机的登录授权。Registry Worker 使用独立的 `login:worker:<Agent 键>`，按完整版本、运行时和目标 ID 核验。授权或容量缺失时不领取、不消耗尝试。证据选择与普通厂长轮次共用登录并发额度，Worker 按自身登录额度执行。目标计划落库、Worker 开单和收尾提交时重新校验。恢复后不迁移原生登录。隔离的离线容器和非 HA 部署保留原有规则。

1. 按本周期事件水位、派工、运行、工位、最终尝试和输入输出核验证据。不能把缓存命中、旧运行或调用者声明的成功当作本轮执行。
2. 任务失败可在选择证据前确定失败。Job 成功仍需满足契约断言。有效结算同时更新周期和预算预留。失效的结算领取可以回收，最多尝试 3 次。
3. 迁移检查沿历史证据核对冻结内容并报告未解析的资源提供方。来源释放与目的端接纳独立记录，恢复按代次核对接受者。
4. `bun run tools/m17-live-resources.ts c10 CONFIG` 按固定的 Registry 提交核对单格产线依赖及资源引用。将 `c10` 换成 `matrix` 后，还会检查四个独立的部署根、领域与运行时的交叉组合，以及四项必需产品。返回 `resources_resolved` 只表示引用可解析，工具不校验授权或产品资格，也不调用供应商。
5. `bun run tools/m17-witness.ts preflight protocol CONFIG` 检查启动条件。`bun run tools/m17-witness.ts protocol DESTINATION CONFIG` 执行协议见证，检查当前异步入口产生的新观测与事件，绑定源码和运行身份。源码变更检查、摘要和隔离启动副本都包含 `shared/` 的语言与消息定义、`prompts/`、`skills/` 及后端静态导入索引。副本从固定的同一组文件加载[角色提示词](prompts.md)，不依赖原工作区中的其他资源。

## 6. 错误

不可信证据报 `OBJECTIVE_EVIDENCE_INVALID`，标准或 Registry 上下文变化报 `ASSET_CONTEXT_STALE`。无法验证的选择结果保留执行中周期，受限重试，不能记作验收通过。

## 7. 验收测试

- 验收：`backend/tests/objective-worker.test.ts#HA native Objective waits for separate planning, Registry Worker and evidence permissions before claiming work`

- 验收：`backend/tests/objective-evaluation.test.ts#objective evaluation uses the bound job and its measured facts, and rejects stale, forged or cached evidence`
- 验收：`backend/tests/objective-evaluation.test.ts#offline objective closeout reclaims an expired selector and closes the cycle and reservation together`
- 验收：`backend/tests/objective-source-closure.test.ts#Objective closure follows historical evidence, verifies frozen bytes, and reports unresolved providers`
- 验收：`backend/tests/objective-authority.test.ts#remote Objective restore acceptance fences resume and records one actor per generation`
- 验收：`backend/tests/m17-witness.test.ts#M17 protocol witness starts the current Async entry and verifies a fresh governed observation and event`
- 验收：`backend/tests/m17-witness.test.ts#M17 preflight distinguishes strict config, selected resources and unsupported live execution`
- 验收：`backend/tests/m17-live-resources.test.ts#formal resource inventory pins Git and checks only the product and auth references consumed by one C10 selection`

核对证据可信度、结算与预算的一致性、冻结内容和恢复接纳。协议见证必须拒绝旧运行标识和没有新增事件的报告。

## 8. 错误示范与正确示范

错误做法是仅凭 Job 成功就宣布目标完成。正确做法是用本周期绑定的 Job 事实逐项求值，保留未通过的领域检查。

## 9. 风险与注意事项

协议见证成功只覆盖已运行的协议场景，不能推断其他实时场景、外部提供方或整套部署已经验收。
