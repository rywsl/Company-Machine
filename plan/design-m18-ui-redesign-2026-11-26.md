# MAO 前端与控制面整合改造计划

日期 2026-11-26。

基线采用当前 main 分支提交 688c603。本文件记录需求拆解、实施顺序、接口契约、实施状态和验收标准。实现已在当前工作树完成并持续校验。

## 1. 现状与约束

当前实现已经具备真实运行状态、Foreman 邮箱、HumanActionCard、Webhook、Podman/Kiri 配置和 MRL 校验能力。主要缺口集中在信息架构、数据契约和用户界面表达。

- Harness 配置、Foreman 对话和页面布局集中在 frontend/src/App.tsx
- 运行时、ACP、宪法和平台设置集中在 frontend/src/components/SettingsPage.tsx
- Foreman 对话在 frontend/src/components/ForemanCopilotDock.tsx
- 审批卡片在 frontend/src/components/PassiveActionCard.tsx
- Harness 文本验证契约在 backend/src/harness-verification.ts
- 前端没有 Markdown、文件选择器、@ 搜索树和审批模态框基础组件
- 持久化运行时更新可能只改变配置，已创建的运行时对象继续使用旧 Provider
- 可信 Foreman 没有平台发布清单提供的生产级默认 digest 镜像
- 宪法页面允许直接编辑 MRL，缺少自然语言中间层

仓库约束如下。

- 不新增依赖
- 控制面不调用 LLM API
- 保留旧数据和无关改动
- 提交或推送前运行 bun run verify:bun
- MRL、实现和验收测试同步更新

## 2. 目标产品结构

### 2.1 全局应用壳

- 左侧 MAO 侧边栏只保留页面导航和连接状态
- 主题切换固定在右上角，使用无文字图标按钮
- Foreman 唤起固定在右上角，使用无文字图标按钮，并显示未处理事项数量
- Compose 页面采用画布与 Foreman 双栏布局
- Foreman 面板默认占约 48vw，桌面端右侧停靠
- 移动端转换为全屏模态面板
- Compose 页面移除重复的文字唤起按钮

### 2.2 设置页面

设置页面改为五张主卡片，每张卡片同时显示当前状态和修改入口。

1. 厂长 Harness
2. Operator Harness
3. 容器运行时、镜像源、沙箱和 ACP
4. 通知与外部 Webhook
5. 宪法自然语言编辑器

高级诊断、内部标识、MRL 编译结果和底层事件放入查看技术详情。

## 3. 统一数据契约

### 3.1 Harness 验证结果

统一返回以下字段。

- state 为 pending、verified、failed 或 cancelled
- reasonCode 为稳定的失败原因码
- reason 为脱敏后的中文说明
- responseKind 为 text、tool、record、secret_request 或 empty
- responseText 保存经过限制和脱敏的文本摘要
- checkedAt 保存验证时间
- requestId 保存异步验证请求标识

前端显示验证中、验证通过、验证失败、缺少凭据、运行时不可用和验证超时。通过条件仍然是临时会话精确返回 MAO-OK。工具调用、记录事件、密钥请求、空文本和其他文本都进入失败状态。

### 3.2 Harness 镜像

镜像字段明确表示容器镜像引用，格式为 registry/repository@sha256:<64 位摘要>。

新增来源信息。

- source 为 platform_default 或 user_override
- architectures 保存支持的架构
- verifiedAt 保存摘要校验时间
- version 保存平台发布版本

平台发布清单维护可信 Foreman 默认 digest、版本、架构、来源和校验时间。测试镜像不能作为生产默认值。

### 3.3 运行时投影

Bootstrap 同时返回 selectedProvider、providerHealth、providerVersion、mirror、sandbox 和 acp。前端状态始终来自 selectedProvider，避免切换到 Kiri 后继续显示 Podman。

### 3.4 @ 引用节点

新增 MentionNode，包含 kind、id、label、summary、children 和 capabilities。新增 GET /api/web/mentions 接口，服务端完成权限裁剪、范围过滤和搜索。

