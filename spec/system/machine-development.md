# Machine 源码、私有修订与共享发布

## 1. 目的与范围

每个 Machine 通过独立 Git 仓库和 CAS 管理源码，厂长维护共享代码、权限与发布。开发型 Operator 可以在授权范围内修改源码、申请变更和试用自己的私有修订。浏览器 Machine 有独立的流程版本机制。

## 2. 依赖

- 实现：`backend/src/machine-development.ts#MachineDevelopment`
- 实现：`backend/src/resource-tree.ts#writeResourceTree`
- 实现：`backend/src/resource-tree.ts#directoryPatch`
- 实现：`backend/src/resource-tree.ts#patchResourceTree`
- 实现：`backend/src/resource-tree.ts#readResourceTree`
- 实现：`backend/src/resource-tree.ts#gitlinkBytes`
- 实现：`backend/src/resource-tree.ts#resourceTreeObjects`
- 实现：`backend/src/authored-machine.ts#AuthoredMachineRuntime`
- 实现：`backend/src/machine-local.ts#prepareLocalMachine`
- 实现：`backend/src/machine-web-local.ts#startLocalWebMachine`
- 实现：`backend/runtime/local-supervision.ts#startOwnedLocal`
- 实现：`backend/src/machine-web-instance.ts#startMachineWebInstance`
- 实现：`backend/src/machine-web-ownership.ts#reapWebInstances`
- 实现：`backend/src/machine-web-platform.ts#MachineWebPlatform`
- 实现：`backend/src/machine-web-policy.ts#webLifecycle`
- 实现：`backend/src/machine-development-types.ts#webProbePath`
- 实现：`backend/src/machine-lifecycle.ts#compileResidentPolicy`
- 实现：`backend/src/machine-lifecycle-contract.ts#createConfigurationTask`
- 实现：`backend/src/machine-lifecycle-contract.ts#transitionConfigurationTask`
- 实现：`backend/src/machine-lifecycle-contract.ts#configurationTaskRef`
- 实现：`backend/src/machine-lifecycle-contract.ts#createMachineRuntimeLifecycle`
- 实现：`backend/src/machine-lifecycle-contract.ts#transitionMachineRuntimeLifecycle`
- 实现：`backend/src/machine-lifecycle-contract.ts#machineRuntimeReadyForUse`
- 实现：`backend/src/machine-development.ts#execute`
- 实现：`backend/src/machine-development-types.ts#MachineDevelopmentState`
- 实现：`backend/src/machine-git-local.ts#LocalMachineGit`
- 实现：`backend/src/machine-git-store.ts#MachineRevisionStore`
- 实现：`backend/src/machine-git-store.ts#machineRevisionObjects`
- 实现：`backend/src/machine-git.ts#MachineGit`
- 实现：`backend/src/git-gateway.ts#createGitGateway`
- 实现：`backend/src/management-plane.ts#gitRequestPath`
- 实现：`backend/src/git-history.ts#importGitHistory`
- 实现：`backend/src/git-history.ts#exportGitHistory`
- 实现：`backend/src/management-resources.ts#openWorkspace`
- 实现：`backend/src/git-projection.ts#GitProjection`
- 实现：`backend/src/git-connections.ts#GitConnections`
- 实现：`backend/src/git-references.ts#gitReference`
- 实现：`backend/src/git-lfs.ts#parseGitLfsPointer`
- 实现：`backend/src/git-lfs.ts#gitLfsOrigins`
- 实现：`backend/src/git-lfs.ts#resolveGitLfs`
- 实现：`backend/src/management-retention.ts#collectManagementRoots`
- 实现：`backend/src/git-authorization.ts#GitAuthorization`
- 实现：`backend/src/git-promotion.ts#promoteGitCandidate`
- 实现：`backend/src/git-delivery.ts#deliverGitPush`
- 实现：`backend/src/host-git.ts#approvedGit`
- 实现：`backend/src/host-git-deploy.ts#deployIdentity`
- 实现：`backend/src/host-git-deploy.ts#deployGitEnv`
- 实现：`backend/src/owner-resources.ts#OwnerResources`
- 实现：`backend/src/host-git-protocol.ts#liveGitConnection`
- 实现：`backend/src/git-host-transfer.ts#transferGit`
- 实现：`backend/src/git-host-transfer.ts#verifyGitBinding`
- 实现：`backend/src/host-git-pack.ts#hostTransfer`
- 实现：`backend/src/foreman-arbitration.ts#arbitrationMailbox`
- 实现：`backend/src/management-resources.ts#ResourceManager`
- 实现：`backend/src/authored-project-source.ts#readWorkspaceFiles`
- 实现：`backend/src/management-capabilities.ts#managementCapabilities`
- 实现：`backend/src/machine-git-pack.ts#readGitBundle`
- 实现：`backend/src/machine-development-types.ts#parseMachineScope`
- 实现：`backend/src/machine-development-types.ts#machinePathOwner`
- 实现：`backend/src/machine-development-types.ts#privateMachineTrial`
- 实现：`backend/src/authored-machine-state.ts#syncAuthoredMachineState`
- 实现：`backend/src/authored-machine-state.ts#asyncAuthoredMachineState`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/machine-development-archive.ts#restoreMachineDevelopmentArchive`
- 实现：`backend/src/archive-linked-git.ts#rewriteLinkedGitBundle`
- 实现：`backend/src/archive-workflow.ts#prepareArchiveDocument`

