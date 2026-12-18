# Operator 信号与厂长处置

## 1. 目的与范围

Operator 将权限、资源、故障和执行结果报告给厂长。信号进入持久对话，需要动作时才唤醒厂长。是否需要真人补充材料由对应的处理流程决定。

## 2. 依赖

- 实现：`backend/src/operator-faults.ts#recordExecutionFault`
- 实现：`backend/src/foreman-mailbox.ts#openForemanMailbox`

- 实现：`backend/src/models.ts#OperatorSignal`
- 实现：`backend/src/operator-signal.ts#operatorSignalForTurn`
- 实现：`backend/src/operator-browser-login.ts#operatorLoginSignal`
- 实现：`backend/src/platform-contract.ts#openOperatorMailbox`
- 实现：`backend/src/operator-browser-login.ts#operatorLoginTicket`
- 实现：`backend/src/business-resource-grants.ts#completeBrowserResource`
- 实现：`backend/src/business-resource-grants.ts#businessResourceRoutes`
- 实现：`backend/src/operator-resource-proof.ts#operatorResourceRequest`
- 实现：`backend/src/operator-resource-proof.ts#resourceTurnOutcome`
- 实现：`backend/src/db.ts#settleResourceTurn`
- 实现：`backend/src/async-db.ts#settleResourceTurn`
- 实现：`backend/src/foreman-action-retry.ts#waitingActionInbox`
- 实现：`backend/src/browser-authorization.ts#BrowserAuthorizations`
- 实现：`backend/src/operator-skills.ts#OperatorSkills`
- 实现：`backend/src/operator-question.ts#questionAnswer`
- 实现：`backend/src/db.ts#answerOperatorQuestion`
- 实现：`backend/src/async-db.ts#answerOperatorQuestion`
- 实现：`backend/src/db.ts#enqueueOperatorSignal`
- 实现：`backend/src/operator-permission-feedback.ts#readOperatorPermissionFeedback`
- 实现：`backend/src/permission-wait.ts#retireOperatorWaits`
- 实现：`backend/src/foreman-mailbox.ts#foremanQuestionFromSignal`
- 实现：`backend/src/human-action-cards.ts#validateHumanActionAnswer`

## 3. 接口

官方 Harness 可发送 `mao.operator_signal`，脚本与 Harness 共用 `operator.signal` 邮箱。厂长用 `factory.resources` 查询资源，通过 `business.resource.resolve`、`business.resource.bind` 和 `business.resource.revoke` 处理绑定。权限处置使用 `business.permission.grant` 或 `business.permission.respond`。

## 4. 数据格式

通过工位邮箱调用 `browser.authorization.request`，传资源标识 `name`、官方 HTTPS 登录地址 `entry` 和 `purpose`。脚本和官方信号也可使用 `kind=resource_request` 配合相同内容的 `browserAuthorization` 对象。需要同时绑定指定 Machine 时在对象里附 `machineId`。不接收账号、站点验证规则、查询参数或项目覆盖。工位保存技能时允许根目录 `SKILL.md`，拒绝大小写冲突的路径。

- 信号关联 `businessSystemId`、可选 `projectId`、`runId`、`unitRunId` 和 `unitId`，携带 `summary`、`refs`、`source`、`requiresAction`、`dedupeKey`，可附 `detail`、`requiredResource` 和 `requestedAction`。
- `kind` 支持 `permission_request`、`secret_request`、`resource_request`、`blocked`、`failed`、`artifact_produced`、`completed`、`question`。`severity` 支持 `info`、`warning`、`blocking`、`error`。
- `permissionRequest` 描述身份、Linux 能力、挂载、源码写权限、MCP、服务和网络。厂长向真人发出的 `question` 需含非空 `options[{value,label}]`，转交允许自由回答的无选项工位问题时可保留空数组，默认允许自定义回答，`allow_custom=false` 时只能选择预置值。回答去除首尾空白后最长 4000 字符。

- 官方事件、邮箱及脚本均支持 `requires_action` 和 `requiresAction`。普通问题默认阻塞，完成及产出通知默认仅记录。显式指定的严重级别与阻塞意图必须一致。传入 `requestId` 可识别同一尝试中的逻辑请求，通知升级为阻塞会单独建立待办。

## 5. 行为

