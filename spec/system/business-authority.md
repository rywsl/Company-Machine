# 业务系统权责、发布与运行状态

## 1. 目的与范围

用户提出目标、提供资源并反馈。厂长在授权范围内组织运营、修订和恢复，保留给真人办理的事项通过人工卡片处理。Operator 使用 Machine 工具完成一个生产单元的工作，控制面保存业务图、工位状态和可追溯产物。

## 2. 依赖

- 实现：`backend/src/production-architecture.ts#parseProductionDesign`
- 实现：`backend/src/production-delivery.ts#frozenUnitDesign`

- 实现：`backend/src/foreman-mailbox.ts#foremanMailboxPromptLocale`
- 实现：`backend/src/operator-run-rebuild.ts#rebuildRejection`

- 实现：`backend/src/production-setup.ts#planSetup`
- 实现：`backend/src/production-setup.ts#setupReadiness`
- 实现：`backend/src/production-machine.ts#primaryMachineReadiness`
- 实现：`backend/src/operator-run-rebuild.ts#rebuildPlan`
- 实现：`backend/src/operator-run-rebuild.ts#checkRebuiltUnits`
- 实现：`backend/src/operator-run-rebuild.ts#replayRisk`
- 实现：`backend/src/operator-run-rebuild.ts#checkFaultRetryBinding`
- 实现：`backend/src/operator-run-rebuild.ts#readRunBindings`
- 实现：`backend/src/db.ts#rebuildBusinessRun`
- 实现：`backend/src/async-db.ts#rebuildBusinessRun`
- 实现：`backend/src/db.ts#verifyOperatorFaults`
- 实现：`backend/src/async-db.ts#verifyOperatorFaults`
- 实现：`backend/src/production-architecture.ts#machinePublicationProblem`
- 实现：`backend/src/production-delivery.ts#requireProductionMachines`
- 实现：`backend/src/operator-machines.ts#operatorDispatchTask`
- 实现：`backend/src/production-arguments.ts#productionArgumentError`
- 实现：`backend/src/db.ts#applyProductionSetup`
- 实现：`backend/src/async-db.ts#applyProductionSetup`
- 实现：`backend/src/db.ts#pauseBusinessRun`
- 实现：`backend/src/async-db.ts#pauseBusinessRun`
- 实现：`backend/src/permission-wait.ts#resumePausedUnits`
- 实现：`backend/src/permission-wait.ts#readyAfterWait`
- 实现：`backend/src/db.ts#completeUnitRun`
- 实现：`backend/src/async-db.ts#completeUnitRun`
- 实现：`backend/src/production-delivery.ts#freezeProduction`
- 实现：`backend/src/business-run-parameters.ts#businessRunParameterContract`
- 实现：`backend/src/business-run-parameters.ts#businessRunInputs`
- 实现：`backend/src/business-run-parameters.ts#previewRunInputs`
- 实现：`backend/src/business-run-parameters.ts#usableRunParameter`
- 实现：`backend/src/production-setup.ts#checkRunInputs`
- 实现：`backend/src/production-delivery.ts#productionInputs`
- 实现：`backend/src/production-history.ts#inspectDeliveryHistory`
- 实现：`backend/src/production-history.ts#restoreDeliveryHistory`
- 实现：`backend/src/production-history.ts#restoreAsyncDeliveryHistory`
- 实现：`backend/src/business-graph-authority.ts#architectureRelease`
- 实现：`backend/src/production-architecture.ts#resolveArchitecturePorts`
- 实现：`backend/src/production-architecture.ts#initialArchitectureProblem`
- 实现：`backend/src/production-architecture.ts#inaccessibleReviewUnits`
- 实现：`backend/src/production-architecture.ts#systemInputMatches`
- 实现：`backend/src/production-setup.ts#setupProjection`
- 实现：`backend/src/business-graph-authority.ts#activeGraphReleaseId`
- 实现：`backend/src/business-graph-authority.ts#graphPublicationChecks`
- 实现：`backend/src/business-graph-authority.ts#graphRevision`
- 实现：`backend/src/production-releases.ts#productionReleases`
- 实现：`backend/src/production-releases.ts#promoteProductionRelease`
- 实现：`backend/src/production-releases.ts#publicationWrites`
- 实现：`backend/src/production-releases.ts#publishedUnit`
- 实现：`backend/src/production-releases.ts#localRunPublication`
- 实现：`backend/src/production-releases.ts#providerRunPublication`
- 实现：`backend/src/operator-skills.ts#OperatorSkills`
- 实现：`backend/src/production-releases.ts#releaseInputDigest`
- 实现：`backend/src/production-coordination.ts#observeProduction`
- 实现：`backend/src/production-coordination.ts#graphGuard`
- 实现：`backend/src/production-coordination.ts#submitGraphCompetition`
- 实现：`backend/src/production-coordination.ts#reviewFrozenDraft`
- 实现：`backend/src/production-coordination.ts#reviewLegacyMove`
- 实现：`backend/src/production-coordination.ts#scriptRevision`
- 实现：`backend/src/production-coordination.ts#writeScript`
- 实现：`backend/src/management-resources.ts#productionCompetition`
- 实现：`backend/src/production-lineage.ts#decodePinnedMachine`
- 实现：`backend/src/production-lineage.ts#recordExecutionHistory`
- 实现：`backend/src/business-graph-authority.ts#graphBaseline`
- 实现：`backend/src/business-graph-authority.ts#graphEditorSnapshot`
- 实现：`backend/src/business-graph-shadow.ts#runBusinessGraphShadow`
- 实现：`backend/src/business-graph-harness-shadow.ts#readGraphShadowCases`
- 实现：`backend/src/business-graph-harness-shadow.ts#graphShadowFixtureDigest`
- 实现：`backend/src/async-db.ts#answerForemanQuestion`

