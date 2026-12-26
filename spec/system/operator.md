# Operator 执行与 Machine 收货

## 1. 目的与范围

业务 Operator 选择 Machine 工具、传递输入、报告信号并等待结果。Machine 负责业务实现与生成产物。Registry 工位另有基于快照的调用与转录接口。

## 2. 依赖

- 实现：`backend/src/operator-perception.ts#perceptionScope`
- 实现：`backend/src/operator-perception.ts#invokePerception`
- 实现：`backend/src/operator-perception.ts#withPerceptionTurn`
- 实现：`backend/src/operator-perception.ts#drivePerceptionTurns`
- 实现：`backend/src/operator-perception.ts#perceptionSession`
- 实现：`backend/src/foreman-trace-detail.ts#privateA2ATool`
- 实现：`backend/src/unit-recovery.ts#trackUnitCall`
- 实现：`backend/src/operator-run-rebuild.ts#recordedUnitEffects`

- 实现：`backend/src/a2a-client.ts#createA2AClient`

- 实现：`backend/src/execution-model.ts#ownerMatches`
- 实现：`backend/src/remote-harness.ts#approvedHarness`
- 实现：`backend/src/remote-operator.ts#runRemoteOperator`
- 实现：`backend/src/remote-operator.ts#operatorRoute`
- 实现：`backend/src/host-service.ts#liveOperator`
- 实现：`backend/src/execution-ledger.ts#ExecutionLedger`

- 实现：`backend/src/operator-skills.ts#operatorSkillCandidate`

- 实现：`backend/src/prompt-composition.ts#operatorContract`
- 实现：`backend/src/prompt-composition.ts#composeOperatorTask`
- 实现：`backend/src/prompt-feedback.ts#operatorFeedback`
- 实现：`backend/src/production-machine.ts#primaryMachineReadiness`
- 实现：`backend/src/operator-browser-login.ts#operatorLoginArguments`
- 实现：`backend/src/legacy/operator.ts#renderBrief`

- 实现：`backend/src/operator-program.ts#OperatorProgram`
- 实现：`backend/src/script-boundary.ts#compileScriptBoundary`
- 实现：`backend/src/script-boundary.ts#decideScriptExit`
- 实现：`backend/src/script-responsibility.ts#compileScriptResponsibility`
- 实现：`backend/src/script-responsibility.ts#scriptResponsibility`
- 实现：`backend/src/author-repair.ts#dispatchAuthorRepair`
- 实现：`backend/src/machine-supervision.ts#scriptExitWrites`
- 实现：`backend/src/machine-supervision.ts#recoverLocalRepairs`
- 实现：`backend/src/machine-supervision.ts#recoverProviderRepairs`
- 实现：`backend/src/operator-program.ts#operatorExecution`
- 实现：`backend/src/operator-machine-client.mjs#deliver`
- 实现：`backend/src/production-delivery.ts#freezeProduction`
- 实现：`backend/src/operator-program.ts#readOperatorPrograms`
- 实现：`backend/src/operator-program-runtime.ts#runManagedProgram`
- 实现：`backend/src/operator-program-schema.ts#operatorProgramSchema`
- 实现：`backend/src/script-operator-container.ts#runOperatorScript`
- 实现：`backend/src/async-coordinators.ts#AsyncOperatorCoordinator`
- 实现：`backend/src/operator-skills.ts#OperatorSkills`
- 实现：`backend/src/platform-contract.ts#openOperatorMailbox`
- 实现：`backend/src/platform-contract.ts#writePlatformContract`

- 实现：`backend/src/operator.ts#OperatorCoordinator`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/operator-machines.ts#operatorTask`
- 实现：`backend/src/production-delivery.ts#evaluateDelivery`
- 实现：`backend/src/production-delivery.ts#deliveryAvailable`
- 实现：`backend/src/production-quality.ts#productionQuality`
- 实现：`backend/src/production-quality.ts#reviewerBinding`
- 实现：`backend/src/production-quality.ts#checkQualityNumbers`
- 实现：`backend/src/operator-machines.ts#reviewProducts`
- 实现：`backend/src/db.ts#recordMachineOutputs`
- 实现：`backend/src/legacy/operator.ts#buildInvocation`
- 实现：`backend/src/legacy/operator.ts#parseTranscript`

- 实现：`backend/src/capabilities/application.ts#applicationProvider`
- 实现：`backend/src/capabilities/application.ts#applicationContract`
- 实现：`backend/src/crossdesk-local.ts#checkboxState`
- 实现：`backend/src/capabilities/application-policy.ts#compileApplicationPolicy`
- 实现：`backend/src/crossdesk-local.ts#LocalDesktop`
- 实现：`backend/src/capabilities/inside.ts#prepareInside`
- 实现：`backend/src/capabilities/inside.ts#foremanProjection`
- 实现：`backend/src/capabilities/inside.ts#InsideSession`
- 实现：`backend/src/capabilities/inside.ts#operatorCapabilityServers`
- 实现：`backend/src/capabilities/catalog.ts#Catalog`
- 实现：`backend/src/capabilities/mcp.ts#mcp`
- 实现：`backend/src/capabilities/api.ts#openapi`
- 实现：`backend/src/capabilities/api.ts#graphql`
- 实现：`backend/src/capabilities/policy.ts#systemPlan`

