# V6.2 感知租约与条件执行

## 1. 目的与范围

Operator 可以在当前任务内申请观察、调整关注范围和结束监听。MAO 校验领取权、来源、权限和预算。可信宿主提供画面、驱动能力、输入控制与独立证据。模型调用沿用 Harness。原有的页面观察、截图、帧复读、控件标注、浏览器批处理和 Machine 收货继续遵循[浏览器与桌面约定](browser-machines.md)及[平台契约](platform-contract.md)。

## 2. 依赖

- 实现：`backend/src/server.ts#createApp`
- 实现：`backend/src/async-server.ts#createAsyncApp`
- 实现：`backend/src/authored-machine.ts#AuthoredMachineRuntime`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/operator-perception.ts#perceptionScope`
- 实现：`backend/src/operator-perception.ts#invokePerception`
- 实现：`backend/src/operator-perception.ts#withPerceptionTurn`
- 实现：`backend/src/operator.ts#OperatorCoordinator`
- 实现：`backend/src/async-coordinators.ts#AsyncOperatorCoordinator`
- 实现：`backend/src/operator-perception.ts#drivePerceptionTurns`
- 实现：`backend/src/operator-perception.ts#perceptionSession`
- 实现：`backend/src/operator-machine-client.mjs#mcu`
- 实现：`backend/src/browser-vision.ts#bindPerception`
- 实现：`backend/src/desktop-execution.ts#DesktopExecution`
- 实现：`backend/src/execution-capabilities.ts#ExecutionCapabilities`
- 实现：`backend/src/execution-capabilities.ts#executionCapabilities`
- 实现：`backend/src/perception-lease.ts#PerceptionLeaseManager`
- 实现：`backend/src/perception-runtime.ts#PerceptionRuntime`
- 实现：`backend/src/desktop-experience.ts#desktopStore`
- 实现：`backend/src/ui-experience.ts#DesktopExperienceStore`
- 实现：`backend/src/ui-experience.ts#DesktopCorrection`
- 实现：`backend/src/perception-clock.ts#perceptionWallMs`
- 实现：`backend/src/perception-clock.ts#perceptionMonotonicMs`
- 实现：`backend/src/perception-scheduler.ts#PerceptionScheduler`
- 实现：`backend/src/perception-sharing.ts#PerceptionSharing`
- 实现：`backend/src/perception-runtime.ts#PerceptionRuntimeOptions`
- 实现：`backend/src/perception-runtime.ts#PerceptionRuntimeSession`
- 实现：`backend/src/perception-runtime.ts#relationReceipt`
- 实现：`backend/src/perception-runtime.ts#validateTopology`
- 实现：`backend/src/perception-runtime.ts#checkedRelations`
- 实现：`backend/src/perception-runtime.ts#validateCorrection`
- 实现：`backend/src/perception-runtime.ts#correct`
- 实现：`backend/src/perception-runtime.ts#invoke`
- 实现：`backend/src/perception-runtime.ts#observe`
- 实现：`backend/src/perception-runtime.ts#contextTail`
- 实现：`backend/src/perception-runtime.ts#backgroundContext`
- 实现：`backend/src/perception-runtime.ts#stepContext`
- 实现：`backend/src/perception-context.ts#perceptionRows`
- 实现：`backend/src/perception-images.ts#capturePng`
- 实现：`backend/src/dsh-perception.ts#openDshPerception`
- 实现：`backend/src/perception-runtime.ts#checkCanvas`
- 实现：`backend/src/perception-runtime.ts#receiveMigrations`
- 实现：`backend/src/perception-runtime.ts#publish`
- 实现：`backend/src/perception-runtime.ts#restoreWatch`
- 实现：`backend/src/platform-contract.ts#openOperatorMailbox`
- 实现：`backend/src/execution-authority.ts#VerifiedExecutionScope`
- 实现：`backend/src/execution-authority.ts#ExecutionAuthority`
- 实现：`backend/src/execution-authority.ts#reserveCorrection`
- 实现：`backend/src/perception-budget.ts#PerceptionBudgetLedger`
- 实现：`backend/src/perception-budget.ts#restrictPerceptionBudget`
- 实现：`backend/src/perception-events-migration.ts#perceptionEventsSchema`
- 实现：`backend/src/perception-events.ts#SyncPerceptionEventStore`
- 实现：`backend/src/perception-events.ts#AsyncPerceptionEventStore`
- 实现：`backend/src/perception-events.ts#PerceptionEventService`
- 实现：`backend/src/perception-events.ts#beginCompletion`
- 实现：`backend/src/perception-events.ts#demoteCompletion`
- 实现：`backend/src/perception-watch.ts#samplePerceptionWatch`
- 实现：`backend/src/perception-watch.ts#cancelPerceptionWatch`
- 实现：`backend/src/perception-wake.ts#PerceptionWakeScheduler`
- 实现：`backend/src/perception-wake.ts#createPerceptionWakeScheduler`
- 实现：`backend/src/perception-context.ts#buildPerceptionContext`
- 实现：`backend/src/perception-context.ts#deliveredPerceptionRefs`
- 实现：`backend/src/perception-context.ts#appendPerceptionTail`
- 实现：`backend/src/perception-context.ts#compactPerceptionHistory`
- 实现：`backend/src/perception-images.ts#PerceptionImageDelivery`
- 实现：`backend/src/browser-perception.ts#encode`
- 实现：`backend/src/perception-harness.ts#validatePerceptionDecision`
- 实现：`backend/src/perception-harness.ts#deliverPerceptionWakeBoundary`
- 实现：`backend/src/perception-harness.ts#createPerceptionHarnessScheduler`
- 实现：`backend/src/perception-harness.ts#recordDeepSeekOfflineReplay`
- 实现：`backend/src/perception-harness.ts#recordPerceptionHarnessEvent`
- 实现：`backend/src/perception-trace-adapter.ts#PerceptionTraceAdapter`
- 实现：`backend/src/perception-trace-adapter.ts#traceTool`
- 实现：`backend/src/perception-trace.ts#PerceptionTrace`
- 实现：`backend/src/perception-trace.ts#comparePerceptionExperiments`
- 实现：`backend/src/execution-experience.ts#ExecutionExperienceRegistry`
- 实现：`backend/src/execution-experience.ts#FileExecutionExperienceStore`
- 实现：`backend/src/perception-experience.ts#PerceptionExperience`
- 实现：`backend/src/v62-plan.ts#suggestV62ExperiencePlan`
- 实现：`tools/verify-perception-wake.ts#runPerceptionWakeAcceptance`

## 3. 接口

宿主选择是否给同步或异步控制面注入 `perceptionRuntime`。工位从当前尝试的邮箱调用，身份来自平台。脚本不能通过参数改写业务系统、项目、工位、运行或尝试，也不能自行指定连接地址。宿主为来源授予的观察、持续调度、像素、标注、经验、输入、计划执行和持久化权限分别核验。

### 3.1 工位邮箱和脚本

各操作接收一个对象。目标由已授权的 `surfaceId` 和可选的 `kind`（缺省 `desktop`，也可用 `browser`）指定。首次申请返回的 `leaseId` 用于同一次尝试的后续请求。脚本从 `machine.mjs` 使用同名的 `mcu` 方法。脚本可通过第二参数 `{signal}` 取消本地等待。邮箱等待上限为 180 秒，取消或超时均不能撤销已提交动作。

| 操作 | 附加参数和用途 |
| --- | --- |
| `mcu.perception.start`、`mcu.perception.update` | 用 `mode`、`purpose`、`focus`、`durationMs` 表达观察意图和期限 |
| `mcu.perception.status`、`pause`、`resume`、`stop` | 对已有租约查询、暂停、重新授权恢复或结束 |
| `mcu.observe` | 通过 `consistency`、`freshness`、`timeoutMs` 请求观察，动作后取证带 `actionId` 和 `require`，图片另用 `image`；`frameSource: "continuous"` 读取本回合尾注对应的后台帧、结构与图片 |
| `mcu.correct` | 在当前桌面租约内提交一次区域纠正或组件关系教学，传 `frame`、`structureRevision` 和 `change` |
| `mcu.watch` | 在 `watch` 中提供总超时、可选的停滞时限和通知条件。在外层传 `waitForWake: true` 请求回合结束后等待恢复 |
| `mcu.events.read`、`mcu.events.ack` | `after` 为已读位置，`through` 为已处理的连续末序号 |
| `mcu.execute`、`mcu.executeAsync` | 提交 `plan`，默认等待短计划的执行回执，异步请求先取执行编号 |
| `mcu.execution.status`、`mcu.execution.interrupt` | 按 `executionId` 查询或请求中断，仍需复查已派发动作 |
| `mcu.recover` | 用 `recovery: {segmentId}` 请求原执行段对账 |
| `mcu.experience` | 用 `experience: {experienceId, version}` 请求宿主重新绑定已核实的执行经验 |

