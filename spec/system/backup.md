# backup：备份、校验与恢复（M7-04）

> 规范性文档，遵循 `spec/system/README.md`（下称 README）。任务：**M7-04**。
> 工厂的状态分散在三处：状态库（`factory.db`）、CAS、Registry Git 仓库（含 `refs/factory/*` 与 `refs/changesets/*`）。只拷其中一处恢复不出能用的工厂：库里的 Bean 指向 CAS 的字节，epoch 指针指向 Git 的提交。本文件定义一次一致的备份、可独立校验的清单，以及恢复到新根目录的步骤。秘密值永远不进备份。

---

## 1. 目的与范围

### Provider-neutral 平台备份

`backend/src/platform-backup.ts` 提供 `mao-platform-backup/1`，用于在 SQLite、PostgreSQL、MySQL 与本地或 S3 BlobProvider 之间迁移整个平台的业务数据。它按业务系统导出脱敏后的业务文档，并根据 `cas://sha256:*` 闭集从活动 BlobProvider 读取文件，在临时目录写入 `systems/`、`blobs/` 和 `manifest.json` 后原子发布。业务系统、项目、单元、产物、物料、转换、Ingress、Delivery 和历史摘要在目标导入时重新分配标识。绑定的 Registry 文件进入 CAS 闭集。运行队列、Harness 会话、主机路径和密钥值排除在备份之外。

活动 Bun CLI 通过 `factory platform backup create DEST [--root ROOT]`、`factory platform backup verify DEST` 和 `factory platform backup restore DEST --root ROOT` 暴露同一协议。create 和 restore 使用目标根目录的 Promise-only provider，verify 只读取备份目录，不连接状态库或 SecretProvider。

平台备份清单包含保护与隔离声明、源 provider 摘要、业务系统文档摘要、Blob 摘要和完整文件闭集。`verifyPlatformBackup` 只读校验清单、文件大小、SHA-256、JSON 文档和文件闭集。恢复先向目标 BlobProvider 发布不可变对象并安装可移植 Registry，再在一个 AsyncStateProvider 事务中导入所有业务系统及对应的 `business.system.imported` 事件。任一业务文档失败时，状态和事件一起回滚。已发布的 CAS 对象可能被其他状态库引用，由覆盖全部引用的垃圾回收器清理。

恢复后的业务系统进入 `needs_acceptance`，每条迁移的 Ingress 和 Delivery 使用新的买方 Vault 引用，初始为禁用。买方配置资源后，通过 `factory business accept ID [--bindings FILE]` 冻结 Registry 并运行适用的物料 Gate。验收提交时恢复原先启用的连接并开放排产。

平台备份接口不读取或连接 OpenBao、S3、PostgreSQL 或 MySQL 的配置，provider 由调用方注入。provider 不可用时传播 `PROVIDER_UNAVAILABLE`，不会回退到本地文件备份。现有 `mao-backup/bun/1` 仍是 SQLite 文件级检查点协议，两个协议不能互相冒充。

可移植目录的 `manifest.json` 提供 `mao.archive-inventory/1` 树形清单。按业务系统列出项目、物料、文件引用、运营进度及外部资源。验包时从业务文档重新计算清单并核对父节点敏感性。未知内容保留 unknown 分类，来源相同的附件取各处引用中最严格的分类。旧包仍可由其业务文档构建清单。

平台备份随业务保存已登记机器的状态和修订号、已完成入站事件的幂等身份及所选工厂之间的连线。恢复事务把这些记录重绑到新单元、接入路由和业务系统。连接器仍须使用目标环境凭据完成验收。

### Web 编排归档

网页编排支持多生产单元的 ZIP 和单业务的 TAR。它保留所选编排的可移植定义、业务内容、附件及已配置资源的数据，不启动审查 Operator 或厂长 Harness，也不按通用敏感字段或文本规则改写业务数据。归档继续重绑标识和运行环境，不继承源平台的活动队列、会话或宿主连接配置。ZIP 下载回执列出生产单元、工位、记录、文件和无法导出的外部资源数量。

