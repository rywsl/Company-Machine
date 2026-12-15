# 生产存储与 KMS provider 隔离

本规范定义 Bun 控制面使用的状态、对象、密钥和 KMS provider 边界。默认路径保持本地 SQLite、本地 CAS 和本地 AES-256-GCM Vault。生产 provider 只有在显式启用时才会被构造。

实现约束如下。

- provider 由 TypeScript 接口隔离，业务代码不包含 PostgreSQL、MySQL、S3 或 OpenBao 方言。
- 不新增 Harness、KMS 或模型服务。OpenBao 通过 HTTP API 使用，不能嵌入 Bun 进程。
- 未设置生产环境变量时不读取云端配置，不解析云端凭据，也不发起外部网络请求。
- 密钥值只能在 provider 的运行时边界读取。日志、数据库、事件、错误、审计引用和 UI 中不得出现令牌、明文密钥、DSN 或签名 URL。
- provider 不可用必须返回 `PROVIDER_UNAVAILABLE`。禁止静默退回另一种 provider。

## 1. 目的与范围

本规范定义 Bun 控制面的可替换状态、对象、密钥和 KMS provider。默认路径保持 SQLite、本地 CAS 和本地 AES-256-GCM Vault。生产 provider 只有在明确选择后才会被构造。

### 1.1 运行模式

运行模式由环境变量选择。

| 变量 | 允许值 | 默认值 | 作用 |
| --- | --- | --- | --- |
| `MAO_STORAGE_MODE` | `local`、`production` | `local` | 选择默认 provider 集合 |
| `MAO_STATE_PROVIDER` | `sqlite`、`postgres`、`mysql` | 由模式决定 | 覆盖状态 provider |
| `MAO_BLOB_PROVIDER` | `local`、`s3` | 由模式决定 | 覆盖对象 provider |
| `MAO_SECRET_PROVIDER` | `local`、`openbao` | 由模式决定 | 覆盖密钥 provider |

`MAO_STORAGE_MODE` 只能取上述值。未知值和未知 provider 名称返回 `PROVIDER_CONFIG_INVALID`，进程不得启动半配置状态。

`local` 模式的默认集合如下。

- `StateProvider` 使用当前 Bun SQLite 实现和 `BUSINESS_DB_PATH` 或 `FACTORY_ROOT/factory.db` 路径。应用层仍可通过现有 `FACTORY_DB_PATH` 选择兼容的控制面数据库位置。
- `BlobProvider` 使用当前本地 CAS 布局 `cas/sha256/<前两位>/<其余摘要>`。
- `SecretProvider` 与 `KmsProvider` 使用当前本地 AES-256-GCM Vault。
- 本地模式只读取 `MAO_VAULT_PATH`、`MAO_VAULT_KEY_PATH` 和 `MAO_VAULT_KEY`。即使存在 `MAO_OPENBAO_*`、`MAO_S3_*`、`MAO_POSTGRES_*` 或 `MAO_MYSQL_*`，也不能读取和连接。

`production` 模式的默认集合如下。

- `StateProvider` 默认使用 PostgreSQL。
- `BlobProvider` 默认使用 S3 或 MinIO。
- `SecretProvider` 与 `KmsProvider` 默认使用 OpenBao。
- 生产模式中 OpenBao、SQL 或 S3 配置缺失或不可用时，返回 `PROVIDER_UNAVAILABLE` 或 `PROVIDER_CONFIG_INVALID`。系统不能改用本地 Vault、SQLite 或 CAS 继续运行。

显式设置 `MAO_STATE_PROVIDER=sqlite`、`MAO_BLOB_PROVIDER=local` 或 `MAO_SECRET_PROVIDER=local` 可以在生产模式中覆盖对应 provider。`MAO_SECRET_PROVIDER=local` 只在用户明确配置时生效。

## 2. 依赖

控制面只依赖 Bun、Node 标准库和已有 `bun:sqlite`。S3/MinIO 使用标准 HTTP，OpenBao 使用 HTTP API，PostgreSQL 和 MySQL 使用各自官方 CLI 边界。不得引入 SDK、嵌入式 OpenBao 或新的模型服务。

### 2.1 TypeScript 接口

接口位于 `backend/src/storage.ts`、`backend/src/state-database.ts`、`backend/src/storage-openbao.ts`、`backend/src/storage-s3.ts` 和 SQL provider 模块。接口只暴露业务需要的操作，连接、事务、缓存、重试和方言实现放在 provider 内。

```ts
export interface StateProvider {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): T[];
  execute(sql: string, params?: readonly unknown[]): { changes: number; lastInsertRowid?: number };
  transaction<T>(work: () => T): T;
  migrate(migrations?: readonly string[]): number;
  verify(): Array<Record<string, string>>;
  status(): ProviderStatus;
  close(): void;
}

export interface BlobProvider {
  put(input: BlobInput, expectedDigest?: string): Promise<string>;
  putFile(path: string): Promise<string>;
  get(digest: string): Promise<Uint8Array>;
  getFile(digest: string, destination: string): Promise<void>;
  head(digest: string): Promise<{ digest: string; size: number } | undefined>;
  exists(digest: string): Promise<boolean>;
  remove?(digest: string): Promise<boolean>;
  blobPath(digest: string): string;
  verify(digests?: string[]): Promise<Array<Record<string, string>>>;
  status(): ProviderStatus;
}

export interface SecretProvider {
  put(ref: string, value: string): Promise<void> | void;
  get(ref: string): Promise<string | undefined> | string | undefined;
  has(ref: string): Promise<boolean> | boolean;
  delete(ref: string): Promise<boolean> | boolean;
  status(): ProviderStatus;
}

export interface KmsProvider {
  encrypt(value: Uint8Array | string, keyId?: string): Promise<EncryptedValue>;
  decrypt(value: EncryptedValue): Promise<Uint8Array>;
  sign(value: Uint8Array | string, keyId?: string): Promise<string>;
  hmac(value: Uint8Array | string, keyId?: string): Promise<string>;
  rotate(keyId?: string): Promise<string>;
  auditRef(operation: string, keyId?: string): string;
  status(): ProviderStatus;
}
```

