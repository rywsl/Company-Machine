# 连接和维护执行主机

## 首次加入

单机只运行内置节点。计划添加执行设备时，先按[统一管理指南](management-plane.md)启用远程入口，在管理端创建一次性邀请。安装相同的 MAO 发行包和 Bun，确认执行主机能访问管理端 HTTPS 地址。节点从本机发起连接，无需开放入站端口。

以下示例从发行包根目录运行。请将示例域名改为管理端的实际地址。设备身份目录须由执行账号单独使用并限制其他账号访问。邀请默认十分钟内有效且只能使用一次。

```powershell
$manager = "https://mao.example.org"
$env:MAO_NODE_ROOT = "D:\MAO\worker"
$env:MAO_NODE_NAME = "video-host"
$env:MAO_NODE_INVITATION = Read-Host "主机邀请" -MaskInput
try {
  bun --no-env-file tools/execution-node.ts pair $manager
} finally {
  Remove-Item Env:MAO_NODE_INVITATION
}
```

管理员核对返回的 hostId 后批准主机。在同一执行账号和目录启动常驻节点。

```powershell
bun --no-env-file tools/execution-node.ts run $manager
```

执行节点使用本机设备身份，不能使用管理令牌代替。通过配对审批并建立 WSS 后，主机才会显示为就绪。网络中断时节点会退避重连。身份文件缺失或主机尚未获批时，核对设备目录与审批后再启动常驻命令。撤销后须使用新的身份目录重新配对。管理端无法收回已经复制到离线主机的文件。

同一输入在多个任务间共享下载。取消其中一个任务不会取消其余任务。等候者会在接手下载前重新验证自己的权限。资源裁决过程中有候选被取消、失败或结果待核对时，请选择仍在等待的任务。

同一主机上互不相干的资源竞争分别裁决。例如两组任务各自竞争一个独立账号，处理第一个账号的案件不会暂停另一个账号的任务。管理端在裁决生效时重新核对实际占用者，只请求仍阻塞获选任务的可恢复任务在安全点让出。

相同主机、业务、发布、资源和授权条件再次发生相同竞争时，默认沿用厂长决定 15 分钟。重复命中不会延长有效期。厂长在 `conflict.resolve` 选择 `prioritize` 时可传 `"reuseSeconds": 60` 缩短为一分钟，或传 `"reuseSeconds": 0` 仅处理本次。管理员的 `POST /api/v1/conflicts/{id}/decide` 接受相同参数。允许整数 0 至 900。单独提出建议不会改变调度顺序。

裁决结果中的 `reuseUntil` 是截止时间（Unix 毫秒），为空表示本次没有保存可复用规则。查看 `GET /api/v1/allocations?taskId=任务编号` 的 `reusedPriority` 可追溯原案件。节点重启或重连、授权更新、资源容量或执行阶段改变后需重新裁决。多个候选无法唯一区分、等待者不止一个或涉及恢复接管时也重新裁决。

每个节点的输入下载和文件快照上传共用四个并发分块名额。临时网络故障、HTTP 429 或服务端 5xx 时，节点会在控制连接有效期间最多重试十次，跳过已核验的分块。缓存命中时仍需联网确认授权，不再重复下载文件内容。授权失效或摘要不符时请先核对原任务和文件。

## 委托 Machine

普通本机 Bun Machine 默认仍在本机执行。使用管理端认证及写入防护向 `POST /api/v1/resource-bindings` 提交服务绑定，示例中的到期时间为 Unix 毫秒时间戳。将示例值替换为实际授权范围。

```json
{
  "hostId": "host-01",
  "resourceId": "machine:reports",
  "kind": "service",
  "scope": "business-01",
  "action": "machine.call",
  "limit": 1,
  "expiresAt": 1893456000000
}
```

查看 `GET /api/v1/hosts` 中的 `current` 字段可以确认本次请求所在的管理主机。查看 `GET /api/v1/allocations?runId=运行编号` 核对实际执行主机和回执。更新绑定时提供当前的 `expectedVersion`，撤销时也建议向 `POST /api/v1/resource-bindings/machine:reports/revoke` 发送当前版本，例如 `{"expectedVersion":2}`。版本不符时重新读取授权，确认范围后再操作。绑定未授权、过期或已撤销时暂停该 Machine 调用，不自动改用其他设备。

普通业务有冻结清单时，后续发布的源码不会替换该次运行的原始输入。执行前仍会检查当前授权和程序契约。若入口、工具或访问范围改变，请核对新版本再创建运行。执行期间发布状态改变可能使当前调用失效，先核对已保存的回执再处理。

