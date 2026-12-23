# 系统架构与源码导航

[中文指南](zh-CN/README.md) · [English guides](en/README.md) · [规格目录](../spec/README.md)

从一次实际运行出发，可以沿着请求、持久化记录、执行证据和交付记录定位问题。用户操作见[首次运行](zh-CN/getting-started.md)，部署参数见[运行与维护](zh-CN/runtime.md)。

[公开技术记录](inventions/README.md)按固定版本列出计划审批、业务迁移、恢复接管等机制及对应的源码和测试。

## 服务与存储

[服务入口](../backend/src/index.ts)按 `MAO_ASYNC_SQL` 选择控制面。默认模式由 [server.ts](../backend/src/server.ts) 处理请求，主要业务记录见 [db.ts](../backend/src/db.ts)。异步模式由 [async-server.ts](../backend/src/async-server.ts) 处理请求，使用 [异步仓储](../backend/src/async-db.ts) 和 [协调器](../backend/src/async-coordinators.ts)。生产 PostgreSQL 或 MySQL 需要异步模式。两个入口的路由和实现存在差异，跨模式的行为变更要分别验证。

[存储配置](../backend/src/providers.ts)和[存储工厂](../backend/src/storage-factory.ts)分别选择状态库、内容存储、密钥与密钥管理服务。业务记录引用文件和凭据。迁移时分别检查数据库、文件完整性及目标凭据可用性。

## 从需求到交付

| 环节 | 关键记录和边界 | 源码入口 |
| --- | --- | --- |
| 接入 | 工厂图展示生产单元，单元内管理项目、业务图和运行。Web 请求携带授权上下文。 | [工作区](../frontend/src/App.tsx) · [Web 请求](../frontend/src/api.ts) · [领域模型](../backend/src/models.ts) |
| 计划 | 厂长在原会话形成计划。审核后发起执行，保留计划版本和相关业务引用。 | [计划卡片](../frontend/src/components/ForemanPlanCard.tsx) · [计划记录](../backend/src/foreman-plans.ts) · [厂长邮箱](../backend/src/foreman-mailbox.ts) |
| 调度 | `BusinessRun` 汇总各 `UnitRun` 状态。可调用的工具型 Machine 由 Operator 驱动，独立工位单独记录执行结果。 | [业务运行](../backend/src/db.ts) · [Operator](../backend/src/operator.ts) · [工具调用](../backend/src/operator-machines.ts) |
| 执行 | Harness 配置决定实际运行器和模型。宿主、可信容器及 Operator 网络策略分别处理。 | [Harness](../backend/src/harness.ts) · [Operator 绑定](../backend/src/operator-binding.ts) · [中继](../backend/src/harness-sandbox.ts) |
| 生产 | Machine 管理工具和状态，工位产物需要生产证明。修改厂长管理的代码或发布共享配置需经相应权限与审核。 | [Machine 实现](../backend/src/authored-machine.ts) · [变更管理](../backend/src/machine-development.ts) · [生产证明](../backend/src/machine-provenance.ts) · [输出检查](../backend/src/operator-output-gate.ts) |
| 集成 | 外部请求与运行关联，事件按订阅范围投递。请求、运行、投递各有独立标识和重试记录。 | [入站](../backend/src/ingress.ts) · [出站](../backend/src/delivery-webhooks.ts) · [操作面板](../frontend/src/components/WorkareaIntegrations.tsx) |
| 迁移 | 编排归档按成员和资源恢复。平台备份另有验证和隔离要求。 | [传输与回填](../backend/src/archive-transfer.ts) · [多业务包](../backend/src/business-bundle.ts) · [平台备份](../backend/src/platform-backup.ts) |

## MCU V6.1 持续感知

可信宿主可以分别为[桌面会话池](../backend/src/desktop-perception.ts)与[浏览器会话池](../backend/src/browser-perception.ts)开启持续观察。首次成功观察后，[调度器](../backend/src/continuous-perception.ts)在 Agent 思考期间按授权范围重新采集。相邻画面未变时刷新核实时间，变化时由 MCU 推进视觉模型与拓扑，提前生成桌面的视觉页或浏览器的融合页。未开启该策略时继续按调用采集。

| 环节 | MAO 的责任 |
| --- | --- |
| 采集 | 一次只处理一张画面。桌面保留真实缺帧，浏览器核对授权、标签实例、文档、视口与来源 |
| 发布 | 复核证据与画面年龄。后台不对外发放帧号，前台可选择读取相对上次交付的公开变化 |
| 操作 | 增量引用保持只读。动作前重验授权和目标，派发使跨动作采样失效。首次画面反应不能替代独立业务回执 |
| 停止 | 先撤回访问并唤醒等待者，迟到结果不得合并。采集不刷新空闲期，原生任务归还后再释放工作区 |

