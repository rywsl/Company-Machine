# SQL 兼容性与安全边界

## 1. 目的与范围

活动 Bun 代码使用参数化 SQL、类型化 Repository 和 Provider 方言边界。SQLite、PostgreSQL 和 MySQL 都必须通过同一业务接口验证。

## 2. 依赖

Repository 依赖 `AsyncStateDatabase`、同步 `StateDatabase` 和 Provider 的方言能力。业务层不依赖 ORM。

## 3. 接口

`SqlStatement` 保存操作名、固定 SQL 模板和参数数组。`assertIdentifier`、`assertAllowedTable`、`assertAllowedColumn`、`assertAllowedOrder` 和 `buildInClause` 负责动态标识符与 IN 参数安全。`insertIgnore` 的值表达式只能是独立占位符或固定字面量，禁止把标识符、函数、语句片段或外部值拼入 VALUES。

## 4. 数据格式

兼容性报告使用 `mao.sql-compatibility/1`，包含 provider、版本、迁移摘要、启动前表数、异步服务启动结果、迁移后的表和索引计数、测试计数、安全状态和失败码，不包含 DSN 或凭据。表和索引统计在迁移完成后读取，不能用迁移前的空库计数代替。

## 5. 行为

Repository 只创建固定 SQL 模板与参数数组。SQLite、PostgreSQL 和 MySQL 的占位符、upsert、事务和迁移差异由 Provider 处理。Provider 不可用时返回 `PROVIDER_UNAVAILABLE`。

异步迁移只忽略目标 provider 明确报告的“列或索引已经存在”结果。连接断开、权限错误、语法错误、锁超时和其他迁移异常必须向上返回，不能被初始化代码吞掉。重复初始化通过重新执行 schema 并由 provider `verify()` 校验来证明幂等性。

`tools/sql-compatibility-harness.ts --database sqlite|postgres|mysql|all` 运行真实数据库路径。SQLite 使用临时 Bun.SQL 文件数据库，PostgreSQL 和 MySQL 使用 `MAO_POSTGRES_DSN` 与 `MAO_MYSQL_DSN`，并要求分别设置 `MAO_POSTGRES_IMAGE_DIGEST` 与 `MAO_MYSQL_IMAGE_DIGEST`。Harness 先运行异步服务启动入口，读取 HTTP /healthz，再开启后续数据库验证。报告中的 async_startup.initial_tables 记录启动前的表数，零表示本次验证了空库首次建表。异步服务启动先于同步 Legacy smoke，后续重新连接并执行 schema 初始化和 provider verify。Legacy smoke 每次使用新的幂等键和回执键，因此可以在保留历史数据的远程数据库上重复运行，不依赖清空用户数据。报告中的 `database_version` 来自实际数据库版本，`image_digest` 记录固定测试镜像摘要，`migration_version` 标识已验证的活动 schema，`migration_digest` 是活动迁移源码摘要。Harness 覆盖业务系统、项目、Artifact、Material、BusinessRun、幂等键、事件追加、并发序号分配、HMAC Ingress、Ingress 重放保护、Delivery Webhook、交付回执，以及 Promise-only `AsyncRunRepository`、`AsyncWarehouse`、`AsyncReceiptRepository`、`AsyncApprovalRepository`、`AsyncSchedulerRepository`、`AsyncLineRunner`、已编译 Planner 附加计划和 `AsyncJobCache` 的 Job/Run、Bean/CAS、封存、血缘、物化、调度、审批、缓存和摘要校验。异步动态路径包含 Map 的展开、`max_parallel`、恢复和聚合，Subline 的父子 Run 结算，Until 的持久化迭代和重启恢复，Planner 的冻结计划挂接。Ingress 还覆盖 Bearer 二进制 CAS 摄入和文件摘要校验，Delivery Webhook 覆盖失败队列、手动重试和签名交付。Harness 还验证 Registry 脚本工位从入队到封存输出的执行，以及事务回滚后无残留写入。Harness 输出迁移摘要、schema 统计、安全检查和业务路径计数，每个数据库应通过 54 项测试和 52 条业务路径。缺失或不可用的真实 provider 使命令失败，`skipped` 保持为零。

当宿主没有 `psql` 或 `mysql` CLI 时，Harness 会在检测到已运行的 Podman 容器后，为同步 Legacy 兼容边界生成受控的 argv 前缀。默认容器名为 `mao-sql-pg` 与 `mao-sql-mysql`，也可以通过 `MAO_POSTGRES_CONTAINER`、`MAO_MYSQL_CONTAINER` 或显式 `MAO_*_COMMAND_PREFIX` 覆盖。容器不存在时仍按 `PROVIDER_UNAVAILABLE` 失败，不能把异步路径通过当作同步 Legacy 的兼容性证明。同步 Legacy smoke 还会在同一 provider 上运行真实 `Runner`、`LineRunner` 和 Sink 回执路径，使用仓库内固定脚本 fixture，不以伪造的 Job 状态替代执行结果。

