# Registry 调度、资源限制与触发器

## 1. 目的与范围

管理已提交工位的排队和资源分配，并在满足触发条件时启动 Registry 产线。调度不会替代 Runner 执行命令，也不负责业务图的 Operator 调度。

## 2. 依赖

- 实现：`backend/src/legacy/scheduler.ts#Scheduler`
- 实现：`backend/src/legacy/scheduler-config.ts#parseSchedulerConfig`
- 实现：`backend/src/legacy/scheduler-protections.ts#AdmissionProtections`
- 实现：`backend/src/legacy/triggers.ts#TriggerEngine`
- 实现：`backend/src/registry-recovery.ts#syncRegistryRecovery`
- 实现：`backend/src/registry-recovery.ts#registryCronDue`
- 实现：`backend/src/legacy/async-scheduler.ts#AsyncSchedulerRepository`
- 实现：`backend/src/legacy/async-registry-triggers.ts#AsyncRegistryTriggers`
- 实现：`backend/src/registry-recovery.ts#registryRecovery`

## 3. 接口

`ScheduledExecutor.dispatch` 将 Job 放入队列。`Scheduler.pump` 选择可派发作业，`tick({pump})` 同时处理审批到期、触发器和调度结果。`quarantine` 与 `release` 管理 Bean 隔离。异步仓库持久化队列、认领、死信及触发游标。

## 4. 数据格式

`scheduler.json` 描述资源容量、资源池、工位在制数上限 `wip`、触发器及保护配置。需求包括 CPU、以 MiB 表示的内存和 GPU。`wip` 项为 `{station,max}`，允许上限为零。定时规则采用 `every:<时长>`，例如 `every:1m`。

## 5. 行为

1. 派发前核对全局和资源池容量、工位上限、隔离与可用实例。在同等条件下按 Job ID 稳定选择，受限时保留排队。不同工作进程应共享数据库中的容量占用。
2. 配置熔断后仅在失败率超过阈值时打开，半开时限制探测。自动隔离须达到配置的连续失败条件。未配置的保护不自行启用。终止作业进入脱敏死信记录，不能重新派发。
3. 正常调度时即使 `pump=false` 也处理到期审批。Bean 触发要求单个兼容入口，记录游标、迟到标签和去重结果。定时触发要求已启用且产线无接口输入，未经历恢复的工厂首次可立即触发，之后按间隔推进。两种触发共享新建运行额度。
4. 同步 Registry 在恢复代次等待宿主确认期间暂停自动调度。`Scheduler.tick` 返回空结果，`pump` 不认领或派发作业，`waitChange` 只等待。直接调用 `TriggerEngine.process` 和 `processCron` 也不启动产线。保留排队作业、审批、Bean 事件与触发游标。两次派发之间进入待确认状态时释放尚未执行的认领。
5. 确认后按当前生效的规则处理队列和 Bean。定时触发跳过确认时刻及此前的全部时段。有历史时按上次实际触发时间和当前间隔计算下一个时刻，无历史时从确认时刻开始等待一个间隔。不生成补发记录或虚构触发游标。
6. 异步入口在恢复扫描前读取同一份宿主确认记录。在触发事务和容量认领事务内复核，未确认时不处理 Bean 或定时触发，也不认领作业。有效确认必须包含当前恢复代次、确认人和时间。

## 6. 错误

同步配置缺失或无效分别为 `SCHEDULER_CONFIG_MISSING`、`SCHEDULER_CONFIG_INVALID`。未配置资源容量为 `SCHEDULER_CAPACITY_UNSET`。触发规则诊断包括 `TRIGGER_INVALID、CRON_INVALID、CRON_INPUT_REQUIRED`，有误的规则不启动运行。

## 7. 验收测试

- 验收：`backend/tests/async-kernel.test.ts#Registry recovery waits for the current host acceptance and skips missed cron intervals`

- 验收：`backend/tests/legacy-scheduler.test.ts#enforces a zero WIP limit by station name until it is removed`
- 验收：`backend/tests/legacy-scheduler.test.ts#opens only above the configured failure rate and persists capped half-open probes`
- 验收：`backend/tests/legacy-scheduler.test.ts#applies a common run cap across Bean and cron triggers`
- 验收：`backend/tests/legacy-scheduler.test.ts#Registry restore holds queue dispatch and direct triggers without consuming Bean events`
- 验收：`backend/tests/legacy-scheduler.test.ts#Registry cron skips through acceptance and keeps the last fire phase under the current interval`
- 验收：`backend/tests/legacy-scheduler.test.ts#a new recovery hold between dispatches releases unused scheduler claims`
- 验收：`backend/tests/legacy-triggers.test.ts#rolls back a Run and cursor after a failed transaction, and honors admission limits`
- 验收：`backend/tests/legacy-async-scheduler.test.ts#independent workers share Registry resource, WIP and Run capacity`

验证零上限、半开探测、跨触发器总量、创建失败时游标回滚，以及多工作进程共享在制数和资源配额。

## 8. 错误示范与正确示范

- 错误示范：用 `max:0` 表示无限并发，或给依赖输入的产线单独设置定时启动。
- 正确示范：暂停派发时将该工位的 `max` 设为零，恢复时删除限制或设为正值。需输入的产线用匹配的 Bean 触发。

## 9. 风险与注意事项

持续排队可能来自缺失容量、工位上限、隔离、熔断或实例占用。排查时应先读取调度状态，再决定是否改变资源配置。