## 3. 接口

厂长使用 `machine.instance.inspect` 查看已批准 Web Machine 的发布版本、控制代次、期望状态、观测状态、实例标识、运行后端和策略摘要。运行中还返回由 `machineId → releaseId → instanceId → generation` 计算的 `instanceRef`，用于把桌面、应用 MCP、工具调用和运行回执绑定到同一实例代次，不能用进程名、端口或裸 `instanceId` 代替。操作 `machine.instance.stop`、`machine.instance.start`、`machine.instance.restart` 都需要 `requestId` 和读取到的 `expectedGeneration`，由现有业务与项目权限、管理写入权和状态版本检查共同约束。

Web Machine 的厂长使用 `machine.policy.validate` 读取基线和候选检查图。`simulate` 只求值一个 `frame{stage,outcome}`，`diff` 返回当前版、候选版和差异。`draft` 绑定提交、作者、当前审批和活动版本。`publish` 核对提交和摘要后按普通发布流程启动候选。`explain` 读取已发布策略的有效图和决策。`rollback` 同时恢复原代码和策略。以上操作使用 `machine.policy.` 前缀，受业务、项目和厂长回合约束。

厂长使用受信邮箱，开发型 Operator 通过 `machine.mjs` 和 `MAO_MACHINE_WORKSPACE` 工作。操作使用 `machine.dev.` 前缀，按 `systemId` 和目标 `machineId` 定位。

配置监管使用 `machine.lifecycle.inspect`、`machine.lifecycle.create` 和 `machine.lifecycle.transition`。创建任务时明确 `taskId`、`mode=default|custom`、领取截止时间、进展截止时间和总截止时间。任务负责人从当前 Operator 或 Foreman 身份派生，不能在请求中伪造。`handoff` 只能把责任交给同一业务上下文的 Foreman。`approve` 固定 `revision`，`publish` 固定 `releaseId`。任务引用由 Machine 和任务编号计算，交接 epoch 用于事件 fencing，退役任务进入历史清单。存在配置任务的 Machine 只有在任务为 `published`、修订匹配待发布提交且发布编号未被占用时才能上线。发布版本会携带同一 `configurationTaskRef`，实例检查结果和后续运行回执应沿用该引用。

Web、桌面、Inside、应用 MCP、本机原生应用和其他本机 Machine 能力共用运行时生命周期合同。每个能力记录 `kind`、责任人、generation、配置引用、可选 release 和证据。启动、就绪、降级、阻塞、停止、退役和责任交接都必须核对当前 generation、责任人和截止时间。存在活动 `configurationTask` 时，`machine.runtime.create` 在省略 `configurationRef` 时自动绑定该任务的 `configurationTaskRef`，显式提供的摘要必须一致。`ready` 只在配置引用经过摘要校验且不改变已有摘要时成立，旧 generation 不能恢复或写入新实例。

Inside 和应用 MCP 通过统一的 capability runtime acquire 入口取得这条生命周期。历史 Machine 若没有 `machine_development` 记录，只有在业务单元仍带可信 `authoredMachineDefinition` 时才允许显式迁移。acquire 会先建立 `starting` 记录，适配器完成 Catalog 或应用连接后调用 `ready`，并把本次 Inside/MCP binding revision 作为 `configurationRef` 固定下来。包含应用绑定的 Catalog 使用 `kind=application_mcp`，纯 Inside Catalog 使用 `kind=inside`。失败和关闭调用 `stop` 并最终写入 `stopped`。同一 Machine 的活动 generation 只能绑定一个 capability kind，`inside`、`application_mcp` 等能力不能借用另一个 kind 的记录。一个任务可以在已就绪的 `inside` 或 `application_mcp` generation 上调用 authored 本机入口，本机调用只取得非拥有型 lease，不能提前停止能力运行时。并发恢复时旧 lease 的 `ready` 和 `stop` 都必须经过 generation fencing，不能改变替代运行时。

