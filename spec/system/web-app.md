# Web 工厂、编排与用户操作

## 1. 目的与范围

Web App 让用户在一个工厂中接入项目、与厂长协作、编辑与运行业务图、核验资产及交付。工厂和生产单元是对业务系统及已接入 Registry 产线的视图。执行、权限和生产事实由控制面持久化。界面不根据工具提示、会话文本或节点排列推测业务结果。

用户流程见[首次运行](../../docs/zh-CN/getting-started.md)。本文限定 Web 读写和交互行为。执行约束见[厂长](foreman.md)、[Operator](operator.md)和[运行时](runtimes.md)。

## 2. 依赖

- 实现：`frontend/src/components/A2AConnections.tsx#A2AProvider`
- 实现：`frontend/src/components/A2AConnections.tsx#A2ASettings`
- 实现：`frontend/src/components/A2AConnections.tsx#grantAction`

- 实现：`frontend/src/components/ExecutionHosts.tsx#ExecutionHosts`
- 实现：`frontend/src/components/HostBindings.tsx#HostBindings`
- 实现：`frontend/src/components/HostBindings.tsx#approvedAccounts`
- 实现：`frontend/src/components/HostBindings.tsx#registrationTitle`
- 实现：`frontend/src/components/HostBindings.tsx#browserTaskTitle`
- 实现：`frontend/src/components/RecoveryInbox.tsx#reviewAction`
- 实现：`frontend/src/components/GitConnections.tsx#gitHostKey`
- 实现：`frontend/src/components/GitConnections.tsx#gitGrant`
- 实现：`frontend/src/components/HostBindings.tsx#bindingScope`
- 实现：`frontend/src/components/ForemanSessions.tsx#conflictActions`
- 实现：`frontend/src/components/ForemanSessions.tsx#delta`
- 实现：`frontend/src/components/GitConnections.tsx#GitConnections`
- 实现：`frontend/src/components/RecoveryInbox.tsx#RecoveryInbox`
- 实现：`frontend/src/components/ForemanSessions.tsx#delta`
- 实现：`frontend/src/components/ForemanSessions.tsx#SessionList`
- 实现：`frontend/src/components/ForemanSessions.tsx#ConflictReview`
- 实现：`frontend/src/components/ResourceLineage.tsx#ResourceLineage`
- 实现：`frontend/src/lineage.ts#lineageQuery`
- 实现：`frontend/src/lineage.ts#lineageVersion`
- 实现：`frontend/src/lineage.ts#lineageNode`
- 实现：`frontend/src/lineage.ts#lineageRelation`
- 实现：`frontend/src/foreman-talk-history.ts#sessionTranscript`
- 实现：`frontend/src/foreman-draft.ts#createForemanDrafts`
- 实现：`shared/locales.ts#locales`
- 实现：`shared/locales.ts#deletionPhrase`
- 实现：`frontend/src/locale.ts#LocaleContext`
- 实现：`frontend/src/i18n.ts#formatMessage`
- 实现：`frontend/src/translations.ts#tr`
- 实现：`frontend/src/translations.ts#constitutionText`
- 实现：`frontend/src/action-messages.ts#actionMessages`
- 实现：`frontend/src/components/workbench-connection.ts#browserTabTitle`
- 实现：`frontend/src/components/workbench-connection.ts#workbenchError`
- 实现：`shared/api-messages.ts#apiMessageKey`
- 实现：`shared/api-messages.ts#localizedApiMessage`
- 实现：`backend/src/business-recycle.ts#planChange`
- 实现：`frontend/src/App.tsx#App`
- 实现：`frontend/src/App.tsx#Dashboard`
- 实现：`frontend/src/App.tsx#ComposePage`
- 实现：`backend/src/factory-workarea-counts.ts#factoryWorkareaCountsQuery`
- 实现：`backend/src/factory-workarea-counts.ts#factoryWorkareaCounts`
- 实现：`frontend/src/components/ReferenceChipBar.tsx#AskForemanButton`
- 实现：`frontend/src/App.tsx#HumanActionCardsPanel`
- 实现：`frontend/src/App.tsx#ConstitutionDrawer`
- 实现：`frontend/src/api.ts#sendConstitutionToForeman`
- 实现：`frontend/src/App.tsx#HarnessConfigPanel`
- 实现：`frontend/src/components/PassiveActionCard.tsx#PassiveActionCard`
- 实现：`frontend/src/harness-settings.ts#harnessKeyChoice`
- 实现：`frontend/src/harness-settings.ts#harnessCredentialAnswer`
- 实现：`frontend/src/api.ts#getHarnessCredentialOptions`
- 实现：`backend/src/harness-credential-card.ts#harnessCredentialPrompt`
- 实现：`backend/src/harness-credential-card.ts#harnessCredentialOptions`
- 实现：`backend/src/harness-credential-card.ts#prepareHarnessCredential`
- 实现：`frontend/src/harness-settings.ts#credentialDraft`
- 实现：`frontend/src/harness-settings.ts#harnessChanged`
- 实现：`frontend/src/harness-settings.ts#containerNetwork`
- 实现：`frontend/src/App.tsx#visibleMaoTop`
- 实现：`frontend/src/App.tsx#AssetsPage`
- 实现：`frontend/src/foreman-draft.ts#createForemanDraft`
- 实现：`frontend/src/foreman-talk-history.ts#foremanAppendScope`
- 实现：`frontend/src/api.ts#subscribeToWorkspaceEvents`
- 实现：`frontend/src/foreman-talk-history.ts#foremanConversation`
- 实现：`frontend/src/foreman-talk-history.ts#newForemanBoundary`
- 实现：`frontend/src/components/ForemanCopilotDock.tsx#timelinesForReplies`
- 实现：`frontend/src/components/ForemanCopilotDock.tsx#collectForemanTimeline`
- 实现：`frontend/src/components/ForemanTrace.tsx#ForemanTrace`
- 实现：`frontend/src/components/ReferenceChipBar.tsx#referenceKindLabel`
- 实现：`frontend/src/components/MentionPicker.tsx#remoteMentionTree`
- 实现：`frontend/src/status-labels.ts#statusLabel`
- 实现：`frontend/src/status-labels.ts#runTriggerLabel`
- 实现：`frontend/src/status-labels.ts#improvementDecisionLabel`
- 实现：`frontend/src/foreman-turn-presentation.ts#foremanReasonLabel`
- 实现：`frontend/src/components/WorkareaIntegrations.tsx#WorkareaIntegrations`
- 实现：`frontend/src/components/ForemanHistoryList.tsx#ForemanHistoryList`
- 实现：`frontend/src/api.ts#getForemanHistory`
- 实现：`frontend/src/api.ts#resetForemanSessions`
- 实现：`frontend/src/api.ts#sendTalk`
- 实现：`backend/src/foreman-attachments.ts#readWebTalk`
- 实现：`backend/src/foreman-history.ts#foremanHistoryPage`
- 实现：`backend/src/sqlite-business-indexes.ts#sqliteTalkInbox`
- 实现：`backend/src/web-windows.ts#assetTypeCondition`
- 实现：`backend/src/factory-run.ts#factoryRunPlan`
- 实现：`backend/src/factory-run.ts#factoryJoinDecision`
- 实现：`backend/src/factory-run.ts#factoryHistory`
- 实现：`frontend/src/components/FactoryJoin.tsx#FactoryJoinSettings`
- 实现：`frontend/src/components/FactoryJoin.tsx#FactoryRunRecords`
- 实现：`frontend/src/types.ts#Graph`
- 实现：`frontend/src/api.ts#authHeaders`
- 实现：`frontend/src/api.ts#getRecentBusinessRuns`
- 实现：`frontend/src/components/BusinessRunParameters.tsx#BusinessRunParameters`
- 实现：`backend/src/business-run-parameters.ts#businessRunParameters`
- 实现：`backend/src/web-windows.ts#assetWindowQueries`
- 实现：`backend/src/web-asset-content.ts#hasAssetContent`
- 实现：`backend/src/web-asset-content.ts#webAssetContent`
- 实现：`backend/src/async-db.ts#webAssetById`
- 实现：`backend/src/web-windows.ts#runWindowQueries`
- 实现：`backend/src/web-windows.ts#runStatusQuery`
- 实现：`frontend/src/api.ts#subscribeToEvents`
- 实现：`frontend/src/components/ForemanCopilotDock.tsx#ForemanCopilotDock`
- 实现：`frontend/src/components/ActionCardModal.tsx#ActionCardModal`
- 实现：`frontend/src/components/BrowserAuthorizationCard.tsx#authorizationStageLabel`
- 实现：`frontend/src/components/BrowserAuthorizationCard.tsx#isAuthorizationStage`
- 实现：`frontend/src/components/BrowserAuthorizationCard.tsx#BrowserAuthorizationCard`
- 实现：`frontend/src/components/BrowserWorkbench.tsx#ChromeWorkbench`
- 实现：`frontend/src/components/BrowserWorkbench.tsx#RemoteDialog`
- 实现：`backend/src/browser-authorization.ts#BrowserAuthorizations`
- 实现：`frontend/src/components/ProjectUploadPicker.tsx#ProjectUploadPicker`
- 实现：`frontend/src/project-upload.ts#projectUploadFiles`
- 实现：`frontend/src/api.ts#answerProjectUpload`
- 实现：`frontend/src/components/ForemanPlanCard.tsx#ForemanPlanCard`
- 实现：`frontend/src/WorkareaGraphReleases.tsx#WorkareaGraphReleases`
- 实现：`frontend/src/WorkareaGraphReleases.tsx#graphForEditing`
- 实现：`backend/src/web-production-view.ts#webProductionView`
- 实现：`frontend/src/components/ProductionGraph.tsx#productionCanvas`
- 实现：`frontend/src/components/ProductionGraph.tsx#ProductionDetails`
- 实现：`frontend/src/components/RunWorkLog.tsx#groupCalls`
- 实现：`frontend/src/foreman-turn-presentation.ts#mergeForemanTurn`
- 实现：`frontend/src/foreman-turn-presentation.ts#faultPresentation`
- 实现：`frontend/src/foreman-turn-presentation.ts#waitActionReason`
- 实现：`frontend/src/App.tsx#BusinessRunsPanel`
- 实现：`frontend/src/App.tsx#AssetFilePreview`
- 实现：`frontend/src/api.ts#getAssetContent`
- 实现：`frontend/src/components/AssetPreview.tsx#AssetContentPreview`
- 实现：`frontend/src/components/AssetPreview.tsx#AssetPreviewDialog`
- 实现：`frontend/src/components/AssetPreview.tsx#StructuredPreview`
- 实现：`frontend/src/WorkareaBusinessPackage.tsx#BusinessPackagePanel`
- 实现：`frontend/src/components/SettingsPage.tsx#SettingsPage`
- 实现：`frontend/src/components/BrowserWorkbench.tsx#BrowserViewport`
- 实现：`frontend/src/components/chrome-projection.ts#fitChromeFrame`
- 实现：`frontend/src/components/chrome-projection.ts#chromeFramePoint`
- 实现：`frontend/src/components/HarnessMaintenance.tsx#HarnessMaintenance`
- 实现：`frontend/src/components/HarnessMaintenance.tsx#useLocalHarnesses`
- 实现：`frontend/src/api.ts#getLocalHarnesses`
- 实现：`frontend/src/api.ts#upgradeHarness`
- 实现：`frontend/src/components/MachineGatewaySettings.tsx#MachineGatewaySettings`
- 实现：`frontend/src/components/ScheduledTasks.tsx#ScheduledTasks`
- 实现：`backend/src/server.ts#createApp`
- 实现：`backend/src/constitution-governance.ts#describedConstitution`
- 实现：`backend/src/constitution-governance.ts#constitutionChangeRequest`
- 实现：`backend/src/constitution-governance.ts#constitutionProposal`
- 实现：`backend/src/constitution-governance.ts#constitutionDraftUpdate`
- 实现：`backend/src/constitution-governance.ts#webConstitution`
- 实现：`backend/src/constitution-text.ts#basicConstitutionText`
- 实现：`backend/src/registry-line-activity.ts#registryLineActivity`
- 实现：`backend/src/sqlite-business-indexes.ts#ensureRegistryRunIndexes`
- 实现：`backend/src/async-server.ts#createAsyncApp`
- 实现：`backend/src/event-stream.ts#eventStreamResponse`