## 3. 接口

内置方法见 `skills/mao-operator/SKILL.md`。工位在本机或容器内通过 `operator.skill.save` 保存私有技能，使用 `operator.skill.list` 和 `operator.skill.read` 查看自己的版本和文件。可执行版本包括 Bun 程序与可选模块。独立试用同时验证程序执行和实际业务收货，失败草稿、未完成程序和仅阅读说明不能晋升为可执行版本。

`operator.script.start` 指定版本、可选入口、输入和逻辑请求标识，受理后交回 Harness 控制权。运行中的程序可使用 `checkpoint` 和 `progress` 记录状态。工位通过同一接口组的 `status`、`result`、`logs`、`pause`、`resume` 和 `stop` 检查或控制程序。生产运行的整体暂停、恢复和取消继续走原有运行控制。

应用源可选 [受管 MCP](../mrl/machine/application.mrl)。宿主提供 desktopApplications 和独立审核的配置配方。只有 custom、crossdesk_app_mcp、recipeRef 与修订匹配的 MCP 源使用此路径。配置和运行共享本机桌面控制域。人工申请阻止后续操作，已发送的操作结束后才授予控制。交还后重新发现。应用绑定会校验桌面代次、工具合同和独立只读身份。两次连接失败才可检查设置，仅凭宿主认定的受管关闭证据允许一个已审核的配置输入。按业务、Machine、单元运行、源和配方记录两次变更上限，输入前保留槽位。缺少回执停止自动配置。关闭输入后重新读取设置并核对 MCP 身份和工具。重启后先用新桌面授权只读检查未确认的配置槽位。已开启才确认原槽位，关闭或无法判定时保留 pending 并升级，不再次发送配置输入。确认过程与桌面控制互斥。近期决策记录在 application.lifecycle 事件中。

[应用决策证明](../mrl/machine/Application.lean) 对 80 组合法帧证明配置条件、生产条件、未决效果禁重发和期限范围。决策时间为上限参数，外部程序实时时限、宿主证明来源、用户选择及实际业务回执仍须独立验证。带 lookup 配方的写入按业务、目标、动作和效果键原子保留，审批号单独防重。仅匹配原尝试、工具修订、输入摘要、目标身份及已生效回执的只读核对可结束 pending。无证据或明确未生效时保留待核对，当前不自动重试写入。

Inside 能力独立于 MCU。宿主的 `capabilities/inside.json` 绑定业务、Operator、主 Machine 和源码修订，声明批准的工具及效果。MCP source 可以用 `surfaces.resources` 或 `surfaces.prompts` 独立授权，即使 `allow` 为空。surface 可以是字符串，也可以是带 `surface` 和 `allow` 列表的对象。资源 allow 项按 URI 或 resource name 匹配，提示词 allow 项按 prompt name 匹配。Operator 元数据 `capabilityPlan` 可按名称分配 native 或 cli，或提供只产生 `proposal(provider,tool,route)` 的 MRL 规则。MRL 中 `resource:<uri-or-name>` 和 `prompt:<name>` proposal 分别投影到 source 的资源和提示词 surface，同一 source 的多条 proposal 会聚合为显式 allow 列表。未列出的工具、资源 source、资源 URI、提示词 source 或提示词 name 不可用。外部接口不能声明系统命名空间。服务启动参数和地址留在宿主。缺少已要求的原生入口时拒绝派发，受限远端 Harness 暂不装配。

本机 ACP 会话使用当前工位邮箱上的 stdio MCP 桥，直接注册工具名。CLI 和独立脚本使用平台目录内的 `mcp2cli.mjs`。只配置 Inside 时不启动桌面服务。已装配感知运行时的 ACP 会话原生提供观察、执行、等待和中断，其余操作按需通过命令访问。MCP resources 与 prompts 通过同一 Inside 授权目录读取，支持 resources/list、resources/read、resources/subscribe、resources/unsubscribe、prompts/list 和 prompts/get。收到 tools、resources 或 prompts 的目录变更通知后，旧目录会失效并要求重新发现。原有感知授权和唤醒校验继续有效。

统一 Catalog 派发写操作时，将已批准的 `requestId` 同时传递给 MCP provider。MCP `tools/call` 在 legacy 与 modern 协议中都带有 `_meta.mao/requestId` 和 `_meta.mao/apply=true`。modern 协议保留调用方已有 `_meta`，再合并 MAO 元数据，因此协议版本标记和上游幂等键不会被覆盖。读取操作不注入写入元数据。该转发只建立协议级关联，仍由宿主在派发前完成审批、唯一操作号登记和回执核对。

发现前和调用时复核身份、配置和源码。发现 MCP 目录变更通知后拒绝旧会话。写操作要求宿主另行批准确定的尝试、操作、目录修订和输入摘要。派发前原子登记唯一操作号与恢复关联，丢失响应时保留 pending 并禁止同号重放。returned 仅代表取得协议回执。接口数据不产生正式产物，仍需满足原生产契约。

