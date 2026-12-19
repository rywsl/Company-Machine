# 管理命令、修订与执行权威

## 1. 目的与范围

同一管理中心共享业务意图、资源版本、外部动作和执行权威。主机是执行位置，厂长会话是操作上下文。

## 2. 依赖

- 实现：`backend/src/management-command.ts#CommandLedger`
- 实现：`backend/src/management-writer.ts#sqlWriterIdentity`
- 实现：`backend/src/management-writer.ts#registerSqlWriter`
- 实现：`backend/src/management-writer.ts#requiresSqlWriter`
- 实现：`backend/src/management-writer.ts#matchesSqlWriter`
- 实现：`backend/src/db.ts#SqliteStore`
- 实现：`backend/src/server.ts#createApp`
- 实现：`backend/src/async-kernel.ts#AsyncBusinessKernel`
- 实现：`backend/src/registry-run-route.ts#verifyRegistryRunRoute`
- 实现：`backend/src/registry-run-route.ts#registryRunRelease`
- 实现：`backend/src/registry-run-route.ts#registryRelease`
- 实现：`backend/src/business-kernel-bridge.ts#captureBusinessKernel`
- 实现：`backend/src/legacy/async-registry-snapshots.ts#AsyncRegistrySnapshots`
- 实现：`backend/src/management-command.ts#lockResources`
- 实现：`backend/src/management-command.ts#writeTransaction`
- 实现：`backend/src/management-resources.ts#ResourceManager`
- 实现：`backend/src/foreman-arbitration.ts#arbitrationMailbox`
- 实现：`backend/src/production-releases.ts#providerCatalog`
- 实现：`backend/src/management-plane.ts#ManagementPlane`
- 实现：`backend/src/management-plane.ts#localAuthorityGuard`
- 实现：`backend/src/production-lineage.ts#freezeRunHistory`
- 实现：`backend/src/production-lineage.ts#recordExecutionHistory`
- 实现：`backend/src/production-lineage.ts#artifactHistory`
- 实现：`backend/src/production-lineage.ts#machineProductHistory`
- 实现：`backend/src/lineage-query.ts#traceLineage`
- 实现：`backend/src/delivery-webhooks.ts#sendWebhook`
- 实现：`backend/src/effect-review.ts#reviewEffect`
- 实现：`backend/src/management-resources.ts#recordLineage`
- 实现：`tools/management-inventory.ts#managementInventory`
- 实现：`tools/management-cutover.ts#stageCutover`
- 实现：`tools/management-cutover.ts#freezeAuthority`
- 实现：`tools/management-cutover.ts#acceptAuthority`

## 3. 接口

命令包含范围、请求标识、业务意图、操作和规范化输入。身份来自受信入口。写入和结果重放都需要授权。

## 4. 数据格式

`management_commands` 绑定请求摘要和意图，`management_intents` 记录规范化输入摘要、决定依据和结果。副作用只在账本记录操作、目标、请求摘要和回执引用，凭据留在保险箱。

## 5. 行为

两个 HTTP 入口都在新建业务运行前移除客户端提供的 `kernel`、`registry_route` 和 `legacy_run_id`。只有服务端根据已配置的业务核验后才可以绑定 Registry。

受治理的异步开单沿用既有灰度分桶。选中的 Git 提交与签名宪法生效后的快照 epoch 分开记录。开单事务锁定指针和灰度配置，校验提交归属。两者不同的情况下，必须存在冻结时保存的来源映射，且快照树和执行载荷摘要均匹配。旧请求重放保留原运行，新的过时请求返回 `REGISTRY_ROUTE_CHANGED`。

业务运行清单 `mao.run-release/1` 对有可信快照的运行增加 `registry`，冻结 epoch、Line、校验或执行用途、文件树及执行载荷摘要。治理路由同时保留选中提交及 active 或 candidate。同步入口从捕获快照的工厂库读取已核验摘要，异步入口在开单事务核对快照、文件清单完整性及配方归属。摘要、用途和来源均参与运行发布编号计算。运行与血缘同事务写入。运行版本直接关联清单中的工位定义，可从运行沿上游追溯到工位，无需在工位运行记录处反转查询方向。`registry:`、`registry-line:`、`registry-commit:` 直接指向此次 `release:`。不改动已经发布的业务图、脚本、Machine 或技能，不从当前路由推断历史。