`EncryptedValue.auditRef` 可选，远程 KMS 调用返回时只允许携带不可逆审计引用。

### 2.2 Bun.SQL 异步边界

`backend/src/storage-bun-sql.ts` 提供 Promise-only 的 `AsyncStateProvider`，使用 Bun 1.3 原生 SQL 客户端覆盖 SQLite、PostgreSQL 和 MySQL。它不扩展同步 `StateProvider`，也不把 Promise 包装成同步调用。`backend/src/storage-factory.ts` 的 `createAsyncStorageProviders` 是异步业务仓储的 provider 入口，所有 SQL 模式都从该入口获得同一异步契约。

- `BunSqliteStateProvider` 使用 `sqlite://` DSN，默认从 `MAO_SQLITE_DSN`、`BUSINESS_DB_PATH`、`FACTORY_DB_PATH` 或 `FACTORY_ROOT` 派生。`BunPostgresStateProvider` 使用 `postgres://` 或 `postgresql://` DSN，`BunMysqlStateProvider` 使用 `mysql://` DSN。缺少或不匹配 DSN 时返回 `PROVIDER_UNAVAILABLE` 或 `PROVIDER_CONFIG_INVALID`。
- provider 通过 `new Bun.SQL(dsn, options)` 创建 Bun 管理的长连接池。`max`、`idleTimeout`、`connectionTimeout`、`maxLifetime` 和 `prepare` 只在 provider 构造边界传入，业务层不持有连接。
- `query()`、`execute()` 和 `transaction()` 返回 Promise。事务使用 Bun.SQL 的 `begin()` 回调，事务内查询和写入共享同一租借连接，并在回调完成后由 Bun 归还连接。
- 业务 SQL 可以继续使用仓储现有的 `?` 占位符。PostgreSQL provider 在忽略字符串、标识符和注释中的问号后转换为 `$1`、`$2` 等参数，参数仍通过 Bun.SQL 绑定传递。MySQL 保留 `?`。
- 该边界只接受异步调用方。`BunSqliteStateProvider`、`BunPostgresStateProvider` 和 `BunMysqlStateProvider` 都不暴露同步查询。同步 `StateProvider` 仅保留给尚未迁移的 legacy 仓储和兼容入口，不能从异步 provider 工厂取得。

`StateStatement` 只包含规范化 SQL、参数和业务操作名。业务层不能拼接方言 SQL。`ProviderStatus` 只返回 provider 名称、模式、可用状态、版本和非敏感原因。`VerificationReport` 只返回摘要、计数和不一致位置。

同步 `ProviderStateDatabase` 同样暴露 provider dialect。同步 Repository 的幂等插入和交付、入站记录写入通过该 dialect 选择 `insertIgnore`，不把 SQLite 专用 `INSERT OR IGNORE` 泄漏到 PostgreSQL 或 MySQL。

业务 SQL 访问必须经过 `SqlStatement`、类型化 Repository 和 `backend/src/sql.ts` 的参数、标识符与方言 helper。`tools/sql-policy.ts` 在标准验证中扫描活动源码，`tools/sql-compatibility-harness.ts --all` 对 SQLite、PostgreSQL 和 MySQL 执行真实 provider 业务路径。

`AsyncProviderStateDatabase` 将 `AsyncStateProvider` 暴露为 Promise-only 的查询、写入和事务接口。它不实现同步 `StateDatabase`，也不能被传给当前 `SqliteStore`。`AsyncBusinessStore` 和 `createAsyncApp` 通过这个边界处理业务系统、项目、基础单元、产物、运行、密钥申请、对话、Foreman 队列和事件。事务回调收到同一连接上下文，嵌套事务边界复用当前连接并由外层事务统一提交或回滚，关闭操作必须等待池释放完成。`createAsyncStorageProviders` 不构造 `storage-sql.ts` 中的 CLI provider，也不调用 `Bun.spawnSync`。生产 PostgreSQL/MySQL provider 必须显式设置 `MAO_ASYNC_SQL=1`，否则启动前返回 `PROVIDER_CONFIG_INVALID`，防止落入同步控制面。`factory business export/import` 在生产远程状态 provider 下执行同一门禁，不能通过 CLI 进入同步 `SqliteStore`。生产远程状态下的其他同步 CLI 控制命令同样 fail-closed，`factory serve` 则启动 Promise-only async server。生产显式选择 SQLite 仍可使用完整 `createApp/startServer`，保留官方 Foreman 与 Operator 执行链。异步模式默认创建 Promise-only `AsyncForemanCoordinator` 和 `AsyncOperatorCoordinator`，直接调用官方 Harness transport。Foreman 会持久化官方 Harness session cursor，后续轮次优先使用官方 resume，同时在没有 cursor 时读取有限的历史 Talk 作为上下文。未配置 Harness 时保留 Foreman inbox 为 queued 并记录 waiting 事件，配置完成后可重新派发。外部 `AsyncDispatchers` 仍可覆盖默认执行器。同步仓储仍只用于 SQLite 兼容控制面和 legacy station 边界。

