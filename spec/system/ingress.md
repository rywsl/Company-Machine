# 业务入站路由与请求恢复

## 1. 目的与范围

外部系统把输入提交为业务物料，由控制面派发运行。入口确认接收和登记，生产结果由运行状态及[出站通知](egress.md)提供。

## 2. 依赖

- 实现：`backend/src/ingress.ts#IngressService`
- 实现：`backend/src/ingress.ts#AsyncIngressService`
- 实现：`backend/src/db.ts#IngressRoute`
- 实现：`backend/src/db.ts#IngressRequest`
- 实现：`backend/src/async-db.ts#lookupIngressIdentity`
- 实现：`backend/src/ingress-policy.ts#ingressIdentity`
- 实现：`backend/src/db.ts#countRecentIngress`

## 3. 接口

默认前缀为 `/api/v1`。异步另提供 `/api/async`。

- `POST|GET /business-systems/{id}/ingress` 创建或列出路由，`GET /business-systems/{id}/ingress/requests` 查询请求。默认模式另支持 `PATCH /ingress/routes/{id}`。
- `POST /in/{route}` 面向外部发送方，由路由凭据认证。`GET /ingress/{request_id}` 查询状态，在其后追加 `/retry` 或 `/cancel` 以 POST 控制。
- 默认模式创建及修改路由、取消或重试限管理员或具备所属业务系统授权的厂长。创建检查目标系统，后续按已存路由或请求判断。只有项目授权时不可控制整个系统。
- 异步模式允许管理员或获授权的 Operator 创建其可访问项目的路由，并控制项目内请求。重试、取消已关联运行的请求还要求完整业务系统范围。

## 4. 数据格式

`project_id` 必须属于目标系统。配置 `route`、`secret_ref`、`auth_kind`、`body_limit`、`rate_limit` 和重放窗口。发送方给出 `Content-Length`，Bearer 使用授权头，HMAC-SHA256 可签原始正文，带时间和随机值时还接受 `timestamp.nonce.` 拼接原始字节。`x-mao-timestamp` 校验窗口，`x-mao-nonce` 或 `x-event-id` 用于重放检查，`idempotency-key` 或外部事件 ID 用于幂等。

首次接受返回 202，包含 `request_id`、`material_ref`、可选 `run_id` 和 `status_url`。成功重复返回 200，`duplicate` 为真。同步保留实际处理状态，异步响应以 `duplicate` 标示重复。

## 5. 行为

1. 按路由区分外部事件和幂等键，关联运行沿用相同范围。认证、长度和速率限制通过后登记。JSON 正文保存在物料 `metadata.payload`。二进制写入 BlobProvider，按 `cas://sha256:...` 登记文件授权。
2. 同步先写文件，再在事务中登记随机值、请求、物料、授权、运行与事件。提交后通知和派发。`material.created` 在持久与实时通道仅传递归属、请求与物料标识、类型、状态、摘要及引用。存储失败可原样重发。
3. 同步按关联运行查询进度。取消实际运行并等待执行器收尾，重试复用原输入与工位，仅限有可执行工位的失败或已取消运行。
4. 异步用 AsyncBusinessStore 登记请求身份、目标绑定、物料与授权。创建运行和关联请求在同一事务中完成。启动和周期恢复会补派已登记但未关联的物料。取消与入队按请求记录协调。
5. 异步 Registry 目标通过 `target_line` 与 `input_port` 选择。仅一个未绑定端口时可省略端口名。固定 epoch、产线和输入映射，重试复用原绑定。此类 JSON 同时授权 CAS 中的原始字节。

两种控制面都先核对已有请求的身份和正文摘要，登记时在同一写事务内再核对一次。按路由统计最近 60 秒持久化的新请求，包括已登记的无效 JSON。重复或冲突请求、限流拒绝及存储回滚不占新名额。服务重启保留窗口。历史导入回执若没有正文摘要，只能按原身份识别。

## 6. 错误

认证或时间窗口失败返回 401，控制权限不足返回 403，超限返回 413 或 429。身份冲突、重放冲突以及正文与原摘要不一致返回 409。同步缺少可重放输入、仍在收尾或无法重试时也返回 409 并保持原记录。无效 JSON 原样重发保持原请求 ID 和 422。

## 7. 验收测试

- 验收：`backend/tests/ingress.test.ts#ingress rate limits survive concurrent publication and restart without charging identical retries`
- 验收：`backend/tests/ingress.test.ts#async ingress compares the body digest both before upload and under the route lock`

- 验收：`backend/tests/ingress.test.ts#local ingress keeps JSON in the material and out of persisted and live event data`
- 验收：`backend/tests/ingress.test.ts#local ingress scopes run and event identity to the route and preserves actual status on duplicate`
- 验收：`backend/tests/ingress.test.ts#local ingress retries a failed blob or SQL publication without consuming the nonce or emitting partial results`
- 验收：`backend/tests/ingress.test.ts#local ingress cancellation stops the linked run and retries only an executable input`
- 验收：`backend/tests/ingress.test.ts#async ingress retries the frozen Registry binding and grants the original JSON bytes`
- 验收：`backend/tests/ingress.test.ts#async ingress accepts an identical resend after blob publication fails`
- 验收：`backend/tests/security-boundary.test.ts#local ingress and Webhook writes require the owning system and the appropriate role`
- 验收：`backend/tests/async-security.test.ts#project-only async principals cannot cross system resources`

## 8. 错误示范与正确示范

错误示范是将完整物料对象交给事件总线。正确做法是按字段清单发布 `material.created`，有权限的读取者再按物料引用获取内容。

## 9. 风险与注意事项

签名所用的字节必须与发送字节一致。重试保留原身份和原正文。业务请求的状态、运行状态与 Webhook 投递状态分别查询。