源码和输入会发往指定的受信主机，原生子进程具有执行账号的系统权限。使用专用账号，不在输入中放置密钥、个人目录和登录状态。带数据库中继、质检文件、程序文件、显式写入效果、容器及私有试运行的调用仍由原运行环境负责。已启动的任务失联后须核对其实际结果，不能仅凭执行超时重试。确认退出失败与外部效果是否生效需要分别判断。

内置节点和独立节点默认自动探测基础环境。声明 GPU 或限制可调度资源时，在对应主机将 `MAO_NODE_CAPABILITIES` 设为完整 JSON 容量清单的绝对路径，然后重启 MAO 或该执行节点。清单最大 256 KiB。可参考 `GET /api/v1/capabilities` 返回的本机条目，移除 `hostId` 与 `ownerResources`。以下例子适用于一台登记了单张 CUDA 设备的 Windows 主机。请按实际设备、操作系统、Bun 版本和可用预算填写。

```json
{
  "cpu": 4,
  "memoryMiB": 8192,
  "platform": "win32",
  "arch": "x64",
  "bun": "1.5.0",
  "capabilities": ["cas.verify", "machine.bun", "machine.checkpoint.v1"],
  "gpus": [{"id":"0","memoryMiB":16384,"backend":"cuda"}],
  "cache": [],
  "speed": 0.5,
  "bandwidth": 0.5
}
```

重启后通过 `GET /api/v1/capabilities` 确认登记结果。文件缺失、设备 ID 重复或容量格式错误时，节点报告 `NODE_CAPACITY_INVALID`。本机内置节点可使用同一套 GPU 预留 API，示例中的 `hostId` 换为 `GET /api/v1/hosts` 返回的 `current` 主机。清单只登记容量，不提供操作系统级硬限制，也不能签发设备访问权限、文件授权、浏览器、Git 或 Harness 登录。

`speed` 和 `bandwidth` 为 0 到 1 的相对估计值，分别表示执行速度和网络条件。调度器先检查主机、授权与可用容量，再按去重后的输入缓存、资源余量、执行速度、运行包就绪和网络成本评分。输入已全部缓存时，下载带宽不影响选择。远程快照仍需计算上传成本。

节点使用 `MAO_NODE_CACHE_MIB` 指定已完成对象的缓存目标，默认 20480 MiB。任务完成后优先清理近期使用较少的对象，进行中的输入和断点文件不会被清理。大文件需为分块和完整文件预留足够的临时空间。

需要限制网络占用时，在独立执行节点启动前设置 `MAO_NODE_TRANSFER_MIB_PER_SECOND=8`，该节点所有任务的上传和下载合计可用 8 MiB/s。取值必须是正整数，修改后重启节点。取消限制请移除变量。无效值会报告 `NODE_TRANSFER_INVALID`。

额度适用于 MAO 节点的输入文件、快照、检查点、运行结果和重连回执。重试重新计量，已确认的分块和完整缓存会复用。限速下载需要管理端及中间代理保留 HTTP Range 和 206 响应，上传需支持流式请求体。心跳、续租和取消命令独立发送。网络协议开销、管理查询及业务程序自行访问外部服务的流量不计入此额度。单机内置节点仍直接使用本地文件。

节点在领取及准备完成后各核对一次本机可用内存、CPU、运行环境和分配的 GPU。请按实际系统填写平台、架构、Bun 版本及设备标识。管理端收到更低的容量报告时保留已启动工作，无法满足新额度的准备中任务回到队列，显示 `capacity_changed`。排空主机也会退回尚未启动的任务。恢复派发后重新分配，不沿用旧令牌。GPU 仍需按实际硬件登记，平台不会自动探测驱动和实时可用显存。

在 macOS 上，空闲内存不足时，节点还会用系统自带的 `vm_stat` 估算可回收的文件缓存。无需安装工具。统计不可用时，节点按空闲内存判断。准备期间可用量下降或超过登记的 `memoryMiB` 额度时，节点退回本次分配。系统内存紧张时可先关闭闲置程序，再等待节点重试。

看到 `capacity_declined` 表示执行节点在启动前发现本机资源不足。每台拒绝该任务的主机分别等待 15 秒再试，其他已授权节点仍可接手。例如 A 在第 0 秒拒绝，B 在第 4 秒拒绝，A 最早在第 15 秒再试，B 最早在第 19 秒再试。节点重新连接或更换身份后重新检查可用资源。任务成功启动后清除该任务的退避记录。单机重启或通过 `POST /api/v1/hosts/{hostId}/resume` 结束排空时，会自动检查排队的任务。远程节点超过 45 秒没有心跳需要重新连接，原连接不能续租。