Legacy station 的核心 Job 状态现在也提供 `AsyncJobRepository` Promise-only 边界。它复用现有 `jobs`、`job_events` 和 `legacy_sequences` 表，使用参数绑定、事务和相同的状态迁移规则，恢复 `JOB_STATE_INVALID` 等领域错误。新的异步生产协调器应通过该 repository 访问 Job 状态，不能把 `AsyncStateDatabase` 包装成同步 `StateDatabase`。`JobStore`、`RunStore`、`Warehouse`、`ReceiptStore`、`Scheduler` 和 `TriggerEngine` 的同步 API 仍属于显式的本地 Legacy 兼容层，远程生产控制面不得隐式加载它们。其余 Legacy repository 按同一方式迁移后，才能移除该兼容边界。

`AsyncRunRepository` 为 Legacy Run 提供同一 Promise-only 边界。它覆盖 Run 创建、计划摘要校验、节点读取、事件分页、状态迁移和并发序号分配，并复用 `runs`、`run_nodes`、`run_node_jobs`、`events` 与 `legacy_sequences` 表。它不包装同步 `RunStore`，PostgreSQL、MySQL 的索引和重复迁移差异只在异步初始化边界处理。它还负责校验已编译 Planner 计划的 line、epoch 和 digest，写入 `run_plan_attachments` 并恢复附加节点。Registry 工位执行时，`AsyncBusinessKernel` 使用冻结快照编译 Planner 产出的 Plan Bean，并在封存 Job 的事务中挂接附加计划。已有冻结计划也可通过 resolver 提供。

Epoch、ChangeSet、治理安全模式和异步 Registry Run 共用 `legacy_sequences` 的事件计数器。状态写入、序号分配和事件追加在同一数据库事务内完成，分配从已写入的最大序号继续兼容旧数据。

`AsyncWarehouse` 为 Legacy Bean、CAS 和血缘提供 Promise-only 边界。它逐语句初始化 `beans`、`payload_files`、`seals`、`lineage` 和 `bean_labels`，兼容旧版 `payload_files.position`，并通过参数绑定执行 Bean 登记、内容寻址、列表过滤、批量封存、facts 冲突检查、血缘替换和双向遍历。`warehouse_sequences` 负责跨 provider 的封存序号，并从旧版整数 `seals.id` 的最大值继续。文件写入、物化和校验只通过活动 `BlobProvider` 或平台管理的本地 CAS 目录完成。异步 Registry 的 Runner、Gate 和 Sink 路径使用 `AsyncWarehouse`。

`AsyncApprovalRepository` 为 Legacy 审批请求、幂等 request ID、决定、超时和脱敏 payload 提供 Promise-only SQL 边界。审批状态和超时使用统一参数化 Repository，生产 async facade 会初始化该边界，不能把同步 `Approvals` 注入远程 provider。

`AsyncReceiptRepository` 为 Legacy Sink 回执提供 Promise-only 边界。它覆盖 claim、publish、settle、void、get、list 和按 Job 查询，按 `station_name`、`idempotency_key`、`status` 建立跨数据库唯一约束，并在并发唯一冲突回滚后重新读取现有回执，保持 verified duplicate、active conflict 和 failed unverified 的状态语义。它不包装同步 `ReceiptStore`，发布路径必须通过参数化 SQL 和活动异步事务执行。

`AsyncSchedulerRepository` 为 Legacy Scheduler 和 TriggerEngine 提供 Promise-only 状态边界。它覆盖队列入队、幂等 dispatch、资源 claim/release、死信、Bean pending、触发游标、Bean fire 去重、cron fire 时间窗口和 Bean quarantine/release。它不在数据库内执行脚本或模型调用，调度协调器只消费这些持久化状态并通过异步 Runner 派发。

`AsyncLineRunner` 负责 Promise-only Run/Job 的最小执行协调。它从 `RunPlan` 读取固定节点和依赖，使用 `AsyncJobRepository` 创建待执行 Job，通过 `AsyncRunRepository` 提交和结算节点，并在所有节点完成后写入 Run 输出。动态 Map、Switch、Until 和 Subline 的扩展节点通过同一 Run repository 展开、调度和聚合，不能把同步 `LineRunner` 注入远程生产控制面。

当前异步 Runner 已实现 Switch 的来源读取、条件选择、未选分支跳过和选中分支执行，也支持按来源列表展开 Map、限制并行度、恢复已展开实例和聚合站点输出。Until 支持按 `max_iter` 持久化迭代节点、恢复中断迭代并使用物料值求值条件。Subline 支持冻结子计划、子 Run 递归派发、终态结算和输出传递。Planner 支持在 Job 产出已登记的冻结计划物料后通过 resolver 挂接附加节点，并在重启后恢复。远程生产路径不会隐式回退到同步动态执行器。

`AsyncJobCache` 为 Transform/Converter 缓存提供 Promise-only 物料键、绑定、命中、失效和解释接口。缓存命中只接受已封存且未过期的 Bean，失效范围和内容键通过参数绑定写入。它复用 `AsyncJobRepository` 的 Job 状态，不把同步 `JobCache` 或 SQLite JSON 查询带入远程 provider。

平台级 `mao-platform-backup/1` 通过 `factory platform backup` CLI 和 Promise-only HTTP 路由提供统一入口。CLI 支持 `create`、`verify` 和 `restore`，HTTP 路由使用 `MAO_PLATFORM_BACKUP_ROOT` 下的安全名称保存包，禁止把外部路径直接作为文件目标。创建、校验和恢复均使用活动 BlobProvider 与 AsyncStateProvider，UI 可将返回的清单、状态和导入结果转换为业务卡片。