导出只处理能关联到源保险箱的凭据。归档以随机标识关联凭据申请和受支持内容中的引用或值，保留依赖关系，省去源保险箱引用和密钥值。仅用于正常运行的凭据继续通过资源申请配置。若恢复正文、附件或数据库需要立即用到买方凭据，Web 在核验上传归档后暂停安装，使用现有密钥通知卡逐项请求输入。输入通过凭据校验和保险箱写入校验后才继续。安装用目标保险箱引用和目标值回填归档内对应位置。未通过的输入可重试，待填写归档不能启用。单业务和多业务归档仍须完成各自的买方验收。

Web 按归档类型和完整文件的 SHA-256 识别续传。同一内容改名后可以继续，正文不同的文件不能复用旧进度、待填写凭据或安装回执。创建上传时提供 `sha256`，查询进度、写入分片和完成上传时通过 `x-mao-upload-sha256` 携带同一摘要。服务端在首次安装前分块核验完整内容。旧客户端仅能在创建和后续请求中都省略摘要时使用未绑定摘要的上传记录。

正文数据和 JSON、JSONL、NDJSON 附件按对象检查回填后的字段名。若不同字段回填后重名，安装暂停，返回 `202` 和 `ARCHIVE_CREDENTIAL_KEY_CONFLICT`，标明正文或附件，并重新打开涉及的密钥卡。响应不回显冲突字段名和密钥值。更正后继续同一次安装，保留其他已验证的输入。

上传或安装中断时，未过期的同一安装可继续使用已通过的凭据。安装已提交而响应丢失时，重试返回已存在的安装结果。过期清理只删除未归属成功安装的暂存保险箱值。暂存状态保存进度和目标保险箱引用，避免在临时归档清单中保存输入值。

归档为明文，普通业务内容也可能包含未登记在保险箱中的敏感数据。仅向获授权的接收方交付，并且仅给可信来源的包填写凭据。已填写的值可以按归档中的依赖关系恢复到目标文件和数据库等业务位置。

CLI 的 `factory archive export` 和 `factory business export --package` 继续默认导出经过审查的分享副本，并支持用 `--include-sensitive` 选取原始范围。平台备份继续使用自己的协议与隔离规则。离线 `factory archive inspect` 可列出树形清单和已有的审查结果，`verify` 重算闭包。含待填凭据的 Web 归档须通过 Web 导入。若旧归档的审查回执记载了核心运行定义缺失，安装时会提示从原工厂重新导出。

目标工厂验收前保持外部连接关闭。安装回执按业务归属封存已核验的外部发布标识和幂等键；重复的发布与已完成的入站事件复用原回执。外部资源先恢复到受目标配置约束的独立空间，必需资源经重绑、验证后才能启用业务。配置与示例见 `docs/zh-CN/business-data-resources.md`。

### Bun 本地检查点

`backend/src/backup.ts` 的 `mao-backup/bun/1` 是本地 SQLite BackupRepository 适配器。它将运行中的 SQLite 数据库与工厂 CAS 一起保存。共享库打包为 `factory.db`。配置了独立业务库时，检查点同时保存 `business.db`，恢复报告给出两个路径。每个 SQLite 文件以 `VACUUM INTO` 取得独立快照，含 WAL 中已提交的事务。独立数据库各有自己的快照时间，需要跨库同一时间点时应先暂停写入。动态清理表只能来自固定 host-state allowlist，并通过 `assertAllowedTable` 校验。

备份保留业务系统、项目、单元、运行、会话消息和工厂仓库的持久记录及 ID。`manifest.json` 列出文件相对路径、大小和 SHA-256、数据库角色、密钥申请名称以及是否包含日志。仓库保留现有 CAS 文件和过期 Bean 记录。校验要求所有未过期 Bean 的 payload 和项目仍引用的已登记上传文件存在且符合摘要，包含使用独立业务数据库的项目。可选的运行日志保留原相对位置。归档的 Python `mao-backup/1` 和冻结 epoch 由下文的历史协议定义。

