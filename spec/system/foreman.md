# 厂长职责与受信邮箱

## 1. 目的与范围

厂长处理用户目标、Operator 信号和到期复查，通过授权的管理操作组织生产。控制面负责校验与落库，不直接调用模型 API。

## 2. 依赖

- 实现：`backend/src/a2a-directory.ts#externalGrant`
- 实现：`backend/src/a2a-turns.ts#enqueueA2A`

- 实现：`backend/src/foreman-sessions.ts#createForemanConversation`
- 实现：`backend/src/foreman-sessions.ts#insertArbitrationSession`
- 实现：`backend/src/foreman-sessions.ts#lockConversationTurn`
- 实现：`backend/src/foreman-sessions.ts#runInConversationOrder`
- 实现：`backend/src/foreman-host.ts#reserveNativeLogin`
- 实现：`backend/src/foreman-host.ts#currentHarnessOrigin`
- 实现：`backend/src/remote-harness.ts#dispatchRemoteConversation`
- 实现：`backend/src/remote-harness.ts#executeRemoteHarness`
- 实现：`backend/src/foreman-sessions.ts#foremanDirectories`
- 实现：`backend/src/foreman-session-routes.ts#handleForemanSessions`
- 实现：`backend/src/foreman-session-routes.ts#checkConversationTarget`
- 实现：`backend/src/foreman-arbitration.ts#arbitrationMailbox`
- 实现：`backend/src/foreman-arbitration.ts#attachRecommendations`
- 实现：`backend/src/async-db.ts#listQueuedForemanMessageIds`
- 实现：`backend/src/db.ts#clearForemanSessions`
- 实现：`backend/src/async-db.ts#clearForemanSessions`
- 实现：`backend/src/db.ts#previousForemanTurns`
- 实现：`backend/src/async-db.ts#listForemanTalkHistory`
- 实现：`backend/src/foreman-cancelled.ts#cancelledRetryInfo`
- 实现：`backend/src/foreman-resource-reply.ts#resourceTurnReply`
- 实现：`backend/src/operator-resource-proof.ts#ordinaryLoginState`
- 实现：`backend/src/operator-resource-proof.ts#resumedBrowserOutcome`
- 实现：`backend/src/db.ts#retryCancelledForemanTurn`
- 实现：`backend/src/async-db.ts#retryCancelledForemanTurn`
- 实现：`backend/src/operator-question.ts#questionCardInput`
- 实现：`backend/src/foreman-mailbox.ts#foremanQuestionFromSignal`
- 实现：`backend/src/foreman-project-upload.ts#readProjectUploadAnswer`
- 实现：`backend/src/authored-project-source.ts#archiveUploadedProject`
- 实现：`backend/src/db.ts#pauseForForemanQuestion`
- 实现：`backend/src/async-db.ts#pauseForForemanQuestion`
- 实现：`backend/src/foreman-mailbox.ts#openForemanMailbox`
- 实现：`backend/src/foreman-operator-instructions.ts#foremanOperatorInstructions`
- 实现：`backend/src/prompt-composition.ts#effectiveOperatorRequirements`
- 实现：`backend/src/foreman-mailbox.ts#foremanMailboxPromptLocale`
- 实现：`backend/src/operator-run-rebuild.ts#rebuildRejection`
- 实现：`backend/src/foreman.ts#ForemanCoordinator`
- 实现：`backend/src/async-coordinators.ts#AsyncForemanCoordinator`
- 实现：`backend/src/management-capabilities.ts#managementCapabilityDocument`
- 实现：`backend/src/production-arguments.ts#productionExamples`
- 实现：`backend/src/production-arguments.ts#productionArgumentError`
- 实现：`backend/src/resource-arguments.ts#resourceSchemas`
- 实现：`backend/src/resource-arguments.ts#resourceArgumentError`
- 实现：`backend/src/resource-arguments.ts#resourceResponseError`
- 实现：`backend/src/browser-workbench.ts#BrowserWorkbench`
- 实现：`backend/src/prompt-composition.ts#foremanContract`
- 实现：`backend/src/prompt-composition.ts#composeForemanTask`
- 实现：`backend/src/foreman-mailbox.ts#researchNextAction`
- 实现：`backend/src/foreman-research.ts#recoverResearchFetch`
- 实现：`backend/src/prompt-catalog.ts#foremanConstitutionPrompt`
- 实现：`backend/src/prompt-catalog.ts#promptText`
- 实现：`backend/src/foreman-mailbox.ts#foremanMailboxRunSystems`
- 实现：`backend/src/foreman-skill.ts#writeForemanSkill`
- 实现：`backend/src/foreman-skill.ts#foremanAutomationGuidance`
- 实现：`backend/src/foreman-sources.ts#ForemanSources`
- 实现：`backend/src/foreman-attachments.ts#saveTalkFiles`
- 实现：`backend/src/project-source-mounts.ts#prepareProjectSources`
- 实现：`backend/src/source-fetcher.ts#SourceFetcher`

