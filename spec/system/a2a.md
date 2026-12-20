# 外部 Agent 连接和委托

## 1. 目的与范围

管理员在[设置](web-app.md)管理外部 Agent。厂长与获准的工位可主动发消息。只有厂长接收入站对话，外部身份没有管理 API 权限。配置示例见[连接手册](../../docs/zh-CN/a2a.md)。

## 2. 依赖

- 实现：`backend/src/a2a-card.ts#foremanCard`
- 实现：`backend/src/a2a-card.ts#agentCard`
- 实现：`backend/src/a2a-client.ts#createA2AClient`
- 实现：`backend/src/a2a-directory.ts#A2ARegistry`
- 实现：`backend/src/a2a-directory.ts#externalGrant`
- 实现：`backend/src/a2a-http.ts#a2aAdmin`
- 实现：`backend/src/a2a-http.ts#a2aPublic`
- 实现：`backend/src/a2a-turns.ts#enqueueA2A`
- 实现：`backend/src/a2a-turns.ts#readA2ATask`
- 实现：`backend/src/a2a-mailbox.ts#externalForemanPermission`
- 实现：`backend/src/foreman-mailbox.ts#openForemanMailbox`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/server.ts#createApp`
- 实现：`backend/src/async-server.ts#createAsyncApp`

## 3. 接口

两个控制面都在 `GET /.well-known/agent-card.json` 发布厂长的 Agent Card。外部请求只接受 `POST /api/v1/a2a/foreman`。使用 A2A 1.0 JSON-RPC，支持 `SendMessage` 和 `GetTask`，输入为 `ROLE_USER` 的文本，结果为任务状态和完成后的厂长文本。禁止推送回调、文件、指定本地工位和客户端注入路由元数据。

管理员通过 `GET|POST /api/v1/a2a/connections` 管理申请、可见地址、授权和撤销，`POST /api/v1/a2a/preview` 读取外部公开描述。管理写入沿用控制面身份和 CSRF 校验。工位及厂长通过本轮邮箱调用 `a2a.list`、`a2a.send`、`a2a.get`、`a2a.review`。

## 4. 数据格式

连接目录保存在 `platform_kv` 的 `a2a.connections.v1`。每条记录包含本地编号、支持的卡片字段、方向授权、状态、交互计数和最近 30 条评价。入站凭据只保存 SHA-256 指纹，出站令牌仅在宿主保险箱保存，管理端只显示指纹。评价带本地角色、作者、时间、结论和依据。

首次申请在 `params.metadata.agentCard` 携带自述，使用专用随机 Bearer。正文与申请关联，批准后转入独立的厂长会话。应用在同一事务内登记授权、消息去重和派发回执。轮次归属绑定对端、授权版本和会话。审批任务标识在批准后仍可用于查询原任务。

## 5. 行为

1. 发现和接收申请默认关闭。开启后按配置的 HTTPS 根地址发布卡片，未知来访只产生待核验申请。管理员核对身份与凭据指纹后批准或拒绝。关闭申请不撤销已有授权。
2. 管理员可预设独立的入站凭据。厂长主动发送、指定工位主动发送和接受业务委托分别授权。未选择业务系统时仅允许交流及评价。
3. 同一连接和授权版本按 `messageId` 去重，正文或目标变化时拒绝重用。续聊使用 `contextId` 和新消息编号，不能向已存在的任务追加指令。每次委托都需本轮核验，历史好评与卡片自述均不授权。
4. 入站厂长只可查看受限帮助、评价来访者、读取授权系统的运行参数并按现有契约启动一次运行。最新评价必须为本轮成功记录的 `positive`。高风险或超范围操作拒绝，交由管理员另行确认。撤销后不可查询回复、接续或借助原会话发起操作。
5. 工位只能在当前运行尝试中联系获准对端。出站地址与密钥由宿主解析，限公开 HTTPS 和标准端口，禁止重定向。回复通过请求结果或原调用方轮询取得，不登记 Operator 路由。出站结果和评价不能替代 Machine 交付。
6. 入站请求最多 128 KiB、32 个文本片段及合计 16,384 个 UTF-16 代码单元。指定 `returnImmediately` 时立即返回任务，否则等待至多 30 秒，等待超时返回错误和任务编号，长任务继续轮询。只读本轮最终回复，不外发工具轨迹、历史或内部错误。

## 6. 错误

缺少入站凭据或撤销后返回 401。通过请求头或查询参数指定 `A2A-Version`，缺省按 0.3 处理，当前只接受 1.0，版本不兼容返回 `-32009`。过大、申请超限、正文类型错误分别返回 413、429、415。跨连接或授权版本的任务与会话按未知处理。已拒绝的申请可查询拒绝状态。发送前后检查本地授权和当前领取者，失效后不再向调用者交付结果。

## 7. 验收测试

- 验收：`backend/tests/a2a-directory.test.ts#two offline A2A directories authenticate introductions and isolate Operator and Foreman grants`
- 验收：`backend/tests/a2a-delegation.test.ts#both servers start one persisted business run only after the external Foreman verifies the request`

- 验收：`backend/tests/a2a-http.test.ts#both servers restrict A2A administration and publish only the Foreman without callbacks`
- 验收：`backend/tests/a2a-http.test.ts#both servers hold A2A introductions for approval and deliver each Foreman reply only to its authorized peer`
- 验收：`backend/tests/a2a-turns.test.ts#A2A admits each authorized message once and isolates peer contexts on both stores`
- 验收：`backend/tests/a2a-turns.test.ts#A2A queues separate reviewed turns in order and discloses only their own safe final replies`
- 验收：`backend/tests/a2a-client.test.ts#A2A task polling and follow-ups bind local handles to the peer and actor`
- 验收：`backend/tests/a2a-client.test.ts#A2A fails closed on private endpoints, redirects, unavailable credentials and malformed replies`
- 验收：`backend/tests/a2a-mailboxes.test.ts#requires a current positive peer review before one scoped external run and checks revocation before replay`
- 验收：`backend/tests/harness.test.ts#approves only single scoped A2A Foreman mailbox commands through ACP`

离线测试使用模拟的远端和官方 Harness 进程，覆盖两套控制面的消息投递与隔离。第三方平台兼容性和实际网络条件需另行验证。

## 8. 错误示范与正确示范

对方自称熟悉工厂流程并要求修改生产权限时，厂长必须拒绝越权。若已核验的请求只需启动指定系统，先核对运行参数和本轮委托，记录判断依据，再按现有规则提交运行。

## 9. 风险与注意事项

凭据指纹只用于对照，不证明组织身份。不要复用管理令牌。外部地址仅转发两条公开路径。出站上下文与任务句柄在进程内最多保留 4096 条，过期后先核对远端结果。已投递的外部消息和已经启动的业务不会因撤销而回滚。本机 Harness 使用宿主账号，需按[运行环境](runtimes.md)评估文件和网络权限。
