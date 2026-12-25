# 执行主机、分配与恢复

## 1. 目的与范围

同一工厂使用一份 SQL 资源台账和 CAS。主机是持久登记的设备，节点是当前进程。节点可以执行获分配的任务，不直接连接管理数据库。控制面依据数据库时间及当前权威代次验证每次执行。

## 2. 依赖

- 实现：`backend/src/execution-ledger.ts#ExecutionLedger`
- 实现：`backend/src/execution-native.ts#nativeHarnessApprovals`
- 实现：`backend/src/execution-restore.ts#restoredAllocations`
- 实现：`backend/src/execution-restore.ts#reviewRestoredAllocation`
- 实现：`backend/src/execution-ledger.ts#nativeHarnessGrant`
- 实现：`backend/src/execution-model.ts#rankHost`
- 实现：`backend/src/execution-priority.ts#competition`
- 实现：`backend/src/execution-priority.ts#validPrioritySeconds`
- 实现：`backend/src/execution-ledger.ts#prioritize`
- 实现：`backend/src/execution-model.ts#allocationFits`
- 实现：`backend/src/execution-model.ts#scopeMatches`
- 实现：`backend/src/execution-ledger.ts#recheckOffers`
- 实现：`backend/src/execution-ledger.ts#declined`
- 实现：`backend/src/execution-model.ts#requirements`
- 实现：`backend/src/execution-model.ts#configuredCapacity`
- 实现：`backend/src/execution-model.ts#approveReservation`
- 实现：`backend/src/execution-model.ts#approvedService`
- 实现：`backend/src/execution-portability.ts#approvePlacement`
- 实现：`backend/src/execution-portability.ts#placementGrants`
- 实现：`backend/src/execution-plane.ts#ExecutionPlane`
- 实现：`backend/src/execution-node.ts#ExecutionNode`
- 实现：`backend/src/owner-resources.ts#OwnerResources`
- 实现：`backend/src/execution-model.ts#ownerMatches`
- 实现：`backend/src/execution-worker.ts#ExecutionWorker`
- 实现：`backend/runtime/local-supervision.ts#runOwnedLocal`
- 实现：`backend/runtime/local-supervision.ts#ownedLocalExit`
- 实现：`backend/src/execution-worker.ts#darwinAvailableMiB`
- 实现：`backend/src/execution-worker.ts#darwinMemorySnapshot`
- 实现：`backend/src/execution-offline.ts#OfflineWindow`
- 实现：`backend/src/execution-offline.ts#OfflineJournal`
- 实现：`backend/src/execution-offline.ts#checkOffline`
- 实现：`backend/src/host-service.ts#invokeBoundService`
- 实现：`backend/src/host-service.ts#delegatedHarness`
- 实现：`backend/src/host-service.ts#hostCaller`
- 实现：`backend/src/host-git.ts#executeHostGit`
- 实现：`backend/src/execution-transfer.ts#ExecutionObjects`
- 实现：`backend/src/execution-transfer.ts#ChunkSlots`
- 实现：`backend/src/execution-bandwidth.ts#TransferBudget`
- 实现：`backend/src/execution-bandwidth.ts#transferBackoff`
- 实现：`backend/src/execution-transfer.ts#ExecutionCache`
- 实现：`backend/src/execution-upload.ts#ExecutionUploads`
- 实现：`backend/src/providers.ts#putChunks`
- 实现：`backend/src/execution-upload.ts#uploadSnapshot`
- 实现：`backend/src/execution-upload.ts#sealResponse`
- 实现：`backend/src/execution-upload.ts#readSeal`
- 实现：`backend/src/authored-machine.ts#AuthoredMachineRuntime`
- 实现：`backend/src/authored-machine-state.ts#syncAuthoredMachineState`
- 实现：`backend/src/authored-machine-state.ts#asyncAuthoredMachineState`
- 实现：`backend/src/machine-call-receipt.ts#pinnedDefinition`
- 实现：`backend/src/production-lineage.ts#decodePinnedMachine`

## 3. 接口

`submit` 以稳定任务 ID 和冻结的执行规格登记请求，重复请求仅可重放相同参数。`dispatch` 对可用主机评分并逐主机预留。裁决后 `prioritize` 可调整候选次序和请求运行中的可封存任务让出。

管理入口提供 `/api/v1/hosts`、`/api/v1/nodes`、`/api/v1/capabilities`、`/api/v1/resource-bindings`、`/api/v1/allocations` 和 `/api/v1/checkpoints`。分配可以按 `runId`、`taskId`、`state` 或 `resourceId` 查询。`POST /api/v1/allocations` 接受已有 CAS 输入核验和限定文件快照，业务 Machine 由授权的工位发起。