## 3. 接口

两种存储入口的首屏快照均返回 `languagePreferences`，只包含工厂的 `uiLocale`、`promptLocale` 和当前访问者的 `canManage`。界面根据该标记决定是否同时写入平台设置，写入权限仍由原平台设置接口验证。

Bun 服务提供编译后的 Web 页面和 HTTP API。`factory web` 固定绑定回环地址。管理 API 启用认证后，Web 客户端附带 Bearer 凭据，写操作还需 `x-mao-csrf` 和合法来源。服务端按角色、业务系统及项目范围验证请求，包含详情、附件、操作和事件。平台运行时的管理能力保留给管理员。

| 场景 | Web 使用的接口 |
| --- | --- |
| 首屏和导航 | `GET /api/web/bootstrap`、`GET /api/web/graph?scope=factory`、`GET /api/web/graph?scope=workarea&workarea={id}` |
| 事件和历史 | `GET /api/v1/events?cursor={seq}`、`GET /api/web/foreman/history`、`GET /api/web/foreman/timeline`、`GET /api/web/assets/page`、`GET /api/web/logs/page` |
| 厂长消息与引用 | `GET /api/web/mentions`、`GET /api/web/talk`、`POST /api/web/talk`。受限对话提交 `business_system_id` 或 `project_id` 及授权范围内的 `references`。 |
| 工厂宪法 | `GET /api/v1/constitution` 读取正文与草案。已认证管理员用 `PUT /api/v1/constitution/drafts` 单独提交 `change_request`（修改方案）或使用 `natural_text` 提交完整草案。入队响应中的 `message` 和 `foremanTurn` 对应同一次厂长对话。 |
| 计划和会话 | `POST /api/v1/foreman/sessions/reset` 新建会话，`PATCH /api/v1/foreman/plan-mode` 切换计划模式。在 `/api/v1/foreman/inbox/{id}` 下读取 `plan`、提交 `plan/execute` 或操作 `pause`、`resume`、`cancel`。 |
| 项目及绑定 | 厂长上传卡使用 `POST /api/v1/human-actions/{id}/claim` 和 `POST /api/v1/human-actions/{id}/answer`。工位绑定使用 `PATCH /api/v1/business-systems/{id}/units/{unit}/binding`。项目密钥写入和来源工具就绪分别使用 `/api/v1/secrets/requests/{id}/value`、`/api/v1/secrets/requests/{id}/ready`。 |
| 图和运行 | 在 `/api/v1/business-systems/{id}` 下使用 `graph/releases`、`run-input-candidates`、`runs`、`runs/{run}/diagnosis` 和 `runs/{run}/work-log`。在 `/api/v1/runs/{run}` 下调用 `dispatch`、`pause`、`resume`、`cancel` 或 `retry`。 |
| 设置与维护 | `/api/web/harnesses` 及其 `configure`、`discover-models`、`verify` 子路由，`/api/v1/platform/settings`、`/api/web/settings/scheduled-tasks`、`/api/v1/foreman/sessions/reset`。 |
| 回收与恢复 | `DELETE /api/v1/business-systems/{id}`、`GET /api/v1/recycle-bin`、`POST /api/v1/business-systems/{id}/restore`。 |

## 4. 数据格式