同一作用域同时只允许一份租约。申请时必须给出模式与非空用途，`focus` 为至多 64 个非空字符串，`durationMs` 是正整数毫秒。`observe`、`execute` 和 `executeAsync` 可使用 `perception` 意图对象代替 `leaseId`。相同意图可复用现有租约。更新意图会清空旧观察依据，因此执行前先用目标意图观察。首次启动或更新的回执含 `leaseId`、`mode`、`purpose`、`focus`、`status`、`expiresAt`、`rates` 和 `capabilities`。

### 3.2 宿主与驱动

`PerceptionRuntimeOptions.authorize` 在受信端返回 `PerceptionRuntimeGrant`，包含来源代次、隔离域、控制域、任务修订、授权代次、权限、预算与共享策略。`host.open` 接收已核验作用域、来源代次和绑定信息。返回的会话实现 `observe`、`execute`、`recover`、`close`，可选的 `correct` 在当前工作区接受 `{frame, structureRevision, change}` 和控制参数。可用 `onEvent` 递交异步异常。每次调用的控制参数含取消信号、实时权限检查和决策依据。底层驱动须把这些检查延续至真正的输入边界。

## 4. 数据格式

### 4.1 观察、动作和收货

默认只交付 `summary`、决策与观察元数据等必要信息。设置 `includePage: true` 时另含完整 `page`，并计入上下文预算。图片须有像素权限和宿主 `images` 支持。裁图请求传 `image: {relevant: true, level: 3, regions: [{ref, box}]}`，`box` 为原图左上、右下坐标，右下边不计入区域。

观察缺省使用 `fresh`，默认等待上限 10 秒，受剩余租期约束。驱动按 `freshness` 中的 `maxPixelAgeMs`、`maxEncodingAgeMs`、`maxStructureAgeMs`、`maxTargetValidationAgeMs` 复查年龄，可用 `targetId` 限定目标。`latest` 读取最近可用结果。`afterAction` 要求动作标识，`require` 可分别选择 `captured_after_dispatch`、`source_confirmed`、`effect_observed`、`business_verified`。

成功时检查 `status: "ok"`、`blocked`、`continuityGap` 和 `pendingChanges`。`frameId` 标识观察，`observationSeq` 是工作区顺序，`sourceSequence` 可为空，`captureSequence` 和 `structureRevision` 分别表示采集和结构版本。重复画面可标明 `reusedStructure`。只有未阻断、无缺口且没有待处理变化时才能用原始 `scope` 与 `decision` 生成下一份计划。

| 证据 | 用途 | 必须另外核对的内容 |
| --- | --- | --- |
| 来源代次及观察版本 | 限定决定所依据的画面和对象 | 当前来源、目标、依赖及授权是否仍然有效 |
| 派发后的采集 | 排除动作前的旧画面 | 驱动是否能证明来源已处理这次输入 |
| 可见变化或预期效果 | 记录首次反应，复查步骤效果 | 是否取得该业务要求的独立结果 |
| 独立业务回执 | 核对具体效果与请求的关联 | Machine 的验收条件、产物和检查点 |

无视觉变化时允许缺少首次反应时间。即使收到了更新画面，也不能单凭像素差异把动作记为成功。

### 4.2 持久事件

`perception_event_subscriptions` 按订阅保留作用域、来源代次、状态、下一个序号 `next_sequence`、连续确认位置及缺口范围。`perception_events` 按订阅和序号记录事件，事件 ID 唯一，载荷、证据引用、优先级和可选帧、动作关联分别保存。证据引用仍受当前授权与保留期约束。

宿主在 `wake` 中传入共享同一事件服务的 `PerceptionWakeScheduler`。`perception_wake_waits` 保存尝试范围、订阅、原会话、授权摘要、来源及代次、租约期限、监听开始时间、条件和通知类型。等待登记与事件确认分开保存。

重开会话时按 `acknowledgedThrough` 恢复消费位置，最新产生的序号为 `highWatermark`。已确认行清理后不重用序号。`events.read` 返回本次可读到的 `lastSequence`。`after` 和 `through` 不得超过已交付的连续范围。读取一页后，其他页仍可能有需要确认的事件。此时即使本页没有关键事件，`blocked` 仍可为真。按剩余决策额度交付连续事件。`more: true` 表示还有后续内容或需要处理缺口。若下一条在本轮已放不下，返回 `detailsOmitted: true`，不推进交付位置。阻断预览 `preview: true` 不含序号、事件标识与证据，不能据此确认。若单条详情超过整个决策上限，仅在额度允许时返回一条带序号的精简记录。通过独立途径核验后才可确认。

### 4.3 计时与对照

宿主用 `PerceptionTrace.mark` 为同一任务录入 `{atMs, clockDomain}`。任务开始与交付用 T0、T8。每次 Harness 请求按 `requestId` 标注发出和决策时间 T1、T2。工具按 `toolCallId` 标注提交和最终返回 T3、T7。每个微动作再带 `actionId` 标注实际派发 T4、首次可见反馈 T5 和独立确认 T6。缺少时间点、时钟域不一致、时间逆序或记录冲突时，相应时差为 `null`。并发工具的关键路径取从 T0 到最后返回的时长。

默认的 `PerceptionTraceAdapter` 按工位尝试归集多个来源，保留最近使用的 128 份记录。可通过 `tracing` 注入同一适配器，旧版 `trace(scope)` 回调仍可单独使用。真实提交和最终交付由宿主分别调用 `submitted`、`delivered`。Harness 仅采纳显式 `metadata.perceptionTrace` 的请求、用量与取消信息。文件邮箱调用编号关联 `traceTool` 的 T3 和 T7。驱动通过 `control.markAction` 补充各动作的独立时间点。异步受理时间单列为 `acceptedAt`，终态回执才记作 T7。失败也可能产生终态回执。`toolOutcomes` 分别统计未决、取消及失效的工具调用。T6 始终需要独立证据。

每个请求用 `usage` 记录一次最终用量，重试使用新编号。报告分别汇总实际与估算费用、缓存命中与未命中、取消请求和作废决定。`combinedCost` 优先采用逐项实际费用，必须连同 `costSource` 阅读。整会话费用 `reportedSessionMicrousd` 单列，禁止重复加到逐请求费用中。缺少用量、视觉 Token 或费用时保留未知，币种不一致时不折算。对照函数接收各一次 A 逐步截图、B 持续观察、C 上下文预算、D 条件执行、E 经验复用的配对记录。各组须使用相同冷暖启动条件和验收标准。失败也保留行。

冷暖启动条件未知、缺少完成计时或模型版本、仍有未决工具、存在被拒绝的样本、失败、安全违规或计时冲突时，`comparable` 为假。供应商、模型或固定条件不一致时拒绝配对。

## 5. 行为

### 5.1 租约与资源

租约绑定业务、项目、Agent、任务、运行、尝试、来源及代次和隔离域。模式包含 `off`、`on_demand`、`watch`、`continuous`、`interactive`。所有模式均需 `observe`，后三者还需 `continuous`。更新、恢复和续期复查授权，不得增加权限或突破首次批准的最晚到期时间。暂停时仍计算到期时间，已过期、撤销或关闭的租约不能用作新的授权。

宿主指定预算上限。`PerceptionBudgetLedger` 分别核对单次决策的新增 Token 和图片数、滚动一分钟内的视觉 Token、图片、采集及推理次数，以及显存、保留证据大小、租期和任务费用。可信宿主通过 `beginDecision(scope, decisionId)` 切换决策，只刷新新增文本和图片额度。重复当前编号不重复刷新，迟到的旧决策扣费被拒绝。工位调用无法自行提供预算编号。`charge` 拒绝时不得把申请的使用量部分入账。

