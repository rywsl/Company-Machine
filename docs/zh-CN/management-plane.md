# 统一管理与分布式执行

## 升级前盘点

使用仓库指定的 Bun。先在原版本记录基线，再在同一设备、相同负载下测试待升级版本。命令只打印统计值，盘点不读取密钥。分库工厂分别传入工厂目录和对应数据库文件。

```powershell
bun --no-env-file tools/measure-control-plane.ts . 5
bun --no-env-file tools/management-inventory.ts .factory .factory/factory.db
```

启动测量在独立空工厂中预热一次，随后记录五次就绪时间和就绪后 1.5 秒的进程常驻内存，比较中位数。盘点读出表行数、运行中工位、裸仓库分支数量和引用摘要。遇到未关联仓库、进行中的操作或不可读取的数据库，先核对归属和执行回执。盘点不能替代灾备验证。

## 切换约束

版本和运行记录由管理中心统一保存。主机加入只扩展执行能力。生产数据切换须先停写、保存工厂库和业务库、全部可达内容、每个 Machine 的仓库、保险箱及独立恢复材料。还原到空目录，比对引用、物料摘要和在途回执。恢复写入后不得直接退回旧数据库。

## 并发编辑

管理员通过 `POST /api/v1/workspaces` 提供 requestId、resourceId 和 dependencies 创建工作区。
向 `POST /api/v1/revisions` 发送工作区编号 workspaceId、expectedDraft、路径到文本或 null 的 changes 和 submit。
初始草稿头为 null，连续编辑使用上一次草稿编号。请勿提交密钥、账号档案或凭据文件。
提交后查看 `GET /api/v1/conflicts`。只有一个有效领取者可以结案，期间新增候选需要重新核对。
即使修改的文件不同，相关工位的账号授权、技能版本或运行配置变化也可能使原草稿需要重新核对。管理目录的提交只推进目录自身的引用，业务上线仍需通过生产审批。

## 开启多主机

本机模式默认启用，执行节点接口返回 404。管理节点使用原数据目录，设置 `MAO_DEPLOYMENT_MODE=distributed`，配置管理身份 `MAO_AUTH_TOKEN` 和防跨站写入令牌 `MAO_CSRF_TOKEN`，或采用已有的管理身份范围配置。
直接提供 HTTPS 时设置 `MAO_TLS_CERT` 和 `MAO_TLS_KEY` 为证书及私钥文件路径，并配置可达的 HOST、PORT。
已有 HTTPS 代理时仅在上游监听地址受限且外部无法绕过代理时使用 `MAO_TRUST_TLS_PROXY=1`。代理需支持升级 WebSocket。
使用管理身份查看 `GET /api/v1/hosts`，邀请和确认新主机。节点连接 `/api/node/v1/socket`，不能使用配对凭据访问管理接口。
高可用配置使用 `MAO_DEPLOYMENT_MODE=ha`、共享远程 SQL、对象和密钥服务，并为每个实例设置独立的 `MAO_EXECUTION_HOST_ID`。启用前需确认主库写入隔离与同步持久化。

在「设置 → 运行环境」展开主机行的「绑定资源」，选择业务空间、资源和到期时间。主机可指定一个主业务空间，空间内的多个项目共用额度。另可委托一个共享空间。替换普通绑定前，先撤销原授权并确认原任务已停止。GPU、检查点和预留配置需在目标主机单独核验。账号列表只显示已登记且未过期的授权，不能证明第三方登录仍有效。

「设置 → Git 连接」中可新建仓库，选择出站账号、登录方式、允许动作、期限和自动拉取间隔。登录授权与仓库端的实际权限分别生效。用 Git 客户端连接 MAO 时，展开「Git 客户端令牌」，选择权限和时长，创建后立即复制。关闭后不能再看到令牌原文。撤销客户端令牌不会删除远端登录。

