# 系统组件目录

用户从[Web 工厂](web-app.md)提交需求。厂长规划和协调，Operator 驱动授权工具，Machine 产出业务结果。业务运行记录工位状态。选择 Registry 绑定的路径还需核对快照、产线、Job 和 Bean 证据。仅有图配置或校验通过不能证明生产已执行。

## 按任务查阅

| 任务 | 组件 |
| --- | --- |
| 使用与接入 | [Web 工厂](web-app.md) · [管理端授权](console.md) · [命令帮助](cli.md) · [命令执行](commands.md) · [服务与就绪](daemon.md) |
| 业务生产 | [权责与运行状态](business-authority.md) · [平台契约](platform-contract.md) · [Operator](operator.md) · [Machine 开发](machine-development.md) · [浏览器 Machine](browser-machines.md) |
| 计算机操作 | [桌面与浏览器观察](browser-machines.md) · [V6.2 感知租约与条件执行](perception-runtime.md) |
| 厂长与人工协作 | [厂长职责](foreman.md) · [角色提示词](prompts.md) · [工作队列](agents.md) · [对话](talk.md) · [人工待办](inbox.md) · [工位信号](operator-signals.md) · [故障跟进](reconciler.md) |
| 目标与持续执行 | [目标授权](autonomy.md) · [委派](delegation.md) · [工具边界](mcp.md) · [周期结算](continuity.md) · [持久工作恢复](supervisor.md) |
| 对外集成 | [A2A 外部 Agent](a2a.md) · [入站请求](ingress.md) · [Webhook 与出网](egress.md) · [连接器](connectors.md) · [发布回执](wiring.md) · [服务工位网关](gateway.md) · [mcp2cli 台账](mcp2cli.md) |
| 运行环境 | [Harness 与容器](runtimes.md) · [沙箱](sandbox.md) · [镜像](images.md) · [网络授权](capabilities.md) · [启动隔离](hardening.md) · [实例](instances.md) · [工位邮箱](factoryctl.md) |
| 数据与恢复 | [存储提供方](backends.md) · [SQL 兼容](sql-compatibility.md) · [证据资产](assets.md) · [保留与回收](retention.md) · [备份与归档](backup.md) |
| Registry 输入与交付 | [规范化与标识](foundation.md) · [快照](snapshot.md) · [Bean 仓库](warehouse.md) · [准入](admit.md) · [质检](gate.md) · [缓存](cache.md) |
| Registry 调度 | [产线](lines.md) · [动态节点](dynamic.md) · [执行边界](closure.md) · [Job 生命周期](runner.md) · [调度](scheduler.md) · [异步恢复](durable.md) · [审批](approvals.md) |
| 统一管理 | [管理命令](management-core.md) · [执行节点](execution-plane.md) |
| 变更与运营 | [版本治理](governance.md) · [影子验证](corrections.md) · [契约测试](contract-tests.md) · [状态与指标](observability.md) · [维护与发布](operability.md) · [测试清单](testing.md) |

## 阅读和维护

规格中的 `factory` 是仓库根目录下 `bun run factory` 的简写。`factoryctl` 供工位在沙箱内使用，协议见[工位邮箱](factoryctl.md)。

每篇按目的、依赖、接口、数据、行为、错误、验收、示例和风险九章组织。第二章引用实现所在文件及声明名，第七章引用测试文件和静态用例原名。路径相对仓库根目录，区分大小写，省略测试套件前缀。

```markdown
- 实现：`backend/src/async-db.ts#checkReadiness`
- 验收：`backend/tests/async-server.test.ts#async readiness probes SQL every time and refreshes runtime health after five seconds`
```

每个组件至少保留一条有效实现和一条可执行验收。绑定应能说明本组件关键行为，特别是权限拒绝、失败路径和恢复条件。验证范围及修改步骤见[规格总览](../README.md)。