- `Graph` 含 `scope`、`id`、`title`、`nodes`、`edges` 和可选 `metadata`。工厂节点类型仅为 `workarea`。单元内仅有 `operator` 和 `machine`。节点包含标识、分组、名称、位置和可用的状态与绑定信息。输入、输出、校验及交付放入关系或详情。
- 边包含 `id`、`source`、`target`、`kind` 和可选的条件、状态与元数据。只渲染有事实依据且两端可见的边。工厂连线与单元内依赖分开处理。
- 创建运行时分别提交 `parameters`、`raw_inputs` 和 `upstream_inputs`。参数按生效图声明的类型与约束校验。模式为 `debug` 或 `start`。详情按运行、工位、尝试和会话关联输入、输出、错误及等待记录。
- 计划卡按 `inboxId` 和 `version` 识别计划。提交执行请求带当前版本。消息和时间线通过收件轮次关联。状态、时间与文本增量来自服务端记录。
- 厂长面板读取当前账号在工厂内有权查看的全部会话。历史、工具及邮箱时间线、继续和重试请求均不附加当前生产单元筛选。历史接口仍按当前权限和调用方显式指定的 `business_system_id`、`project_id` 筛选会话，以原始轮次创建时间和标识倒序分页。默认每页 30 条，最多 100 条，返回 `items` 和 `nextCursor`。每项含原始消息、追加消息、回复和轮次状态；计划及其执行轮合并为一项。已取消的会话附重试资格，重试时再次检查权限和来源。历史涵盖所有状态，不受最近对话条数和取消时间限制。
- 首屏的 `constitution.naturalText` 对应当前宪法，未签署修订时使用内置基本宪法。宿主签署后，按账本的提案 ID 和摘要读取提案保存的完整修订正文。旧提案可从原始完整草案、提案摘要或已知规则恢复文字说明。修改方案和待签草案不覆盖首屏正文。
- `POST /api/web/talk` 的纯文本消息继续使用 JSON。带附件时使用 `multipart/form-data`，唯一的 `message` 字段是包含 `text`、可选范围、引用和附加轮次的 JSON 字符串，每个文件各占一个 `files` 字段。允许只发附件。客户端不能通过指定归档摘要取得文件访问权。
- 本地项目请求为 `foreman_question`，带 `payload.input=project_upload`。答复采用 `multipart/form-data`，包含 `claim_token`、逐个上传的 `files` 和顺序对应的相对路径 `paths`。拒绝直接提交摘要、宿主路径或文本答案。
- 资产按实际的物料与产物类型展示摘要、文件引用、来源、血缘和可用的验证信息。公开字段隐藏宿主路径、凭据及私有元数据。项目和业务引用须在当前授权范围内可解析。
- 资产列表与详情在有正文时提供「预览内容」。用户打开独立窗口后才读取该资产。切换资产或关闭窗口会取消未完成的读取。正文与文件附件共用预览窗口，支持返回原页面、失败重试及键盘关闭。结构化正文与可解析的 JSON 附件按字段分组，简单记录显示为表格，复杂条目可展开嵌套字段，保留 JSON 视图。未经声明的字段原名、标识和值均保留，不依据字段名推断用途。顶层 `$preview.version=1` 可声明 `labels`（字段名到纯文本的映射）、`groups[组名]`（行内的 `title`、`body`、`link` 字段及 `linkLabel` 文案）和 `summary`（摘要对象的字段名）。摘要最多列出八个数值或布尔值，包括零、负值和假。声明只引用当前文档自身的字段，不能提供 HTML、表达式或跳转目标。未知版本作为普通数据展示，JSON 视图保留声明。正文字符串按纯文本展示，只有合法且不带凭据的 HTTP(S) 地址可以跳转。超限的正文明确标注为部分预览。

## 5. 行为

管理员在设置中开启[外部 Agent 连接](a2a.md)申请或主动添加连接。待核验申请弹窗显示首条消息、卡片自述与凭据指纹。选择稍后可从设置恢复处理，批准时默认仅交流。展开已连接条目可以检查授权、评价并撤销。

主机授权区只在远程执行已启用时显示。浏览器、Git 与 Harness 的账号下拉列表只提供就绪主机在所选业务范围和动作下登记的资源。选定范围失效时立即清空选择，重新选择前禁止保存绑定和设为主业务空间。原范围恢复后仍需手动选择。保存和替换主机均绑定目标设备的当前登记版本。未登记或失效的登录不能通过手填资源编号启用。Machine 的 GPU 预留通过管理 API 设置。替换主机检查原绑定版本，仅允许已经撤销的普通授权。账号列表区分具名会话、工位执行和工位浏览器的具体动作，选定后同步显示授权动作。远程 Git 连接限定已授权主机、分支和读写动作。登记失效时阻止保存，不自动改用管理主机。Git 客户端令牌与出站登录分开操作，敏感输入不会进入持久化前端状态。裁决区读取两个不可变修订的目录，按文件展开文本差异。外部 Git 分支竞争只可保留、要求修改或升级人工，裁决不触发推送。业务发布和历史回滚同时校验业务图与资源摘要。管理入口的待核对事项区分 Git 远端核验、Webhook 收据、浏览器表单提交和工位恢复，默认不重新排队。

界面语言和提示词语言可分别选择简体中文、英语、日语、韩语、法语、德语、西班牙语、巴西葡萄牙语和俄语。设置页用两组原名选项。语言标识、指南目录和删除确认模板由 `shared/locales.ts` 统一登记。浏览器内有效的明确选择优先于平台默认值，缺省使用简体中文。可管理平台设置的账号修改界面语言时同步更新平台默认值，未取得平台设置的受限账号只切换当前浏览器，不能借此修改提示词语言。

组件按当前界面语言渲染标题、控件、读屏标签、日期和状态。只对应用定义的文案做一次参数替换，不改写已渲染的 DOM 文本。仅在事项类型、参数和平台模板一致时翻译内置文案。授权工作台使用本地化的授权页签和操作提示。普通网页标题、用户填写的事项内容、用户对话、原始工具输出、未声明字段名和自定义宪法保留原文。内置宪法仅在来源和原文均匹配内置版本时提供译文，保存及签署依据仍为实际提交文本。

输入框、下拉框、文本域和操作按钮跟随明暗主题，键盘操作时提供可见焦点。模型选择、网关端口和对话输入由外层控件显示焦点。复选框与单选框按选项尺寸显示。Git 连接将仓库选择与刷新、名称与新建分别对齐，窄屏允许换行。刷新与提交显示进行中状态，收起令牌区后隐藏一次性令牌。设置页在窄屏将 Harness 名称与运行位置、状态开关分行显示。设置保存期间禁用状态开关。

厂长对话的 `@` 选择器读取当前授权范围的引用树，在浏览器内按界面语言筛选。仅对根节点和直接下属分组中标识与原文匹配的内置文案提供译文。用户节点的名称、摘要及选择后提交的引用保持原样。

宪法签批卡仅为自动填入的摘要记录 `payload.summary_template`，区分厂长提交和普通提案。浏览器核对标记和完整文案后显示译文。手填摘要和没有标记的历史卡保留原文。

设置中的 Harness 表格按有效运行位置显示操作。本机行自动检查安装情况，可以重新检测和下载缺少的组件。容器行可以直接升级，显示进度与结果。未启用的程序也可检查和安装，下载不改变启用状态。同步供应商目录时保留所选 Harness 和已填写的模型 ID，同协议的候选模型不按名称推断结果隐藏。连通性检查仍由正式 Harness 执行。

### 导航、图与布局

看板、节点详情、运行、事项卡、业务包、入站请求和出站投递使用统一的状态译名。厂长会话中的已知原因码显示对应说明，与轮次状态重复的说明只显示一次。业务包的「验收通过」与单次调用的「已完成」分别表示各自的结果。状态翻译仅用于展示，权限、按钮可用性和请求参数仍使用原始枚举。未识别的扩展值保留原文。

看板、资产、日志和设置使用浏览器原生页面滚动，滚动范围随当前可见内容变化。长页面到底时，最后一个面板下方保留 16 像素边距。内容能在一屏内放下时，页面无需滚动。切换页面和关闭弹层后，隐藏浮层的位置不延长滚动范围。看板的「最近已处理事项」收起后，历史卡片不再占用布局高度。编排和浏览器工作台按可见视口高度布局，列表、对话和画布保留各自的滚动或平移操作。

看板的宪法卡片仅显示标题和现行正文。单击卡片打开空白的两行修改方案输入框，最多 2000 字。「发送给厂长」只提交一次，成功后关闭卡片并打开工厂对话，失败保留输入。免登录本机通过普通对话引用当前宪法讨论方案。已认证管理员的方案绑定当前版本和厂长轮次，厂长提交修订后的完整自然语言正文和对应规则，经校验后生成签批卡。签批要求与设置页的完整草案流程一致。