执行端独立使用 `/api/node/v1/`。配对、签名挑战、认证和对象走 HTTPS，节点主动建立 `mao.execution/1` 的 WSS 控制连接。节点不需要对外开放端口。默认控制帧最多 256 KiB。回环连接允许本机测试使用 HTTP。

## 4. 数据格式

远程 Git、浏览器和 Harness 通过签名的连接挑战及绑定连接代次、帧序号的心跳上报 `capability.ownerResources`。每台主机最多上报 128 条，字段包括逻辑资源 ID、业务范围、动作和设备本地生成的登记版本。Git 拉取和推送还可登记仓库编号、分支与登录方式。主机本地账号、地址、登录目录和标记留在设备。登记缺失、重复或无效时不开放该资源。绑定须携带登记版本，重复绑定还要核验原授权版本。变更和撤回在同步时使旧授权失效。调度、任务领取、输入下载和结果提交复核登记与绑定。执行端在获取输入前、开始前后及输出前重新核对本机规则，具名会话额外核对项目、模型及运行时。历史回执仅用于同一请求的重放。

`execution_hosts` 记录主机、公钥、连接与启动代次，`execution_invites` 仅存邀请摘要及有效期。`execution_bindings` 保存资源授权，限定主机、业务范围、动作、并发槽、到期时间和版本。`execution_tasks` 保存当前状态，`execution_allocations` 保留各次领取的代次、设备、检查点和执行结果引用。任务身份与领取代次分离。

`execution_priorities` 在裁决事务内保存竞争条件摘要、主机、获选方摘要、原案件和绝对到期时间。任务的 `reusedPriority` 保留命中的案件与到期时间。规则只决定同类争用的执行顺序，不保存凭据或代替授权。

## 5. 行为

1. 一次性邀请 10 分钟有效。主机登记后须管理员批准，节点用本地生成的 Ed25519 身份签署一次性挑战，重新连接使旧连接令牌失效。撤销主机同时撤销资源授权。心跳周期 15 秒，失联 45 秒停止新派发，租约默认 60 秒。
   超过失联阈值的远程连接不得续租、读取对象、提交结果或凭旧心跳恢复。重新连接必须再次证明主机身份。原租约过期或连接明确中断后，内置核验任务按已封存进度重新调度。单机启动及结束排空时触发调度，无需持续后台轮询。
2. 按平台、架构、能力、资源绑定以及 GPU、CPU、内存要求过滤，按不重复的输入对象命中比例、CPU 和内存可用比例的较低值、节点相对速度、运行包就绪及网络传输成本分别赋予 30、25、20、15、10 分。Machine 的首个输入是冻结程序。内容热缓存不扣下载成本，远程目录快照单独计算上传。主机行锁内重读分配与授权，避免超额分配。原生 CPU 和内存是调度预算；硬性资源限制另需操作系统或容器支持。
   领取和启动分别复核主机状态与容量。心跳缩减资源时先保留在途工作和待确认占用，按领取代次复核尚未启动的分配。超出新额度、缺少原设备或能力的分配退回队列。排空也退回准备中的分配，恢复检查点并拒绝旧令牌启动。执行端在接收和准备完成后分别核对实时可用内存、系统环境、登记的 GPU 及运行中和离线计算的占用。
   macOS 的空闲内存低于任务要求时，用系统 `/usr/bin/vm_stat` 的同一份快照估算可用内存。按快照页大小换算空闲页加上非活跃页和文件支持页两者的较小值。推测页、可清理页、压缩页不重复累加。探测超时、计数缺失或无效时仅采用系统空闲量。复核期间收到取消时不得领取或启动。可用量估算始终受物理总量与已登记额度限制。
3. 独占冲突通过管理面裁决。可恢复任务只在已封存检查点让出。竞争决定不得越过容量与凭据授权。失权或换代后拒绝提交。可重算任务重新排队，主机绑定任务保留等待，已开始的 Machine 在结果不确定时转入 `result_unknown`，不能直接重放。
   执行节点因本机容量不足退回未启动的分配时，`execution_tasks` 按任务保存 `capacityDeclines`。每台主机的截止时间独立使用事务时间加一个心跳周期（15 秒）。索引摘要涵盖权威代次、主机身份、节点身份、启动代次、连接代次和主机授权版本。候选过滤与主机锁内预留均检查截止时间。后续拒绝不覆盖其他主机的记录，未拒绝的合格主机仍可接手。新代次可重新尝试，成功启动清除记录。拒绝检查点接管时须归还原封存状态。单主机和跨主机检查点恢复均要求原执行令牌属于当前管理权威代次，且没有暂存结果或迟到回执。