独立脚本输入和官方 Harness 的动态任务包含 `productionTask`，托管程序通过 `script.readInput()` 读取 `task`。当前领取者可无参数请求 `operator.task.get` 查看本阶段目的、主 Machine、可用工具、授权文件、待交端口和本次回执。用 `machine.list` 的 `machineId` 参数可直接查询主 Machine，结果标记 `primary=true`。主 Machine 不可用时，按任务中的申请说明联系厂长。

初始任务的 `productionTask.runOrigin`、托管程序的 `script.readInput().task.runOrigin` 和 `operator.task.get` 返回的 `runOrigin` 使用相同的运行记录。平台核对项目、业务系统、工位、运行和尝试次数。过期尝试不能读取新尝试的任务。来源字段的含义如下。

- `kind=independent` 表示独立发起的 Web、手动或厂长运行。单凭 `attempt=1` 无法识别独立运行。
- `kind=rebuild` 或 `verification` 表示平台登记了有效的重建或故障验证关联。只有目标工位收到原运行的 `sourceRunId`、`sourceUnitRunId` 和 `sourceAttempt`。
- `kind=retry` 表示同一工位运行进入下一次尝试，`initialKind` 保留首次运行的来源。无法确认的来源记为 `unknown`。
- `trigger` 只标明登记的触发渠道，未识别的值归为 `other`。渠道和调用者传入的元数据均不能证明重建关系或授予访问权限。历史风险记录不能证明本次已访问或已遇到相同风险。

具备托管能力的 Agent 在初始任务和 `operator.task.get` 中读取 `execution`。`deliveryBy` 为 `operator` 或 `script`。

| execution.nextAction | Agent 职责 |
| --- | --- |
| `prepare_script` | 启动适用的固定版本，缺少程序时先保存技能和代码再启动 |
| `repair_script` | 读取故障版本，修复交付逻辑，保存并启动新代码 |
| `diagnose` | 核查异常和断点，外部条件恢复后才可安全续跑 |
| `finish` | 核对已满足必交端口的回执，结束本轮 |
| `choose` | 可复用工作优先脚本化，判断型工作按授权执行 |

脚本和官方 Harness 通过邮箱 `machine.call` 请求工具。脚本输出的 `mao.machine_call` 只记录调用过程。`operator.signal` 将问题和执行状态交给厂长。Registry 用 `renderBrief` 渲染任务，`buildInvocation` 生成参数与环境，`parseTranscript` 读取执行摘要。

## 4. 数据格式

`script.readInput()` 读取运行身份、任务、参数和断点。最终输出由 `script.finish` 写入，状态为 `completed`、`waiting`、`retrying`、`needs_agent` 或 `failed`。断点限 512 KiB，进度限 8 KiB，参数和结果各限 128 KiB。较大内容用 `script.writeChunks` 分片，每片至多 512 KiB，按所属工位运行记录摘要和大小，读取时校验。平台仅在运行诊断的 `programHistory` 中展示执行版本、状态、尝试、等待与介入计数等运行信息，不返回脚本输入、断点内容或文件。

新版本由受信的工位邮箱把业务、工位、运行、UnitRun 和尝试号组成的上下文摘要写入版本文档。同一上下文重复保存幂等，不同上下文独立编写相同文件保留各自版本。采用时固定上游版本引用。宿主逐层核对版本、发布范围及完整文件清单，以原始修订、入口及其文件摘要确定脚本编写来源。重命名采用方的技能不改变归责。没有可信编写来源的旧脚本不得再次发布或采用。不会向采用方的脚本注入原作者的运行上下文。

程序快照按 UnitRun 和尝试编号索引。脚本与模型使用同一领取权和不同的邮箱目录。交接时先关闭模型邮箱，排队中的旧请求不能取得程序的交付权限。脚本进程不继承模型凭据。脚本接管后按工位运行条件在本机或独立容器启动，同步和异步控制面执行相同协议。

Machine 回执的 `products` 每项须有 `kind`、`summary`。`record_type` 可为 `artifact` 或 `material`，省略时按 `material` 处理。来源证明关联 Machine、可选 Operator、`runId`、`unitRunId`、`attempt`、`callId`，并按实际来源附带 `revisionId`、`ownershipDigest` 与已发布配置任务的 `configurationTaskRef`。存在配置任务引用时，调用绑定、生产证明和重放证明必须保持一致，历史 Machine 可省略该字段。

## 5. 行为

受审核的应用配方可选 `enable_checkbox`，仅允许把明确受管、未勾选的标准复选框打开。配方必须独立确认目标和漂移原因。受控端按原生控件的代次、边界和状态复查，MAO 在输入前再观察，检查唯一性、权限和当前代次。只要语义证据仍匹配，背景像素变化不阻止该操作。普通键鼠和文本仍需匹配原画面。输入后用新观察与应用身份、MCP 工具合同共同验收。未确认配置的重启核对通过只读观察完成，不能获取临时输入授权。