`beginTurn` 在本地 Harness 回合开始时划定一次额度。尚未提供可信边界时按首次决策累计。没有独立请求边界的运行器在该回合内保守共享额度。多次观察、监听详情、事件详情、经验读取、不同来源与局部图片累计扣减。读取监听状态时若暂停或剩余额度不足，只保留 `watch.state`、`terminal`、`notify` 和 `detailsOmitted: true`。恢复租约不会刷新决策额度。同一尝试主动结束再申请租约，滚动用量仍保留。声明 `metered: true` 的会话须在每次实际采集或推理前调用 `control.charge("capture")` 或 `control.charge("inference")`，扣减失败时停止对应操作。其他会话由运行时按观察请求和调度计划预扣，计数可能包含缓存命中。

运行时在发送前按实际封装后的 UTF-8 字节保守估算动态 Prompt 成本。各租约先预检本地额度，最终合并尾部在本次决策的 `PerceptionBudgetLedger` 和相应租约内扣减，工具读取共用额度。图像由像素提供方计量。估计值不等于供应商账单。

调度只在当前授权范围内运行。关注区域用于安排优先级，不能扩大采集范围。达到预算时应先减少重复信息、图片及非必要计算，保留未处理的关键事件。剩余预算无法支持必要核验时停止相关输入。

`PerceptionScheduler` 根据模式、前台请求、变化和稳定帧数调整间隔，独立统计采集、变化检查、推理和交付次数。专家按帧限次，任务队列核对期限、并发、内存和显存。仅在后台 `watch` 或 `continuous` 且授权允许时标记 `shareable`。宿主可用 `PerceptionSharing.wrap` 合并明确允许共享的在途后台采集与变化检测，须匹配来源对象和标识、代次、隔离域、范围及权限。带动作、目标或新鲜度要求的请求单独取证。工作区分别维护时序记忆、拓扑、修订和事件游标。相同像素不足以复用依赖历史的完整编码。

暂停或变更意图会取消排队工作、清理图片编号并使执行依据失效。实时授权发生改变、失去领取权、租约到期或邮箱关闭时释放关联会话。关闭控制面同时关闭注入的运行时。后台采集不续租。

### 5.2 事件与决策

相同作用域和来源代次可绑定已有活动订阅。P0、P1 及所有 `requiresAck: true` 的事件保留到确认，即使后者的优先级为 P3 或 P4。队列已满时先为可舍弃项登记缺口。若全为关键事件，写入失败并保留缺口，相关输入保持阻断。出现 `blocked` 时须先处理阻断原因。读取不自动代表消费完成。

宿主将观察交给 `samplePerceptionWatch`。进度停滞为 `STALLED`，观察中断为 `OBSERVATION_LOST`，窗口关闭为 `TARGET_CLOSED`。指定 `completion: {onTargetClosed: "verify-output"}` 后关闭窗口，或已报告完成但产物尚未核实时，进入 `COMPLETION_CANDIDATE`。运行时须同时核对完成和产物证据、排除阻断，并持久写入需确认的完成事件，才能发布 `VERIFIED`。每次采样和快照分别最多含 64 个证据引用，单条上限 512 个字符。失败、超时、取消与核实成功均为终态。运行时独立设置总超时，并在处理请求时复查到期时间。采集或模型回合未结束时也会阻断超时后的新输入。

| 优先级 | 监听事件与消费方式 |
| --- | --- |
| P0 | 接管或撤权，先阻断输入，旧授权代次保持失效 |
| P1 | `FAILED`，必须处理并确认 |
| P2 | `VERIFIED`、`TIMEOUT`、`CANCELLED`、`OBSERVATION_LOST` 需确认。`STALLED` 在未指定 `notify` 或其中包含该状态时也需确认 |
| P3 | 普通进度、目标关闭、待复核的候选状态及未提升的停滞提示 |
| P4 | 不影响任务的动画等低优先级变化 |

发生关键事件或失联后重新观察，禁止沿用异常前的成功候选。完成事件落库失败时仍保留候选，不能依据该次观察宣告成功。驱动的 `onEvent` 直接上报 `VERIFIED` 时只记为 `COMPLETION_CANDIDATE`。驱动应在执行期间持续上报短暂异常及相关 `actionId`。运行时立即使受阻决定失效并请求中断在途执行。必须在动作提交前复查控制状态。

`beginCompletion` 暂缓同一事件服务内对该订阅的并发读取。运行时写入待确认的 `VERIFIED` 后重新检查阻断状态。若写入期间出现新阻断，`demoteCompletion` 将仍未确认且匹配原记录的事件改为 `COMPLETION_CANDIDATE`，沿用原事件标识、顺序、优先级与确认要求。候选和新阻断均可读后再继续唤醒。不得重建已消费的记录或回退确认位置。

恢复时 `restoreWatch` 遍历当前来源在本次恢复范围内全部未确认的阻断事件。若完成回执之外仍有待处理的阻断，须先改回候选，处理并确认阻断后再通过新观察核实。未受阻的有效终态沿用原始回执，避免重复发布。

`validatePerceptionDecision` 检查任务修订、授权代次、来源代次、时间窗、依赖对象与区域版本。宿主通过 `relevantEventAfter` 说明新事件是否影响本次决定。只有依赖整体布局时才设置 `dependsOnWholeTopology`，避免无关区域变化导致局部判断作废。过期、相关依赖变更或缺失都要重新判断。

消费方按事件 ID 去重，处理后仅确认连续区间。短暂出现后自行消失的异常仍需处理。若 Harness 无法在生成期间插入事件，在下一次可交付边界读取。模型决定返回时复查其依赖，接管、撤权和来源变化优先于继续执行。

普通 `watch` 只登记监听。只有任务中的 `mcu.waitForWake` 为真时可请求自动恢复，开启 `waitForWake` 还要求 `persist`、持续观察授权和可恢复的本地 Harness。同一尝试只允许一个来源等待自动恢复，登记前预留并发名额，失败或取消后释放。同一回合已确认终态时清除等待。进程重启重放待确认的完成事件后，不再重复生成同一终态。按页检查待处理事件。P0、P1 和所有需确认的事件均不因类型过滤而跳过。出现缺口时在通知类型中标记 `EVENT_GAP`。默认关注 `VERIFIED`、`FAILED`、`OBSERVATION_LOST`、`CANCELLED`、`TIMEOUT`，附加通知取 `notify`，省略时附加 `STALLED` 和 `TARGET_CLOSED`。

1. 登记后正常结束当前推理。`drivePerceptionTurns` 暂停邮箱操作，`waitForWake` 绑定真实会话标识。回合进行时产生的事件先持久化。
2. 事件写入成功后通知调度器。开始等待前后都检查已登记的待处理事件，合并当前匹配的事件类型和序号。恢复原会话前后复查领取、租约和会话身份。同一租约唤醒序号必须推进。
3. 仅当宿主重新取得同一尝试且等待记录仍有效时，`restoreWait` 才能按原授权摘要、来源及代次、剩余租期与原计时起点恢复。恢复得到新的租约，旧决策和输入权不能随记录转移。唤醒后保留等待记录，直至事件确认位置覆盖本次通知。若确认前再次重启，未处理事件可能重投，按事件 ID 去重。
4. 取消、授权失效或到期时不得继续派发。唤醒后要继续长时间等待，须重新登记。

使用 `createPerceptionHarnessScheduler` 时，在回合前调用 `beforeTurn()`，开始时保存 `beginTurn()` 返回的结束函数并在回合结束时调用。活跃回合内拒绝再次排空事件。分页确认以实际处理的连续事件为准，禁止用队列末尾序号跳过下一页。只有不要求确认的 P4 可以直接在本地消费。对其他事件，必须先由 `onEvent` 成功处理，或通过事件工具读取并确认。缺少处理器、处理失败或出现缺口时保留相应未确认事件。

### 5.3 上下文、图片与费用