4. 核验任务在已确认输入边界保存 `mao.verify/1` 检查点。校验发布、输入和进度摘要后由下一有效领取者独占采用。登录资源、浏览器档案、原生 Harness 会话和显存不属于该检查点。

5. 普通本机 Bun Machine 在进程内节点上调度，由独立子进程执行。委托执行时，管理员为 `machine:<Machine ID>` 建立 `service` 绑定，指定主机、调用方业务 ID、`machine.call`、过期时间和并发上限。撤销后禁止回退本机。运行前和结果确认时重新核对原工位所有权，业务状态仍经原 Machine 回执事务提交。数据库、容器、试运行、程序文件、质检及声明写入的工具沿用各自原有执行边界。
6. 任务凭据只允许读取该次分配的输入。节点按内容摘要缓存，默认四路并发拉取 8 MiB 分块，先核对分块再核对完整文件。任务结果最大 1 MiB，上传后核验摘要和领取代次再提交。
   同一节点的文件输入与快照上传共享四个分块传输名额。控制连接有效时，分块下载遇到临时网络错误、HTTP 429 或 5xx 最多重试十次，每次先重新获取授权清单并复用已核验的分块。拒绝授权或摘要错误时停止。新下载、缓存命中和共享下载交接均在返回文件前复核本次分配。

7. 取消已开始的任务时，调度器维持预留直至节点确认进程已经结束或原分配失效。已启动的原生 Machine 取消后保留结果待核对状态。领取令牌同时超过该任务和该主机此前的最大令牌。
8. 管理权威变更后，旧连接、旧控制面和旧任务均不能提交，主机必须在新代次重新连接。接管者再次失败时，未被新进度取代的已封存检查点仍可再次接管。结果提交与生产回执登记使用同一 SQL 事务。

9. 受控子进程明确以非零状态码退出时，保存失败原因并返回 `AUTHORED_MACHINE_FAILED`。执行中失联、收到终止信号或上传未确认时进入 `result_unknown`。两类结果均不自动重跑原生程序。

   本地与远端节点按分配号独占工作目录。运行回执代次绑定完整的分配授权摘要。监督器确认停止后才能读取结果或封存检查点。未确认清理时保存 `stop_unconfirmed` 和占用，包括准备中的依赖安装。节点重启后再次收到取消时核对同一目录中的监督记录。错误代次或缺失退出证明不能释放占用。确认停止只释放资源，业务结果仍须核对。
10. 执行节点按应用版本主版本相同、当前或前一次版本接收任务。升级必须由管理员排空主机，本机操作人提供可信的独立包及摘要。先校验摘要，另目录自检，重新核对设备和连接，再原子切换本地版本指针。保留上一版本直到下一次成功切换。详见[节点操作指南](../../docs/zh-CN/execution-nodes.md)。
11. 每次获取输入需确认该分配权限，即使本地已有缓存或其他任务正在下载。节点默认保留至多 20 GiB 的已完成对象，按近期使用顺序回收。执行中输入和未完成分块保留，空间占用可能暂时超过额度。

12. 只有管理员按源码摘要、入口和业务范围明确委托的纯计算 Bun Machine 才允许返回 `mao.machine/1` 检查点。每步子进程停止后，校验并封存 CAS 内容，事务内绑定任务、输入、发布、运行时、主机限制及授权版本，再让出预留。首次步骤为 1，每个检查点仅可递增一步。接管时先独占采用检查点，再读取并校验对应 CAS 对象。任何约束失效都不重放已开始的工作。
13. 已封存的 Machine 遇到下一步执行中断后进入 `result_unknown`，需管理员核对实际结果，提供原分配、最后检查点和 CAS 证据，明确确认未生效后才允许从安全点继续。运行中任务的工位授权仍须有效。未显式批准跨主机纯计算的程序必须具备检查点才能通过该接口恢复。
14. 远程执行节点在上传 Machine 结果前把摘要和内容写入本机持久回执。确认提交后删除本地副本。若确认丢失，重连时核对主机和原分配。未确认的结果仅登记为待核对证据，不能由旧节点直接推进业务完成。