### 3.5 宪法自然语言草案

新增 ConstitutionDraft，包含 naturalText、variables、references、compiledMrl、compiledDigest、diagnostics、status、sourceRevision 和 foremanReconciledAt。

用户编辑 naturalText 和变量按钮。MRL 作为只读编译产物、摘要和证据保存。

### 3.6 审批卡片展示状态

HumanActionCard 增加 priority、presentation、deferredUntil 和 affectedRoutes。现有 claim、answer、cancel 和 evidence 行为保持兼容。

## 4. 分阶段实施

### P0 基线与契约冻结

- 运行 bun run verify:bun
- 运行 bun run --cwd frontend check
- 运行 bun run --cwd frontend build
- 记录 Bootstrap、SSE、Harness 验证、HumanActionCard、运行时和宪法接口
- 更新 spec/system/web-app.md 和相关验收测试
- 定义状态枚举、错误码、迁移字段和用户文案

验收要求是当前基线结果可复现，旧数据格式具备兼容读取策略。

### P1 前端基础组件与中文术语

新增内部组件，不增加依赖。

- IconButton
- Tooltip
- StatusBadge
- MarkdownRenderer
- FilePicker
- MentionPicker
- ActionCardModal
- ScrollPane

Markdown 渲染器使用受限解析器，支持标题、段落、列表、代码块、链接、引用和表格。禁止原始 HTML，链接只允许安全协议。

建立中文术语表，覆盖 session、resident、ACP、trusted container、digest、egress、thinking effort、context window、retry 和 budget。

### P2 应用壳与 Foreman 布局

- 主题切换移到右上角图标按钮
- Foreman 按钮移到右上角图标按钮
- 侧边栏移除主题和 Foreman 操作
- Compose 页面改为画布与 Foreman 右侧双栏
- Foreman 宽度设置为约 48vw
- 非 Compose 页面使用同一套 Foreman 面板
- 移动端使用全屏模态
- 保留 aria-label、键盘快捷键和悬浮提示

验收重点是用户始终能在右上角找到主题和 Foreman，Foreman 面板不会遮挡主要画布内容。

### P3 Harness、运行时和可信镜像

#### P3.1 Harness 配置

基础字段改为用户语言，包含 Harness 名称、模型、Base URL、API Key、运行方式、网络权限、超时、会话预算、每日预算和重试策略。

API Key 提供两个明确入口。

- 用户主动输入，直接写入 Vault
- Foreman 发起资源申请，用户在审批卡中填写

两条路径最终写入同一 Vault 和 Harness profile。

#### P3.2 验证状态

保留异步验证和 SSE 事件，补充状态轮询接口。界面明确说明系统会启动临时 Harness 会话并要求它只返回 MAO-OK。

#### P3.3 Mode

只在支持该语义的角色上显示。

- session 表示每次请求创建一次前台工作会话
- resident 表示 Foreman 作为长期值守进程消费邮箱
- Operator 默认使用 session
- Harness 不支持 resident 时隐藏该选项

当前 profile.mode 尚未完整参与 Foreman 执行，需要补齐服务端行为。

#### P3.4 Max turns

从用户配置界面和公共 API 中移除。

- 旧数据库字段保留兼容读取
- ACP 根据 Harness 声明的能力协商参数
- 上下文压缩交给底层 Harness
- 控制面保留超时、预算和重试策略
- 不支持某项执行参数的 Harness 不接收该参数

#### P3.5 容器运行时

将运行时选择、健康状态、镜像源、沙箱和 ACP 合并到一张卡片。

- Podman 与 Kiri 均可选
- PATCH 后通过统一 RuntimeManager 原子切换
- 同步服务、异步服务、Async Kernel、Harness sandbox 和 CLI 都读取有效 Provider
- 运行时切换后重新探测健康状态
- 中国地区首次安装时通过 GeoIP 选择默认镜像源
- 用户可以覆盖镜像源
- 镜像拉取后继续验证原始 digest
- 未接入持久化镜像源的路径暂时不显示该配置