本地库包含目标状态时，备份在写事务屏障内通过独立只读连接建立快照，并在复制 CAS 与 Registry 期间持有屏障。执行中的 Job、尚未停止的服务实例及有效的目标认领会返回 `BACKUP_BUSY`。目标认领包括 Foreman 计划、任务派工和周期收尾。目标关联的 ServiceGateway 提交尚未取回结果，或 Sink 回执仍需核验时，备份和恢复返回 `BACKUP_EXTERNAL_UNRESOLVED`。备份同时检查执行中的目标 Run 所引用的冻结 Registry 文件。配置独立业务库时，目标数据归属一个状态库。

恢复在临时目录中关闭复制来的活动目标周期、撤销相关执行认领，将未完成的目标 Run 标为 `CANCELLED`，并保留其归属和已完成历史。恢复暂停仍有效的目标授权，显示原因 `restore_needs_acceptance`，保留过期和撤销的授权原始记录及未知费用记录。恢复报告提供 `restore_generation`。宿主核实旧工厂已停止或外部资源所有权已转移后，执行 `factory objective accept-restore GENERATION --by NAME`。配置本机资源并逐个执行 `factory objective resume ID --by NAME`，恢复副本按新周期继续工作。

显式指定 Registry Git 根目录或配置 `factory.json` 的 `governance.registry` 时，Bun 检查点保存 `registry.bundle`，覆盖可达的已提交 Git 对象、命名引用和 HEAD。清单的可选 `registry` 字段记录 bundle 路径、对象格式、命名引用、HEAD 对象 ID 和分支名。分离 HEAD 的分支名为 `null`。校验在空的临时仓库运行 `git bundle verify`，并核对 bundle 中的引用与清单。恢复从 bundle 重建 `NEW_ROOT/registry`，核对 HEAD 和全部引用，包含 `refs/factory/*` 和 `refs/changesets/*`。数据库有 active epoch 时，恢复生成指向该相对目录的治理配置。Git 工作区未提交的改动、未跟踪文件和冻结 epoch 缓存由各自的生命周期管理。没有可选字段的既有 Bun 检查点继续使用原恢复路径。

恢复只写入新的或空的目录。系统先校验清单和 SQLite 完整性，拒绝无效路径、链接、缺失、多出或摘要不符的文件。恢复在目标同级的临时目录完成，复核文件后发布结果。Windows 上的临时文件占用会触发有上限的重试，每次发布前重新检查目标目录。清理还失败时，错误同时包含原操作和清理的诊断。恢复后清除源进程的工位锁、调度占用和租约，并把可用的项目密钥申请改回待配置。保险箱文件和密钥值保留在原部署。检查点中的应用记录、日志和路径引用保留本地运维信息。可分享的业务定义仍通过 `business export` 导出。

**做什么（M7-04）**

- `mao.backup.create_backup`：状态库在线备份 + CAS + 配置 + Registry 的 `git bundle` + 清单。
- `mao.backup.verify_backup`：只看备份目录本身就能完成的校验。
- `mao.backup.restore_backup`：恢复到一个空的新根目录，并把 Registry 恢复成可用的仓库。
- 命令行：`factory backup create|verify|restore`。

**不做什么**

| 不做 | 原因 |
|---|---|
| 备份秘密值（`secrets/values/`）、`console.token` | 秘密只存在于本机。恢复后由人重新放入，清单只记名字 |
| Postgres 与 S3 后端的备份 | 用数据库和对象存储自己的备份工具；本命令在这种配置下报 `BACKUP_UNSUPPORTED` |
| 增量备份、定时备份、上传到远端 | 由人用 cron 与自己的存储完成。备份目录是普通文件，可以直接同步 |
| 备份 job 工作区、`tmp/`、`serve.json`、epoch 检出目录 | 工作区是临时的；检出目录可从 Registry 重建（5.3 第 7 步） |

