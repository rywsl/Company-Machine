# 本地检查点、平台备份与 Web 归档

## 1. 目的与范围

根据恢复目的选择协议。SQLite 检查点保留本地状态与原 ID。平台备份跨存储提供方迁移业务系统。Web 归档安装所选编排并重绑目标凭据。三个入口分别验证自身格式，不能互换使用。

## 2. 依赖

- 实现：`backend/src/backup.ts#createBackup`
- 实现：`backend/src/backup.ts#verifyBackup`
- 实现：`backend/src/backup.ts#restoreBackup`
- 实现：`backend/src/backup.ts#beginRestoreGeneration`
- 实现：`backend/src/backup.ts#stageDrainedBackup`
- 实现：`backend/src/objective-cli.ts#runObjectiveCli`
- 实现：`backend/src/storage-migration.ts#localStageMarker`
- 实现：`tools/management-cutover.ts#stageCutover`
- 实现：`tools/management-cutover.ts#acceptAuthority`
- 实现：`backend/src/backup-recovery.ts#holdRestoredWork`
- 实现：`backend/src/backup-recovery.ts#maintenanceDrain`
- 实现：`backend/src/delivery-webhooks.ts#holdHistoricalDelivery`
- 实现：`backend/src/effect-review.ts#reviewEffect`
- 实现：`backend/src/unit-recovery-admin.ts#resolveUnitRecovery`
- 实现：`backend/src/machine-git-store.ts#machineRevisionObjects`
- 实现：`backend/src/machine-git-store.ts#verifyMachineHistory`
- 实现：`backend/src/management-retention.ts#collectManagementRoots`
- 实现：`backend/src/git-recovery.ts#verifyGatewayHistory`
- 实现：`backend/src/git-recovery.ts#verifyGatewayBundle`
- 实现：`backend/src/backup.ts#assertObjectiveOperationsResolved`
- 实现：`backend/src/platform-backup.ts#createPlatformBackup`
- 实现：`backend/src/platform-backup.ts#restorePlatformBackup`
- 实现：`backend/src/archive-transfer.ts#handleArchiveUpload`
- 实现：`backend/src/archive-transfer.ts#handleArchiveCredentials`
- 实现：`backend/src/business-bundle-installation.ts#registerBundleInstallation`
- 实现：`backend/src/business-bundle-installation.ts#commitBundleAcceptance`
- 实现：`backend/src/business-bundle-installation.ts#rollbackBundleInstallation`
- 实现：`backend/src/business-bundle-installation.ts#recoverBundleStops`
- 实现：`backend/src/business-package-http.ts#acceptBusinessPackageRequest`
- 实现：`backend/src/async-server.ts#createAsyncApp`
- 实现：`backend/src/server.ts#createApp`
- 实现：`backend/src/async-portability.ts#acceptAsyncBusinessSystem`
- 实现：`backend/src/portable-reviewers.ts#validatePortableReviewers`
- 实现：`backend/src/business-portability.ts#portableUnitMetadata`

## 3. 接口

| 用途 | 创建或上传 | 校验与恢复 |
| --- | --- | --- |
| 本地检查点 | `factory backup create DEST [--root ROOT] [--registry DIR] [--with-logs]` | `factory backup verify DEST`，`factory backup restore DEST --root NEW_ROOT` |
| 平台备份 | `factory platform backup create DEST [--root ROOT]` | `factory platform backup verify DEST`，`factory platform backup restore DEST --root ROOT` |
| Web 编排 | 单业务 TAR 或多生产单元 ZIP，按文件分片上传 | 完整核验后按需要补充凭据、安装，再完成目标侧验收 |

平台的创建与恢复使用调用方注入的异步存储，离线 verify 只读取目录。CLI 分享副本的 `archive export` 与 `business export --package` 默认走审查流程，含待填凭据的 Web 归档通过 Web 安装。

## 4. 数据格式