AsyncDeliveryWebhookManager 只能调用 AsyncBusinessStore 的交付 Repository 方法，订阅、投递、重试和回执 SQL 由 Repository 固定模板统一执行。交付管理器不直接持有异步数据库连接。

生产异步入口的 `/api/v1` 路径映射到同一 Promise-only 业务面。它提供业务系统和 产线、项目导入与来源、基础单元、产物与文件授权、物料转换、Run 与 UnitRun、项目密钥申请和资源恢复、Foreman Talk 与 inbox、事件读取以及业务系统汇总查询的读写路由。Talk 写入先持久化 Foreman inbox，异步执行器或外部 Foreman worker 可以通过 claim/complete 接口接管轮次，关闭服务器不会丢失排队意图。生产路径不通过同步 `createApp` 或同步 SQL 适配器回退。

BusinessRun 创建时保存业务 产线 和派发授权。显式设置 `dispatch: false` 的运行须经 Run dispatch 接口授权。工位完成后，协调器按冻结的依赖关系派发下游，将产物、文件授权、转换和完成事件一并提交。重启恢复已授权的运行，使等待资源的节点在资源可用时继续。

绑定 Registry 的 BusinessRun 可通过 `kernel_inputs` 按产线端口提交引用。单端口产线也可使用 `inputs`。异步内核冻结 epoch，运行 Registry 工位和 Gate，并将封存 Bean 登记为业务物料。审批通过 `/api/v1/legacy/approvals` 查询和决策。复核决策使用 `by` 提交 `runtime:<name>@<major>`，同名 Runtime 每项审批只能投一票。服务工位恢复时继续轮询已登记的任务 ID。若提交结果未确认，重试要求先核对外部任务或 Sink 回执。

Promise-only 入口同时提供 `/api/web/bootstrap`、`/api/web/graph`、`/api/web/talk`、`/api/web/assets/page`、`/api/web/logs`、`/api/web/secrets` 和 Harness 配置投影，前端不需要切换到另一套数据面。外部 Foreman worker 通过 `foreman/inbox/<id>/claim`、`reply`、`complete` 和 `cancel` 管理持久轮次，通过 Run dispatch、UnitRun complete、Operator signal、Improvement、Runtime revision 和 Runtime control 路由回写业务状态。`/api/v1/events` 在 SSE 请求下保持游标增量流，重新连接后从最后序号继续。

Promise-only 入站和交付路径使用 `/api/async/in/{route}`、`/api/async/ingress/{id}`、`/api/async/business-systems/{id}/ingress`、`/api/async/business-systems/{id}/delivery-webhooks` 和 `/api/async/deliveries/{id}`。这些路径通过 `AsyncBusinessStore`、Async BlobProvider 和 Async SecretProvider 工作，事件查询支持 `Last-Event-ID`、游标、业务系统、项目和事件类型过滤。

当前 `SqliteStore`、`Warehouse` 和密钥读取路径通过适配器实现这些接口。`ProviderStateDatabase` 将带同步事务的 provider 查询、语句和事务映射到现有同步仓储表面。适配器必须保持已有调用方的行为和本地文件布局，远程事务必须保证事务内查询能看到此前写入。

`Warehouse` 可以注入 `BlobProvider`。写入、物化和校验都通过注入的对象 provider 执行，`ensureLocal` 在 Harness 或物料挂载前把对象物化到平台管理的本地缓存。未注入时继续使用当前 `${FACTORY_ROOT}/cas` 布局。

业务包导出使用 `exportBusinessSystemAsync` 读取异步 `SecretProvider`。Harness 配置投影和业务导出不能绕过 provider 直接读取本地 Vault。CLI 分享包与平台备份保留既有规则。Web 编排归档短暂读取可用密钥以识别保险箱依赖。归档记录随机占位标识和凭据申请，不发布源端保险箱引用或密钥值。

## 3. 接口

下列 provider-specific 章节实现第 2 章的接口，并由 `backend/src/storage.ts` 统一导出。

### 3.1 OpenBao provider

OpenBao provider 通过 `fetch` 调用 OpenBao HTTP API。Bun 进程不嵌入 OpenBao，也不启动 OpenBao 子进程。

地址和认证配置来自环境变量。

- `MAO_OPENBAO_ADDR` 是 `http` 或 `https` 地址。
- `MAO_OPENBAO_TOKEN` 可以直接提供运行时令牌。
- 未提供令牌时，provider 可以使用 `MAO_OPENBAO_ROLE_ID` 与 `MAO_OPENBAO_SECRET_ID`，或 `MAO_OPENBAO_JWT` 与对应 role 环境变量完成登录。
- 令牌只保存在内存，不能写入配置文件、数据库、事件、日志或异常文本。

provider 至少实现 KV Secret、Transit 加密和解密、签名、HMAC、轮换和审计引用。审计引用是不可逆的随机 ID 或 OpenBao 返回的审计 ID，不能包含密钥值。

OpenBao 返回非成功 HTTP 状态、超时或证书错误时，provider 返回 `PROVIDER_UNAVAILABLE`。可用性探测先检查服务健康，再使用配置的会话查询 auth/token/lookup-self。部署 token 需要该只读权限。成功响应缺少 ciphertext、signature、HMAC 或明文字段时返回 `KMS_OPERATION_FAILED`。生产模式不得创建本地 Vault 作为回退。OpenBao 的明文只在调用边界短暂存在，响应 DTO 和事件只能携带 secret reference、状态和审计引用。