| 操作 | 参数或结果 |
|---|---|
| `list`、`status` | 列出可见应用，查看申请、批准、发布历史和错误 |
| `create`、`invite` | 提供 `name` 和可选 `projectId`，厂长可接管已固定源码的 Bun Machine 或通过 `operatorId` 邀请开发者 |
| `checkout`、`commit` | 选择分支或提交 `ref` 和相对 `workspaceDir`，可用 `paths` 指定文件或子目录数组。提交时提供 `branch`、`expectedHead`、`message`，可用 `changedPaths` 精确列出新增与修改的文件，删除文件须列入 `deletedPaths` 数组 |
| `branch`、`history`、`diff` | 按 `branch` 和 `from` 建分支，按 `ref` 查历史，以 `from` 和 `to` 比较差异 |
| `request`、`decide` | 请求含 `scope`、`reason`。厂长按 `requestId` 批准、拒绝或撤销范围，按 `codeRequestId` 批准或拒绝代码，记录原因 |
| `publish`、`rollback` | 厂长指定 `commit` 发布，默认 `main`，按 `releaseId` 回滚 |
| `machine.lifecycle.inspect` | 返回当前配置任务、稳定 `ref` 和已退役任务历史 |
| `machine.lifecycle.create`、`machine.lifecycle.transition` | 创建或推进 `default/custom` 配置任务。事件包括 `start`、`begin_testing`、`approve`、`publish`、`fail`、`reconfigure`、`retire` 和 `handoff` |
| `machine.runtime.inspect`、`machine.runtime.create`、`machine.runtime.transition` | 管理所有 Machine capability kind 的统一运行生命周期、generation、配置引用、责任交接和历史记录 |

Git 网关单独提供 `/git/<repo>.git` 和管理员接口 `/api/v1/git/`。管理请求使用 JSON，写请求须带 `requestId`、`repoId`。GET `repositories` 查询可用性和公开授权元数据。POST `repositories` 创建隔离仓库，`tokens` 签发限时读令牌，明确指定 `write=true` 才允许写。POST `revoke` 按 `tokenId` 撤销。Git 客户端使用独立 Basic 密码令牌或 Bearer 令牌。