15. 主机只允许一个主业务空间和一个额外受托业务空间。主空间内项目共用该空间授权边界，必须逐项核对委托。普通未委托的本机业务沿用原有执行方式。禁止利用省略 shared 参数增加第三个业务空间。GPU 物理设备按实际登记的 deviceId 独占预留。主机间更换绑定前必须撤销原授权，确认旧任务已停止并携带最新绑定版本。
    建立主空间后，其他空间的任务必须携带范围、动作和主机均匹配的有效委托，包含仅核验 CAS 的任务。共享 Machine 还需引用对应程序的服务授权和版本。调度、输入读取、续约和结果提交均核对授权。撤销或过期后，仍可能运行的旧任务占用原共享名额直至确认停止。变更主空间前须排空全部任务。
16. 争用登记和待裁决状态在同一事务中写入，仅把真实占用受限资源的任务列为候选。同机候选没有交集时分案处理，各自拥有独立的裁决会话。同一占用者的新竞争者加入原案。执行任务等待裁决时保留调用方。决定生效前在持有主机锁的事务中重验容量、授权及任务所有权，优先派发胜出任务。只有仍实际阻塞胜出任务的候选才可以被请求让出。撤销和取消后保留尚未确认停止的原生任务资源，显式取消的任务禁止从检查点重新开始。
    对 `prioritize`，厂长邮箱与管理员裁决允许整数 `reuseSeconds`，默认 900，范围 0 至 900。0 只处理本次竞争。建议不会写入规则。只有一个等待方、实际占用者与候选完全一致、各方身份可以唯一区分，且裁决时条件与立案时一致才可登记。使用时在同一主机事务内复核权威代次、主机与连接代次、业务范围、发布、工作内容与资源需求、设备和主机容量、绑定及授权版本、调用者、执行阶段、租约及现有竞争。相同条件的首次领取可复用，重试接管、已有检查点、跨主机备选池、重复身份及已有相关待裁决案件不可套用。复用不延长有效期，不绕过任务执行前的容量检查与授权。

17. 普通业务运行按冻结清单中的 Machine 源码生成调用、任务和产物证明。重新发布只能替换后续运行的源码。执行前和提交时复核当前状态与调用方授权。若工具契约、访问范围或入口变化则拒绝使用旧清单。撤销绑定可提供 `expectedVersion`，版本不符时拒绝修改。主机列表的 `current` 标记当前控制面所在主机。

18. 通过 HTTPS 身份验证的节点须成功激活同一代次的 WSS 连接才能接受工作。控制连接不可重复激活。缺失本机身份、配对未获批准或身份撤销时，常驻命令报告具体问题并退出。网络和服务暂时不可用时继续退避重连。
19. 共享下载的等待者取消不会中断其他任务。原始下载失效时等待者重新核对自身授权后接续已校验分块。不同输入下载之一失败时先取消并等待其余下载结束，再释放任务预留。裁决期间退出的失败、取消和待核对任务不得重新排队或阻止仍有效的候选取得优先级。

    独立执行节点可用 `MAO_NODE_TRANSFER_MIB_PER_SECOND` 配置每秒 MiB 正整数额度。省略时沿用完整分块请求和原始上传请求体。启用时，同一节点的全部传输槽、重试和重连共用一个单调时钟计量的先进先出队列。每次最多积累每秒额度的 1/16，且不超过 256 KiB。下载先扣额度再请求 HTTP Range，分片范围、分块及文件摘要都要核对。管理进程至多临时复用四个已校验分块，返回尾片后移除。快照清单、分块、检查点、结果和重连回执按流发送。失败已消耗的额度不返还，完成的缓存命中与已确认分块无需再次传输。取消应立即移除等待者并中止重试退避。心跳、续租、取消等控制消息不进入队列。

