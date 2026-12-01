# 当前代码断点与未闭环清单

初始审计基线为 `main` 的 `26c513f`。预配置 Registry 脚本产线在真实 Kiri 跑通开单、Gate、封存和下载，DeepSeek Foreman 在 PostgreSQL 生产入口完成真实模型轮次。基线的常规接入、无人恢复、外部交付和买方重新准入均有断点。后续复验结果见下节。

当前判定为**尚未全部闭环**。已有生产入口实验通过的链路及其条件列在下表。跨物理主机、部分供应商和完整的 M17 产品验收仍有未完成项。

**实测**表示该行为在前轮隔离环境中复现。**源码**表示现有实现足以定位缺口，尚无独立实验。**待验收**表示缺少对应环境或完整链路证据。编译、握手、校验、出站调用和业务终态分别核定。下表保留审计时的现象，已完成的修复见本节。

- Web 服务入口现已统一提供构建产物，CLI 补齐 factory web。异步 SSE 使用持续连接。OpenBao 可用性检查验证配置的 token。相关回归随本阶段交付。
- MySQL、PostgreSQL 空库由异步生产入口独立完成建表与启动。异步项目接入原子保存系统、默认工位、依赖和厂长轮次。Ingress 拒绝响应保持稳定，Webhook 按持久游标、退避时间、数据库认领和取消状态交付。

## 修复后复验

