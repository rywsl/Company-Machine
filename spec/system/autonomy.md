# Objective 授权、派工与预算

## 1. 目的与范围

描述受工厂授权约束的异步 Objective 执行。目标、契约、计划、派工与预算共同限定一次自主运行，结果核验见 [continuity.md](continuity.md)。

## 2. 依赖

- 实现：`backend/src/objective-authority.ts#ObjectiveContractAuthority`
- 实现：`backend/src/async-coordinators.ts#runObjectivePlan`
- 实现：`backend/src/objective-plan.ts#validateObjectivePlan`
- 实现：`backend/src/objective-worker.ts#OfflineObjectiveWorkers`
- 实现：`backend/src/objective-dispatch.ts#ObjectiveTaskDispatchStore`
- 实现：`backend/src/objective-budget.ts#ObjectiveBudgetLedger`

## 3. 接口

宿主登记并授权契约，目标引用该契约。厂长在有效领取权下提交计划并派工。Worker 通过 `claim` 领取分配，通过 `startRun` 启动指定产线。

## 4. 数据格式

目标的 `data` 包含 `intent`、`observation_scope`、`contract` 和可选 `rules`。契约的 `cases` 至少一项，当前支持以 `station:<名称>@<版本>` 为对象的 `job` 断言。派工固定 `cycle_id`、`task_id`、`plan_asset`、`epoch` 和 Worker 绑定摘要。

## 5. 行为

1. 登记时检查工厂范围和 MRL 布尔断言，授权时冻结 Registry 和文件标准。派工前复核授权、恢复接纳、活动周期和固定标准。
2. 由领取者、代次和到期时间限制 Worker 操作。启动时核对产线和规范化输入，确保输入均已封存且未过期。相同任务重复启动返回原运行。
3. 在建单事务内按派工消息预留运行预算，检查总额和 UTC 日额度。关闭缓存复用，写入运行请求及 `execution_origins` 中的目标、周期、任务归属。
4. 厂长按本机或离线环境和派工开关选择[目标规划指令](prompts.md)。未启用派工时只允许 `idle` 或 `blocked`，并清空选择及任务列表。启用派工时，`work` 只能引用当前提供的工位、产线及已封存输入。Worker 按已绑定的通信方式接收 MCP 或 JSON 指令。平台独立校验计划、输入与执行权。

## 6. 错误

无效契约报 `ASSET_CONTRACT_INVALID`，领取失效报 `LEASE_LOST`。请求键冲突、路由偏离固定版本、预算不足分别报 `RUN_REQUEST_CONFLICT`、`REGISTRY_ROUTE_CHANGED`、`OBJECTIVE_BUDGET_EXCEEDED`。

## 7. 验收测试

- 验收：`backend/tests/objective-worker.test.ts#objective planning and evidence prompts preserve the authorization branches in both languages`
- 验收：`backend/tests/objective-worker.test.ts#async recovery drives an objective from discovery through Worker submission and Foreman evaluation`

- 验收：`backend/tests/objective-authority.test.ts#host authority freezes the registry standards of an immutable factory job contract`
- 验收：`backend/tests/objective-authority.test.ts#objective budget reservations remain single-use across workers, UTC midnight and restart`
- 验收：`backend/tests/objective-dispatch.test.ts#objective task assignment pins the Registry Agent and fences two independent claimants`

核对冻结标准、跨日重启的预算幂等性和竞争领取下的唯一执行权。

## 8. 错误示范与正确示范

错误做法是允许 Worker 在启动时改选输入。正确做法是核对固定计划的产线与输入摘要，发现偏差即拒绝请求。

## 9. 风险与注意事项

预算预留约束平台受管操作。它本身不能证明外部模型服务已执行消费上限。