脚本运行中的暂时限流和依赖不可用先由平台定时续跑。程序无法自主恢复时唤醒工位 Agent。工位仍未解决的执行问题用 `operator-execution-fault` 保存原因和处理证据，进入厂长原有的定时复查、重试或取消流程。执行故障轮次禁止通过提问、授权卡或厂长不可用提示把等待转交用户。确有独立登录需求时仍由专用授权流程受理。

1. 按 `dedupeKey` 复用已存在的信号、消息和厂长轮次。纯信息信号仅保留对话与已结束的轮次。需要动作时创建待办，网页登录由平台直接处理，其余请求排队交给厂长。
2. 信号可从 `queued` 进入 `acknowledged`，按处置进入 `resolved`、`denied`、`expired` 或 `cancelled`。厂长只有文字回复或执行了无关操作时，不能据此解除资源或权限等待。
   - Operator 工位通过 Harness 或脚本发出的普通阻塞 `resource_request` 由当前被领取的厂长轮次核对业务、项目、工位、尝试和待办。项目源码、结构化网页登录和调度前资源检查各走专用流程。Registry 的 Machine 工位使用原有厂长回执恢复机制，允许另一个控制面确认后由工位所在控制面恢复。普通请求的 `resolve` 必须对应本轮信号，`bind` 只为当前工位匹配的资源名或 ID 留下证明。
   - 轮次结束时在同一事务回读有效绑定和资源状态，复核冻结主 Machine 的定义、权限和交付能力。原 ID 可直接调用时可满足对该主 Machine 的申请。新主 Machine 取代冻结 ID 后，沿用原名称绑定也不能解除等待。没有证明时记录 `blocked_input` 和 `no_change`，可重试原待办。有效证明、回执和工位恢复一起提交，暂停中的业务保留暂停。历史通用 `applied` 回执不能单独唤醒此类请求。
3. `mao.secret_request` 按工位收集去重后的名称。资源绑定保存资源标识和用途，执行时从专用存储读取密钥。厂长选择 `request_human` 时创建人工待办，所需项目资源全部就绪后才恢复。
4. 批准时在同一事务内应用授权、修订、运行时控制与等待恢复。退回或拒绝时按 `systemId`、`runId`、`unitRunId`、`signalId` 指向原申请，提供 `decision=revise|denied`、`reason` 和 `nextStep`。工位再次执行时读取 `permissionFeedback`。
5. 写入阻塞信号、动作、厂长收件箱和工位等待关联必须在同一事务中成功。保留已生成的产物引用。请求身份绑定工位和尝试，未提供请求标识时比较规范化摘要、详情、资源、引用、选项与阻塞意图。
6. 厂长仅依据已确认决定用 `business.question.answer` 提交本轮 `signalId` 和 `value`。转交真人时通过 `operator.signal` 明确携带原 `signalId`、选项及自定义规则。普通澄清卡、文字回复和无关操作不会代答。仍未作答的轮次可重试。
7. 在同一事务核对原信号、工位尝试、等待、收件箱及领取权，保存唯一 `returned` 回执，关闭问题并恢复原工位。人工答复还会追加至原对话。同值重放不重复派发，冲突答案拒绝覆盖。原尝试再次领取时通过 `questionAnswers` 获取问题、答案和来源，通过 `previousOutputs` 获取先前产物引用。
8. 取消业务运行或重试替换尝试时，同一事务作废该尝试的未决阻塞信号、动作、收件箱、领取权，以及关联的提问、澄清和故障提示卡。已保存的会话仅在来源收件箱匹配时清理。迟到答复不能重新唤醒旧轮次或新尝试。纯通知和独立的工位故障核验保留原有生命周期。

有提问轮次的卡片已答复后，再提交其他答案会报告冲突。历史卡片没有轮次，使用同一领取令牌重放时始终返回第一次保存的答案。两种情形都不能覆盖答案或再次派发。

## 6. 错误

单独申请网页登录时，邮箱先从当前工位的授权会话中按绑定名和站点来源匹配，命中时返回 `status=available` 和 `sessionId`，工位继续运行。站点登录过期时传 `reauthorize=true` 和新请求标识。需要用户介入时，网页登录申请和工位等待、授权票据、人工卡在同一事务提交。平台按项目和工位建立隔离的浏览器账号，登录卡无须等待厂长会话。管理员在原标签或关联窗口确认对应站点后，平台再次核对申请、工位、尝试和票据，持久化账号绑定。附带的 Machine 只能由厂长按申请的 ID 单独绑定。两项都齐备才恢复，业务暂停期间仅保存结果。取消或替换尝试后旧卡失效，迟到的确认不能留下授权。

