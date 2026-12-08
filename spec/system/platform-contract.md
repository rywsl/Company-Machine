# MAO 平台角色契约

## Machine 唯一产出约束

业务 Artifact、Material 和 Conversion 只能由 Machine 调用或 Machine UnitRun 生成。Operator 通过 `machine.call` 选择 Machine 工具并传递输入，Machine 自己负责业务处理、文件生成、校验和收货。Operator 的 `mao.record`、`MAO_OPERATOR_OUTPUT_DIR` 和直接 Artifact API 都会被拒绝。

Machine 工具可以返回 `{output, products, state}`。`products` 只由控制面接收，平台自动写入 `producer.machine`、`runId`、`unitRunId`、`attempt`、`callId`、`revisionId` 和 ownership digest。产品可以在顶层携带通用 `evidence` 对象，保存来源 URL、采集时间、访问状态、置信度和原始命令等证据字段，控制面原样保留并统一脱敏。Operator 收到通用调用结果，不需要判断工具是否产生业务产物。

新 Machine manifest 可以声明 `tools` 和 `ownership`。未匹配的源码路径归 Foreman。Operator-owned 代码可以创建 private revision 并绑定当前 UnitRun，修改 Foreman-owned 路径会生成代码变更申请。共享发布、ownership、运行配置、资源权限和产物契约由 Foreman 管理。

平台向官方 Harness 注入一份独立于业务项目的角色契约。容器运行时把契约目录只读挂载到 `/factory/ctl/platform`，并设置 `MAO_PLATFORM_CONTRACT_ROOT`。业务项目自己的 `AGENTS.md`、README 和开发文档仍属于项目输入，不会被平台文件覆盖。

## 角色文件

契约根目录包含 `AGENTS.md` 和按主题拆分的 `contract/` 文件。`AGENTS.md` 固定声明当前角色和平台边界，`contract/` 文件按需读取，避免把全部控制面细节拼接进每次提示词。

Operator 和脚本使用同一个消息端口。遇到能力边界、缺少资源、权限需求、失败或完成结果时，向 Foreman 发出人类可读消息，并引用文件、物料或运行记录。消息不得携带密钥值。Foreman 收到持久化消息后自行决定重试、等待资源、修改配置、热补丁或重启。

业务脚本 Operator 可从 `MAO_SCRIPT_INPUT_FILE` 的 `machines` 读取本次运行中同一项目的 Machine 标识。脚本调用 Machine 时可向标准输出写入独立的 `mao.machine_call` JSON 行。开始和结束行分别使用 `phase: "started"` 与 `phase: "finished"`，并共用 `callId` 与 `machineId`。记录可携带 `name`、`input`、`output`、`exitCode`，失败可用 `status: "failed"` 标记。平台只接收属于该次运行和项目的 Machine 标识，已记录的事件可在业务运行详情展开查看。

厂长邮箱通过 `business.script.get` 和 `business.script.update` 读取与更新脚本 Operator。项目级轮次可操作当前项目内的工位，工厂级轮次可操作已授权业务系统内的工位。

Foreman 是业务系统的最高权力。风险操作记录原因、目标和影响范围，记录本身不形成额外的人机审批门槛。Foreman 只维护最简业务 产线。一个开源项目及其工具组合保持为一个 Machine，工具安装、切换、重试和时序由 Machine 内部 Operator 负责。

Operator 的活动 Runtime Revision 可以附带 Foreman 确认的 sandbox grant。平台把有效的 MCP 和 Service 工具清单写入本轮只读契约目录的 `tool-manifest.json`，并把授权挂载和容器参数交给受管 Harness。没有活动 grant 时使用固定 Operator 沙箱基线。

产物反馈引用稳定的 artifact 或 material。Foreman 可以重试原运行、创建改进运行，或修改 Machine、Operator 的内部 revision。业务节点的可见身份保持稳定，revision 记录目标、原因、范围和生效时间。

平台只负责在 Harness 之间分发信息，不实现自有 Harness 或模型服务。生产数据和文件通过平台引用、摘要和受控挂载传递。

## Operator 基础工具

官方 Harness 启动时提供 `contract/tools.md`。运行 `bun "$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs" tool.list` 可查询本次尝试的 Bun 运行环境和可用工具。响应中的 `projects` 列出已挂载来源的 `package.json` 脚本、CLI 入口、工作目录、版本和已知源码修订。平台受管镜像带有 Bun。自带镜像可通过其内部的 `bun --version` 核对环境，实际缺失时向 Foreman 报告。编写业务脚本优先复用已挂载的项目工具和 Bun。需要已有专用工具时，运行记录应写明所需能力与使用理由。需要独立业务能力时可调用 Machine。

支持文件交付的 Operator 可以在 `MAO_OPERATOR_OUTPUT_DIR` 写入 UTF-8 HTML，用 `tool.html.print` 生成 PDF。参数 `html` 和 `pdf` 是同一暂存目录内的单层文件名。可选的 `requiredText` 接收若干 `{selector,text}`，要求打印布局中每个选择器恰有一个可见元素，元素文本与本次原始输入逐字相等，对应文字可从 PDF 字体映射提取。工具使用本工厂已安装的 Chrome 和独立的离线配置，支持内嵌 CSS、图像和字体，禁用外部请求和本地页面资源。