## 3. 接口

具名厂长会话通过 `business.architecture` 读取架构和普通图的基线，或通过有效的架构预检建立基线。服务端按会话与业务保存架构版本、图摘要、发布编号和生产资源摘要。提交 `business.graph` 时检查原领取权以及最近读取的版本，缺少读取记录或伪造版本直接返回 `BUSINESS_GRAPH_READ_REQUIRED`。已确认的图、架构和依赖竞争保留脱敏候选，返回 `BUSINESS_GRAPH_COMPETITION` 及案件编号。同一业务共用独立裁决会话。异步邮箱在原事务内保存候选、案件和回执，提交后才唤醒裁决。裁决只记录拟采用的候选，不能直接推进生产版本、修改权限或省略原有校验。

厂长随生产单元版本维护 `design`，记录分工与取舍、异常与恢复边界、验证方式和本次变更。四项各为 1 至 2048 字符。旧版本缺失时预检给出 `UNIT_DESIGN_MISSING`，诊断仍可从当次冻结契约读取职责、自动化依据、输入输出与绑定。设计摘要的指纹与交付验收摘要独立，诊断不把运行参数或自定义元数据带入设计说明。

- 普通图的 `GET /api/v1/business-systems/{id}/graph/releases` 返回生效版本和 `baseRevision`。普通图未发布时，同一响应还提供经脱敏的 `baseGraph`，只包含编辑用的工位和连线字段。只有输入契约的图也将实际工位与依赖纳入版本摘要。保存草案、直接写图和回滚可携带 `expectedRevision`。服务端在写事务内比较版本与原图摘要，过期返回 `409 GRAPH_RELEASE_STALE`。未传此字段的旧客户端沿用提交时的基线。发布仍检查已保存草案的原始版本与图。
- `POST /api/v1/business-systems/{id}/graph/releases` 保存候选图和可选 `offlineSamples`，`POST /api/v1/business-systems/{id}/graph/releases/{releaseId}/shadow` 执行合成验收。发布、回滚时核对候选和验收结果。
- 管理员用 `GET /api/v1/releases?businessId={id}` 读取当前生效清单、资源摘要和历史。通过 `POST /api/v1/releases/{graphId}/publish` 和 `POST /api/v1/releases/{graphId}/rollback` 变更普通图。接口要求 `businessId`、`requestId`、`expectedRevision`、`expectedResources`。发布可携带已核对的 `expectedInputChanges`。操作说明见[生产发布与回滚](../../docs/zh-CN/production-releases.md)。
- `POST /api/v1/business-systems/{id}/improvements` 用稳定的 `artifact://` 或 `material://` 引用、可选运行和反馈建单。通过请求的 `PATCH` 或厂长邮箱 `business.improvement.plan` 选择重试、新运行、补丁或组合方案。
- 厂长用 `business.revision.create`、`business.control.request` 和 `business.control.apply` 变更实施版本和运行状态。操作记录目标、原因、范围、状态与生效时间。