1. 看板、编排、资产、日志和设置构成主要导航。厂长和浏览器工作台可从全局入口打开。桌面侧栏按 MAO 按钮的停靠侧展开，主内容随之让位。浏览器保存主题、展开状态、停靠侧和按钮位置。首次打开、拖动结束和调整窗口时将按钮限制在可见区域。宽度不超过 720 像素时，按钮固定在左上角，选择页面后自动收起。收起的侧栏不接收键盘焦点。展开时聚焦当前菜单，侧栏内按 Esc 或点击关闭时焦点回到 MAO。看板项目资源为空时显示「暂无资源请求」，有请求时才提供详情入口。
2. 工厂卡片按权限统计关联项目，并按工位去重统计处于 `running` 的 Operator 或 Machine。看板的当前运行汇总可见工位。选择运行中或未运行筛选时同步过滤连线。单击看摘要，双击进入生产单元，通过返回操作切回工厂。两个层级互斥。
   工厂总图和初始化数据共用同一查询。业务系统节点按可见项目分别取最新运行和最新正式产物，均按创建时间及标识降序确定。仅当最新运行处于 `running` 且所有可见工位均在等待资源时，`recent_status` 显示 `waiting_resources`。已完成工位的同项目 `artifact://` 输出才可用于 `latest`，已冻结生产契约还需当次 Machine 产物登记和生产回执。排除输入物料、项目源码和未交付草稿。仅返回脱敏后的标题、摘要或产物类型，最多 200 字符。无对应记录时保留原空值展示。Registry 产线的既有信息不受影响。
3. 拖动按缩放比例换算。节点位置、平移和缩放按画布独立保存。仅整理布局不会改变依赖。用户可在版本编辑中明确采纳布局。业务系统图来自已保存的业务记录，受治理的 Registry 产线按 Line、Station 和实际绑定投影。
   已声明生产架构时，工作区图通过 `metadata.productionView` 补充可见工位的当前主 Machine、其他 Machine、实际生效的技能、未撤销的资源绑定、职责、设计与端口。输出必交条件合并系统、工位及下游要求。资源仅展示绑定名与类别，可见机器绑定可带标识，不公开凭据值、浏览器账号标识或技能文件。展示数据不写入执行依赖、发布快照或导出包。
   生产架构画布仅显示 Operator 和主 Machine 节点，按依赖顺序连接。点击任一节点后在侧栏查看输入、输出、验收条件、生效技能、资源、工位设计和历史。宽度不超过 720 像素时工位纵向排列，窄屏与宽屏分别保存位置和缩放。共享同一 Machine 的工位各自显示绑定，引用时使用真实 Machine 标识。侧栏区分当前主 Machine 与系统其他 Machine，展开历史版本仅列出同一工位已发布的旧版记录，缺少设计的历史版本不借用当前说明。
   Registry 工厂图按产线全名和短名合并旧运行与未回收的关联业务运行。总数和异常数在数据库分组统计，单条产线详情只读最近状态。最新运行按创建时间和原有 ID 地区排序决定；同一时间的候选不重复计数。工厂图权限范围和完整历史接口保持不变。
4. 版本列表通过 `canEdit` 控制编辑入口。只读用户、已声明生产架构的系统、工厂总览和 Registry 产线保持浏览模式。可编辑用户可新增依赖或重连端点。新边默认传递物料，重连保留边类型与条件。拒绝重复和循环依赖。首次发布前从同一版本响应读取 `baseGraph` 和 `baseRevision`，没有有效基线时只能浏览。已发布时按生效版本读取图，保存普通图草案和回滚时通过 `expectedRevision` 校验。过期冲突保留本页编辑。更改离线样本后必须先保存草案。发布验证基线和依赖，回滚从历史版本建立新版本。既有运行保留创建时的工位和依赖。

### 项目、配置与厂长

1. 看板和生产单元不提供直接接入项目的按钮。用户在厂长对话中说明目标，可附仓库链接。已有生产单元沿用当前范围。只有厂长请求本地项目时弹出上传卡，用户可选择文件夹或多个文件，暂时关闭后可从原对话或待处理事项重开。浏览器过滤私密配置和依赖目录，保留项目内的相对路径。「上传并继续」只答复原请求，按原授权继续。业务包导入独立保留。项目登记时仓库地址排除凭据、查询串与片段，项目、业务关系和厂长任务需保持一致。移除最后的仓库来源时必须保留有效需求。版本化来源发布校验当前摘要，保留历史，激活前检查归档。
2. 厂长和 Operator 分别保存 Harness、模型及适用的效果与上下文设置。本机模式可选「使用本机登录」或「配置 API Key」，本机登录不注入部署密钥，已有端点和密钥的本机配置重新打开时保留其凭据来源。托管连接可配置接口类型、地址、密钥来源和模型。用户可复用已有凭据、主动写入保险箱或等待资源卡。只展示脱敏状态。保存、同步模型、验证和真实调用分别报告结果。Operator 详情区分要求的绑定和实际生效的配置。脚本只读，修改交给厂长处理。
3. 节点、资产、运行及日志可通过引用加入对话。输入 `@` 时从可访问实体中选择。提交消息只确认入队。未配置厂长时给出配置入口。队列、运行中会话和历史记录按轮次展示。回复增长时跟随底部，用户上滚时保留阅读位置。工具记录按需展开，并仅展示经过处理的参数、结果和变更证据。
   - 点击生产单元标题左上角的 `@` 打开厂长对话，将当前单元加入已有草稿。重复点击只保留一份引用，用户确认发送前不提交消息。业务系统引用携带对应的业务标识，Registry 产线引用不指定业务系统。
   - 每条厂长输出只保留本段的时间和「复制」，整轮末尾不再重复显示操作栏。用户消息保留独立的时间和复制按钮。
   - 实时对话和历史对话按同一规则合并工具调用，按界面语言显示类型与状态。中文界面将工具的 `completed` 显示为「已完成」，保留执行中、失败、拒绝和取消的区别。邮箱受理与工具待处理分别显示，邮箱失败时可展开查看错误码。引用类型按界面语言显示，工具名、操作标识、用户文本和原始回执保持原值。
   - 工厂和生产单元共用一个厂长面板。切换单元及等待业务图加载时保留当前会话、队列、运行状态、流式回复、计划和工具记录。单元的业务图、日志和资产仍按所在单元读取。新消息默认使用当前业务上下文，引用指定的业务对象可改变目标范围。附加对话、计划修改及历史续聊沿用原轮次的归属，包括从工厂发起且尚未指定单元的轮次。
   - 「历史对话」在厂长面板内展开列表，每行展示标题、状态和时间。选择一项后收起列表，只在对话区展示对应会话。连续发送时沿用该会话的范围和收件箱，已执行计划优先使用执行轮。多次回复时分别显示各条正文，工具及邮箱记录按时间归入对应回复，避免重复显示先前的流式内容。可返回当前对话。已取消会话可查阅，有重试资格时可通过原重试接口重新入队。
   - 「＋ 新建」按当前范围新建具名会话。切换后分别保留未发文本、文件、引用、历史选择和附加目标。流式消息仅在收件箱归属可证实时显示。裁决会话可查看案件并提交指定候选的决策，案件代次变化时需重新核对。普通消息不得发往裁决会话。
   - 默认会话选中历史轮次后，「新建会话」调用兼容重置接口。成功后清空默认对话区、队列显示、历史选择、附加目标和原草稿，浏览器记住服务端返回的 `resetAt` 和旧轮次标识。刷新或收到旧轮次后续消息时继续隔离。重置失败保留原对话和草稿。后台任务、历史数据、具名会话及待处理事项均保留。
   - 运行环境默认展示本机状态。多主机模式提供配对邀请、待批准设备、能力、排空、恢复和撤销。项目来源、物料与运行详情按需查询版本和血缘。管理员展开后查询双向五层，每个查询最多展示 64 条，结果截断时提示仅显示部分关联。关系和记录类型按界面语言展示，包含 Registry 快照、生产配方、分支来源和 Git 外部引用。保留原始标识。版本只取当前记录的直接关联，执行位置只取当前业务和运行的真实分配记录。
