# mcp2cli 外部能力台账

## 1. 目的与范围

`mcp2cli` 为 MCP、OpenAPI 和 GraphQL 能力提供共同的持久执行边界。高频能力可以走 native surface，低频能力可以走 CLI surface，但两者使用同一 requestId、租约、代次和回执模型。

## 2. 依赖

- 实现：`backend/src/mcp2cli-ledger.ts#Mcp2CliLedger`
- 实现：`backend/src/mcp2cli-ledger.ts#Mcp2CliCatalogBridge`
- 实现：`backend/src/mcp2cli-ledger.ts#executeMcp2CliOperation`
- 接线：`backend/src/capabilities/catalog.ts#Catalog` 的写 action 通过可选 `CatalogExecutionBoundary` 进入 `Mcp2CliCatalogBridge`。`InsideSession` 为每个受控会话注入同一业务数据库中的 ledger、machine scope、operator scope 和 source generation。读 action 继续使用原生快速路径。

## 3. 接口

`begin` 建立幂等台账，`claim` 取得带 owner 和 epoch 的租约，`renew` 续租，`returned` 写入成功回执，`unknown` 保留效果未知状态，`reconcile` 依据外部证据完成对账。`CatalogBridge.call` 在已有成功回执时只回放，不重复调用，未知效果必须先对账。外部应用实例可用 `sourceGeneration` 标识，进程重启或配置代次变化时必须先以新 generation 获取状态证据，旧 generation 的 returned 回执不能直接证明新实例有效。

## 4. 数据格式

操作台账以 requestId 绑定 source、machine、action、surface、revision 和输入摘要。未显式提供 machineId 的旧调用会使用 sourceId 作为兼容身份。租约具有 leaseId、owner、epoch、过期时间和心跳时间。事件具有 request 级因果序号。输入标识、错误码和回执采用规范化 JSON 与 UTF-8 摘要。

## 5. 行为

1. 同一 requestId 只能绑定同一输入、surface 和 revision。冲突拒绝。
   `CatalogBridge.call` 即使在已有 returned 回执的 replay 路径，也必须先执行同样的绑定检查，不能用旧回执静默接受不同输入或 revision。
2. 并发 claim 只有一个执行者可以进入 leased 状态，竞争失败返回可分类的租约错误。
3. claim 在发现当前租约已过期时，会在同一事务中将旧租约标记为 expired、将仍处于 leased 的操作转为 unknown 并记录 expired 事件，然后按新的 epoch 建立租约。这样即使周期性 expire 尚未运行，也不会留下隐藏的旧租约阻塞。状态事件顺序为 created、claimed、expired、claimed。
4. invoke 失败会进入 unknown 并保留恢复边界。结果产生但回执提交失败时返回 `MCP2CLI_COMMIT_FAILED`，不得伪装成传输失败。
5. 过期租约进入 unknown。重复执行未知效果前必须先 reconcile。late-claim 只关闭租约边界并重新领取，不会自动重放外部效果，旧执行者的回执仍会因 epoch/lease fencing 被拒绝。
6. `renew`、`returned` 和 `unknown` 只能作用于仍处于 `leased` 且同时匹配 `lease_id` 与 `lease_epoch` 的台账。终态或已解绑的操作即使租约行异常保持 active，也必须返回 `MCP2CLI_LEASE_CONFLICT`。
7. 显式传入的操作时间必须处于服务端时钟的允许偏差内，默认最大偏差为 5 分钟。超出窗口返回 `MCP2CLI_CLOCK_SKEW`，防止客户端时钟漂移伪造租约有效期或事件顺序。服务端自动时间仍由 ledger clock 提供。
8. 本阶段已验证 request 幂等、租约 fencing、状态转换事务、事件顺序、对账人和证据摘要绑定、时钟偏差拒绝，以及独立外部应用进程的 CrossDesk 配置到应用 MCP 闭环和丢回复后的 evidence/reconcile。
9. 独立外部应用重启后，generation 变化会阻止旧 requestId 的成功回放。新实例状态为空或不可用时，操作必须进入 unknown 并通过 evidence/reconcile 形成 failed 或 returned 的明确结论。
10. requestId 一旦绑定了 `sourceGeneration`，后续重放必须继续提供完全相同的 generation。省略或替换 generation 都返回 `MCP2CLI_SOURCE_CHANGED`。没有 generation 的旧兼容台账也不能接受带 generation 的对账证据。
11. MCP、OpenAPI 和 GraphQL 适配器都接收同一调用上下文。MCP 通过 `mao/revision` 与 `mao/sourceGeneration` 元数据传递，HTTP 适配器通过 `Mao-Revision` 与 `Mao-Source-Generation` 请求头传递。
12. `Catalog.reopen` 和 `Catalog.reconnect` 是受控重连入口。它们先关闭所有旧 Provider、清除旧 entries，再重新发现能力。并发重连共享一个握手 Promise，并递增连接 epoch。该操作只重建连接和能力目录，不会自动重放未知或待处理的写效果。
13. `Catalog.invoke` 在读操作遇到传输断连、EOF 或过期 revision 时执行一次共享重握手，并在新目录仍匹配原 revision 时重试一次。写操作只完成重握手并返回 `RECONNECT_REQUIRED`，不得自动重放外部效果。`connectionStatus()` 暴露当前握手状态和 epoch，供 Foreman/MRL 绑定生命周期证据。
14. `reconcile` 的证据必须携带与台账完全一致的 `sourceId`、`machineId`、`actionId`、`revision` 和 `inputDigest`，有 generation 的操作还必须携带相同 `sourceGeneration`。没有 generation 的旧台账也不得接受额外 generation。证据可以附带 `observedAt` 和 `payload`，但不能替代这些绑定字段。绑定失败返回 `MCP2CLI_EVIDENCE_MISMATCH`。
15. 台账可分别注入 machine、operator 和 foreman 授权回调。`begin` 先检查 machine，`claim` 检查 operator 或 foreman，`reconcile` 默认检查 foreman。回调返回 `false` 时返回 `MCP2CLI_AUTHZ_DENIED`，不会创建或推进状态。
16. `Catalog.invoke` 对普通写 action 绑定调用方 requestId、sourceId、machineId、surface、revision、输入摘要和 source generation，并在 provider action 前取得 ledger lease。reviewed CrossDesk application source 由 `applicationProvider` 在实际 host `application.call` 边界执行同一桥接，携带真实桌面 source generation 和 owner。这样应用层不会与外层 Catalog 重复领取同一 requestId 的租约。成功写入 returned receipt，provider 异常转为 unknown，已有 returned 回执只回放结果且不重新派发。没有 execution boundary 的独立 Catalog 仍保持兼容，适用于只做协议适配的测试和只读场景。
17. 受控主机的 application MCP 目录通过 CrossDesk pipe 的 `application.catalog` 和 `application.call` 发现与调用。集群 relay 只转发已登记桌面、匹配当前 desktop generation 和 connection epoch 的请求，catalog 仅返回受限的 tools、resources、prompts，调用必须携带 application revision 和 generation。该路径不接受任意 URL、TCP 端口或未登记桌面。
18. 本机 MAO 不在 Bun 进程内绕过 CrossDesk host。host 发现未随 bind manifest 固化的受管应用时，发送受限的 `application_provider.request`，父端只从当前桌面 generation 登记的 reviewed provider 返回 catalog 或一次工具结果，再以 `application_provider.response` 回写。父端复核 application、tool、revision、generation、接管状态和结果大小，host 收到异常或未登记应用时 fail closed。该回调只用于同一 CrossDesk pipe，不开放 URL、TCP、shell 或任意子进程。
19. application provider 的登记和资源生命周期必须成对结束。应用重连、CrossDesk 握手失败、代次变化、会话关闭或 host 撤销时，先撤销 host 端登记，再关闭 provider 实例。清理错误不得覆盖原始故障，同一 provider 不得重复关闭。