默认会话以原轮次领取权和收件编号保存读取依据，`business.units` 会捕获普通图基线。重读、直接写入、发布或回滚成功时更新本轮依据。旧客户端没有显式版本时，直接写图和回滚按请求开始时的版本在写事务内核对。历史版本可确认的竞争会保留候选，过期的未改动编辑器或虚构版本只收到确定性拒绝。

脚本查询返回 `baseRevision`。更新脚本可携带 `expectedRevision`。事务按 Operator 核对模式、脚本、项目归属和原轮次领取权。不同脚本独立裁决，重复候选共享同一案件，裁决不会直接改写脚本。HTTP 旧版客户端可通过服务端保留的前一版本摘要核对竞争，未确认的版本号不能触发裁决。上述行为由第七节具名会话与默认轮次共享业务图的用例同时验收。

## 4. 数据格式

- 当前业务图表示 Machine、Operator 与物料流，内部安装、调用次序和工具切换由单元负责。独立有归档、分叉、重试或替换价值的产物应形成单元边界。运行固定可执行工位、依赖边、版本和输入。`UnitRun` 独立记录状态、尝试、领取凭据和输出。
- 公开创建接口不能用系统元数据或普通图附带生产架构。请先登记工位，再通过 `business.graph` 校验和发布。旧架构第一次补登记图版本也需通过验收校验。项目视图排除引用不可见质检 Machine 的单元及其端口。
- 运行创建时，已声明的生产架构按工位保存至 `production_contract`，包含输入来源、上下游端口、主 Machine 和输出验收条件。`required` 与 `acceptance.required` 同时存在时须一致。默认必交，连接必填输入的产物也必须交付。无架构的历史任务沿用原有调度语义。
- `unit_machine_products` 记录工位、尝试、产物、来源证明、端口和复用标志。完成事务生成 `production_receipt`，成功的上游只向对应连接交付验收通过的引用。领取时按冻结映射重新计算输入。
- 计划接受的物料变化用 `expectedInputChanges[{runId,unitId,inputDigests}]` 表示。合成样本最多 10 项，每个 Operator 只能声明一次，指定 `unitId`、`profileId`、`runtime`、`model`、固定摘要 `image`、可选 `baseUrl`、`task` 和 1 至 50 项 `outputDigests`。
- 记录摘要取 `{kind,recordType,summary}` 规范 JSON 的 SHA-256。样本摘要包含工位、配置、运行时、模型、镜像、端点、任务与排序后的 `expected`，外部样本另含 `network=egress`。

## 5. 行为

暂停业务只暂停排队和执行中的工位，并保留会话检查点。已处于 `waiting_resources` 的工位保留等待原因、原 Inbox、尝试、会话和产物。暂停期间收到用户或厂长的有效答复、授权或资源后，办理结果落库，工位转为 `paused`，不派发。继续运行只放行已具备执行条件的工位。旧版暂停记录仍持有待处理 Inbox 时，继续运行会还原原来的等待。取消后重试使用新尝试，过期答复无权唤醒新工位。

新库直接建好交付字段。旧库升级时先检查是否存在可恢复的运行，空库无需启动恢复事务。首次升级交付契约时，只有本次运行固定的同系统已发布版本包含完整架构，且工位、连线、输入与冻结记录一致时，才为未完成运行恢复契约。已有工位完成或取消、原版本不可证明、执行快照冲突时不回填。现行架构不参与历史推断。调用 `inspectDeliveryHistory(store, systemId)` 获取只读疑点清单，按 `needs_review` 人工核对，报告省略输入内容和凭据。对已完成业务不改结果、不自动重跑，没有历史声明迹象的普通任务沿用原有语义。

### 5.1 发布与回滚

已有业务图指针是唯一生效依据。新建普通图草案时，在同一事务中登记图内容和资源摘要。兼容入口及管理入口发布或回滚都检查摘要。未登记摘要或资源变化时，要求重新保存草案。管理入口还在写事务内核对管理代次、期望图版本和资源摘要。首次成功登记的请求返回发布回执，重放返回同一回执，参数变化拒绝。架构管理的业务仍由生产配置流程校验发布。