在「冲突裁决」选择候选，点「查看差异」查看文件清单。小型文本可以逐个展开，二进制和较大文件可比较摘要。遇到需要额外授权的变更时点「转人工决定」。在业务的「编排版本」中选择草案发布或选择历史版本回滚。若校验所依赖的资源发生变化，请基于最新资源保存新草案并重新验证。

## 运行版本与血缘

通过 `GET /api/v1/releases?businessId=业务编号` 查看新运行的图版本、工位配置摘要、运行时修订和生产契约。该清单记录创建运行时的事实。未设置的修订显示为空，历史运行没有清单时不进行推定。
通过 `GET /api/v1/lineage?resourceId=run:运行编号` 查询直接关联。使用返回的 source_id 或 target_id 继续追踪。可按 project、business、artifact、unit-run、task、allocation、host 或 node 前缀查询。

## 投递结果核对

若接收端断开且响应无法确认，投递失败详情显示 `result_unknown`。先查看 `GET /api/v1/effects`，按投递 ID 和对端事件号核对。
正常切换仅在确认事务连续、旧写端已隔离后接管从未领取的待发动作。新管理端在实际发送前再次核对权限。已领取且没有回执的动作进入待核对状态。

在待办中核对外部操作，或先用 `GET /api/v1/effects?state=uncertain` 获取待核对项。对 Webhook 投递，管理员向 `POST /api/v1/effects/{effectId}/reconcile` 提交 requestId、state（confirmed 或 failed）、target、specHash、fence 与 evidence（reference、conclusion）。系统把操作标识、目标、载荷摘要、执行令牌和人工结论封存到 CAS，并校验摘要。人工结论需要依据接收方实际记录，系统无法代替接收方核实事实。确认未生效后仍须显式重试。Git 推送使用 `POST /api/v1/git/reconcile` 查询远端，不接受手工确认。
核对前不会再次发送同一投递。仅凭超时或管理员希望重试，无法推断对端是否已生效。

## 备份与恢复

工厂检查点会独立封存 Machine 裸仓库中可达的提交及草稿引用，恢复时重新生成仓库配置。管理修订树、Machine 对象、Git 网关归档和执行输入输出会与 CAS 校验。
已开启管理账本的工厂恢复后保持冻结，使用新的权威身份。旧节点、邀请、Git 授权和资源委托不能继续使用。在途任务及投递先核对，不能直接重放。
备份包含私有业务文件及其历史，应按生产数据保护。保险箱与恢复密钥需单独备份及恢复。

## 维护窗口内转换

1. 排空生产和管理工作，核对外部投递、旧 Machine 调用和浏览器操作。停止写入进程。保留原工厂，先备份保险箱和独立恢复材料。
2. 尚未建立管理账本的旧版工厂直接从 stage 开始。已有账本的工厂先执行 freeze。使用独立的新目录和文件，命令只在指定的恢复副本转换旧 Machine 版本。
3. 逐项核对输出中的 counts、converted、pending、missingSecrets 和历史引用，确认所有未处理及离线资源的归属。新会话沿用同一个厂长。旧对话和续聊游标保留在默认范围中。
4. 升级共享存储时，按[运行环境](runtime.md)中的存储迁移流程执行。共享存储拥有新的冻结身份，请保留迁移报告 migration.json 中的原始 receipt，并在目标环境中使用这份迁移报告激活。证明旧写端已隔离、关键事务和对象连续后，方可启用。不能从丢失历史的数据库重新生成一份核对凭据来代替原始证据。

```powershell
bun --no-env-file tools/management-cutover.ts freeze D:\MAO\factory D:\Archive\frozen.json
bun --no-env-file tools/management-cutover.ts stage D:\MAO\factory D:\Archive\checkpoint D:\MAO\staged > D:\Archive\report.json
```

stage 的第 5 个参数可指定旧业务库路径。拆分数据库时，将 BUSINESS_DB_PATH 指向报告中的 dbPath。
完成上述独立核验后，维护人员可以在目标环境中执行以下操作。两个选项是操作人对已完成检查的声明，MAO 还会在事务内复算冻结时的管理记录摘要。缺少证明或摘要不符时保持冻结。

