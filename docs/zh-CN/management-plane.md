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
管理目录的提交只推进目录自身的引用，业务上线仍需通过生产审批。

## 开启多主机

本机模式默认启用，执行节点接口返回 404。管理节点使用原数据目录，设置 `MAO_DEPLOYMENT_MODE=distributed`，配置管理身份 `MAO_AUTH_TOKEN` 和防跨站写入令牌 `MAO_CSRF_TOKEN`，或采用已有的管理身份范围配置。
直接提供 HTTPS 时设置 `MAO_TLS_CERT` 和 `MAO_TLS_KEY` 为证书及私钥文件路径，并配置可达的 HOST、PORT。
已有 HTTPS 代理时仅在上游监听地址受限且外部无法绕过代理时使用 `MAO_TRUST_TLS_PROXY=1`。代理需支持升级 WebSocket。
使用管理身份查看 `GET /api/v1/hosts`，邀请和确认新主机。节点连接 `/api/node/v1/socket`，不能使用配对凭据访问管理接口。
高可用配置使用 `MAO_DEPLOYMENT_MODE=ha`、共享远程 SQL、对象和密钥服务，并为每个实例设置独立的 `MAO_EXECUTION_HOST_ID`。启用前需确认主库写入隔离与同步持久化。

## 运行版本与血缘

通过 `GET /api/v1/releases?businessId=业务编号` 查看新运行的图版本、工位配置摘要、运行时修订和生产契约。该清单记录创建运行时的事实。未设置的修订显示为空，历史运行没有清单时不进行推定。
通过 `GET /api/v1/lineage?resourceId=run:运行编号` 查询直接关联。使用返回的 source_id 或 target_id 继续追踪。可按 project、business、artifact、unit-run、task、allocation、host 或 node 前缀查询。

## 投递结果核对

若接收端断开且响应无法确认，投递失败详情显示 `result_unknown`。先查看 `GET /api/v1/effects`，按投递 ID 和对端事件号核对。
管理员取得证据后向 `POST /api/v1/effects/{effectId}/reconcile` 提交 state（confirmed 或 failed）和 evidenceRef。确认已送达的投递再次处理时复用结果，确认未生效后才可重新发起。
核对前不会再次发送同一投递。仅凭超时或管理员希望重试，无法推断对端是否已生效。

## 备份与恢复

工厂检查点会独立封存 Machine 裸仓库中可达的提交及草稿引用，恢复时重新生成仓库配置。管理修订树、Machine 对象、Git 网关归档和执行输入输出会与 CAS 校验。
已开启管理账本的工厂恢复后保持冻结，使用新的权威身份。旧节点、邀请、Git 授权和资源委托不能继续使用。在途任务及投递先核对，不能直接重放。
备份包含私有业务文件及其历史，应按生产数据保护。保险箱与恢复密钥需单独备份及恢复。