业务图、生产架构和正式发布清单在同一事务提交。清单记录工位配置摘要、Operator 配置版本、授权绑定摘要、技能版本、已激活运行修订及验证报告摘要。普通图的显式发布和回滚将脚本及 Machine 源码引用写入独立封存记录，清单只记录该记录的摘要。新运行创建和工位领取时按原发布版本还原可执行内容，校验完整资源摘要和现有授权。原技能版本独立于当前技能头，按运行而非尝试固定，不混用待试技能或当轮新建草稿。未显式发布的直接写图和架构配置保留原运行规则。

无法核验旧内容、配置或权限时拒绝执行，禁止用当前版本补写历史。已发布脚本不在查询清单中返回。运行快照不能作为访问凭据。仅从经过内容校验的运行快照读取已封存的 Machine 源码。按分配登记执行状态、检查点的封存与接管、核对证据和已确认结果。失败尝试不生成成功回执。

1. 普通图用本系统最新五个已完成运行的冻结边、输入输出、封存记录和文件授权做物料回放。按依赖比较有序输入，不启动 Harness、调用 Sink 或生成新产物。发布时按最新样本重验有意变化。缺少样本、覆盖不全或接受输入变化时保留 `not_performed` 和原因。两个入口回滚时都重验最新冻结样本，并保留原发布的物料报告。
2. 声明的合成样本按工位持久保存，更新须用新草稿。生产配置、图、样本及修订变化后重新核验证据。发布或回滚涉及声明工位时须有匹配且全部通过的影子记录。离线运行使用预载固定镜像和合成输入，不携带生产会话、密钥和项目文件。
3. 异步入口另支持受部署批准的外部样本。`MAO_GRAPH_SHADOW_PROVIDER` 绑定 `systemId`、`fixtureDigest`、`baseUrl` 和 `credentialRef`。使用独立 `vault://shadow/` 凭据和 `MAO_EGRESS_RELAY_IMAGE`，只访问获准 HTTPS 端点。项目凭据操作须保护部署保留的 `vault://shadow/`、`vault://kms/` 命名空间。

### 5.2 并行工位与控制

1. 只有全部前驱完成后才启动汇合节点。Operator 先结束时，仅结算自己的 UnitRun。并行 Machine 保留运行状态和领取权，仍能提交失败。整条运行不能在必需工位尚未完成时提前成功。已有运行保持冻结拓扑。
2. `future` 用于新运行，`queued` 还覆盖目标的排队或等待工位，`running` 进一步处理正在执行的目标并撤销旧领取权。旧工作者不得提交完成或产物，其他工位不受影响。重启只替换目标尝试。
3. 异步反馈决策与新运行、重试、修订及控制在事务内提交。重复决策复用结果，关联运行状态回写反馈，纯补丁在控制生效后完成。

### 5.3 厂长对话与审计

按[信号约定](operator-signals.md)区分需要处置的消息与普通进展。厂长在同一范围串行领取，固定配置和凭据引用，按[会话规则](agents.md)续接。异步邮箱按轮次和请求编号保存摘要与成功回执，业务写入、审计和回执一起提交。开单记录可信来源，首个终态与待通知结果共同持久化，按运行及事件序号向原范围投递。

计划审批后暂停仍保留执行归属。巡检或重复批准不能自动唤醒暂停轮次。转交未消费的审批时同步移除原排队工作。结构化问题关联原 Inbox，答复、同范围决策、继续派发和事件按[人工待办规则](inbox.md)一起提交，决策读回保持 JSON 类型。

### 5.4 生产架构变更

结构校验通过后允许保存尚在搭建的生产架构。`business.architecture.validate` 返回按单元列出的 `machineReadiness`，架构提交与回读在 `validation` 中返回同一检查。项目视图仅列出可见单元。`business.operator.ensure` 同时核对执行器和主 Machine，主 Machine 缺少可调用定义或不支持必交类型时返回 `ready=false` 和 `missing` 中的 `primaryMachine`。

必交类型合并工位、系统输出与下游必填输入的要求。只有同一系统、状态就绪且具备可调用发布定义的主 Machine 才能通过检查。浏览器 Machine 返回网页结果，不能签发业务产物回执。自编 Machine 的工具全部限制了 `productKinds` 时，合并后的类型须覆盖必交类型。既有本系统入口未限制产物类型时，继续由实际交付回执验证产物。

工作区图对已就绪 Operator 所绑定的不可交付主 Machine 显示阻塞。再次发布同一 Machine 时，若新定义不支持现有单元的必交产物，拒绝替换并保留旧版本。创建可派发的生产或调试运行时，在事务内按冻结输出检查主 Machine，失败返回 `BUSINESS_RUN_CONTRACT_INVALID`，不留运行记录。`dispatch=false` 允许保存静态计划。脚本和 Harness 执行前均按原运行冻结的 Machine 标识重新检查实时可调用性，覆盖延迟派发、恢复与重试。重新绑定其他 Machine 后须新建运行，原运行保留原标识。

