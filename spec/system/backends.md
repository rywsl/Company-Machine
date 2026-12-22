# 状态、对象、密钥与迁移

## 1. 目的与范围

Bun 控制面按部署配置选择状态库、内容存储和密钥服务。默认本地部署应能在没有云端凭据的环境启动。显式选择的服务不可用时，保留错误并停止依赖该服务的操作。

## 2. 依赖

- 实现：`backend/src/perception-events-migration.ts#migratePerceptionEvents`
- 实现：`backend/src/perception-events-migration.ts#migratePerceptionEventsAsync`
- 实现：`backend/src/perception-wake.ts#PerceptionWakeScheduler`

- 实现：`backend/src/providers.ts#resolveStorageProviderConfig`
- 实现：`backend/src/storage-factory.ts#createAsyncStorageProviders`
- 实现：`backend/src/storage-s3.ts#S3BlobProvider`
- 实现：`backend/src/storage-openbao.ts#OpenBaoKmsProvider`
- 实现：`backend/src/storage-migration.ts#migrateStorage`
- 实现：`backend/src/storage-migration.ts#projectProviderState`
- 实现：`backend/src/provider-business-schema.ts#providerRunPlansSchema`
- 实现：`backend/src/provider-business-schema.ts#providerProfilesSchema`
- 实现：`backend/src/storage-migration.ts#frozenAuthorityReceipt`
- 实现：`backend/src/storage-migration.ts#localStageMarker`
- 实现：`backend/src/storage-migration.ts#verifyCutoverStorage`
- 实现：`backend/src/storage-factory.ts#locationDigest`
- 实现：`backend/src/state-database.ts#fenceLocalWrites`
- 实现：`backend/src/state-database.ts#fenceAsyncWrites`
- 实现：`backend/src/cli.ts#openBusinessWriter`
- 实现：`backend/src/cli.ts#importBusinessPackage`
- 实现：`backend/src/state-database.ts#readSnapshot`
- 实现：`tools/management-cutover.ts#acceptAuthority`
- 实现：`backend/src/management-retention.ts#collectManagementRoots`
- 实现：`backend/src/management-retention.ts#managementRetention`
- 实现：`backend/src/remote-storage-preflight.ts#inspectRemoteObjectiveMigration`
- 实现：`backend/src/operator-faults.ts#faultExternalWake`
- 实现：`backend/src/scheduled-tasks.ts#readScheduledTasks`
- 实现：`backend/src/factory-maintenance.ts#verifyReleaseProbes`
- 实现：`backend/src/factory-releases.ts#FactoryReleases`

## 3. 接口

- `createStorageProviders` 为同步兼容路径提供状态、对象、保险箱与 KMS。`createAsyncStorageProviders` 为 SQLite、PostgreSQL、MySQL 构造 Bun.SQL 异步状态提供方。生产远程 SQL 服务必须通过 `MAO_ASYNC_SQL=1` 启动。选中异步业务路径后，仓储、事务、工位恢复和归档导入均使用异步接口。
- `factory storage status [--json]` 探测当前服务，`factory storage verify [--json]` 检查状态库与对象。`factory storage migrate [--root PATH] [--dry-run] [--json]` 从本地迁移。`factory storage migrate --source postgres|mysql --dry-run [--source-closure]` 使用 `MAO_MIGRATION_SOURCE_DSN` 只读预检远程来源。

## 4. 数据格式

| 变量 | 可选值 | 默认本地 | 生产默认 |
|---|---|---|---|
| `MAO_STORAGE_MODE` | `local、production` | `local` | 显式设 `production` |
| `MAO_STATE_PROVIDER` | `sqlite、postgres、mysql` | `sqlite` | `postgres` |
| `MAO_BLOB_PROVIDER` | `local、s3` | `local` | `s3` |
| `MAO_SECRET_PROVIDER` | `local、openbao` | `local` | `openbao` |