- `export` 指定 `resourceId`、`revisionId`、`branch` 和 `expectedOid`，空分支指定 null。默认复用目标仓库中已验证的原始提交或父链，缺少父链时只导出所选修订的文件快照。只有管理员明确指定 `includeHistory: true` 才能发布尚未映射的祖先。未正式提交的父修订还须逐项列入 `approvedAncestors`，不能仅凭当前草稿指针判断其历史可见性。跨仓传递仅打包所选对象的可达祖先，按顺序复核父边，保留签名原文，不复制其他引用。原生修订按有序父列表生成确定性 Git 对象。新导出须核验预期引用和快进关系，同一请求重放先核对原有回执。
- `import` 指定 `resourceId`、`branch` 和 `expectedOid`。按拓扑顺序读取可达提交，使用第一父提交计算文件增量，同时保留原始顺序的全部父边。每个提交有独立修订号，同一棵树可复用，原始对象、签名和标签由隔离仓库的 Git 包保留。先准备文件 CAS，再在同一事务校验分支、登记修订、映射、工作区和唯一草稿。草稿保留共享基线且不推进发布。重复导入同一仓库、资源和对象时复用工作区。请求重放先核对已提交结果，新请求须重新核对当前分支。历史中存在无法物化的特殊模式或符号链接时停止转换。LFS 指针保留原始字节，子模块以带提交号的 `gitlink` 叶保存，导出时重新生成 `160000` 引用。父树与分享包不展开外部数据。Machine 送审拒绝未展开的子模块。详见[用户指南](../../docs/zh-CN/git-history.md)。
- `promote` 仅处理 `machine:<machineId>` 的已映射修订，管理员指定 `systemId`、`machineId`、`branch`、`expectedOid`、`revisionId`、`expectedHead`。远端追踪分支在导入和送审时均指定 `tracking=true`。比较完整目录索引，仅加载变更正文及运行清单，显式计算删项、内容与执行权限变化。重新生成的完整树摘要必须和导入修订一致，事务内复核映射、Git 引用与共享基线后登记待审代码申请。只在厂长通过 `machine.dev.decide` 批准后快进共享分支。外部入口审批和显式发布保持独立。
- `connect` 使用 `url`、`account`、`login`、`ttlSeconds`、`write`、`autoFetchMinutes` 及按需的 `token`。支持 HTTPS 的 `public`、`token`、`manager` 和 SSH 的 `ssh-agent`。本机登录限制在登记它的控制面主机，按仓库路径匹配，SSH 必须已信任远端。令牌仅存在于保险箱，登录过期后需要重新授权。`disconnect` 取消对应连接。
- 使用配对主机时，`repositories` 的 `hostBindings` 只列当前仓库在线且授权有效的选项。`connect` 额外指定 `hostBinding` 的 `resourceId`、`scope`、`expectedVersion` 和 `branch`。支持 `manager`、`ssh-agent` 和 `deploy-key`。主机策略、中心授权、仓库连接必须同时允许同一动作。拉取授权只允许单分支跟踪，推送授权只允许该分支的核对与受控快进，不能用来自动拉取。主机从本机策略构造 Git 参数，逐次核对目标摘要与授权版本。旧的 `git.read` 保持只读引用检查。
- `deploy-key` 仅限已授权的配对主机。主机所有者在 `git.json` 中给出 SSH 远端和账号，在节点目录的 `git-keys/<repoId>.key` 登记专用私钥。管理端只接收授权选择信息和目标摘要，不接受路径、密钥、账号或地址。换钥改变授权版本，同一节点用相同私钥登记不同仓库时停用冲突的授权。SSH 使用严格主机身份校验，禁用 Agent 回退和转发。
- `reference`、`reference-grant`、`reference-revoke`、`reference-resolve`、`reference-read` 仅由管理员调用。只读委托限定已映射的父仓、资源修订、路径、业务范围、动作、指针、目标仓库和分支或连接。每次访问复核当前管理代次、有效期、授权版本和实际目标。撤销、换绑、恢复后旧委托不能使用已解析对象。缓存按委托版本和目标隔离，不允许凭裸摘要取回。私有解析结果独立计入备份与血缘，不回填父树或分享包。
- `git.submodule.read` 仅允许从独立登记仓库的指定分支读取可达的固定提交，不递归。分支头变化后重新核验可达性。`git.lfs.read` 只接受规范 v1 基本指针，从目标仓库自身的 HTTPS 连接请求 Batch。默认只允许同源下载，额外 HTTPS 来源由管理员逐项登记在该委托上。下载不继承仓库凭据，同源动作可另给 Authorization，跨源下载不转发认证头。拒绝重定向，校验对象大小和 SHA-256 后才能登记。普通 Git 命令保持禁用自动展开，未提供对外 LFS 上传服务。
- 主机受托传输按 512 KiB 分块，整包限 128 MiB，按 SHA-256 校验，双方在独立临时仓库校验可达历史。推送前先暂存所选分支可达对象，最后一步单独关联生效中的 `git.push` 领取、仓库连接、目标与预期引用。主机重新查询远端并检查快进，网络调用前再次续验。登录取消、主机撤销、授权变更、目标不符或断线均禁止改用其他登录。推送回执丢失进入待核对状态，重连后通过原目标的查询结果核对。
- `login=github-app` 仅接受 github.com HTTPS 仓库，`account` 为仓库所有者。提供 `clientId`、数字 `installationId`、数字 `repositoryId` 和 RSA PEM `privateKey`。通过 `authorize` 或首次访问换取单仓库安装令牌，核对完整仓库名、仓库编号及内容权限。只允许附加只读元数据权限。
- `login=gitlab-oauth` 使用 GitLab 公共 OAuth 应用、账号用户名和 `clientId`。浏览器发起 `connect` 后保留 HttpOnly Cookie，打开响应的 `authorizeUrl`。回调地址固定为当前管理入口的 `/git/oauth/<repo>/callback`。回调在十分钟内匹配浏览器、一次性状态和 PKCE 后，核对账号及 `read_user` 和所需的仓库读取或写入范围。
- 两种托管授权均绑定发起连接的控制主机。使用 `authorize` 可检查或刷新登录凭据，不代表已经验证远端写入权。访问令牌到期前一分钟进入刷新窗口。刷新前在 SQL 内独占领取，外部交互后重新验权并一次切换保险箱引用。竞争者收到 `GIT_AUTH_BUSY`。撤销后返回的旧授权无效。刷新结果不明时停止并要求重新登录，不自动重复使用旧刷新令牌。
- `fetch` 只更新 `refs/remotes/origin/*`。`push` 需要连接写授权、`branch`、`oid` 和 `expectedRemoteOid`，必须快进并按预期远端引用推送。结果未知时通过 `reconcile` 提供 `effectId` 查询当前远端，不能证明结果时继续等待。
  推送意图绑定规范化后的远端、账号、分支和新旧提交。令牌或连接轮换后，同一目标分支仍受未核对操作保护。新的登录须匹配原账号与仓库，且须核验远端引用与目标相同，或其历史可证明包含目标提交。发出前检查远端基线和快进关系，事务内一并登记意图并领取发送权。失败的预检不留待发送动作。仅经连续迁移取消且从未领取的操作可通过 retryCancelled 显式重新申请。历史记录缺少可证明的目标时保留待核对状态。预检发现远端已移动或不能快进时，按远端分支合并同一案件，为每种不同的引用竞争封存不含账号和链接的候选。待核对的已发出操作优先于裁决。未结案时禁止再次派发。裁决仅允许保留、要求修改、转人工，不能强推或改写 Git 引用。

## 4. 数据格式

在 `machine.web.json` 中可用 `healthProbes` 声明最多 24 个具名只读 HTTP 路径，须满足与 `healthPath` 相同的路径校验。发布参数 `lifecycle` 使用 `default` 或 `custom`。后者以当前 `baseRef` 和静态 MRL 的 `step` 事实引用检查项。规则不接收地址、命令或凭据。策略摘要绑定规则、有效步骤、路径和最终健康检查。已发布自定义策略在未显式切换时保留并核对摘要。归档保留活动策略，排除审批和草案。

资源目录使用 `mao.resource-tree/1`。每层清单按文件名排序，子目录引用子树摘要，文件引用内容摘要和字节数。更新只改写发生变化的文件及其祖先目录。读取前由调用方核对根的访问权限，按路径读取时校验所经对象的 SHA-256 摘要及文件长度。未选择的路径保持不变，删除须明确列出文件。备份可沿目录引用枚举可达对象。

目录清单中普通文件省略可选的 `executable`，可执行文件保存为 `true`。工作区的 Base64 文件变更可显式指定该布尔值，省略时沿用基线。仅修改执行位也纳入变更和裁决。文件替换为目录时必须明确删除原文件，目录替换为文件时必须删除原有全部叶子文件，未列出的稀疏路径不可隐式删除。

