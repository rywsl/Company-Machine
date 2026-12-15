# Gate 来料与产物质检

## 1. 目的与范围

Registry 的 Gate 负责检查已入库来料、外部文件和工位输出。它给出候选 Bean 与质检结果，调用者依据报告决定是否封存。Web 业务图中 Operator 仍须经 Machine 工具生产业务产物。

## 2. 依赖

- 实现：`backend/src/legacy/gate.ts#Gate`
- 实现：`backend/src/legacy/gate.ts#GateReport`
- 实现：`backend/src/legacy/gate.ts#checkInputsWithLookup`

## 3. 接口

`checkInputs` 和 `checkInputsAsync` 解析来料。`admitExternal(type, files, meta)` 返回报告和可空 Bean。`inspect(stationRef, options)` 根据 `jobId、attempt、outDir` 检查输出，可指定端口并传入来料及参数。

## 4. 数据格式

单值端口使用 `<outDir>/<port>/`，列表端口在其下按 `0/、1/…` 连续排列。根部的 `meta.json` 必须是 UTF-8 JSON 对象。`GateReport` 含 `job_id、station、attempt、verdict、outputs、facts、checks、feedback`，检查项记录端口、下标、阶段、名称、是否通过及细节。

## 5. 行为

1. 输入检查拒绝未封存 Bean、错误基数、未知端口及不满足声明的类型或属性，之后才执行 `admit`。
2. 输出检查拒绝链接、特殊文件和缺失的必填产物。每个物料文件必须恰好匹配一条规则，必填规则须命中，媒体类型须相符。
3. 登记候选，运行 validator 收集实测事实，检查类型的 `always` 和端口 `guarantees`，校验元数据一致性及整端口 `accept`。列表保留声明的顺序，整体检查索引为 `-1`。

## 6. 错误

输入失败抛 `INTAKE_REJECTED`。报告中普通约束失败为 `reject`，带设施故障的失败优先归为 `error`，无失败为 `pass`。外部准入仅在通过时返回非空 Bean。

## 7. 验收测试

- 验收：`backend/tests/legacy-gate.test.ts#distinguishes validator rejection from a failed process and malformed facts`
- 验收：`backend/tests/legacy-gate.test.ts#checks list output ordering, facts and whole-port acceptance before sealing`
- 验收：`backend/tests/legacy-gate.test.ts#rejects linked output directories and list ports with a gap`

覆盖验证器拒绝、进程故障、异常事实、整列验收和目录越界风险。候选登记成功不能替代通过报告。

## 8. 错误示范与正确示范

- 错误示范：列表端口只写 `parts/0/` 和 `parts/2/`，然后按数据库存在候选记录判断成功。
- 正确示范：写 `parts/0/` 与 `parts/1/`，等待整端口检查通过，按报告中的顺序封存输出。

## 9. 风险与注意事项

业务拒绝可提供修正反馈。验证设施出错应保留其失败原因，避免将运行环境故障误记为来料不合格。