宿主为本地 Operator 接通运行时后，任务附 `mcu.operations`，Harness 还会收到 `mcu.harness` 声明。只有本地运行器既能恢复原会话又接通了持久等待服务时，`mcu.waitForWake` 才为真。控制面在实际的 Harness 回合之前读取待处理事件，按需将 `perceptionWake` 中的 `pending`、`blocked`、`gap` 传给该次生产任务。该提示不携带画面，也不承诺第三方运行器可以在生成期间接收新输入。

显式等待唤醒时，`drivePerceptionTurns` 在一次推理结束后保持本次领取、邮箱与受权租约。持久事件唤醒后，`perceptionWake` 可携带 `leaseId`、`surfaceId`、`kind`、`eventTypes` 和 `through`。恢复沿用原 Harness 会话，传输层确认同一官方会话标识后才能继续使用邮箱。唤醒通知本身不确认事件，也不授予输入权限。

启用 [V6.2 感知与执行](perception-runtime.md)时，Operator 按本次运行、工位运行和尝试限定租约。`execute`、`executeAsync`、`recover` 在派发前用 `trackUnitCall` 核对尝试编号并登记 `native` 调用，避免重启后自动重放未核实的外部动作。动作提交及对账写入 `operator.mcu.action.started` 和 `operator.mcu.action.finished`，计入工作日志和重建前的外部效果检查。日志中的 `returned` 仅说明调用返回，可能仍在执行中。回执不是 `completed` 或调用以 `unconfirmed` 结束时标记 `uncertainStep: true`，需要先核查原动作。只读观察不生成这两类动作日志。识别到 MCU 工具命令后，公开日志过滤该调用的参数、后续增量与返回内容。`mcu.correct` 也遵守这一过滤规则。纠正结果须在同一租约内重新观察，不能把标注回执当作外部动作完成证明。

管理员可以为单个工位授权[外部 Agent](a2a.md)。当前领取者通过邮箱主动发起对话、查询自己发起的任务并评价。外部平台没有工位的对话入口。工位尝试变化后不能继续使用旧的出站句柄。

远程工位的主机登录登记按 `harness:operator:<工位 ID>` 及 `harness.operator` 动作隔离，厂长的 `harness.chat` 不能代替工位授权。主机、业务范围、角色、资源和登记版本需同时匹配。运行前锁定正式发布、工位尝试、领取权、主机代次和登记版本。每轮只接受一个明确操作，支持工位任务、Machine 列表与调用、独立授权的浏览器动作、上报问题与结束请求。工具由管理端经现有工位接口逐次核验，沿用产物登记、质检和完成校验。独立请求编号绑定当前尝试，重复调用复用 Machine 回执。工位登录缺失、被撤销或连接代次变化时停止，不向本机登录回退。同步入口在已打开的业务数据库中检查是否存在工位绑定，无委托时不为本机对话另开管理连接。

同步、异步协调器从同一份[角色清单](prompts.md)选择生产或开发契约，按本次邮箱、Machine、技能、试用版本、授权反馈、恢复状态和 `execution.nextAction` 追加指引。任务布局将冻结上下文序列化为数据，与任务说明和完成条件分开。内置方法以 `prompts/capabilities/capability.operator-skill.yaml` 为源，挂载的 `contract/skills.md` 使用本轮语言。工位在运行中保存的私有技能和程序继续按各自版本验证，不随内置方法生成而改写。

### 技能程序的调度

实际生产有固定清单时，`choose` 也先核对适用范围、输入、授权和职责，优先用匹配的只读脚本处理重复读写。按本工位要求和冻结契约保留判断职责，排除会擅改规则或遗漏必需数据的版本。通过 Bun 直接调用挂载的辅助入口可提供使用证据，`*.test.*` 和 `*.spec.*` 文件仅用于测试，不作为程序入口或使用证明。

工位保存技能前，平台对去除首尾空白后只有一行且包含多处字面量 `\n` 的 TS、JS、MJS 文件进行 Bun 静态语法检查。检查禁用宏，不执行脚本，不改写字符串。无法解析时返回 `OPERATOR_SKILL_SYNTAX_INVALID`。已有版本保留原文供修复，清单列出异常文件。托管程序拒绝装载该版本，试用结束记为 `unverified`，不晋升也不再自动试用。修复须在原工位以相同 key 保存完整新版本，再按独立试用及业务验收规则验证。

同一工位同时只能有一次候选技能试用。暂停、等待登录或其他可在原尝试中恢复的资源等待保留固定版本和试用资格。执行故障（`waiting_resources` 且 `error=operator-execution-fault`）的重试会建立新尝试，故障诊断期间原试用不再占用名额。工位结束执行或下次选择版本时结算原试用，无使用证据的记为 `skipped`，保留再次试用的机会。有使用证据的保留证据并记为 `unverified`。两者均不晋升，也不改变原运行的故障状态。

运行冻结单元的 `automation`，产物契约摘要仍按原有字段计算。有必交端口、`deterministicInput=true`、无 `agentOnlyReason` 且 `preferredMode` 为 `hybrid`、`script` 或 `program` 时，具备托管能力的 Agent 必须把已发布主 Machine 的生产调用交给程序。保留清单查询、私有修订试运行、浏览器和独立授权流程。旧快照缺少自动化声明时不从现行架构推断。独立脚本仍按原协议执行。

