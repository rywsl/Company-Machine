# 工位故障跟进与验证

## 1. 目的与范围

将工位故障、关联验证与外部依赖复查绑定到具体尝试。业务恢复必须有匹配的执行证据，厂长持续负责跟进。

## 2. 依赖

- 实现：`backend/src/operator-faults.ts#parseFaultExternalWait`
- 实现：`backend/src/operator-faults.ts#faultExternalWake`
- 实现：`backend/src/operator-faults.ts#hasMatchingOperatorFaultContract`
- 实现：`backend/src/operator-faults.ts#linkedVerifiedOperatorFaults`
- 实现：`backend/src/operator-faults.ts#followupEvidence`
- 实现：`backend/src/operator-faults.ts#checkFollowupEffects`
- 实现：`backend/src/operator-run-rebuild.ts#recordedUnitEffects`
- 实现：`backend/src/operator-run-rebuild.ts#readFaultRepair`
- 实现：`backend/src/operator-run-rebuild.ts#retryRisk`
- 实现：`backend/src/operator-run-rebuild.ts#replayRisk`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/operator-run-rebuild.ts#checkRebuiltUnits`
- 实现：`backend/src/operator-faults.ts#faultTurnOutcome`
- 实现：`backend/src/foreman-talk-source.ts#faultThreadRoots`
- 实现：`backend/src/operator-faults.ts#verifiedRetryAncestors`

## 3. 接口

故障通过信号唤醒厂长。可定向重试原工位，或发起与当前故障关联的验证运行。确需等待外部依赖时登记复查条件，可单独取消等待。

## 4. 数据格式

故障以 `unit_run_id` 和 `attempt` 区分。验证记录关联故障工位、原尝试与验证运行。外部等待要求 `dependency`、未来的 UTC 时间 `wakeAt` 和布尔值 `wakeOnEvidenceChange`，另存责任人、轮次、登记时间和证据。

## 5. 行为

挂载的 `foreman-mailbox.mjs` 接受目录中含下划线的操作名。故障轮可通过 `business.run.wait_external` 提交具体依赖、唤醒时间与证据变化条件。服务端校验故障归属和当前尝试。

