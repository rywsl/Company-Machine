# 平台角色文件、工具与业务产出

## 1. 目的与范围

平台为厂长与 Operator 注入独立的角色契约，业务项目自己的 `AGENTS.md`、README 与源码仍属于项目输入。控制面分发任务、校验领取权和收货，Harness 执行模型交互。

## 2. 依赖

- 实现：`backend/src/operator-perception.ts#perceptionTools`
- 实现：`backend/src/operator-perception.ts#invokePerception`
- 实现：`backend/src/operator-machine-client.mjs#mcu`

- 实现：`backend/src/operator-machines.ts#authorizedProgramFiles`

- 实现：`backend/src/machine-call-receipt.ts#verifyRegistration`

- 实现：`backend/src/platform-contract.ts#writePlatformContract`
- 实现：`backend/src/operator-skills.ts#OperatorSkills`
- 实现：`backend/src/platform-contract.ts#platformPromptFiles`
- 实现：`backend/src/platform-contract.ts#platformPromptIds`
- 实现：`backend/src/platform-contract.ts#platformAuthorityId`
- 实现：`backend/src/foreman-skill.ts#writeForemanSkill`
- 实现：`backend/src/platform-contract.ts#openOperatorMailbox`
- 实现：`backend/src/operator-machine-client.mjs#deliver`
- 实现：`backend/src/operator-program.ts#operatorExecution`
- 实现：`backend/src/foreman-mailbox.ts#openForemanMailbox`
- 实现：`backend/src/management-capabilities.ts#managementCapabilityDocument`
- 实现：`backend/src/operator-machines.ts#operatorTask`
- 实现：`backend/src/operator-tools.ts#createOperatorTools`
- 实现：`backend/src/run-work-log.ts#scriptMachineCall`
- 实现：`backend/src/run-work-log.ts#readRunWorkLog`
- 实现：`backend/src/run-work-log.ts#readRunWorkLogAsync`
- 实现：`backend/src/run-work-log.ts#readOperatorEvidence`
- 实现：`backend/src/run-work-log.ts#foremanFaultEvidence`
- 实现：`backend/src/authored-machine.ts#authoredMachineForCaller`
- 实现：`backend/src/authored-machine.ts#AuthoredMachineRuntime`
- 实现：`backend/src/authored-machine.ts#stageMachineFiles`
- 实现：`backend/src/authored-machine.ts#productReviewCallId`
- 实现：`backend/src/authored-machine-state.ts#reviewAuthorization`
- 实现：`backend/src/authored-machine-state.ts#syncAuthoredMachineState`
- 实现：`backend/src/authored-machine-state.ts#asyncAuthoredMachineState`

## 3. 接口