4. 计划模式中先呈现草稿。计划可执行时允许提出修改意见或按版本执行。已发起的请求显示执行状态，暂停后仅从关联的轮次恢复。暂停、继续响应直接更新对应轮次，切换页面后仍保留关联的问题和项目上传卡。用户可单独暂停、继续或取消厂长会话。已取消轮次退出当前对话和活动队列，仍可在历史列表查看并按条件重试。仅旧版 `GET /api/web/foreman/cancelled` 接口保留最近 24 小时的查询窗口。
5. 项目请求按项目和资源标识区分，标明用途、范围、检查及状态。密钥经校验写入保险箱，按绑定注入需要它的执行。已配置的值只有显式替换才更新。来源工具需实际准备后再标为可用。关联请求满足后恢复原工位，保留处理回执。
6. 工厂和生产单元在同一个页面内共用一份内存草稿。切换单元或收起面板再打开时保留文字、附件、引用和附加目标。发送成功只清理本次提交的内容，保留等待期间的新编辑。失败保留草稿，刷新页面清除。窄面板中设置项可换行，添加附件与发送按钮分别占位。
7. 凭据按角色和 Harness 读取共享配置。切换目标时清空未提交的密钥和提示，未配置目标留空，禁止覆盖具名 Operator 配置。连接参数有未保存的变化时隐藏旧验证结果并禁用验证，保存或恢复原值后允许验证。本机隐藏容器网络，厂长容器只读显示桥接联网，仅容器 Operator 可选择网络。
8. 凭据卡由 `platform.credential.prompt` 的 `profileId` 指定目标，对应 HTTP 的 `profile_id`。省略时手填和同角色复用作用于角色的共享配置。卡片只展示实际目标，不从摘要推断配置。管理员通过 `GET /api/v1/human-actions/{id}/credential-options` 获取同一 Harness 下的有效来源。答复只接受新值或来源配置 ID 二选一。复用时固定来源服务地址，保留目标的运行设置，后续更换密钥使用独立的保险箱记录。
9. 厂长 Key 仅可按[模型凭据委托](delegation.md)授权给指定工位。选择时必须明确工位和具名配置，已指定目标的卡片仅允许该配置。提交时重新检查领取权、配置、服务端点、协议及生效模型。答复与委托或配置更新在同一事务内提交，答复和选项均不包含密钥或保险箱引用。用户之后明确改用 Operator 自有凭据时，仅解除该目标配置的委托。

### 运行、资产和交付

「调试」与「启动」共用工作区图的 `metadata.inputParameters`。系统输入对象仅包装同名标量时，运行参数区直接显示该字段，用户填写标量值。服务端按[生产架构](business-authority.md)恢复端口的对象结构。

运行面板请求 `GET /api/v1/business-systems/{id}/runs?limit=8`。接口接受 1 到 100 的整数，`items` 按创建时间和标识升序给出最近的记录，`total` 统计当前权限范围内的全部运行。带上 `pinned` 时，范围内且已移出列表的展开项单独返回在 `pinned` 字段。省略 `limit` 保留原有完整历史响应。首页按可见范围在数据库内汇总运行状态。

工区资产分页在数据库内限定可见项目并排除回收站，按创建时间和标识倒序读取。游标仅影响当页记录，计数覆盖该范围内的全部资产。同步服务批量读取当页项目与需要展示的项目来源。异步服务的业务系统详情保留完整可见运行历史，仅有项目权限时，数据库根据本系统内属于授权项目的工位判断每次运行是否可见。

同步与异步服务在首屏和资产分页返回 `project_id` 与 `has_content`，不随列表传输业务正文。`source.run` 优先取 `metadata.run_id`，缺失时读取 `producer.runId`。用户打开预览时，`GET /api/web/assets/{id}/content` 根据资产标识、用户权限及可选的 `business_system_id` 和 `project_id` 获取单条记录。无权查看的资产、已移入回收站的资产与不存在的标识都返回 404。显式请求未获授权的项目或系统返回 403。

响应包含 `id`、`content` 和 `truncated`。正文保留产物自定义业务字段和嵌套证据，排除生产控制字段，过滤敏感键、登录凭据和宿主路径。输入物料、项目来源及没有业务字段的产物返回空对象。预览最多返回 1 MiB，最多遍历 32,768 个节点和 18 层嵌套。超出预算或字段长度限制时 `truncated` 为真，保留可解析的部分 JSON。预览不修改原件，也不授予附件读取权限。

1. 运行输入允许同时选择原始物料和直接上游已生成的产物。候选标明来源，排除本单元、间接上游和未连接的单元。创建时服务端再次检查权限、来源和连线。断线后旧选择失效。已创建的运行保留选定输入及血缘。
2. 调试只执行当前单元。启动依据本轮冻结的工厂连线，在当前单元成功后触发直接下游。各单元仍各自确定输入。可调用的 Machine 由 Operator 经工具驱动，独立调度的 Machine 单独记录工位状态。所有必需的并行工位结束前不得显示整体成功。
   - 在工厂连线详情配置目标单元的汇合策略，`PATCH /api/v1/business-systems/{targetId}` 写入 `factory_join`，对该目标的所有直接上游生效。根运行以 `mode=start` 启动时冻结可达连线和各目标策略。启动请求也可用 `factory_join` 覆盖本轮所有目标。后续配置变化不影响已启动的轮次。
   - 默认 `per_source` 按来源运行分别派发。其余策略在同一根运行内按目标最多领取一次，`all_success` 等待每个可达直接上游单元至少一次成功，`any_success` 在任一上游成功后即可领取。失败、取消不会计为成功。领取、来源标识、子运行或待补输入记录与派发事件同事务提交。
   - 回收站内的来源暂不参与汇合。恢复时，同一事务将该来源已完成运行的 `waiting_join` 记录重新置为 `pending`。提交后触发复核，服务重启也可接续。保留 `waiting_inputs` 和已领取的记录，不重复启动下游。全部成功后等待补参时，按领取时冻结的每个来源运行复核，任何来源已被回收则隐藏该组记录、补参返回 409。恢复后可继续，不得用同单元的其他运行替代。
   - `GET /api/v1/business-systems/{targetId}/continuations` 返回当前目标策略和派发记录，包含根运行、来源、策略、状态、原因与关联子运行。来源失败或取消时显示失败，重试原运行成功后可继续汇合。等待其余来源时为 `waiting_join`，已有其他来源领取时为 `skipped`。查询记录和补参都需拥有本轮所涉单元权限。按权限和来源可见性过滤后，返回全部等待补参记录和最多 200 条其他记录。
   - 缺少必填输入时记录 `waiting_inputs`，不再自动重复派发。在目标运行记录补充参数或物料后，用原 `POST /api/v1/business-systems/{targetId}/runs` 提交 `mode=start`、`continuation.sourceRunId` 和输入。输入不合法时保留等待，已恢复的记录再次提交返回 409。补参形成的子运行沿用原冻结连线。
3. 运行历史标明创建时间和模式。宽屏输入与记录可分别滚动，窄屏堆叠。刷新保留用户输入、详情展开状态和阅读位置。按状态提供派发、暂停、继续、取消和重试。等待厂长时展示实际请求、处理进度和回执。显示等待资源的工位及仍在排队的后继，允许引用具体工位排障。
   运行详情展示该次冻结的主 Machine、工位设计和输入输出约定。绑定变化时另外标明当前主 Machine，有重建记录时标明原运行或替代运行。工作日志按事件顺序合并同一工位、尝试、会话连续的公开发言，工具和 Machine 调用保留独立明细。
   从厂长对话打开「查看关联运行」时，单条运行接口与运行列表按相同授权范围和尝试投影业务恢复状态。详情同时保留原执行状态，有替代运行时提供「查看恢复运行」。直达面板每五秒刷新，关闭时停止。
   恢复卡使用当前故障投影，旧轮次的结束原因不能改变当前进展。只有有效复查才显示等待依赖恢复。取消复查且业务仍未恢复时，运行和对话分别说明复查已取消和业务尚未恢复。详情按实际复查状态显示登记、唤醒或取消，隐藏过期的登记原因。
   取消复查、完成人工授权和收到恢复事件时刷新当前对话与已打开的历史。历史消息超出最近对话窗口时，按授权分页取回相同项目、故障与消息的最新进展。
4. 业务产物和转换由 Machine 生成，保留生产 Machine、操作 Operator 及可核验的版本证明。资产接口在可见范围内先按 `record_type` 筛选，再计数和分页。可选值为 `all`（默认）、`artifact` 和 `material`，其他值返回 400。Web 默认每页 50 项。切换类别回到最新页，区分分类空结果与请求失败。新事件刷新匹配总数和最新页，同时保留当前历史页。附件仅在用户明确请求时获取预览内容。下载及 HTML 内关联资源都要核对授权引用。
5. 日志按范围和类别展示记录。看板的异常入口定位到异常分类，详情保留来源、时间、原因和运行标识。通过「入站与交付」管理[入站路由](ingress.md)及[交付订阅](egress.md)，分别显示业务运行和投递结果。投递失败可查看尝试次数、响应码及脱敏错误。

