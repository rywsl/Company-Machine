# Operator 信号与厂长处置

## 1. 目的与范围

Operator 将权限、资源、故障和执行结果报告给厂长。信号进入持久对话，需要动作时才唤醒厂长。是否需要真人补充材料由对应的处理流程决定。

## 2. 依赖

- 实现：`backend/src/models.ts#OperatorSignal`
- 实现：`backend/src/db.ts#enqueueOperatorSignal`
- 实现：`backend/src/operator-permission-feedback.ts#readOperatorPermissionFeedback`
- 实现：`backend/src/foreman-mailbox.ts#foremanQuestionFromSignal`
- 实现：`backend/src/human-action-cards.ts#validateHumanActionAnswer`

## 3. 接口

官方 Harness 可发送 `mao.operator_signal`，脚本与 Harness 共用 `operator.signal` 邮箱。厂长用 `factory.resources` 查询资源，通过 `business.resource.resolve`、`business.resource.bind` 和 `business.resource.revoke` 处理绑定。权限处置使用 `business.permission.grant` 或 `business.permission.respond`。

## 4. 数据格式

- 信号关联 `businessSystemId`、可选 `projectId`、`runId`、`unitRunId` 和 `unitId`，携带 `summary`、`refs`、`source`、`requiresAction`、`dedupeKey`，可附 `detail`、`requiredResource` 和 `requestedAction`。
- `kind` 支持 `permission_request`、`secret_request`、`resource_request`、`blocked`、`failed`、`artifact_produced`、`completed`、`question`。`severity` 支持 `info`、`warning`、`blocking`、`error`。
- `permissionRequest` 描述身份、Linux 能力、挂载、源码写权限、MCP、服务和网络。厂长向真人发出的 `question` 需含非空 `options[{value,label}]`，默认允许自定义回答，`allow_custom=false` 时只能选择预置值。回答去除首尾空白后最长 4000 字符。

## 5. 行为

1. 按 `dedupeKey` 复用已存在的信号、消息和厂长轮次。`requiresAction=true` 时创建对应动作并排队，纯信息信号仅保留对话与已结束的轮次。
2. 信号可从 `queued` 进入 `acknowledged`，按处置进入 `resolved`、`denied`、`expired` 或 `cancelled`。厂长只有文字回复或执行了无关操作时，不能据此解除资源或权限等待。
3. `mao.secret_request` 按工位收集去重后的名称。资源绑定保存资源标识和用途，执行时从专用存储读取密钥。厂长选择 `request_human` 时创建人工待办，所需项目资源全部就绪后才恢复。
4. 批准时在同一事务内应用授权、修订、运行时控制与等待恢复。退回或拒绝时按 `systemId`、`runId`、`unitRunId`、`signalId` 指向原申请，提供 `decision=revise|denied`、`reason` 和 `nextStep`。工位再次执行时读取 `permissionFeedback`。

## 6. 错误

只有 `permission_request` 可附结构化授权请求。缺少固定镜像时授权预检可报 `SANDBOX_GRANT_UNSUPPORTED`。问题选项无效或回答超长时拒绝提交。

## 7. 验收测试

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
