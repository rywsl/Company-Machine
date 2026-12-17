# 业务 Webhook 与 Registry 出网

## 1. 目的与范围

业务侧按订阅投递已提交事件。Registry 工位出网另行编译网络策略。两者的凭据、授权与生命周期独立。入站请求见[入站规范](ingress.md)。

## 2. 依赖

- 实现：`backend/src/delivery-webhooks.ts#DELIVERY_EVENT_TYPES`
- 实现：`backend/src/delivery-webhooks.ts#DeliveryWebhookManager`
- 实现：`backend/src/db.ts#onDeliveryTransition`
- 实现：`backend/src/delivery-webhooks.ts#AsyncDeliveryWebhookManager`
- 实现：`backend/src/delivery-webhooks.ts#receiptFields`
- 实现：`backend/src/web-windows.ts#deliveryWindowQuery`
- 实现：`backend/src/legacy/egress.ts#compileEgress`
- 实现：`backend/src/legacy/egress-forwarder.ts#startEgressForwarder`

## 3. 接口

业务 API 使用 `/api/v1`，异步模式也提供 `/api/async`。按以下相对路径操作。

- `GET|POST /business-systems/{id}/delivery-webhooks` 列表或登记，`PATCH|DELETE /delivery-webhooks/{id}` 修改或删除。仅保存 `secret_ref`，发送时向 SecretProvider 取值。
- `GET /deliveries/{id}` 查询投递，`POST /deliveries/{id}/retry` 或 `/cancel` 控制单次投递。
- 默认模式中，管理员或拥有该业务系统权限的厂长能改订阅，获该系统授权的 Operator 也能控制单次投递。已有记录按持久化订阅归属检查。只有项目权限或只读权限不足以写入。PATCH 只改提供的字段，类型错误整次拒绝。
- 异步模式下，管理员或获授权的 Operator 可管理订阅及单次投递。仅有项目范围时，订阅必须显式属于可访问的项目。修改或取消前按持久化订阅核对归属。

## 4. 数据格式

`event_types` 来自 `DELIVERY_EVENT_TYPES`，覆盖运行、产物、物料、转换、投递结果、改进、人工动作、厂长失败及宪法事件。投递到 HTTP(S) 地址的 `mao.delivery-event/1` 含 `event_id`、`delivery_id`、`event_type`、时间、业务系统、可用的项目与运行标识、状态和引用。请求头包括 `x-mao-event-id`、`x-mao-timestamp`。HMAC 使用 `x-mao-signature: sha256=<hex>`，签署时间戳、点号和原始 JSON 字节。也支持 Bearer。

`delivery.completed` 和 `delivery.failed` 表示原投递终态。回执有独立的投递和事件 ID，并用 `source_delivery_id`、`source_event_id`、`source_event_type` 指向原始投递。状态为 `delivered` 或 `failed`。不复制原响应、秘密或业务正文。

## 5. 行为

1. 同步运行创建、启动及终态事件与投递记录随事务提交，提交后通知和发送。单工位结束不会提前产生整条运行结果。失败后重试可形成新的终态事件。业务包验收运行不外发。
2. 异步按持久事件游标和订阅创建水位扫描。入队失败时保留游标，以订阅和事件的唯一组合去重。已由同步事务登记的运行事件不重复登记。
3. 按当次工位尝试、产物 ID 与生产项目消除同名歧义。先按项目过滤，再去重并限制每类引用最多 100 条。异步重放使用已提交的输出归属，跨项目调用的产物仍归生产项目，来源只保留可确认属于当前项目的引用。
4. 发送前原子领取到期且仍启用的记录，领取者在租约内结算。缺失密钥也消耗尝试。失败按指数退避，达到 `max_attempts` 后停止自动重试。重启遵守已存的到期时间与租约。记录响应码和截断脱敏摘要。
5. 仅原业务事件的成功或最终失败可以触发回执。结算时持久化直接来源类型和项目，回执自身的结算仍写审计事件，禁止再次产生回执。跨订阅、失败、重试和重启重放使用同一规则。
6. Registry 的 `none` 隔离网络。`egress` 按工位许可编译 `providers`、`web_read`、`publish`、`ingress` 分级规则。受管转发器检查授权、目标和方法。无法判别方法的 HTTPS 隧道不能绕过方法限制，受监控请求也不能借隧道规避检查。

7. 默认同步模式只在[厂长运行环境的阻塞状态变化](agents.md)时触发对应的 `foreman.failed`。从原轮次的持久消息核实业务系统，并检查关联项目、运行和工位是否一致。全局消息、无法核实或归属冲突的消息不外发。系统订阅接收该系统的通知，项目订阅只接收本项目通知。阻塞通知只携带标准投递字段与 `blocked_environment` 状态，不复制对话或运行环境错误详情。
8. 阻塞状态、事件及匹配订阅的投递记录在同一事务中提交。投递记录写入失败时整批回滚。只有提交后才向订阅方发送 HTTP 请求。提交后尚未发送就退出时，重启从已有的投递队列恢复，不再生成新的阻塞事件。

9. 最近投递记录由数据库按订阅所属业务系统和授权项目过滤，按创建时间和标识倒序读取，默认最多 100 条。界面显示其中最新 8 条。投递领取队列沿用原有顺序。

## 6. 错误

默认模式缺少范围权限返回 403。取消排队投递后不得发送，取消在途投递会尝试中止本地请求，迟到结果不得覆盖取消。手动重试不能重新激活已取消或成功的投递。停用订阅后不为新事件入队。

## 7. 验收测试

- 验收：`backend/tests/delivery-webhooks.test.ts#both delivery panels limit the latest visible history without reordering the dispatch queue`

- 验收：`backend/tests/delivery-webhooks.test.ts#both delivery managers forward the first outcome only and preserve its project and cause`
- 验收：`backend/tests/delivery-webhooks.test.ts#Foreman runtime blocks notify only verified subscriptions once per state change`
- 验收：`backend/tests/delivery-webhooks.test.ts#Foreman block and deliveries roll back together and survive restart before notification`
- 验收：`backend/tests/delivery-webhooks.test.ts#full missing and throwing credential lookups consume the retry budget across restart`
- 验收：`backend/tests/delivery-webhooks.test.ts#full terminal events survive restart, roll back with the run and respect project outputs`
- 验收：`backend/tests/delivery-webhooks.test.ts#async delivery separates same-name outputs before limiting each project's references`
- 验收：`backend/tests/delivery-webhooks.test.ts#async replay after retry keeps the failed attempt's output owners, including a called Machine`
- 验收：`backend/tests/security-boundary.test.ts#local ingress and Webhook writes require the owning system and the appropriate role`
- 验收：`backend/tests/async-security.test.ts#project-only async principals cannot cross system resources`
- 验收：`backend/tests/legacy-egress-forwarder.test.ts#rejects a CONNECT if the HTTPS method is opaque or a monitor must authorize it`

## 8. 错误示范与正确示范

若 A 项目有 100 条输出，B 项目有第 101 条，先截断会漏掉 B 的结果。应对 B 订阅先选出 B 的产物和来源，再施加数量上限。

## 9. 风险与注意事项

接收成功与本地结算之间可能中断。接收方按订阅和 `x-mao-event-id` 去重。取消无法撤回对方已接收的数据。