### 设置、浏览器和维护

在设置中点击「编辑厂长参数」时，配置面板在当前页面打开，保留当前工作区与未保存的设置。关闭时只收起配置面板，不切换到编排，也不主动打开厂长对话。从厂长对话进入配置时，关闭后仍可回到对话。

1. 「运行环境」在模式选择下连续显示说明、适用的引擎和出网字段、Harness、厂长和 Operator 参数与凭据、Machine 应用网关。浏览器保持独立，存储与密钥单独展示。默认本机，可选择 Podman 或 Kiri 并保存。选择时预览对应说明和字段，标明尚未保存，状态、检测和 Harness 仍对应生效环境。只提交可见的引擎与出网编辑。本机模式提示系统账号权限，隐藏容器专用字段。厂长会话维护中的「下次使用新会话」清理续接标识并保留聊天记录。计划任务默认显示接下来的三个巡检场次，巡检间隔默认 24 小时。取消仅作用于选定场次。关闭巡检后收起巡检项，保留故障复查和已存间隔。刷新与取消结果在原处显示，保留其他设置的编辑值。
2. 启用内置浏览器后优先使用合规的已安装 Chrome，缺少时再安装。普通页面无头运行，命名账号各用独立档案。关闭标签会关闭对应页面。授权卡默认继续原标签，桌面接管需用户明确请求并满足显示与档案条件。用户实际操作期间独占控制，空闲后释放。后台在关闭工作台后仍可核验授权。
   - 授权卡按当前语言的阶段表识别状态更新，忽略未知阶段。内置浏览器未启用时优先显示启用提示。「打开浏览器设置」关闭事项弹窗并定位到内置浏览器开关。
   - 工作台在授权栏右侧按当前状态提供验证、取消和确认登录操作。窄屏时操作可换行，请求中禁用同组按钮。网站输入对话框支持回车提交，非提示框支持 Esc 取消。输入法组字时保留输入法的按键处理。
   - 浏览器工作台与授权页按收到的图像宽高比等比缩放，居中显示完整画面。调整窗口和切换不同尺寸的帧时只改变画布的显示尺寸。订阅沿用外层显示区的宽、高和设备像素比，画布像素与原始图像一致。
   - 点击和滚轮按画面实际边界定位。留白区域不发起鼠标操作，在画面内开始的拖动移出画面后可在最近的边缘释放。
3. 网页、PKCE 和设备码授权关联具体资源请求。网页授权校验预期页面及登录后标记，OAuth 使用 `/api/v1/browser/oauth/callback`。核验后记录回执，全部依赖满足后恢复原运行。取消和迟到的授权结果按当前状态处理，保留无关标签。
   普通手动网页登录等待本人确认，浏览器已就绪但没有关联的活动标签页时，授权卡提示本人打开登录页。打开对应页面后按原流程确认。仅向有操作权限的用户下发 `needsLoginPage`，不改变自动验证、OAuth 或设备码的状态。
4. 内置浏览器与网关监听始终在宿主机运行，Web Machine 启动时采用已保存的环境，切换不会迁移运行中的应用。Machine 应用网关区分独立端口和共享路径。切换视图保留编辑，提交限于明确更改的属性。应用入口审批及来源隔离见[网关指南](../../docs/zh-CN/machine-web-gateway.md)。宪法草案、签批与生效版本分开显示，浏览器不能替代独立签名授权。

### 业务包和回收

1. 所选生产单元可导出 ZIP，单业务也可导出 TAR。Web 归档保留业务数据，分离保险箱凭据。导入按文件完整摘要识别续传。需回填的凭据逐项验证，重名冲突只重开涉及的卡片。安装、资源重绑、回滚及全成员验收见[备份与归档](backup.md)。验收完成前保持运行限制。
2. 删除生产单元时，有关联项目必须明确选择 `unit_only` 或 `unit_and_projects`。界面和服务端共用九种语言的删除确认模板，用户须逐字输入界面显示的短语和原始名称，包括空格及特殊符号。保留相邻单元。回收取消相关运行及对应的待处理厂长轮次，保留已结束运行的入站历史和留存项目的独立会话。
3. 异步模式在事务中记录停止请求。`stoppedRuns` 只计确认停止的执行。收尾未完成时返回 `RECYCLE_STOP_PENDING`，后台继续核实。「回收站」位于设置页最下方，紧接「宪法自然语言」，展示回收范围与到期时间。24 小时内可恢复原状态、仍有效的连线及可重新关联的项目。已取消的任务不会自动重跑。过期后禁止恢复，定期或启动时清理，保留审计、共享资源及外部源目录。

### 事件与重连

其他标签页或 API 恢复厂长会话后，观察页按 `foreman.message.resumed` 将暂停轮次转回排队，再跟随领取事件进入处理状态。普通排队快照不能解除暂停，迟到的恢复事件不能重启已完成、失败或取消的轮次。

首屏从引导响应取得事件游标及进行中的回复。SSE 连接立即发送注释帧，空闲 15 秒发送心跳，均不消耗事件序号。每批最多 128 条，进程内事件直接唤醒，外部提交按 250 毫秒间隔检查。客户端按已接收游标续接，按轮次累积 `foreman.reply.delta`，最终由持久化回复替换。工厂页首次加载时共用业务和对话订阅。进入生产单元或两个游标不一致时，业务订阅从当前快照开始，厂长对话单独从上次收到的工厂游标续接，仅订阅对话和待处理事项所需的事件。同一条回复只拼接一次。订阅范围变化或断开时释放原订阅。生产单元事件刷新对应图，禁止把其他上下文中的迟到响应合并进当前页面。

浏览器提交的待核对项以工位 ID、动作名称和本地化的“提交表单”标识。展开后显示原始登记编号、外部操作编号及授权摘要。确认对话框再次列出动作、操作编号和判定。核对请求携带原目标、摘要、领取版本及证据，使用管理面的外部操作核对接口，不提供重发或重新排队入口。已确认的结果从待办移除。

## 6. 错误

同步与异步 HTTP 入口保持错误状态码及原始 JSON。已登记的固定错误在错误码、字段、原始文本均匹配时返回 `X-MAO-Message-Key`。Web 客户端再次核对响应体和消息键，仅在匹配时展示译文。未知消息、未带标识的第三方诊断、原始错误码和成功响应保持原样。相同错误码可以对应不同原因。

厂长轮次重复决定冲突、凭据重复提交冲突、保险箱写入失败、工位脚本版本竞争、生产图读取要求、架构管理限制、图草案过期以及发布依赖无法恢复时，两个入口使用同一套九语提示。发布错误仅匹配已登记的具体错误码及原文。冲突案件、候选标识和其他诊断字段保持原值。

- 无效图范围、缺少生产单元标识、目标不存在、越权或过期版本应返回对应错误。保留可修正的输入，重新读取相关事实。禁止用示例数据覆盖加载失败的真实页面。
- 首次读取或切换范围失败时保留独立错误状态和「重新加载」入口，发起新请求后才再次显示读取中。后台刷新失败保留已加载内容。事件流遇到 408、429 或临时网络中断可退避重试。其他 4xx 导致当前订阅停止，需处理身份、范围或请求错误。
- Harness 未配置、运行时未就绪、绑定不匹配、工位等待和业务失败分别显示。取消只停止仍可控的工作。外部副作用要另行核实，迟到结果不能覆盖取消状态。

## 7. 验收测试

- 验收：`backend/tests/a2a-http.test.ts#both servers restrict A2A administration and publish only the Foreman without callbacks`

- 验收：`backend/tests/web-runtime-settings.test.ts#run details show the frozen release and verified multi-hop lineage in the existing drawer`
- 验收：`backend/tests/production-releases.test.ts#both lineage APIs page directed paths, stop at shared hosts and bound cycles without inventing producers`

前端用例 `frontend/tests/i18n.test.ts` 中的 `lineage drawers localize record types, preserve IDs and select only the inspected record's version` 核对多层查询、九语显示、截断提示和版本归属。

- 验收：`backend/tests/web-runtime-settings.test.ts#Foreman restore review keeps the old turn paused until explicit verified continuation`
- 验收：`backend/tests/web-runtime-settings.test.ts#browser recovery identifies the Operator and settles one submission with the original evidence key`