工位诊断返回 `frozenPrimaryMachineId`。主 Machine 已更换时，厂长原地重试返回 `RUN_REBUILD_REQUIRED`。已领取的对应故障或主 Machine 申请轮次可以发起 `business.run.rebuild`，由平台核对项目、尝试、冻结输入及当前发布版本。若原申请要求网页登录，只有同一项目和本次尝试的登录票据与卡均已完成，且请求的账号绑定及授权仍有效，才能从该申请发起重建。自动重建限于独立运行。发现 Machine 调用、终端执行、交付、其他正在处理的工位、未结人工事项、跨系统产线或上游授权等重放风险时拒绝。暂停、取消、过期的申请不得重建。

两种存储均在同一事务中按原端口复用输入，走正常运行准入并核对工位、用途、端口、上下游关系和验收约束，仅允许目标主 Machine 的绑定更换。任一检查失败保留原等待。成功后持久化唯一的 `operator_run_rebuilds` 关联，取消旧运行，提交后派发新运行。诊断用 `replacementRunId` 与 `rebuiltFrom` 双向追溯。重复请求不重复派发，旧运行的通用重试返回 `RUN_ALREADY_REBUILT`。新运行完成且目标工位的实际验收回执与新冻结契约一致时，才核销原申请并把原轮次改为 `verified`。

系统端口首先遵守 `targetUnitId` 和 `targetPortId` 的限定。可按同名端口或 `unitId:portId` 唯一定位。只指定单元且名称不同的别名，要求对应方向仅有一个候选端口。系统输入只绑定没有上游转换的输入。范围投影保留实际指向可见工位的端口。多个候选、无目标或重复系统端口名均拒绝。

发布与冻结运行时核对系统输入的 `materialKind`、系统输出的 `artifactKind`，以及转换上游产物、转换声明和下游物料的类型。数据流两端同时声明 Schema 类型时，来源类型须被目标接受，允许整数流入数值端口。递归比较同名属性和数组项的类型，保留未指定类型的既有契约。此检查不执行完整 JSON Schema 实例验证。

具名参数只进入其绑定端口。普通物料按类别匹配仍未填值的根输入，仅有一个候选时自动分配。多个候选返回参数错误。领取下游工位时，还核对上游回执的产物类型与目标物料类型。

工作区和厂长按同一份生产架构列出手填参数。若系统输入对象只声明一个与端口同名的可填写标量，且不要求其他属性，表单沿用该属性的标题、类型和取值约束，必填性取自系统端口。提交时校验标量，再按原对象结构编码为端口值。例如 `parameters={"topic":"春游"}` 交付为 `topic={"topic":"春游"}`。直接声明的文本端口仍交付 `topic=春游`。多属性对象和未声明属性的物料不展开为表单。

预检和正式提交均检查新增或修改的系统输入。手填端口使用 `inputMode=manual`，可填写的标量允许省略。只接受所选物料的端口声明 `inputMode=material`，按物料类别绑定，拒绝用表单参数或普通键值字符串代替物料。历史物料端口未指定模式时，保持原声明和目标可继续使用。有效回执的 `parameters` 和 `materialInputs` 仅列出本次权限范围内的输入。

无法生成手填字段、无可用候选值、上下界冲突、必填根端口仅有可选来源时，预检返回 `valid=false` 并标明字段及修正建议。未预检直接提交也返回 `BUSINESS_ARCHITECTURE_INVALID`，保留原版本及工位绑定。显式手填的根输入即使可选也须有系统入口。

声明架构后，工位、端口与转换统一由架构生成。实际变更在同一事务中保存完整架构、对应图和版本，并在架构事件与新运行中记录同一 `graphReleaseId`。幂等提交保留版本，已创建运行保留原图和契约。历史版本指向与架构不符时，读取和新运行忽略该指针。

创建业务系统时丢弃调用方提供的 `graphReleaseId`。普通图和架构图均须核对当前版本属于本系统、已发布且图内容一致。缺失版本、草案、其他系统版本或图内容不符时，系统详情、版本列表和新运行均不引用该版本。核对不改写历史运行。