---

## 2. 依赖

| 依赖 | 用途 |
|---|---|
| `Database`（`mao.db`） | 本任务增加 `backup_to(path)`：SQLite 在线备份 API |
| `Warehouse`、`BlobStore`（`warehouse.md`、`backends.md`） | CAS 文件、`verify` |
| `LeaseStore`（`durable.md`） | 备份期间持有 `gc` 租约，回收不能同时删字节 |
| `EpochStore`（`governance.md`） | 指针、`retain`、`materialize` |
| `git`（argv 列表调用，超时取 `governance.git_timeout_s`） | `bundle create`、`bundle verify`、`fetch` |

---

## 3. 接口

活动 Bun CLI

```text
factory backup create DEST [--root ROOT] [--registry DIR] [--with-logs] [--json]
factory backup verify DEST [--json]
factory backup restore DEST --root NEW_ROOT [--json]
factory backup restore DEST NEW_ROOT [--json]
```

`create` 和 `restore` 打印清单和恢复报告。`verify` 打印校验结果，完好时返回 0，发现损坏时返回 1。恢复报告的 `factory_database` 与 `business_database` 给出恢复库的位置，`secrets_missing` 列出需要重新提供的密钥名称。含 Git bundle 的备份也返回恢复后的 `registry` 路径。

在 Windows 上，如果 PATH 选中的 Git 是 Git for Windows 的 `cmd/git.exe` 启动器，备份命令优先使用同一安装目录中的 Git 可执行文件。其他部署使用 PATH 解析到的 Git。

归档接口

```python
# mao.db（增补）
class Database:
    def backup_to(self, path: Path) -> None
        # sqlite3.Connection.backup 到新文件；目标已存在 → ValueError。非 SQLite 后端 → BACKUP_UNSUPPORTED

# mao.backup
FORMAT = "mao-backup/1"

def create_backup(ctx: Context, dest: Path, *, with_logs: bool = False,
                  by: str = "human") -> dict[str, Any]          # 返回清单（4.2）
def verify_backup(dest: Path, *, timeout_s: float = 120.0) -> dict[str, Any]
    # {"ok": bool, "problems": [{"kind": ..., "path": ...}]}，problems 按 (kind, path) 升序
def restore_backup(dest: Path, root: Path, *, registry_dest: Path | None = None,
                   timeout_s: float = 120.0) -> dict[str, Any]
    # {"root", "registry", "epochs": [...], "secrets_missing": [...]}
```

```
factory backup create DEST [--with-logs] [--json]
factory backup verify DEST [--json]
factory backup restore DEST ROOT [--registry-dest PATH] [--json]
```

- `create`：成功退出码 0。`verify`：`ok` 为真退出码 0，否则 1。`restore`：成功 0。
- `verify` 与 `restore` 不打开当前工厂，不调用 `open_context`，不需要 `--root`。`restore` 的 `ROOT` 是新的工厂根目录。
- `--json` 时三个命令分别打印清单、校验报告、恢复报告。
- 命令由本任务加入 `commands.md` 的命令表。

---

## 4. 数据格式

### 4.1 备份目录

```
DEST/
  manifest.json                    最后写入；有它才算完整的备份
  factory.db                       在线备份得到的 SQLite 文件
  cas/sha256/<2>/<62>              CAS 文件，原样复制
  config/factory.json
  config/egress/upstreams.json     存在才有
  config/egress/prices.json        存在才有
  config/secrets/manifest.json     只有名字与分类，存在才有
  epochs/<commit>/resolutions.json            每个已构建 epoch 的冻结解析表
  epochs/<commit>/resolution-runtime.json     存在才有
  registry.bundle                  有治理配置时
  logs/jobs/<job_id>/<attempt>/... --with-logs 时
  logs/foreman/sessions/<id>/...   --with-logs 时，只含 logs/ 子目录
```