20. 管理员通过 `POST /api/v1/allocations` 提交 `operation: "snapshot"`，只允许采集本机操作人列出的指定文件。运行规格固定资源、主机、业务、目录授权版本、长度和完整摘要。任务发起时不传递文件路径。节点和管理端共用上传协议，远程使用 `PUT /api/node/v1/uploads/{prepare|分块号|seal}`。单文件上限 16 GiB。CAS 先收分块，SQL 在核对本次有效分配后记录清单摘要和已确认位置。内容相同的分块只发送一次。丢失确认后重新核对进度，接管者必须满足原授权且重新校验本机文件。管理端逐块复核并按顺序合成，核验完整摘要且封存成功后才能提交完成回执。
    执行主机提交清单、发送每个分块和申请封存前分别核对本机文件登记、业务范围和文件身份。撤回登记或更换原文件时停止新的上传，已发出的分块仍由管理端按分配令牌核验。
    本地 CAS 直接在私有暂存文件中顺序写入已验证的分块。每 16 块向心跳和续租让出事件循环并重新检查执行授权。校验逻辑文件摘要、同步文件并从磁盘重新核对完整摘要后才原子发布。异常时清理本次暂存文件，保留已确认的分块。其他提供方仍可使用文件导入接口。
    支持进度流的节点在封存请求上发送 `Accept: application/x-ndjson`，收到 202 后每 15 秒可接收一条 `sealing`。仅收到管理事务确认的 `sealed` 且完整摘要、清单摘要一致才能提交快照。流中断、错误记录、单独的 HTTP 成功状态均不能作为回执。旧节点仍可使用普通 JSON，节点连接心跳和分配租约独立核验。

21. `POST /api/v1/resource-bindings/{resourceId}/check` 只接受管理员提供的业务范围、授权版本和请求号。Git 和浏览器的检查目标由节点本机登记。控制面不传账户凭据或任意命令，仅接收分支 OID 或固定的健康检查结果。专用厂长对话另外校验当前业务、会话、轮次和领取摘要，禁止转发管理令牌。旧凭据、旧版本或服务退出后禁止自动改用其他节点。远程请求和回执仍由 CAS 校验，控制状态复用同一任务和分配事务。仅通过身份、任务和对象核验后，节点大文件首次建清单和封存允许延长请求处理时间。

22. 离线计算默认关闭。仅远程节点的内置 `cas.verify` 核验可以通过 `offline: true` 显式申请 1,800 秒，或通过 `offline: {seconds: N}` 指定 1 至 1,800 秒的整数。不得绑定账号、目录、其他资源、GPU、脚本、额外能力或外部操作。仅在全部输入已经取得、缓存被固定且管理端已确认开始后，意外断连才允许节点限时继续读取本机缓存。当控制消息发出后 20 秒没有收到确认，节点先标记传输中断，允许已经获批并完成准备的核验在本地限时继续，随后终止原连接的请求。管理撤销、正常退出和手动取消仍停止核验。断线任务不续租、不访问外部目标、不派单、不提交结果。节点重连不等待离线核验完成。

23. 离线核验完成后，节点以受限权限将摘要证明原子写入本机 `offline-evidence` 目录。重连后通过 `PUT /api/node/v1/offline` 交回证明，重新验证主机、权威代次、授权代次、原分配、执行规格、输入、结果摘要和时间额度。仅在 `execution_offline_evidence` 中按原分配幂等记录历史。管理端使用 `GET /api/v1/allocations?taskId=verify:ID&offline=true` 查看历史。即使历史证明正确，也必须由持有有效领取权的任务完成正式提交。升级重连期间只有一次性挑战可在连接重置后立即重取。

24. Machine 服务预留须引用等量、同一主机和业务空间、同一受支持后端的有效 GPU 授权。服务授权固化依赖版本，授权变动后须重新核准。已登记 GPU 的主机对内置运行的 Machine 设置设备可见性环境变量，没有授权的后端默认不可见。该措施属于协作式约束。恢复时若仍占用预留，必须先由执行节点确认停止或管理员提交独立停止凭据，结果核对本身不能释放占用。

25. 生产 Machine 的节点执行完成后，任务中的 `businessReceipt` 先标记为 `pending`。最终写入时，同步、异步入口均在一个执行台账事务内复核管理代次、主机及连接、令牌时限、资源版本、工位归属、冻结规格和输出摘要。通过核验后将 Machine 业务状态、调用回执和 `businessReceipt: "applied"` 原子保存。中途撤销、换代或校验失败只保留已执行的历史证据。事务被中断时原请求可以在授权仍有效且状态未变化的条件下复用已核验的结果，不重新调用程序。

26. 内置执行节点与独立执行节点共享 `MAO_NODE_CAPABILITIES` 文件解析和能力校验。未指定时按原有方式探测。设备 ID 重复等非法清单不启动节点。文件不能登记私有登录、远程服务、离线许可或文件快照授权。设置 GPU 容量不授予应用使用权，Machine 仍需有效的独占设备和服务预留授权。

27. 节点只可在分配和准备阶段拒绝任务。准备阶段退回已采用的检查点时，事务内清除旧分配的采用标记并保留原封存内容。重新分配后旧令牌不能启动任务。

