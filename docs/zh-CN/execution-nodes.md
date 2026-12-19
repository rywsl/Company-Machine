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

执行节点仅保存本机设备身份，不能使用管理令牌代替。撤销后须重新配对，使用新的身份目录。管理端无法收回已经复制到离线主机的文件。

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

查看 `GET /api/v1/allocations?runId=运行编号` 核对实际主机和回执。更新时提供现有的 expectedVersion。撤销调用 `POST /api/v1/resource-bindings/machine:reports/revoke` 并发送空 JSON 对象。绑定未授权、过期或已撤销时暂停该 Machine 调用，不自动改用其他设备。

源码和输入会发往指定的受信主机，原生子进程具有执行账号的系统权限。使用专用账号，不在输入中放置密钥、个人目录和登录状态。带数据库中继、质检文件、程序文件、显式写入效果、容器及私有试运行的调用仍由原运行环境负责。已启动的任务失联后须核对其实际结果，不能仅凭执行超时重试。确认退出失败与外部效果是否生效需要分别判断。

节点启动时检测基础环境。需要声明 GPU 等能力时可将 `MAO_NODE_CAPABILITIES` 设为包含完整容量清单的 JSON 文件绝对路径。参考 `GET /api/v1/capabilities` 返回的单个条目，移除 hostId，填写 cpu、memoryMiB、platform、arch、bun、capabilities、gpus、cache、speed 和 bandwidth。GPU 项包含 id、memoryMiB 和 backend。声明容量不提供操作系统级硬限制。

节点使用 `MAO_NODE_CACHE_MIB` 指定已完成对象的缓存目标，默认 20480 MiB。任务完成后优先清理近期使用较少的对象，进行中的输入和断点文件不会被清理。大文件需为分块和完整文件预留足够的临时空间。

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