## 分批升级与回退

1. 先升级管理端。选一台执行主机暂停派发，等待已领取任务结束。在原主机停止常驻节点。其他主机可继续运行。
2. 从受信发布渠道取得单文件执行包及独立确认的 SHA-256 摘要。在构建机可通过 `bun build --target bun tools/execution-node.ts --outfile node.js` 构建。不要在生产主机运行来源不明的升级文件。
3. 以原执行账号和相同的 `MAO_NODE_ROOT` 进行升级。文件位置也可以是受信 HTTPS 下载地址。

```powershell
$release = "D:\MAO\releases\node.js"
$digest = Read-Host "发布摘要（包含 sha256 前缀）"
bun --no-env-file tools/execution-node.ts activate $manager $release $digest
```

4. 校验失败、主机尚未排空或版本不兼容时原版本指针保持不变。成功后重新执行 `run`，在管理端核对版本、能力和连接状态，再恢复派发。逐台重复操作。
5. 需要回退时再次排空并停止节点，执行 `bun --no-env-file tools/execution-node.ts rollback $manager`，核验成功后重新运行并恢复派发。

节点只接受本机操作人指定并验证的升级包。管理端不会静默安装新版本。主机绑定资源保留在原机，升级本身不会移动个人登录、SSH Agent、浏览器档案和显存。

## 高可用控制面的本机 Harness 登录

仅在允许某个 HA 控制面使用本机已有登录时配置此项。由该机所有者将 `MAO_NODE_RESOURCES` 设为本机只读 JSON 文件的绝对路径。文件上限 64 KiB，最多 128 项。不要写入登录令牌、密码或 Cookie。下例中的主机、配置 ID、运行时和服务地址需与实际配置一致。使用默认地址时填写空字符串。

```json
{
  "login:foreman:principal": {
    "enabled": true, "hostId": "control-a", "scope": "factory",
    "runtime": "codex", "baseUrl": "", "revision": "approval-1"
  },
  "login:operator:reader": {
    "enabled": true, "hostId": "control-a", "scope": "business-01",
    "runtime": "codex", "baseUrl": "", "revision": "approval-2"
  },
  "login:worker:Agent:text-worker@1": {
    "enabled": true, "hostId": "control-a", "scope": "objective-101",
    "runtime": "claude-code", "baseUrl": "", "revision": "approval-3"
  }
}
```

从 `GET /api/v1/hosts` 的目标主机 `capability.ownerResources` 中取得对应资源。管理员将原样的 `resourceId`、`ownerVersion`、`scope` 和 `action: "harness.login"` 连同 `kind: "harness"`、`hostId`、`limit` 和过期时间 `expiresAt` 提交至 `POST /api/v1/resource-bindings`。厂长全局登录仅限 `factory`，Operator 只能使用指定业务。普通容量文件和独立执行节点不提供这项权限。

变更账号时先将对应项改为 `"enabled": false` 并撤销管理端授权。完成本机登录后更换 `revision` 标识，再按新的 `ownerVersion` 和当前绑定版本重新授权。请勿向其他主机复制原生登录目录。此机制核对的是本机使用许可，不能判断第三方登录是否已过期。

Objective 使用 Registry 原生 Worker 时，`login:worker:` 后填写包含版本的完整 Agent 键。将 `scope` 设为实际 Objective ID，`runtime` 填写对应的原生运行时，`baseUrl` 固定为空字符串。更换 Objective、Agent 版本或运行时需要重新授权。这项许可不能用于其他目标、厂长或 Operator，也不占用主机的业务共享名额。

## 让 Bun Machine 保存长期计算的进度

仅为已经验证没有外部写入、能够分段运行的程序启用检查点。管理端创建 Machine 服务绑定时，在原有字段之外提供 `checkpoint`，其中 sourceDigest 是该发布的完整源文件归档摘要，entrypoint 是程序真实入口。

```json
{
  "checkpoint": {
    "mode": "pure",
    "format": "mao.machine/1",
    "sourceDigest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "entrypoint": "job.ts"
  }
}
```

程序在安全点返回检查点，当前进程退出后才允许执行下一段。初次调用时 `resume` 为 null，后续调用包含已封存的 step 和 state。原始 input 与 Machine 的正式 state 在各段之间保持不变。检查点不得和最终产物、输出同时返回。