### 4.2 清单 `manifest.json`

规范 JSON：

```json
{
  "format": "mao-backup/1",
  "created_at": "2026-11-11T08:00:00.000Z",
  "by": "human",
  "source_root": "/srv/factory",
  "schema_version": 34,
  "files": [{"path": "cas/sha256/ab/…", "sha256": "sha256:…", "size": 12}],
  "registry": {"bundle": "registry.bundle", "head": "refs/heads/main",
               "refs": {"refs/factory/active": "<40>", "refs/heads/main": "<40>"}},
  "secrets": ["ANTHROPIC_API_KEY"],
  "with_logs": false
}
```

- `files`：除备份根目录的 `manifest.json` 外的每个文件（`config/secrets/manifest.json` 等同名文件照常列出），路径用 `/` 分隔、相对 `DEST`，按 `path` 升序。
- `schema_version`：备份库的 `PRAGMA user_version`（`mao.db` 用它记录已应用的迁移编号）。
- `registry`：没有治理配置时为 `null`。`refs` 是 `git for-each-ref --format=%(refname) %(objectname)` 的全部引用；`head` 是 `git symbolic-ref HEAD`（游离时为 `null`）。
- `secrets`：`secrets/manifest.json` 的键，升序；没有该文件时为 `[]`。

### 4.3 事件

| kind | 写在哪里 | data |
|---|---|---|
| `backup.created` | 源工厂 | `{dest, files, bytes}` |
| `backup.restored` | 恢复出的新工厂 | `{from: dest, created_at}` |

---

## 5. 行为

### 5.1 创建

1. `$FACTORY_ROOT/backend-active.json` 存在（Postgres 或 S3 后端）→ `BACKUP_UNSUPPORTED`。
2. `DEST` 存在且非空 → `BACKUP_TARGET_NOT_EMPTY`。先写到 `DEST.part/`，最后整体 `os.replace` 为 `DEST`；失败时删除 `DEST.part/`。
3. `LeaseStore.acquire("gc", owner=..., ttl_s=LEASE_TTL_S)`；拿不到 → `BACKUP_BUSY`（`detail.owner`）。用 `LeaseKeeper` 续约直到结束，最后 `release`。持有这个租约时 `retention.md` 的回收不会运行，CAS 中的字节不会被删。
4. `ctx.db.backup_to(DEST.part/factory.db)`。这是一致性的锚点：之后写入的 Bean 不在备份里，但备份里的每个 Bean 的字节此刻都在 CAS 中。
5. 打开备份出的 `factory.db`（只读），取 `payload_files` 中属于 `expired_at` 为空的 Bean 的 digest 集合；从 CAS 复制这些文件，以及 CAS 中其他所有文件（无论是否被引用），保持路径。复制后逐个重算 sha256；与文件名不符 → `BACKUP_SOURCE_CORRUPT`（`detail.path`），不产出备份。被引用的 digest 在 CAS 中缺失 → 同样 `BACKUP_SOURCE_CORRUPT`。
6. 复制 4.1 列出的配置文件和 `epochs/<commit>/` 下的两个 JSON（只复制这两个文件，不复制 `registry/` 检出目录）。`secrets/values/` 下的任何文件都不读取。
7. 有治理配置：`git -C <registry> bundle create DEST.part/registry.bundle --all`。读取 `refs` 与 `head`。
8. `with_logs`：复制每个 job attempt 的 `logs/` 与每个会话的 `logs/`。
9. 计算 `files`，写 `manifest.json`（`.part` 再 `os.replace`），然后 `DEST.part` → `DEST`。
10. 在源工厂写 `backup.created`。

### 5.2 校验

`verify_backup` 只读 `DEST`，不打开任何工厂：