- `mao-backup/bun/1` 的 `manifest.json` 记录相对路径、大小、SHA-256、数据库角色、密钥申请名称和日志选项。共享库为 `factory.db`，独立业务库另有 `business.db`。可选 `registry.bundle` 保留已提交 Git 对象、引用、HEAD 及对象格式，分离 HEAD 的分支名为空。
- `mao-platform-backup/1` 包括 `systems/` 下的文档、`blobs/` 下按摘要去重的文件与清单。清单记录来源、明文保护和身份重映射声明，以及完整文件集合。`mao.archive-inventory/1` 从文档重建项目、材料、附件及外部资源树，共享附件按最严格分类汇总。
- Web 上传创建参数含 `type、size、sha256`，摘要为完整文件的 64 位小写十六进制值。后续查询、分片和完成请求都要携带同一 `x-mao-upload-sha256` 及上传令牌。旧式无摘要记录仅允许全程都不带摘要。分片偏移按服务端已提交长度核对。

## 5. 行为

### 本地检查点

Git 网关仓库随 SQL 与 CAS 恢复。离线审计、备份、校验和恢复使用内置读取器，验证当前对象包的 CAS 摘要、Git 包校验和、对象类型与引用闭包。分支、标签和远端追踪引用须与 SQL 完全一致，可选的 HEAD 须与 main 相符。映射须关联正确的仓库、已有修订和一致的资源树摘要，且其 Git 提交必须从该仓库的引用可达。子模块指向外部仓库，不要求子模块对象驻留在本包。无提交仓库允许无包，不允许悬空引用或映射。内置读取器对每个包的展开内容和增量合计限制为 512 MiB。校验失败停止恢复，离线审计记录 `invalid_git_history`。

保留独立 Machine 仓库的可达对象及引用。尚无提交的裸库以零字节 `machine-bundles/<摘要>.empty` 标记，恢复时单独初始化，缺失的旧仓库不能当作空仓。已有 SQL 修订的 Machine 按 CAS 校验所有引用、历史提交、私有草稿、审批请求和发布基线。停机证明、分块上传清单和已确认片段属于恢复所需数据，完成封存后保留清单和最终对象。

1. 对每个 SQLite 文件执行 `VACUUM INTO`，包含 WAL 中已提交的数据。独立库的快照时刻可能不同，要求跨库同一时点时先停写。存在目标状态时持有写事务屏障，并用独立只读连接取快照，复制 CAS 和 Registry 期间保持屏障。
2. 校验数据库完整性、文件闭集与内容摘要。检查未过期 Bean、项目已登记上传文件、活动目标 Run 引用的冻结 Registry 文件。配置 Registry 时在空仓库校验 Git bundle、所有命名引用和 HEAD。拒绝链接、越界、缺失及额外文件。
3. 恢复仅写入独立的新目录或空目录。先在同级临时目录重建、复核，再发布。保留业务记录、历史消息和已过期 Bean，清除源进程锁与调度占用，待重配的密钥申请不能沿用源保险箱。Git 恢复保留 `refs/factory/*`、`refs/changesets/*` 和分离 HEAD。
4. 关闭复制来的目标周期，撤销执行认领，取消未完成的目标 Run。仍有效的目标授权暂停并标记 `restore_needs_acceptance`，保留撤销、过期及未知费用历史。宿主核实原工厂停机或资源移交后，按报告的 `restore_generation` 执行 `factory objective accept-restore GENERATION --by NAME`。配置资源后逐项 `factory objective resume ID --by NAME`。
   本机 Objective 命令在初始化授权表前为本次 SQLite 连接设置 5 秒锁等待。恢复进程仍在写入时，命令等待锁释放后读取已提交的恢复代次和确认状态。超时返回存储错误，不能推断已确认或重放业务操作。
   历史恢复中存在活动 Registry 指针时，即使没有目标授权，也会生成新的宿主确认代次。重复恢复时撤销先前的确认。只有当前代次确认后才能恢复 Registry 自动调度，跳过截至确认时刻的定时触发。未设目标授权的排空副本进行计划内迁移时沿用原有许可。