## 3. 接口

`business.unit.declare` 的 `automation` 提供可选的 `agentOnlyReason`。工位需要结合当前线索做判断时，厂长可声明 `preferredMode=agent` 并说明原因。用户明确的决策标准、范围、停止条件与验收随业务契约和工位操作要求保存。

登录授权和资源绑定的条件必填项通过 `management.help` 的 `parameterSchema.oneOf` 公布。厂长用 `business.resource.resolve` 绑定已有资源时，须提供本轮申请的 `signalId`、资源绑定名 `name` 和资源类型 `kind`。将 `factory.resources` 返回的匹配项 `items[].id` 填入 `resourceId`。若用已授权账号打开研究浏览器，则把该账号的 `items[].id` 填入 `research.browser.open` 的 `accountId`。人工提供密钥使用 `kind=request_human`。用户需扫码时，`browser.authorization.start` 要求 `projectId`、`signalId`、`name`、`accountId`、`mode=web` 和官方 HTTPS 地址 `entry`，新账号还要 `accountName`。另两种授权模式 `pkce` 和 `device` 要求 `clientId`、`authorizeUrl`、`tokenUrl`。

厂长读取 `MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md`，使用 `foreman-mailbox.mjs` 提交操作。源码工作区由 `MAO_FOREMAN_WORKSPACE` 指定。`project.register` 登记项目，`project.source.checkout` 与 `project.source.publish` 管理源码版本。

厂长先根据用户目标判断是否需要本地项目。仅在需要时调用 `operator.signal`，传入 `kind=question`、`input=project_upload` 和说明用途的 `summary`，可附 `detail`、`requestId`。上传请求不与选择题、工位信号或决定键混用。收到暂停回执后等待用户。

## 4. 数据格式

厂长在有效轮次中通过受信邮箱调用 `business.units`，同时指定 `systemId` 和 `unitId` 时，只有范围内唯一匹配且属于该业务项目的在用生产 Operator 才可返回 `operatorInstructions`。字段 `requirements` 为脱敏后的当前操作要求。按激活时间和版本 ID 降序选取首个已激活的该工位版本。若该版本提供非空要求，返回 `source=revision` 和 `revisionId`。否则使用项目的非空要求，返回 `source=project`。两者均为空时省略整个字段。

当前定义和历史运行冻结的要求可能不同。查询不修改已有运行或版本。工位列表、普通 HTTP 接口、开发工位、权限审批轮次和配置故障处理轮次不提供该字段。返回前复核轮次归属，邮箱操作轨迹不记录要求正文。

请求为 `{id,op,args}`。按相同 `id` 读取 `responses/<id>.json`。后续操作沿用返回的 `projectId`、`sourceId` 和 `digest`。经验按当前轮次范围保存 `key`、`appliesWhen` 和 `guidance`。

## 5. 行为

厂长的 `research.fetch` 在 GET 请求发生传输错误或超时时，等待一次重试间隔，再在同一轮启动直连重试和可用的浏览器探测。先成功的结果返回，较晚打开的探测页仍会关闭。HTTP 错误只尝试浏览器探测。非 GET 请求不自动重放。

