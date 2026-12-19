# 管理命令、修订与执行权威

## 1. 目的与范围

同一管理中心共享业务意图、资源版本、外部动作和执行权威。主机是执行位置，厂长会话是操作上下文。

## 2. 依赖

- 实现：`backend/src/management-command.ts#CommandLedger`
- 实现：`backend/src/management-command.ts#lockResources`
- 实现：`tools/management-inventory.ts#managementInventory`

## 3. 接口

命令包含范围、请求标识、业务意图、操作和规范化输入。身份来自受信入口。写入和结果重放都需要授权。

## 4. 数据格式

`management_commands` 绑定请求摘要和意图，`management_intents` 记录规范化输入摘要、决定依据和结果。副作用只在账本记录操作、目标、请求摘要和回执引用，凭据留在保险箱。

## 5. 行为

同一请求和意图在一笔事务内登记。命令变更、回执及待执行动作共同提交。重试不因节点或会话变化而重新执行。按稳定次序协调受影响资源。管理代次采用随机实例标识和递增代次，维护冻结时将已发出尚未确认的操作标记为待核对。切换要求可信维护流程证明旧写端隔离及事务连续，旧进程必须重新加入。

## 6. 错误

同键异参拒绝。动作超期后不能直接重领。只有外部证据可以结算待核对的动作。数据库回退后须重建管理代次。

## 7. 验收测试

- 验收：`backend/tests/management-core.test.ts#management intent executes once for 1000 requests and rejects identity reuse or revoked access`
- 验收：`backend/tests/management-core.test.ts#effect and command commit together and uncertain delivery cannot be blindly reclaimed`
- 验收：`backend/tests/management-core.test.ts#three control instances refuse stale authority after a failover or lost dispatch acknowledgement`

## 8. 错误示范与正确示范

外部投递丢失响应后应核对原投递结果。不要创建新意图重发。升级前使用[维护盘点](../../docs/zh-CN/management-plane.md)核对源库和仓库。

## 9. 风险与注意事项

SQLite 多连接验收只验证应用写入边界。真实高可用环境必须单独核验旧数据库主节点的隔离及事务持久性。