5. 历史恢复将待派发、在途的工位及厂长轮次和 Webhook 转入核对，包含没有管理账本的旧工厂。原领取者失效。工位核对后仍保留权限等待及业务暂停。厂长消息按消息编号和原文摘要核对，不能借继续会话清除待核对状态。已生效的轮次终结，未生效须另行继续。外部结果先核对再显式重试。恢复证据写入 CAS，提交时再次检查状态与代次。历史恢复保留备份的投递事件上界。异步投递扫描通过这个上界识别旧事件，按订阅和事件唯一登记待核对记录，禁止自动投递。再次恢复时，先前确认未生效、尚可手动继续的厂长轮次和投递也需重新核对。
6. 仅维护窗口中的 `stage` 可以从排空的原厂重新制作并校验副本，保留尚未领取的排队意图。历史备份不能选择这条路径。原环境须保持隔离，核验恢复收据后激活。只读盘点和转换前的目标副本共用排空检查，按业务、工位、Machine、厂长消息、投递、待核对动作和执行分配计数。副本含未完成执行时不得清理旧领取信息后继续切换。

计划内转换时，仅原写端同代、从未领取的 `git.push` 可直接取消，后续推送须重新授权。旧代次和既往领取过的操作保持待核对。历史备份中的未决推送全部待核对。Webhook 队列与发送授权分别处理，转换时不转移在途发送权。

转换后的 SQL 收据包含本次本机副本的完整性标记。激活或迁往共享存储前重新校验业务库、可选的独立工厂库、全部保留对象及 Machine 裸仓。标记覆盖空仓目录、HEAD、分支、对象和相对路径，拒绝目录内的链接。普通同库维护保留原协议。转换副本不能通过再次执行 `stage` 重建标记。历史恢复会废止旧标记并遵守待核对流程。

### 平台恢复

1. 导出时核对所选成员，备齐业务文档、已登记 Machine 状态及修订、已完成入站幂等身份、系统连线及引用文件，包括绑定 Registry。排除源活动队列、会话、宿主连接和密钥值。先写临时目录，校验后发布。
2. 恢复先验证清单与文档，检查既有安装回执，发布不可变对象并安装可移植 Registry。在同一状态事务中重映射全部成员，写入 `business.system.imported`、连线及安装结果。失败时所有成员和事件一起回滚，已发布的共享 CAS 对象保留。
3. 导入初态 `needs_acceptance`，Ingress 与 Delivery 绑定目标 Vault 并禁用。配置资源后用 `factory business accept ID [--bindings FILE]` 冻结 Registry，执行适用的 Gate。验收提交后恢复原先启用的连接，重复外部发布及已完成入站事件使用原幂等证据。

### Web 归档

上传按归档类型与完整摘要关联进度。首次安装前重算整文件摘要。已提交但响应丢失时重试返回原安装结果。仅待补凭据的请求重放未完成步骤，临时清单只存目标保险箱引用和进度。

Web 保留普通业务正文，已关联保险箱的依赖用随机标识代替源引用或值。安装时回填目标值，检查正文及 JSON、JSONL、NDJSON 附件的字段名冲突。涉及凭据的重名会重新打开相关卡片，保留其他已验证输入，未完成的安装不能启用。过期清理只移除尚未归属成功安装的暂存值。

ZIP 在导入事务中将安装 ID、固定成员集合和状态记录到 `archive_bundle_installations`。旧库首次读取时优先用导入回执重建成员集合，没有回执时使用同一安装 ID 的现有成员。全部成员已通过则恢复为 `accepted`，其余成员全部归档且隐藏时识别为旧回退，其余为 `needs_acceptance`。存在回执但成员缺失时拒绝缩小验收范围。

单业务和整包的 Web 验收都在当前面板保留本次运行键、参数、输入与 Registry 绑定。检查结果复用启动快照。重开面板可用原参数和绑定检查最近一次运行。工作区投影提供验收状态和适用的安装 ID，多成员 ZIP 只能经整包入口验收。单成员 ZIP 也可以经单业务入口提交，沿用同一安装记录。重新导入时由目标安装分配身份，不沿用源端安装 ID。两种服务均在普通运行入口和创建事务内检查验收状态，省略运行模式也须通过验收。

