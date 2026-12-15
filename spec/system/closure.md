# Registry 动态产线与执行边界

## 1. 目的与范围

规定动态节点如何从冻结计划展开，以及重启、取消和预算约束下的结果传播。范围限定在 Registry Line。

## 2. 依赖

- 实现：`backend/src/legacy/dynamic-switch.ts#compileDynamicRunPlan`
- 实现：`backend/src/legacy/dynamic-until.ts#untilHolds`
- 实现：`backend/src/legacy/dynamic-map.ts#readMap`
- 实现：`backend/src/legacy/dynamic-subline.ts#restoreSubline`
- 实现：`backend/src/legacy/runplan.ts#RunPlan`

## 3. 接口

计划入口 `compileDynamicRunPlan(snapshot, lineRef)` 解析静态工位、转换器和动态结构。`factory line plan LINE` 输出序列化计划，执行时按计划和持久节点状态推进。

## 4. 数据格式

`PlanNode.kind` 支持 `station`、`converter`、`switch`、`until`、`subline`、`map`。绑定记录目标端口、来源类别、节点与输出端口。`until` 使用 `cond` 和 `max_iter`。`map` 使用 `over`、`as`、`max_items`、`max_parallel` 和 `overflow`。

## 5. 行为

1. `switch` 依次求值，选取首个真分支，跳过未选分支且不为其创建 Job。选择、跳过与派发结果可在重启后继续使用。
2. `until` 的 `max_iter` 为 1 至 10 的整数。预留有界迭代预算，首次条件为真即停止。达到上限仍未满足则失败，不向下游交付最后一次输出。
3. `map` 按来源顺序聚合，默认并行度为 1。溢出默认在创建实例前拒绝，显式 `truncate` 仅取上游前缀。
4. `subline` 沿用父版本和冻结子计划，挂接前预留子运行预算。重启后复用原子运行，结算一次成本，父运行取消时同步取消挂接的子运行。

## 6. 错误

非法展开配置报 `RUN_PLAN_INVALID`。分支求值错误不得改选默认分支。子运行失败传递给父运行。

## 7. 验收测试

- 验收：`backend/tests/dynamic-switch.test.ts#commits the first true choice, skip and submission in one tick across restart`
- 验收：`backend/tests/dynamic-until.test.ts#fails when until is exhausted without passing the final iteration to dependants`
- 验收：`backend/tests/dynamic-map.test.ts#expands every runtime list item and aggregates outputs in source order`
- 验收：`backend/tests/dynamic-subline.test.ts#settles child costs exactly once and propagates child failure`

分别检查重启后分支选择、迭代耗尽、并发结果顺序和子运行成本归属。

## 8. 错误示范与正确示范

错误做法是按 Map 工位结束时间拼接输出。正确做法是记录来源位置，在汇总时恢复原顺序。

## 9. 风险与注意事项

动态展开会扩大执行规模。并行上限限制同时提交的工作，不能代替总项数、迭代次数和预算限制。