28. 纯计算服务按每台备选主机分别登记 `machine-replica:*`，包含 Machine、业务范围、源码摘要、入口及有效期。主授权须在 `portability.replicas` 中逐项指定资源 ID 和当前版本。主服务和备选授权均需有效，冻结后备选变更不会自动加入旧任务。并发上限同时受主授权总额和各备选授权限制。硬指定主机、嵌套绑定、GPU 和声明外部作用的工具不能迁移。
29. 原主机不可用时，准备中的纯计算任务可以在新令牌下改派。支持检查点的程序只在退出并封存后从兼容主机恢复，检查点绑定整个授权范围和冻结规格。已启动任务失联仍进入 `result_unknown`。停止证据只释放预留，确认未生效须单独提供 CAS 证据。显式批准的纯计算任务在无检查点且无待确认结果时才可以省略检查点 ID 从头重算。取消、版本变化、原授权过期、主机撤销和管理权威切换均不能通过旧许可重试。

30. `browser.operator` 与 `browser.check` 分别授权。前者始终核对活动工位、任务尝试、发布和设备本机登记，提交动作另验外部操作领取。Git 拉取或推送须核对当前连接，推送前再次核对目标和生效中的副作用领取。开放写入前由节点主动续约并复核本机许可。设备不得通过普通健康检查接口提交浏览器表单或执行 Git 同步。
31. HA 控制面的本机 Harness 登录通过独立的 `MAO_NODE_RESOURCES` 文件登记。设备仅公开资源 ID、范围、动作 `harness.login` 和策略摘要。登录原文与配置地址不得写入能力清单。远程节点不能登记该动作。管理员对报告的版本签发绑定后，消费方在同一事务内锁定主机与授权，核对控制面代次、主机、时效、角色、配置 ID、运行时、地址和当前文件。厂长全局登录只允许 `factory`，不占业务委托名额。Operator 登录只接受具体业务范围。主机排空、文件失效或绑定撤销后，拒绝新的登录使用。

32. 原生 Registry Worker 使用 `login:worker:<agent_key>` 选择器和具体 Objective 范围，地址必须为空，运行时与包含版本的 Agent 键必须精确匹配。禁止复用 `factory` 范围或使用其他角色的登录。Objective ID 不参与主机业务空间名额计算。
33. 历史恢复中带 `restore-review` 标记的待派发及在途执行全部保持隔离。新写入权威激活后，管理员通过分配查询获取绑定当前权威和完整任务记录的核对编号，通过原 `reconcile` 接口确认旧执行停止并提交证据。证据在 CAS 校验后纳入备份引用根。管理员命令事务只注销旧派发权，保留原分配历史。已生效的操作禁止重放，确证未生效也必须重新授权并创建新运行。无法证明旧分配身份、状态变化或仍在冻结时不得解除。

## 6. 错误

凭据无效返回 `NODE_AUTH_INVALID`，执行所有权或授权已过期返回 `EXECUTION_FENCED`，任务标识与原请求不符返回 `EXECUTION_INTENT_CONFLICT`。未获得授权或资源不足不得静默改派到不符合约束的主机。

## 7. 验收测试

- 验收：`backend/tests/execution-bandwidth.test.ts#node bandwidth uses one bounded FIFO and cancels pending work without holding tokens`
- 验收：`backend/tests/execution-bandwidth.test.ts#paced downloads and upload streams pay for every retry and skip verified cache hits`
- 验收：`backend/tests/execution-bandwidth.test.ts#a paired worker paces HTTP snapshot uploads and ranged downloads while preserving confirmed blocks`

- 验收：`backend/tests/execution-plane.test.ts#an explicitly approved Machine hands sealed work to a second worker when the first drains`
- 验收：`backend/tests/execution-plane.test.ts#a pure Machine changes hosts before start and retries a lost run only after explicit evidence`
- 验收：`backend/tests/execution-plane.test.ts#portable Machine permits fence stale replicas, enforce a global limit and retain prepared takeover rights`

- 验收：`backend/tests/execution-plane.test.ts#rejecting a prepared takeover returns the same checkpoint and fences the old allocation`

- 验收：`backend/tests/execution-plane.test.ts#embedded and standalone nodes validate capacity files without importing delegated owner logins`
- 验收：`backend/tests/execution-plane.test.ts#HA native logins require matching host policy, local identity and a live administrator binding`
- 验收：`backend/tests/execution-plane.test.ts#Registry worker login is pinned to its Objective, Agent key and native runtime`

- 验收：`backend/tests/execution-plane.test.ts#both Machine entrypoints recheck completed allocations and atomically apply business state and receipts`

