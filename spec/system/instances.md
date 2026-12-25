# Machine 实例租借与复用

## 1. 目的与范围

Registry Runner 通过实例管理器复用工位沙箱。一次性、池化和常驻三种模式的启动、归还及恢复条件不同。实例记录只代表运行资源，产物仍需通过 Gate。

## 2. 依赖

- 实现：`backend/src/legacy/instances.ts#instanceConfig`
- 实现：`backend/src/legacy/instances.ts#Instances`
- 实现：`backend/src/legacy/async-instances.ts#AsyncInstanceStorage`

- 实现：`backend/src/legacy/instance-authority.ts#residentWrite`
- 实现：`backend/runtime/local-supervision.ts#LocalSupervisor`

- 实现：`backend/src/machine-lifecycle.ts#compileResidentPolicy`

## 3. 接口

`instanceConfig(machine)` 解析配置。`reconcile` 按快照调整实例，`acquire` 返回绑定 Job 的租借，`stageIn/stageOut` 在尝试目录与实例间交接文件，`release` 归还。`recover` 恢复持久化记录，`emit` 将 Source 产出交给 Runner。

## 4. 数据格式

- `runtime.instance` 缺省为 `once`，`per_job` 归一为 `once`。`pooled` 要求 `reset` 命令，`pool_size` 为正安全整数，缺省 1。`resident` 禁止配置重置命令，允许配置重启策略和 `emit_per_min`。
- 记录含实例 ID、工位、模式、摘要、沙箱、当前 Job、服务次数、失败次数与时间。状态包括 `starting、ready、busy、failed、crashed、stopping、reconciling、stopped`。

## 5. 行为

1. 一次性工位由 Runner 单独启动。复用时只分配可用实例，租借期间隔离各作业的输入、输出、控制及工作目录。
2. 池化实例归还时执行重置，失败实例不能立即复用。恢复时须先核对资源归属。没有归属证明的旧实例进入 reconciling。常驻实例保留未解的作业占用，禁止自动清空占用。
3. 实例主动提交限 Source 的单值端口。核对实例归属与输出目录，拒绝链接，执行速率限制，只有接收作业封存后才返回 Bean。

4. 常驻工位的 `instance_heads` 保存期望状态和递增版本。创建意图、观测、事件和期望变更各自通过单事务条件写入。控制器失去版本后不能启动第二份实例。停用先持久化期望，再清理资源，成功后才发出停止事件。只有显式 restart 才会解除人工停用，下一轮协调创建新代次。
5. 本机常驻进程由独立监督器持有。每次启动使用随机代次、独立目录和日志，工位状态目录跨重启保留。恢复时比对命令和工作目录摘要，在线挑战成功后再做健康检查。无证据时拒绝按 PID 接管，等待核实。控制面正常退出时只释放常驻实例的控制邮箱。
6. 健康检查失败时关闭资源并保留计数，按有界退避重启。达到上限标记 crashed。达到稳定窗口或人工重启才清零。配置修订改变后作为新版本计数。

默认与显式秒数统一换算为毫秒。健康检查和重置超时分别默认为 30 和 120 秒，超出定时器范围时拒绝配置。常驻检查失败记录阶段、失败类型及可用的退出码。

7. 常驻启动和退出使用 [MRL 基线](../mrl/machine/resident.mrl)，启动前将来源修订和有效检查图摘要写入实例记录。自定义策略的 baseRef 必须匹配。只允许静态 step 事实引用 runtime.health.probes 中的已声明命令。唯一连通路径从 attached 到 probe，最多 24 个步骤，单步最多 60 秒，总和最多 180 秒。禁止动态表达式、孤立状态、环路、重复和冲突。自定义步骤只增加检查，原有存活、健康检查和当前控制版本复核不可移除。
8. [Lean 证明](../mrl/machine/Resident.lean) 核对 8 种启动输入、8 种退出输入和任意有限检查结果列表的准入条件。证明不涵盖操作系统回执真实性、命令实际行为和跨进程调度公平性。系统生成的 inspect 或 quarantine 事件记录处理角色与期望期限，事件本身不等于已由厂长领取。

## 6. 错误

配置错误为 `INSTANCE_INVALID`。池满为 `INSTANCE_BUSY`，常驻实例未就绪为 `INSTANCE_NOT_READY`，健康检查失败为 `INSTANCE_UNHEALTHY`。无效主动提交和速率超限分别为 `EMIT_INVALID`、`EMIT_RATE_LIMITED`。

## 7. 验收测试

- 验收：`backend/tests/legacy-instances.test.ts#resident MRL rejects missing, ambiguous, cyclic and over-budget checks before starting`
- 验收：`backend/tests/legacy-instances.test.ts#instance default and explicit seconds share one conversion and reject timer overflow`
- 验收：`backend/tests/legacy-instances.test.ts#custom resident probes run before mandatory health and the policy revision is recorded`
- 验收：`backend/tests/machine-proof.test.ts#resident startup and stop rules match the Lean table and a stopped restart fails kernel checking`

- 验收：`backend/tests/legacy-instances.test.ts#resident intent fences concurrent launches and manual stops survive recovery on both stores`
- 验收：`backend/tests/legacy-instances.test.ts#a lost launch receipt recovers the same process and a failed cleanup cannot certify stopped`
- 验收：`backend/tests/legacy-instances.test.ts#a legacy local row without process identity cannot attach, restart or report a successful stop`
- 验收：`backend/tests/legacy-instances.test.ts#unstable residents retain their retry budget across generations and controller restarts`

- 验收：`backend/tests/legacy-instances.test.ts#pooled Instances reuse one sandbox, reset it, and isolate job directories`
- 验收：`backend/tests/legacy-instances.test.ts#instanceConfig rejects unsafe pooled and resident declarations`
- 验收：`backend/tests/legacy-instances.test.ts#Instances persist lifecycle records and events`
- 验收：`backend/tests/legacy-runner.test.ts#Promise-only Runner persists and resets a pooled instance across work`

同一沙箱服务两次作业时须执行重置并隔离文件。同步和异步 Runner 的池化路径均需留下实例记录。

## 8. 错误示范与正确示范

- 错误示范：只声明 `{"instance":"pooled","pool_size":2}`，让下一次作业继承内存状态。
- 正确示范：为池化运行时提供实际可执行的 `reset` 参数数组，并确认归还成功后再将实例用于新作业。

## 9. 风险与注意事项

目录隔离无法清理服务进程的全部缓存和会话。无法确认可靠重置时，应选择一次性运行。