SQL policy 运行在 `bun run verify:bun` 中。所有 HTTP、Webhook、Foreman mailbox、Operator signal、CLI、Artifact、Material 和交付配置值都只能进入参数数组。固定 schema 内部的动态标识符也必须经过 `assertIdentifier` 或 allowlist 校验。

AsyncIngressService 只能调用 AsyncBusinessStore 的 ingress Repository 方法。路由、请求、重放 nonce、物料引用和 BusinessRun 幂等记录由 Repository 通过参数绑定写入，Ingress 处理器不持有异步数据库连接。

Legacy GovernanceSafeMode 与 rollout metrics 的事件 JSON 在 TypeScript Repository 边界解析，查询本身只使用参数化列过滤。治理模式和调度保护的状态写入使用显式读取后更新或插入，避免把 SQLite `ON CONFLICT` 语法扩散到业务逻辑。

Legacy `JobCache` 的 JSON 输入输出校验在 Repository 适配器中完成，缓存查询不再依赖 `json_each`，序号不再依赖 `AUTOINCREMENT`。缓存失效、绑定和事件仍通过固定 SQL 与参数执行。

`AsyncJobRepository` 和 `AsyncWarehouse` 是 Legacy 生产异步迁移的 Promise-only 边界。`AsyncWarehouse` 使用参数化 SQL 读写 `beans`、`payload_files`、`seals`、`lineage` 和 `bean_labels`，按 UTF-8 字节顺序保存 `payload_files.position`，并通过活动 `BlobProvider` 完成 CAS 写入、读取、物化和校验。批量封存与血缘替换在同一异步事务中完成，facts 冲突和未知 Bean 必须回滚。`warehouse_sequences` 为封存主键提供跨 provider 的单调序号，并在旧版整数 `seals.id` 表上从已有最大值继续，避免迁移后重复主键。远程 provider 不得通过同步 `Warehouse` 或同步 `StateDatabase` 适配器伪装成异步路径。

`AsyncReceiptRepository` 使用参数化 SQL 保存 Sink 回执。以工位名和完整幂等键计算的 SHA-256 摘要在活动认领表中唯一，完整键仍用于校验。认领和回执在同一事务内持久化。已有认领返回 verified duplicate 或明确的 conflict/unverified 错误。publish、settle 和 void 校验当前状态，void 在同一事务中释放认领。

`AsyncSchedulerRepository` 使用 Promise-only SQL 保存异步队列、claim、dispatch、死信、Bean pending、trigger cursor、Bean fire、cron fire 和 quarantine。队列入队、claim/release、Bean fire、cron fire 与 quarantine/release 都是幂等操作，触发游标只允许单调前进。它只保存协调状态，脚本执行、Runner 调用和快照解析由上层异步协调器完成。

`AsyncLineRunner` 只通过 `AsyncRunRepository` 和 `AsyncJobRepository` 读写 Run、RunNode 和 Job。节点依赖满足后才提交 Job，终态 Job 通过异步节点结算写入输出，节点全部完成后事务化更新 Run 输出和终态。它不直接持有数据库连接，也不复用同步 `LineRunner`。

Switch 动态节点在异步边界内读取输入或上游物料引用，使用 MRL 条件选择分支，持久化 selected 参数，并把未选择的目标节点标记为 `SKIPPED`。Map 动态节点按输入或上游列表恢复展开实例，使用 `max_parallel` 控制站点提交并在所有站点完成后聚合输出。Until 动态节点按 `max_iter` 持久化 `@N` 迭代节点，重启后继续未完成迭代，并使用登记的物料值求值 `out` 和 `gate.attempt` 条件。Subline 动态节点验证冻结摘要和 epoch，创建子 Run，递归派发子节点并将终态输出或失败传回父 Run。Planner 动态节点校验已编译 `RunPlan` 的 line、epoch 和 digest，写入附件并恢复附加节点。异步 Registry 执行从冻结快照编译封存前的 Plan Bean，并在同一事务挂接计划。已编译的冻结计划也可由 resolver 提供。