厂长可以主动联系管理员授权的[外部 Agent](a2a.md)。入站委托使用独立会话，当前连接只能评价本对端，在本轮核验通过后按管理员指定的业务系统启动一次运行。其他内部操作须由管理员在本地另行确认。

HA 下厂长与 Operator 的在途 Harness 轮次记录首次领取主机。原生登录需同时通过主机所有者声明与管理员授权，按角色、范围和版本核验并在领取事务内限制同账号并发。保存游标、邮箱写入及回执重放、提交回复和生产结果时重新核验。撤销或更换授权不能使旧轮次自动改用新账号。缺少归属的旧在途游标阻止恢复。外部结果不明时先核对。Operator 仅允许按已有 DeepSeek 封存交接协议跨主机接管。

已配置共享保险箱的厂长具名会话可以在另一控制面处理新消息。当前主机不同或授权版本改变时，根据正式历史启动新的原生会话。读取指定密钥失败时不回退至进程环境密钥。独立执行节点仍由会话和工位各自的委托控制。

裁决轮次的专用邮箱只接受当前案件的 `conflict.inspect`、`conflict.resolve`、`conflict.recommend` 和受限能力查询。普通轮次不能使用上述裁决操作。直接采用候选或调整任务顺序前须读取相应证据。管理事务核验唯一厂长的会话、收件箱、有效领取权、案件代次、管理员持有的限时领取和资源基线，记录决定与理由。仅推进已提交的目录候选或调整已有授权任务的顺序，原有生产审批、预算、执行授权仍独立核验。需要真人决定时使用 escalate，后续候选追加到同一案件，不自动撤销人工接管。建议不产生业务变更。新增候选使旧建议和领取失效，已有待处理轮次复用，处理中的轮次或已结束的轮次在同一会话追加一次复审。

执行容量竞争要求先核对全部候选。选择等待中的任务后，仍在运行的可恢复任务先进入暂停准备。原任务封存检查点并确认暂停后，调度器才会释放其容量并分配新的执行令牌。相同裁决重放不会再次抢占。

两个控制面共用 `/api/v1/foreman/sessions`，管理员可以新建、列出和读取具名会话。每个会话锁定创建时的业务和项目范围。消息通过 `foreman_session_id` 选择会话，同一会话只允许最早排队的轮次领取，重复领取和旧令牌写入失败。工作区、临时文件、容器主目录、原生续聊游标、计划和待确认问题按会话隔离。确认后的决定按原业务范围共享。所有会话共用厂长身份和审批权限，裁决会话只允许由案件创建并接收受控任务。

暂停具名会话时允许已领取轮次完成，恢复时派发排队轮次。有未处理的轮次或计划时拒绝关闭。关闭保留历史。旧数据的会话列为空，继续沿用默认对话。默认对话重置不清理具名会话的游标。

具名会话的轮次、回复、未决卡片、计划和事件仅对管理员可见。项目或业务授权不授予读取或控制具名轮次的权限。通用工作台、日志、实时事件和操作接口沿用相同限制。具名消息不转发到旧版邮箱。派发通知乱序时，协调器只按持久化队列顺序处理到目标轮次。遇到阻塞的队首即退出，跨进程领取仍须通过会话事务校验。

打开[远程纯文本对话](../../docs/zh-CN/remote-harness.md)需要主机所有者在节点本地授权，并由管理员将具名会话绑定到此主机。两个协调器在准备本机 Harness 前检查是否存在该绑定。尚未绑定的会话沿用原路径。已绑定会话只接受普通用户的单轮文本，拒绝附件、引用、计划执行和管理操作。节点只接收当前文本、会话及轮次标识、业务与项目范围、角色、运行时和模型。它按本机授权核对这些字段，使用独立登录配置，在空目录运行禁用工具的 Claude Code。取消或失去领取权时中止等待。只有仍持有原领取令牌时才写入回复。失权、主机离线或结果未知时不切换到本机模型。

管理帮助按九种语言分别生成说明和参数示例。语言只影响供人和模型阅读的部分，操作名、字段名、访问范围、调用效果和授权条件保持一致。缓存以完整语言标识区分。