[接口规范和验收](../spec/system/browser-machines.md)说明 `continuous`、`since`、计时和撤权规则。[运行指南](zh-CN/runtime.md)说明如何读取变化。原生推理、同帧共享编码、专家预算和动作时间线的设计见 [MCU V6.1 持续感知架构](https://github.com/rywsl/mao-computer-use-runtime/blob/main/docs/v61.md)。

## MCU V6.2 感知、执行与决策

V6.2 将持续观察、条件执行和 Agent 决策分开调度。MAO 用当前工位尝试限定调用身份，可信宿主决定可观察的来源、预算和输入权限。Operator 可以提出工作意图。启用新入口前，现有的 `desktop.observe`、浏览器观察与 V6.1 预生成策略按原约定工作。

[工位邮箱](../backend/src/operator-perception.ts)将调用绑定到当前尝试。[感知运行时](../backend/src/perception-runtime.ts)经 `host.open` 接入宿主提供的 MCU 驱动，默认不会连接本机桌面。[执行仲裁](../backend/src/execution-authority.ts)限制同一输入设备的并发控制。[计时适配器](../backend/src/perception-trace-adapter.ts)按尝试关联 Harness、邮箱和驱动回执。缺失的环节保留未知。

| 循环 | 谁推进工作 | 何时需要重新判断 |
| --- | --- | --- |
| 感知 | 来源驱动提供画面与代次，MCU 维护结构，MAO 约束租约寿命和资源 | 来源切换、采集中断或权限变化时，先重建有效观察依据 |
| 执行 | 授权执行器复查目标、依赖、输入控制权及每一步的核验条件 | 用户接管时停止新输入。派发结果不明时，先对账再决定下一步 |
| 决策 | Operator 读取相关变化与事件，通过原有 Harness 处理需要语义判断的情形 | 模型返回后重新检查本次决定依赖的环境，已过期的决定不得用于输入 |

### V6.2.1 的桌面区域纠正

当一个可见区域缺少名称、边界偏移或属于误检时，Operator 可以在当前桌面租约内调用 `mcu.correct`。宿主核对观察和标注权限、来源、帧与结构修订。纠正已有区域时，还要核对当前观察确实交付过的引用。写入后重新观察，再依据新结构判断。区域名称、用途和父子关系只描述当前观察，不授予输入权限。

重复组件可通过 [组件关系](../spec/system/perception-runtime.md#组件关系) 教一次相对位置。MCU 用当前参照物的外轮廓重建搜索范围，复核目标图标，优先查询整图模型，必要时单独推理局部原图。MAO 将教学的本帧验证与保存范围分别回报。正常观察自动应用经授权的角色经验，只读结果与原生对象、单条消息身份、动作授权分开。独立审核通过的经验留在原项目。

重复编码后核对标注是否仍指向唯一正确目标。除了检查名称是否保留，还要检查误检是否重现、手工区域是否重复、邻近控件是否误用同一标注。记录仍存在时，标注也可能因证据不足而挂起。跨会话复用仍由宿主单独管理。参见[桌面区域纠正契约](../spec/system/perception-runtime.md#56-桌面区域纠正)。

### 长任务如何推进

以十分钟视频导出为例。Agent 申请带截止时间的监听并结束当前推理。可信宿主在租期内独立观察。完成、失败、超时、停滞或观察失联都可能需要恢复任务。唤醒的验收条件是事件先持久化，调度器再恢复符合条件的 Harness 会话，等待期间没有无效模型轮询。推理中出现的事件应先保留，重复通知不能触发并发模型回合。取消、接管、失去领取权和重启后都要重新核对能否继续。

进度窗口消失时，执行器须先核对输出是否完整和是否有未处理异常。只有取得相应证据才能推进业务检查点。后台采样次数、模型请求次数、实际费用与估算费用应分别统计。

### 决策和输入的边界

同一次模型决策对多个来源的查询应共享新增文本与图片额度。普通读取优先返回与任务有关的变化，缺少可信证据时按需展开。计划提交前应核对 MAO、宿主与来源共同支持的动作、证据和时限。动作期间出现阻断事件时停止后续派发，已经送达的输入保留原始标识，待独立核验后再推进。

[MAO 接口与验收边界](../spec/system/perception-runtime.md)列出本仓库实现和配套测试。[接入指南](zh-CN/runtime.md)说明如何在授权来源上使用这些接口。[第 25 章验收矩阵](zh-CN/perception-acceptance.md)逐项区分本地检查和仍需取得的证据。真实应用故障注入、长期稳定性、推理成本和模型效果需要分别报告，工程测试不能推出部署环境的延迟或节省比例。

## Registry 的边界

业务系统可通过 [Registry 运行路由](../backend/src/registry-run-route.ts)和[内核桥接](../backend/src/business-kernel-bridge.ts)关联版本化产线。Line、Station、Job、Bean 和 MRL 属于该执行体系。诊断前先确定运行路由，再查看对应的记录。业务图中的 Machine 工具调用沿 Operator 会话和生产证明追踪。

## 修改行为时如何验证

先查[活动规格](../spec/README.md)和对应的验收文件。例如，修改计划时检查[计划轮次](../backend/tests/foreman-plan-turn.test.ts)，修改运行时检查[业务运行](../backend/tests/business-runtime.test.ts)，变更投递或归档时检查[交付](../backend/tests/delivery-webhooks.test.ts)和[归档传输](../backend/tests/archive-transfer.test.ts)。按[开发指南](zh-CN/development.md)同步调整文档与测试并校验。