- 验收：`backend/tests/execution-plane.test.ts#GPU masks and Machine grants follow the approved host, device backend, scope and nested binding version`

- 验收：`backend/tests/execution-plane.test.ts#an unacknowledged checkpoint detaches an authorized verifier before rejecting the timed out control call`
- 验收：`backend/tests/execution-plane.test.ts#offline verification requires an explicit bounded grant and excludes scripts, devices and account bindings`
- 验收：`backend/tests/execution-plane.test.ts#a disconnected pure verification journals local evidence and only the new owner may complete after reconnect`

- 验收：`backend/tests/execution-plane.test.ts#host checks use local approved targets and return only validated Git or browser evidence`
- 验收：`backend/tests/host-browser.test.ts#a browser health request crosses the node channel without disclosing the local account or target`
- 验收：`backend/tests/execution-plane.test.ts#a delegated Foreman turn follows its original host and claim through the outbound worker protocol`

- 验收：`backend/tests/execution-plane.test.ts#placement scores readiness of the actual Machine package and cost of missing content only`
- 验收：`backend/tests/execution-plane.test.ts#execution hosts authenticate invitations once and fence replaced connections and revoked grants`
- 验收：`backend/tests/execution-plane.test.ts#capacity shrink and draining return unstarted offers without releasing running work`
- 验收：`backend/tests/execution-capacity-backoff.test.ts#portable Machine declines back off independently per host until each exact retry deadline`
- 验收：`backend/tests/execution-capacity-backoff.test.ts#capacity backoff follows the connection generation and keeps a sealed takeover intact`
- 验收：`backend/tests/execution-plane.test.ts#the node rechecks assigned devices between acceptance and actual start`
- 验收：`backend/tests/execution-plane.test.ts#node memory checks distinguish reclaimable macOS pages from exhausted or invalid samples`
- 验收：`backend/tests/execution-plane.test.ts#node memory checks enforce both the live estimate and the configured limit before starting`
- 验收：`backend/tests/execution-plane.test.ts#a host accepts one shared business scope alongside local grants and fences changed Machine reservations`
- 验收：`backend/tests/execution-plane.test.ts#shared execution requires a matching grant and retains the scope while a revoked Machine may still run`
- 验收：`backend/tests/execution-plane.test.ts#execution allocations serialize GPU inventory and yield only from a sealed safe point`
- 验收：`backend/tests/execution-plane.test.ts#execution expiry and authority epochs fence old workers before retry or outcome review`
- 验收：`backend/tests/execution-plane.test.ts#stale heartbeats cannot extend an allocation and a live worker adopts its sealed progress`
- 验收：`backend/tests/execution-plane.test.ts#local startup and host resume wake queued checks without an unrelated request`
- 验收：`backend/tests/execution-plane.test.ts#single-host checkpoint reconciliation cannot discard staged or late receipts or revive an earlier authority`
- 验收：`backend/tests/execution-plane.test.ts#historical backups retire queued and active executions only after a fresh administrator review`

- 验收：`backend/tests/execution-plane.test.ts#execution plane runs the same Bun machine locally and on three outbound WebSocket workers`
- 验收：`backend/tests/execution-plane.test.ts#execution cache resumes verified chunks, checks ranges and never publishes a corrupt input`
- 验收：`backend/tests/execution-plane.test.ts#a connected worker retries missing HTTP blocks and a warm repeat transfers no file content`
- 验收：`backend/tests/execution-plane.test.ts#cache leaders reauthorize on delivery and concurrent files share four node slots`
- 验收：`backend/tests/execution-plane.test.ts#authored Machine dispatch binds the approved host, keeps caller ownership private and rejects stale calls`

- 验收：`backend/tests/execution-plane.test.ts#three execution controllers share allocations and fence interrupted checkpoint handoff across authority epochs`
- 验收：`backend/tests/execution-plane.test.ts#cancellation reserves exclusive slots until the assigned worker acknowledges shutdown`