- 默认本地路径为工厂根目录下的 `factory.db`、`cas/sha256/<前两位>/<其余摘要>` 和 AES-256-GCM Vault。数据库可配置 `BUSINESS_DB_PATH` 或兼容的 `FACTORY_DB_PATH`。保险箱支持 `MAO_VAULT_PATH、MAO_VAULT_KEY_PATH、MAO_VAULT_KEY`。未选用的远程服务无需解析其凭据。
- 异步 SQL 可使用 `MAO_SQLITE_DSN、MAO_POSTGRES_DSN、MAO_MYSQL_DSN`。S3 或 MinIO 配置 `MAO_S3_ENDPOINT、MAO_S3_BUCKET、MAO_S3_REGION`，默认从 `MAO_S3_ACCESS_KEY、MAO_S3_SECRET_KEY` 读取签名凭据，支持自定义凭据环境变量名、前缀和寻址方式。
- OpenBao 使用 `MAO_OPENBAO_ADDR`，支持令牌、AppRole 或 JWT 身份。KV 和 transit 挂载点可独立配置。审计只保留不透明引用，状态输出、事件和错误不得包含明文密钥、连接串或签名 URL。

## 5. 行为

### 存储与迁移

启用 [V6.2 事件存储](perception-runtime.md#42-持久事件)的宿主需初始化订阅和事件表。同步存储构造时执行幂等建表，异步存储先等待 `initialize()`。从相同作用域与来源代次恢复待处理消息。事件表中的证据引用不授予像素访问权。自动等待使用独立的 `perception_wake_waits` 表保存订阅绑定，恢复前复查尝试、原会话、权限、剩余期限和来源代次。

两个业务仓储在控制面启动时绑定管理权威。SQLite 的独立写操作与即时事务在同一事务内检查代次，异步仓储写入在提供方事务中检查并锁定权威行。异步 SQLite 在开始业务回调前先预留写锁，遇到其他连接持锁时按管理命令相同的有限退避重试。进入业务回调以后，即使再次收到锁冲突也必须回滚并返回错误，禁止重放回调。组合操作复用同一事务，包含领取、续约、邮箱写入和结果回填。已冻结或失去代次的旧进程不得沿用既有会话令牌提交，查询既有数据与分页快照仍可用。迁移工具使用独立的维护连接。

命令行向已有工厂导入或验收业务时，先核对管理写入状态，再准备物料和验收环境。仓储事务持续核对命令启动时取得的代次。

只在冻结的当前写入端迁移时取消同代次且从未领取的 Git 推送。旧代次、已领取和从历史备份恢复的未决推送仍须核对远端。

计划内本机转换使用独立的 `stage-` 身份。第一版 SQL 收据覆盖 `management_fences` 中的 `stage:` 标记。标记绑定本代次、业务库与工厂库的逻辑快照、保留对象集合和 Machine 仓库。逻辑摘要包含模式与 WAL 中已提交的数据，计算时排除标记本身。激活时重算并在事务内消费标记。跨存储迁移在复制前核对相同证明，目标使用新的第二版收据。常规维护冻结不受旧标记约束。

跨存储迁移的 `mao.frozen-authority/2` 收据同时绑定 SQL 快照和目标清单。清单保存位置指纹、对象摘要与长度、保险箱引用及其整体 HMAC，校验密钥只写入目标保险箱。激活时按当前连接复核位置，逐个从原始存储读取并校验内容，重新计算保险箱凭据证明，最后在 SQL 事务内复核清单和全表摘要。对象存储校验不复用本机缓存。任何差异均阻止切换。普通的同库维护和旧本机转换保留第一版收据。历史迁移报告缺少存储证明时必须重新迁移。

1. 本地和 S3 都按 SHA-256 发布不可变内容，重复写入相同字节保持幂等。文件传输须核对摘要，大文件分片上传失败应中止。OpenBao 就绪检查还要验证应用令牌。
2. 迁移取得独占锁并从源事务读取表及适用的目标保护条件。迁移报告 `mao.storage-migration/1` 含来源、目标、各表行数与摘要、对象及密钥引用的数量与摘要。试运行不切换指针。远程来源预检将保护条件和摘要绑定到同一来源事务。
   迁往 PostgreSQL 或 MySQL 时，命令行使用异步 Bun.SQL 和空目标库。启用管理账本的来源必须冻结且已排空执行分配。目标副本保持冻结并换用新权威代次，失效旧主机凭据、配对邀请、资源委托和 Git 授权。保留历史记录及绑定声明。在途外部操作进入待核验状态。核验每张表、CAS 对象和保险箱内容后才写入存储指针。恢复写入前需单独核验原写端隔离和历史连续性。
   在维护窗口停止所有写入。恢复目录含 `business.db` 时合并业务库和 `factory.db`。同名表要求建表语句与唯一索引定义一致，主键相同的行须全字段一致，无主键且两端均非空时要求内容一致。另用临时 SQLite 校验唯一约束。发现冲突返回 `MIGRATE_UNSUPPORTED` 及表名和原因，保留原文件。旧 Machine 必须先在副本中转换版本。缺少活动 CAS、存在目标同名异值密钥或来源在复制期间改变时不发布指针。
   冻结副本保留原表里的 Harness 配置和历史游标。按提供方表结构转换配置、凭据引用、厂长会话重置边界、运行时授权及运行图，保留原配置时间戳。仅从原派发记录恢复派发许可。核对运行图与冻结清单的摘要，已发布脚本按原发布重新装配。若两种表对同一配置或计划有不同记录、待恢复运行缺失计划或保险箱缺少配置引用，导入前停止。原生登录仅由原主机按有效授权使用。
   远迁报告 `consolidated` 标识双库合并，`switched` 仅表示已写入存储记录。`requiresActivation` 为真时，须使用与运行时一致的目标提供方配置及该报告中的 `receipt` 激活。表校验与收据生成共用目标事务，整数按源列类型校验，数字字符串不转型。激活时重新校验全库表名、行摘要及权威代次。
3. 正式迁移按外键依赖顺序写表，复制 CAS 和保险箱值，复核每张表、对象摘要和密钥引用。全部验证成功后才发布 `storage-active.json`。远程目标不得接管仍需停机或移交的 Objective 状态。
4. 业务包导入另行重映射业务身份、图关系、来源和文件授权。历史运行不入队。平台备份恢复保留可能被其他状态库采用的共享内容。协议边界见 [备份与归档](backup.md)，查询与迁移兼容条件见 [SQL 兼容性](sql-compatibility.md)。

### 工位故障与复查

工位尝试从 1 开始，显式重试采用新编号和当前 Harness 配置，失联接管沿用原尝试与快照。状态、故障和通知一起提交，同一尝试重复报告去重。恢复补齐遗漏通知，运行取消关闭待办。原作业重试完成并通过产物验收，或关联同一工位、原尝试和同等产物契约的 debug 运行完成后，才能证明故障已解决。

`business.run.wait_external` 登记外部依赖、期限和证据提前唤醒选项。`dispatch=none` 表示厂长仍负责复查。到期或符合条件的证据变化只派发一次。管理者按业务与工位范围在 `POST /api/v1/business-systems/{systemId}/runs/{runId}/fault-wait/cancel` 提交 `unitRunId、attempt、waitId`。重复取消返回原回执，仅取消复查，保留原故障。

`GET /api/web/settings/scheduled-tasks` 按权限列出计划。管理员可按场次 ID 取消厂长巡检。`autonomy.foremanPatrolEnabled` 默认开启，关闭时撤下尚未领取的自动巡检，已领取轮次可完成，故障复查保持独立。再次开启后跳过停用期间已过的场次。

### 宿主候选发布与回滚

维护程序使用独立的 `MAO_MAINTENANCE_DIR`、服务登记和日志。只允许登记的本机服务和回环探针。宿主核对完整提交、期望的当前版本及独立授权，在固定镜像内离线验证候选，创建 SQLite 恢复点并验证实际恢复。切换后核对构建标识、宪法版本下限、就绪和业务探针。失败时恢复上一发布槽并重新探测。显式回滚也仅可选择上一槽。部署细节见 [宿主部署手册](../../deploy/README.md)。

## 6. 错误

本地离线审计使用 `bun run tools/management-retention.ts <工厂目录> [数据库路径]`。按 SQLite 只读快照追踪完整修订历史、草稿、Git 映射与包、Machine 修订树、发布源、执行分配、输入、输出、检查点、回执、物料及授权。工厂备份复用管理引用枚举，备份时由复制过程验证文件内容。审计工具单独按流核对本地 CAS 的 SHA-256 和已知文件长度。检查 `mao.verify/1` 与 `mao.machine/1` 时区分进度证明摘要和应用状态对象。

`mao.management-retention/1` 中 `required`、`history` 与 `unclassified` 按物理对象去重，合计为 `retained`。各业务分类可能重叠，不能直接相加。`staging` 单列暂存文件。`missing`、`corrupt`、`unsafe`、`issues` 或无法完成检查会令命令返回非零状态。历史引用过去已失效且对象不再存在时，单列 `absentHistory`。审计不访问保险箱或远程服务，报告不含文件名、摘要、业务标识或对象内容。所有对象保持原位，禁止据此自动清理未分类数据。

未知模式或不合法的配置为 `PROVIDER_CONFIG_INVALID`，服务不可用为 `PROVIDER_UNAVAILABLE`。迁移并发为 `MIGRATE_IN_PROGRESS`，存在不支持的外键环或未移交目标为 `MIGRATE_UNSUPPORTED`，目标核验失败为 `MIGRATE_VERIFY_FAILED`。失败时不得切换指针。替换或已唤醒的复查不能再取消，返回 `OPERATOR_FAULT_WAIT_NOT_CANCELLABLE`。

## 7. 验收测试

- 验收：`backend/tests/perception-events.test.ts#subscriptions persist and bind to the scope and source generation`
- 验收：`backend/tests/perception-events.test.ts#async storage applies the same durable event and acknowledgement contract`
- 验收：`backend/tests/perception-wake-acceptance.test.ts#persists a controlled watch and resumes one isolated Harness turn without polling`

- 验收：`backend/tests/storage-cutover.test.ts#a local stage rechecks the split warehouse and exact retained CAS before activation or migration`

- 验收：`backend/tests/storage-providers.test.ts#local storage configuration never selects external providers`
- 验收：`backend/tests/storage-bun-sql.test.ts#async storage factory cannot regress to synchronous CLI SQL`
- 验收：`backend/tests/storage-providers.test.ts#OpenBao readiness checks the configured application token on a healthy service`
- 验收：`backend/tests/storage-providers.test.ts#S3 CAS uses signed multipart uploads for large files and aborts rejected uploads`
- 验收：`backend/tests/storage-providers.test.ts#remote migration rejects actionable Objective state before mutating the target`
- 验收：`backend/tests/storage-cutover.test.ts#provider projection rejects conflicting profiles, missing credentials and unproven run plans before import`
- 验收：`backend/tests/storage-cutover.test.ts#frozen storage cutover preserves Foreman history and CAS, renews authority and invalidates host and Git grants`
- 验收：`backend/tests/storage-cutover.test.ts#activation binds the actual store location and rejects same-sized corruption after restart`
- 验收：`backend/tests/storage-cutover.test.ts#split migration preserves distinct typed rows and refuses conflicting schemas, keys and constraints`
- 验收：`backend/tests/storage-cutover.test.ts#remote migration blocks unstaged history, missing objects, vault collisions and concurrent source changes`
- 验收：`backend/tests/legacy-authority.test.ts#legacy stores reject already claimed Foreman callbacks after freeze and activation while preserving reads`
- 验收：`backend/tests/legacy-authority.test.ts#concurrent legacy SQLite writers wait for admission but never retry an entered callback`
- 验收：`backend/tests/legacy-authority.test.ts#one execution authority check covers composed writes without replay or nested provider transactions`
- 验收：`backend/tests/business-package.test.ts#CLI business import and acceptance stop at a frozen authority`
- 验收：`backend/tests/management-retention.test.ts#offline CAS audit pins revisions, archives, grants and checkpoint evidence while retaining every unclassified byte`
- 验收：`backend/tests/management-retention.test.ts#CAS audit rejects corrupt tree metadata and dangling heads without deleting objects or creating missing storage`
- 验收：`backend/tests/storage-providers.test.ts#migration verification failure leaves the active provider pointer untouched`
- 验收：`backend/tests/operator-faults.test.ts#async binding retry captures current configuration without redoing completed work and cancellation prevents notification replay`
- 验收：`backend/tests/operator-faults.test.ts#a debug result verifies the original unit only when linked to the active fault and its output contract`
- 验收：`backend/tests/factory-maintenance.test.ts#candidate identity and business probes gate publication and confirm rollback over HTTP`

验证本地隔离、异步接口、真实令牌探测语义、分片失败清理、迁移保护与失败不切换。工位验收覆盖显式重试和故障证据，宿主验收覆盖发布后业务探测及回滚。

## 8. 错误示范与正确示范

- 错误示范：远程状态库无法启动时自动创建空的本地数据库，或只比较行数就切换迁移指针。
- 正确示范：先核对实际选用的提供方，完成试运行，停写或移交相关目标后正式迁移。确认各表内容摘要、CAS 和密钥引用全部验证通过，再核对切换结果。

## 9. 风险与注意事项

迁移指针未切换不能证明目标没有部分写入。跨服务操作没有统一的数据库回滚能力。部署前须在目标环境分别验证 SQL、对象访问、密钥权限及业务恢复，模拟提供方验收只覆盖实现行为。