Git 网关导入普通文件时保留 `100644` 和 `100755`，导出修订及生成 Machine 送审提交时按同一模式重建文件树。完整树导入可推导删除项，稀疏编辑仍需显式删除。支持 POSIX 权限的工作区按文件所有者的执行位记录变更，Windows 工作区沿用基线。历史目录缺少模式元数据的文件按普通文件读取。

- `machine.web.json` 描述 `internalPort`、可选 `healthPath`、启动参数、`entrypoint`、`containerfile` 或固定摘要的 `image`，可声明 `tools`、`ownership` 和 `databaseSchema`。没有清单时优先 `Containerfile`，否则按默认 Bun 镜像和 `main.ts` 处理。
- Machine 状态可包含 `configurationTask` 和 `configurationHistory`。任务状态只能按合同从 `draft` 经 `configuring`、`testing`、`approved` 到 `published`，失败、重新配置和退役均保留证据。任务责任人、截止时间、事件代次和发布绑定摘要不能由下游运行时自行覆盖。
- 本机 authored Machine 首次执行时若缺少运行记录，必须显式迁移为 `kind=local` 的运行生命周期，并在执行前依次写入 `starting`、`ready`。执行、失败或取消后的回收统一写入 `stopped`。已有其他能力类型的运行记录不得被本机路径静默替换，来源或发布变化会退役旧记录并创建新配置引用。迁移和每次恢复都受 generation fencing 约束。
- `scope` 包括应用 `path`、`onManagementPort`、可选 `onSharedPort` 与独立 `port`、`access=machine|token`、`publishers` 及可选 `postgres{mode,resourceId}`。数据库模式为 `managed` 或 `binding`。仅用独立端口时可省略路径。已有路径未声明共享开关时沿用共享路径映射。
- 厂长通过 `machine.gateway.settings.get` 读取 `mappingAddresses.path` 和 `mappingAddresses.port`。工厂范围执行轮可用 `machine.gateway.settings.configure` 指定 1 到 65535 的 `sharedPort` 或用 `null` 关闭共享监听。

## 5. 行为

1. 先提交实例期望状态再调整网关。停止时保留已审批的入口并撤下上游，清理未确认时报告 `reconciling`。人工停止跨管理进程重启保持，普通发布、路由调整及恢复轮询不能解除停用。明确启动或重启才会恢复。
2. 每次控制变更换代。最后一次请求的相同重放返回现状，过期代次不能操作替代实例。重启先关闭原实例，确认回收后才允许新实例启动。撤销发布审批时移除控制意图，业务导出不携带运行中的实例和控制权。

本机、Podman 和 Kiri 共用启动准入图。按 [常驻规则](instances.md) 顺序向该实例的环回端口发 GET，不跟随重定向。额外检查通过后仍须通过 `healthPath`、存活和当前发布权核验。新策略不得复用旧策略下的就绪结论。启动失败保留原活动版本。无策略字段的历史版本按默认流程启动。

本机终端的 `bun run` 包脚本由 Bun 执行，包括脚本中的 `node` 兼容命令。本机 Web Machine 直接用 Bun 启动已校验的源码文件，兼容声明为 `node` 的 JavaScript 入口。用户明确指定的外部终端程序仍按原命令调用。

Web Machine 的实际启动器是运行生命周期的 supervisor。候选启动前写入 `starting`，健康检查通过后写入 `ready`，人工停止先排空并回收实例再写入 `stopped`，重启和发布切换不能跨代重用旧实例。候选启动失败写入 `degraded` 并保留故障证据，撤销审批时写入 `retired`。生命周期状态与发布准备共用 Machine 版本 fencing，运行状态变更不能覆盖并发中的源码或审批变更。