同步、异步厂长共用[角色提示词](prompts.md)。协调器以执行、计划或结果通知模式和当前邮箱、挂载、容器、工作区等事实选择契约。任务按布局组合历史记录、当前来信、项目、来源、系统摘要、已有决定和原问题。计划和结果通知各自保留只读边界。工具帮助、参数示例和研究失败后的下一步指引按提示词语言渲染，授权和字段校验仍在邮箱内执行。

管理员新建会话时，控制面以当时的厂长队列序号划分新旧对话，清除共享会话游标，保留对话记录和正在处理的任务。新轮次只自动加载分界后的对话。分界前的会话仍可按原权限查看和追加，旧轮次完成时不得覆盖新会话的共享游标。显式续聊时加载所选轮次的记录，即使尚未新建会话，也要避免复用已转到其他对话的共享游标。

项目源码工具发现对清单中的脚本返回 `bun --bun run <name>`，对已核验的 JavaScript 或 TypeScript 文件返回直接调用 Bun 的参数。

厂长逐项声明手填标量端口，保持 `systemInputs` 和对应单元的 `inputs` 一致。预检和发布回执分别列出手填字段 `parameters` 与物料端口 `materialInputs`。发布前对照用户需求检查两份清单。发布后调用 `business.run.parameters`，逐项核对 `key`、`type` 和 `required`。如有差异，修正契约并复查后再确认手动入口可用。`declared=true` 且字段为空不能证明存在手填入口或必需物料已满足。

1. 依据本轮的工厂、业务系统和项目范围检查目标。跨系统连接和运行需覆盖所涉及的系统。计划阶段允许读取，写操作须有执行授权和有效领取权。
2. 按可归档、复用、分叉、独立验收或重试的产物划分生产单元。单元明确主要 Operator、Machine 及输入输出与血缘契约。只有缺少独立价值的紧耦合步骤才留在同一 Machine 内。
3. 优先复用脚本或程序。可参数化的重复工作若仅需 Agent 启动和处理异常，优先声明 `preferredMode=hybrid` 和 `deterministicInput=true`。每次执行都需要独立判断时，使用 `preferredMode=agent` 并在 `agentOnlyReason` 中说明原因。需要推理的 Agent 应声明 `replacementMode` 为 `script` 或 `program`。首次成功运行后按证据逐单元改进。
4. 通过 `foreman.experience.list` 查询经验，执行轮可用 `foreman.experience.save` 保存已验证的方法。需要真人提供材料、登录或签批时说明办理入口和恢复条件，完成后继续验证。修宪由真人发起和签批。
5. 结构化提问将卡片与原收件箱暂停一并提交。对同一收件箱按已持久化的卡片序列分配轮次。同一 `requestId` 重试读取已有答案，每道新题使用独立标识。未指定标识时按轮次、摘要、详情、选项、自定义规则和原信号识别。业务决定键 `decisionKey` 不承担提问去重。异步扫描只读查找缺卡的轮次，锁定对应收件箱后复核。已领取或仍可答的卡保持有效，确认缺卡时才重新排队，手动暂停保持不变。
6. 两个控制面都按项目列明脱敏仓库和可用的只读来源。计划轮不指示下载。容器会话只获得挂载路径，异步接入按来源和上传摘要核对文件，无法核对时仅报告来源不可用。退出和取消时释放临时目录。
7. 单独取消厂长轮次时，撤销原领取权、未决卡片和专属会话，保留待处理的工位等待。取消结果和最近取消列表均返回 `retryAvailable`。可重试时通过 `POST` 请求 `retryPath`，否则读取 `retryReason`。重试再次核验身份、原运行、工位尝试和等待，沿用同一信号与动作并关联新收件箱。重复提交复用新轮次。业务暂停期间仍可重试绑定原工位的等待并办理答复，办理成功的信号立即结清，工位等业务继续后才能派发。已经执行成功的业务操作回执保留，已作废卡片的待处理回执不再复用。