| 链路 | 结果 | 复验范围 |
| --- | --- | --- |
| DeepSeek Operator 生产凭据到产物 | 通过 | 从 `backend/src/index.ts` 启动生产模式，使用真实 PostgreSQL、发布版官方 ACP 和真实 DeepSeek 上游。通过 HTTP 预先填写项目密钥，常规开单返回 202，Run 完成并封存一项产物。运行时自动关联项目密钥，使用原生启动器。该轮本地 Blob 和 SecretProvider 为明确的部署覆盖项。证据 `deepseek-actual-acp/postgres-remediation-operator.jsonl`。 |
| Registry 组合部署 | 通过 | PostgreSQL 16.16、RustFS 1.0.6 S3、OpenBao 2.7.3 KV/Transit 和 Kiri 同时工作。远程 `epoch init` 和重入恢复成功，Run 固定到同一 Git commit，两次 Gate 沙箱通过，HTTP 下载 200 且字节一致。证据 `execution/postgres-s3-openbao-kiri-remediation.json`。 |
| MySQL 兼容性门与 Linux 直启 | 通过 | MySQL 8.4.13 TLS 空库与同库复跑各通过 54 项检查、52 条业务路径。Linux Bun 1.3.14 在独立空库以生产入口启动，`/healthz` 返回 200。证据 `execution/mysql-platform-comparison.json`。 |
| 固定版本 MySQL 复验 | 通过 | 同一提交 `3ee78e7`、官方 Bun 1.4.5、MySQL 8.4.13 TLS。空库与同库复跑均通过 54 项检查、52 条业务路径，迁移摘要一致，零失败及跳过。证据 `execution/mysql-fresh-3ee78e7-bun145.json`、`execution/mysql-repeat-3ee78e7-bun145.json`。 |
| 新增图与历史索引后的 MySQL 空库 | 通过 | 固定提交 `e2067d1` 在 Bun 1.4.5 和 MySQL 8.4.13 TLS 上从零张表启动。54 项检查、52 条业务路径通过，零失败及跳过。10 个抽查连接均启用 TLS。证据 `execution/mysql-fresh-e2067d1-bun145.json`。 |
| 远程 SQL 状态和指标 | 通过 | PostgreSQL 16.16 和 MySQL 8.4.13 上用只读账号运行 `factory status`、`factory metrics`。两条命令读取远程工厂的租约、治理、费用和告警，费用按来源去重，告警状态退出 1，指标导出退出 0，未创建本地数据库。证据 `execution/postgres-readonly-status.json`、`execution/mysql-readonly-status.json`。 |
| 远程 Registry ChangeSet 推进 | 夹具通过 | PostgreSQL 16.16 和 MySQL 8.4.13 在异步运行表已存在时执行 `draft → verified → shadow → active`，数据库及 Git 活动指针一致。两套独立连接还验证竞争、租约到期接手和阻止旧持有者提交。契约与影子使用非模型夹具。证据 `execution/postgres-stage-lease.json`、`execution/mysql-stage-lease.json`。 |
| Registry 已验收阶段后台推进 | 实测、回归通过 | `factory governance continue` 只推进通过影子的变更、当前金丝雀和未完成观察的活动版本。SQLite 从 CLI 入口和独立数据库连接验证租约互斥、样本不足时等待、推广、Git 引用修复和 SLO 失败回滚。PostgreSQL 与 MySQL 验证推广后数据库与 Git 指针一致。部署提供由管理员在单个 Registry 节点启用的定时器。 [部署说明](../deploy/README.md) · [治理回归](../backend/tests/changesets.test.ts) |
| Registry 自动推进与人工签核 | 定时器夹具、跨库回归通过 | Ubuntu systemd 用户定时器调用真实 CLI，普通复核票生效后人工路由仍等待签核，宿主签核后进入金丝雀。回归验证拒绝终止变更和影子中断恢复。PostgreSQL 和 MySQL 各通过 7 项双连接检查，涵盖决定只写一次、租约冲突和单条审计事件。证据 `execution/registry-supervised-timer-human-signoff.json`、`execution/registry-signoff-postgres.json`、`execution/registry-signoff-mysql.json`。 [部署说明](../deploy/README.md) · [治理回归](../backend/tests/changesets.test.ts) |
| Windows MySQL 生产直启 | 通过 | 同一 MySQL 8.4.13 TLS 端口及独立空库，Bun 1.3.14 在启动时超时，官方 Bun 1.4.5 通过健康检查并正常退出。1.4.5 真生产治理验证覆盖远程 epoch、后台恢复、Gate、封存下载和 ChangeSet 撤回。证据 `execution/mysql-windows-bun-version-comparison.json`、`execution/mysql-governed-upgraded-bun-remediation.json`。 |
| Web 业务流程 | 通过 | 异步真实 Chromium 覆盖生产单元范围和 SSE、失败工位定位、草稿发布与回滚、Bearer 下载、原 TAR 上传、不同目标生产单元以及买方验收。API 回归校验业务包 CAS 字节一致及截断包拒绝。证据 `operator/verify-web-patch-browser.txt`、`operator/verify-web-package-browser.txt`。 |
| `factory web` 独立进程 | 通过 | 复现进程打印监听地址后立即退出，根因为 CLI 仅对 `serve` 保留事件循环。修复后通过实际命令启动同步和异步入口，两者首页、`/healthz` 和画布新版 JS 均返回 200。证据 `operator/web-canvas-final-entry-smoke.json`。 |
| 本地同步画布 | 通过 | Chromium 在本地 SQLite 同步入口发布两版，回滚后恢复首版图并获得独立发布 ID。同步及异步的业务包导出保留生效图，买方从自己的发布记录开始。证据 `operator/verify-web-sync-graph-browser.txt`。 |
| 画布连接编辑 | 浏览器通过 | Chromium 使用双项目普通节点投影拖线并重连端点，拒绝重复连接与环。草稿保存和发布分别提交，读角色无编辑权限且直接写入返回 403。普通业务图按运行单元连边，Registry 端口契约由 Registry 定义。证据 `operator/verify-web-canvas-links-browser.txt`。 [Web 契约](../spec/system/web-app.md) · [授权回归](../backend/tests/web-contract.test.ts) |
| 容器 Foreman 邮箱 | 通过 | Kiri Linux socket 启动固定摘要的离线 Harness 夹具，真实挂载的邮箱完成工位读取、绑定与仓库登记，结果持久化且轮次为 `done/applied`。越权请求被拒绝，响应目录只读。 |
| 运行配置、控制和恢复 | 回归通过 | Run 保存工位、Harness profile、凭据引用和当前修订，过期领取用官方会话 ID 和固定模型继续。无有效恢复游标时保留可诊断失败。两个状态库连接实测撤销旧领取并阻止旧结果写入。补丁与重启仅重派目标工位，反馈决策并发重复仅创建一单。 [执行回归](../backend/tests/async-coordinators.test.ts) · [控制回归](../backend/tests/async-foreman-control.test.ts) |
| 双副本恢复 | 实测、回归通过 | 同机两个隔离容器通过 PostgreSQL 共享运行状态。强制停止 worker A 后，B 读取原 ACP 夹具检查点，执行 `session/load` 并保存唯一一项产物。自然租约实验从停止到终态耗时 907.61 秒。双控制面回归还覆盖在 B 提交 Foreman 答复后，A 挂起的 Registry 工位自动恢复并封存。证据 `operator-replica-recovery/replica-natural-lease-result.json`。 |
| DeepSeek Desktop 严格续接 | 夹具通过 | Desktop 0.2.2-rc.5 声明 `sessionCapabilities.resume`。控制面通过 `session/resume` 恢复精确游标，独立 ACP 进程使用隔离共享状态。首次和续接各发出一条认证请求，均收到结构化记录及成功终态。证据 `deepseek-cli/actual-dsh-resume-verified.json`。 |
| DeepSeek 本地容器会话恢复 | 夹具通过 | 同一 Linux 容器引擎持久化每个 UnitRun 的会话目录。接管时校验数据库认领，旧容器按不可变 ID 清理。官方 `dsh-acp` 0.4.41 在预热镜像和回环模型下，从仍运行的旧容器接管精确游标并完成第二轮，验证旧句柄延迟清理及其他 UnitRun 的隔离。证据 `operator-replica-recovery/deepseek-official-container-loopback-resume.json`。 [镜像部署](../deploy/README.md) |
| DeepSeek 容器恢复的引擎归属 | 官方 ACP 夹具、跨库回归通过 | 官方 `dsh-acp` 0.4.41 在 rootless Podman 和两个 SQLite 连接下续接精确游标。引擎身份不一致时，控制面在访问会话文件前停止。Kiri 本地 Unix socket 验证了无 `machine-id` 时的持久标识。PostgreSQL 和 MySQL 各通过 9 项迁移与认领检查。证据 `operator-replica-recovery/deepseek-official-guarded-checkpoint.json`、`operator-replica-recovery/kiri-checkpoint-identity.json`、`operator-replica-recovery/checkpoint-engine-postgres.json`、`operator-replica-recovery/checkpoint-engine-mysql.json`。 [运行规范](../spec/system/runtimes.md) |
| DeepSeek 私有 Podman 引擎重启 | 官方 ACP 夹具通过 | 停止独立 Podman API 服务并清空其易失 `runroot` 后，保留镜像与引擎身份。新服务进程从加密检查点恢复相同官方会话，封存一项产物。冷镜像第一次执行超时，预热私有引擎中的镜像后通过。宿主内核持续运行，模型上游为回环夹具。证据 `operator-replica-recovery/deepseek-disposable-engine-restart.json`。 |
| DeepSeek 已完成轮次的加密交接 | 官方 ACP、共享存储夹具通过 | 两个独立 rootless Podman 引擎在同一物理主机接管一个等待项目凭据的 Run。源容器确认移除之后，控制面才通过 OpenBao 加密并发布会话到 RustFS，由 PostgreSQL 持久化认领和代次。目标端恢复原会话并封存唯一产物。证据 `operator-replica-recovery/deepseek-two-engine-shared-storage.json`。 [运行规范](../spec/system/runtimes.md) |
| DeepSeek 中断后的轮次补交接 | 官方 ACP 夹具通过 | 源进程已经持久化完整轮次标记，尚未退出容器或发布检查点时中断。接任者通过原 Podman 引擎移除旧容器的不可变 ID，校验会话内容并发布加密检查点，随后续接同一会话并唯一封存产物。证据 `operator-replica-recovery/deepseek-stale-drained-salvage.json`。 [运行契约](../spec/system/runtimes.md) |
| DeepSeek 中断轮次恢复 | 官方 ACP 夹具确认失败边界 | 在第二轮 ACP 已发内容增量时强制终止容器，磁盘保留本轮用户输入，已输出的增量尚未持久化。官方 `session/resume` 与 `session/load` 在各自副本追加 `reason.kind=interrupted` 的结束记录，期间零模型生成请求，也没有第二次 prompt 的终态。生产检查点在加密前拒绝开放轮次与被供应商补写为中断的最后轮次。证据 `operator-replica-recovery/deepseek-incomplete-turn-restore-without-prompt.json`、`operator-replica-recovery/deepseek-interrupted-terminal-guard.ndjson`。 |
| DeepSeek 真实上游跨进程续接 | 通过 | 官方 `dsh-acp` 0.4.41 使用前次 PostgreSQL 生产验收的同一凭据来源和生产启动器。两个本机进程先后完成短轮次，第二次恢复相同会话 ID，并返回只在首轮给出的见证文本。证据 `operator-replica-recovery/deepseek-native-real-provider-resume.json`。 |
| 异步 Service Job 跨尝试防重复提交 | 三库回环供应商通过 | 用真实 Async Runner、`factoryctl service` 和 Gate 复现第 1 次产物被拒后再次提交。修复后第 2 次尝试轮询原任务并封存产物，同一个 Job 只收到一次 POST。提交后模拟失去认领，新接任者持久记录 `outcome_unknown`，旧事件遗留的无回执提交也被拦截，摘要不匹配时拒绝复用。PostgreSQL 16.16 和 MySQL 8.4.13 TLS 各通过 32 项检查，并用独立连接读回操作状态。证据 `execution/service-operation-linux-postgres.json`、`execution/service-operation-linux-mysql.json`。 [Runner 回归](../backend/tests/legacy-runner.test.ts) · [操作契约](../spec/system/gateway.md) |
| 异步 Service Gate 接管 | 三库回环供应商通过 | 在取回后、封存前失去认领，移除原进程的本地产物目录。旧路径以 `HARVEST_EMPTY` 结束。修复后接任者按已保存的任务 ID 取回产物，通过 Gate，在原尝试封存，供应商累计仅收到一次 POST。加入接管场景后，PostgreSQL 与 MySQL 的完整服务实验各通过 37 项。 [Runner 回归](../backend/tests/legacy-runner.test.ts) |
| Service 返回沙箱文件 | 回环供应商及真实 `factoryctl` 通过 | 原版 Async Runner 把 `/workspace` 路径当成 URL，工位以 `SERVICE_FAILED` 结束。修复后原子复制到产物挂载并通过 Gate。回归同时覆盖同主机 URL、上级目录跳转、其他挂载路径以及源和目标目录链接。证据 `execution/service-workspace-file-baseline.log`。 [网关回归](../backend/tests/service-gateway.test.ts) · [文件契约](../spec/system/gateway.md) |
| Service HTTP 重定向 | 双回环端口通过 | 原版仅校验最初的服务地址，后续跳转由 HTTP 客户端自动跟随。修复后四种服务命令逐跳核对协议、主机及端口，跨源目标收到零请求。同源 307 保留 POST 与请求体，303 转为 GET，308 支持相对路径。 [网关回归](../backend/tests/service-gateway.test.ts) |
| Service 工位声明 Agent Operator | 复现静默绕过，已阻止提交 | 正常 Async Runner 在声明 Agent 和工具的工位启动 Agent 零次，直接调用网关并封存供应商产物。修复后同步和异步 Runner 明确报告 `SERVICE_AGENT_OPERATOR_UNAVAILABLE`，供应商收到零次提交。Script 工位仍完成提交和封存。Agent Service 待接入隔离且受认领约束的 MCP 派工。证据 `execution/service-agent-operator-baseline.json`。 [网关回归](../backend/tests/service-gateway.test.ts) |
| 工位邮箱故障传播 | Windows 与 Linux Runner 通过 | 邮箱响应目录不可用时，旧 Runner 挂起直到 Operator 超时。在 Linux 原生文件系统故意破坏响应目录也能复现。修复后结束本轮并回收沙箱，记录 `CTL_UNAVAILABLE`。正常能力请求仍可恢复并封存。证据 `execution/capability-broken-mailbox-head.log`。 [Runner 回归](../backend/tests/legacy-runner.test.ts) |
| 远程目标状态冷迁移预检 | PostgreSQL/MySQL CLI 夹具通过 | 真实 `storage migrate --source … --dry-run` 用 SELECT-only 账号在一致性快照中评估完整暂停历史。未结束目标、待确认恢复、旧提交事件和持久 Service 操作可阻断，缺关键表时拒绝给出可迁移判定。SQLite 备份和迁移复用当前 Service 日志门禁。验证未连接目标库。证据 `execution/objective-remote-preflight-postgres.json`、`execution/objective-remote-preflight-mysql.json`。 [存储契约](../spec/system/backends.md) · [备份回归](../backend/tests/backup.test.ts) |
| 远程目标历史资源核验 | PostgreSQL、RustFS 与 OpenBao 组合通过 | `--source-closure` 从目标版本、周期、Run、Job 和 Bean 引用追踪冻结 Registry、CAS 与 Vault。实际 CLI 使用独立源配置验证 44 个 CAS 对象、一份冻结 Registry 和一个 Vault 引用，缺源读取能力时返回未完整。验证结果只保留密钥引用摘要。证据 `execution/objective-source-closure-postgres-rustfs-openbao.json`。 [存储契约](../spec/system/backends.md) · [资源回归](../backend/tests/objective-source-closure.test.ts) |
| 远程目标恢复代次 | 双库 CLI、授权和派工回归通过 | 原版 PostgreSQL 和 MySQL 跳过待确认代次，且宿主无法确认远程代次。修复后新增授权和恢复先检查当前代次。发现及派工拒绝接收尚未确认的目标，两个操作者竞争确认得到同一持久结果，旧代次被拒绝。证据 `execution/objective-remote-restore-postgres.json`、`execution/objective-remote-restore-mysql.json`。 [授权回归](../backend/tests/objective-authority.test.ts) · [派工回归](../backend/tests/objective-dispatch.test.ts) |
| 远程目标源端释放 | PostgreSQL/MySQL CLI 夹具通过 | 对暂停且已收尾的单一目标，源端事务永久撤销原授权并保存移交回执。真实两库复验同时恢复和释放，只有先取得状态的操作完成。重复相同移交返回原回执，不同移交标识被拒绝，其他目标继续运行。目标数据库仍须独立确认其恢复代次。证据 `execution/objective-source-release-postgres.json`、`execution/objective-source-release-mysql.json`。 [释放回归](../backend/tests/objective-source-release.test.ts) |
| Foreman 作用域历史 | 实测、回归通过 | 异步 Foreman 按时间和 ID 分页，直到获得当前项目、生产单元或全局范围内最近 12 条消息。130 条无关消息的回归覆盖相同时间戳、旧元数据及当前来信去重。PostgreSQL 与 MySQL 用同一索引定义验证对 240 条旧格式消息的分页读取。 [协调器回归](../backend/tests/async-coordinators.test.ts) |
| Foreman 邮箱事务与开单重放 | 回归通过 | 异步邮箱将有效认领、请求摘要、业务写入和成功回执放在同一事务。接管后相同请求返回已保存回执，异参重放被拒绝，失败写入回滚，过期认领失去写入权。旧版本已入库的邮箱开单键可继续返回原 Run。 [HTTP 回归](../backend/tests/async-server.test.ts) |
| Foreman 项目会话恢复 | 官方 ACP 夹具通过 | 官方 `dsh-acp` 0.4.41 使用回环供应商，从实际异步入口和 SQLite 创建项目会话。关闭并重开应用后，原项目续接同一个会话 ID，另一个项目取得独立会话。执行认领固定 profile 和凭据引用，成功答复与下轮游标一起提交。证据 `operator-replica-recovery/foreman-scoped-official-acp.json`。 [协调器回归](../backend/tests/async-coordinators.test.ts) |
| Foreman 发起的 Run 结果回传 | 跨库夹具、回归通过 | 控制面在开单时记录可信来源，终态事件与回传任务一并落库。恢复时按原项目或生产单元交付一次结果，保留原事件序号。PostgreSQL 16.16 和 MySQL 8.4.13 全新库各使用双连接执行 14 项断言，覆盖旧键兼容、并发重放及回传。证据 `operator-replica-recovery/foreman-result-extended-postgres.json`、`operator-replica-recovery/foreman-result-extended-mysql.json`。 [状态库回归](../backend/tests/async-db.test.ts) |
| Registry 工位指标 | 跨库夹具、回归通过 | `factory metrics station` 在同一 SQL 快照读取当前工位版本、终态 Run、Gate 回执和事件水位。PostgreSQL 16.16 与 MySQL 8.4.13 通过真实 CLI 验证成功率、拒绝率及平均费用，覆盖取消、时间窗口和 Gate 拒绝后重试成功。证据 `execution/station-metrics-postgres.json`、`execution/station-metrics-mysql.json`。 [指标回归](../backend/tests/status.test.ts) |
| Run 证据查询 | 跨库夹具、回归通过 | HTTP 和 Foreman 结果邮箱读取授权范围内的 Run、关联 Registry 节点、Job、费用、回执及事件水位。混合项目的回归确认邮箱只读本项目结果。PostgreSQL 和 MySQL 各通过 8 项验证。证据 `execution/run-evidence-postgres.json`、`execution/run-evidence-mysql.json`。 [权限回归](../backend/tests/async-security.test.ts) |
| 工位契约登记与授权 | 跨库夹具、CLI 回归通过 | `factory asset put` 登记不可变工位契约，`factory knowledge authorize` 从当前 Registry 冻结标准。PostgreSQL 与 MySQL 的生产配置各通过 7 项 CLI 验证。Git Registry 回归覆盖样例和 Gate 变更后的失效以及密钥拒绝。目标资产和已授权契约的依赖边一起持久化。证据 `execution/asset-authority-postgres.json`、`execution/asset-authority-mysql.json`。 [资产回归](../backend/tests/objective-authority.test.ts) |
| 目标长期授权 | 跨库夹具、CLI 回归通过 | 宿主授权固定目标版本、契约标准和扩展 Policy，并核对岗位与产线交集。重放、暂停、恢复和撤销均由实际 CLI 读写同一状态库。PostgreSQL 和 MySQL 各通过 13 项验证。证据 `execution/objective-grants-postgres.json`、`execution/objective-grants-mysql.json`。 [回归](../backend/tests/objective-authority.test.ts) |
| 目标只读发现与预算账本 | 跨库夹具、回归通过 | 正常异步恢复泵在到期时只建一个发现周期，保存授权线的运行记录和事件水位，并登记观察资产。双连接预算实验覆盖并发争用、未知费用保留和 UTC 日界。PostgreSQL 与 MySQL 各通过 21 项验证。证据 `execution/objective-discovery-postgres.json`、`execution/objective-discovery-mysql.json`。 [回归](../backend/tests/objective-authority.test.ts) |
| Foreman 离线目标规划 | 跨库夹具、回归通过 | 控制面将观察资产绑定到原周期和收件项。固定离线 Harness 的结构化计划经过认领、授权和当前 Registry 校验，`idle` 与 `blocked` 会持久结案并安排下期。回归覆盖越权引用、旧认领、重复提交、任务物料与已保存答复的恢复。 PostgreSQL 与 MySQL 各通过 30 项常规入口检查。MySQL 夹具后台同时记录一条 Registry 派工状态诊断。证据 `execution/objective-offline-planner-postgres.json`、`execution/objective-offline-planner-mysql.json`。 [回归](../backend/tests/objective-plan.test.ts) |
| Registry 定时 Run 双副本竞争 | MySQL 复现、修复后通过 | 旧代码允许两个副本从同一 `PENDING` 状态推进，其中一个撞上重复迁移，正常 Run 被标为失败。修复后在启动和成功结案各设置一次双连接同步点。实际 MySQL 8.4.13 TLS 上只创建一个 Job，Run 成功且每条状态边只写一次，未出现后台派工报错。证据 `execution/objective-offline-planner-mysql-concurrent-transition.txt`、`execution/objective-offline-planner-mysql-concurrent-transition-fixed.txt`。 [回归](../backend/tests/async-kernel.test.ts) |
| Service 已知任务的读失败 | 本地服务夹具通过 | 取得任务 ID 后，旧 Runner 将一次轮询或取回失败记成提交结果未知并结束。真实服务命令在同一任务 ID 上重试 GET 轮询和取回。503 恢复后 Gate 成功封存，连续失败耗尽上限时保存实际失败原因。两种情形均只有一次提交。 [回归](../backend/tests/legacy-runner.test.ts) · [网关契约](../spec/system/gateway.md) |
| 目标派工与结案 | 跨库夹具、回归通过 | 离线 Foreman 计划和 Worker 信封原子入库。两个异步入口使用隔离 Harness 进程夹具，派工关联唯一 Run，执行实际脚本工位和 Gate，记录 Job 来源。Foreman 选择候选 Job，控制面按已授权的契约和当次封存事实结案，释放预算预留并安排下一周期。PostgreSQL 16.16 和 MySQL 8.4.13 TLS 空库各通过 25 项常规恢复入口检查。回归覆盖旧认领、过期和撤销、缓存与伪造证据、当前尝试失败和结案接管。证据 `execution/objective-offline-work-postgres.json`、`execution/objective-offline-work-mysql.json`。 [入口回归](../backend/tests/objective-worker.test.ts) · [评价回归](../backend/tests/objective-evaluation.test.ts) |
| 目标任务终态回执 | 异步入口、跨库夹具通过 | 成功、失败和取消都关联来源周期、任务及原始 Run 终态事件。回执、派工状态和预算结算同事务提交。竞争写入只保留一条，已结算的旧记录可补齐。PostgreSQL 和 MySQL 各通过 36 项验证，两个实例并发处理并重放三轮后仍仅有一条回执和一次 Foreman 结案。证据 `execution/objective-task-results-postgres.json`、`execution/objective-task-results-mysql.json`。 [派工回归](../backend/tests/objective-dispatch.test.ts) · [入口回归](../backend/tests/objective-worker.test.ts) |
| Kimi Worker 的 MCP 开单 | 官方容器、合成上游夹具通过 | Registry 选择开启 MCP 的 Worker，控制面从正常恢复入口启动官方 Kimi Code 0.28.1 Linux ACP。两次实际 `run_start` 工具调用返回同一 Run ID，数据库仅有一条任务开单绑定，ACP 完成且费用为零。回归拒绝不匹配会话、未授权调用及覆盖固定输入。证据 `execution/kimi-objective-worker-mcp.json`。 [回归](../backend/tests/objective-worker-mcp.test.ts) |
| Kimi Worker 的 MCP 运行状态 | 官方容器、合成上游夹具通过 | 控制面从正常恢复入口启动官方 Kimi Code 0.28.1。真实 `run_get` 读取本轮 Run 的排队状态和事件序号 1，拒绝其他 Run，保留唯一持久开单记录。回归另覆盖终态、跨工具复用授权及重复消耗单次授权。证据 `execution/kimi-objective-worker-run-get.json`。 [回归](../backend/tests/objective-worker-mcp.test.ts) |
| Claude CLI 费用回执 | 跨库夹具、回归通过 | 普通异步 Foreman 和 Operator 从完整的官方 CLI 结构化结果读取显式费用，核对官方会话，并按控制面的调用认领持久化。PostgreSQL 和 MySQL 双连接实验覆盖明确零费用、字段缺失、重复写入、冲突及失效认领。费用来源为 CLI 报告，供应商账单仍待对账。证据 `execution/harness-cost-receipts-postgres.json`、`execution/harness-cost-receipts-mysql.json`。 [协调器回归](../backend/tests/async-coordinators.test.ts) |
| Job 证据资产登记 | 真实 CLI、跨库夹具通过 | 从 Warehouse 输入运行实际工位并通过 Gate，再用 `asset put` 将有效的 Job、封存 Bean 及依赖边原子冻结，`asset show` 读取同一版本。回归覆盖伪造引用、未完成 Job、密钥、缺失 CAS 和并发重放。PostgreSQL 和 MySQL 各通过 25 项检查，涵盖同一资产的并发登记。证据 `execution/job-evidence-assets-postgres.json`、`execution/job-evidence-assets-mysql.json`。 [回归](../backend/tests/job-evidence-assets.test.ts) · [资产契约](../spec/system/assets.md) |
| Bun M17 终态协议见证 | Linux Podman 离线夹具通过 | 真实 CLI 投入原始输入并完成种子 Run。生产异步 HTTP 子进程通过固定离线 Foreman 与 Worker 触发第 2 个 Run。两个 Job 均通过 Gate 并封存。持久任务回执绑定原终态事件序号 15，周期通过授权领域判断并结案。SQLite 一致快照拒绝缺终态证据、伪造事件序号和篡改判定。实测约 138 秒，范围为 `witness_protocol`。证据 `execution/m17-terminal-protocol.json`。 [工具](../tools/m17-witness.ts) · [回归](../backend/tests/m17-witness.test.ts) |
| M17 正式见证资源清单 | 本地 Git 与文件夹具通过 | 固定 Registry commit，核对常驻清单和授权产线实际依赖。C10 单格通过资源解析，四格夹具定位缺少的冻结产品文件。缺资格凭据引用也阻断。本机旧交接清单的 profile 为 `local-test`，正式见证还缺当前常驻清单、资格验真和计量执行。 [资源清单](../tools/m17-live-resources.ts) · [回归](../backend/tests/m17-live-resources.test.ts) |
| 金丝雀选版和开单竞争 | 跨库夹具、回归通过 | 入库事务重检 Registry active、candidate 和金丝雀状态，变化时拒绝新单，已入库的请求重放保留原 epoch。暂存 Ingress 能持久记录冲突。PostgreSQL 和 MySQL 各通过 8 项双连接验证。证据 `execution/registry-run-route-postgres.json`、`execution/registry-run-route-mysql.json`。 [执行回归](../backend/tests/async-kernel.test.ts) |
| 普通业务图物料回放 | 回归通过 | 同步和异步发布基于最近成功 Run 的已封存物料，按候选拓扑核对输入依赖和物料身份。草稿随版本保留各工位结果，未覆盖的工位标记 `not_performed`，未声明的物料变化在发布时拒绝。 [发布回归](../backend/tests/business-graph-shadow.test.ts) |
| 业务图离线 Harness 影子验收 | 夹具通过 | 同步和异步发布以声明的合成输入运行固定镜像，校验输出摘要。当前绑定、修订或样本变更后须重验。Kiri 容器以断网、只读根和非 root 身份运行。PostgreSQL 16.16、MySQL 8.4.13 TLS 空库各通过发布、拒绝直写和历史版本回滚的 9 项 HTTP 验证，生产 Run 和产物计数均为零。证据 `graph-postgres-offline-shadow.json`、`graph-mysql-offline-shadow.json`。 [发布回归](../backend/tests/business-graph-harness-shadow.test.ts) |
| 业务图外部 Harness 影子验收 | 官方容器 TLS 夹具通过 | 异步 HTTP 使用固定 Pi 1.6.0 容器、批准的合成样本、专用凭据及单一 HTTPS 主机代理。实际供应商夹具收到一条模型和认证相符的请求，图发布成功。缺凭据或改写输入时没有供应商请求，生产 Run 和产物为零。证据 `execution/graph-shadow-official-pi.json`、`execution/graph-shadow-tls.json`。 [发布回归](../backend/tests/business-graph-harness-shadow.test.ts) |
| 业务图影子的单次上游限额 | 官方 Pi 容器、合成上游夹具通过 | 保持异步影子 HTTP 和专用 Vault 注入，另行批准 TLS 网关地址和样本摘要。网关至多转发一次，限制输出至 128 tokens，拒绝异模型和重复请求。并发遇到上游失败时也只转发一次。样本成功发布，生产 Run 和产物为零。该限额由隔离网关执行，现有直连 TLS 路径的实际计费仍待验收。证据 `pi-capped-gateway/synthetic-result.json`。 |
| 影子与 KMS 凭据隔离 | 源码定位、授权回归通过 | 同步与异步入口对部署保留的 `vault://shadow/` 和 `vault://kms/` 检查管理员权限。覆盖 OpenBao 等价路径、历史申请及凭据状态操作。隔离 HTTP 影子夹具验证缺部署配置或专用凭据时在启动前拒绝，样本匹配时生成影子证据，生产 Run 和产物为零。证据 `execution/graph-shadow-auth-boundary.json`。 [授权回归](../backend/tests/async-security.test.ts) · [凭据契约](../spec/system/business-authority.md) |
| 业务包和平台迁移 | 回归通过 | 真实 CLI 往返保留缺省 DAG、业务 CAS 和精确 Registry；买方通过本地资源重绑定和 Registry Gate 后准入。恢复入站及交付配置时保持禁用，买方验收完成后启用。失败恢复保留其他状态库已经采用的共享 CAS 对象。 [业务包回归](../backend/tests/business-package.test.ts) · [备份回归](../backend/tests/platform-backup.test.ts) |
| 目标的本地冷恢复 | 实际 CLI、回归通过 | SQLite 冷备份取得写屏障，存在有效执行认领或未对账外部操作时拒绝。已完成的历史和未知费用保留。目标副本以新恢复代次启动，取消未完成的离线 Run 和 Job，原授权处于暂停。测试启动恢复工厂，确认原任务不重派，拒绝错误代次与提前恢复，宿主确认准确代次后可以重新启用原授权。 [备份回归](../backend/tests/backup.test.ts) · [恢复契约](../spec/system/backup.md) |
| 目标状态迁往远程 SQL | PostgreSQL、MySQL 实测通过 | 源 SQLite 使用一致快照。两库在任何目标写入前拒绝活动授权、未结束周期或 Run、待对账外部操作和未确认恢复代次。迁移按外键顺序创建和写入，MySQL 以实际数据类型校验内容摘要。PostgreSQL 16.16 和 MySQL 8.4.13 均从空目标迁移 19 张表，保留暂停目标历史、已确认代次、CAS、Vault 和切换指针。实机资源所有权交接仍待验收。证据 `execution/objective-sqlite-remote-postgres.json`、`execution/objective-sqlite-remote-mysql.json`。 [迁移回归](../backend/tests/storage-providers.test.ts) · [部署契约](../spec/system/backends.md) |
| 买方验收 Run | 真实 Chromium、CLI 夹具通过 | 买方重绑定资源后启动验收 Run。Chromium 覆盖导入、排队、实际 Machine 封存、准入及刷新后的状态。连接在最终确认后开放。CLI 验证同键复用、失败重试与配置变化拒绝，Registry 关闭缓存且 Sink 使用 dry-run。验收 Run 的回调不进入交付。证据 `execution/buyer-fixture-evidence.json`、`execution/buyer-browser-evidence.json`。 [资产规范](../spec/system/assets.md) |
| 文件来源与普通 Operator Gate | 回归通过 | Machine 校验本地来源，Operator 启动边界取得来源的只读挂载及物料授权。声明输出 Gate 的工位执行记录类型、记录引用和实际暂存文件校验。来源测试通过注入 launcher 读取已校验的目录。 [协调器回归](../backend/tests/async-coordinators.test.ts) |
| 其他官方 Harness | 有限实测 | 官方 Kimi 0.28.1、Qwen 0.28.4 与本地模型夹具完成协议和进程复验。DeepSeek Desktop 原生 ACP、headless 与发布版适配器均已复验。供应商账号、角色及部署环境的完整覆盖见下文。 |
| Pi 原生 CLI | 夹具通过 | Pi 0.73.1 和 1.6.0 从异步入口走完 profile 验证、Operator 开单、产物 Gate 和跨进程会话续接。真实 CLI 请求的路径、模型和合成认证均匹配。证据 `pi-official/pi-0.73.1-production-results.json`、`pi-official/pi-1.6.0-production-results.json`。 |
| Pi 容器网关 | 夹具通过 | Linux 本地 Podman 使用 Pi 1.6.0、只读模型配置挂载和真实 egress relay。Web profile 验证成功，Operator Gate 通过并保存产物，两次实际 HTTPS 请求的认证头、路径与模型均匹配夹具。证据 `pi-official/pi-1.6.0-container-egress-results.json`。 |
| Pi 生产凭据到产物 | 通过 | 官方 Pi 1.6.0 从异步生产入口读取项目 Vault 的密钥，向 DashScope OpenAI 兼容端点调用 `qwen-plus`，Run 完成并封存一项产物。证据 `acp-other/pi-dashscope-production.json`。 |
| ZCode 原生 CLI | 夹具通过 | 官方桌面包 4.0.0 内置 CLI 0.18.0。异步生产入口完成 Web 验证、Operator 开单和 Gate 封存，独立 CLI 进程续接同一会话。三次 OpenAI 兼容 HTTP 请求的认证头、路径和模型均匹配，持久会话文件未检出夹具密钥。证据 `acp-other/zcode-0.18.0-production-results.json`。 |
| ZCode 生产凭据到产物 | 通过 | 官方 CLI 0.18.0 通过异步生产入口和项目 Vault 调用 DashScope `qwen-plus`，Run 完成并封存一项产物。证据 `acp-other/zcode-dashscope-production.json`。 |
| Qwen 生产凭据到产物 | 通过 | 原生 Qwen 0.28.4 在 `backend/src/index.ts` 生产模式通过项目密钥接入 DashScope `qwen-plus`，Run 结束并封存一项产物。隔离环境首次认证需要显式 `--auth-type openai`，官方 `result` 已成功时，等待进程退出仍可能触发会话超时。合成供应商另验证 HTTP 路径、模型和注入的认证头。证据 `acp-other/qwen-dashscope-production.json`、`acp-other/qwen-loopback-production.json`。 |
| Kimi 容器的凭据与 ACP 参数 | 夹具通过 | 官方 Kimi 0.28.1 从 Web 验证和 Operator 开单进入 Linux 容器。临时只读 TOML 注入凭据。ACP 根据声明将通用强度映射到 `thinking=on`，保留显式开关。实际 TLS egress relay 上的两次请求均匹配认证、路径及模型。Run 完成，产物关联到 UnitRun，夹具预置文件下载返回 200 且字节一致，临时凭据文件已清理。证据 `execution/kimi-container-production-delivery-final.json`、`execution/kimi-container-config-cleanup.json`。 |

