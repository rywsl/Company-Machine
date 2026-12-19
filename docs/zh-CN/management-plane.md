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