8. 上传答复必须来自有效领取人提交的文件。控制面检查相对路径、排除私密文件和依赖目录，归档后把摘要和文件数关联到原卡。重复提交同一归档只恢复一次，内容冲突时拒绝替换。仅原轮次及经审批移交的执行轮次可以读取，须匹配业务系统和项目，并核验归档摘要。解包目录由本轮使用，容器只读挂载，退出时清理。上传不登记项目，不改变计划授权。执行获准后由厂长按需将源码复制到工作区子目录并登记或发布。
9. 聊天附件与本地项目答复分别授权。通过会话范围检查后，控制面归档本次提交的非空文件，并在消息入队或追加的事务中将归档摘要绑定到收件轮次。文件重名、非法路径或被排除的私密配置使本批提交失败。消息仅附文件名。计划移交执行和取消后重试时由服务端继承授权。读取时再次核对轮次、项目、业务系统和内容摘要，本机使用临时目录，容器仅获得挂载目录。轮次退出后清理临时文件。
10. 看板对话记录用户的宪法修改方案，设置页对话记录用户提交的完整草案。同步和异步厂长在可写邮箱轮次核对发起人记录和收件箱。若 `changeRequest` 非空，以方案核对来信，厂长根据现行正文和 MRL 修订完整宪法，保留未涉及的规则，将修订后的完整自然语言正文作为 `naturalText`。设置页按完整原稿核对来信，原样使用该正文。厂长调用 `platform.constitution.draft.save` 校验正文和对应的完整 MRL，通过后用同一份 MRL 调用 `platform.constitution.propose` 提交真人签批。参考 MRL 和编译要求只提供给匹配的厂长任务。过期轮次不提供新草案的 MRL。同一收件箱的后续补充按普通对话处理。
11. 厂长只可为本轮仍在等待的资源申请发起授权。Operator 通过 `browser.authorization.request` 已生成授权卡时，工作台收到创建事件即检查待办，拒绝对该申请再次发卡。厂长继续处理独立的 Machine 需求。原故障重试受理后，厂长将控制权交回平台等待后续事件，避免循环查询运行状态。

本机厂长执行时，可为当前项目登记的公开 HTTPS GitHub 仓库准备源码。先复用已缓存的来源。仅在缺少 Git 和本地缓存时，读取 GitHub 默认分支并下载 ZIP。计划轮、容器轮、其他仓库和仅检查来源可用性的调用不触发此下载。下载随轮次取消，失败时在来源事实中报告原因，仍允许厂长协调其他来源。

Bun 流式校验 ZIP，下载和展开大小默认各限 512 MiB，最多 10 万个条目。拒绝跨目录、重复路径、链接、特殊文件、Git 内部目录和平台缓存元数据。只有解压和校验成功后才发布缓存。归档来源以 `archive:sha256:` 标记版本，本机账号可用实际目录，容器只获得挂载位置。

同步和异步厂长处理来自 Harness 或脚本的普通 Operator 资源申请时，保留工具轨迹和会话诊断。申请结算事务按当前尝试的资源证据生成同一份聊天正文和时间线回复。模型输出及邮箱操作次数均不能证明资源已就绪。仅当原工位确已排队时通知调度器，暂停和等待中的工位不触发派发。项目源码和平台资源分配继续使用各自的受理流程。

普通申请已生成有效网页登录卡时，厂长回复确认发卡，动作进入 `waiting_human`，工位继续等待。平台只认可匹配本项目、请求、尝试、资源名及账号的授权及有效绑定。授权回调与厂长收尾按原运行串行核对，先完成授权的回执可供收尾复用，后完成授权时更新已结束轮次的业务状态，同一等待只派发一次。若主 Machine 已更换或未就绪，保留可重试的受阻回执。

重建请求受理后立即结束当前厂长执行，按已提交的关联读取新运行编号、状态和验收记录。原运行已取消，厂长不得再次唤醒它。新运行已结束但缺少匹配的验收记录时，回复仍须说明验收结果尚未确认。

## 6. 错误

邮箱创建时固定本轮提示词语言。参数诊断、资源错误和原任务重建反馈沿用该语言，即使平台设置在轮次中改变也不切换。同步和异步入口按内部请求对象识别邮箱来源，缺少该关联的普通 HTTP 请求使用界面语言返回相应重建提示。错误码、授权范围与重试条件保持一致。