## 4. 数据格式

provider 配置只通过环境变量读取。Secret、token、DSN 和签名 URL 不进入数据文件、事件或 UI。迁移报告只保存 provider 名称、摘要、计数和不可逆审计引用。

### 4.1 SQL provider

SQLite、PostgreSQL 和 MySQL 都由 provider 边界选择。异步业务仓储使用 `AsyncStateProvider`，事务、查询、迁移、连接池、占位符和错误边界对业务层保持一致。当前 Bun provider 使用受控官方客户端会话执行查询和批量事务，目标数据库方言只存在于 provider 内。尚未迁移的 legacy 仓储继续通过同步 `StateProvider` 兼容入口运行。

- 异步 SQLite 使用 `BunSqliteStateProvider` 和 `sqlite://` DSN，数据库文件仍由 `BUSINESS_DB_PATH`、`FACTORY_DB_PATH` 或 `FACTORY_ROOT` 选择。
- 异步 PostgreSQL 使用 `BunPostgresStateProvider` 和 `postgres://` 或 `postgresql://` DSN，连接串只从 `MAO_POSTGRES_DSN` 读取。
- 异步 MySQL 使用 `BunMysqlStateProvider` 和 `mysql://` DSN，连接串只从 `MAO_MYSQL_DSN` 读取。
- 同步 CLI provider 只属于兼容入口，不能被 `createAsyncStorageProviders` 构造。
- PostgreSQL 和 MySQL 的占位符、事务隔离、分页、布尔值和迁移方言只在 provider 内处理。
- provider 不可用、连接池耗尽或迁移失败返回 `PROVIDER_UNAVAILABLE`，不能创建 SQLite 伪装成功。

迁移器以规范迁移描述为输入，为每个 SQL provider 生成对应方言。业务层只能调用 `migrate()`、`transaction()`、`query()` 和 `verify()`。目标客户端、DSN 或方言不满足时返回 `PROVIDER_UNAVAILABLE` 或 `PROVIDER_CONFIG_INVALID`，不能伪装为 SQLite 已迁移。

生产异步业务接入使用 `BunPostgresStateProvider` 或 `BunMysqlStateProvider`，本地异步业务接入使用 `BunSqliteStateProvider`。它们通过 Bun 原生 `Bun.SQL` 管理连接池，支持 `max`、空闲超时、连接超时、最长生命周期和 prepared statement 配置。异步业务仓储通过 `createAsyncStorageProviders` 选择 provider。生产 PostgreSQL/MySQL 启动必须使用 `MAO_ASYNC_SQL=1`，否则在创建服务前失败。生产 SQLite 兼容入口仍可选择完整 `createApp/startServer`，以保留 Foreman/Operator 执行链。 

## 5. 行为

各 provider 必须保持本地调用方现有的摘要、幂等和错误语义。

### 5.1 S3 或 MinIO Blob provider

S3 provider 通过标准 HTTP 实现对象读写，不要求 `boto3`、MinIO SDK 或其他第三方依赖。MinIO 使用同一 provider，通过 endpoint 和 addressing 选择路径式或虚拟主机式 URL。

环境变量如下。

- `MAO_S3_ENDPOINT`
- `MAO_S3_BUCKET`
- `MAO_S3_REGION`
- `MAO_S3_ACCESS_KEY`
- `MAO_S3_SECRET_KEY`
- 可选 `MAO_S3_PREFIX`、`MAO_S3_ADDRESSING` 和超时配置

对象键与本地 CAS 的摘要保持一致。写入前计算 SHA-256，使用 HEAD 检查幂等性。相同摘要和长度的对象不重复上传，摘要冲突返回 `CAS_CONFLICT`。读取后校验摘要和长度，失败返回 `CAS_MISSING` 或 `CAS_INTEGRITY_FAILED`。本地缓存只能作为只读缓存，不能成为数据真相。

S3 凭据只在签名请求时从环境读取。请求头、签名字符串、异常、事件和数据库中不得持久化凭据。S3 不可用时返回 `PROVIDER_UNAVAILABLE`，不能回退到本地 CAS。

生产业务包导入会记录本次新建的对象。状态事务失败时，provider 使用可选的 `remove` 能力清理这些此前不存在的对象，已有共享 CAS 对象不会被删除。没有删除能力的只读 provider 仍然保留原始导入错误，并由后续未引用对象回收任务处理。

## 6. 错误

迁移、状态和校验的失败必须保留原 provider 和原数据，不能静默降级。

### 6.1 迁移、状态和校验

控制面提供 provider status、migrate 和 verify 能力。CLI 和 HTTP 管理面使用同一 provider registry。

