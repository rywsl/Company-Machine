# mcp2cli 外部能力台账

## 1. 目的与范围

`mcp2cli` 为 MCP、OpenAPI 和 GraphQL 能力提供共同的持久执行边界。高频能力可以走 native surface，低频能力可以走 CLI surface，但两者使用同一 requestId、租约、代次和回执模型。

## 2. 依赖

- 实现：`backend/src/mcp2cli-ledger.ts#Mcp2CliLedger`
- 实现：`backend/src/mcp2cli-ledger.ts#Mcp2CliCatalogBridge`
- 实现：`backend/src/mcp2cli-ledger.ts#executeMcp2CliOperation`

## 3. 接口

`begin` 建立幂等台账，`claim` 取得带 owner 和 epoch 的租约，`renew` 续租，`returned` 写入成功回执，`unknown` 保留效果未知状态，`reconcile` 依据外部证据完成对账。`CatalogBridge.call` 在已有成功回执时只回放，不重复调用，未知效果必须先对账。

## 4. 数据格式

操作台账以 requestId 绑定 source、action、surface、revision 和输入摘要。租约具有 leaseId、owner、epoch、过期时间和心跳时间。事件具有 request 级因果序号。输入标识、错误码和回执采用规范化 JSON 与 UTF-8 摘要。

## 5. 行为

1. 同一 requestId 只能绑定同一输入、surface 和 revision。冲突拒绝。
2. 并发 claim 只有一个执行者可以进入 leased 状态，竞争失败返回可分类的租约错误。
3. invoke 失败会进入 unknown 并保留恢复边界。结果产生但回执提交失败时返回 `MCP2CLI_COMMIT_FAILED`，不得伪装成传输失败。
4. 过期租约进入 unknown。重复执行未知效果前必须先 reconcile。
5. 本阶段已验证 request 幂等、租约 fencing、事件顺序和 CrossDesk 配置到应用 MCP 的 localhost 闭环。状态转换尚未宣称为完整事务闭环，证据身份绑定、完整 schema migration 和独立外部进程验收仍是后续工作。

## 6. 错误

常见错误包括 `MCP2CLI_REQUEST_CONFLICT`、`MCP2CLI_LEASE_HELD`、`MCP2CLI_LEASE_EXPIRED`、`MCP2CLI_RECONCILIATION_REQUIRED` 和 `MCP2CLI_COMMIT_FAILED`。

## 7. 验收测试

- 验收：`backend/tests/mcp2cli-ledger.test.ts#claim contention returns a classified lease conflict and preserves one active winner`
- 验收：`backend/tests/mcp2cli-ledger.test.ts#event sequence preserves causal order when timestamps are identical`
- 验收：`backend/tests/inside-capabilities.test.ts#external application loop records CrossDesk configuration, MCP production, repair fallback and MCP resume`

## 8. 错误示范与正确示范

错误做法是在 unknown 结果上重新 dispatch。正确做法是先读取同一 request 的外部证据并调用 reconcile，再按新的 requestId 发起新的动作。

## 9. 风险与注意事项

当前 hardening 已覆盖并发竞争和事件因果序号，仍需要把每个状态转换、事件写入和 schema migration 收拢到统一事务边界，并补充独立外部应用进程的断连对账验收。