## 6. 错误

常见错误包括 `MCP2CLI_REQUEST_CONFLICT`、`MCP2CLI_SOURCE_CHANGED`、`MCP2CLI_LEASE_HELD`、`MCP2CLI_LEASE_EXPIRED`、`MCP2CLI_RECONCILIATION_REQUIRED`、`MCP2CLI_RECONCILE_CONFLICT`、`MCP2CLI_EVIDENCE_MISMATCH`、`MCP2CLI_AUTHZ_DENIED`、`MCP2CLI_CLOCK_SKEW` 和 `MCP2CLI_COMMIT_FAILED`。

## 7. 验收测试

- 验收：`backend/tests/mcp2cli-ledger.test.ts#claim contention returns a classified lease conflict and preserves one active winner`
- 验收：`backend/tests/mcp2cli-ledger.test.ts#Catalog write actions use the durable mcp2cli bridge and replay without redispatch`
- 验收：`backend/tests/mcp2cli-ledger.test.ts#reviewed CrossDesk application writes use the same ledger at the host call boundary`
- 验收：`backend/tests/mcp2cli-ledger.test.ts#event sequence preserves causal order when timestamps are identical`
- 验收：`backend/tests/inside-capabilities.test.ts#external application loop records CrossDesk configuration, MCP production, repair fallback and MCP resume`
- 验收：`backend/tests/external-app-process.test.ts#independent external app process closes CrossDesk to MCP and reconciles a lost reply`
- 验收：`backend/tests/crossdesk-application-catalog.test.ts#CrossDesk application catalog discovers a bounded host MCP surface and invokes through the same pipe`
- 验收：`backend/tests/crossdesk-local.test.ts#CrossDesk host parent provider callback keeps catalog and call fenced by revision and generation`
- 验收：`backend/tests/desktop-sharing.test.ts#cluster desktop relay exposes only the registered CrossDesk application catalog`

## 8. 错误示范与正确示范

错误做法是在 unknown 结果上重新 dispatch，或者重复使用同一 reconciliationId 提交不同证据。正确做法是由明确的 reconcilerId 使用唯一 reconciliationId 提交证据摘要。相同对账请求可安全重放，不同结果会被拒绝。

## 9. 风险与注意事项

当前 hardening 已覆盖并发竞争、状态转换事务、事件因果序号、schema version、machine/operator/foreman 授权回调、对账证据身份绑定、独立外部应用进程的断连对账验收。