- `status` 返回当前模式、各 provider 名称、配置完整性、连接状态和非敏感原因。
- `migrate` 在目标 provider 会话适配器可用后复制状态行、对象和密钥引用。密钥明文不能进入迁移报告，OpenBao 迁移只复制引用或通过 provider 内部轮换复制密文。
- SQLite 状态行读取使用同一个只读事务。迁移到远程状态库时，在写入目标之前检查未过期的有效目标授权、未结束的目标周期及 Run、需要对账的目标外部操作和待确认的恢复代次。发现上述状态即返回 `MIGRATE_UNSUPPORTED`。`--dry-run` 可继续生成源清单。
- `factory storage migrate --source postgres|mysql --dry-run` 从 `MAO_MIGRATION_SOURCE_DSN` 读取远程源。在同一个一致性事务内检查目标授权、周期、执行认领、Run、Job、待确认恢复代次和外部操作，并给出状态表的行数和摘要，包括任务结果和服务操作。缺少当前工厂的必需表或读取权限时返回失败。出现阻断事项时返回 1。PostgreSQL 使用只读 REPEATABLE READ 事务，MySQL 使用 REPEATABLE READ 会话和 InnoDB 表。该命令只连接源端。
- 加上 `--source-closure` 可清点目标及其历史证据引用的 CAS、冻结 Registry 与 Vault 引用。报告包含冻结文件清单及 Vault 引用的摘要。源 S3 读取使用 `MAO_MIGRATION_SOURCE_S3_ENDPOINT`、`MAO_MIGRATION_SOURCE_S3_BUCKET`、`MAO_MIGRATION_SOURCE_S3_ACCESS_KEY` 和 `MAO_MIGRATION_SOURCE_S3_SECRET_KEY`，可选后缀为 `PREFIX`、`REGION`、`ADDRESSING` 和 `SESSION_TOKEN`。源 Vault 读取使用 `MAO_MIGRATION_SOURCE_OPENBAO_ADDR` 和 `MAO_MIGRATION_SOURCE_OPENBAO_TOKEN`，可选后缀为 `KV_MOUNT`。调用方也可注入读取能力。无法核验的引用会使清单标记为不完整，CLI 返回 1。
- 迁移完成后计算状态行数、规范摘要、对象数量和对象摘要。所有摘要一致后才写入活动 provider 指针。
- `verify` 对当前活动 provider 重算上述摘要并报告差异。校验失败退出失败状态，不修改数据和活动指针。
- 迁移失败保留本地 provider、原数据和旧指针。目标 provider 的部分数据可以保留用于诊断，但不能自动切换。迁移使用 `${FACTORY_ROOT}/storage-migration.lock` 做互斥，已有锁时返回 `MIGRATE_IN_PROGRESS`。
- 默认本地模式不会读取迁移配置，也不会执行迁移代码中的外部连接。

活动 provider 指针只包含 provider 名称、模式、规范配置摘要和切换时间。不得包含 DSN、访问密钥、OpenBao token 或签名 URL。

## 7. 验收测试

验收覆盖默认本地模式离线、provider 选择、外部 provider 配置缺失、OpenBao HTTP 错误、S3 摘要校验、SQL 命令不可用和切换保护。

历史后端验收的组件归属如下。活动后端行为由 Bun 验收覆盖。

| 历史验收文件 | 组件验收 obligation |
| --- | --- |

### 7.1 错误语义

| 错误码 | 语义 |
| --- | --- |
| `PROVIDER_CONFIG_INVALID` | 模式、provider 名称、地址、桶或必需环境变量非法 |
| `PROVIDER_UNAVAILABLE` | provider 无法连接、超时、认证失败或连接池不可用 |
| `CAS_CONFLICT` | 已有对象与期望摘要或长度不一致 |
| `CAS_MISSING` | 索引存在但对象或本地缓存缺失 |
| `CAS_INTEGRITY_FAILED` | 读取对象的摘要或长度校验失败 |
| `MIGRATE_VERIFY_FAILED` | 迁移后的行数、摘要或对象集合不一致 |
| `MIGRATE_UNSUPPORTED` | 迁移到远程状态库时，检测到仍需停止或移交的目标状态 |
| `MIGRATE_IN_PROGRESS` | 已有未完成迁移锁 |
| `KMS_OPERATION_FAILED` | OpenBao 或本地 KMS 的加密、签名、HMAC 或轮换失败 |

错误 detail 可以包含 provider 名称、主机名、桶名、摘要和审计引用。禁止包含 DSN、token、访问密钥、明文 secret 或带查询串的签名 URL。

## 8. 错误示范与正确示范

错误示范包括生产模式回退到 SQLite 或本地 Vault、把 token 传入日志和错误、迁移未校验就写 active 指针。正确实现必须在 provider 边界返回结构化错误并保留源数据。

### 8.1 分阶段交付边界

provider 改造按以下阶段提交。每一阶段都要同步更新本规范和对应 Bun 回归测试。

1. 本地适配层和 provider registry。接入 SQLite、CAS、AES-256-GCM Vault，验证未设置环境变量时的零外部连接。
2. OpenBao KMS 和 Secret provider。完成 KV、Transit、签名、HMAC、轮换、审计引用及失败语义。
3. PostgreSQL 和 MySQL State provider。完成受控客户端会话、事务批处理、迁移、占位符和方言边界。未安装或不可用时返回 provider 错误。
4. S3 或 MinIO Blob provider。完成摘要校验、幂等写入、HEAD、读写和只读缓存。
5. 迁移、status、verify 和活动 provider 指针。只有摘要、行数和对象数量校验通过才能写入指针。
6. 业务控制面 active provider 接入。显式 `MAO_ASYNC_SQL=1` 时，`createAsyncStorageProviders`、`AsyncBusinessStore` 和 `startAsyncServer` 使用 Bun.SQL Promise provider，生产 provider 不可用时 fail-closed。生产 PostgreSQL/MySQL 未显式启用异步模式时启动失败，避免同步 SQL 兼容层伪装成生产路径。生产 SQLite 可继续使用完整 `createApp/startServer`，同步 `StateProvider.database` 保留 Foreman/Operator 与 legacy station 的兼容执行边界。

每阶段都保留默认本地路径。后续阶段失败不能改变已经可用的本地 provider。

## 9. 风险与注意事项

生产 SQL 事务、S3 对象索引和切换指针需要在部署前完成真实环境验收。默认本地模式不读取云端配置，避免本地启动因为远端服务缺失而改变现有行为。