SQLite 兼容入口首次建账时与异步入口共用历史检查。若管理权威表缺失但仍有历史命令、意图、动作或锁，不签发新身份。检测到 HA 身份前缀或保留的写端指纹时，兼容入口同样停写。

只有管理员可通过 `GET /api/v1/lineage` 从 `resourceId` 追踪上游、下游或两个方向。默认查双向一层，`depth` 限 1 至 8，`limit` 默认 100、最大 256。各方向独立按层查找并防环，合计最多保留 512 条不同关系。同一设备的其他工作不属于当前运行的来源。返回的 `nextCursor` 供下一页使用，遍历结果变化后拒绝旧游标。`boundary` 指示深度或总数截断，存在后续页或截断时 `truncated` 为真。

新运行从当前业务可见的物料和受托上游输入解析真实记录 ID。Machine 登记产物时同时记录已核验的输入引用和登记文件摘要。有结果的已完成分配可追溯到任务，失败尝试不能作为完成凭证。历史缺少证据的关联不以当前配置补写。

文件型 SQLite 工厂在同一事务中创建业务表、索引和历史回填。兼容入口在处理首个请求前固定管理代次。异步入口完成旧内核初始化后才对外提供管理写入。管理账本与执行表分别在短事务内初始化，Git 网关按需载入。提供方托管的数据库保留自身事务边界。 同库的多个 SQLite 连接在更改账本前先取得写锁。仅对可重复建表或尚未进入业务回调的锁竞争执行有界退避。

同一请求和意图在一笔事务内登记。命令变更、回执及待执行动作共同提交。重试不因节点或会话变化而重新执行。按稳定次序协调受影响资源。管理代次采用随机实例标识和递增代次，维护冻结时将已发出尚未确认的操作标记为待核对。切换要求可信维护流程证明旧写端隔离及事务连续，旧进程必须重新加入。

管理工作区保留初始共享版本和私有草稿头。提交、领取与裁决前重新检查已登记的上游依赖及目标引用。对已登记的项目、工位及业务，系统按实际归属自动核对生产目录摘要，包括工位配置、有效资源授权、技能版本、匹配的 Harness 配置与活动运行修订。裁决基线只包含摘要，不包含凭据或账号。竞争修订进入同一裁决案件，新增候选使旧领取失效。领取限时 60 秒，决议再次核验管理代次、基线和候选。资源目录不直接激活生产配置，正式生效仍须业务审批。

HA 的写端指纹以 `writer:` 为前缀保存在 `management_fences`，和普通资源锁的 `sha256:` 命名空间独立。首次建立管理身份或受信维护激活时，在同一事务中登记数据库实例指纹与权威代次。每次核验通过同一 SQL 连接检查可写性与指纹。已存在的权威缺少指纹时不自动补签。新 HA 权威标识包含 `ha-` 前缀，旧标识通过已有写端指纹识别。未启用核验的进程无权写入、领取或重新激活此类数据库，也不会因普通请求误冻结仍正常工作的其他控制面。仅当账本不存在历史命令、动作、锁或其他身份时允许首次生成身份。检测到不匹配或探测异常后，当前控制面立即停止授权，独立事务尝试持久化冻结与在途核对。数据库不可达时拒绝写入。新权威必须核对恢复收据并确认旧写端已隔离、历史连续。相同实例标识的历史回退仍依赖数据库或恢复流程发现，不能凭指纹自动证明复制连续。

会话检出、写入及重放回执时重新核对继承依赖的项目和业务归属。已开放或转人工案件的后续共享提交即使基线最新，也须作为候选加入原案件。私有草稿仍可编辑。裁决会话重读已变化的依赖时刷新案件基线和代次，保留管理员有效领取。所有候选均核对完整后才能直接结案。预览超过 100 个文件、24 KiB 内容或含不可读二进制时，标记 `complete=false`，保留转人工入口。

## 6. 错误

同键异参拒绝。动作超期后不能直接重领。只有外部证据可以结算待核对的动作。数据库回退后须重建管理代次。

## 7. 验收测试