1. 检查业务范围、项目、角色和领取权，检出到全新工作目录。提交只捕获可移植普通文件，按预期分支头推进。竞争提交保留其哈希，调用者须检查是否推进成功。
2. Operator 提交到 `main` 时转入其草稿分支。未匹配的路径归厂长。仅涉及本人负责路径的提交产生私有 `revisionId`，对已发布的自编 Machine，按已发布源码核对全部差异和路径归属。私有修订分别保存执行源码、已发布源码、发布版本与归属摘要。
3. 涉及厂长路径时保留草稿，并登记基线、目标提交、变更路径、归属摘要和原因。批准时只有共享 `main` 仍在登记基线且目标提交包含该基线才可快进。拒绝保留草稿，决定记录双方主体。入口授权不能代替代码审批。历史仓库缺失时中止迁移。运行中的管理服务在发布准备前和 SQL 提交事务中核对权威代次，冻结后丢弃尚未激活的候选。
4. 共享发布和回滚均需厂长身份及有效范围批准。范围改变需重新批准。先准备候选，再核对授权和版本后切换。若数据库版本变化，双方 `reads` 均须声明可读对方版本。回滚切换代码，保留业务数据。
5. 同一 Machine 的获授权开发者可以互读草稿，试用和写入仍按对应所有者与审批校验。跨工厂业务分享先选择 `main` 和已发布提交，再从这些入口枚举可达对象。未合入主线或发布历史的草稿、竞争候选和其他分支不进入分享包。离开主线的已发布提交通过 `refs/mao/releases/<oid>` 保留，替换关联凭据后同步更新编号，再次分享时保留历史发布。业务文档只携带筛选后的包引用与恢复候选，不携带完整版本索引或私有草稿引用。目标按新 Machine 标识建立独立仓库，历史发布成为待恢复候选，目标本地重新授权。工厂灾备继续保留全部分支和历史。
6. `machine.call` 指定私有 `revisionId` 时，在执行前、读取回执和提交时核对当前开发者身份、工位领取权、编辑授权、修订所有者、归属与发布基线。试运行的状态按 Machine、所有者和修订隔离。回执带有 `trial=true`、`revisionId`、`ownershipDigest`、`sourceRef` 和 `publishedSourceRef`。试运行不能连接生产数据库或登记正式产物。相同请求复用试运行回执，授权、版本和提交异常不得自动重跑。
7. 本机模式使用 Bun 子进程执行可信 Machine。每次调用在单独的临时目录和用户目录中使用源码副本，运行依赖安装在副本内，禁用安装脚本，有 Bun 锁文件时冻结版本。执行前仍需核验来源、调用者、授权和共享范围。终端工作目录限定在源码内。已批准的数据库连接须使用平台分配的本机回环中继。
8. 本机 Web Machine 在工厂目录外使用发布源码中的 Bun 或兼容 JavaScript 入口，分配独立回环端口。网关转发和 `healthPath` 检查使用每个实例独立的内部凭据，直接访问该端口或使用其他实例的凭据均被拒绝。发布摘要绑定源码和运行配置。关闭实例或控制面退出时回收服务进程。仅有容器镜像、依赖容器构建且缺少本机入口的服务返回 `MACHINE_LOCAL_ENTRY_REQUIRED`。

   Web 候选在启动前记录主机、执行后端、Machine 和随机目录派生的实例代次。本机监督器持有控制面管道，管道断开时停止程序。退出回执须匹配代次、启动指纹和监督器身份。Windows 还须确认 Job Object 中无进程。其他平台当前只证明直接子进程退出。启动凭据只经管道传入，回执不含凭据。

   容器丢失启动响应时按本次实例名回收容器和转发资源。任一后端无法确认停止时保留原目录和证据，并用 `INSTANCE_UNCONFIRMED` 拒绝同一 Machine 再次启动。网关独立检查待回收实例，按照常驻 MRL 的 `inspect` 期限复查，向所属业务 Foreman 派单。同组代次已排队或已领取时不重复派单。清理成功后才释放目录。旧格式无 Machine 标识的记录无法按 Machine 阻断启动。
9. Machine 开发使用内置实现。每次提交先写文件、目录和 Git 原始对象，随后在同一个 SQL 版本检查中写入 `versions.objectRoot`、`versions.refs` 和对应审批或草稿记录。SQL 提交后更新本机裸仓库投影。其他管理节点可从 SQL 与 CAS 读取所有历史。共享基线与草稿头分别保存，后续私有提交仍按完整逻辑差异核验归属。常规提交不创建 ZIP，试用时按树物化源码，发布时为现有运行时保留 ZIP。若状态中存在 `configurationTask`，发布还必须核对其已进入 `published` 且具有冻结的 `revision` 和 `releaseId`。没有该字段的历史 Machine 保持原有兼容路径，不会自动生成未完成配置任务。
10. 迁移已有 Machine 前须备份每个裸仓库。在具备原目录的管理端使用 `migrateVersions`，导入分支、竞争草稿和可达对象。已迁移的记录不会重复导入。业务归档仍使用 Git bundle，恢复核对摘要、引用和对象关系。内置读取器支持自包含的 SHA-1 包，单包展开数据与增量累计上限为 512 MiB。备份完成前应按 `machineRevisionObjects` 枚举并核验所有引用。
11. 其他控制面首次提交时，本机裸仓库可能没有父提交。此时只提交 SQL 与 CAS，暂缓更新缺少父对象的本地引用。维护时对已迁移记录调用 `migrateVersions` 会从权威历史显式重建镜像。文件差异比较跳过 Git 树编号相同的子树，路径清单不读取文件正文，正文差异只读取发生变化的文件。
12. 明确选择 `changedPaths` 时只读取清单中的文件，未选中的磁盘改动不进入候选。缺失、重复、目录或同时声明为删除的变更路径均拒绝。只删除文件时允许 `changedPaths: []`。省略清单时兼容已有工作区扫描，基线大小和权限相同的文件按块计算摘要，相同内容复用原对象。Operator 审批基于完整候选和发布基线的实际内容与权限差异，保留先前未审批的修改。
13. 已使用版本索引且提供方支持文件传输的 Machine 工作区，超过 8 MiB 的修改文件从已检查的文件句柄分块复制，计算 CAS 和 Git 摘要。资源树与原始 Git 内容指向同一个 CAS 对象，镜像只预写不可变内容。检出按文件物化，超过 8 MiB 的文件使用提供方文件接口，校验长度和完整 SHA-256 后返回。此优化不改变发布 ZIP、可移植包和旧版导入的上限。