```powershell
bun --no-env-file tools/management-cutover.ts activate D:\MAO\staged D:\Archive\report.json --old-writer-isolated --continuity-verified
```

切换后重启所有控制面和执行节点，重新绑定本地资源及账号。新环境写入后不能回退到旧副本。需要先对新增操作和交付回执进行对账。
检查工位中断时使用 `GET /api/v1/recovery`，逐条领取和核对。已生效的外部动作保持隔离。版本竞争中需要合并时，在当前基线上创建独立草稿，并在裁决时提供 mergeDraft 与候选编号。

独立裁决会话可以直接处理已授权的竞争。选择修订时只更新版本目录，执行资源裁决只改变待分配任务的顺序。两者都不会替代正式发布、授权或预算审批。管理员领取案件的 60 秒内，厂长不能抢走决定权。外部结果待核对的操作不能通过裁决再次发送。

## 执行节点上的受托检查

「绑定资源」允许通过「查看 · 状态」调用原主机。浏览器只返回登录标记核对状态，Git 只返回指定分支的提交 OID。读取分支不表示拥有写权限。远程纯文本对话的配置和范围见[远程 Harness](remote-harness.md)。

在执行节点身份目录中为仓库登记 `git.json`，以资源 ID 作为键。下例的主机和业务 ID 需换成实际值，管理端使用同一资源 ID、业务范围和动作 `git.read` 进行授权。修改后重新启动该节点。

```json
{
  "repo-1": {
    "enabled": true,
    "hostId": "host-1",
    "scope": "business-1",
    "login": "ssh-agent",
    "account": "git",
    "url": "ssh://git@example.org/team/project.git",
    "branch": "main"
  }
}
```

也可以使用 `manager` 配合 HTTPS 和已登录的本机账号。SSH 只使用本机已加载的 Agent 身份和已受信的主机密钥。主机受托检查不开放远端任意命令。出站拉取和推送仍通过 Git 连接所属的受信服务执行。

## 隔离环境验收记录

2026 年 12 月 19 日在 Windows x64、Bun 1.4.5 下，用相同的测量脚本预热一次后取五次中位数。初始版本 ed683b0 就绪耗时 446 毫秒，空闲进程常驻内存 83.74 MiB。接入主机服务和旧版写入保护后，同一设备的复测为 424 毫秒和 87.64 MiB。这是本次环境的测量值，机器负载会影响结果。

在 Linux 隔离环境中，PostgreSQL 16 和 MySQL 8.4 分别搭配 S3 兼容存储和 OpenBao，运行三个 MAO 进程。停止一个控制面后，其余两个进程成功重放原命令、读取内容并继续提交。可参照 `tools/verify-execution-ha.ts` 使用专门的临时数据库复验。
使用本地回环 HTTP 向管理端上传 10 GiB 文件，模拟 10 次分块确认丢失。1,280 个分块均已确认，重复传输为零，最终对象的 SHA-256 与源文件一致。此结果覆盖传输协议与端到端校验，公网耗时取决于实际链路。

另一次 PostgreSQL 物理同步主备演练先冻结账本并确认 WAL 回放，停止并移除旧写端后提升备用库。提升前后五条命令、五条意图、一条外部回执、一个共享引用及两个修订的摘要一致。重新建立同步副本后换发权威代次，旧写端令牌失效。此次覆盖受控切换。

MySQL 8.4.13 计划切换使用同一虚拟机上的两份独立物理数据卷和 GTID 异步复制。源端冻结后进入只读状态，核验追平再停旧主，比较六张表的摘要后提升副本。42 条已确认命令全部保留，未确认的操作保持待核对。首次连接在测试库中使用 MySQL 客户端通过 TLS 初始化了合成测试账号，未验证 Bun 单独首次认证。突发断电、复制落后和自动选主仍须独立演练。