服务重启后，默认 Web 服务的归档调度器仅接管带有可派发异步计划的 `package-acceptance` 运行。它重新派发排队工位，回收超过 15 分钟没有更新的认领，并沿用原有会话恢复规则。同步调度器跳过验收运行。重开面板检查结果时，即使没有提供运行键，也会重新派发仍在排队的原验收运行。

成员验收运行可以先后完成。整包提交先锁定安装记录，再按 ID 顺序锁定全部成员并复核执行配置。只有全部通过时，才在同一事务内启用原先开启的连接器、记录各成员的 `business.system.accepted` 和安装终态 `accepted`。重复检查不重复写入事件，任一成员失败则整个提交回滚。

管理员只能回退尚未验收的安装。回退在同一事务内取消未结束的运行，撤销派发和工位认领，关闭连接器，归档隐藏成员，记录 `rolled_back` 和待停止的运行 ID。已完成的外部操作不会自动撤销。两种终态均不可切换到另一终态。

提交后通知调度器停止执行。停止回调失败或 2 秒内未确认时，回退接口返回 409，未确认的请求保留在 `archive_bundle_stops`。服务在后台恢复时或管理员重试回退时处理这些请求，不阻塞普通运行恢复。同一存储实例对同一运行只发起一次并发停止，回调成功后才删除记录。

### 质检 Machine 的迁移

导入前，归档按成员合并工位输出与对应系统输出的质量要求。主观验收必须绑定本成员已发布的独立质检 Machine，且指定工具必须存在。不能借用另一成员、源工厂或买方已有的同名 Machine。仅声明必交文件、是否必交或有效数值条件时，无需单独配置质检 Machine。

`acceptance.reviewMachineId` 随所属业务的工位 ID 一起重映射。工具名、入口路径与验收条件按字面保留，即使它们与源端 ID 同名。新建的 debug 运行冻结买方的 Machine、项目、工具和源码引用。

## 6. 错误

- 远程状态库不能走本地检查点，返回 `BACKUP_UNSUPPORTED`。活动 Job、未停服务实例、有效的计划、派发或收尾认领可导致目标备份返回 `BACKUP_BUSY`。
- 对目标关联作业，优先检查 `service_operations` 当前记录。仅 `prepared` 与 `completed` 可通过。无对应记录才按提交与取回事件重建结果。未结服务操作或 `claimed、published、failed` 的 Sink 回执使备份或恢复报 `BACKUP_EXTERNAL_UNRESOLVED`。
- 上传不完整返回 `409 ARCHIVE_UPLOAD_INCOMPLETE`，整文件不符为 `400 ARCHIVE_UPLOAD_MISMATCH`。可以重填凭据修复的字段冲突返回 `202 ARCHIVE_CREDENTIAL_KEY_CONFLICT`，不得回显字段名或值。

## 7. 验收测试

工具回归 `tools/management-inventory.test.ts` 中的 `maintenance rejects a running Machine and unresolved effects even when no unit is marked running` 核对数量、脱敏与原厂保持不变。
同文件的 `maintenance rehearses legacy Machine conversion in a frozen copy and rejects altered continuity proofs` 验证裸仓及 CAS 篡改和缺失，`planned staging cancels only current unsent pushes while a historical restore keeps all results uncertain` 核对 Git 未发授权、历史恢复和命令行激活。

- 验收：`backend/tests/storage-cutover.test.ts#a local stage rechecks the split warehouse and exact retained CAS before activation or migration`

