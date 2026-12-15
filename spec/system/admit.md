# Station 的跨端口准入条件

## 1. 目的与范围

Registry 工位用 `spec.admit` 约束一组来料之间的关系。单端口类型及属性检查由 Gate 执行。此处只决定是否允许本次工位启动，不改变上游 Bean。

## 2. 依赖

- 实现：`backend/mrl/factory/sites.ts#checkExpressionSites`
- 实现：`backend/src/legacy/gate.ts#checkInputsWithLookup`

## 3. 接口

注册时检查表达式站点。运行时 `Gate.checkInputs` 或 `checkInputsAsync` 接收工位引用、按端口组织的 Bean ID 和参数，成功返回解析后的来料。

## 4. 数据格式

`admit` 是可省略的布尔表达式数组。表达式通过 `inputs.<端口>.facts` 读取实测事实，通过 `params` 读取合并默认值后的参数。列表端口是有序集合，规则位置从 `admit[0]` 起计。

## 5. 行为

1. 静态检查端口、参数、事实字段和表达式返回类型。引用自报 `meta` 会发出 `W-ADMIT-META`，严格检查拒绝此警告。可选输入应先判定存在。
2. 运行时先检查来料存在性、封存、基数、类型和 `requires`。端口有问题时跳过整组准入条件。
3. 端口均有效才按声明顺序求值并收集所有失败。仅全部成立才可继续创建 Job。Line 场景把准入失败记在节点上。

## 6. 错误

`INTAKE_REJECTED` 的 `problems` 区分端口问题与 `admit` 失败。求值异常保留规则位置，MRL 求值错误同时带诊断码。拒绝本次启动时，已有 Source 来料仍保持封存。

## 7. 验收测试

- 验收：`backend/tests/admit-static.test.ts#Registry reports a metadata admission warning and strict mode rejects it`
- 验收：`backend/tests/admit-runtime.test.ts#Runner reports port problems before evaluating admission rules`
- 验收：`backend/tests/admit-runtime.test.ts#line run records the failed admission on the node before creating a job`
- 验收：`backend/tests/legacy-gate.test.ts#reports all admission failures and MRL error codes before creating a job`

覆盖严格模式、端口错误优先、多个条件失败的定位及 Line 节点失败且未创建 Job。

## 8. 错误示范与正确示范

- 错误示范：用 `inputs.note.meta.chars == params.length` 保证长度，提交者可自报该值。
- 正确示范：在声明了相应事实的工位使用 `inputs.note.facts.chars == params.length`。比较两个端口时可写 `inputs.note.facts.chars == inputs.reference.facts.chars`。

## 9. 风险与注意事项

改变参数默认值可能改变准入结果。排查时应同时记录运行绑定的 Registry 快照、有效参数和列表输入顺序。
