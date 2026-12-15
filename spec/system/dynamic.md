# Registry 动态产线的展开与恢复

## 1. 目的与范围

规定 RunPlan 中 switch、map、until、子产线及 Planner 生成计划的受限展开。动态节点沿用父运行冻结的 Registry 和预算，不能凭生成内容引入任意工位。

## 2. 依赖

- 实现：`backend/src/legacy/dynamic-switch.ts#compileDynamicRunPlan`
- 实现：`backend/src/legacy/dynamic-switch.ts#selectSwitchTarget`
- 实现：`backend/src/legacy/dynamic-map.ts#readMap`
- 实现：`backend/src/legacy/dynamic-until.ts#untilHolds`
- 实现：`backend/src/legacy/dynamic-subline.ts#restoreSubline`
- 实现：`backend/src/legacy/dynamic-plan.ts#compilePlan`

## 3. 接口

`compileDynamicRunPlan(snapshot, lineRef)` 生成包含动态定义的计划。`mapCount` 计算可展开数量，`untilHolds` 判断当前迭代，`freezeSubline` 保存子计划，`compilePlan` 在已有父 Run 上校验 Planner 输出。

## 4. 数据格式

- switch 按声明顺序保存 `when、goto` 及默认分支。求值环境 `bean` 在仅有一份来料时为单值，其余为数组。
- map 的 `over` 引用 `$inputs.<port>`、`<step>.<port>` 或非空标量数组。字面数组需声明别名 `as`。`max_parallel` 缺省为 1，`max_items` 若设置须为正安全整数，`overflow` 默认为 `reject`。
- until 需要非空 `cond` 和 1 至 10 的整数 `max_iter`。条件可读取 `gate.attempt` 与 `out`。map 实例用 `#序号` 后缀，until 迭代用 `@轮次` 后缀。

## 5. 行为

1. switch 等待来源并选择首个为真的分支，其他分支跳过且不创建 Job。无条件命中才取默认分支。已持久化的选择在重启后继续使用。
2. map 先校验上限再建实例，`truncate` 仅保留上游前缀。按并行限制发起作业，以来源顺序聚合。until 预留有界迭代费用，首个满足条件的结果才交给下游。
3. 子产线在父 epoch 内运行，附加前预留上限，取消随父传播，实际费用只结算一次。Planner 输出核对来源、接口、允许清单、嵌套、隐式转换及剩余预算，计划附件与新增节点一起持久化。

## 6. 错误

条件求值异常为 `SWITCH_EVAL`，禁止回退默认分支。非法展开或 until 表达式错误可报 `RUN_PLAN_INVALID`。迭代耗尽后节点失败，末次输出不得透传。Planner 与父快照不一致触发 `EPOCH_MISMATCH`。

## 7. 验收测试

- 验收：`backend/tests/dynamic-switch.test.ts#commits the first true choice, skip and submission in one tick across restart`
- 验收：`backend/tests/dynamic-map.test.ts#rejects runtime Map overflow before creating any instances`
- 验收：`backend/tests/dynamic-until.test.ts#fails when until is exhausted without passing the final iteration to dependants`
- 验收：`backend/tests/dynamic-subline.test.ts#settles child costs exactly once and propagates child failure`
- 验收：`backend/tests/dynamic-plan.test.ts#enforces Plan allowlists, nesting, expanded converter steps, and remaining Run budget`

检查重启后分支选择、溢出前零实例、迭代耗尽无下游、子产线费用及展开后约束。

## 8. 错误示范与正确示范

- 错误示范：设置 `max_items=2`，输入有三项，却期望默认行为静默忽略第三项。
- 正确示范：允许舍弃尾部时显式设 `overflow="truncate"`。必须完整处理时保留 `reject`，使调用方能看到超限。

## 9. 风险与注意事项

并行上限只控制同时发起的工作量，无法限制最终展开总量。设置预算时应包含隐式转换和有界迭代的成本。