## 6. 错误

Git 客户端操作在临时裸仓库内运行，按 SQL 引用快照和已核验的 CAS bundle 重建。按仓库隔离对象，接收时拒绝引用删除、覆盖标签、非快进和已知凭据形式。新包写入 CAS 并完成 SQL 代次检查后才确认成功。临时仓库回收不影响 SQL 引用。请求体、CLI 输出和单个包分别限制为 128 MiB，超出返回 `GIT_SIZE_LIMIT`。缺少 Git 返回 `GIT_TOOL_REQUIRED`。私有信息检查无法识别所有业务密钥，管理员仍须审核共享范围。

两个服务入口的 Smart HTTP、Git 管理和登录回调采用 255 秒空闲超时。接收多个引用时使用 Git 的原生逐项结果，`--atomic` 请求有一项失败时拒绝整批。普通推送可接受部分引用，所有通过原生检查的引用仍须一同通过 MAO 版本与内容校验，在同一事务提交后才回复客户端。完全拒绝或无变化时重新校验令牌，保持仓库代次不变，不登记成功写入。

无权试运行返回 `MACHINE_REVISION_FORBIDDEN`。发布基线或归属变化以及缺少基线的历史修订返回 `MACHINE_REVISION_STALE`，需重新检出、合并并提交。依赖已发布数据库的修订返回 `MACHINE_TRIAL_DATABASE_UNAVAILABLE`。

无效请求、范围和清单分别报 `MACHINE_DEVELOPMENT_INVALID`、`MACHINE_SCOPE_INVALID`、`MACHINE_MANIFEST_INVALID`。共享头或审批变化报 `MACHINE_DEVELOPMENT_CONFLICT`，无权发布报 `MACHINE_PUBLISH_APPROVAL`，数据库不兼容报 `MACHINE_DATABASE_SCHEMA_INCOMPATIBLE`。

配置任务缺失、状态未完成、责任交接越界或发布绑定不一致分别报 `MACHINE_CONFIGURATION_UNAVAILABLE`、`MACHINE_CONFIGURATION_REQUIRED`、`MACHINE_CONFIGURATION_FORBIDDEN` 和 `MACHINE_CONFIGURATION_CONFLICT`。历史 Machine 没有配置任务字段时保持原有发布兼容路径。

## 7. 验收测试

- 验收：`backend/tests/machine-lifecycle-contract.test.ts#configuration tasks keep a bounded lifecycle and only publish approved revisions`
- 验收：`backend/tests/machine-lifecycle-contract.test.ts#operator configuration failures hand off to the business Foreman with a new epoch`
- 验收：`backend/tests/machine-lifecycle-contract.test.ts#a Foreman-authored task cannot be handed to an Operator and expired deadlines are fenced`
- 验收：`backend/tests/machine-lifecycle-contract.test.ts#all Machine capability kinds share a generation-fenced runtime lifecycle`
- 验收：`backend/tests/machine-lifecycle-contract.test.ts#runtime lifecycle blocks unsafe recovery and preserves Foreman accountability`
- 验收：`backend/tests/machine-lifecycle-contract.test.ts#runtime ready keeps an existing configuration digest stable`
- 验收：`backend/tests/machine-lifecycle-contract.test.ts#lifecycle supervision is due only for non-terminal missed wakes or deadlines`

- 验收：`backend/tests/machine-development.test.ts#local authored Machines migrate into a fenced runtime lifecycle and stop on release`
- 验收：`backend/tests/machine-development.test.ts#capability runtimes migrate legacy Machines, fence generations and keep kinds isolated`

- 验收：`backend/tests/machine-web-runtime.test.ts#Web Machine manual stops survive controller restart and stale requests cannot restart the replacement`

- 验收：`backend/tests/machine-web-runtime.test.ts#Foreman validates, simulates and publishes pinned Web Machine probes before admission and rollback`

- 验收：`backend/tests/git-gateway.test.ts#Git push preflight leaves no dispatch record and reconciles only provable descendants`
- 验收：`backend/tests/host-git.test.ts#paired Git host transfers only the approved branch and reconciles a lost push reply after reconnect`
- 验收：`backend/tests/host-git.test.ts#Deploy Key registration stays local and rotation or cross-repository reuse revokes the approval`
- 验收：`backend/tests/git-gateway.test.ts#gitlinks and LFS pointers survive type changes, sparse edits and isolated Git history export`
- 验收：`backend/tests/git-gateway.test.ts#submodule reads require a live grant for the pinned parent, branch, action and business`
- 验收：`backend/tests/git-gateway.test.ts#LFS reads reuse only verified objects for the active target connection and explicit origin policy`
- 验收：`backend/tests/git-lfs.test.ts#LFS recognizes only canonical pointers and exact HTTPS origins`
- 验收：`backend/tests/git-lfs.test.ts#LFS sends repository credentials only to Batch and verifies the downloaded object`
- 验收：`backend/tests/git-lfs.test.ts#LFS requires explicit external origins and refuses redirects and forwarded headers`
- 验收：`backend/tests/git-lfs.test.ts#LFS rejects unrelated Batch replies and incomplete or corrupt content before CAS publication`
- 验收：`backend/tests/git-lfs.test.ts#LFS rechecks revocation before download, during transfer and before confirmation`
- 验收：`backend/tests/host-git.test.ts#paired Deploy Key fetch and push use owner targets and reconcile without transmitting private identity`