授权与能力预检共同核对运行、工位、尝试、信号、待办和当前等待。历史信号缺少尝试号时须精确匹配当前收件箱。取消或替换尝试时撤销未处理申请、关联卡片和领取权。过期申请返回 `PERMISSION_GRANT_SIGNAL_INVALID`。重复批准已生效申请只返回原回执，不能再次派发。未来授权仅用于当前未暂停的工位，不能用于解除等待。

`OPERATOR_SIGNAL_INVALID` 指出非法字段和最小示例。邮箱可提交修正后的请求，官方事件和脚本的非法信号会使该尝试明确失败。只有 `permission_request` 可附结构化授权请求。缺少固定镜像时授权预检可报 `SANDBOX_GRANT_UNSUPPORTED`。问题选项无效或回答超长时拒绝提交。

## 7. 验收测试

- 验收：`backend/tests/operator-faults.test.ts#execution fault mailbox keeps operational decisions with the Foreman`
- 验收：`backend/tests/operator-faults.test.ts#unresolved execution waits retain their evidence across wake and retry without a human card`

- 验收：`backend/tests/operator-handoff.test.ts#ordinary resource waits require a matching live grant and preserve pause on retry`
- 验收：`backend/tests/operator-handoff.test.ts#a new Machine under the old binding name cannot release the frozen primary wait`
- 验收：`backend/tests/operator-handoff.test.ts#primary publication can resume the exact frozen request but never a later attempt`

- 验收：`backend/tests/operator-handoff.test.ts#login mailbox commits one scoped card without Foreman and fences late confirmations`
- 验收：`backend/tests/operator-handoff.test.ts#structured browser request waits for both grants and respects run pause`
- 验收：`backend/tests/browser-authorization.test.ts#an Operator login survives restart, confirms only the requested site and reuses its tab once`
- 验收：`backend/tests/operator-skills.test.ts#Operator guidance accepts SKILL.md and rejects colliding paths`

- 验收：`backend/tests/foreman-plans-api.test.ts#sync commits a scoped Foreman question answer and the original inbox continuation exactly once`
- 验收：`backend/tests/foreman-plans-api.test.ts#async commits a scoped Foreman question answer and the original inbox continuation exactly once`

- 验收：`backend/tests/operator-handoff.test.ts#run cancellation and retry retire pending questions, clarification cards and obsolete sessions`
- 验收：`backend/tests/async-kernel.test.ts#a Registry station resumes when another control plane applies the Foreman action`
- 验收：`backend/tests/operator-signals.test.ts#cancels a claimed permission wait and rejects its late capability preflight after retry`
- 验收：`backend/tests/async-foreman-control.test.ts#late grants cannot release a new attempt and parallel approvals dispatch once`
- 验收：`backend/tests/operator-handoff.test.ts#question cards separate identical text across rounds and replay the same named request`

- 验收：`backend/tests/operator-handoff.test.ts#signal normalization separates attempts, notifications, resources and question rounds`

- 验收：`backend/tests/operator-signals.test.ts#persists a Foreman message once and deduplicates retries`
- 验收：`backend/tests/operator-signals.test.ts#supports an optional free-form answer for structured Foreman questions`
- 验收：`backend/tests/operator-signals.test.ts#keeps a text-only Foreman reply open for a later action`
- 验收：`backend/tests/operator-signals.test.ts#returns the Foreman reason to the exact permission wait even when another operation applied`
- 验收：`backend/tests/async-foreman-control.test.ts#an approved Operator permission request commits a revision and resumes the blocked UnitRun atomically`

检查重复发送、问题回答约束、仅回复时保留等待、处置意见准确回传，以及异步授权与恢复的原子性。

## 8. 错误示范与正确示范

错误做法是看到厂长回复就恢复同一运行的全部工位。正确做法是核对信号、动作回执和原工位，按实际生效的授权继续。

## 9. 风险与注意事项

信号只传递摘要、名称和受控引用。不得将密钥写进问题、选项、日志或回执。结构化人机问题的提交与重放见 [inbox.md](inbox.md)。