## 生产入口与数据库

| 断点 | 证据 | 观察与影响 | 源码 |
| --- | --- | --- | --- |
| MySQL 空库无法启动异步控制面 | 实测 | MySQL 8.4.13 在有效 TLS 连接下拒绝 `run_nodes.run_id LONGTEXT` 参与主键。单独初始化仓库时，`bean_labels.key LONGTEXT` 同样被拒绝。生产启动在监听 HTTP 前失败。 | [Run DDL](../backend/src/legacy/async-runs.ts#L119) · [仓库 DDL](../backend/src/legacy/async-warehouse.ts#L85) · [启动](../backend/src/async-server.ts#L1318) |
| SQL 兼容性验收掩盖异步冷启动故障 | 源码、实测对照 | 兼容性工具先用同步 Legacy 初始化同一数据库。表已存在时，随后异步 `CREATE TABLE IF NOT EXISTS` 不会执行相同的建表路径。独立兼容性通过与 MySQL 空库启动失败均已观察到。 | [兼容性执行顺序](../tools/sql-compatibility-harness.ts#L584) |
| PostgreSQL 的 Registry 发布状态和运行状态分叉 | 实测 | 真实 PostgreSQL 16.16 可启动并创建业务系统。相同根目录执行 `epoch init` 退出 0，随后提交 Registry Run 返回 400，提示没有已激活 epoch。CLI 用本地 Context，异步执行从当前 StateProvider 读取。 | [治理 CLI](../backend/src/station-cli.ts#L183) · [本地 Context](../backend/src/legacy/context.ts#L25) · [读取 epoch](../backend/src/async-kernel.ts#L156) |
| 生产异步入口不提供 Web 首页 | 实测 | 默认同步入口提供构建后的页面。使用相同构建时，异步模式及实际 PostgreSQL 生产模式访问 `/` 均返回 404。远程生产状态配置要求走异步入口。 | [模式选择](../backend/src/index.ts#L21) · [异步路由](../backend/src/async-server.ts#L1294) · [同步静态服务](../backend/src/server.ts#L1953) |
| 正式 Web 命令和规范不一致 | 源码 | Web 规范仍写 `factory web`，当前 CLI 声明和分发使用 `serve`。按规范命令无法进入页面。 | [Web 规范](../spec/system/web-app.md#L232) · [CLI 帮助](../backend/src/cli.ts#L47) · [服务分发](../backend/src/cli.ts#L248) |
| OpenBao 可用性无法反映应用凭据状态 | 实测 | 真实 OpenBao 可正常完成 KV、Transit 和轮转。凭据不能完成应用读取时，可用性探测仍返回真。该检查依据未认证的 `sys/health`。 | [可用性探测](../backend/src/storage-openbao.ts#L137) |
| 远程部署状态命令读取本地库 | 源码、修复后实测 | `factory status` 和 `factory metrics` 原先仅查本地 SQLite 文件，对远程 SQL 库中的活动租约、治理和费用报告空结果。现按部署配置读远程库，并在只读账号下复验两条命令。 | [状态入口](../backend/src/station-cli.ts) |

## 项目接入、Web 和运行反馈

| 断点 | 证据 | 观察与影响 | 源码 |
| --- | --- | --- | --- |
| 异步项目接入无法自动进入首次开工 | 实测 | 接入返回 201，但仅登记项目和来源。工厂层接入可留下无系统的项目，已有系统的对照中工位和 Foreman inbox 均为零，随后 Run 返回 202 后以零工位失败。提前布置工位可以排队。前端可留空名称，异步接入会拒绝。 | [异步接入](../backend/src/async-server.ts#L873) · [数据库写入](../backend/src/async-db.ts#L651) · [同步对照](../backend/src/server.ts#L1400) |
| Web 画布未实现完整的业务图编辑与发布 | 源码 | 画布支持拖动布局和查看节点，关闭节点连接和边重连。端口编辑、草稿、发布差异、发布历史及回滚没有一条可从画布完成的路径。直接图更新见下节。 | [画布](../frontend/src/App.tsx#L124) · [异步图路由](../backend/src/async-server.ts#L839) |
| 异步图缺少前端要求的节点位置和绑定投影 | 源码 | 异步图节点未完整投影条件等画布字段，也缺少 `position` 和 `operatorBinding`。React Flow 依赖前者，节点详情依赖后者进入正常的绑定编辑。 | [异步图投影](../backend/src/async-server.ts#L553) · [画布节点](../frontend/src/App.tsx#L65) · [绑定表单](../frontend/src/App.tsx#L551) |
| 异步 Foreman 对话不收束 | 实测 | Chromium 收到答复，原消息与回复仍均显示“处理中”。后端增量名和前端订阅不一致，异步完成事件也缺少状态并使用回复消息 ID，前端无法更新原轮次。 | [增量](../backend/src/async-coordinators.ts#L270) · [终态](../backend/src/async-db.ts#L1299) · [前端事件](../frontend/src/App.tsx#L895) |
| 异步 Foreman 失败和取消反馈缺少前端所需字段 | 源码 | 失败事件字段不足，取消接口返回的 envelope 与前端读取的 `foremanTurn` 结构不同。用户取消后，状态不能通过该响应正确合并。 | [失败事件](../backend/src/async-db.ts#L1405) · [取消接口](../backend/src/async-server.ts#L978) · [前端取消](../frontend/src/App.tsx#L1078) |
| 异步 SSE 空闲连接提前结束 | 实测 | 真实 Bun 服务日志报 10 秒请求超时，客户端观察约 11.5 秒结束。同步入口为 SSE 禁用了请求超时。 | [异步监听](../backend/src/async-server.ts#L1318) · [同步监听](../backend/src/server.ts#L2747) |
| 页面不能定位大多数失败工位和原因 | 实测 | 默认 Chromium 页面可开单，已有 Harness 不匹配专用诊断，其他失败主要只显示整单状态、单元数和重试。单元的 `project-source-unavailable`、`predecessor-failed` 只能从 Run 详情 API 取得。 | [运行摘要](../frontend/src/App.tsx#L524) · [运行详情](../backend/src/server.ts#L1287) |
| Web 生产单元切换未贯通读模型与事件筛选 | 源码 | 前端读请求带生产单元或项目范围，多个 Web 聚合入口按授权可见集合返回数据，SSE 客户端也未按所选生产单元限定订阅。事件可能混入当前生产单元的日志或对话展示，切换还可能从首屏游标重播。切换请求完成前可以继续呈现上一生产单元的图及操作区。 | [前端范围](../frontend/src/api.ts#L5) · [SSE 客户端](../frontend/src/api.ts#L159) · [异步 Web 聚合](../backend/src/async-server.ts#L568) · [生产单元切换](../frontend/src/App.tsx#L1032) |
| 异步首屏缺运行改进、修订和控制投影 | 源码 | 前端读取改进、运行时修订和运行控制字段，异步首屏未返回这些集合。排队中的用户原文被投影到待完成的厂长回复字段。 | [异步首屏](../backend/src/async-server.ts#L604) · [前端运行反馈](../frontend/src/App.tsx#L496) · [对话首屏](../frontend/src/App.tsx#L870) |
| Dashboard 统计与服务状态投影不一致 | 源码 | 异步聚合使用小写运行状态，前端读取大写键，活动运行可能显示为零。同步首屏状态主要给出时间，连接和自治状态仍依赖待观测或固定展示。 | [前端统计](../frontend/src/App.tsx#L105) · [异步聚合](../backend/src/async-server.ts#L602) · [同步状态](../backend/src/server.ts#L1881) |
| 异步日志与物料列表无法完整跟进新事件 | 源码 | 异步日志无游标时读取最早 100 条，前端刷新未推进该读取游标。新建物料事件也未触发资产刷新，与已有的产物事件处理不同。 | [日志读取](../backend/src/async-server.ts#L667) · [物料事件](../backend/src/async-db.ts#L703) · [前端刷新](../frontend/src/App.tsx#L980) |
| 受保护部署的文件下载未贯通前端 | 源码 | 异步文件投影未生成 UI 需要的 `download`。同步页面使用原生下载链接，Bearer 由请求辅助函数注入，普通链接不经过该函数。 | [异步资产投影](../backend/src/async-server.ts#L546) · [附件链接](../frontend/src/App.tsx#L784) · [请求认证](../frontend/src/api.ts#L26) |
| 业务包交接缺少完整 Web 工作流 | 源码 | 资产页面没有选包导出、导入预检、冲突处理、资源重绑定及重新准入的连续流程。现有 CLI 的包级断点见下文。 | [资产页面](../frontend/src/App.tsx#L769) · [包 CLI](../backend/src/cli.ts#L205) |

## Registry、工位与无人恢复

| 断点 | 证据 | 观察与影响 | 源码 |
| --- | --- | --- | --- |
| 异步工位调度未执行全局配额 | 实测 | 配置 1 CPU、单工位并发 1 和 Run 上限 1 后，两单同时获准进入沙箱。每个沙箱请求 1 CPU、256 MiB，SQL 认领均按零资源计。 | [认领传参](../backend/src/async-kernel.ts#L447) · [调度认领](../backend/src/legacy/async-scheduler.ts#L122) · [沙箱资源](../backend/src/legacy/station-attempt.ts#L193) |
| 容器运行时恢复后，等待工位无法自行继续 | 实测 | 重开服务并做两轮常规恢复，工位仍为 `waiting_resources`。显式调用 `runtime/ensure-ready` 后才启动一次 Harness 并完成。 | [常规恢复](../backend/src/async-server.ts#L299) · [显式就绪](../backend/src/async-server.ts#L397) · [等待状态](../backend/src/async-coordinators.ts#L423) |
| 普通异步 Operator 重启后丢失原会话 | 实测 | 过期认领可以回收，但同一 Run 的新尝试创建新会话，启动命令没有恢复参数。业务副作用与会话续接的完整语义未见端到端验收。 | [租约回收](../backend/src/async-db.ts#L961) · [会话启动](../backend/src/async-coordinators.ts#L459) |
| Run 未冻结完整工位与 Harness 配置 | 实测 | Run 固化 DAG 边和工位集合，派发时重新读取现行绑定和 profile。停机期间修改模型后，同一 Run 的恢复尝试改用新模型。 | [运行计划](../backend/src/async-db.ts#L829) · [派发配置](../backend/src/async-coordinators.ts#L348) |
| 异步普通 Machine 封存声明，容器 Operator 缺项目来源 | 实测 | 测试已登记真实本地文件夹。Machine 报告完成，来源激活物料文件数为零，Operator 收到目录类型声明，项目文件和物料输入挂载均为空。 | [来源激活](../backend/src/async-coordinators.ts#L127) · [Operator 挂载](../backend/src/async-coordinators.ts#L450) · [来源投影](../backend/src/project-sources.ts#L41) |
| 普通 Operator 缺少与 Registry 工位同类的业务准入 | 源码 | 普通 Operator 以会话成功、记录及引用合格完成。Registry 工位有独立产出 Gate。普通路径缺少同等业务验收，不能仅凭记录存在判断交付质量。 | [普通工位完成](../backend/src/async-coordinators.ts#L529) · [Registry Gate](../backend/src/legacy/async-runner.ts#L412) |

## Harness、ACP 与凭据

| 断点 | 证据 | 观察与影响 | 源码 |
| --- | --- | --- | --- |
| DeepSeek Desktop CLI 发现与启动参数不匹配 | 实测 | 官方 `dsh` 0.2.2-rc.5 的 `--profile acp` 完成握手及建会话。项目发现列表缺少该入口。原生 headless 拒绝通用 CLI 分支生成的 `--output-format stream-json`。 | [定义与发现](../backend/src/harness.ts#L107) · [CLI 参数](../backend/src/harness.ts#L176) |
| 异步本机 ACP 判定与 Web 验证不同 | 实测 | 真实 `dsh-acp` 或 Kimi 在 PATH 时，常规异步运行仍可报 ACP unavailable。异步路径只看注入启动器、镜像或显式开关。验证和同步执行还查宿主可执行文件。 | [异步选择](../backend/src/async-coordinators.ts#L159) · [验证选择](../backend/src/harness-verification.ts#L34) · [同步选择](../backend/src/foreman.ts#L166) |
| 原生 DeepSeek ACP 模型短名不能解析 | 实测 | 原生入口返回 JSON 元组模型 ID，短名 `deepseek-v4-flash` 被拒，精确元组推进到 prompt。发布版 `dsh-acp` 则使用带 `::` 的模型 ID。 | [模型匹配](../backend/src/acp.ts#L121) |
| DeepSeek 异步 Operator 默认思考强度不兼容 | 实测 | 真发布版适配器拒绝默认 `medium`，在 prompt 前失败。显式 `high` 可完成同类会话。 | [默认参数](../backend/src/async-coordinators.ts#L469) · [能力校验](../backend/src/acp.ts#L260) |
| DeepSeek 冷启动验证窗口不足 | 实测 | 发布版适配器首次解包约 98 秒，Web 验证默认 45 秒。预热后的同一适配器完成验证。 | [验证计时](../backend/src/harness-verification.ts#L65) |
| Kimi 运行时读取不到原生生成配置中的 AK | 实测 | Kimi 0.28.1 上，部署 AK 已选中，生成的 `api_key_env` 让 `session/new` 返回 Authentication required，本地 provider 收到零请求。同一隔离配置只改用 `api_key` 后可建立会话。 | [Kimi 配置生成](../backend/src/harness.ts#L617) |
| ACP 标准文本回复未进入 Operator 产物通道 | 实测 | 真 DeepSeek 与真 Qwen ACP 都将 JSONL 放在标准 `agent_message_chunk`。项目仅解成文本。真实 DeepSeek 上游返回 200 后，Operator 仍以无记录失败。私有顶层 `mao.record` 的受控对照可封存。文本形式的资源请求和信号受同一事件分流约束。 | [ACP 事件解码](../backend/src/acp.ts#L162) · [Operator 记录和终态](../backend/src/async-coordinators.ts#L491) |
| 异步 Operator 可以忽略显式模型绑定 | 实测 | 仅广告旧 `models` 字段的 ACP 替身在默认模型完成运行。异步调用漏传强制模型选择，通用客户端仅从支持的配置选项读取并切换模型。 | [协商](../backend/src/acp.ts#L240) · [异步请求](../backend/src/async-coordinators.ts#L461) · [同步请求](../backend/src/operator.ts#L324) |
| ACP 上游错误在业务终态中丢失诊断细节 | 实测 | 实际 DeepSeek 401 和建会话错误可退化为普通失败或 JSON-RPC `-32000`。受控拒绝场景的 `refusal` 也仅保留通用业务失败原因。 | [协议错误](../backend/src/acp.ts#L181) · [停止原因](../backend/src/acp.ts#L375) · [业务失败](../backend/src/async-coordinators.ts#L529) |
| Foreman 不自动采用标准宿主 AK 变量 | 实测 | 机器有 `DEEPSEEK_API_KEY` 时，生产子进程不自动继承，需要部署映射或 profile Vault。映射后，机器环境凭据确实到达请求头但收到 401。另一本机已保存凭据通过同一路径返回 200，并在实际 PostgreSQL 生产入口完成 Talk。401 是凭据现场证据。 | [厂长凭据解析](../backend/src/foreman-credentials.ts#L50) · [子进程环境](../backend/src/harness.ts#L422) |
| Operator 已保存的项目 AK 无法为新单完成模型启动 | 实测、源码 | 真 DeepSeek 新单未收到已保存 AK，在建会话时失败。测试将 AK 关联当前 UnitRun 后，恢复时出站头匹配且上游返回 200。同步和异步源码都按当前关联加载资源。新单不会继承另一 UnitRun 的关联。 | [异步加载](../backend/src/async-coordinators.ts#L437) · [资源关联](../backend/src/async-db.ts#L1056) · [同步加载](../backend/src/operator.ts#L319) · [同步关联查询](../backend/src/db.ts#L1747) |
| Operator profile 和验证状态无法证明生产凭据可用 | 实测 | profile 显示已配密钥，受控 Web 验证可以返回 verified，实际子进程却无模型 AK。验证借用只为 Foreman 解析凭据的函数，独立工具也有继承 shell 环境的分支。 | [验证凭据](../backend/src/harness-verification.ts#L23) · [角色限制](../backend/src/foreman-credentials.ts#L50) · [独立探针](../tools/verify-official-harness.ts#L90) |
| Qwen、Pi 和 ZCode 的 profile Base URL 缺少专用映射 | 源码、Qwen 实测 | Qwen 0.28.4 使用显式注入地址和合成 AK，真 CLI 可交付记录，真 ACP 可完成本地 prompt。Web profile 地址当前未因选择这些 Harness 自动翻译到对应进程变量。 | [路由环境变量](../backend/src/harness.ts#L155) |
| Pi CLI 在模型请求前退出 | 实测 | 官方 0.73.1 拒绝旧 argv 的 `--`。移除分隔符后，任意自定义网关模型仍需 Pi 模型配置。修复后的原生 CLI 使用私有模型配置和环境凭据，官方 0.73.1 与 1.6.0 完成真实进程对照。 | [CLI 参数与启动配置](../backend/src/harness.ts) |

## Foreman 自治和结构变更

| 断点 | 证据 | 观察与影响 | 源码 |
| --- | --- | --- | --- |
| 异步 Foreman 邮箱无法完成正常项目维护 | 实测 | HTTP 路由已有工位和改进记录，邮箱读取返回零项。邮箱只解包数组，异步路由返回 `{items}`。登记项目缺少回调，绑定 Harness 返回 404。 | [邮箱命令](../backend/src/foreman-mailbox.ts#L128) · [异步邮箱构造](../backend/src/async-coordinators.ts#L233) · [异步工位路由](../backend/src/async-server.ts#L798) |
| 反馈决策 `new_run` 不创建目标运行 | 实测 | PATCH 返回 200 并保存决策，`targetRunId` 为空，运行总数不变。 | [改进接口](../backend/src/async-server.ts#L1011) · [改进持久化](../backend/src/async-db.ts#L1505) |
| 异步热补丁与重启的 `applied` 状态没有执行效果 | 实测 | 补丁应用后修订保持 `draft`。重启应用后 UnitRun 保持原运行状态及会话。 | [应用接口](../backend/src/async-server.ts#L1036) · [应用写入](../backend/src/async-db.ts#L1545) |
| 业务 DAG 更新未进入 ChangeSet 治理 | 实测 | 环图会被拒绝，已有 Run 保留旧边。合法更新直接改当前图，新 Run 立即使用该图。Registry 本地 GoldenSet、影子验证、审批和回滚有独立正例，业务图入口没有经过它们。 | [业务图写入](../backend/src/async-server.ts#L839) · [冻结边](../backend/src/async-db.ts#L834) · [Registry 验证](../backend/tests/changesets.test.ts#L240) |
| 远程 ChangeSet 阶段锁依赖本机 PID | 源码、修复后实测 | 原锁用本地进程检查判断持有者，远程 SQL 适配器的变更行数还使旧锁无法重领。切换为数据库租约和提交围栏。MySQL 阶段事务中的建表被移出事务，避免隐式提交破坏围栏。 | [阶段租约](../backend/src/legacy/change-stage-lease.ts) · [回归](../backend/tests/changesets.test.ts) |

## Ingress、Webhook 和外部交付

| 断点 | 证据 | 观察与影响 | 源码 |
| --- | --- | --- | --- |
| 无效 Ingress 重发变成成功响应 | 实测 | 同键同内容的无效 JSON 首次 422，重发 200 且 `accepted: true`。有效请求并发去重和暂存恢复已有正例。 | [重复响应](../backend/src/ingress.ts#L220) |
| 已提交事件可能在重启后永久漏投 | 修复后回归通过 | 交付游标只在所有订阅完成持久入队后推进。模拟入队数据库故障时游标停在事件之前，重启管理器重放事件并只建立一条投递记录。 | [回归](../backend/tests/delivery-webhooks.test.ts) · [交付游标](../backend/src/delivery-webhooks.ts#L298) |
| 退避中的 Webhook 重启后可能不再执行 | 修复后回归通过 | `listRecoverableDeliveries` 按持久 `next_attempt_at` 过滤，重启保留退避时间。时钟到期后管理器自动认领并执行下一次发送。 | [回归](../backend/tests/delivery-webhooks.test.ts) · [恢复筛选](../backend/src/async-db.ts#L2782) |
| HTTP 失败重复计算尝试次数 | 修复后回归通过 | 每次数据库条件认领原子递增 `attempts`，重启接管或失败结算不重复递增。两次上限实验记录 1、2 次尝试。 | [回归](../backend/tests/delivery-webhooks.test.ts) · [认领](../backend/src/async-db.ts#L2816) |
| 迟到的回执覆盖取消终态 | 修复后回归通过 | 取消清除 claim token，迟到响应结算带旧 token，条件更新为零，`cancelled` 保持终态。共享数据库双管理器回归通过。 | [回归](../backend/tests/delivery-webhooks.test.ts) · [结算围栏](../backend/src/async-db.ts#L2827) |
| Run 完成交付回调遗漏产物引用 | 修复后回归通过 | 完成事件缺少完整输出时，管理器读取所有 UnitRun 的封存记录并补齐 artifact、material、file 和 lineage 引用。 | [回归](../backend/tests/delivery-webhooks.test.ts) · [引用补齐](../backend/src/delivery-webhooks.ts#L217) |
| 多实例投递缺少数据库层条件认领 | 修复后回归通过 | 多管理器共享数据库时只有一方取得 `delivering` 条件认领，另一方无法发送或覆盖结算。 | [回归](../backend/tests/delivery-webhooks.test.ts) · [条件认领](../backend/src/async-db.ts#L2816) |

## 业务包、迁移与备份

| 断点 | 证据 | 观察与影响 | 源码 |
| --- | --- | --- | --- |
| 异步业务包正常导出失败 | 当前 HEAD 已闭环 | 旧审计曾在异步包导出遇到 `undefined` 序列化失败。当前异步 CLI 往返、CAS 文件校验、默认调度图、Registry 路径脱钩、买方验收和回滚均通过，未复现该故障。 | [业务包回归](../backend/tests/business-package.test.ts) · [异步移植回归](../backend/tests/async-portability.test.ts) |
| 缺省 DAG 在业务包往返中变成显式空图 | 实测 | 源端无显式图时能调度已有工位。通过 JSON 导出及底层写包器完成打包后，买方仍有工位记录，但新 Run 以零工位失败。平台备份也继承该路径。 | [缺省图导出](../backend/src/async-portability.ts#L96) · [导入投影](../backend/src/async-portability.ts#L178) · [排产选择](../backend/src/async-db.ts#L834) |
| 买方重绑定和重新准入缺少完成路径 | 源码、实测 | 包的校验和安装可成功，返回的 `acceptance` 为 `not_run`。缺少买方端把资源绑定、Gate 实跑和投产状态串成一个工作流的证据。 | [校验返回](../backend/src/cli.ts#L213) · [安装返回](../backend/src/cli.ts#L598) · [资产规范](../spec/system/assets.md#L414) |
| 平台备份未恢复接入和交付配置 | 实测 | 备份验证及两套业务安装均成功，但源端各一个 Ingress 路由和 Delivery 订阅，恢复后各为零。此处为平台迁移包路径。 | [备份导出内容](../backend/src/platform-backup.ts#L124) · [恢复](../backend/src/platform-backup.ts#L157) |
| 平台备份后的 Registry 仍依赖卖方绝对路径 | 实测 | 有效显式图的源 Run 可排队。恢复时没有安装独立 Registry，目标仍持有源环境路径。源 Registry 离线后买方 Run 返回 400。 | [备份内容](../backend/src/platform-backup.ts#L124) · [元数据恢复](../backend/src/async-portability.ts#L178) · [Registry 选择](../backend/src/business-kernel-bridge.ts#L32) |
| 并发恢复的一次回滚会破坏已提交的 CAS 引用 | 实测 | 两次恢复共享 BlobProvider。B 已提交且产物能读到文件，先写 Blob 的 A 回滚后删除了 B 正在引用的对象。单次恢复失败能正确回滚的对照通过。 | [回滚清理](../backend/src/platform-backup.ts#L183) |

## 尚缺的验收证据

- **生产故障与业务时长。** 同机双副本自然到期及 DeepSeek 两个引擎间的已完成轮次交接已通过夹具验收。已记录完整轮次但尚未发布的状态可从仍可达的原引擎补交接。首轮缺少完整轮次标记、原引擎不可达且无已发布检查点时保留诊断终态。六个现有 SSH 别名在同一端点收到连接拒绝。跨物理主机、宿主完整重启、真实上游长任务、恢复容量及 SLO 仍待验收。 [部署说明](../deploy/README.md) · [容器验收契约](../spec/system/testing.md)
- **Foreman 恢复边界。** 异步入口保存全局、生产单元及项目各自的原生会话游标。临时配置的 Kimi 和容器轮次使用同范围持久历史恢复。异步邮箱写操作持久化事务回执，同步入口继续支持 `business.run` 重放。Registry 按精确 inbox 接管，资源修复结果由重派后的业务检查判定。 [Foreman 协调器](../backend/src/async-coordinators.ts) · [邮箱](../backend/src/foreman-mailbox.ts)
- **供应商与角色覆盖。** DeepSeek 官方服务通过 Foreman 和 Operator 两条实测，Qwen、Pi 和 ZCode 通过 DashScope Operator 实测。Kimi 的真实二进制通过本地供应商夹具。当前 Kimi 原生配置指向官方端点，API key 字段均为空，相关环境中没有找到现有引用，真实 Kimi 上游仍待验收。Pi 自定义 Base URL 容器已验证同一 Linux 主机的只读挂载和 HTTPS egress。ZCode 容器路径取决于部署方提供的 Registry 运行时。机器环境中曾映射的另一枚 DeepSeek AK 已实测获得上游 401。 [Harness 声明](../backend/src/harness.ts) · [凭据解析](../backend/src/foreman-credentials.ts)
- **治理范围。** 普通图支持物料路由回放、离线 Harness 和异步受控外部影子。固定官方容器通过隔离 TLS 测试。真实计费供应商的影子运行仍待验收。Registry ChangeSet 继续负责 Registry 文件的 GoldenSet、影子执行和签核。 [普通图发布回归](../backend/tests/business-graph-harness-shadow.test.ts) · [Registry ChangeSet 回归](../backend/tests/changesets.test.ts)
- **付费目标。** 受控 TLS 代理只核对连接目标。一条获准隧道可承载两条应用层请求，已用合成 HTTPS 服务复现。付费目标需要在每次转发前绑定有效认领、固定模型、唯一请求和费用上界，并在归属明确后结算。证据 `execution/objective-paid-boundary-tunnel.json`。 [目标预算契约](../spec/system/continuity.md)
- **Registry 独立复核。** 官方 DeepSeek ACP 0.4.41 在 Linux 容器中成功创建会话，Node fetch 未启用环境代理时中继和供应商夹具均收到零请求。托管出网路径设置 `NODE_USE_ENV_PROXY=1` 后，同一官方镜像经真实 HTTPS 中继到达夹具，按预期发送认证请求并返回 `end_turn`。真实 Desktop 绑定通过 `review-once` 注入后，复核已收到 ACP 内容增量，50 秒内尚无 `end_turn`，数据库记录 `session_timeout` 和零票。将夹具结束帧延迟 22 秒时，15 秒配置写入零票，50 秒配置写入一票。供应商 HTTP 状态、计费及独立生产账户的完整投票仍待验收。证据 `execution/deepseek-review-node-proxy-diagnostic.json`、`execution/deepseek-review-managed-proxy-live-confirmation.json`、`execution/deepseek-review-delayed-terminal-fixture.ndjson`。 [复核入口](../backend/src/changeset-cli.ts) · [运行契约](../spec/system/supervisor.md)
- **M17 历史门。** 活动 Bun 路径已接入 Foreman 来源与回传、Run 证据、工位契约、Job 证据资产、长期授权、发现、预算和离线 `work` 周期。离线范围包括受限的任务派发、Run 和 Job 来源、已授权领域断言、结案、本地 SQLite 冷恢复、暂停历史迁往远程 SQL 及协议见证。通用常驻 Agent MCP、其他资产类型的准入与晋升、服务工位和付费执行的来源与供应商费用约束、远程库之间的目标冷迁移及真实产品见证执行仍待实现。C10 和四格真实产品见证待验收。 [验收入口](../tools/harness.ts) · [M17 任务](tasks/M17-08.md) · [历史见证](journal/2026-11-24-m17-replay.md)

## 原始证据索引

以下文件名位于本机审计归档。原始 JSON 记录测试入口、观测和源码基线，配套脚本可用于重跑。

- `闭环实证审计.md`、`snapshot-comparison.json`、`verify-bun.log`。覆盖主分支对照、42 项前轮判定和标准验收。
- `mysql-production-results.json`、`postgres-production-results.json`、`openbao-results.json`、`operator/README.md`、`execution/README.md`。覆盖真实数据库、Vault 服务、HTTP、Chromium、调度和 Kiri。
- `Harness生产注入与ACP复现.md`、`deepseek-actual-acp/postgres-entry-results.jsonl`、`deepseek-actual-acp/production-operator-results.jsonl`、`deepseek-cli/README.md`、`acp-other/README.md`、`acp-other/kimi-provider-config-results.jsonl`、`harness-credential-results.json`。覆盖真实进程、官方调用和凭据对照。
- `ingress-delivery-results.json`、`governance-results.json`、`governance-restore-atomicity.json`。覆盖回调故障、Foreman 治理、业务包和并发恢复。