#### P3.6 可信 Foreman 镜像

- 在部署清单中维护平台默认 digest
- 首次配置显示平台预置
- 用户可以覆盖镜像
- 无法解析默认镜像时显示平台默认镜像待安装
- 禁止使用未固定摘要的可信镜像
- Bootstrap 公开脱敏的版本、架构、来源和校验时间

### P4 @ 引用与 Markdown 对话

#### P4.1 @ 引用

- 每个可引用区域右上角显示小型 @ 图标
- 点击后直接打开 Foreman 并附加引用
- 输入框输入 @ 时打开树形面板
- 支持搜索、展开、键盘导航和多选
- 根据当前工厂、生产单元、项目和权限过滤结果
- 已选引用继续显示为可删除 Chip
- 原有快捷引用按钮复用同一引用模型

#### P4.2 Markdown

Foreman 输出统一使用 Markdown 渲染。

- 标题和段落使用项目字体和间距
- 代码块使用项目代码背景
- 表格支持横向滚动
- 链接显示安全提示
- 工具调用和证据链保持折叠状态
- 事件日志和审批卡片中的长文本使用同一渲染器

### P5 宪法自然语言中间层

- 新增自然语言草案接口
- Foreman 负责将自然语言草案编译为 MRL
- 内核负责 MRL 静态校验和编译结果验证
- Foreman 在提交前检查自然语言、变量、引用和 MRL digest 一致
- 参数以可点击按钮形式编辑
- 参数可以绑定 @ 引用
- 用户只编辑自然语言和参数
- MRL 作为只读编译结果出现在技术详情和证据中
- 移除看板和设置页中的 MRL 文本编辑框
- 移除打开底层 MRL 编辑器按钮
- 移除面向普通用户的 MRL Playground
- 旧 MRL 记录保留为历史编译快照

历史 MRL 无法可靠自动生成完整自然语言语义。迁移时保留原始 MRL 和 digest，并要求用户创建新的自然语言草案。

### P6 看板、审批卡片与通知

#### P6.1 看板

将指标卡改为真实导航入口。

- 当前运行进入运行列表并筛选运行中
- 完成运行进入运行列表并筛选已完成
- 生产单元进入工厂拓扑
- 异常进入日志并筛选异常
- 待处理事项进入审批卡片列表
- 宪法进入自然语言宪法页面

继续使用 Bootstrap、业务运行、日志和图接口。必要时扩展 Bootstrap 增加带来源时间和跳转目标的 DashboardReadModel。

#### P6.2 审批卡片

- 看板只显示标题、状态、影响范围和一个主要动作
- 在线时通过 SSE 自动弹出模态卡片
- 模态卡片支持处理、暂时跳过、取消和查看证据
- 暂时跳过记录延后时间并进入队列
- 卡片支持键盘焦点管理
- 同时只弹出一张卡片
- 离线时保留收件箱摘要
- Foreman 对话中保留关联卡片入口，避免重复渲染完整卡片
- 卡片过期、恢复、失败和完成都更新右上角通知数量

#### P6.3 外部通知

复用已有 Delivery Webhook 能力，增加 human-action.created、human-action.resolved、business-run.failed、business-run.completed、foreman.failed 和 constitution.applied 事件。

增加投递状态、重试、取消和最近错误展示。所有事件继续执行权限过滤和敏感信息脱敏。

### P7 文件选择器与日志工作区

#### P7.1 文件和目录选择

抽象统一选择器供项目导入和业务包导入使用。

- 文件选择使用自定义拖放面板
- 目录选择优先使用 showDirectoryPicker
- 浏览器能力不足时使用隐藏的目录上传回退方案
- 选择结果显示文件数量、目录名称和摘要
- 保留 CAS 引用作为折叠的高级入口
- 移除要求用户手写本地路径的主流程
- 目录和文件结果经过路径、大小和扩展名校验