前端用例 `frontend/tests/foreman-draft.test.ts` 中的 `browser reconciliation names the submitting unit and action and never offers a replay` 验证中英文工位动作、原始请求登记与核对表单。

- 验收：`backend/tests/web-runtime-settings.test.ts#host selectors show the approved Operator action and do not fall back after a Git grant disappears`
- 验收：`backend/tests/web-runtime-settings.test.ts#Git settings register a repository and isolate revoked client tokens from remote login`
- 验收：`backend/tests/web-runtime-settings.test.ts#named sessions switch drafts and stream only the selected inbox`
- 验收：`backend/tests/web-runtime-settings.test.ts#Foreman conflict review claims and decides the selected candidate through the management API`

前端用例 `frontend/tests/foreman-draft.test.ts` 中的 `delegated login choices distinguish Operator actions and pin the Git host branch and approval` 核对动作分离、授权版本、执行位置与分支匹配。

前端用例 `frontend/tests/foreman-draft.test.ts` 中的 `host login choices require a matching current owner registration on the selected device` 核对账号列表及替换主机所需的登记版本。

前端用例 `frontend/tests/foreman-draft.test.ts` 中的 `withdrawn binding scopes require an explicit selection even when another business remains` 检查全厂登记撤回、业务移除、原范围恢复及过期主业务空间均不会代替用户选择其他授权范围。

前端用例 `frontend/tests/foreman-draft.test.ts` 中的 `managed host, Git, evidence and revision controls preserve approval boundaries` 核对重新绑定条件、登录字段隔离、核对路径和文件差异。文件差异包括内容摘要变化及可执行位变化。普通文件显示 100644，可执行文件显示 100755，仅文件模式变化时不重复请求相同内容。

Web 回归 `frontend/tests/a2a-connections.test.tsx` 的 `A2A settings require administrator visibility and incoming requests default to conversation only` 检查审批入口、初始权限和外部文本显示。

Web 回归 `frontend/tests/foreman-draft.test.ts` 的 `restored Foreman turns require evidence and never offer automatic replay` 核对历史恢复后的厂长消息编号、证据输入与独立继续入口。

Web 回归 `frontend/tests/foreman-draft.test.ts` 的 `named drafts and late stream events stay with the selected session` 和 `host and conflict controls respect deployment and resource state` 核对隔离与操作约束。构建 Web 后设置 `MAO_TEST_CHROME`，运行 `backend/tests/web-runtime-settings.test.ts` 的 `named sessions switch drafts and stream only the selected inbox` 和 `Foreman conflict review claims and decides the selected candidate through the management API`，分别验证实际切换和竞争修订的裁决。

- 验收：`backend/tests/business-recycle.test.ts#every README language requires its exact recycle confirmation with the original unit name`
- 验收：`backend/tests/web-runtime-settings.test.ts#settings offer every README language independently with translated browser controls`
- 验收：`backend/tests/web-runtime-settings.test.ts#web switches through nine languages without rewriting user content or resetting the prompt language`
- 验收：`backend/tests/web-contract.test.ts#scoped bootstrap exposes language defaults independently of platform editing on both stores`
- 验收：`backend/tests/api-messages.test.ts#both HTTP servers retain diagnostic payloads and signal localized errors`
- 验收：`backend/tests/api-messages.test.ts#known failures use exact message variants without scanning successful or untrusted data`
- 验收：`backend/tests/api-messages.test.ts#static HTTP errors have complete localized messages in all nine languages`
- 验收：`backend/tests/api-messages.test.ts#release and concurrency responses retain diagnostic IDs and localize all nine variants`
工位侧栏按当前生效指针区分技能，另列每个可见 Operator 最近十个未生效版本的标识、名称与时间，不能将尚未启用的试用版当作已生效或传回技能内容。

- 验收：`backend/tests/web-runtime-settings.test.ts#workbench fits the full Chrome frame without stretching or resizing its backing pixels`
- 验收：`backend/tests/web-runtime-settings.test.ts#workbench pointer coordinates follow the fitted frame and captured drags stop at its edges`
- 验收：`backend/tests/web-runtime-settings.test.ts#browser authorization opens settings and keeps workbench actions reachable at desktop and mobile widths`
- 验收：`backend/tests/web-runtime-settings.test.ts#browser authorization dialog localizes its accessible name and keeps the account label`
- 验收：`backend/tests/web-runtime-settings.test.ts#Foreman traces localize tool and mailbox states without changing call identity or failures`
- 验收：`backend/tests/web-runtime-settings.test.ts#Web status labels cover actions, runs, packages and deliveries while preserving identifiers`
- 验收：`backend/tests/production-architecture.test.ts#Web and Foreman expose a wrapped topic and both manual modes deliver the declared object`
- 验收：`backend/tests/production-architecture.test.ts#Web production view separates Machine bindings and safe resources from the execution graph`
- 验收：`backend/tests/web-runtime-settings.test.ts#production canvas shows the bound Machine and contract without changing released edges or mixing versions`
- 验收：`backend/tests/web-runtime-settings.test.ts#work log orders visible Operator speech and separates calls by attempt and session`
Web 回归 `frontend/tests/foreman-talk-history.test.ts` 的 `current recovery evidence supersedes a stale recheck receipt without implying acceptance` 核对当前故障证据和复查回执。
Web 回归 `frontend/tests/foreman-talk-history.test.ts` 的 `a cancelled review refreshes the matching fault even outside the recent conversation window` 核对跨页刷新与项目隔离。

构建 Web 后设置 `MAO_TEST_CHROME`，运行 `backend/tests/web-runtime-settings.test.ts` 的 `dashboard scrolling stops at the last visible panel after folding completed actions`，验证桌面、窄屏和高屏下看板的末端位置，以及事项开合和隐藏浮层对滚动范围的影响。

同一浏览器环境下运行 `backend/tests/web-runtime-settings.test.ts` 的 `page scrolling stays within current content after closing overlays and switching workspaces`，验证设置页的键盘滚动和顶部栏、隐藏浮层残留时切换资产、日志、编排和看板，以及关闭厂长对话后滚轮到达页面底部时的边界。

- 验收：`backend/tests/foreman-cancelled.test.ts#Foreman history pages all scoped conversations with their replies and linked plan execution`

Web 回归 `frontend/tests/foreman-talk-history.test.ts` 的 `an observing tab resumes a paused Foreman turn without regressing terminal turns` 验证跨页恢复及终态保护。

构建 Web 后设置 `MAO_TEST_CHROME`，运行 `backend/tests/web-runtime-settings.test.ts` 的 `workarea title adds the current unit to the Foreman draft once without sending`，检查桌面和窄屏下引用入口均位于标题左上角且不遮挡「返回工厂」，并验证草稿保留、引用去重、手动发送以及返回工厂后的消息归属。

Web 回归 `frontend/tests/foreman-talk-history.test.ts` 的 `reopening streamed replies shows each answer once with its own tool and mailbox traces` 检查历史续聊时回复去重及工具记录归属。`frontend/tests/foreman-draft.test.ts` 检查跨单元草稿和新建会话的重置边界。`frontend/tests/foreman-talk-history.test.ts` 的 `an append follows the original inbox across workareas, including a selected plan execution` 核对附加对话的归属。构建 Web 后设置 `MAO_TEST_CHROME`，另运行 `backend/tests/web-runtime-settings.test.ts` 的 `Foreman history reopens one conversation inline and new sessions stay empty after reload`，检查单段复制、整轮无重复操作栏、面板内选择、真实追加、清空、迟到回复与刷新恢复。同文件的 `Foreman keeps factory history, drafts and live replies across workarea navigation` 与 `Foreman sends from a workarea and receives its live reply once in the shared factory conversation` 验证工厂与单元双向切换、原会话续聊、操作记录、业务归属和增量回复去重。`Foreman pause and resume survive navigation while the event stream is offline` 覆盖事件连接中断时暂停和跨页继续会话。

构建 Web 后设置 `MAO_TEST_CHROME`，额外运行 `backend/tests/web-runtime-settings.test.ts` 的 `local constitution editor retries in Foreman chat without creating a governance request`，核对看板正文、空白两行输入、失败重试和对话跳转。

