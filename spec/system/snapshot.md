# Registry 快照与运行版本

## 1. 目的与范围

为 Registry 的 Run 与 Job 固定可复查的执行输入。每次调度使用已绑定的 epoch，编辑工作目录或激活其他版本不改变已有运行的定义。

## 2. 依赖

- 实现：`backend/mrl/factory/constitution-limits.ts#constitutionLimits`
- 实现：`backend/mrl/factory/constitution-limits.ts#budgetViolations`

- 实现：`backend/src/legacy/snapshot.ts#readRegistryTree`
- 实现：`backend/src/legacy/snapshot.ts#freezeRegistrySnapshot`
- 实现：`backend/src/legacy/snapshot.ts#restoreRegistrySnapshot`
- 实现：`backend/src/legacy/snapshot.ts#RegistrySnapshotStore`
- 实现：`backend/src/legacy/async-registry-snapshots.ts#AsyncRegistrySnapshots`

## 3. 接口

`loadSnapshot` 读取并校验当前目录。`RegistrySnapshotStore.capture` 冻结有效内容，`materialize(epoch, fallbackRegistry?)` 恢复。异步存储可按激活的提交捕获文件并以 `readFrozen` 查询。`Snapshot` 提供文档、类型闭包、事实、属性、validator 和编译表达式查询。

## 4. 数据格式

- 将相对路径统一为 `/`，以每个文件的原始字节摘要构成清单，计算规范清单的 SHA-256。epoch 为 `e-` 加该摘要前 16 位十六进制字符。非 Spec 文件也参与。
- 冻结行含 `tree_digest、payload、payload_digest`。版本 1 的载荷保留解析后的 Registry 和校验结果，移除机器上的根路径与编译对象。完整性摘要覆盖树摘要、换行和载荷。

## 5. 行为

1. 应用配置的治理规则来源，执行 Registry 校验，仅通过的快照可供运行绑定。
2. 恢复时核对完整摘要，从已保存的定义、类型关系、解析结果及表达式站点重建查询能力。名义类型按主版本解析到有效的非退役次版本。
3. 只有找不到冻结记录且提供了候选目录时，同步存储才尝试从目录恢复。候选 epoch 必须匹配。已有 Run 不能交给绑定其他 epoch 的 LineRunner 推进。

4. 宪法的工位和产线声明预算上限从已解析规则提取。即使没有附加诊断，超额也不得进入运行。恢复旧快照时只检查其自身冻结的上限，不能借用新规则。历史签名仍按原文校验，旧版中有冲突的上限需要先修订再启用。

## 6. 错误

无效定义为 `REGISTRY_INVALID`，附静态诊断。无法找到版本为 `EPOCH_NOT_FOUND`，绑定不符为 `EPOCH_MISMATCH`，载荷摘要或格式损坏为 `EPOCH_CORRUPT`。未知表达式站点返回 `SUBJECT_UNKNOWN`。

## 7. 验收测试

- 验收：`backend/tests/constitution-governance.test.ts#budget declarations use one compiled meaning for proposals, admission and frozen recovery`

- 验收：`backend/tests/legacy-snapshot.test.ts#matches an independent tree hash across directories and includes non-Spec files`
- 验收：`backend/tests/legacy-snapshot.test.ts#reopens the original documents, constitution and resolutions after the source Registry changes`
- 验收：`backend/tests/legacy-snapshot.test.ts#looks up typed predicates and templates by subject before and after reopening`
- 验收：`backend/tests/legacy-snapshot.test.ts#rejects a Run tick from a LineRunner bound to a different epoch`

对比独立树摘要，在源文件变化后重新打开原规则、解析关系与表达式，并拒绝跨版本调度。

## 8. 错误示范与正确示范

- 错误示范：恢复运行时直接对当前目录调用 `loadSnapshot`，即使其文件已变化也继续执行。
- 正确示范：读取 Run 记录中的 epoch，按该值恢复快照并检查绑定，缺少同版本数据时明确失败。

## 9. 风险与注意事项

短 epoch 用于定位，不能代替完整摘要。Git 提交号和 Registry 内容摘要应分别保存，单独知道提交号不足以重建运行时治理配置。