登记项目会创建资源和默认工位。已有发布版本、影子样本或生产架构时，登记操作保持生效图、运行参数和版本不变。声明影子样本后若仍使用隐式默认图，先保存登记前的工位和依赖，避免新增工位直接进入执行。尚未发布且无影子样本的异步默认图追加工位时保留既有输入声明。

架构管理的系统在版本列表返回 `architectureManaged=true`、`canEdit=false`。普通图草案、发布、回滚、替换和影子执行返回 `409 GRAPH_MANAGED_BY_ARCHITECTURE`。架构生效前已经领取的影子任务不能写回通过结果。尚无匹配版本的历史架构允许登记一份与现有架构及图完全相同的快照。

项目厂长执行轮用 `business.operator.ensure` 按业务系统和 `stageKey` 预留普通工位，复用已有匹配工位。预留不创建开发角色、不复制其他工位授权、不参加默认图运行。`business.architecture.validate` 在计划轮也可预检，`valid` 表示架构是否有效，`errors`、`fields` 和 `nextAction` 指导纠正。预检和幂等重放不计业务变更。

阶段键发生跨项目冲突时，默认返回范围错误和可选办理入口。只有当前系统、项目和活动领取记录一致，且项目执行轮显式设置 `requestSystemReview=true`，才可创建同一业务系统的厂长协调轮。每个原轮的同一阶段仅投递一次。系统轮结束后只把处理状态和复核指引回送原轮，保留原项目权限，不传递系统轮的对话或其他项目资源。项目调试在运行创建事务内复核所有执行工位、架构绑定和关联物料的项目归属。

将互相依赖的单元、端口和转换一起提交 `business.graph`。更新现有架构须以预检或读取返回的 `baseRevision` 填写 `expectedRevision`。项目权限只覆盖同项目 Operator 与 Machine 组成的单元，其他项目的单元、共享端口和跨项目连线保留。预留转正、架构、工位映射和事件同一事务完成。单项声明沿用同一逻辑，登记架构转换须有 `materialKind`，不产生运行流转记录。材料引用可用 `material://source/1`，禁止本机路径和秘密引用。`business.artifact.record` 还须指定 `unitId`，不能代替运行验收。

## 6. 错误

同步和异步控制面向厂长邮箱返回重建、等待或重试被拒的回执时，沿用该轮次的提示词语言。判定是否允许重放以原申请、运行记录及结构化错误码为准，不能根据译文猜测授权。未通过重建校验的请求不得生成替换运行。

未确认的输入变化返回 `GRAPH_SHADOW_FAILED`。试图直接更新已声明样本的图时返回 `GRAPH_OFFLINE_SHADOW_REQUIRED`。同一邮箱请求编号改换参数时应报告冲突。

## 7. 验收测试

- 验收：`backend/tests/production-setup.test.ts#named Foreman graph writes retain competing proposals and revalidate catalog changes on both stores`
- 验收：`backend/tests/production-setup.test.ts#async named Foreman stores a rejected graph and its review in the original mailbox transaction`

- 验收：`backend/tests/production-architecture.test.ts#unit design is frozen per release independently of delivery and excludes runtime values`

- 验收：`backend/tests/operator-handoff.test.ts#business pause preserves unresolved waits and holds accepted answers until an explicit resume`
- 验收：`backend/tests/operator-handoff.test.ts#a permission grant during business pause settles the exact wait without dispatching`
- 验收：`backend/tests/operator-handoff.test.ts#secret and capability resolutions stay paused while active sessions still resume from their checkpoint`