1. 首封通知随故障记录当时的工位绑定、主 Machine、脚本、验收条件和授权证据摘要。旧故障首次补录摘要不唤醒厂长。首轮结束超过一分钟且故障仍待处理时，只有证据变化或登记的复查条件成立才能再次唤醒。跟进沿用原信号并记录上一轮来信，保留原会话。缺失通知仍可修复。定向重试只重新排队故障工位及其下游等待，保留已经完成的工作。
2. 外部等待到期以 `deadline` 唤醒。允许证据变化触发且证据已变时可提前以 `evidence_changed` 唤醒。取消或已唤醒的等待不得再次触发。
3. 关联验证须已通过且运行完成，故障仍属当前尝试并处于 `open` 或 `waiting_human`。原故障记录了输出契约时，还需与验收契约一致。
4. 厂长在当前故障轮修改对应工位的主 Machine、职责或设计后，若尚未处理恢复，收尾时通过同一邮箱申请按原输入重建。只变更脚本或 Harness 绑定时申请定向重试。仅为首次尝试提供一次自动补救，排除重建或验证产生的运行、已安排复查及待人工处理项。处理失败或重试仍失败时不得自动连环启动。
5. 变更职责说明时，重建仍须逐项核对物料、输入、输出、验收和其他工位的契约。重试也须检查目标工位的 Machine 执行证据。已有调用、执行结果不明或命中风险停止时保留故障，禁止推断未交付等于无副作用。
6. 厂长轮次结束与业务修复分别结算。只有确认重试、已关联重建或正在验证时才标记等待业务验证。仅修改配置或登记复查仍待处理。后续验收通过时回写原故障、来信及处理回执。
7. 浏览器会话、研究浏览器和网页 Machine 在执行可能产生副作用的请求前持久化证据。原始页面、会话标识和请求内容不写入浏览器动作事件。查询会话、读取页面等确定只读的操作不构成新的重放风险。首条可能改变页面的动作已发出但未获得回执时保留保护。
8. 厂长用 `business.run` 提交 `mode=debug` 和 `verificationFor` 时，平台在创建事务内核对原运行的重放风险。原运行仍有执行中的工位、已出现可能产生副作用的操作，或已有活跃验证时，拒绝关联调试，返回 `RUN_REBUILD_UNSAFE`，不留下运行或调度记录。关联验证失败或取消后，其执行证据仍参与重试、重建和后续验证的风险检查。未产生此类证据时，允许修正参数后继续验证。
9. 在首次故障的领取轮内，用 `business.machine.publish` 原地修复同项目、同工位、当前与冻结绑定一致的主 Machine 时，平台核对发布回执、源码、入口和工具定义。只有本轮实际修改了可调用实现，且收尾时版本仍匹配，才申请定向重试。仅更名、修改说明、原样重发、单独更新 Web 服务、发布其他 Machine 或普通上线都不触发恢复。已有执行风险时仍拒绝重试。
10. 对话投影通过 `fault_thread_id` 将同一故障的跟进、厂长定向重试和重建后同一工位再次失败的处理历史归入同一条消息。该字段由平台核对业务、项目、工位、尝试和重建或重试记录后生成。独立任务、人工重试、其他工位及无关联证据的历史故障各自展示。消息归并不改变工位的领取权、调度或验收。
11. 原工位定向重试后再次失败，随后重建并通过验收时，平台沿连续的厂长重试记录回写原故障及待办。遇到人工重试、项目变化、契约变化或缺失的关联立即停止回溯。
12. 当前故障上一封来信已完成、仍待诊断且平台回执为 `RUN_REBUILD_UNSAFE` 时，检查同一工位运行及关联验证的持久执行证据。已有这类风险时，仅更换主 Machine 等配置变化不重发来信，故障与待办保持未解决。已登记复查的唤醒、后续人工答复和无持久风险时的证据变化仍按原规则处理。只有运行标识、缺少工位归属的事件仍阻止重放，但不能单独作为抑制通知的依据。

## 6. 错误

无效依赖、非布尔开关或非未来时间不能登记等待。验证对象不可用时报告 `OPERATOR_FAULT_VERIFICATION_UNAVAILABLE`，无关调试成功不得关闭故障。

## 7. 验收测试

- 验收：`backend/tests/operator-faults.test.ts#a debug result verifies the original unit only when linked to the active fault and its output contract`
- 验收：`backend/tests/operator-faults.test.ts#a scoped fault retry requeues only the fault and downstream waits`
- 验收：`backend/tests/operator-faults.test.ts#the mailbox accepts a concrete external dependency without delegating fault ownership`
- 验收：`backend/tests/operator-faults.test.ts#unresolved execution waits retain their evidence across wake and retry without a human card`
- 验收：`backend/tests/production-delivery.test.ts#Foreman closes a repair with original inputs and blocks replay after Machine activity`
- 验收：`backend/tests/production-delivery.test.ts#a scoped Foreman retry also rejects uncertain effects and never loops a failed replacement`
- 验收：`backend/tests/production-delivery.test.ts#unsafe replay suppresses configuration-only followups while decisions, waits and cleared risks still wake`
- 验收：`backend/tests/production-delivery.test.ts#browser actions fence retry and rebuild before dispatch while observations remain repeatable`
- 验收：`backend/tests/production-delivery.test.ts#a linked verification fences concurrent launches and retains effects after it fails`
- 验收：`backend/tests/production-delivery.test.ts#only a changed callable primary published in its fault turn can retry the original inputs`
- 验收：`backend/tests/production-delivery.test.ts#only linked Foreman repairs share one fault thread across failures and verified delivery`
- 验收：`backend/tests/production-delivery.test.ts#verified replacement closes only its contiguous Foreman retry ancestors`

检查验证关联、输出契约、重试范围和等待登记后的责任人。

## 8. 错误示范与正确示范

错误做法是用另一条产线的成功记录销掉原故障。正确做法是绑定原尝试并核验其输出契约。

## 9. 风险与注意事项

登记等待只安排复查。依赖方是否收到通知、交付是否完成，仍需独立回执。