邮箱通过 `BROWSER_AUTHORIZATION_INVALID` 或 `RESOURCE_REQUEST_INVALID` 指出缺少或不合规的字段，错误详情包含帮助入口。跨轮申请返回 `RESOURCE_SIGNAL_UNAVAILABLE`，已有直接登录卡返回 `BROWSER_AUTHORIZATION_ALREADY_REQUESTED`，新账号缺少名称返回 `BROWSER_ACCOUNT_NAME_REQUIRED`。错误回执不包含登录地址和授权码。

超出范围、审批未完成或领取失效时不得据此写入。邮箱拒绝和工具执行失败应分别诊断。未收到接收方回执时不能声称已通知或交付。

## 7. 验收测试

- 验收：`backend/tests/foreman-research.test.ts#Foreman recovery selects a successful direct retry while probing the browser in parallel`
- 验收：`backend/tests/foreman-research.test.ts#Foreman recovery retains both strategy failures after the probe window`

- 验收：`backend/tests/a2a-mailboxes.test.ts#binds Foreman A2A calls to the claimed conversation and fences restricted turns`
- 验收：`backend/tests/a2a-mailboxes.test.ts#requires a current positive peer review before one scoped external run and checks revocation before replay`

- 验收：`backend/tests/foreman.test.ts#named Foreman sessions isolate history, cursors and parallel work under one profile`
- 验收：`backend/tests/remote-harness.test.ts#node chat requires the exact local login grant and forwards only isolated plain text`
- 验收：`backend/tests/remote-harness.test.ts#bound Foreman chat dispatches after claim without local secrets, tools, native resume or uncertain fallback`
- 验收：`backend/tests/foreman.test.ts#named Foreman sessions drain reversed dispatches in durable order without running later turns`
- 验收：`backend/tests/foreman-cancelled.test.ts#named Foreman turns remain private across scoped chat, events, actions and controls`
- 验收：`backend/tests/foreman.test.ts#arbitration mailboxes inspect only their own candidates and record one advisory decision`
- 验收：`backend/tests/foreman.test.ts#assigned Foreman resolves a reviewed candidate once on both control planes without a human claim`
- 验收：`backend/tests/foreman.test.ts#both Foreman mailboxes prioritize real allocations and wait for the previous checkpoint before reassignment`
- 验收：`backend/tests/async-coordinators.test.ts#one hundred named Foreman sessions keep ordered claims and fenced cursors across two stores`
- 验收：`backend/tests/async-coordinators.test.ts#HA Foreman continuations use verified history on another controller and keep interrupted turns on their original host`
- 验收：`backend/tests/async-coordinators.test.ts#HA native login requires two live approvals, limits claims and rejects another controller's Operator cursor`
- 验收：`backend/tests/management-capabilities.test.ts#management help and examples use all nine prompt locales without changing operation arguments`

- 验收：`backend/tests/operator-configuration-preflight.test.ts#Foreman reads current instructions only for a scoped production Operator with a live claim`

- 验收：`backend/tests/prompt-catalog.test.ts#uses structured Foreman questions for user choices`
- 验收：`backend/tests/prompt-catalog.test.ts#keeps Foreman mailbox instructions as a compact on-demand skill pointer`
- 验收：`backend/tests/management-capabilities.test.ts#management help localizes descriptions and examples without changing tool contracts`
- 验收：`backend/tests/management-capabilities.test.ts#management help and static argument diagnostics follow the active prompt locale at request time`
- 验收：`backend/tests/management-capabilities.test.ts#an active Foreman mailbox retains its prompt locale for argument, resource and rebuild diagnostics`
- 验收：`backend/tests/management-capabilities.test.ts#Foreman resource guidance maps catalog IDs to binding and research parameters in both languages`