- 验收：`backend/tests/constitution-governance.test.ts#sync constitution compiles drafts and applies a current proposal only after administrator signoff`
- 验收：`backend/tests/constitution-governance.test.ts#async constitution compiles drafts and applies a current proposal only after administrator signoff`
- 验收：`backend/tests/async-server.test.ts#createAsyncApp exposes the web projection and external Foreman control loop`
- 验收：`backend/tests/api.test.ts#asset type filters precede SQL counts and pagination across visible projects`
- 验收：`backend/tests/api.test.ts#paginates active and archived assets together from newest to oldest`
- 验收：`backend/tests/async-server.test.ts#async asset type filters recognize both metadata formats before pagination`
- 验收：`backend/tests/harness-credential-target.test.ts#Vault rotation targets the shared role and runtime without modifying a named Operator profile`
- 验收：`backend/tests/harness-credential-target.test.ts#credential cards reuse only matching Harness keys and isolate subsequent rotation`
- 验收：`backend/tests/harness-credential-target.test.ts#credential cards delegate a matching Foreman key only to the selected bound Operator`

Web 回归 `frontend/tests/harness-credential.test.tsx` 检查弹窗目标、来源选项和答复字段。构建 Web 后设置 `MAO_TEST_CHROME`，运行 `backend/tests/web-runtime-settings.test.ts` 的 `Harness card switches saved keys and delegates the Foreman key to one Operator`，验证切换来源清空输入、复用时锁定地址、授权时锁定模型及指定工位实际获得委托。
- 验收：`backend/tests/foreman-talk-attachments.test.ts#sync Foreman talk mounts only authorized multipart files in the target inbox and cleans up`
- 验收：`backend/tests/foreman-talk-attachments.test.ts#async Foreman talk mounts only authorized multipart files in the target inbox and cleans up`

Web 回归 `frontend/tests/foreman-draft.test.ts` 的 `remote mention search uses localized roots and groups while preserving reference data and user text` 核对九种语言的内置分组、译文搜索、同名用户节点和原始引用数据。

Web 回归 `frontend/tests/foreman-draft.test.ts` 和 `frontend/tests/harness-settings.test.ts` 检查草稿、凭据、验证状态和网络展示。设置 `MAO_TEST_CHROME` 后另运行 `backend/tests/web-runtime-settings.test.ts` 的 `recovers failed bootstrap and keeps keyboard and mobile navigation reachable`，检查首屏重试、导航、键盘焦点和资源空态。

- 验收：`backend/tests/api.test.ts#scoped assets and recent runs page in SQL and retain visible pinned details`
- 验收：`backend/tests/web-contract.test.ts#asset content is lazy, scoped, scrubbed and bounded on both stores`
- 验收：`backend/tests/async-server.test.ts#async web windows apply project visibility before counts and cursors`

Web 回归 `frontend/tests/project-upload.test.tsx` 检查上传卡的可用状态、文件过滤和提交内容。

Web 回归 `frontend/tests/asset-preview.test.tsx` 验证正文按需读取、作用域和返回标识匹配、内容分组、表格和列表切换、声明式标题、摘要、链接、不同业务同名字段的回退、超限状态和不可信文本展示。

- 验收：`backend/tests/foreman-project-upload.test.ts#sync and async local project cards archive only uploaded sources and resume the same inbox once`
- 验收：`backend/tests/foreman.test.ts#Foreman uploads stay with the requesting conversation and its approved plan`

构建 Web 后设置 `MAO_TEST_CHROME` 指向 Chrome 可执行文件，额外运行 `backend/tests/web-runtime-settings.test.ts` 的 `closing Foreman settings preserves the runtime draft without opening chat`。在独立工厂选择尚未保存的运行模式，打开、关闭厂长配置，检查原设置草稿和对话状态。

- 验收：`backend/tests/harness-local-routes.test.ts#detects local Harnesses and verifies adapter installation without exposing paths`
- 验收：`backend/tests/harness-upgrade.test.ts#preserves the previous deployment on failure and refuses unsafe upgrades`

- 验收：`backend/tests/web-runtime-settings.test.ts#keeps runtime controls in one panel and explains the selected execution boundary`
- 验收：`backend/tests/web-contract.test.ts#web graph validates scope, workarea and edge kinds`
- 验收：`backend/tests/web-contract.test.ts#factory counts distinct running workstations and applies project-only permissions`
- 验收：`backend/tests/web-contract.test.ts#factory details select the latest visible run and completed artifact independently on both stores`
- 验收：`backend/tests/factory-run.test.ts#sync factory joins freeze per target, record failed sources and resume missing inputs only once`
- 验收：`backend/tests/factory-run.test.ts#async factory joins freeze per target, record failed sources and resume missing inputs only once`
- 验收：`backend/tests/factory-run.test.ts#factory input waits survive recovery and resume after restart with the original plan`
- 验收：`backend/tests/factory-run.test.ts#factory history keeps authorized input waits reachable beyond the first 200 rows`
- 验收：`backend/tests/web-runtime-settings.test.ts#factory run history offers input only for the waiting source in both languages`
- 验收：`backend/tests/web-contract.test.ts#factory graph projects governed Registry Lines, explicit material edges, and legacy run status`
- 验收：`backend/tests/web-contract.test.ts#Registry graphs aggregate mapped and legacy history and resolve latest ties without loading runs`
- 验收：`backend/tests/web-contract.test.ts#local web graph releases publish, reject stale drafts, and roll back without changing prior runs`
- 验收：`backend/tests/production-setup.test.ts#both stores bind runs to the declared architecture and reject stale graph editors`
- 验收：`backend/tests/production-setup.test.ts#both stores open an unpublished graph and its revision together after another project arrives`
- 验收：`backend/tests/web-contract.test.ts#workarea projects published run parameters and carries them alongside selected materials`
- 验收：`backend/tests/async-server.test.ts#async workareas validate declared typed run parameters and use the existing worker inputs`
- 验收：`backend/tests/async-server.test.ts#project intake commits a runnable workarea and its Foreman turn`
- 验收：`backend/tests/foreman-plans-api.test.ts#async recovery dispatches no paused approval and resumes only its original inbox`
- 验收：`backend/tests/web-contract.test.ts#Harness projection distinguishes host availability from configured container transport`
- 验收：`backend/tests/web-contract.test.ts#public business projections redact local source and execution references`
- 验收：`backend/tests/security-boundary.test.ts#scoped SSE filters foreign events and redacts event payloads`
- 验收：`backend/tests/browser-authorization.test.ts#OAuth callback cannot commit when cancellation wins the active exchange`
- 验收：`backend/tests/browser-authorization.test.ts#an Operator login survives restart, confirms only the requested site and reuses its tab once`

Web 回归 `frontend/tests/browser-authorization.test.ts` 的 `authorization updates accept stages in every locale and reject locale keys and unknown values` 检查九种语言下授权阶段的识别。同文件还核对普通登录页缺失、可确认、站点验证、设备码、OAuth 和终态文案，以及授权标签与真实网页标题的区别。
- 验收：`backend/tests/archive-transfer.test.ts#archive tickets check the full digest before resuming, installing and replaying a receipt`
- 验收：`backend/tests/async-business-recycle.test.ts#recycling preserves projected terminal ingress history and cancels only unfinished work`

## 8. 错误示范与正确示范

| 错误 | 正确 |
| --- | --- |
| 按数组顺序连线，拖动节点后修改执行顺序。 | 按显式依赖渲染。编辑后通过草案和发布变更后续运行。 |
| 收到厂长消息回执就展示生产成功。 | 展示排队状态，根据各工位和运行终态判定执行结果，再核对资产及投递。 |
| 只凭文件名恢复业务包上传，或用同名密钥覆盖其他项目。 | 校验完整文件摘要、安装标识、项目和具体凭据请求。 |
| 用户进入资产详情时批量拉取附件。 | 先展示元数据，用户打开预览后再按授权加载。 |

## 9. 风险与注意事项

- 回环部署未启用认证时可获得本机管理权限。反向代理与共享部署须设置认证、CSRF 和访问范围。密钥仅通过专用表单提交，避免进入公开构建、日志、对话与普通业务投影。
- 可信厂长容器有镜像时固定使用 `bridge`。界面只读展示联网方式。Operator 网络另行配置。实际权限按[运行与维护](../../docs/zh-CN/runtime.md)核查。
- Web 编排归档未经加密，普通业务数据可能含未登记的敏感内容。只向获授权的接收方交付。测试页面操作时另核实实际范围、文件、外部回执及恢复后的业务状态。