- 验收：`backend/tests/web-runtime-settings.test.ts#run details show the frozen release and verified multi-hop lineage in the existing drawer`
- 验收：`backend/tests/business-runtime.test.ts#pins a BusinessRun to the validated MAO kernel snapshot`
- 验收：`backend/tests/async-kernel.test.ts#selects the governed canary and fires the active Registry triggers once`
- 验收：`backend/tests/async-kernel.test.ts#async public Run and Ingress execute a Registry station and serve the sealed output bytes`
- 验收：`backend/tests/production-releases.test.ts#explicit publication pins script, Machine and skill versions on both stores and rechecks grants on claim`

- 验收：`backend/tests/production-releases.test.ts#both lineage APIs page directed paths, stop at shared hosts and bound cycles without inventing producers`
- 验收：`backend/tests/production-releases.test.ts#a high fanout lineage query limits the whole walk across pages`

- 验收：`backend/tests/management-writer.test.ts#omitting HA mode cannot authorize management, claim an effect or downgrade a frozen writer`
- 验收：`backend/tests/management-writer.test.ts#HA recovery retains the writer requirement with a missing marker or a legacy incarnation`
- 验收：`backend/tests/management-writer.test.ts#the SQLite compatibility entry refuses lost authority metadata and HA writer fingerprints`
- 验收：`backend/tests/management-writer.test.ts#a missing authority row cannot silently bootstrap over an existing ledger`
- 验收：`backend/tests/management-writer.test.ts#an inconclusive writer probe persists a hold and quarantines already dispatched work`

- 验收：`backend/tests/management-core.test.ts#HA writer replacement suspends both commands and pending effects until verified activation`

- 验收：`backend/tests/management-core.test.ts#both catalog readers detect changed grants and invalidate arbitration after a skill change`

- 验收：`backend/tests/management-core.test.ts#management intent executes once for 1000 requests and rejects identity reuse or revoked access`
- 验收：`backend/tests/management-core.test.ts#effect and command commit together and uncertain delivery cannot be blindly reclaimed`
- 验收：`backend/tests/management-core.test.ts#only unsent effects survive a continuous authority handoff and still require current authorization`
- 验收：`backend/tests/management-core.test.ts#three control instances refuse stale authority after a failover or lost dispatch acknowledgement`
- 验收：`backend/tests/management-core.test.ts#100 competing workspaces retain every candidate with one arbitration inbox and one valid claim`
- 验收：`backend/tests/management-core.test.ts#fresh submissions join an open case and the assigned Foreman must inspect every competing candidate`
- 验收：`backend/tests/management-core.test.ts#assigned arbitration refreshes a changed dependency and refuses incomplete content without losing the case`
- 验收：`backend/tests/management-core.test.ts#scoped sessions recheck inherited dependencies before checkout, write and replay`
- 验收：`backend/tests/management-core.test.ts#arbitration preserves administrator claims, renews changed reviews and keeps escalated decisions human`
- 验收：`backend/tests/management-core.test.ts#draft heads keep their shared baseline and changed contracts invalidate a pending decision`
- 验收：`backend/tests/management-core.test.ts#both control entrypoints share business SQL with host registration and independently reject node credentials`
- 验收：`backend/tests/management-core.test.ts#run creation freezes release identities and links only recorded producers on both repositories`
- 验收：`backend/tests/management-core.test.ts#lost webhook acknowledgements block retries until reconciliation and reuse confirmed results`
- 验收：`backend/tests/management-core.test.ts#manual effect review binds the delivery and immutable proof and cannot settle Git or send again`
- 验收：`backend/tests/management-core.test.ts#a dormant SQLite compatibility writer cannot acquire the next authority on its first request`
- 验收：`backend/tests/management-core.test.ts#maintenance freeze stops writes through both existing HTTP entrypoints`
- 验收：`backend/tests/management-core.test.ts#registered project ownership captures catalog changes without relying on caller supplied dependencies`
- 验收：`backend/tests/management-core.test.ts#a retried delete returns its prior receipt and a merge needs a separately authored draft`
- 验收：`backend/tests/management-core.test.ts#independent SQLite controllers initialize concurrently and never replay a busy command callback`

## 8. 错误示范与正确示范

外部投递丢失响应后应核对原投递结果。不要创建新意图重发。升级前使用[维护盘点](../../docs/zh-CN/management-plane.md)核对源库和仓库。

## 9. 风险与注意事项

SQLite 多连接验收只验证应用写入边界。真实高可用环境必须单独核验旧数据库主节点的隔离及事务持久性。