- 验收：`backend/tests/operator-handoff.test.ts#an accepted fault retry releases the Foreman scope before the Operator finishes`
- 验收：`backend/tests/operator-handoff.test.ts#Foreman reports only the committed resource disposition even when the Harness claims success`
- 验收：`backend/tests/operator-handoff.test.ts#Foreman wakes the resource owner once after a committed grant unless the run is paused`
- 验收：`backend/tests/operator-handoff.test.ts#accepted resource rebuild releases the Foreman and reports the persisted replacement without waking the source`
- 验收：`backend/tests/operator-handoff.test.ts#resource replies distinguish pause, queue, changed Machine, and verified replacement`
- 验收：`backend/tests/operator-handoff.test.ts#ordinary browser confirmation before or after Foreman settlement preserves the card and resumes once`
- 验收：`backend/tests/operator-handoff.test.ts#ordinary browser approval cannot bypass missing or replaced primary Machine`

- 验收：`backend/tests/management-capabilities.test.ts#resource help and mailbox preflight agree on QR login and conditional resource fields`
- 验收：`backend/tests/management-capabilities.test.ts#a Foreman can issue a browser card only for its own pending resource request`

- 验收：`backend/tests/foreman.test.ts#new Foreman sessions isolate prior replies and preserve historical follow-ups`
- 验收：`backend/tests/async-coordinators.test.ts#async Foreman session reset keeps active claims and isolates historical follow-ups`

- 验收：`backend/tests/operator-tools.test.ts#Operator tool discovery reports usable commands and versions from mounted sources`

- 验收：`backend/tests/foreman-cancelled.test.ts#cancelling a Foreman wait revokes old claims and retries the same question or permission in a new inbox`
- 验收：`backend/tests/operator-handoff.test.ts#question cards separate identical text across rounds and replay the same named request`
- 验收：`backend/tests/foreman-skill.test.ts#the Foreman mailbox helper uses the exact id/op protocol and reads its receipt`
- 验收：`backend/tests/foreman-skill.test.ts#stages the Foreman skill index, fragments and mailbox helper only for Foreman`
- 验收：`backend/tests/production-setup.test.ts#Foreman previews and publishes the same manual fields and cannot silently drop an input`
- 验收：`backend/tests/constitution-governance.test.ts#sync constitution compiles drafts and applies a current proposal only after administrator signoff`
- 验收：`backend/tests/constitution-governance.test.ts#async constitution compiles drafts and applies a current proposal only after administrator signoff`
- 验收：`backend/tests/foreman-skill.test.ts#local project requests require an explicit upload input without choices or operator linkage`
- 验收：`backend/tests/foreman.test.ts#applies a container Foreman mailbox request within its intake scope`
- 验收：`backend/tests/foreman-project-upload.test.ts#sync and async local project cards archive only uploaded sources and resume the same inbox once`
- 验收：`backend/tests/foreman-talk-attachments.test.ts#sync Foreman talk mounts only authorized multipart files in the target inbox and cleans up`
- 验收：`backend/tests/foreman-talk-attachments.test.ts#async Foreman talk mounts only authorized multipart files in the target inbox and cleans up`
- 验收：`backend/tests/foreman.test.ts#Foreman uploads stay with the requesting conversation and its approved plan`
- 验收：`backend/tests/foreman-plan-turn.test.ts#native approval unlocks mailbox writes while preserving reads during planning`
- 验收：`backend/tests/foreman-sources.test.ts#async intake supplies scoped repository facts and only mounts authenticated uploads`
- 验收：`backend/tests/foreman-sources.test.ts#Foreman source preparation redacts credentials and releases mounts even after cancellation`
- 验收：`backend/tests/source-fetcher.test.ts#source fetcher uses a persistent GitHub archive cache when Git is unavailable`
- 验收：`backend/tests/source-fetcher.test.ts#GitHub ZIP rejects links, reserved paths and oversized downloads or expansions before publishing`
- 验收：`backend/tests/source-fetcher.test.ts#only native Foreman execution without Git fetches a declared GitHub archive and exposes the cached checkout`

验证请求与回执关联、接入轮次的目标范围以及计划审批前后的读写权限。

## 8. 错误示范与正确示范

错误做法是为展示进度增加无产物的审批工位。正确做法是让控制面处理审批，让机器输出可验收的阶段产物。

## 9. 风险与注意事项

经验保存仅形成自身回执，不能解除故障或替代巡检。经验中不得包含凭据、私密业务值和宿主路径。
