# 厂长工作队列与 Harness 会话

## 1. 目的与范围

一条厂长工作消息对应一次可恢复的处理轮次。协调器负责调度和会话续接，推理由配置的 Harness 完成。人工待办另见 [inbox.md](inbox.md)。

## 2. 依赖

- 实现：`backend/src/foreman.ts#ForemanCoordinator`
- 实现：`backend/src/async-coordinators.ts#AsyncForemanCoordinator`
- 实现：`backend/src/db.ts#claimForemanMessage`
- 实现：`backend/src/db.ts#touchForemanClaim`
- 实现：`backend/src/db.ts#recordForemanRuntimeBlock`

## 3. 接口

协调器从持久队列领取任务，按轮次标识暂停、继续或取消。调用方读取轮次状态和计时信息，不能凭消息编号代替工作者的领取凭据。

## 4. 数据格式

`foreman_outbox.id` 是轮次标识，`message_id` 关联对话，`queue_seq` 决定队列顺序。`claim_token` 标识本次领取。会话恢复还需要匹配的作用域、配置和官方 `sessionId`。

默认同步模式把环境阻塞统计保存在轮次的 `runtime_block` 字段。对外的 `runtimeBlock` 包含本轮累计阻塞检查次数 `count`、首次时间 `firstAt`、最近时间 `lastAt` 和最近的执行模式 `executionMode`。统计从升级后第一次阻塞开始，保留原有审计记录。

## 5. 行为

1. 入队后保持 `queued`。缺少厂长配置或可信环境尚未就绪时保留工作，配置就绪后重新派发。
2. 领取成功后进入 `claimed`。对同一官方会话串行执行，接收增量回复，提交终态后推进队列。
3. 重启后恢复失效领取，继续使用轮次固定的配置。存在官方游标时按原作用域续接。没有官方游标时可回放已提交的历史。同步协调器按当前领取凭据在收到 Harness 事件时和安静等待期间续期。超时检查使用最近续期的 `claimed_at`。仅心跳续期保留 `last_event_at`，轮次总用时仍从 `started_at` 算起。旧工作者不能给新领取续期。
4. `paused` 等待恢复。取消排队轮次或打断本地持有的轮次时保留此前已提交的回复。
5. 默认同步模式首次遇到环境阻塞、原因或执行模式改变、离开阻塞状态后再次受阻时，原子记录状态与 `foreman.runtime.blocked`，提交后通知监听者。相同阻塞持续期间仍重试，只更新累计次数和最近时间，跨重启继续去重。已领取或已取消的轮次忽略迟到的阻塞结果。通知归属见[交付订阅](egress.md)。

## 6. 错误

持有旧凭据的工作者不得提交结果。另一进程仍持有领取权时，取消请求报告冲突。官方游标被拒绝时显式报告恢复失败，禁止静默改开会话。

## 7. 验收测试

- 验收：`backend/tests/foreman.test.ts#fences a stale Foreman claim after a replacement worker takes over`
- 验收：`backend/tests/foreman.test.ts#durable recovery leaves a long running Foreman session with recent replies in place`
- 验收：`backend/tests/foreman.test.ts#long Foreman turns keep the current claim across activity and quiet tools until the worker stops renewing`
- 验收：`backend/tests/foreman.test.ts#requeues stale Foreman claims during durable work recovery`
- 验收：`backend/tests/async-coordinators.test.ts#a recovered Foreman turn keeps its pinned profile and fences a competing scope claim`
- 验收：`backend/tests/foreman.test.ts#surfaces a rejected official resume cursor without an automatic fallback`
- 验收：`backend/tests/foreman.test.ts#coalesces repeated Foreman runtime blocks across restart and retries the original turn once`

分别验证旧工作者迟到、同范围竞争和 Harness 拒绝续接，检查领取权、原配置和失败结果。

## 8. 错误示范与正确示范

错误做法是把启动进程时拼出的本地编号持久化为官方游标。正确做法是仅保存 Harness 确认的会话标识。

## 9. 风险与注意事项

队列完成只说明该轮已结算。业务变更是否生效还要查操作回执和业务状态。