- 验收：`backend/tests/execution-plane.test.ts#a witnessed Machine exit fails once while loss of the running worker requires reconciliation`
- 验收：`backend/tests/execution-plane.test.ts#a restarted worker cannot acknowledge cancellation until the allocated process has stopped`
- 验收：`backend/tests/execution-plane.test.ts#node update verifies a Bun bundle, requires drain and preserves its rollback target`
- 验收：`backend/tests/execution-plane.test.ts#cache hits reauthorize every consumer and eviction retains active input leases`
- 验收：`backend/tests/execution-plane.test.ts#a Bun Machine resumes its sealed application state after worker loss only with explicit reconciliation`
- 验收：`backend/tests/execution-plane.test.ts#an unacknowledged native result survives node restart as evidence without completing the business`
- 验收：`backend/tests/execution-plane.test.ts#machine checkpoints reject a changed runtime, authorization, release or immutable input`
- 验收：`backend/tests/execution-plane.test.ts#host scope limits survive omitted flags and revoked resources move only after the old reservation is released`
- 验收：`backend/tests/execution-plane.test.ts#GPU bindings reserve the approved physical ID and an arbitration rollback leaves no orphan`
- 验收：`backend/tests/execution-plane.test.ts#cancelling a pausing native task survives lease loss and cannot be reconciled back into execution`
- 验收：`backend/tests/execution-plane.test.ts#frozen Machine sources survive republication while caller grants and tool definitions remain live`
- 验收：`backend/tests/execution-plane.test.ts#node serve exits on a missing identity or revoked grant and the HTTP proof alone cannot claim work`
- 验收：`backend/tests/execution-plane.test.ts#shared inputs survive cancellation of either consumer and the follower reauthorizes at handoff`
- 验收：`backend/tests/execution-plane.test.ts#preparation failure cancels and settles distinct Machine downloads before releasing reservations`
- 验收：`backend/tests/execution-plane.test.ts#arbitration releases live waiters when another contender fails or is cancelled without replaying departed work`
- 验收：`backend/tests/execution-plane.test.ts#independent account contention on one host has separate cases and preempts only current blockers`
- 验收：`backend/tests/execution-plane.test.ts#Foreman precedence is reusable only for unique live matches and expires without renewal`
- 验收：`backend/tests/execution-plane.test.ts#HTTP snapshot uploads resume missing confirmations and verify the authorized node-local file before sealing`
- 验收：`backend/tests/execution-plane.test.ts#snapshot progress is not a receipt and an interrupted seal stream cannot complete the task`
- 验收：`backend/tests/execution-plane.test.ts#local snapshot seals into one CAS staging file and rejects incomplete or corrupt publication`
- 验收：`backend/tests/execution-plane.test.ts#snapshot grants fence corrupt bytes, wrong digests and old owners after a resumed transfer`

手动运行 `bun --no-env-file tools/verify-execution-transfer.ts`，在当前目录的 output 卷预留 32 GiB。该检查在本地对象接口上创建并校验 10 GiB 文件，模拟十次断线并逐次重建缓存对象，检查已确认的分块不会再次传输。

在一次性受限测试网络中运行 `bun --no-env-file tools/verify-execution-ha.ts`。按生产配置提供 SQL、S3、OpenBao 三种测试服务，设置 `MAO_EXECUTION_FIXTURE=disposable`、`MAO_STATE_PROVIDER` 和对应的专用 DSN，数据库名称为 `mao_execution_ha` 或加数字后缀的同名前缀，空白存储桶为 `mao-execution-test`。测试启动三个独立 MAO 服务进程，检查同一命令的一次有效执行、共享密钥和文件。三个独立厂长会话竞争一个基线，必须恰好一份生效、两份保留、一个案件以及一个有效领取者。强制终止其中一个控制面后，从另外两个控制面核对已提交结果，重复提交相同裁决并校验采纳的文件。脚本只清理自身进程及临时目录，测试服务由操作者整体销毁。

默认多控制面验收复用内存 SQLite。设置 `MAO_EXECUTION_TEST_DSN` 指向专用的空白回环地址 PostgreSQL 或 MySQL 测试库 `mao_execution_test`，可用三个真实数据库连接执行相同场景。测试会写入数据并切换逻辑权威，不得连接生产环境。该验收检查应用层停写和接管，不模拟数据库集群本身的故障切换。

本机 HTTPS 验收使用仅包含 127.0.0.1 的临时测试证书。启动测试前将证书路径传给 `MAO_EXECUTION_TEST_CERT` 和 `NODE_EXTRA_CA_CERTS`，私钥路径传给 `MAO_EXECUTION_TEST_KEY`。仅测试进程信任该证书。

## 8. 错误示范与正确示范

连接断开不能证明旧程序已经退出。先收回其正式写入权，再按任务类型和可核验的外部回执判断恢复方式。

## 9. 风险与注意事项

同一数据面中的受信主机按照运行账号权限工作。管理节点无法清除已交付到离线设备的文件。故障接管依赖单一可证的数据库写入权威。