- 验收：`backend/tests/backup.test.ts#historical replay quarantines unscanned events once and reopens stale negative reviews`
- 验收：`backend/tests/backup.test.ts#historical recovery holds queued and in-flight units, Foreman turns and deliveries until verified`
- 验收：`backend/tests/backup.test.ts#objective backup trusts the current service journal over an earlier fetch event`
- 验收：`backend/tests/backup.test.ts#backup restores independent Machine commits and freezes a fresh authority with verified revision roots`
- 验收：`backend/tests/management-retention.test.ts#offline CAS audit pins revisions, archives, grants and checkpoint evidence while retaining every unclassified byte`
- 验收：`backend/tests/management-retention.test.ts#offline Git recovery rejects inconsistent SQL refs, unreachable mappings and incomplete packs`
- 验收：`backend/tests/git-gateway.test.ts#real Git Smart HTTP round trips refs, merges, bundles and protected revision mappings`
- 验收：`backend/tests/backup.test.ts#requires referenced project uploads in a split database checkpoint`
- 验收：`backend/tests/backup.test.ts#local CLI restore cancels copied Objective Runs and requires acceptance before resuming grants`
- 验收：`backend/tests/backup.test.ts#Objective CLI waits for the restoring SQLite writer before checking host acceptance`
- 验收：`backend/tests/backup.test.ts#historical Registry restores require fresh acceptance even without any Objective grants`
- 验收：`backend/tests/backup.test.ts#recovers a detached Registry HEAD whose commit has no named ref`
- 验收：`backend/tests/platform-backup.test.ts#platform restore rolls back all systems on import failure`
- 验收：`backend/tests/platform-backup.test.ts#failed restore preserves a shared CAS object already adopted by another state provider`
- 验收：`backend/tests/platform-backup.test.ts#restored connectors use buyer secrets and activate after the Registry Gate passes`
- 验收：`backend/tests/archive-transfer.test.ts#archive tickets check the full digest before resuming, installing and replaying a receipt`
- 验收：`backend/tests/archive-transfer.test.ts#archive upload replays only pending credentials and then the successful installation receipt`
- 验收：`backend/tests/archive-linked-credentials.test.ts#linked credentials cannot clobber keys or corrupt the linking IDs and schema`
- 验收：`backend/tests/business-package.test.ts#bundle acceptance commits all member events and connectors once across concurrent checks`
- 验收：`backend/tests/business-package.test.ts#bundle rollback revokes pending and running claims and retries failed worker stops after restart`
- 验收：`backend/tests/business-package.test.ts#slow and failing bundle stops do not block recovery or duplicate an in-flight cancellation`
- 验收：`backend/tests/business-package.test.ts#keyless bundle checks redispatch the same queued acceptance runs`
- 验收：`backend/tests/business-package.test.ts#default Web archive bridge recovers queued and stale acceptance runs without claiming ordinary async work`
- 验收：`backend/tests/business-package.test.ts#bundle acceptance and rollback have one terminal winner and reject incomplete historical receipts`
- 验收：`backend/tests/business-package.test.ts#default Web archive bridge retains bundle rollback and blocks delayed synchronous claims`
- 验收：`backend/tests/business-package.test.ts#sync Web archives carry executable contracts and verify with the buyer's local Harness`
- 验收：`backend/tests/async-portability.test.ts#portable reviewer bindings are member-local and retain literal tool names through debug runs`

Web 回归 `frontend/tests/archive-import.test.ts` 的 `Web package checks replay the started key and parameters even after the form changes` 使用进程内接口检查验收参数与运行键的复用。

核验目标恢复前置条件、独立库文件、Git 身份、跨系统事务、共享内容保留、连接重新验收，以及同一上传的完整性、凭据补填和回执幂等。

## 8. 错误示范与正确示范

- 错误示范：看到旧的 `service.fetch` 事件，就忽略当前仍为 `polling` 的服务操作并复制工厂。
- 正确示范：以当前操作记录对账，确认外部任务与回执已结清后创建检查点。恢复时核对目标代数，完成所有权移交再恢复授权。

## 9. 风险与注意事项

平台恢复的 `--root` 只改变工厂根目录，原有环境变量仍会传入存储提供方。先准备独立的目标环境，核对并移除或替换源端 `BUSINESS_DB_PATH`、`FACTORY_DB_PATH`、`MAO_SQLITE_DSN`、远端数据库、对象存储与密钥服务覆盖项，再执行恢复。不要在指向生产资源的服务环境直接试恢复。

本地检查点可能含日志和运维路径，Git bundle 不保存未提交的工作区。可移植归档为明文，普通业务内容可能含未登记的敏感信息。只向获授权对象交付，且只为可信归档填写目标凭据。