### 9.1 验收要求

验收使用 Bun 测试和仓库标准入口。

- 未设置 `MAO_STORAGE_MODE` 时，测试设置任意云端环境变量也不会发起 HTTP、TCP、psql、MySQL 或 OpenBao 连接。
- `local` 模式使用 SQLite、本地 CAS 和本地 AES-256-GCM Vault，并保持现有 `MAO_VAULT_*` 行为。
- `production` 模式默认选择 PostgreSQL、S3 和 OpenBao。缺少配置或服务不可用时返回 `PROVIDER_CONFIG_INVALID` 或 `PROVIDER_UNAVAILABLE`，不发生静默回退。
- 显式 provider 覆盖只影响对应 provider。Operator、Foreman 和业务服务共用 provider registry，但每个调用者的 profile 和密钥引用保持独立。
- OpenBao 测试覆盖 KV、Transit、签名、HMAC、轮换、审计引用和 token 脱敏。
- S3 测试覆盖 HEAD、幂等 PUT、摘要冲突、读取校验、缓存和不可用错误。
- PostgreSQL 和 MySQL 测试覆盖 provider 选择、事务边界、占位符翻译、迁移和不可用错误。测试使用本地 fake server 或受控 stub，不要求真实云服务。
- 迁移测试覆盖摘要一致后切换、摘要不一致时保留原指针和失败后保留原数据。

提交或推送前运行以下命令。

```text
bun run verify:bun
bun run build:web
```

所有 provider 测试必须通过。默认本地测试不得因机器上存在云端环境变量而改变行为。

## 10. 异步业务包迁移

`MAO_ASYNC_SQL=1` 时，业务包的生产入口必须使用 Promise-only provider。`factory business export` 和 `factory business import` 通过 `exportBusinessSystemAsync`、`importBusinessSystemAsync` 与 `AsyncBusinessStore` 读取和写入状态，不能在同一进程中创建 `SqliteStore` 或调用同步数据库接口。Blob 和 Secret 访问同样从当前 provider registry 获取。

异步导出包含所选业务系统的项目、Source、基础单元、产线、Artifact、Material、Conversion、历史运行摘要和被授权的文件引用。导出前重写引用清单，文件内容通过活动 BlobProvider 读取并按摘要校验。运行队列、Foreman session、Operator session、宿主连接和原平台的活动身份不随迁移启用。Web 编排归档保留业务内容中的普通字段和值，并继续校验可执行路径和引用。专用于本机的目录来源保留待接入状态。

异步导入在目标状态事务中生成新的业务、项目、基础单元、Artifact、Material 和 Conversion 标识，并重写 graph、lineage、inputs、outputs、source refs 与文件授权。导入的运行只作为历史摘要保存，不进入新的运行队列。文件授权与业务记录在同一事务中提交，重复授权必须幂等。导入失败时回滚全部状态写入，并通过 BlobProvider 删除本次导入新写入且此前不存在的对象，不能删除共享对象或源平台对象。

异步导入会拒绝未知项目来源类型、无效项目或基础单元名称、非法项目密钥名称以及不允许的执行路径和宿主绑定引用。源引用在写入目标 provider 前完成校验，不能借业务包重新引入本地工作区路径。用于恢复明文业务内容的凭据占位值，只能通过 Web 安装流程解析到通过验证的目标保险箱值或引用。

导入完成后，未在安装时配置的必需项目密钥进入待填写状态，由现有通知卡验证。运行状态从空队列开始，用户需要在目标平台重新配置官方 Harness。当前支持明文业务包，未知保护模式必须在导入前拒绝。生产迁移使用该业务包与 BlobProvider 协议，不能把 SQLite 文件备份直接复制到 PostgreSQL 或 MySQL。

同步 Legacy provider 的 SQL 模板在参数绑定前完成方言转换，避免 MySQL 规则修改 JSON 和长文本参数。MySQL 索引文本列由固定 allowlist 转为 `VARCHAR(128)`，业务 JSON、计划和回执字段保留为 `LONGTEXT`。长 Sink 幂等键通过 `idempotency_digest` 建立唯一索引，并保留完整键值进行精确校验。

同步与异步业务转换都保存 `identity_digest`。摘要包含业务系统、转换类型、摘要文本和输入输出引用，迁移会先按完整字段去重，再建立唯一边界。Legacy 资产读取在远程 SQL provider 上使用元数据查询和 `(created_at,id)` 游标，SQLite 的 `rowid` 只存在于本地兼容路径。

## 11. 工位故障与业务验证

同步和异步控制面为每个工位运行保存从 1 开始的执行尝试编号。显式业务重试采用新的编号并按当前配置绑定 Harness。失联接管沿用原尝试及其执行快照。已完成工位的产物继续供后续工位使用。

Harness 绑定、执行环境、运行租约、工位失败和产物验收故障进入可恢复的厂长邮箱。工位状态、故障记录及通知在同一事务中提交。同一执行尝试内的重复报告共用故障及动作，所依赖的工位失败由源工位发出通知。恢复按当前未解决的工位状态补建缺少的通知，取消运行时关闭未处理的通知和动作。已有权限、密钥和业务资源申请沿用各自的回执流程。

厂长用 `business.run.show` 读取尝试、派发证据及动作回执，随后可以在当前故障轮次用 `business.run.retry` 重试原工位。也可以在同一生产单元用 `business.run` 创建显式关联原运行、工位和尝试的 debug 验证运行。验证运行须涵盖同一工位和产物契约。原运行重试通过产物验收并完成后，或关联的 debug 运行取得同等业务证据并完成后，动作回执才记录故障已验证。配置保存与无业务变化的厂长回执使故障继续等待验证。