`buildPerceptionContext` 默认给页面和摘要合计预留 2,048 个估算 Token，其中变化摘要至多 256 个 Token、32 项。事件优先于观察，超出预算时省略完整条目，保留待确认队列。只有阶段边界可以用 `compactPerceptionHistory` 移除已被替代且不再复用的观察，保留决策、回执、关键证据和稳定前缀。

按需模式沿用工具读取。选择 `continuous`、`interactive` 或 `watch` 并获准后，每个租约只保留最近一次成功采样。宿主可用 `contextInjection: false` 禁用动态观察与事件详情，保留阻断和显式唤醒通知。正常推理期间可以继续采集，采样不创建模型请求。遇到在途采集、授权变化或过期证据时跳过不可确认的帧。打包只在交付边界发生，`observation.objects` 包含预算内的当前结构，即使变化为空也可以显示目标。用 `objectCount`、`objectsOmitted` 和 `omitted` 分别表示当前对象总数、缺少的对象和省略的变化。坐标使用原始宽高。

CLI 和 ACP 把唯一一份 `MAO_PERCEPTION_CONTEXT_V1` 追加到共享前缀、角色契约和完整任务之后。ACP 仅在对方声明图片输入、来源允许像素且预算充足时附加同帧 PNG。使用租约、来源代次、帧号、采集序号和结构修订配对。仅收到文本且包含 `pairedImageRead` 时，可在本次决策用 `mcu.observe({surfaceId,leaseId,frameSource:"continuous",image:{relevant:true,level:2}})` 取对应图像。不能同时指定新鲜度、动作、目标或完整页面。失效后必须重新观察。

本机 dsh ACP 的 `--profile acp` 启动方式还支持临时 `--patch`。独立的回环通道核验会话和步骤，只有原会话已进入的 `agent/pre-step` 才能追加后续的结构及帧。首步沿用 ACP Prompt，后续步骤通过追加消息传递，保留已有历史。没有在模型生成中插入消息、创建额外步骤、轮询模型或改写用户配置。会话关闭时清除临时文件和通道。其他 Harness 和容器保留回合边界能力。

同步与异步 Operator 在 ACP 提交后确认交付。dsh 后续步骤以会话中实际追加的消息确认。只有具备标注权限、收到成对图文并且证据仍有效时，才能用所展示的引用调用 `mcu.correct`。MCU 宿主用 `deferCorrection` 将该确认与执行依据分开，写入前重新读取来源。纠正后用 `fresh` 观察核验有效结构。常规前台观察仍独立建立标注依据。

运行时用最近一次成功交付给前台的帧号、结构修订和采集序号作为增量基准，后台采样不推进这个位置。回合边界尾部可包含最新后台帧摘要和事件。`summary.tail` 是可解析的 JSON 字符串，没有相关变化、修订或待处理事件时可以为空。`summary.omitted` 提示被省略的变化数量。事件预览最多 4 项，合并尾部明确报告省略数量，顺序和 ID 去重。提示不赋予事件确认权限。只有 `onEvent` 处理成功或 Agent 事件工具按预算读取的连续范围可授权 ACK。Harness 启动或发送失败时，背景摘要和所有事件仍可在下一个回合重投。

| 观察情况 | 默认交付 |
| --- | --- |
| 首次读取 | `baseline: "initial"` 与预算内的结构条目。优先考虑关注项、目标和异常，可含帧内 `index`、边框 `box` 与受限 `role` |
| 普通变化 | `previous`、`frame`、`changes`、`ageMs` 和可用的 `unchangedObjects`。只有对象身份和前后文本均有独立核验依据时才显示 `text_changed` |
| 相同画面 | 保留新鲜度与必要状态。同一帧发生教学修订时另含 `revisionChanged` 及可用的前后修订号 |
| 关联中断 | `baseline: "reset"`、`continuityGap: true` 与当前结构。重新建立依据，禁止跨缺口沿用旧文本变化 |
| 证据不足 | 预算内保留有依据的结构变化，按需请求整页或授权局部图片 |

帧内展示序号只能定位本次结果。对象身份和文字变化需要宿主证据。图片的 `sourceBox`、`imageBox` 和缩放比例用于定位证据，`inputAllowed: false`。裁片编号和拼图坐标均不能作为直接输入目标。

每份租约独立使用 `PerceptionImageDelivery`。不相关请求和 0 级不发图。1、2 级分别等比缩小至 384×216 和 640×360 以内。3 级限制局部长边 512 像素，拼图单格为 256。4 级保留局部原像素，5 级为全图原像素。3、4 级可以选 2 至 16 个带原始引用的不同区域生成编号拼图。宿主先逐区核准，再按租约、作用域、来源代次和 PNG 摘要去重，计费前后复核授权。原始引用只保留在宿主侧，`reacquire` 将有效编号交回宿主重新核验。

### 5.4 动作与恢复

输入和对账要求 `execute`、`input`、`persist` 三项同时有效。阻断事件写入中或未处理时不得派发。P0 触发控制域接管，待确认事件废止旧依据。同步请求等待回执。异步请求先返回 `executionId`，可查询 `running` 或 `interrupting` 等状态。每份租约只允许一个正在执行的任务。

`DesktopExecution` 为每份租约保存最多 32 份已签发观察依据和最近 32 个执行任务。普通计划的 `scope` 和 `basis` 必须与已经交付的组合相同，派发前消费该组合。计划含 `planId`、`preconditions`、`invalidationConditions`、`steps`、`maxSteps`、`deadlineMs`、`deferredPolicy` 和 `onUnexpected`。每步声明 `actionId`、动作种类、风险和核验条件。驱动负责动作语义、逐步核验、静默动作上限以及持久执行段。

宿主通过 `session.capabilities` 提供来源限制。未声明执行能力的会话只读。运行时将宿主能力、授权与 MAO 上限取交集，在申请、更新与状态回执的 `capabilities` 中交付。提交前同时检查计划限制和当前权限，支持某项操作不代表当前尝试获准使用它。

| 字段 | 计划提交前的检查 |
| --- | --- |
| `maxSteps`、`maxDurationMs` | 总步数上限不超过 64，时限不超过 60,000 毫秒。遵守更低的宿主限制 |
| `maxInputSteps`、`supportsActionMonitoring` | 输入步数另计，未声明动作期监控时最多一步输入。观察、等待和核验仍计入总步数 |
| `deferredPolicy` | `maxDeferredSteps`、`maxDeferredDurationMs`、`maxVerificationDistance` 分别不超过 3 步、2,000 毫秒和 5 步，宿主可以进一步降低 |
| `maxIssuedObservations` | 最多保留 32 份已签发的依据，可能因输入、接管或相关变化提前失效 |
| `supportedActions`、`supportedEvidence` | 逐步核对动作种类及所需证据。缺少派发后采集能力时不开放输入动作 |
| `supportsAsync`、`supportsRecovery`、`supportsCheckpoint` | 异步执行、对账和检查点能力独立核对 |

所有等待步骤的超时合计不得超过计划期限。高风险动作须用检查点核验，高风险输入还需来源确认能力。按预期效果核验的输入要求支持 `effect_observed`。这些检查在请求审批前完成。

`ExecutionAuthority` 以宿主提供的 `controlDomain` 排他占用实际输入通道。指向同一个设备的多个来源别名必须共用仲裁实例和控制域。`reserve` 在等待审批之前冻结请求，核对 `basis.taskRevision`、`authorityEpoch` 和 `surfaceGeneration`，摘要绑定用途、作用域、授权与请求。审批前后检查当前领取权。对账通过 `reserveRecovery` 单独请求 `approveRecovery`。未配置对账审批时拒绝。

接管时调用 `takeover(controlDomain, throughEpoch)` 取消在途审批或执行并封锁旧授权代次。传入已知的撤销上限，可覆盖当时没有在途请求的情况。`interrupt(scope)` 只中止指定尝试的在途操作。驱动应在实际派发前再次检查 `active()` 与取消信号，退出时调用 `release()`。该对象在进程内仲裁，跨重启未决记录由持久执行日志负责。

已派发但未确认的动作保持未决。先重新核对授权与来源，再对照新观察、动作日志和业务回执。只重试能够确认尚未完成的结算工作。无法判定外部效果时，暂停并交由 Agent 或人工核查。

### 5.5 执行经验