```ts
export default function run({ input, resume }) {
  if (!resume) return { checkpoint: { step: 1, state: { sum: input.first } } }
  return { output: resume.state.sum + input.second, state: { completed: true } }
}
```

检查点采用 JSON，最大 1 MiB，从第 1 步开始每次递增 1，最多 1024 步。每段仍受原有子进程执行时限约束。范围不匹配的调用沿用原有执行方式。不要把登录信息、凭据、数据库连接和 GPU 显存写入检查点。

执行期间使用管理接口 `POST /api/v1/allocations/{taskId}/pause` 请求在下一个安全点暂停，`resume` 可继续已暂停的任务。两者都需要发送 JSON 对象。当前调用的等待上限为 210 秒，调用方工位在恢复时仍须有效。

节点已领取检查点、但在启动下一段程序前退回任务时，原检查点自动恢复为已封存状态，后续分配可以重新领取。程序启动后不能用退回任务的方式重试。

如果节点在执行中失联，先查看 `GET /api/v1/allocations?taskId=任务编号`。节点重新连接后，尚未确认的本机结果可能出现在 `provisionalReceipt` 中供核对。不得仅因连接断开就认定外部操作未发生。若 `hold` 为 true，先在原主机确认进程已经停止，向 `POST /api/v1/allocations/{taskId}/release` 提交 `{"outcome":"stopped","allocationId":"原分配编号","evidenceRef":"停止凭据的 CAS 引用"}`。释放预留后，任务仍待核对。

确认原操作没有外部生效且具备已封存检查点后，管理员才可向 `POST /api/v1/allocations/{taskId}/reconcile` 提交以下字段。

| 字段 | 内容 |
|---|---|
| outcome | `not_applied` |
| allocationId | 出现中断的执行分配 ID |
| checkpointId | 最后一个已封存的检查点 ID |
| evidenceRef | 证明操作未生效的真实 CAS 引用 |

管理端重新验证当前运行、授权版本、主机、Bun 版本、系统架构、发布和输入。恢复使用新的执行令牌，同一份核对结果不能再次用于其他分配。该机制不能透明迁移浏览器登录、SSH 身份或任意进程内存。