`AsyncApprovalRepository` 通过 Promise-only SQL 保存审批请求、脱敏 payload、幂等 request ID、决定和超时状态。初始化将 PostgreSQL 的 `DOUBLE` 转为 `DOUBLE PRECISION`，并兼容历史 `approval_votes.by` 列与新 `by_actor` 列。`AsyncJobCache` 只通过 Promise-only Job/Bean 查询执行缓存绑定、命中、失效和解释。命中校验输出 Bean 的 sealed、过期和 quarantine 状态，跨 SQLite、PostgreSQL、MySQL 的缓存索引和序列由 provider-neutral schema 初始化。

Legacy `Context`、`JobStore`、`RunStore`、`Snapshot` 和 Schema introspection 接受统一的 `StateDatabase`。默认创建本地 Bun SQLite 数据库，生产适配器可以注入同步 StateProvider 的数据库边界，Schema 表和列查询按 provider dialect 选择 SQLite、PostgreSQL 或 MySQL 的元数据查询。备份和本地路径恢复仍属于 SQLite 文件适配器，不能被当作远程数据库兼容性证明。

Legacy `job_events` 使用持久化 `seq` 和 `legacy_sequences`，调度保护与触发器游标按 `seq` 查询。历史数据库启动时会为缺少序号的事件补齐稳定序列。运行预算更新、状态时间窗口和事件日期过滤在 TypeScript 或 ISO 范围比较中完成，业务 SQL 不依赖 SQLite 的多参数 `MAX`、`julianday`、`date` 或隐式 `rowid`。

Warehouse 的 `payload_files.position` 保存 Bean 内容寻址所需的 UTF-8 字节顺序。迁移会识别旧版 locale 排序的 Bean，并在校验时接受其历史摘要，新的 Bean 使用显式 position，读取和物化不依赖数据库默认排序规则。

文件级 Backup/Restore 只适用于本地 SQLite 文件。检测到 PostgreSQL 或 MySQL 状态 provider 时，Backup/Restore 返回 `BACKUP_UNSUPPORTED`，生产数据应通过业务包与 BlobProvider 迁移路径处理。

`--all` 按 SQLite、PostgreSQL、MySQL 顺序执行并分别关闭连接池，避免兼容性结果依赖跨 provider 的连接池并发。CLI 入口使用显式事件循环保持并在报告写出后退出，确保 Bun.SQL MySQL 连接池在 Windows 和 Linux 上都能完成异步查询。MySQL 的 `trigger`、`key`、`value`、`at` 和 `by` 保留标识符只由 Provider 在忽略字符串、注释、复合词和 DDL 关键字后转义，业务 Repository 继续使用统一字段名。MySQL schema 的索引和默认值转换只存在于异步迁移边界，重复初始化视为成功。

Legacy CLI provider 的 `MAO_*_COMMAND_PREFIX` 是受控参数数组，provider 将数组放在官方客户端命令之前，因此可以直接使用 `podman exec <container>` 或 Kiri 入口，禁止 shell 拼接。provider status 会检查前缀的第一个可执行文件，缺失时返回 `PROVIDER_UNAVAILABLE`。MySQL 兼容层在 provider 内处理 `TEXT` 默认值、索引列长度、保留字 `trigger`、`by`、`key`、空值输出、部分索引和单例检查约束，不改变 Repository 的统一 SQL。Legacy 的布尔列从远程文本结果转换为显式 `0/1` 语义，避免把字符串 `"0"` 当作真值。

## 6. 错误

动态 SQL 值、未校验标识符、Provider 边界外的 `Bun.SQL.unsafe`、方言不兼容或真实数据库不可用都必须失败。测试不得使用隐藏 skip。

Legacy 兼容 Harness 通过同步 `StateDatabase` 注入 Legacy `Context`，覆盖 JobStore、RunStore、Warehouse、ReceiptStore、TriggerEngine 和 Scheduler 的建表、幂等、事件、物料封存与回执路径。PostgreSQL/MySQL 不执行 SQLite row trigger 语法，TriggerEngine 在 `process()` 中重整持久化队列。CLI provider 可通过 `MAO_POSTGRES_COMMAND_PREFIX` 或 `MAO_MYSQL_COMMAND_PREFIX` 提供 JSON 字符串数组形式的受控 argv 前缀，适用于 Podman/Kiri `exec`，禁止 shell 拼接。远程 Legacy smoke 失败时报告 `PROVIDER_UNAVAILABLE`，不可把命令包装器或不可用实例当作通过。

## 7. 验收测试

`tools/sql-policy.ts` 扫描活动生产源码，`tools/sql-policy.test.ts` 验证注入 corpus、参数绑定、IN 占位符和标识符 allowlist。策略将 `payload`、`metadata`、`value`、`content`、`data`、`text`、`secret` 和 `credential` 等通用值名视为潜在外部输入，即使调用方已经重命名请求字段，也必须通过参数数组或受控 SQL helper。`tools/sql-compatibility-harness.ts` 运行 SQLite、PostgreSQL、MySQL 的迁移和业务路径验证。