程序报告完成后平台重读回执。缺交付触发 `delivery_incomplete`。本次 UnitRun 保存失败程序的可执行文件摘要集合，修复时仅改说明、键名、文件顺序或请求编号都不能恢复执行。原尝试已确认缺交付的草稿和同一尝试仅改文案的副本不参与后续独立试用。外部故障不作此标记。所有必交端口已有回执时，恢复该尝试的产物引用并阻止 Agent 再次启动或恢复程序。程序失败后已有的合格产物仍可收货，失败程序不能据此晋升。

平台从已固定版本或本次尝试自行保存的草稿加载程序，核验内容摘要。运行时先确认领取权再提交快照，更新时复查版本号和领取权。等待会释放脚本进程，保留定时唤醒与运行领取权。服务重启或暂停后重读原程序、已确认断点和同一尝试的 Machine 回执。相同版本和参数可复用上次进度，修复后的程序用 `resumeFrom` 明确标识兼容的前一个脚本。程序对可能重复的操作须用稳定请求标识核对回执。

[脚本边界证明](../mrl/machine/ScriptBoundary.lean) 对默认策略的有限域校验唯一性、责任约束、重试条件和预算。每次验收独立枚举全部输入并比对规则实际返回值、运行时表和证明中的决策表。指定 `LEAN_EXE` 时还运行 Lean 内核，并检验将未知效果改为重试的错误策略无法通过。Lean/Elan 是 MAO 的可选工具链。默认不下载，管理员显式设置 `MAO_LEAN_ENABLE=1` 后运行 `factory lean ensure [--root PATH]` 才会下载固定版本资产。`factory lean status` 只读检查缓存和清单，不联网。当前兼容基线固定为 Lean 4.19.0 与 Elan 4.5.0，安装包和 SHA-256 由平台代码固定，下载、解包、`elan --version`、`elan toolchain install` 与 `elan which lean` 全部成功后才标记 available。定理以来源分类、计数器和效果状态可信为前提，不涵盖取证、派单活性或实际外部副作用。

托管程序默认边界由 [MRL 规则](../mrl/machine/script-boundary.mrl) 和独立宿主合同共同决定。对来源、触发类型和两类剩余次数的 48 种组合校验唯一结果。来源未确认、策略版本变动或回执未决，均不允许自动继续。运行前和处理结果时复查未决调用。脚本报告的等待原因仅有 rate_limit、timeout、temporary_unavailable 和 dependency_unavailable 可自动退避，单次提示超过 15 分钟则交由责任方处理。累计两次介入后再次越界交厂长复核，变换错误名不会清空同一尝试的介入计数。

责任策略入口单独编译 [MRL 规则](../mrl/machine/responsibility.mrl)，为脚本边界提供 authored、context_state、phase 和 assessed 的责任求值。它目前作为独立验证入口，不替换既有 48 格脚本边界表。编译时验证代表路径，并穷举作者角色、上下文状态、阶段和受评动作的有限控制域，任何组合缺少唯一边界或责任主体都会拒绝编译。运行求值要求恰好一个边界和一个责任主体。

作者维修在进入 `dispatchAuthorRepair` 前再次调用同一份已编译责任策略。只有原始 Operator、原始编写上下文、`inside` 边界和 `dispatch="script"` 的决策可以继续重建脚本。责任策略拒绝时维修立即失败关闭并保留原故障证据，不得通过运行时分支绕过 MRL 的作者归属规则。该检查与脚本来源、版本、入口和执行回执核对处于同一维修事务。

程序断点、越界事件和维修义务在同一事务登记。当前编写尝试可在 300 秒内提交修订。其他本业务编写上下文按修订追溯。发现跨业务编写来源时由当前业务厂长核实。未决回执只待核对。超期从工位升级厂长，厂长超期后转隔离复查，定时检查不反复发送新消息。业务完成不直接清偿缺陷。核销当前尝试提交的替代修订须在复查时有不同尝试、相同工位和入口、改变的代码、受管程序成功及业务验收产生的独立晋升证据。诊断数据不包含原作者的私有脚本输入或检查点。

同业务其他尝试的脚本故障先回原工位。领取事务按编写上下文互斥，核对工位、业务、运行、尝试、绑定、当前授权和完整源文件。使用 rebuild 新建专用维修会话，独立请求目录只允许提交同一入口的候选修订或报告无法解决。不会向维修会话挂载采用方物料、原登录、生产邮箱或 Machine 授权。原生 Harness 仍有其宿主权限。原作者绑定失效或受托远端无法在当前主机还原时直接升级，拒绝自动改用其他工位或本地登录。领取后 30 秒内启动，维修与独立验证各至多 300 秒，受最初 900 秒总限约束。无法解决、迟到和失效分别登记，校验旧代次不能发布。候选修订和验证事件原子登记，历史生产状态保持不变。

