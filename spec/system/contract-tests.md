# Registry 契约测试与基线

## 1. 目的与范围

在绑定的快照上验证类型校验器、工位样本和转换器，比较前后版本行为并隔离 Sink 试运行。测试报告描述给定样本和配置下的结果。

## 2. 依赖

- 实现：`backend/src/legacy/contract.ts#ContractRunner`
- 实现：`backend/src/legacy/contract.ts#runGolden`
- 实现：`backend/src/legacy/contract.ts#runSinkDryRun`

## 3. 接口

`runValidator` 检查正反样本，`checkFixtureSet` 对比负样本集合。`runGolden` 执行 GoldenSet，可选 Baseline。`runEquivalence` 检查转换等价，`runDiff` 比较版本共享事实。`canary` 查找该工位匹配的样本集及基线。`get/list` 读取报告。

## 4. 数据格式

报告含 `id、kind、subject、verdict、detail、at`，结论为 `pass` 或 `fail`。样本集指定 `station、budget_usd、cases`，每例含名称及可选输入、参数。校验器用 `fixtures.accept` 与 `fixtures.reject` 列出样本路径。

## 5. 行为

1. 样本必须在 Registry 根内，检查相对路径及其真实位置。反例被接受或被移除均应留下失败报告。
2. 作业超时优先使用调用者给定的 `timeoutS`，否则取工位时限。GoldenSet 要求有限非负预算。每例结算实际费用，累计超限即停止后续调度。
3. 观测 `cost_usd` 和 `gate_reject_rate`，后者为已执行样例中未封存的比例。无基线时任一未封存样例导致失败。有基线时按声明的最小值、最大值判断。
4. 等价表达式环境是 `src、dst、params`。Sink 专用试运行只运行方案阶段，即使自动获批、工厂重新打开，也不发布或创建回执。

## 6. 错误

路径越界触发 `CONTRACT_FIXTURE_PATH`，缺少有效时限或预算触发 `CONTRACT_TIMEOUT_REQUIRED` 或 `CONTRACT_BUDGET_REQUIRED`。报告区分 `CONTRACT_BUDGET_EXCEEDED`、`CONTRACT_METRIC_MISSING` 和 `CONTRACT_BASELINE_EXCEEDED`。无方案阶段的 Sink 不能试发布。

## 7. 验收测试

- 验收：`backend/tests/legacy-contract.test.ts#fails when declared negative fixture bytes are accepted`
- 验收：`backend/tests/legacy-contract.test.ts#rejects direct and linked fixture paths outside the Registry before launch`
- 验收：`backend/tests/legacy-contract.test.ts#stops scheduling GoldenSet jobs once their observed cost exceeds the written budget`
- 验收：`backend/tests/legacy-contract.test.ts#keeps an approved propose-only Sink isolated after the factory is reopened`

验收以实际样本字节、解析后的路径、预算超限后的调度次数及重启后零发布记录为准。

## 8. 错误示范与正确示范

- 错误示范：基线只限制费用，却把通过报告解读为所有样本都封存成功。
- 正确示范：要求零拒绝时在 `metrics` 中加入 `{"gate_reject_rate":{"max":0}}`，并检查报告中的 `cases` 和 `gates`。

## 9. 风险与注意事项

预算在样例执行后检查，最后一次花费可能使总计超限。报告会掩码部分敏感赋值，样本本身仍应避免携带真实凭据。