- 验收：`backend/tests/machine-development.test.ts#resource trees reuse immutable files, preserve sparse paths and verify all referenced objects`
- 验收：`backend/tests/machine-development.test.ts#resource tree replacements require explicit leaf deletes and preserve executable mode across sparse edits`
- 验收：`backend/tests/machine-development.test.ts#Machine Git keeps mode-only proposals and bidirectional file directory swaps in CAS and bundles`
- 验收：`backend/tests/machine-development.test.ts#Bun-only Machine Git persists sparse edits, explicit deletes and competing commits across control nodes`
- 验收：`backend/tests/machine-development.test.ts#cold Machine mirrors and sparse diffs never fetch untouched large file bodies during a commit`
- 验收：`backend/tests/machine-development.test.ts#large Machine inputs use verified file transfers and share one immutable CAS object with Git`
- 验收：`backend/tests/git-gateway.test.ts#Git repository grants are independently scoped, revocable and separate from remote vault bindings`
- 验收：`backend/tests/execution-plane.test.ts#host checks use local approved targets and return only validated Git or browser evidence`
- 验收：`backend/tests/git-gateway.test.ts#uncertain Git pushes survive login rotation and prevent competing sends until the target ref is confirmed`
- 验收：`backend/tests/git-gateway.test.ts#real Git Smart HTTP round trips refs, merges, bundles and protected revision mappings`
- 验收：`backend/tests/git-gateway.test.ts#authorized history export preserves internal merge parents and isolates unapproved draft ancestors`
- 验收：`backend/tests/git-gateway.test.ts#GitHub App scopes installation tokens to one repository and fences simultaneous refresh and revocation`
- 验收：`backend/tests/git-gateway.test.ts#GitLab PKCE binds the browser and account, rotates once and stops after an uncertain refresh`

- 验收：`backend/tests/authored-machine.test.ts#local Bun Machine runs real tools and terminals with isolated state, stdin and a private environment`
- 验收：`backend/tests/authored-machine.test.ts#local Bun Machine runs package scripts with Bun even when they name node`
- 验收：`backend/tests/machine-web-runtime.test.ts#local Web Machines serve pinned Bun and Node sources on distinct loopback ports and stop on close`
- 验收：`backend/tests/machine-web-runtime.test.ts#Web Machine controller loss stops owned work and recovery requires the original exit receipt`
- 验收：`backend/tests/machine-web-runtime.test.ts#lost container launch replies keep the Web Machine fenced and route a single cleanup incident to Foreman`
- 验收：`backend/tests/machine-web-runtime.test.ts#published local Bun revisions install dependencies and survive remapping, restart and rollback`
- 验收：`backend/tests/machine-development.test.ts#Bun-only Machine Git preserves history, conflicting drafts and interoperable bundles without git`
- 验收：`backend/tests/machine-development-trial.test.ts#private Machine revisions pin the published baseline and isolate trial state and products`
- 验收：`backend/tests/machine-development.test.ts#Machine Git preserves competing commits, portable branches, history and immutable releases`
- 验收：`backend/tests/machine-development.test.ts#Operator edits to Foreman-owned paths create a request that Foreman can merge`
- 验收：`backend/tests/machine-development.test.ts#selected Machine commits ignore other disk edits but approval covers every outstanding draft change`
- 验收：`backend/tests/machine-development.test.ts#Machine publication rechecks authority after preparation and never initializes a missing legacy repository`
- 验收：`backend/tests/machine-development.test.ts#published PostgreSQL schema changes require bidirectional compatibility`
- 验收：`backend/tests/machine-development.test.ts#business archive remaps Machine Git and release pins and reinstates no approval`
- 验收：`backend/tests/machine-development.test.ts#Foreman and Developer mailboxes share the approval while fencing the workspace and attempt`

覆盖并发提交、厂长代码审批、跨版本数据兼容、迁移后重新批准和工作区范围。

## 8. 错误示范与正确示范

错误做法是看到分支已有提交就宣布应用发布。正确做法是检查提交结果和批准范围，由厂长发布并核对活动版本。

## 9. 风险与注意事项

`publishers` 列表可影响开发访问，单凭列名不能推断 Operator 获得共享发布权。归档恢复还依赖目标能取得固定镜像或具备源码重建所需环境。

本机子进程拥有当前系统用户权限，临时目录和环境变量筛选无法提供容器级文件、网络与资源隔离。只在本机执行可信源码和命令。依赖容器的应用请使用对应容器运行环境。