独立试用晋升后只唤醒匹配的等待尝试。暂停优先，取消或已换代的尝试不被唤醒。自动继续限于无已登记调用、无已有产物、无必交件约束、无检查点、无冻结版本发布的初始安全点。跨工位还要求本业务仍可使用旧版本，且新版本经独立发布。重新采用后仍归实际编写者。其他情况由厂长核对生产处置。独立试用等待另一次符合条件的运行，超时升级。维修次数随同一单元的历史脚本状态跨尝试保存。

暂时性错误按未来的 `resumeAt` 恢复，缺省时采用指数退避。最多连续自动等待五轮，仍需处理时唤醒工位 Agent。明确报告 `needs_agent`、退出异常、缺少有效结果或交付不全也交回工位。无人解决的执行故障由厂长接管。托管进程每次运行上限 24 小时，连续 5 分钟无邮箱活动时由看护定时器中止并交给工位诊断。已有独立脚本模式仍使用原执行约束。

同一尝试内相同暂时性错误、`script_failed`、`delivery_incomplete`、`retry_exhausted` 或 `machine_call_failed` 连续三次需要介入时，平台在两次修复机会后直接登记厂长执行故障。自动等待本身不计入介入次数。登录授权和业务决策维持各自通道。

### 产物登记与验收

1. 按工位绑定及本次执行配置准备输入，工具能力限定在有效领取期内。Machine 内部可组合多个工具并共享状态。
2. 收货时复核运行、项目归属、尝试次数、输入血缘和文件引用。控制面在事务内登记一批产物，将引用交给后续工位。
3. 需要处理的信号可以让工位等待厂长。Operator 不能直接登记 Artifact、Material、Conversion，不能通过 `MAO_OPERATOR_OUTPUT_DIR` 交付产物。
4. Registry 单独从配方和运行配置生成 `argv`、`env`、`timeoutS`，按 `stream-json` 或 `codex-jsonl` 汇总成本、会话、异常事件和结果。
5. 有生产契约时，主 Machine 的每个产品按 `portId` 和 `kind` 验收。未指定端口时，类型须唯一匹配。产品需保留本次输入及血缘，`requiredFiles` 中每个路径须有对应文件、摘要和授权。
6. 缺少必交产物时记录 `operator-output-gate-missing`，报告端口、类型、文件、已收到的引用和补交方式。故障核销依赖业务成功及匹配契约的实际生产证明，复用历史交付不证明 Machine 已恢复生产。
7. 工位输出和系统输出的 `acceptance` 同时生效。`criteria` 支持单条或多条条件。平台按点分路径读取产物 `evidence` 中的有限数值，逐条执行 `>=`、`<=`、`>`、`<`、`=`、`==` 或 `!=` 比较。缺失、字符串或任一比较失败均拒绝交付。兼容字段 `quality="checked"` 要求 `status="validated"` 且 `evidence.check="ok"`。
8. 主观条件须指定同系统内已发布、就绪且有独立标识的自编质检 Machine，字段为 `reviewMachineId` 和可选的 `reviewTool`。配置冲突、与主 Machine 相同、工具无效或缺少配置时阻止发布，并向厂长指出端口和修复方式。项目级操作只能使用项目可见的质检 Machine。运行固定质检源码、项目与定义摘要。
9. 主产物登记完成且基础条件满足后，平台向质检 Machine 发送 `input`，包含 `runId`、`unitRunId`、`attempt`、`contractDigest`、`portId`、`acceptance` 数组和 `artifact`。仅接受 `output.passed=true` 且 `output.evidence` 为非空对象的独立回执。任务预览和完成事务重新核对调用、尝试、冻结契约、产物及附件摘要。新尝试须重新质检。历史契约缺少必要质检绑定时，提示重新发布并新建运行。
10. 工位成功时输出只保留验收通过的引用。同批未通过项不会进入下游。手选上游产物和运行物料解析均核对收货结果，验收后被修改的受检产物不可再次选择。

## 6. 错误

Agent 在程序负责交付时直调主 Machine 返回 `OPERATOR_SCRIPT_REQUIRED`。缺交付后代交、原样续跑或启动已判失败的代码返回 `OPERATOR_SCRIPT_REPAIR_REQUIRED`。必交回执已齐时重复启动或恢复返回 `OPERATOR_SCRIPT_ALREADY_DELIVERED`。

脚本请求标识与内容不符时拒绝重用。失去领取权的执行者不能推进进度，损坏的快照不能作为有效断点启动。脚本的成功结果只表示程序退出，最终交付以 Machine 回执和原验收条件为准。

直接输出 `mao.record` 触发 `operator-direct-product-forbidden`。运行上下文不匹配时报 `MACHINE_OUTPUT_CONTEXT_INVALID`。缺少必要字段或类型非法时报 `MACHINE_PRODUCT_INVALID`。

数值不合格返回 `quality-number-failed`。缺少、拒绝或失效的独立回执分别对应 `independent-review-required`、`independent-review-rejected`、`independent-review-invalid`。创建运行时如质检配置失效，返回 `BUSINESS_RUN_CONTRACT_INVALID`，连线记录配置故障，不要求补充运行参数。

## 7. 验收测试