Harness 的退出码同时检查失败、跳过、业务路径失败和安全检查状态。任一数据库出现 `tests.skipped > 0`、`tests.failed > 0`、`business_paths.failed > 0`、安全状态不是 `passed` 或 provider 不可用，`--all` 都返回失败，不能通过新增跳过项绕过兼容性门禁。

## 8. 错误示范与正确示范

```ts
// 错误：`SELECT * FROM ${table}`
// 正确：assertAllowedTable(table, allowedTables)，值继续通过参数绑定
```

## 9. 风险与注意事项

SQLite 专用 `PRAGMA`、JSON 函数和锁语义只能保留在 SQLite Provider、备份适配器或迁移适配器中。远程数据库验证失败时报告失败原因并停止兼容性 Harness。

## 10. 异步业务包与生产迁移边界

设置 `MAO_ASYNC_SQL=1` 时，业务包 export/import 必须通过 Promise-only `AsyncBusinessStore` 和活动 BlobProvider 执行。异步导入在目标状态事务中完成业务、项目、基础单元、Artifact、Material、Conversion 和文件授权的写入，并重写所有内部标识、graph、lineage、inputs、outputs 与 Source 引用。Run 只作为历史摘要导入，不重新排队。SecretProvider 只创建待配置申请，不迁移明文密钥。

导入事务提交失败必须回滚状态，并清理本次新写入且此前不存在的 Blob。共享摘要和源平台数据不能被删除。导入前校验 package schema、文件闭集、摘要、isolation 和 protection envelope。未知保护 envelope 直接失败。该路径不得创建同步 `SqliteStore`，也不得以同步 provider 伪装 PostgreSQL 或 MySQL 成功。

文件级 Backup/Restore 仅证明本地 SQLite 文件和本地 CAS 的一致性。PostgreSQL、MySQL 或 S3 生产数据通过业务包与 BlobProvider 的摘要校验迁移，调用文件备份接口时返回 `BACKUP_UNSUPPORTED`。迁移报告必须保留 provider、版本、摘要、行数和对象数量，且不得含 DSN、token 或密钥。

## 11. 异步 Harness 验收

兼容性 Harness 对异步导入导出至少验证新标识重映射、文件授权幂等、历史 Run 不入队、事务失败回滚和 Blob 清理。SQLite、PostgreSQL、MySQL 每个 provider 都必须执行这些断言，provider 不可用时报告 `PROVIDER_UNAVAILABLE` 并使 Harness 失败，不能使用隐藏 skip。

## 12. Provider 参数顺序与 MySQL 文本边界

同步 CLI provider 先对固定 SQL 模板执行方言转换，再绑定参数。方言转换不能读取或修改参数值中的 JSON、反引号、分号、`PRAGMA`、`WITHOUT ROWID`、`json_set` 或注释内容。绑定后的值只作为客户端命令的安全字面量进入 Legacy 兼容边界。

MySQL 的索引列使用限定长度的列定义。未参与键的 JSON、payload、计划、回执和日志字段继续使用 `TEXT` 或 `LONGTEXT`。`idempotency_key` 等可能由业务模板生成的长值以摘要建立唯一边界，并在查询时保留完整原值校验。Bun.SQL MySQL 的 `affectedRows` 归一化为 Repository 使用的 `changes`，事务内外的条件写入都使用该结果判断状态是否推进。诊断可以保留安全的列名，SQL 字面量、DSN 和凭据应脱敏。

`business_conversions` 在同步和异步 provider 上使用由业务系统、kind、summary、inputs 和 outputs 计算的 `identity_digest`。迁移先按完整字段去重，再回填摘要并建立唯一边界。摘要包含业务系统标识，因此相同转换不能跨业务系统合并。全新数据库和已有数据库都必须通过该迁移。

Legacy 资产表和事件表的存在性查询使用 provider 元数据接口。SQLite 可以使用 `rowid` 游标，PostgreSQL 和 MySQL 使用 `(created_at,id)` 游标。文件级 Backup/Restore 仍限定为本地 SQLite，远程 provider 不得收到 SQLite `PRAGMA` 或 `rowid` 查询。

标准兼容性 Harness 必须先在全新 SQLite、PostgreSQL 和 MySQL 数据库上执行，再在已有数据库上重复执行迁移。任一 provider 出现索引长度、数据截断、方言错误或迁移失败都必须以失败报告结束。