当前 Operator 可从任务的 `mcu.operations` 查找可用的[感知和执行方法](perception-runtime.md#31-工位邮箱和脚本)。目录描述宿主接通的入口。每次调用仍复查领取权和具体来源授权，执行和恢复各自需要审批。可原样回传已签发的计划范围。禁止自报业务身份、权限、预算或效果证明。

`mcu.operations` 表示可调用入口。宿主在租约 `capabilities` 中声明该来源上实际可用的动作、证据、总步数、输入步数和时限。当任务中的 `mcu.waitForWake` 为真时，才可用 `mcu.watch` 的 `waitForWake` 参数请求续接原会话。恢复后在 `productionTask.perceptionWake` 或 `operator.task.get` 的 `perceptionWake` 中读取通知，按已处理事件确认。

工位邮箱接受 `mcu.correct`，参数为 `{surfaceId, kind, leaseId, frame, structureRevision, change}`。仅限同一租约的桌面区域。邮箱拒绝越权字段，并在等待宿主纠正时保留停止和中断入口。纠正不会触发鼠标或键盘输入，详见[区域纠正](perception-runtime.md#56-桌面区域纠正)。

厂长在原主 Machine 故障或资源申请轮次内，可用 `management.help` 查询 `business.run.rebuild`。邮箱只接受 `systemId`、`runId`、`unitRunId` 和正整数 `attempt`。平台从当前领取权传递轮次与项目范围，校验原申请，沿用平台保存的输入。资源申请轮不能通过 `business.run` 另起运行。

契约根由 `MAO_PLATFORM_CONTRACT_ROOT` 指定，在容器内只读挂载到 `/factory/ctl/platform`。入口为 `AGENTS.md`，按需读取 `contract/`。厂长使用[受信邮箱](foreman.md)。Operator 通过 `MAO_OPERATOR_MAILBOX` 访问 `operator.signal`、`operator.task.get`、`machine.list`、`machine.call`、`machine.exec` 和授权工具。

## 4. 数据格式

`operator-skills.json` 中的版本可包含 `repair`。其中 `code=OPERATOR_SKILL_SYNTAX_INVALID` 表示检测到无法解析的重复转义脚本，`files` 列出技能目录内的相对路径，`action=operator.skill.save` 指示工位以完整文件集另存修订。邮箱拒绝保存或启动此类程序时，按当前语言返回修复指引。修订和试用规则见 [Operator 执行](operator.md)。

同一业务系统内对已发布 Machine 的普通 `machine.call` 可附 `programFiles`，按顺序列出当前工位运行保存的 `{digest,size}`。一次允许 1 至 64 片，每片不超过 512 KiB。平台检查归属、大小和摘要，将只读副本路径交给 Machine，按顺序将分片清单计入请求摘要。外部共享、试运行、浏览器和质检入口均不能借此读取文件。业务交付仍走 Machine 的生产和验收协议。

- `bun "$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs" tool.list` 返回当前运行环境及挂载项目的脚本、CLI、工作目录和版本。`MAO_OPERATOR_TOOL_MANIFEST` 指向生效授权下的 MCP 和 Service 清单。存在 `operator-skills.json` 时读取固定的技能版本。
- `operator.task.get` 无参数，只返回当前工位的任务和收货进度。具备程序托管能力的 Agent 同时收到 `execution.nextAction` 和 `execution.deliveryBy`，含义见 [Operator 执行](operator.md)。`machine.list` 可按 `machineId` 在授权范围内查询，主 Machine 带 `primary=true`。
- 托管程序的一次性交付使用 `script.finish(await script.deliver({tool,input,requestId,programFiles}))`。工具和文件可省略。SDK 从最新任务选择主 Machine，缺少交付时才用稳定请求标识调用，随后复查回执。交付不全返回 `needs_agent`，明确的限流、超时和暂时不可用错误返回 `waiting`，有有效恢复时间时传递 `resumeAt`。多批次程序按自身的分批和断点协议使用 `request`。
- 脚本从 `MAO_SCRIPT_INPUT_FILE` 读取 `productionTask` 和本次可用的 `machines`。独立的 `mao.machine_call` JSON 行以 `phase=started|finished` 和相同的 `callId`、`machineId` 记录过程，可带 `input`、`output`、`exitCode` 与失败状态。
- Bun Machine 默认导出函数接收 `input`、`state`、`caller` 等调用上下文，返回 `{output,products,state}`。业务记录可带 `evidence`，保存来源 URL、采集时间、访问情况等经脱敏的证据。
- 独立质检 Machine 可在默认导出函数中通过 `reviewFiles` 读取本次送审附件。每项包含原始路径标签 `path`、运行时可读路径 `localPath`、SHA-256 摘要 `digest` 和字节数 `size`。没有附件时省略该字段。普通调用传入的 `input.reviewFiles` 只属于业务输入，不能获得文件访问权。

## 5. 行为

自编 Machine 将声明了 `none`、`read`、`query` 以外效果的工具视为外部写入。未指定工具而使用同一写入入口时也受约束。非数据库生产写入在执行前独占 Machine、UnitRun、请求号对应的操作，摘要绑定输入、来源、工具和调用合同。使用同一编号改名调用、切换入口或变更声明不能重复发送。只有已提交的匹配回执可直接返回。发出后断线、退出状态不明或状态提交冲突均进入 `AUTHORED_MACHINE_OUTCOME_UNKNOWN`，跨尝试和进程重启保持冻结。私有试验、独立质检和历史数据库调用保留原请求标识规则。不同请求号对应的外部业务效果仍需具体软件提供核对方式。

`platformPromptFiles` 根据角色与提示词语言生成相对路径和文件正文，动态写入该角色的权限说明以及当前支持的浏览器操作名。实际挂载和按需评测共用同一渲染入口。厂长另获 `contract/foreman/` 与邮箱助手，Operator 和脚本使用 `machine.mjs`。脚本接管后沿用工位邮箱的语言设置，原邮箱不再具有交付权。平台提供的文字说明不替代工具授权或业务回执。

主 Machine 绑定更换后，重建回执返回新运行 `id`、`status`、`graphReleaseId`、`idempotent` 以及原尝试的 `sourceRunId`、`sourceUnitRunId`、`sourceAttempt`。同一尝试的重复请求复用关联运行。邮箱写出已提交且来源匹配的回执后结束本轮，后续验收交回平台。调度受理不代表业务产物已经通过验收。

1. 厂长用 `business.machine.publish` 指定 `systemId`、`projectId`、`sourceId`、`name` 和相对 `entrypoint`，可声明 `tools` 和 `usage`。发布固定源码，指定同一 `unitId` 更新时沿用共享状态。
2. 默认 `access=system`。可调用的就绪 Machine 还可通过 `access=factory` 或有效资源绑定提供跨系统访问。`machine.call` 执行工具，`machine.exec` 执行受管命令。脚本日志本身不触发调用。
3. 共享状态初始为 `null`，省略 `state` 时保留原值。成功提交前检查领取权，相同请求和输入可重取原回执。控制面接收 `products` 并记录生产证明，调用方读取公开结果。
4. 业务交付物只能由 Machine 产生。Operator 不能写 `MAO_OPERATOR_OUTPUT_DIR`、发送 `mao.record` 或直接登记业务产物。改进、修订与运行时控制见 [business-authority.md](business-authority.md)。
5. 运行工作日志按运行与授权工位过滤。首次或带 `before` 时按序号倒序返回至多 50 条，用 `olderCursor` 回查更早的记录。首次和带 `after` 的请求返回增量游标 `cursor`。增量按序号升序，每页至多 50 条，`hasMore` 为真时从本页末行继续。读完增量或未找到记录时推进到查询开始时的序号上限，保留之后追加的事件。
6. 工作日志记录 Operator 可见发言、工具输入与输出、ACP 终端增量、脚本与 Machine 的调用状态。新事件携带尝试编号。只投影允许的字段，过滤推理内容和凭据，限制文本和嵌套对象大小。Machine 只记录结果摘要，不复制内部状态、页面正文或产物内容。
7. `business.run.show` 的 `units[].evidence` 只汇总当前尝试的近期活动、原始错误和风险提示。无尝试编号的历史事件只可归入首次尝试。受窗口限制或无法确认旧事件归属时标记 `truncated`。可按 `unitRunId` 单独查询。工具回执和发言只用于诊断，不能替代验收凭据或批准重放。
8. 厂长处理故障时，平台核对收件轮次、信号、项目、运行、工位及当前尝试，将冻结设计和活动证据提供给厂长。项目故障轮可按工位读取本次故障所属 Operator 的技能清单和版本文件，不能跨工位读取或发布。
9. 失败或被阻塞的工位可在 `evidence.lastFailure` 查看当前尝试最近一次失败的工具，并按会话与调用编号补齐脱敏终端输出。此记录独立于发言窗口，不能单独判定为业务失败原因。

共享生产工具在执行前校验调用工位的项目和 `productKinds`。接收方只能是当前调用工位绑定的项目，文件限该工位已授权输入。产物登记时重查授权、来源、工具和冻结契约。无项目或未声明产物的旧查询只能返回普通结果。

平台核验文件授权后单独传入送审清单。运行时按 `cas://sha256:…` 引用读取内容，复算摘要并核对已登记的摘要和大小。原路径仅作标签，副本按清单顺序独立命名。容器使用只读的 `/mao/machine-input` 挂载，本机使用每次调用独立的临时副本。Machine 使用 `localPath` 读取，调用结束清理副本。本机进程拥有宿主用户权限，修改副本不会改写原始存储对象。

质检由平台在产物登记后发起。执行、重放和提交时核对工位领取权、当前尝试、主产物登记和同业务的独立质检 Machine。私有试运行不可签发质检回执。质检可以返回判定与证据，不得返回业务产物。调用标识对 `mao.product-review/1`、质检 Machine、固定源码、工具、工位运行、尝试、产物标识和规范输入摘要组成的有序数组计算 SHA-256。普通调用使用单独的标识规则。

每个 `unit_run_id、attempt、artifact_id` 只允许一条 `unit_product_reviews` 记录，通过 `call_id` 关联 `authored_machine_calls`。关联、回执和共享状态同事务提交。相同质检重试可复用结果，输入、文件清单或绑定发生变化时拒绝复用。新的工位尝试需要重新质检。生产单元到期清理时按所属工位运行清理质检关联与对应调用回执。

同一工位使用原请求 ID 重试时，控制面比对原输入、工具声明、实际源码、归属和契约。首次执行已提交但登记中断时只补登记。跨尝试复用保留首次生产证明并新增复用关系，不能据此核销 Machine 生产故障。

浏览器运行时在 `evidence.browser.directory` 和 `evidence.browser.page` 分别提供本次尝试可见窗口内最近的会话列表与页面核验回执。后者来自授权页观察、公开研究页打开或观察。字段只含序号、时间、工具、状态及可选错误码，不复制凭据、地址、页面正文。回执缺失表示缺少记录。观察成功也不能证明没有访问限制，判断需参考当次页面证据。只读回执不触发写操作的重放保护。工位等待资源时也保留最近的失败工具证据。

只有 Machine 目录声明过的 `tools[].name` 可用作 `machine.call` 的 `tool`。未声明命名工具时省略此字段。传入未声明的入口文件名时，调用在执行前返回 `AUTHORED_MACHINE_TOOL` 并提示如何按目录修正，不能将未知名称隐式改为默认操作。

## 6. 错误

重建被拒时保留 `RUN_REBUILD_*` 错误码。遇到 `RUN_REBUILD_UNSAFE` 须停止自动重放。回执缺字段或指向其他尝试时返回 `RUN_REBUILD_RECEIPT_INVALID`，当前轮次可继续核对运行状态。

失效或不支持的邮箱操作会被拒绝。`tool.list` 将 `tool.html.print` 标为 `MACHINE_ONLY_OUTPUT`，直接调用报 `OPERATOR_TOOL_FORBIDDEN`。调用方失去领取权后不能继续提交共享状态。

送审文件无法读取、引用无效、摘要或大小不符时，在执行入口前返回 `AUTHORED_MACHINE_REVIEW_FILE`。

质检授权、尝试或独立性核对失败返回 `AUTHORED_MACHINE_REVIEW_FORBIDDEN`。质检返回业务产物时拒绝提交并报告 `AUTHORED_MACHINE_REVIEW_PRODUCTS`。

## 7. 验收测试

- 验收：`backend/tests/operator-perception.test.ts#Operator MCU corrections require desktop annotation rights and a current observation in the same mailbox`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU SDK exposes the declared methods and keeps interrupt reachable`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU contracts explain lease and execution boundaries in every locale`

- 验收：`backend/tests/production-delivery.test.ts#browser actions fence retry and rebuild before dispatch while observations remain repeatable`

- 验收：`backend/tests/foreman-skill.test.ts#mounted MAO role files match the evaluation context in all nine prompt locales`
- 验收：`backend/tests/harness.test.ts#Foreman platform contract prioritizes declared business operations over environment discovery`

- 验收：`backend/tests/operator-machine-client.test.ts#single delivery checks receipts before and after calling the primary Machine and respects retry hints`
- 验收：`backend/tests/operator-skills.test.ts#Operator methodology and script receipts support event-driven handoff`
- 验收：`backend/tests/operator-skills.test.ts#skill save rejects double-encoded programs with localized repair advice and preserves valid escapes`

- 验收：`backend/tests/authored-machine.test.ts#program files are scoped to one UnitRun and bind ordered verified inputs to Machine calls`

- 验收：`backend/tests/management-capabilities.test.ts#run rebuild requires an active writable fault or resource turn and immutable original attempt`
- 验收：`backend/tests/management-capabilities.test.ts#run rebuild preserves scope and errors and closes the turn only after a committed linked receipt`

- 验收：`backend/tests/authored-machine.test.ts#shared production registers only in the caller project and retry reuses the original proof`
- 验收：`backend/tests/production-delivery.test.ts#a normal ACP end without products fails the first stage without launching the downstream agent`
- 验收：`backend/tests/operator-tools.test.ts#Operator tooling is discoverable through its real Bun client and fenced to one active claim`
- 验收：`backend/tests/business-runtime.test.ts#shows script Machine calls and historical Harness details in the original run's work log`
- 验收：`backend/tests/business-runtime.test.ts#work log polls advance across empty ranges without skipping the next matching unit`
- 验收：`backend/tests/business-runtime.test.ts#operator evidence retains terminal failures and risk stops across streamed replies without mixing projects or attempts`
- 验收：`backend/tests/foreman.test.ts#a project fault permits only read access to the operator identified by the current fault`
- 验收：`backend/tests/authored-machine.test.ts#authored Machine pins an archived source and commits shared state and idempotent replies`
- 验收：`backend/tests/authored-machine.test.ts#declared Machine writes survive lost replies and aliases cannot replay them on either store`
- 验收：`backend/tests/authored-machine.test.ts#a database call with uncertain output does not execute the same input again`
- 验收：`backend/tests/authored-machine.test.ts#authored Machine tools return product drafts through the receipt while the public invoke hides them`
- 验收：`backend/tests/authored-machine.test.ts#local review Machines read verified copies without exposing the blob store or trusting input paths`
- 验收：`backend/tests/authored-machine.test.ts#container review descriptors point only to verified files in the read-only runner mount`
- 验收：`backend/tests/authored-machine.test.ts#product reviews bind the active owner and attempt and commit one independent receipt atomically`
- 验收：`backend/tests/machine-output-evidence.test.ts#Machine outputs preserve generic evidence alongside business record fields`

检查工具发现、过程日志、固定来源、共享状态与重放，并核对公开结果隐藏产物草稿且收货记录保留证据。

## 8. 错误示范与正确示范

错误做法是让 Operator 自行打印 PDF 再上传。正确做法是让 Machine 工具生成文件并返回 `products`，由控制面收货。

## 9. 风险与注意事项

工具发现只反映本次尝试的挂载和授权。工作日志可用于诊断，不能替代 Machine 来源证明。消息、事件和日志均不得保存密钥。
