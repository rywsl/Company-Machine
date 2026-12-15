# Registry 工位审批与两阶段执行

## 1. 目的与范围

约束运行中请求与 `propose` 阶段的方案审批。审批按 Job 和尝试隔离。两阶段 Sink 获批后才可进入发布步骤。业务图的人类动作有独立的授权流程。

## 2. 依赖

- 实现：`backend/src/legacy/approvals.ts#Approvals`
- 实现：`backend/src/legacy/approvals.ts#resolveApprovalRoute`
- 实现：`backend/src/legacy/approvals.ts#approvalCtlResult`
- 实现：`backend/src/legacy/async-approvals.ts#AsyncApprovalRepository`

## 3. 接口

`openRequest` 登记运行中请求，`openProposal` 持久化待执行方案。`applyDecision` 按决定者提交 `approve` 或 `deny`，`expireDue` 处理已到期请求，`ctlResult` 生成工位邮箱可读的结果。

## 4. 数据格式

运行中请求含非空 `kind` 和 `summary`，`cost_usd` 缺省为零且必须有限、非负。记录关联工位、Job、尝试、阶段、路由和期限。持久化状态为 `pending、approved、denied`。超时存为拒绝并标记 `decidedBy=timeout`。

## 5. 行为

1. 同一尝试内相同请求 ID 仅可重放相同载荷。每次尝试最多持久化一个方案，重放不得更改原方案。
2. 路由可为 `auto、foreman、human、review`。`auto_if` 仅在结果严格为真时走自动批准，求值异常记录 `APPROVAL_EVAL_ERROR` 并避免自动放行。
3. 复核人数来自唯一有效的正整数 `approval_review_quorum`。按 Runtime 名称去重，切换版本不产生第二票。否决可提前结束复核。
4. 等待方案审批期间不认领 Sink 回执，不执行发布。无期限方案保持等待。有期限的请求到达截止时间即过期。邮箱对等待返回 `null`，对终态返回决定、说明及代码。

## 6. 错误

载荷复用冲突触发 `APPROVAL_PAYLOAD_INVALID`，不同方案冲突触发 `PROPOSAL_INVALID`。缺规则或缺复核人数分别对应 `APPROVAL_RULE_MISSING` 和 `REVIEW_QUORUM_UNSET`。超时返回 `APPROVAL_TIMEOUT`，已结束的尝试不能再次决定。

## 7. 验收测试

- 验收：`backend/tests/legacy-approvals.test.ts#denies in-run review without a quorum and requires distinct Runtime votes when configured`
- 验收：`backend/tests/legacy-two-phase.test.ts#Runner preserves pending Sink proposals without claiming or executing until a durable approval`
- 验收：`backend/tests/legacy-two-phase.test.ts#resumes an expired proposal as an approval timeout and leaves no-deadline proposals waiting`
- 验收：`backend/tests/legacy-async-approvals.test.ts#Promise-only approvals preserve idempotency, decision and timeout semantics`

覆盖跨尝试重放、复核去重、审批等待时无发布、到期恢复和异步仓库的决定语义。

## 8. 错误示范与正确示范

- 错误示范：法定人数为 2 时让 `runtime:first@1` 与 `runtime:first@2` 分别投票。
- 正确示范：由 `runtime:first@1` 和 `runtime:second@1` 分别批准，确认审批已持久化为 `approved` 后继续同一尝试。

## 9. 风险与注意事项

运行中审批结果需通过邮箱交还工位。方案审批通过也仅代表允许执行，最终成功仍取决于执行、质检或外部核验。