| `kind` | 条件 |
|---|---|
| `manifest` | `manifest.json` 缺失、不是 JSON、`format` 不是 `mao-backup/1` |
| `missing` | 清单列出的文件不存在 |
| `mismatch` | 文件大小或 sha256 与清单不符 |
| `extra` | 存在清单没有列出的文件（备份根目录的 `manifest.json` 除外） |
| `database` | `factory.db` 的 `PRAGMA integrity_check` 结果不是 `ok` |
| `blob` | 备份库中未过期 Bean 的某个 digest，在 `cas/` 下没有对应文件（`path` 为该 digest） |
| `bundle` | `registry` 不为 `null` 而 `git bundle verify` 失败 |
| `secret` | 任何路径含 `secrets/values`，或文件名为 `console.token` |

`manifest` 问题出现时只报这一条，不再继续。

### 5.3 恢复

1. `verify_backup(dest)`；`ok` 为假 → `BACKUP_CORRUPT`（`detail.problems`），不触碰 `root`。
2. `root` 存在且非空 → `BACKUP_TARGET_NOT_EMPTY`。`registry_dest` 缺省为 `root/registry`；它存在且非空 → 同样的错误。
3. 复制 `factory.db`、`cas/`、`epochs/`（两个 JSON），`config/` 下的文件放回根目录对应位置（`config/factory.json` → `root/factory.json`，依此类推）。`logs/` 放回 `jobs/` 与 `foreman/sessions/`。
4. 有 `registry`：`git init <registry_dest>`；`git -C <registry_dest> fetch <DEST>/registry.bundle "+refs/*:refs/*"`；`head` 不为 `null` 时 `git -C <registry_dest> symbolic-ref HEAD <head>` 再 `git -C <registry_dest> reset --hard`。之后每个 `refs` 项都必须 `rev-parse` 到清单里的值，否则 `BACKUP_CORRUPT`。
5. 改写 `root/factory.json` 的 `governance.registry` 为 `registry_dest` 的绝对路径（其他键不变，规范 JSON 写回）。
6. 用新根打开 `Context`（迁移照常执行，补齐备份之后新增的迁移）。清空 `leases` 表（源工厂的租约在新机器上没有意义）。
7. 有治理配置：对 `EpochStore.list()` 中 `retain` 为真的每个 commit 调 `materialize`（`resolutions.json` 已存在则保留，`governance.md` 5.2 第 5 条）。返回值的 `epochs` 是这些 commit，升序。
8. `Warehouse.verify()` 必须为空，否则 `BACKUP_CORRUPT`。
9. 写 `backup.restored`。`secrets_missing` = 清单的 `secrets`（恢复不会带回任何值，人必须重新放入 `secrets/values/`）。

`running` 的 job 与会话按原样恢复，由各自的恢复逻辑处理（`durable.md`、`supervisor.md` 的 `start`）。

---

## 6. 错误

| 错误码 | 触发条件 | detail |
|---|---|---|
| `BACKUP_UNSUPPORTED` | 非 SQLite 状态库或非本地 CAS | — |
| `BACKUP_TARGET_NOT_EMPTY` | 备份目标或恢复目标存在且非空 | `path` |
| `BACKUP_BUSY` | `gc` 租约被别人持有 | `owner` |
| `BACKUP_SOURCE_CORRUPT` | 源 CAS 文件摘要不符或缺失 | `path` |
| `BACKUP_CORRUPT` | 恢复前校验失败，或恢复后的引用 / 仓库校验失败 | `problems` |

---

## 7. 验收测试

Bun 验收 `backend/tests/backup.test.ts` 验证在线共享库及独立库恢复、业务 ID、仓库字节和日志恢复、密钥脱离原保险箱后的状态，以及损坏备份与占用目录的拒绝。Git 夹具额外验证普通分支、标签、工厂引用、分离 HEAD 和清单中引用被修改后的错误。以下 Python 用例用于核对历史协议。

