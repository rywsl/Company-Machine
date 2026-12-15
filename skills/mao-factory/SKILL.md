---
name: mao-factory
description: 把宏观目标交给已安装的工厂，并查看状态。不代替厂内岗位执行业务。
version: 0.1.0
---

# 工厂运营

在已授权的仓库根目录使用 Bun CLI。确认服务与本地命令使用相同的 `FACTORY_ROOT`。远程生产环境通过已认证的管理界面或异步 API 交接。

外部操作者只转达宏观目标、查看状态，并把真正需要人的事项交回可信管理面。不要代为派工、签核、授权目标或重试未知的外部提交。

1. 用 `bun run factory status` 查工厂状态，`bun run factory runtime status` 查容器运行时。安装与修复由可信管理员处理。
2. 在已配置厂长的本地服务上，通过 `bun run factory talk send "目标内容"` 交接。入队后保留消息标识，在 Web 对话中跟踪厂长回执。
3. 业务运行用 `bun run factory business run-show SYSTEM RUN` 查看。Registry 作业使用 `bun run factory job show JOB`。标识取自实际回执。
4. 外部提交结果未知时，先查运行事件和目标系统回执。仍有疑问时交给人工确认。