当前故障轮次可用 `business.run.wait_external` 登记具体的外部依赖、最晚唤醒时间，以及故障证据是否可提前唤醒。厂长始终负责跟进，等待回执中的 `dispatch=none` 表示此操作只登记厂长复查。真人需要提供资源或完成签批时，厂长使用对应工具提出申请，并继续跟进原故障。轮次结束后，恢复扫描在时间到期或登记的证据发生变化时只派发一次复查。取消运行关闭该故障的复查。运行详情和 `business.run.show` 展示已登记的等待及唤醒结果。

具有管理权限的用户可通过 `POST /api/v1/business-systems/{systemId}/runs/{runId}/fault-wait/cancel` 取消当前定时复查，提交 `unitRunId`、`attempt` 和 `waitId`。项目级权限按所选工位校验。诊断响应中授权且可取消的等待包含 `cancellable: true`。首次取消和同一取消请求的重试返回 `cancelled` 及取消时间。过期、已替换或已唤醒的等待返回 `OPERATOR_FAULT_WAIT_NOT_CANCELLABLE`。原故障保留，可继续通过原有入口处理。

`GET /api/web/settings/scheduled-tasks` 返回按时间排序的待执行任务。业务复查沿用运行及工位的访问范围和取消接口。管理员可用 `patrolLimit` 查询后续厂长巡检场次，通过 `POST /api/web/settings/scheduled-tasks/foreman-patrol/cancel` 提交所选场次的 `id`。取消与派发在事务中核对执行时点。重复取消返回同一回执，已失效场次返回冲突，尚待处理的工作保留到后续有效场次。

平台设置 `autonomy.foremanPatrolEnabled` 默认为 true，已有部署缺少此字段时沿用开启状态。设为 false 时，调度器停止安排厂长巡检，从计划任务中移除巡检场次，并撤下尚在排队的自动巡检。已领取的会话可以完成。再次开启后按原有间隔和排期安排下一次巡检，关闭期间经过的场次直接略过。故障复查按各自的计划调度。

`GET /api/web/logs/page?category=review` 将复查登记、到期唤醒、证据变化唤醒、故障信号重新派发和复查取消归在「复查」。这些事件也出现在「全部」。分页和 `GET /api/v1/events?category=review` 的事件流以运行及工位校验业务系统和项目范围。历史事件沿用原有游标和原始证据，标题按已记录的事件类型和唤醒原因生成。

故障轮结束一分钟后，恢复扫描复查当前执行尝试。若工位仍阻塞，且没有进行中的关联验证或待办人工卡，扫描为同一故障建立跟进轮并保留原对话。相同工位绑定、候选配置、凭据委派、产物契约和人工处理记录只触发一次跟进。用户取消、业务停用和已通过业务验收的运行均退出扫描。

厂长通过邮箱变更自身 Harness 时，先在独立工作区使用官方 Harness 连通性验证运行候选配置。验证只接受指定的纯文本回执。验证通过并确认活跃配置仍为发起该轮的配置后，保存候选并将其设为后续轮次的活跃 profile。候选验证失败时继续使用原配置及已领取轮次的会话。

## 12. 宿主候选发布和回滚

宿主管理员在独立、受访问控制的目录部署维护程序、`resources.json`、SQLite 日志和宪法账本，将目录位置配置为 `MAO_MAINTENANCE_DIR`。登记的服务由宿主管理器调用 `factory maintenance launch`，维护循环运行 `factory maintenance serve`。服务进程对维护日志、产物清单和发布槽只有读取权限。维护进程的服务管理权限限定到登记服务。

`resources.json` 的 `resources` 按名称登记 `manager`、`service` 和 HTTP `probes`。可选的 `release` 关联其中的 `resource`，配置独立绝对路径 `repository`、`slots`、`inventory`、`checkpoints`、`factoryRoot`、`authority`，以及宿主可信的 `git` 和 `podman`。由独立 CI 更新登记来源库中的 `sourceRef`。可选的 `approvals` 指向独立 CI 保存授权或拒绝结果的目录。配置已安装的 rootless Podman 验证镜像 `image`，使用 SHA-256 摘要。验证镜像需含 Bun、Git、tar 及 `/opt/mao-release-cache` 中的锁定依赖。由宿主或独立 CI 将初始构建放入发布槽，按 `REVISION.json` 写入经过验证的构建清单，含完整 Git `revision`、`directory`、`checkpoint`、摘要 `files`、`verified` 与 `rollbackCompatible`。将对应 Git 提交配置为 `initial`。

厂长使用 `factory maintenance release REVISION EXPECTED REQUEST_ID` 申请发布。宿主核对完整 SHA 与登记来源的提交，或核对独立 CI 写入的 `approvals/REVISION.json`。独立 CI 的拒绝记录会阻止发布。验证容器禁网，仅接收提交归档及一次性产物目录，运行 `bun run verify:bun`、控制面和前端构建。宿主为当前 SQLite 工厂生成恢复点，在独立目录验证实际恢复，再封存产物摘要和发布验证记录。配置 `revisionProbe`、`readinessProbe` 与 `businessProbe` 为登记的回环地址，并配置业务 JSON 字段 `businessField` 与预期字符串 `businessValue`。切换后核对 `buildRevision`、已签宪法版本下限、就绪状态和业务响应，失败则启动上一版本并重新探测。显式回滚使用 `factory maintenance rollback REVISION EXPECTED REQUEST_ID`，仅接受上一发布槽。