仅在同时授予 `experience` 和 `persist`、接入 `checkpoint` 时，执行驱动才能通过 `control.checkpoint` 提交检查点证据。`PerceptionExperience` 调用可信宿主的 `successfulCheckpoint`，以当前尝试及持久日志复核独立业务结果。复核通过后才调用 `propose` 登记候选。独立身份通过 `review` 复核后，再以不同运行的证据调用 `record`。验证成功的版本才可 `rebind`。重新绑定时核对应用版本和布局、前置条件、权限、依赖、旧证据和新目标，返回 `canAct: false`。仍需按当前任务重新审批。失败会暂停复用，宿主可因升级、纠正或证据过期执行 `invalidate`，撤销后禁止继续使用该标识。

调用 `mcu.experience` 时须拥有经验权限，执行器空闲，且有最近交付的有效观察。宿主 `rebind` 按该次 `scope` 与 `basis` 重新绑定。等待期间依据变化或无法重绑时返回 `status: "unavailable"`。成功时返回 `experience`，可附受限的 `planSuggestion`。`suggestV62ExperiencePlan` 只为当前对象依赖生成至多 64 步的建议，不包含凭据、文本输入或坐标。提交 `planSuggestion.plan` 时仍须经过当前计划的审批与派发检查。

文件实现使用宿主私有目录和不可变修订，部署卷须支持硬链接。脚本保存受限动作与受信目录键，禁止将凭据、原始录制或可直接执行的任意程序纳入经验。记录与控件用途标注分开管理。

### 5.6 桌面区域纠正

V6.2.1 的 `mcu.correct({surfaceId, kind: "desktop", leaseId, frame, structureRevision, change})` 使用已打开的桌面租约。调用方须有 `observe` 和 `annotate` 权限。宿主复核当前领取权、授权及来源。不得通过 `change` 声明身份、权限或已核验的业务结果。`desktop.annotate` 继续按原协议管理控件经验，两个接口的引用不能互换。

`ExecutionAuthority.reserveCorrection` 对同一物理控制域实施互斥。与在途执行或对账发生冲突时拒绝纠正。现有操作结束后须复查目标。宿主仍须在写入前检查当前来源、取消信号和授权。纠正许可不能用于提交输入或恢复未决动作。

`observe` 通过 `deferDelivery` 留下发布回调。`invoke` 在返回前再次复查领取权并调用回调。只有已通过预算检查、仍属于当前决策且没有阻断、缺口或待处理变化的前台观察，才能登记可纠正的目标。同帧且结构修订与决策版本不变时，可沿用先前已展示且仍在当前页的引用。重新编码后必须核对当前观察。`frame` 取 `page.frame` 或已交付摘要中的 `frame`，外层 `structureRevision` 取同一观察的结构修订号。

| `change.op` | 字段与用途 |
| --- | --- |
| `add` | 用 `box: [left, top, right, bottom]` 补充遗漏区域，可附类别、名称、用途、层级和父区域 |
| `update` | `target` 指定当前区域，至少修改 `box`、`kind`、`name`、`purpose`、`layer`、`parent` 中的一项 |
| `hallucination` | `target` 指定当前可核实的误检区域 |
| `revoke` | `revision` 指定要撤销的历史纠正修订 |
| `relate` | 原图中的参照框 `anchor`、目标框 `box`、角色名 `name`，可选水平和垂直对齐 |
| `unrelate` | 使用关系回执或当前命中的 `id` 撤销同作用域的关系 |

外层 `kind` 指来源类型，`change.kind` 描述区域类别。`layer` 为 `unknown`、`ui`、`overlay` 或 `content`。`parent` 是已交付的父区域引用，`null` 表示解除父级关联。前三种操作可用 `replace` 指出被替换的纠正修订。`replace` 和撤销操作的 `revision` 须属于本租约。原画布内可使用本租约签发且仍处于 `active` 或 `suspended` 的修订。换画布后的修订须先通过下述迁移核验。

`box` 使用原图坐标，四项均为 0 至 8,192 范围内的整数，右下边界不计入区域，宽高必须为正。`kind`、`name`、`purpose` 的 UTF-8 长度分别不超过 64、256、1,024 字节，不接收控制字符或未配对的代理码元。历史修订号是 1 至 2,147,483,647 的整数。

`target` 只接受本次租约在当前帧与结构修订中实际交付的 `r_6_` 引用。可从 `summary.tail` 解析出的 `changes` 中选取，未展示目标时再用 `includePage: true` 展开。禁止根据序号、坐标或旧帧拼接引用。

摘要里的 `ref` 和 `box` 必须对应当前帧、当前修订的桌面视觉行，且 `source` 为 `vision`、`can_act` 为 `false`。`sources` 指向工作区的有效纠正修订。只在来源列表与当前行一致、全部修订仍有效时展示匹配的 `name` 和 `purpose`。这些字段记录标注内容，不能证明屏幕原文或跨帧身份。`group`、`inferred` 与 `interacted` 仅在当前行支持时回填。

预算不足时优先保留当前引用和几何信息，整项省略不适合展示的可选字段。完整名称和来源列表不截断。`deliveredPerceptionRefs` 只从成功生成的摘要中提取实际展示的引用，被删行、超预算或未交付的引用不可使用。

运行时在交给宿主前预扣回执额度，并使已交付的旧决策依据和图片编号失效。成功返回 `{status: "ok", structureRevision}`。保存本次修订号供后续替换或撤销。即使原生结果不明，下一次也应使用 `fresh` 重新观察。写入与读回沿用当前决策预算。标注是否出现在新观察中、能否继续匹配、能否派发输入和业务是否完成分别核验。

#### 组件关系

关系教学还须有 `pixels` 权限。两个框属于同一张已交付的当前桌面原图。角色名最多 96 个 UTF-8 字节。`alignX` 取 `left/center/right/relative`，`alignY` 取 `top/center/bottom/relative`。默认图标由示例估计对齐边，内部选区使用相对比例。宿主声明 `relationVersion:2` 时每次有效新增与撤销使原生 `structureRevision` 增一，静止画面也重新签发引用。旧版宿主保留原版本契约。所有关系操作消耗旧决策依据，使用独立的 `role.` 编号。运行时预留 192 个回执字节。

第二版的 `part` 可以是 icon、region、point、segment 或 polygon。后四种为只读选区，回执 `selection` 仅在租约内有效。点、线段和多边形的原图坐标分别需要 1、2、3 至 8 个点。最多 4 个由内向外的 parents 和 2 个 peers。motion 默认为 ordered，允许明确的 reorder。reveal 可为 always、hover、focus、selected、expanded、unknown。非默认条件可给 trigger 框。所有框都须位于已交付画布内。

回执中的 `relation.state` 为 `verified` 时，`via` 区分整图模型命中 `model` 和局部模型复查命中 `crop`。其余状态包括参照未找到 `no_anchor`、图标证据不足 `no_target`、模型未确认 `no_model`、歧义 `ambiguous`、预算不足 `budget`、本地容量已满 `limit`、已撤销 `revoked`、记录不存在 `not_found`。`storage` 独立表示未保存 `none`、当前租约 `lease`、宿主审核后可在原项目复用 `project`。存储状态不能证明目标存在。未验证的提示不得持久复用。

后续前台 `fresh` 自动查询，普通摘要模式也可在响应顶层取得 `relations`。持续模式仅在已准入决策中按当前快照解析，结果放入末尾的 `observation.relations`。每次最多 16 项，重查计入推理预算。第二版原生拓扑会话默认使用 `adaptive`，常规步骤只传结构变化、关系和实例状态。首次、画布或修订变化、大范围界面变化、歧义、未复验及每隔七次省略后的复核按预算附同帧图。显式读取当前决策的配对图时重新检查规则有效性。宿主可为逐步纠错任务指定 `contextImagePolicy: "paired"`，旧会话保持配图默认值。缺口、阻断、待处理变化和超预算不得扩大交付权限。

图标必须有本帧的独立模型依据。第二版另提供 owner、anchor、part、reveal、trigger、instance 和必要的 points。`latent_role`、`ambiguous` 和 `unverified_slot` 都没有目标框和输入引用。只有 `instance: "verified"` 允许提供租约内的实例编号。所有结果为只读。项目复用沿用桌面经验授权与独立审核，按项目、账号、隔离域、工位、桌面及窗口上下文隔离。训练流程不读取这些经验。