- 验收：`backend/tests/machine-proof.test.ts#Lean and runtime agree on all application guards and reject an unsafe recovery`
- 验收：`backend/tests/inside-capabilities.test.ts#managed application MCP reconnects, repairs only reviewed drift and blocks after human takeover`
- 验收：`backend/tests/inside-capabilities.test.ts#application MCP refuses human opt-out, missing approval and schema drift without changing settings`
- 验收：`backend/tests/inside-capabilities.test.ts#a CrossDesk Windows test window gates the real application MCP handshake and direct reads`
- 验收：`backend/tests/crossdesk-local.test.ts#configuration input needs a unique unchanged unchecked native control even when pixels are unchanged`
- 验收：`backend/tests/inside-capabilities.test.ts#application repair can switch back from production and the change budget persists across sessions`
- 验收：`backend/tests/inside-capabilities.test.ts#external application loop records CrossDesk configuration, MCP production, repair fallback and MCP resume`
- 验收：`backend/tests/inside-capabilities.test.ts#a restarted application-MCP supervisor reconciles a pending setting receipt without replay`
- 验收：`backend/tests/inside-capabilities.test.ts#lost application replies can only read a receipt for the same key document and request`

- 验收：`backend/tests/operator-program.test.ts#reused scripts rebuild the exact author context without consumer powers on both stores`
- 验收：`backend/tests/operator-program.test.ts#a declined, expired or unprovable author escalates once and cannot publish a late repair`
- 验收：`backend/tests/operator-program.test.ts#an adopting Operator returns to its own attempt after the actual author repairs and republishes`

- 验收：`backend/tests/inside-capabilities.test.ts#native MCP exposes only the frozen projection and rejects a guest-selected channel or stale binding`
- 验收：`backend/tests/inside-capabilities.test.ts#host-approved writes reserve before dispatch and unknown effects stay fenced across restarts on both stores`
- 验收：`backend/tests/inside-capabilities.test.ts#MCP HTTP and SSE preserve pagination and MAO controls the internal native tool selection`
- 验收：`backend/tests/inside-capabilities.test.ts#MCP write request IDs cross the unified catalog into legacy and modern tool metadata`
- 验收：`backend/tests/inside-capabilities.test.ts#Inside MCP processes cancellation notifications while a tool call is pending`
- 验收：`backend/tests/inside-capabilities.test.ts#Foreman MRL projects only the assigned unit and rejects ambiguous, unbounded and missing routes`
- 验收：`backend/tests/operator-program-delivery.test.ts#Operator dispatch exposes Inside services without MCU and preserves the Machine delivery gate on both stores`

- 验收：`backend/tests/machine-proof.test.ts#the shipped Lean decision table is exactly the one evaluated and dispatched by MAO`
- 验收：`backend/tests/machine-proof.test.ts#script responsibility routes authored, unavailable and Foreman-owned paths`
- 验收：`backend/tests/machine-proof.test.ts#author repair is admitted only by the compiled responsibility policy`
- 验收：`backend/tests/operator-program.test.ts#an independent promoted trial discharges only the matching script repair on both stores`

- 验收：`backend/tests/operator-program.test.ts#managed script decisions cover every frame and reject missing, overlapping and unsafe branches`
- 验收：`backend/tests/operator-program.test.ts#script supervision persists the author and evidence atomically and escalates once per deadline`
- 验收：`backend/tests/operator-program.test.ts#a managed program cannot replay an unresolved Machine effect or acknowledge a missing exit record`

- 验收：`backend/tests/operator-skills.test.ts#script authorship binds the writing attempt and follows published copies across distinct entries`

- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on SQLite`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on async SQLite`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU turn boundaries deliver an explicit wake boundary and unwind on failure`
- 验收：`backend/tests/operator-perception.test.ts#Operator coordinators advertise MCU only on the local Harness and release the session after dispatch`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU corrections require desktop annotation rights and a current observation in the same mailbox`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU tool arguments and result deltas stay out of public logs`
- 验收：`backend/tests/operator-perception.test.ts#Operator watch waits without model polling and resumes the same official session from a durable event`
- 验收：`backend/tests/operator-perception.test.ts#Operator restart restores a durable watch with a fresh lease before resuming the bound session`
- 验收：`backend/tests/operator-perception.test.ts#Operator wake rejects missing and mismatched session confirmations and repeated delivery`

- 验收：`backend/tests/a2a-mailboxes.test.ts#binds outgoing A2A calls to the active Operator attempt without exposing an inbound operation`

- 验收：`backend/tests/server-recovery.test.ts#dispatches a business run queued by the separate factory CLI`
- 验收：`backend/tests/remote-harness.test.ts#remote Operator dispatches scoped Machine tools through management and fences revoked steps on both stores`
- 验收：`backend/tests/remote-harness.test.ts#worker registers a project-bound Operator and rejects cross-role or cross-project prompts`
- 验收：`backend/tests/remote-harness.test.ts#Operator and Foreman logins require distinct signed scopes and actions`

