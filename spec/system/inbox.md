# 人工待办与问题答复

## 1. 目的与范围

人工待办承载需要真人介入的凭据、授权、厂长问题和治理决策。厂长执行队列与人工卡片各有独立的领取权。

## 2. 依赖

- 实现：`backend/src/db.ts#answerCapabilityCard`
- 实现：`backend/src/async-db.ts#answerCapabilityCard`
- 实现：`backend/src/human-action-cards.ts#validateHumanActionAnswer`
- 实现：`backend/src/human-action-command.ts#actionCommand`
- 实现：`backend/src/human-action-command.ts#retryFailedTurn`
- 实现：`backend/src/project-secret-submission.ts#submitProjectSecret`
- 实现：`backend/src/project-secret-submission.ts#secretSubmissionResponse`
- 实现：`backend/src/project-secret-submission.ts#sameSecretAnswer`
- 实现：`backend/src/db.ts#answerForemanQuestion`
- 实现：`backend/src/async-db.ts#answerForemanQuestion`

## 3. 接口

创建卡片时提供类别、范围、展示内容、回答约束和幂等键。领取后使用卡片标识与 `claimToken` 回答。厂长提问的 `sourceRef` 指向原轮次。

## 4. 数据格式

`HumanActionCard` 包含 `id`、`correlationId`、`kind`、`status`、`payload`、`answerSchema` 和 `idempotencyKey`。`expiresAt` 约束卡片有效期，`claimExpiresAt` 约束本次领取。

## 5. 行为

1. 卡片由 `open` 进入 `claimed`。默认领取期限为 15 分钟，未回答卡片默认有效 7 天。`MAO_HUMAN_ACTION_CARD_TTL_S=0` 关闭自动过期。
2. 按类别校验回答。`secret_request` 要求非空值，供卡片记录的结果只含 `state: available` 和 `request_id`。凭据使用专用存储路径。
3. 回答 `foreman_question` 时复核来源、范围和期限，在同一事务中回答卡片、向原轮次附加答复、按需记录决策并写事件。相同领取凭据重放已回答问题时不再派发。
4. 被取消的厂长轮次不再接受提问卡和关联能力卡的旧领取凭据。重新提交后使用新轮次的卡片。能力办理事务在应用镜像、调整权限或记录策略申请前核实有效领取权、原工位尝试与等待。
5. 两个控制面的厂长失败重试均核对当前失败轮次、卡片归属及领取有效期。轮次重新排队、卡片答复、事件与管理回执一起提交，提交后才通知执行器。同一领取凭据重复提交相同处理决定只产生一次重试。若同一轮次再次失败，旧卡片不能重新派发新一次失败。
6. 项目凭据的首次提交和卡片答复共用管理命令。锁定申请后核对原项目、状态、保险箱引用和领取代次，拒绝覆盖其他活动申请共用的槽。结构校验通过后才写入保险箱，回读匹配后再次核验领取。验证记录、申请激活、相关等待工位的状态、卡片答复、事件与命令回执在同一事务提交，提交后通知执行器。
7. 同一领取凭据的相同答复只读取已提交卡片。直接提交先成功时，后续卡片只能确认相同内容。不同值、缺少可验证的历史记录或失效领取返回 409。管理账本、卡片及事件均不保存凭据明文。

## 6. 错误

错误结构触发 `HUMAN_ACTION_ANSWER_INVALID`，缺少必要密钥触发 `HUMAN_ACTION_SECRET_REQUIRED`。原轮次在提交时变化则以 `FOREMAN_QUESTION_INBOX_CHANGED` 回滚。

## 7. 验收测试

- 验收：`backend/tests/secret-validator.test.ts#failed Foreman retry cards require a live claim and commit one requeue, answer and receipt together on both routes`
- 验收：`backend/tests/secret-validator.test.ts#project credential submissions serialize card and direct writes and reject stale claims on both routes`
- 验收：`backend/tests/api.test.ts#commits resource availability, event and work resumption together after the vault write`

- 验收：`backend/tests/foreman-cancelled.test.ts#cancelling a Foreman wait revokes old claims and retries the same question or permission in a new inbox`
- 验收：`backend/tests/foreman.test.ts#sync and async Foreman structured questions pause and resume the original inbox`
- 验收：`backend/tests/business-secret-governance.test.ts#sanitizes secret request metadata and audit details at the storage boundary`

验证同步与异步提问都能回到原轮次，并核查凭据申请和审计信息已脱敏。

## 8. 错误示范与正确示范

错误做法是用对话消息编号新建一轮来转交答案。正确做法是核验卡片绑定的原轮次和有效领取权后再追加答复。

## 9. 风险与注意事项

业务包和连接器仍使用首次申请的固定保险箱引用。首次写入及回读期间会持有数据库锁。保险箱写入不随 SQL 回滚，故障后须重新读取申请状态。仍为待配置的值不能激活工位，提交结果不明时禁止盲删固定引用，以免删除后来生效的凭据。

`answered` 表示已收件。是否验证、应用、拒绝、取消或过期取决于具体类别，调用方应读取最终状态。