成功响应携带暂存文件描述、大小、校验数量与两份文件的 SHA-256 摘要。工具调用和回执绑定当前 UnitRun 的执行租约，租约失效后无法执行操作。HTML 和 PDF 沿用同一套产物文件收取与鉴权。

## 可调用的 Bun Machine

Foreman 使用 `business.machine.publish` 发布已归档项目目录里的 TS/JS 入口。请求带 `systemId`、`projectId`、`sourceId`、`name` 和相对目录的 `entrypoint`。可用 `usage` 描述输入参数和用法。每次发布固定一份源码快照。指定 `unitId` 再次发布时沿用该 Machine 的共享状态。

入口默认导出接收 `{ input, state, caller }` 的异步或同步函数。函数返回 `{ output, state }`。共享状态初始为 `null`，省略返回值中的 `state` 时沿用已保存的 JSON。调用在独立的 Bun 容器执行，容器按调用回收，源码为只读挂载，网络关闭。平台在运行成功且调用工位仍持有运行权时一起提交共享状态和调用结果。使用相同请求 ID 和输入重试可以取回原结果。

默认由同一生产单元内的 Operator 调用，跨生产单元共享须在发布时指定 `access: "factory"`。可调用 Machine 由 Operator 主动调用。Bundle 携带发布配置和对应的源码快照，导入后建立独立的共享状态。

Operator 在助手回复中逐行输出独立 JSON 对象，通过 `"type":"mao.record"` 声明交付物。标准 ACP 的文本分段可以拆开一行，控制面按行拼合后识别记录，遇到工具调用时结束当前文本行。ACP 兼容独占一行的 `mao.record {…}` 声明，使用同一套业务记录和文件校验。`record_type` 可取 `artifact` 或 `material`，省略时按 `material` 处理。工位信号通过独立的 `mao.operator_signal` 事件发出。

## 反馈与运行时控制

用户可以在产物详情中提交改进意见，平台把稳定的 `artifact://` 或 `material://` 引用、可选 Run 引用和反馈文本写入 ImprovementRequest，并创建一轮 Foreman 对话。Foreman 通过 ImprovementRequest 的规划入口选择重试原 Run、创建 improvement Run 或创建 Machine、Operator revision。API 入口为 `POST /api/v1/business-systems/{id}/improvements`，规划入口为对应请求的 `PATCH`。

可信容器 Foreman 通过 mailbox 使用 `business.improvements`、`business.improvement.plan`、`business.revisions`、`business.revision.create`、`business.controls`、`business.control.request` 和 `business.control.apply`。native Foreman 通过同等的 `factory business` 命令访问这些入口。来源工具准备完成后，Foreman 使用 `project.resource.ready` 恢复等待中的 Operator。

权限阻塞使用 `business.permission.grant` mailbox 操作或 `factory business permission-grant` CLI。该操作把 grant、revision、control、等待恢复和审计写入同一授权闭环。

退回补充或拒绝时，厂长在原申请的邮箱轮次使用 `business.permission.respond`。操作须提供 `systemId`、`runId`、`unitRunId`、`signalId`、`decision`（`revise` 或 `denied`）、具体的 `reason` 和 `nextStep`。Operator 在同一工位再次执行时，从任务上下文或脚本输入的 `permissionFeedback` 读取决定和下一步，并按实际生效的 Runtime Revision 执行。

Revision 保持 Machine 或 Operator 的业务节点身份不变。运行时控制记录目标、原因、范围和状态，restart 应用时终止目标 UnitRun 或 Machine attempt，平台重新派发失败运行。风险操作进入事件审计，不创建额外的人机审批队列。

## 1. 目的与范围

本文规定平台注入官方 Harness 和脚本 Operator 的独立角色契约、按需主题文件、统一消息口以及反馈和运行时修订边界。

## 2. 依赖

依赖 Bun 文件系统、CtlServer 文件邮箱、官方 Harness、Podman/Kiri 容器运行时和业务 SQLite 状态库。

## 3. 接口

平台生成角色 AGENTS.md 与 contract/*.md，通过只读挂载提供 MAO_PLATFORM_CONTRACT_ROOT，并为 Operator 提供 MAO_OPERATOR_MAILBOX。

## 4. 数据格式

平台契约文件是人类可读 Markdown。产物、物料、反馈和消息使用稳定引用、摘要、血缘和文件摘要。

## 5. 行为

每个容器轮次生成独立契约。业务项目的 AGENTS.md 和文档继续作为项目输入，平台契约不会覆盖它们。

## 6. 错误

不支持的挂载、非固定镜像、错误邮箱参数和越界路径必须拒绝，并返回可诊断错误。

## 7. 验收测试

平台契约行为由 Harness、Foreman、业务运行、legacy mailbox 和 Operator signal 测试覆盖。

## 8. 错误示范与正确示范

错误做法是把平台规则全部拼进业务提示词或拆解 Machine 内部工具。正确做法是使用根角色文件声明边界，按需读取主题文件，并保持 Machine 的业务级身份。

## 9. 风险与注意事项

可信 Foreman 可在受控 root 容器中安装依赖和执行脚本。平台不挂载宿主引擎套接字、不开放宿主网络，并记录风险动作。