#### 项目内复用

可信 MCU 桌面驱动可以显式接入 `visualExperience`，将 `store` 绑定到 MAO 的 [desktopStore](browser-machines.md#57-桌面宿主的经验分区)。只有租约同时具备 `observe`、`pixels`、`experience`、`annotate` 和 `persist`，且驱动确认当前登录主体、隔离域、来源代次、运行与写入授权，才可在原生纠正成功后自动登记候选。未配置或无持久化权限时，纠正仍受原有租约限制。

候选只接受原生回读与当帧可信图标和外围证据共同支持的名称、角色、用途或误检说明。来源中记录会话、应用、页面、窗口、面板与区域摘要、帧、前后结构修订、核验结果及替换关系。宿主独立复核时收到标注与这些来源字段。只有 `approveExperience` 明确批准、实时授权和同帧证据仍有效时才转正。替换使对应旧项失效，撤销清除该项内容。存储失败不能据此重发原生纠正。纠正回执不表示经验获批。

后续会话须重新授权。仅同一业务、项目、工位、桌面、登录主体和隔离域内，当前上下文及图标唯一匹配时，才通过 `page.objects[].annotations` 提示已核验经验。主体或窗口改变、候选歧义、冲突或撤销时不传播。经验不改变原生结构，不授予输入权限，不保存原图，不进入训练。

### 5.7 桌面画布重置与标注迁移

`checkCanvas` 仅处理桌面来源。同一租约内，已知的 `page.width`、`page.height` 或 `page.epoch` 发生变化，或宿主报告 `baseline: "reset"`、`continuityGap: true` 时，立即作废旧计划依据、区域引用、图片缓存与旧修订的直接修改权。后台发现变化也会触发失效。即使新页面超出预算，或旧观察随后才返回，也不能恢复旧依据。

首次成功交付的重置页标记 `blocked: true` 和 `continuityGap: true`，摘要为 `baseline: "reset"`。它只供核对结构，不交付图片、动作证明或可用的计划与纠正依据。等待新鲜观察期间，`latest` 不能解除阻断，`afterAction` 返回 `status: "unknown_action"`。随后在前台请求 `fresh`。只有新观察通过授权与连续性检查、没有阻断和待处理变化，才可重新签发依据。重置页已展示的引用仅在新观察确认同帧、同修订且引用仍有效时可用。局部图片还须匹配新画布的宽高、当前帧、修订和引用。

画布尺寸或 `epoch` 改变时，`receiveMigrations` 可核对宿主私有的 `migratedRevisions`。每项 `{from, to}` 只用于核验，工位不能提交或读取这份映射。单独出现连续性缺口不授予迁移权。迁移必须同时满足以下条件。

1. `from` 属于本租约在旧画布中写入且尚未迁移的修订。旧修订上界取此前结构修订和本租约保留的写入修订中的最大值。
2. `to` 高于旧修订上界，不超过当前 `structureRevision`，并列入当前页的 `active`。仅有 `suspended`、相同名称或相同编号均不足以迁移。
3. `to` 已随实际交付的摘要变化项 `sources` 或展开页 `active` 展示。每个旧修订仅能转移一次。重新观察成功后，替换或撤销使用新修订号，外层帧和结构修订均取当前观察。

## 6. 错误

`PERCEPTION_DISABLED` 时检查宿主、授权回调、事件服务、运行时及模式。`PERCEPTION_LEASE_EXISTS` 时避免在同一来源重复申请。`PERCEPTION_REVOKED` 或 `PERCEPTION_LEASE_DENIED` 时停止使用原租约。`PERCEPTION_BUDGET` 时减少请求量并复查租约是否已暂停。`PERCEPTION_PIXELS_DENIED` 和 `PERCEPTION_INPUT_DENIED` 分别要求核对像素和输入条件。`PERCEPTION_EXPERIENCE_DISABLED` 表示未接入经验服务。`PERCEPTION_OBSERVATION_REQUIRED` 时先等执行结束，再获取有效观察。

`PERCEPTION_INVALID` 时检查操作类型、字段和坐标范围。`PERCEPTION_CORRECTION_STALE` 时重新观察并核对目标，禁止直接重送旧帧的纠正。`PERCEPTION_LEASE_DENIED` 时检查当前来源的标注权限。`PERCEPTION_CORRECTION_UNSUPPORTED` 表示宿主会话未提供纠正能力。`PERCEPTION_CORRECTION_FAILED` 表示未取得可确认的新修订，核对当前页后再决定是否修改。

`MCU_WAKE_UNAVAILABLE` 表示调用方无法续接原会话。`MCU_AGENT_WAITING` 表示工位正在等待事件或确认原会话。`PERCEPTION_WAKE_DUPLICATE` 表示同一租约的唤醒序号未推进，应核对原事件与确认位置。

`PERCEPTION_WAKE_DISABLED` 时检查持久化授权及等待调度器。`PERCEPTION_WAIT_EXISTS` 时检查当前尝试已有的自动等待。`PERCEPTION_WAKE_INTERRUPTED` 时重新核验原会话、租期、来源和待处理事件，不得以新会话冒充原会话。

`PERCEPTION_SESSION_UNAVAILABLE` 表示无法确认继续执行所需的原会话。`PERCEPTION_SESSION_MISMATCH` 表示恢复的会话标识不符。停止自动续接并检查领取、原始会话和待处理事件。

工具未启用或缺少当前会话时返回 `MCU_UNAVAILABLE`。未知字段、注入授权或自报核验通过时返回 `MCU_REQUEST_INVALID`。领取权失效时停止使用原邮箱。`EXECUTION_INVALID` 要求重新检查计划、执行标识或当前租约签发的依据。

`EXECUTION_AUTHORITY_DENIED` 表示作用域、版本、审批或实时授权检查失败。重新核对权限并生成当前决定。`EXECUTION_CONTROL_BUSY` 表示控制域仍有在途工作，禁止改用来源别名并发派发。

`EVENT_GAP` 表示消费范围出现缺口。保留缺口记录，重建当前依据并核对相关动作的结果。事件持久化失败时，不得依赖缺失事件继续推进。

## 7. 验收测试

- 验收：`backend/tests/perception-runtime.test.ts#adaptive image delivery keeps first and periodic paired frames for correction`
- 验收：`backend/tests/perception-runtime.test.ts#native relations default to compact deltas and revalidate explicit images`
- 验收：`backend/tests/perception-runtime.test.ts#topology resolution runs at the admitted step and never turns a hidden role into a target`
- 验收：`backend/tests/perception-runtime.test.ts#native topology selection changes the revision and rejects invalid part geometry and stale edits`

- 验收：`backend/tests/perception-runtime.test.ts#component teaching separates receipt, visibility and action rights on fresh desktop frames`

- 验收：`backend/tests/desktop-experience.test.ts#sync desktop experience persists approved evidence and isolates surfaces through revocation and purge`
- 验收：`backend/tests/desktop-experience.test.ts#async desktop experience persists approved evidence and isolates surfaces through revocation and purge`

- 验收：`backend/tests/desktop-execution.test.ts#desktop execution binds the validated snapshot and reports the terminal background result only once`
- 验收：`backend/tests/desktop-execution.test.ts#desktop execution caps a trusted declaration and never admits guest capability overrides`
- 验收：`backend/tests/desktop-execution.test.ts#desktop execution checks every step, evidence, wait, async and recovery before approval`
- 验收：`backend/tests/desktop-execution.test.ts#desktop execution evicts the oldest distinct issuance and rechecks after waiting for a foreground read`
- 验收：`backend/tests/desktop-execution.test.ts#desktop execution keeps an undeclared session read-only even with a valid grant and decision`
- 验收：`backend/tests/desktop-execution.test.ts#desktop execution limits unmonitored physical inputs separately from read-only steps`
- 验收：`backend/tests/execution-authority.test.ts#execution approval freezes the exact plan and binds the attempt, channel and purpose`
- 验收：`backend/tests/execution-authority.test.ts#execution rejects changed basis, failed reauthorization and lost ownership without resurrection`
- 验收：`backend/tests/execution-authority.test.ts#takeover fences pending approvals and stale input epochs across surface aliases`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU SDK exposes the declared methods and keeps interrupt reachable`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU contracts explain lease and execution boundaries in every locale`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on SQLite`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on async SQLite`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU tool arguments and result deltas stay out of public logs`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU turn boundaries deliver an explicit wake boundary and unwind on failure`
- 验收：`backend/tests/perception-runtime.test.ts#continuous sampling proceeds through model reasoning without starting decisions or draining events`
- 验收：`backend/tests/perception-runtime.test.ts#continuous frame reads return the exact appended structure and authorized PNG within the active turn`
- 验收：`backend/tests/perception-context.test.ts#current structure projects unchanged rows while hiding private fields and over-budget targets`
- 验收：`backend/tests/perception-runtime.test.ts#continuous context appends an authorized read-only observation without a wake or a foreground receipt`
- 验收：`backend/tests/perception-runtime.test.ts#a delivered continuous frame and its paired image authorize correction against that exact structure revision`
- 验收：`backend/tests/perception-runtime.test.ts#continuous structure without its paired image cannot authorize a desktop correction`
- 验收：`backend/tests/perception-runtime.test.ts#context injection can be disabled while sampling and reliable wake notices remain available`
- 验收：`backend/tests/perception-runtime.test.ts#cached background context is discarded on pause, mode changes, closure, expiration and changed authorization`
- 验收：`backend/tests/perception-runtime.test.ts#continuous context, merged sources and subsequent tools debit one decision allowance`
- 验收：`backend/tests/perception-runtime.test.ts#event previews survive a failed dispatch and cannot confirm their visible or omitted sequence`
- 验收：`backend/tests/perception-runtime.test.ts#a critical event between preparation and dispatch removes the old background observation`
- 验收：`backend/tests/perception-harness.test.ts#turn-tail previews never authorize acknowledgement of visible or omitted events`
- 验收：`backend/tests/perception-harness.test.ts#a foreign source produces only a gap notice at the turn tail`
- 验收：`backend/tests/perception-context.test.ts#event tails sort and deduplicate details while reporting every omitted event`
- 验收：`backend/tests/perception-lease.test.ts#budget preflight validates a decision without consuming its allowance`
- 验收：`backend/tests/operator-perception.test.ts#Operator coordinators advertise MCU only on the local Harness and release the session after dispatch`
- 验收：`backend/tests/operator-perception.test.ts#Operator restart restores a durable watch with a fresh lease before resuming the bound session`
- 验收：`backend/tests/operator-perception.test.ts#Operator wake rejects missing and mismatched session confirmations and repeated delivery`
- 验收：`backend/tests/operator-perception.test.ts#Operator watch waits without model polling and resumes the same official session from a durable event`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU corrections require desktop annotation rights and a current observation in the same mailbox`
- 验收：`backend/tests/perception-context.test.ts#compacts superseded observations only at justified stage boundaries`
- 验收：`backend/tests/perception-context.test.ts#deduplicates images before charging and honors budget refusal`
- 验收：`backend/tests/perception-context.test.ts#delivers bounded aspect-fit images and exact local pixels on demand`
- 验收：`backend/tests/perception-context.test.ts#falls back to structural evidence when verified text or geometry exceeds the summary budget`
- 验收：`backend/tests/perception-context.test.ts#keeps the stable prefix and leaves oversized events pending`
- 验收：`backend/tests/perception-context.test.ts#numbers mosaics and revalidates the original reference without accepting coordinates`
- 验收：`backend/tests/perception-context.test.ts#prioritizes verified changes without inventing text or object identity`
- 验收：`backend/tests/perception-context.test.ts#rejects invalid regions and rechecks authorization before pixel and attachment access`
- 验收：`backend/tests/perception-context.test.ts#resets broken continuity and preserves same-frame revisions and anomaly references`
- 验收：`backend/tests/perception-context.test.ts#summarizes initial geometry and verified deltas without returning a full page`
- 验收：`backend/tests/perception-context.test.ts#delivers only budgeted desktop correction references and active teaching labels`
- 验收：`backend/tests/perception-context.test.ts#rejects removed, stale, unbound and unverified desktop annotation evidence`
- 验收：`backend/tests/perception-events.test.ts#a watch bounds retained references and distinguishes closure from an unverified result`
- 验收：`backend/tests/perception-events.test.ts#ack-required P3 completion survives P3 pressure and acknowledgements are idempotent`
- 验收：`backend/tests/perception-events.test.ts#async storage applies the same durable event and acknowledgement contract`
- 验收：`backend/tests/perception-events.test.ts#async storage preserves ack-required P3 completion under pressure`
- 验收：`backend/tests/perception-events.test.ts#buffer overflow reports EVENT_GAP and preserves queued critical events`
- 验收：`backend/tests/perception-events.test.ts#critical events are at-least-once, block execution, and ack advances only through a valid range`
- 验收：`backend/tests/perception-events.test.ts#long watches report progress, stall, target closure candidates, and verified completion`
- 验收：`backend/tests/perception-events.test.ts#overflow with only critical backlog records a blocking gap and fails closed`
- 验收：`backend/tests/perception-events.test.ts#subscriptions persist and bind to the scope and source generation`
- 验收：`backend/tests/perception-events.test.ts#watch timeout, lost observation, and cancellation do not imply task success`
- 验收：`backend/tests/perception-experience.test.ts#fresh V62 binding must include every re-resolved input target`
- 验收：`backend/tests/perception-experience.test.ts#trusted successful checkpoints become reviewed and reverified advisory V62 plans`
- 验收：`backend/tests/perception-harness.test.ts#a reliable low-priority event cannot be auto-acknowledged without a consumer`
- 验收：`backend/tests/perception-harness.test.ts#acknowledges only the returned contiguous page when more events remain`
- 验收：`backend/tests/perception-harness.test.ts#declares turn-boundary wakeups and forbids control-plane model calls`
- 验收：`backend/tests/perception-harness.test.ts#delivers urgent events at the turn boundary and blocks on P0`
- 验收：`backend/tests/perception-harness.test.ts#does not acknowledge or proceed through event gaps`
- 验收：`backend/tests/perception-harness.test.ts#invalidates a decision when a newer event affects its dependencies`
- 验收：`backend/tests/perception-harness.test.ts#invalidates changed authority, expired decisions, and changed local dependencies`
- 验收：`backend/tests/perception-harness.test.ts#keeps a local decision valid across unrelated topology changes`
- 验收：`backend/tests/perception-harness.test.ts#leaves decision events unacknowledged when there is no delivery handler`
- 验收：`backend/tests/perception-harness.test.ts#prevents event polling during an active Harness turn`
- 验收：`backend/tests/perception-harness.test.ts#records DeepSeek replay as estimated cost without claiming actual billing`
- 验收：`backend/tests/perception-harness.test.ts#rejects inconsistent token splits in replay fixtures`
- 验收：`backend/tests/perception-harness.test.ts#resumes from the persisted acknowledgement and uses the page high watermark`
- 验收：`backend/tests/perception-harness.test.ts#supports explicit event-tool reads and only acknowledges a delivered cursor`
- 验收：`backend/tests/perception-lease.test.ts#budget rejects atomically at decision, rolling, resource, and task limits`
- 验收：`backend/tests/perception-lease.test.ts#budget remains charged across intent updates and renewal`
- 验收：`backend/tests/perception-lease.test.ts#host revocation and independent permissions are enforced`
- 验收：`backend/tests/perception-lease.test.ts#lease is bound to task attempt and source generation`
- 验收：`backend/tests/perception-lease.test.ts#paused lease requires host reauthorization to resume`
- 验收：`backend/tests/perception-lease.test.ts#perception lease expires on the injected clock`
- 验收：`backend/tests/perception-lease.test.ts#renewal rechecks authorization without restoring withdrawn permissions or increasing budget`
- 验收：`backend/tests/perception-lease.test.ts#revocation during asynchronous renewal cannot reactivate a lease`
- 验收：`backend/tests/perception-lease.test.ts#trusted decision IDs reset only decision limits and reject stale asynchronous charges`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime accepts candidate evidence only from the authorized execution checkpoint`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime accepts only published decisions and approved frozen requests`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime binds visible deltas to the last delivered capture and reports effective limits`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime blocks stale decisions until reliable events are read and acknowledged`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime bounds full observation text, gates pixels and forwards afterAction evidence`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime cancels a pending open on attempt release and expires live leases`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime checks elapsed watch deadlines before concurrent calls can dispatch`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime declines unsupported wake sessions and cancels revoked waits`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime discards late frames after revoked grants and closes pending sessions`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime fails closed on event persistence loss and bounds event backlog`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime interrupts asynchronous work and recovers without replay`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime keeps completion provisional when its durable receipt cannot be written`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime needs a new verified frame after a critical event or observation loss`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime neither charges a later decision nor commits an undelivered observation`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime charges watch details across status and resume without hiding the terminal state`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime pages an event backlog without starving observations or acknowledging hidden events`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime previews a blocked event without granting acknowledgement until budgeted delivery`
- 验收：`backend/tests/perception-harness.test.ts#an event budget publishes only a delivered prefix and never a speculative acknowledgement`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime reserves one wake per attempt during concurrent same-source and cross-source registration`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime clears an acknowledged terminal wake before the registering turn exits`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime releases a wake reservation after storage failure or cancellation during registration`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime preserves a pending watch across restart and resumes the original session once`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime promotes requested stalls and terminal failures to reliable delivery`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime rebinds advisory experience to a published frame and still requires approval`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime rechecks grants after approval and denies input without persistent receipts`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime records only metered captures, defers execution for reads and skips competing observations`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime records the real tool and action identities without inferring missing observations`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime requires a trusted host and rejects guest grants and cross-attempt leases`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime resumes a fully acknowledged subscription without resetting capture rates`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime serializes continuous capture and verifies watch output only from the host`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime shares one decision budget across five requests, sources and renewed leases`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime shares the image allowance across browser and desktop sources`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime ties image attachments to the current lease and charges once per digest`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime times out a short watch without waiting for a capture or model turn`
- 验收：`backend/tests/perception-runtime.test.ts#desktop corrections bind summary refs, consume old plans and revoke only issued revisions`
- 验收：`backend/tests/perception-runtime.test.ts#desktop corrections cannot cross a shared control fence or revive a revoked epoch`
- 验收：`backend/tests/perception-runtime.test.ts#desktop corrections reject a replaced background frame and exhausted decision budget before mutation`
- 验收：`backend/tests/perception-runtime.test.ts#desktop corrections require an annotated lease and a successfully delivered current observation`
- 验收：`backend/tests/perception-runtime.test.ts#desktop corrections serialize against execution and stop on control takeover`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime does not restore a verified terminal past a later unacknowledged blocker`
- 验收：`backend/tests/perception-runtime.test.ts#perception runtime keeps a completion provisional when a blocker arrives during persistence`
- 验收：`backend/tests/perception-runtime.test.ts#desktop canvas invalidation survives an over-budget reset and a late foreground delivery`
- 验收：`backend/tests/perception-runtime.test.ts#desktop canvas migration rebinds only active, delivered replacements for this lease's writes`
- 验收：`backend/tests/perception-runtime.test.ts#desktop canvas reset retires plans, corrections, revision rights and image receipts inside one lease`
- 验收：`backend/tests/perception-scheduler.test.ts#capture isolation rejects stale grants and separates freshness boundaries`
- 验收：`backend/tests/perception-scheduler.test.ts#capture revocation detaches one subscriber and cancels abandoned reads`
- 验收：`backend/tests/perception-scheduler.test.ts#compatible captures share one change digest without sharing history`
- 验收：`backend/tests/perception-scheduler.test.ts#expert routing enforces available evidence cost and per-frame limits`
- 验收：`backend/tests/perception-scheduler.test.ts#perception adapts cadence while retaining global safety and independent rates`
- 验收：`backend/tests/perception-scheduler.test.ts#perception queue respects priorities resource caps fairness and cancellation`
- 验收：`backend/tests/perception-scheduler.test.ts#perception queue serializes one lease and expires work before dispatch`
- 验收：`backend/tests/perception-scheduler.test.ts#the producing driver remains occupied until a cancelled native read settles`
- 验收：`backend/tests/perception-sharing-stress.test.ts#overload applies bounded backpressure and frees reservations after cancellation`
- 验收：`backend/tests/perception-sharing-stress.test.ts#revocation cancellation and failed capture retries isolate concurrent consumers`
- 验收：`backend/tests/perception-sharing-stress.test.ts#shared captures stay isolated under multi-agent load and reversed ordering`
- 验收：`backend/tests/perception-trace-adapter.test.ts#perception adapter isolates attempts and tracks cancellation without guessing timestamps`
- 验收：`backend/tests/perception-trace-adapter.test.ts#perception adapter joins Harness and runtime through a real execution control`
- 验收：`backend/tests/perception-trace-adapter.test.ts#perception adapter converts the injected monotonic clock to milliseconds independently of wall time`
- 验收：`backend/tests/perception-trace-adapter.test.ts#perception adapter separates asynchronous acceptance from the terminal receipt and silent verification`
- 验收：`backend/tests/perception-trace.test.ts#execution experience rejects unsafe payloads and stale versions`
- 验收：`backend/tests/perception-trace.test.ts#execution experience requires independent review and fresh bindings across restarts`
- 验收：`backend/tests/perception-trace.test.ts#perception experiments compare only matched A-E cohorts and retain failures`
- 验收：`backend/tests/perception-trace.test.ts#perception trace joins parallel requests and micro-actions without fabricating feedback`
- 验收：`backend/tests/perception-trace.test.ts#perception trace preserves missing receipts and clock boundaries`
- 验收：`backend/tests/perception-wake-acceptance.test.ts#persists a controlled watch and resumes one isolated Harness turn without polling`
- 验收：`backend/tests/perception-wake.test.ts#acknowledged history is not misreported as an event gap`
- 验收：`backend/tests/perception-wake.test.ts#an ordinary event outside the watch criteria does not wake the Operator`
- 验收：`backend/tests/perception-wake.test.ts#async database persists waits for a new scheduler instance`
- 验收：`backend/tests/perception-wake.test.ts#cancellation and authority release stop waits without granting input`
- 验收：`backend/tests/perception-wake.test.ts#drains all pages and matches a completion beyond the first event page`
- 验收：`backend/tests/perception-wake.test.ts#durable append pulses a registered waiter and returns only a wake receipt`
- 验收：`backend/tests/perception-wake.test.ts#events committed during model reasoning remain queued until the turn ends`
- 验收：`backend/tests/perception-wake.test.ts#high priority revocation wakes even when the watcher filters other event types`
- 验收：`backend/tests/perception-wake.test.ts#restart recovery finds committed events without a live pulse`

离线用例覆盖 MAO 的授权、调度、事件、执行和交付边界。真实驱动、线上模型费用及独立视觉效果另行验收。见[原提案第 25 章的 MAO 验收矩阵](../../docs/zh-CN/perception-acceptance.md)。

## 8. 错误示范与正确示范

| 易错操作 | 处理方法 |
| --- | --- |
| 弹窗消失就清除尚未处理的异常 | 读取待处理事件，检查受影响的步骤，处理后确认相应序号 |
| 超时后直接重发保存操作 | 找到原动作，核对目标版本和实际写入结果。未知时保留未决状态 |
| 将拼图中的位置作为桌面点击坐标 | 回到已授权的实际来源，复查目标、遮挡和输入控制权 |
| 从已命名的旧框复制引用到重编码后的观察 | 在新观察中重新核对唯一目标。遇到同名邻近框、遮挡或重复框时先暂停纠正 |
| 用估算价格填补缺失的实际费用 | 分开记录估算和供应商回执，缺失真实数据时保留未知 |

## 9. 风险与注意事项

测试中的模拟画面和离线请求不能代表真实应用的安全性、延迟或费用。对照实验需固定应用、初始状态、任务、权限和模型版本，报告失败、未判定、人工接管及故障注入范围。八小时稳定性、延迟分位数及决策次数降幅属于需要单独验证的目标。运行证据须经过许可、隐私、来源、分区和标注质量审核后，才能用于训练。