- 验收：`backend/tests/production-setup.test.ts#project intake only reports a business change after the architecture commits`
- 验收：`backend/tests/production-setup.test.ts#Foreman can replace an intake placeholder but cannot republish a primary Machine without its required products`
- 验收：`backend/tests/production-delivery.test.ts#rebuilding a replaced primary preserves inputs and verifies only the replacement's accepted output`
- 验收：`backend/tests/production-delivery.test.ts#a login request may rebuild a changed primary only after the same card is applied and the browser grant is live`
- 验收：`backend/tests/production-delivery.test.ts#unsafe replay or changed acceptance rolls back the replacement and preserves the old wait`
- 验收：`backend/tests/production-delivery.test.ts#the Foreman mailbox rebuilds only the claimed Machine request and returns the frozen binding in diagnosis`
- 验收：`backend/tests/production-delivery.test.ts#a primary Machine must support every required product at admission and retain its frozen identity on retry`
- 验收：`backend/tests/production-setup.test.ts#Foreman previews and publishes the same manual fields and cannot silently drop an input`
- 验收：`backend/tests/production-setup.test.ts#manual port checks reject unusable forms and preserve unchanged historical material inputs`
- 验收：`backend/tests/production-delivery.test.ts#mixed manual values and required material ports bind together and still reject missing materials`
- 验收：`backend/tests/production-setup.test.ts#sync Foreman reserves and commits dependent stages atomically`
- 验收：`backend/tests/production-setup.test.ts#async Foreman reserves and commits dependent stages atomically`
- 验收：`backend/tests/production-delivery.test.ts#a normal ACP end without products fails the first stage without launching the downstream agent`
- 验收：`backend/tests/production-delivery.test.ts#architecture rejects conflicting required flags and malformed file criteria before publication`
- 验收：`backend/tests/production-delivery.test.ts#upgrade restores only a matching frozen release and lists historical doubts without changing completed or undeclared runs`
- 验收：`backend/tests/business-runtime.test.ts#a parallel Machine retains its claim and can still fail after its Operator finishes`
- 验收：`backend/tests/business-runtime.test.ts#dispatches a join once all predecessors complete in a historical frozen graph`
- 验收：`backend/tests/business-graph-shadow.test.ts#async graph publishing records coverage and keeps replay out of the production queue`
- 验收：`backend/tests/production-releases.test.ts#production publication and rollback fence graph and resources and preserve running versions on both stores`
- 验收：`backend/tests/production-releases.test.ts#explicit publication pins script, Machine and skill versions on both stores and rechecks grants on claim`
- 验收：`backend/tests/local-business-matrix.test.ts#both stores run the published script and Machine after both live sources change`
- 验收：`backend/tests/storage-cutover.test.ts#frozen storage cutover preserves Foreman history and CAS, renews authority and invalidates host and Git grants`
- 验收：`backend/tests/production-releases.test.ts#frozen publication conflicts preserve one sanitized draft across legacy and management requests`
- 验收：`backend/tests/production-releases.test.ts#frozen Machine sources and failed attempts retain verified checkpoint and reconciliation lineage`
- 验收：`backend/tests/web-contract.test.ts#local web graph releases publish, reject stale drafts, and roll back without changing prior runs`
- 验收：`backend/tests/production-setup.test.ts#both stores bind runs to the declared architecture and reject stale graph editors`
- 验收：`backend/tests/production-setup.test.ts#both stores open an unpublished graph and its revision together after another project arrives`
- 验收：`backend/tests/production-setup.test.ts#both stores bind ordinary runs only to their own matching published graph`
- 验收：`backend/tests/production-setup.test.ts#project intake preserves published input contracts and shadow-controlled graph versions`
- 验收：`backend/tests/production-architecture.test.ts#explicit system ports stay scoped through validation, projection and frozen input binding`
- 验收：`backend/tests/production-architecture.test.ts#Web and Foreman expose a wrapped topic and both manual modes deliver the declared object`
- 验收：`backend/tests/production-architecture.test.ts#wrapped scalar constraints preserve port optionality and complex materials stay intact`
- 验收：`backend/tests/production-architecture.test.ts#public creation and plain graph releases cannot bypass quality publication`
- 验收：`backend/tests/production-architecture.test.ts#same-name and same-kind inputs require unambiguous mapping without implicit fan-out`
- 验收：`backend/tests/production-architecture.test.ts#port schemas and material kinds must be compatible in the direction of delivery`
- 验收：`backend/tests/async-foreman-control.test.ts#a runtime revision preserves the target identity and restarts only its old claim`
- 验收：`backend/tests/async-server.test.ts#the async Foreman replays a committed business update after another control plane takes over`

验证并行 Machine 可迟到失败、汇合不抢跑、物料回放不投产、变更不改历史拓扑、修订仅影响目标，以及邮箱请求交接后不会重复写入。

## 8. 错误示范与正确示范

错误做法是将 Operator 的完成消息作为整个生产单元的成功回执。正确做法是按工位核对终态、依赖和 Machine 收货记录，再汇总运行结果。

## 9. 风险与注意事项

物料回放验证输入关系，合成影子验证绑定与输出摘要，生产运行验证真实交付。三种结果应分别呈现，用户看到的业务记录应包含可读摘要和可追溯引用。
