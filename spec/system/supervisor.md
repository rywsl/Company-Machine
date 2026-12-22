# 服务启动与持久工作恢复

## 1. 目的与范围

服务在启动和运行期间重新检查持久工作。同步与异步后端分别调用本地恢复入口，协调器负责实际领取和派发。

## 2. 依赖

- 实现：`backend/src/unit-recovery.ts#trackUnitCall`
- 实现：`backend/src/operator-perception.ts#invokePerception`
- 实现：`backend/src/perception-wake.ts#hasWaitingPerception`
- 实现：`backend/src/unit-recovery.ts#unitRecoveryHold`
- 实现：`backend/src/db.ts#holdInterruptedUnit`
- 实现：`backend/src/async-db.ts#recoverStaleUnitRuns`
- 实现：`backend/src/unit-recovery-admin.ts#pendingUnitRecovery`
- 实现：`backend/src/unit-recovery-admin.ts#recoveryReceipts`
- 实现：`backend/src/unit-recovery-admin.ts#resolveUnitRecovery`
- 实现：`backend/src/db.ts#resumeResourceRuns`
- 实现：`backend/src/server.ts#createApp`
- 实现：`backend/src/async-server.ts#createAsyncApp`
- 实现：`backend/src/async-server.ts#startAsyncServer`
- 实现：`backend/src/business-resource-grants.ts#recoverBusinessResourceWaits`

## 3. 接口

应用暴露 `recoverQueuedWork()`。同步入口发起后台工作，异步入口返回可等待的恢复任务，同轮并发调用复用正在执行的任务。

## 4. 数据格式

恢复依据包括厂长队列与领取时间、工位状态和领取者、固定镜像及来源、项目资源请求和已提交的动作回执。运行标识与工位运行标识共同限定恢复目标。

## 5. 行为

1. 清理已失效的领取，恢复计划审批和已应用的厂长动作，复查网络等待、定时任务与人工待办。
2. 检查配置和运行环境。未就绪的厂长或 Operator 保持排队，缺席厂长可按宽限期生成人工卡片。暂停的评审不得自动开始执行。
3. 对项目资源逐项核对授权和可用状态。同步入口兼容历史资源等待保留的旧错误文本，不能用已就绪的凭据解除厂长、能力或运行环境等待。业务暂停期间只记录办理结果，继续后才派发。恢复源码 Machine 与内核 Machine 时沿用现存运行身份。
4. 停止期间保留尚未领取的工作，供下次服务启动继续。
5. 新发起的 Machine、浏览器调用和 MCU 执行或对账请求在执行前关联工位运行、尝试和调用摘要。MCU 以 `mcu:` 加邮箱请求编号登记 `native` 调用，工位尝试不匹配时拒绝继续。恢复时检查当前尝试的关联、正式回执、主机绑定和已登录浏览器资源。外部结果不明优先于主机绑定。旧领取被隔离，工位进入 `waiting_resources`，错误为 `UNIT_RESULT_UNKNOWN` 或 `UNIT_HOST_BOUND`。未解决的核对记录阻止整批重试。新凭据到位不能解除核对。原属主机不可用时不得擅自替换账号。
6. 同步 Operator 启动时仅在原进程已退出、没有先行的恢复核查阻断且仍属原尝试时，通过 `hasWaitingPerception` 探测持久等待。重新领取后复查来源代次、权限和会话标识。新租约不继承旧计划。
7. 管理员通过 `GET /api/v1/recovery` 查询待核对记录，在 `POST /api/v1/recovery/{unitRunId}/claim` 独占领取 60 秒，通过同路径下的 `resolve` 提交依据。将核对证据写入 CAS 并读回校验，在管理事务中检查权威代次、运行、尝试、认领令牌和当前状态。只有确认未生效或确认重新绑定，并且管理员明确要求重新排队时才释放。已确认生效的记录保持隔离，不能重放或凭此伪造生产回执。
8. 解除隔离前锁定当前尝试关联的执行任务和浏览器提交记录。任务尚未停止或保留独占资源时禁止重排。已登记的浏览器提交必须先核对为未生效，已生效时禁止用相反结论释放。对存在暂存结果、迟到回执或网页 Machine 未决步骤的尝试，首次核对把分配身份、结果摘要或网页状态摘要写入证据，保持隔离。重新领取后只有证据与当前观察完全一致才允许显式重排。新回执会使旧结论失效。没有真实占用、回执和未决步骤的旧任务沿用单次核对流程。

## 6. 错误

不得接管仍由活跃进程持有的工作。同步内核 Machine 缺少已持久化的底层运行标识时报告 `CONTROL_PLANE_RESTART`，不能盲目重复创建。

## 7. 验收测试

- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on SQLite`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on async SQLite`
- 验收：`backend/tests/operator-perception.test.ts#Operator restart restores a durable watch with a fresh lease before resuming the bound session`
- 验收：`backend/tests/operator-recovery.test.ts#stale UnitRuns fence pending calls until an administrator records evidence and explicitly releases them`
- 验收：`backend/tests/operator-recovery.test.ts#recovery requires stopped allocations, current Machine receipts and settled browser effects before requeue`
- 验收：`backend/tests/server-recovery.test.ts#serving resumes queued work from SQLite without replaying unresolved work`
- 验收：`backend/tests/server-recovery.test.ts#recovers only authorized resource waiters with fully available project requests`
- 验收：`backend/tests/operator-recovery.test.ts#startup settles only Operator claims whose local owner has exited`
- 验收：`backend/tests/async-coordinators.test.ts#an async script Operator runs the pinned source after recovery and the current source after explicit retry`

检查重启后队列推进、资源不足时继续等待、活跃领取不被抢占，并区分恢复使用的固定源码与显式重试采用的当前源码。

## 8. 错误示范与正确示范

错误做法是重启后把全部运行改为排队。正确做法是保留已完成的工位，只派发状态和资源都满足恢复条件的工作。

## 9. 风险与注意事项

恢复入口返回不代表后台工作已经结束。验收应读取运行终态与产物，不能只检查服务健康状态。