- 验收：`backend/tests/operator-tools.test.ts#Operator tooling is discoverable through its real Bun client and fenced to one active claim`
- 验收：`backend/tests/operator-skills.test.ts#Operator guidance accepts SKILL.md and rejects colliding paths`
- 验收：`backend/tests/operator-skills.test.ts#skill save rejects double-encoded programs with localized repair advice and preserves valid escapes`
- 验收：`backend/tests/operator-skills.test.ts#a read-only helper can earn promotion through the mounted Bun entry but its tests cannot`
- 验收：`backend/tests/operator-skills.test.ts#legacy malformed scripts are mounted for repair once and cannot be promoted by another entry`

- 验收：`backend/tests/operator-program.test.ts#script-first routing respects frozen intent, judgment work and prior execution evidence`
- 验收：`backend/tests/operator-program.test.ts#repeated execution faults stop the repair loop and reach the Foreman without a user card`
- 验收：`backend/tests/operator-program-delivery.test.ts#a missing delivery requires changed code and the repaired script delivers once from its checkpoint on both stores`
- 验收：`backend/tests/operator-program-delivery.test.ts#a program fault after acceptance preserves receipts and refuses both restart and resume`
- 验收：`backend/tests/operator-program-delivery.test.ts#an Agent can deliver judgment work but cannot launch a second production after acceptance on either store`
- 验收：`backend/tests/operator-skills.test.ts#a draft with a confirmed delivery defect is skipped but an external interruption remains eligible for trial`
- 验收：`backend/tests/operator-skills.test.ts#a faulted Operator releases its trial for the next independent run while resumable waits keep their pins`
- 验收：`backend/tests/operator-skills.test.ts#an execution fault retains trial evidence without promoting the interrupted version`
- 验收：`backend/tests/operator-machine-client.test.ts#single delivery checks receipts before and after calling the primary Machine and respects retry hints`

- 验收：`backend/tests/operator-skills.test.ts#local and container Operators share verified script bundles and promote only independent accepted trials`
- 验收：`backend/tests/operator-skills.test.ts#a repaired draft cannot promote a failed managed program or bypass the business gate`
- 验收：`backend/tests/operator-skills.test.ts#Operator methodology and script receipts support event-driven handoff`
- 验收：`backend/tests/operator-machine-client.test.ts#shipped script SDK checks chunk receipts and resumes through the Operator mailbox`
- 验收：`backend/tests/operator-program.test.ts#managed programs release one Agent, checkpoint large chunks and resume after a rate limit on both stores`
- 验收：`backend/tests/operator-program.test.ts#an unexpected fault wakes the Operator once and the repaired draft inherits the confirmed checkpoint`
- 验收：`backend/tests/operator-program.test.ts#a lost worker is fenced and a new supervisor resumes its persisted program without another Agent`
- 验收：`backend/tests/operator-program.test.ts#program controls enforce ownership, idempotent starts, scoped bytes and bounded retries`
- 验收：`backend/tests/operator-program.test.ts#an unresolved Agent repair goes to the Foreman even if the Harness ends silently`
- 验收：`backend/tests/operator-program-delivery.test.ts#one Agent launch hands off to a reusable script and delivers verified Machine products on both stores`

- 验收：`backend/tests/production-delivery.test.ts#operator run origin distinguishes a new Web run from retries and ignores untrusted recovery labels`
- 验收：`backend/tests/production-delivery.test.ts#rebuilding a replaced primary preserves inputs and verifies only the replacement's accepted output`
- 验收：`backend/tests/production-delivery.test.ts#a linked verification fences concurrent launches and retains effects after it fails`
- 验收：`backend/tests/production-delivery.test.ts#a normal ACP end without products fails the first stage without launching the downstream agent`
- 验收：`backend/tests/production-delivery.test.ts#quality publication rejects missing, self, unpublished, foreign and conflicting reviewers with a Foreman hint`
- 验收：`backend/tests/production-delivery.test.ts#numeric evidence must meet every frozen unit and system condition before downstream or manual selection`
- 验收：`backend/tests/production-delivery.test.ts#sync independent Machine reviews bind verified files and reject stale or changed products`
- 验收：`backend/tests/production-delivery.test.ts#async independent Machine reviews bind verified files and reject stale or changed products`
- 验收：`backend/tests/operator-faults.test.ts#a debug result verifies the original unit only when linked to the active fault and its output contract`
- 验收：`backend/tests/business-runtime.test.ts#rejects direct staged Operator products before downstream dispatch`
- 验收：`backend/tests/operator-recovery.test.ts#startup settles only Operator claims whose local owner has exited`
- 验收：`backend/tests/async-coordinators.test.ts#async Operator cannot bypass Machine output collection with records or staged files`
- 验收：`backend/tests/legacy-operator.test.ts#counts unknown or malformed Claude events and uses the last typed result`

同步和异步路径都应阻止绕过 Machine 收货。Linux 能确认本机领取进程已退出时，独立工位可继续调度。恢复后仍需拒绝由 Operator 自报的产物，同时保留原中断工位的已有输出。Registry 转录遇到坏行时应统计异常并使用最后一条有类型的结果。

## 8. 错误示范与正确示范

错误做法是让 Operator 自报已交付文档。正确做法是调用 Machine 生成文档并由控制面验收回执中的产物。

## 9. 风险与注意事项

Harness 成功退出只表明本次调用结束。是否产出、来源是否可信，以控制面已收货的记录为准。
