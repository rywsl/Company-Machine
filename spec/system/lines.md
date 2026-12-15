# Registry 产线计划与运行

## 1. 目的与范围

把 Registry 的 Line 编译成可持久化的 RunPlan，用 Run 和节点记录依赖推进、预算、产物及取消。这里的运行状态适用于 Registry 产线，不能直接套用到 Web 业务图的并行执行单元。

## 2. 依赖

- 实现：`backend/src/legacy/runplan.ts#RunPlan`
- 实现：`backend/src/legacy/runplan.ts#compileRunPlan`
- 实现：`backend/src/legacy/dynamic-switch.ts#compileDynamicRunPlan`
- 实现：`backend/src/legacy/runs.ts#RunStore`
- 实现：`backend/src/legacy/line-runner.ts#LineRunner`
- 实现：`backend/src/legacy/async-line-runner.ts#AsyncLineRunner`

## 3. 接口

`compileRunPlan` 编译静态接线，`compileDynamicRunPlan` 处理动态结构。`LineRunner.start` 创建运行，`tick` 推进一轮，`run` 持续推进。CLI 的 `line plan LINE` 查看计划，`line run LINE --in PORT=BEAN` 新建运行，`line exec RUN` 推进已有运行。

## 4. 数据格式

- `RunPlan.toJSON()` 保存 `line、epoch、inputs、input_requires、budget_cap_usd、budget_items、nodes、outputs、keep` 等。节点记录角色、参数、模板、依赖、端口来源、预算和隐式转换解析。`digest()` 对规范 JSON 字节求摘要。
- Run 跟踪计划摘要、输入、变体、费用上限、预留、已花费、输出、触发来源、缓存开关及 Sink 模式。节点状态为 `WAITING、SUBMITTED、DONE、FAILED、SKIPPED`。

## 5. 行为

1. 编译检查端口、类型、参数和循环依赖，按依赖层排序。隐式转换节点也要计入预算并记录接线解析。恢复用 `RunPlan.fromJSON`，同时核对产线、epoch 和摘要。
2. 推进时在事务中结算已结束作业、预留费用并提交就绪节点，实际容器执行在事务外。提交失败时回滚作业与预算。缓存命中保留原 Job 历史，本次新增费用为零。
3. `PENDING` 进入 `RUNNING`。所有节点完成或跳过才可 `SUCCEEDED`。失败或取消先进入 `FAILING` 或 `CANCELLING`，待活动工作退出后落为 `FAILED` 或 `CANCELLED`。失败节点可通过显式重试恢复推进，重建仅面向已结束的运行。

## 6. 错误

计划错误为 `RUN_PLAN_INVALID`，来料不合格为 `RUN_INPUT_INVALID`，绑定不符为 `EPOCH_MISMATCH`。预留将超预算时返回 `RUN_BUDGET_EXHAUSTED`。运行未结束且无可推进任务时同步执行器报 `RUN_STUCK`。

## 7. 验收测试

- 验收：`backend/tests/legacy-runplan.test.ts#produces stable JSON, digest and persisted-plan round trip`
- 验收：`backend/tests/legacy-runplan.test.ts#injects a converter while retaining wire resolution and its budget item`
- 验收：`backend/tests/legacy-runs.test.ts#rolls back job creation and budget when submission fails, and persists retry and cancel`
- 验收：`backend/tests/legacy-runs.test.ts#completes a cache hit with original Job history, zero cost and one event`
- 验收：`backend/tests/legacy-async-line-runner.test.ts#Promise-only line runner submits and settles a dependency chain`

核对计划摘要往返、转换费用、提交回滚、命中费用与异步依赖链。每次恢复需保留已结算结果。

## 8. 错误示范与正确示范

- 错误示范：恢复时重新编译已编辑的 Line，并用新节点顺序覆盖旧 Run。
- 正确示范：通过 `line exec RUN` 继续冻结计划。需要重新执行已结束的运行时使用 `line rebuild RUN`，保留原记录。

## 9. 风险与注意事项

`DONE` 是单个节点的状态，不能提前结束仍有并行工作的 Run。子产线、map、until 和 Planner 的额外约束见 [动态产线](dynamic.md)。