#### P7.2 日志

- 分类按钮移动到日志列表顶部
- 日志列表独立滚动
- 日志详情独立滚动
- 分页按钮固定在日志表底部
- 保持当前选中事件
- 分类切换后重置分页游标
- SSE 只更新列表游标，不重置当前详情
- 详情支持 Markdown、证据链和 @ 引用
- 后端日志分页同时支持 older 和 newer 游标

### P8 完整验收

每个阶段都执行前端检查和相关后端专项测试，最终执行：

    bun run --cwd frontend check
    bun run --cwd frontend build
    bun run verify:bun

重点验收场景如下。

- Harness 只返回文本时显示验证通过
- 返回工具调用、空文本或错误文本时显示验证失败
- 用户主动输入 API Key 能写入 Vault
- Foreman 发起的凭据卡片能完成同一配置流程
- 默认可信 Foreman digest 能自动加载并校验
- Podman 与 Kiri 切换后状态、健康探针和实际启动路径一致
- 中国地区默认镜像源生效，手动覆盖也生效
- @ 搜索支持树形拓扑、搜索、权限过滤和多选
- Foreman Markdown 输出正确渲染
- 自然语言宪法可以编译、校验、签批和应用
- 页面中不存在人工编辑 MRL 的入口
- 在线审批卡片自动弹出，暂时跳过后可以恢复
- 文件和目录导入不依赖手写路径
- 日志列表和详情可以分别滚动
- 看板四类运行指标均可进入对应管理页面
- Webhook 可以接收审批、运行和 Foreman 状态事件

## 5. 需求对应关系

- 需求 1、11 对应 P3
- 需求 2 对应 P2
- 需求 3 对应 P3
- 需求 4、12 对应 P4
- 需求 5、14 对应 P5
- 需求 6 对应 P1、P2
- 需求 7、10、15 对应 P6
- 需求 8、9、13 对应 P7

实施顺序先冻结数据契约和验收标准，再建设基础组件和页面布局，随后迁移 Harness、运行时、引用、宪法、审批、文件和日志功能，最后完成真实运行链路验收。

## 6. 当前实施记录

已落地的闭环包括右上角主题与 Foreman 入口、桌面端约 48% 宽度的 Foreman 面板、受限 Markdown 渲染、树形 @ 引用、文件和目录拖放选择、日志双滚动区域、在线审批模态卡片、看板导航指标、中文 Harness 配置、Podman/Kiri 热切换、镜像源配置、Harness 文本验证结果、自然语言宪法草案、只读 MRL 编译证据以及审批和 Foreman 外部 Webhook 事件。

控制面已提供 `GET /api/web/mentions`，返回经过权限和范围投影的树形引用节点并支持搜索。同步和异步 Bootstrap 都返回 DashboardReadModel、当前平台运行时、Podman/Kiri 状态和可信 Foreman 镜像元数据。旧数据库中的 `max_turns` 字段继续兼容读取，新的前端表单和 Harness 执行请求不再把它作为控制面参数，上下文压缩和轮数策略交给底层 Harness 能力协商。

验证记录如下。

- `bun run --cwd frontend check` 通过。
- `bun run --cwd frontend build` 通过。
- `bun run backend:check` 通过。
- 完整 `bun run verify:bun` 通过 760 项业务验收、18 项策略验收、726 项 MRL 检查，并完成前后端 TypeScript 与 Web 构建。

可信 Foreman 的生产镜像 digest、版本、架构和校验时间由部署环境通过 `MAO_TRUSTED_FOREMAN_IMAGE`、`MAO_TRUSTED_FOREMAN_VERSION`、`MAO_TRUSTED_FOREMAN_ARCHITECTURES` 和 `MAO_TRUSTED_FOREMAN_VERIFIED_AT` 注入。未注入生产 digest 时，界面明确显示平台默认镜像待部署，测试镜像不会被当作生产默认值。