如果原分配已有暂存结果、迟到回执或属于旧管理权威代次，不可用 `not_applied` 直接恢复检查点。请先核对原尝试、产物和外部操作记录。中断的工位参阅[工位中断核对 API](cli.md#工位中断核对-api)。

### 历史备份恢复后的任务

恢复历史备份时，原队列和在途执行进入 `result_unknown`，原因是 `restore-review`。先隔离原写入端和执行进程，完成新管理权威的核验与激活。管理员通过 `GET /api/v1/allocations?state=result_unknown` 查询当前 `reviewId`。无法确定执行是否结束或原操作是否生效时，继续保留隔离。

确认旧任务无法继续执行且已核实外部结果后，向 `POST /api/v1/allocations/{taskId}/reconcile` 提交核对记录。下例仅适用于服务方确认未生效的情况。请替换编号和证据，勿填写登录信息。

```json
{
  "requestId": "historical-check-1",
  "reviewId": "sha256:替换为本次查询返回的摘要",
  "outcome": "not_applied",
  "stopped": true,
  "evidence": {"reference": "ticket-227", "conclusion": "原执行已停止，服务方核实未收到该操作"}
}
```

已生效时选择 `applied`，收到 `do_not_replay` 后保留原回执，禁止再次提交。未生效时返回 `rebuild_required`，请核对主机、账号、资源和业务授权后创建新运行。两种结果都会注销旧派发，保留分配历史。网络中断重发时复用原请求编号和内容。若核对编号失效，重新查询并检查是否出现新的执行证据。

## 为纯计算 Machine 指定备选主机

普通 Machine 仍只使用原绑定主机。只有审核过的无副作用 Bun 程序才适合跨主机执行。请确认源码、输入、正式状态和检查点都可以交给每台备选主机。原生子进程使用本机系统账号，标记 `pure` 不能限制其文件或网络访问。

以下两步都使用管理端的 `POST /api/v1/resource-bindings`。先在每台备选主机单独登记，替换示例的源码归档摘要、主机、业务范围、入口和有效期。每个登记使用独立资源 ID。

```json
{
  "kind": "service",
  "hostId": "host-b",
  "scope": "studio",
  "resourceId": "machine-replica:reports-b",
  "action": "machine.call",
  "expiresAt": 1893456000000,
  "replica": {
    "machineId": "reports",
    "mode": "pure",
    "sourceDigest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "entrypoint": "job.ts"
  }
}
```

再在原主机的 Machine 服务绑定中明确列出这些登记返回的资源 ID 和授权版本。已有绑定须另附当前的 `expectedVersion`。主机的业务范围仍限于主空间和一个共享空间。

```json
{
  "kind": "service",
  "hostId": "host-a",
  "scope": "studio",
  "resourceId": "machine:reports",
  "action": "machine.call",
  "expiresAt": 1893456000000,
  "portability": {
    "mode": "pure",
    "sourceDigest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "entrypoint": "job.ts",
    "replicas": [{"resourceId": "machine-replica:reports-b", "version": 1}]
  }
}
```

主授权的 `limit` 限制整个 Machine 的总并发数，备选授权另外限制各自主机。最多列出 16 台不同的备选主机。主机可用时优先使用原主机。备选授权单独登记不会改变任何现行绑定，更新备选授权后须在主授权中重新确认其版本。撤销主授权会阻止整个范围继续执行。调用指定了原主机时始终受硬绑定限制。GPU、账号、目录、浏览器、Harness、Git、其他资源授权以及声明外部读写的调用不适用。

未启动时，原主机不可用可改派到有效备选。对于分段程序，在第二步同时添加上一节的 `checkpoint`，其中源码摘要和入口须一致。原程序在安全点退出、上传并封存检查点后，系统会在运行环境匹配的主机上继续执行。可将原主机设为排空状态，让后续步骤交给备选。

若在执行中失联，仍须核对外部结果，按上一节完成停止确认与 `reconcile`。仅对明确开启跨主机纯计算且尚无检查点的任务，核对时省略 `checkpointId`，系统从冻结输入重新执行。已暂存最终结果、收到待核对回执、已取消、原授权失效或原工位已经退出的任务不能通过此方式重放。核对必须在调用等待期内完成。

## 共享任务的资源额度

管理端签发跨业务委托时在绑定中指定 `shared: true`。同一主机可以保留本机业务的多项绑定，所有有效的共享委托须属于同一 scope。更换共享范围前先撤销或等待原范围授权到期。浏览器档案并发上限为 1。

设置主业务空间后，其他业务须在任务中引用对应授权。跨业务文件核验可使用动作 `cas.verify` 的服务绑定，在 `requirements.bindings` 中填写该绑定的资源 ID。共享 Machine 需要专属的 `machine:<Machine ID>` 服务委托。单独的设备或账号授权不能授予运行程序的权限。若刚撤销的旧进程仍占用主机，更换共享范围会返回 `EXECUTION_SHARED_SCOPE`，请先确认进程已停止并释放原分配。变更主业务空间前请先排空任务。

GPU 预留通过管理 API 设置。先用 `GET /api/v1/capabilities` 确认主机已登记的设备 ID、后端和显存。下面的例子把主机 `host-01` 上 CUDA 设备 `0` 委托给 `studio` 业务的 `render` Machine。请按实际主机、业务、设备名和到期时间替换示例值。

第一次向 `POST /api/v1/resource-bindings` 提交设备授权。每个物理设备独占使用，使用运行时真实识别的编号或设备标识。

```json
{
  "kind": "gpu",
  "resourceId": "gpu:studio:render-0",
  "hostId": "host-01",
  "deviceId": "0",
  "scope": "studio",
  "action": "machine.call",
  "expiresAt": 1893456000000
}
```

第二次向同一接口提交 Machine 的服务授权。在 `reservation.bindings` 中引用设备授权的资源 ID。两个授权必须拥有相同的主机、业务空间和动作。

```json
{
  "kind": "service",
  "resourceId": "machine:render",
  "hostId": "host-01",
  "scope": "studio",
  "action": "machine.call",
  "expiresAt": 1893456000000,
  "reservation": {
    "cpu": 4,
    "memoryMiB": 8192,
    "bindings": ["gpu:studio:render-0"],
    "gpu": { "count": 1, "minimumMemoryMiB": 16384, "backend": "cuda" }
  }
}
```

需要多块卡时分别建立设备授权，列出每个授权的资源 ID，并将 `count` 设为设备数。单次预留只支持同一种后端，允许 `cuda` 或 `rocm`。省略后端时根据所选设备确定。服务授权保存每个依赖授权的版本。修改或续期设备授权后，先核对设备和权限，再携带服务授权当前的 `expectedVersion` 重新提交服务授权。旧任务不会改用新的设备授权。

在已经登记 GPU 的主机上，内置执行器按所选设备设置 `MAO_GPU_DEVICES`、`CUDA_VISIBLE_DEVICES`、`ROCR_VISIBLE_DEVICES` 和 `HIP_VISIBLE_DEVICES`。未分配的后端对应变量为空。该方式依赖原生应用和驱动遵守可见性设置。需要硬隔离时请采用操作系统或容器的设备访问限制。

## 所属空间、设备和更换主机

使用 `POST /api/v1/hosts/{hostId}/scope` 设置所属业务空间。请求中的 `homeScope` 填写业务空间 ID，`expectedScope` 填写当前值，首次设置时填 null。主空间可以包含多个项目，另可委托一个共享业务空间。没有显式指定主空间时，首次主业务授权优先采用已登记 Machine 的业务归属。已有单机业务没有设置委托时仍能正常运行。

授予特定 GPU 时创建 `kind: "gpu"` 的资源绑定，在 `deviceId` 填写该执行主机登记的实际设备 ID，动作填写 `machine.call`。在同一主机、同一范围的 Machine 服务授权中填写 `reservation.bindings`，引用 GPU 绑定的资源 ID，并在 `reservation.gpu` 中填写数量和最低显存。数量应与指定设备数一致。执行节点向应用提供 `MAO_GPU_DEVICES`，并按实际计算后端设置可见设备。原生子进程的设备隔离仍依赖操作系统或容器。

更换主机时先排空相关任务，撤销旧绑定，再以撤销返回的版本作为 `expectedVersion` 重新提交服务授权和新的 hostId。仍有可能占用独占资源的旧进程必须先确认停止。若节点无法回传停止确认，管理员取得可信证据后可以向 `POST /api/v1/allocations/{taskId}/release` 提交 `outcome` 为 `stopped`、旧 `allocationId` 和 CAS 格式的 `evidenceRef`。该操作仅释放旧预留，外部执行结果仍待核对。已经取消的任务不会因为释放资源而自动恢复。

## 从指定主机上传文件快照

文件所有者将本机环境变量 `MAO_NODE_FILES` 指向受限的 JSON 文件，再启动执行节点。示例只允许业务空间 studio 使用一个已知文件。不能将整个目录、登录材料、保险箱或浏览器档案加入清单。

```json
{"dataset":{"scope":"studio","path":"D:\\input\\sample.bin"}}
```

在原主机获取文件大小和 SHA-256，按 `sha256:` 加小写十六进制摘要填写。管理端为该主机创建 `kind` 为 `directory`、`resourceId` 为 `dataset`、`action` 为 `cas.snapshot`、`scope` 为 `studio` 的限时授权。向 `POST /api/v1/allocations` 提交以下字段，并替换示例主机、绑定版本、发布、文件大小与摘要。

```json
{
  "operation": "snapshot",
  "taskId": "sample-01",
  "hostId": "host-01",
  "resourceId": "dataset",
  "scope": "studio",
  "releaseId": "release-01",
  "expectedVersion": 1,
  "size": 3,
  "digest": "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
}
```

单文件最大 16 GiB，上传按 8 MiB 分块，最多四路并发。管理端需预留分块、合成文件和 CAS 存储空间。网络暂时中断时节点自动核对已确认分块。若主机断开后任务显示为 `host_bound`，请确认原主机和授权仍可用，再向 `POST /api/v1/allocations/snapshot:sample-01/resume` 发送空 JSON 对象。通过 `GET /api/v1/allocations?taskId=snapshot:sample-01` 核对状态和 `upload.sealed` 中的完整摘要。文件变化时须先检查新内容，再以新任务登记。

移除 `MAO_NODE_FILES` 配置文件里的授权条目、更换业务范围或替换原文件后，节点在下一次上传检查时停止发送。已经在途的分块可能到达管理端。如需立即阻止后续接收，请同时撤销管理端的目录绑定。

本地 CAS 封存时直接组装到一个临时文件，完整摘要通过后才对外可见。大文件上传验收日志会显示封存开始与结束、心跳间隔、剩余租期、事件循环最大延迟和已确认分块数。磁盘繁忙时可据此区分文件组装、摘要校验和节点失联。

长时间封存时，支持进度流的节点会接收定期进度。经过代理时，请允许 `PUT /api/node/v1/uploads/seal` 的响应流实时传递。HTTP 202 仅表示开始封存，请以最终 `upload.sealed` 为准。可以运行 `bun --no-env-file tools/verify-execution-upload.ts 44 365000` 在隔离测试中额外等待 365 秒，检查慢速封存期间心跳、续租和上传确认是否正常。

### 离线上传验收

在仓库根目录运行 `bun --no-env-file tools/verify-execution-upload.ts 44`，可用 352 MiB 的合成文件快速验证上传。运行 `bun --no-env-file tools/verify-execution-upload.ts 1280` 则生成 10 GiB 文件，需要 `output` 所在磁盘至少 42 GiB 可用。脚本仅使用临时目录、内存 SQLite、回环 HTTP 和 WebSocket，不访问生产服务。测试在管理端保存分块之后模拟 10 次确认丢失，要求单次任务内完成续传、重复分块为零、仅封存一次且全部内容摘要一致。脚本退出时清理本次测试目录。此项只验证传输协议，跨网络 TLS 和真实异地主机需要另外验证。

## 检查指定浏览器账号

仅在设备所有者主动登记后启用。节点读取其身份目录中的 `browser.json`，以资源 ID 为键。每条记录须指定登记主机、业务空间、现有 MAO 浏览器账号、规范的完整 HTTPS 网址和仅该账号登录后才可见的标记。示例使用虚构账号。

```json
{
  "browser:shop": {
    "hostId": "host-01",
    "scope": "studio",
    "accountId": "shop",
    "target": "https://example.test/dashboard",
    "marker": { "selector": "#owner", "text": "示例店铺" }
  }
}
```

该节点仅使用其身份目录下 `browser/` 中已有的专用 MAO 档案。不要把个人 Chrome 目录、正在由其他进程使用的档案或任何密钥写入配置。检查会使用本机 Chrome 打开指定页面，按需准备浏览器驱动。请仅选择打开即只读的页面。网址不能带查询参数、片段或登录信息。标记使用单个元素 ID 和精确的可见文字。检查时不执行登录或交互操作。

登记后启动节点，在「绑定资源」选择对应的业务范围和浏览器账号。「资源标识」仅列出设备所有者为该业务登记的浏览器资源。使用 API 时，从 `GET /api/v1/hosts` 的该主机 `capability.ownerResources` 找到对应条目，连同原样的 `ownerVersion` 建立 `kind` 为 `browser`、`action` 为 `browser.check` 的限时授权。删除本机条目或设置 `"enabled": false` 可停止后续使用。等待下次心跳或重新连接后刷新列表。更换账号、网址或标记后，管理员须重新核对并授权。

向 `POST /api/v1/resource-bindings/browser:shop/check` 提交 `{"scope":"studio","requestId":"check-01","expectedVersion":1}`，请按实际绑定填写版本。使用新的请求 ID 发起新的检查。结果仅含 `state`。标记匹配为 `verified`，缺少本机账号档案为 `missing`，页面跳转、遇到验证、标记不符或浏览器不可用时为 `unknown`。这项检查无法证明账号具备特定业务操作权限。

## 允许指定工位核验页面或提交表单

如有结果待核对，在看板的「核对外部结果」中找到对应的「工位编号 · 动作名 · 提交表单」。展开后先核对资源编号和操作编号，再根据接收方记录填写证据来源和结论。确认只会登记判断和凭据，不会重新提交表单。

1. 设备所有者在已配对主机的 `MAO_NODE_ROOT/browser.json` 中为每个工位动作单独登记一条规则。资源编号由 `browser:operator:`、工位 ID、动作类型和名称组成。下面的 `reporter` 是工位，`studio` 是它所属的业务空间。请将主机编号、账号别名、地址和可见文字改为实际值。

```json
{
  "browser:operator:reporter:verify:dashboard": {
    "enabled": true,
    "hostId": "host-01",
    "scope": "studio",
    "accountId": "reporting",
    "target": "https://example.test/dashboard",
    "marker": {"selector":"#owner","text":"Report team"}
  },
  "browser:operator:reporter:submit:report": {
    "enabled": true,
    "hostId": "host-01",
    "scope": "studio",
    "accountId": "reporting",
    "target": "https://example.test/dashboard",
    "marker": {"selector":"#owner","text":"Report team"},
    "submit": {
      "button": {"selector":"#send","text":"Send"},
      "post": "https://example.test/report",
      "confirmed": {"selector":"#done","text":"Accepted"}
    }
  }
}
```

2. 在该主机上关闭占用此档案的程序。使用配对时的 `MAO_NODE_ROOT`，从发行目录执行下列命令。需要桌面和已安装的 Chrome。命令只接受已经登记的资源编号。

```sh
bun --no-env-file tools/execution-node.ts browser-login browser:operator:reporter:verify:dashboard
```

在打开的专用 Chrome 窗口中自行完成登录，然后关闭窗口。首次运行会创建专用档案。同一个账号别名的动作共用该档案。命令不会检查或上报登录内容。登录期间本机暂停发布该档案的授权，关闭后登记版本改变，管理员需重新批准。使用只在本次窗口有效的登录时，关闭窗口后可能需要再次登录。不要复制个人浏览器目录。

3. 首次添加 `browser.json` 后重启执行节点。管理员从主机的 `capability.ownerResources` 确认工位和动作，分别授权需要的资源。使用 `POST /api/v1/resource-bindings` 时，填写实际的 `hostId`、`scope`、`resourceId`、`ownerVersion`、到期时间、`kind: "browser"` 和 `action: "browser.operator"`。普通 `browser.check`、其他工位或其他业务的绑定都无法代替此授权。

4. 获批工位在当前业务运行中调用平台契约。一次业务动作只使用一个稳定的请求编号。同一业务内不要将编号用于其他动作或新的业务运行。

```js
await request("browser.operator", {type:"verify", name:"dashboard", requestId:"report-018-check"})
await request("browser.operator", {type:"submit", name:"report", requestId:"report-018-send"})
```

工位无法设置网址、表单字段、脚本、账号和选择器。核验动作只检查准确页面上的账号标志，返回 `verified` 或未核验状态。提交动作仅支持静态 HTML 原生表单。目标页需可安全读取，提交按钮必须是本页表单的提交按钮，提交地址限同源的另一个准确 HTTPS 地址。页面脚本、额外请求及重定向均被阻断。需要脚本、跳转、上传、密码输入或验证码的页面请在原机人工处理。

5. 收到预设成功标志后，系统返回 `state: "confirmed"` 和 `effectId`。同一有效请求重放只返回确认记录。结果未知时该资源停止接收新的提交。先由账号所有者核对接收方记录。管理员从 `GET /api/v1/effects?state=uncertain` 找到原操作，若分配仍有 `hold`，先确认停止并按前文释放。随后向 `POST /api/v1/effects/{effectId}/reconcile` 提交独立的 `requestId`、原记录的 `target_id`、`spec_hash`、`fence`，分别对应 `target`、`specHash`、`fence`，以及 `state` 和 `evidence`。已生效使用 `confirmed`，确认未生效使用 `failed`。凭证的 `reference` 填接收方回执编号，`conclusion` 填核对结论，切勿写入登录信息。核对本身不会再次提交。如证据不足，保留待核对状态。

## 限时离线核验

此选项默认关闭，仅适用于远程执行节点上的内置文件摘要核验。向 `POST /api/v1/allocations` 提交核验任务时，设置 `offline` 为 `true` 表示允许意外断连后继续核验至多 30 分钟。也可像下面这样指定更短的时间。请将示例输入替换为管理端已存在的文件摘要。

```json
{
  "taskId": "check-01",
  "scope": "studio",
  "releaseId": "release-01",
  "offline": { "seconds": 90 },
  "inputs": ["sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"]
}
```

节点须先取得全部输入并收到管理端的开始确认。离线期间只读取已经准备好的缓存。带有 GPU、资源绑定、外部操作或可执行程序的任务不能使用此选项。达到离线时限后，节点会停止核验。

网络连接仍显示在线但控制消息连续 20 秒未获确认时，节点同样按断连处理。只有输入已备齐且收到启动确认的核验任务，才可以在授权时限内继续读取缓存。主动取消、撤销授权和正常退出会停止核验。

重连后可以通过 `GET /api/v1/allocations?taskId=verify:check-01&offline=true` 查看已核验的历史证据。收到管理端确认前，节点保留本机 `offline-evidence` 目录中的待确认文件。离线证据不会完成任务。原分配过期后，调度器可以另行分配核验工作，正式结果以持有新授权的节点提交为准。

## 核对执行结果和业务回执

生产 Machine 的节点任务显示 `completed` 时，程序已执行并交回结果。使用 `GET /api/v1/allocations?runId=运行编号` 查看 `businessReceipt`。`applied` 表示业务状态和调用回执已同时写入。`pending` 表示结果尚未写入业务，可能仍在校验或需进一步核对。只有经工位发起并由执行台账调度的 Machine 调用才有此标记。

若保存被中断，原工位可在执行许可仍有效且输入和业务状态未变化时用原请求编号重试。服务授权已撤销、主机重连导致代次变化、执行令牌过期或输出摘要不符时，旧结果不能写入正式业务。先核对历史执行证据和外部操作，避免以新请求编号重复执行。