治理夹具（`tests/acceptance/m3/gov_world.py` 的 `open_world`），`LocalProvider`、`FakeClock`、`CounterIds`。秘密值用一个可识别的字符串，测试在备份目录的所有文件字节中搜索它。

| 文件 | 测试 | 验证什么 |
|---|---|---|
| `tests/acceptance/m7/test_m7_04_backup.py` | `test_create_layout` | 清单的 `files` 与目录一致、摘要正确；含 `factory.db`、CAS 文件、`config/factory.json`、`registry.bundle`、冻结解析表；`secrets` 只有名字；任何文件都不含秘密值；源工厂有 `backup.created` |
| | `test_verify_detects_damage` | 完好时 `ok`；改一个 CAS 字节 → `mismatch`；删一个文件 → `missing`；多一个文件 → `extra`；`factory backup verify` 退出码 1 |
| | `test_restore_roundtrip` | 恢复到新根：Bean 可 `get`、可物化、`verify` 为空；`EpochStore.current()` 与源相同；`governance.registry` 指向恢复的仓库且 `refs/factory/active` 一致；`leases` 为空；`secrets_missing` 为清单的名字 |
| | `test_restore_refuses` | 目标非空 → `BACKUP_TARGET_NOT_EMPTY`；损坏的备份 → `BACKUP_CORRUPT` 且目标未被创建 |
| | `test_busy_and_unsupported` | `gc` 租约被别人持有 → `BACKUP_BUSY` 且没有留下 `DEST` 或 `DEST.part`；存在 `backend-active.json` → `BACKUP_UNSUPPORTED` |
| | `test_tombstones_backed_up` | 字节已被回收的墓碑不导致 `BACKUP_SOURCE_CORRUPT` 或 `blob` 问题；恢复后墓碑仍是墓碑 |
| | `test_cli_roundtrip` | `factory backup create`、`verify`、`restore` 依次退出码 0，`--json` 输出分别是清单、`{"ok": true, ...}`、恢复报告 |

```
bun run verify:bun
```

断言：`out.failed == 0 && out.errors == 0 && out.skipped == 0 && out.passed >= 7`。

---

## 8. 错误示范与正确示范

```python
# ✖ shutil.copy(root / "factory.db", dest)：WAL 模式下拷到的是不一致的文件
# ✔ sqlite3 的在线备份 API
```

```python
# ✖ 先拷 CAS 再拷数据库：中间新封存的 Bean 在库里，字节却不在备份里
# ✔ 先在线备份数据库，再按备份库的引用复制 CAS；全程持有 gc 租约
```

```python
# ✖ 为了“恢复即可用”把 secrets/values 一起打包
# ✔ 只记名字；恢复报告列出 secrets_missing，由人放回
```

---

## 9. 风险与注意事项

- **备份目录本身是敏感数据**：它不含秘密值，但含 Bean 内容、transcript（`--with-logs`）和完整 Registry。存放位置的权限由人负责。
- **大小**：CAS 是全量复制。增量方案（硬链接、rsync）由人在备份目录之外实现。
- **版本**：恢复到更新的代码时，第 6 步会补跑新增迁移；恢复到更旧的代码（`schema_version` 高于现有迁移）不受支持，`Database.migrate` 报 `DB_TOO_NEW`。
- **租约**：备份持有 `gc` 租约的时间与 CAS 大小成正比，期间回收会报 `GC_BUSY` 并在下一轮重试。

---

## M16 增补

本增补与旧条款冲突时，仅在 assets.md 明确的 M16 范围内以 `assets.md` 为准。

旧 mao-backup/1 和三个公开签名保持不变。完整业务冷检查点由 mao.packages 在写屏障下复用底层备份能力，额外固定业务目录和资源清单；公开移交包从审核闭包重建，不复制原备份 DB/Git 历史。见 assets.md 4.6–4.7、5.7–5.8。
