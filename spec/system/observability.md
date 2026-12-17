# 工厂状态、指标与事件流

## 1. 目的与范围

区分 Registry 的历史状态、业务当前待办与服务就绪。前两类服务运营排查，接流量前应读取[就绪探针](daemon.md)。

## 2. 依赖

- 实现：`backend/src/legacy/status.ts#factoryStatus`
- 实现：`backend/src/legacy/status.ts#remoteFactoryStatus`
- 实现：`backend/src/legacy/status.ts#renderMetrics`
- 实现：`backend/src/legacy/station-metrics.ts#stationMetrics`
- 实现：`backend/src/event-stream.ts#eventStreamResponse`
- 实现：`backend/src/sqlite-event-log.ts#sqliteEventIndexes`
- 实现：`backend/src/sqlite-event-log.ts#sqliteLogQuery`
- 实现：`backend/src/log-owners.ts#LogOwners`
- 实现：`backend/src/server.ts#webLogVisibility`
- 实现：`backend/src/server.ts#scopedEventVisible`

## 3. 接口

`bun run factory status` 输出 JSON，`bun run factory metrics` 输出 Prometheus 文本。`factory metrics station STATION METRIC` 支持 `--since` 和 `--until` 时间边界。`GET /api/v1/events` 提供 SSE，异步模式也提供 `/api/async/events`。

## 4. 数据格式

- `pendingActions` 为当前人工待办，`foremanInbox` 汇总排队与已认领消息。`wakes.done`、`wakes.failed` 反映历史。`alerts` 给出当前告警。
- `mao_up` 反映租约，`mao_jobs`、`mao_runs`、`mao_changesets`、`mao_wakes`、`mao_safe_mode` 和 `mao_alerts` 为状态指标。`mao_spend_usd_total` 与 `mao_foreman_sessions_total` 为累计量。
- 工位指标可取 `success_rate`、`gate_reject_rate`、`cost_per_run_usd`。SSE 用序号作 `id`，统一事件名 `mao.event`，JSON 数据的 `type` 表示具体事件。

## 5. 行为

本地状态查询只读配置的工厂与业务库，未初始化时不创建备用文件。远程聚合通过共享查询读取状态。指标标签排序并转义，工位统计依据有效版本、独立运行样本和已保留的 Gate 历史。

事件流先发送连接注释，按 `Last-Event-ID` 或 `cursor` 后的序号分页回放，每页最多 128 条。逐条按权限判断可见性，对输出做投影。空闲连接通过本地通知和周期查询接续跨进程写入，并发送心跳。取消后解除订阅。

同步和异步 SQLite 的工区首页、日志和分类分页先按序号读取一个有界窗口，批量解析当前会话、项目、运行和故障复查的实际归属。可见项不足时，用归属索引从已检查的序号接续查找。多种来源命中同一事件时按序号去重。分类与权限检查在输出前仍须执行，双端连接、全局计划模式、历史字段别名和复查工位保留各自的可见规则。不能因无关历史太长而漏掉可见事件。归属缓存只用于单次分页请求，长连接不复用。

同步模式下，普通事件依次按实际业务系统 ID、项目 ID、运行所属的业务系统校验权限，兼容驼峰和下划线字段。带有明确系统归属的普通事件要求该系统授权，项目授权不扩大到整个系统。分页、增量和 SSE 回放遵守相同的可见性规则。

SQLite 首次升级根据已有记录建立表达式和部分索引，重复启动复用索引。日志按序号向前翻页或按 `since` 增量读取，返回项保持时间正序。分页首次读取的窗口至少容纳一页加一条记录，用额外一条可见记录判定能否继续翻页。Web 端初始化时以首页的全局事件游标为下界，避免在可见事件稀疏时重复读取已经检查过的区间。

## 6. 错误

当前错误级告警使状态命令返回 1。未知工位指标或倒置的时间窗口报 `QUERY_DENIED`。受限身份只能看授权范围的事件。

## 7. 验收测试

- 验收：`backend/tests/sqlite-event-log.test.ts#SQLite indexes legacy events and resolves sparse log pages without scanning unrelated history`
- 验收：`backend/tests/sqlite-event-log.test.ts#SQLite category candidates preserve review exclusions, error fields and sequence order`
- 验收：`backend/tests/sqlite-event-log.test.ts#SQLite keeps conflicting legacy hints for the original authorization checks`
- 验收：`backend/tests/sqlite-event-log.test.ts#synchronous logs and SSE authorize system, project and run ID values across page boundaries`
- 验收：`backend/tests/sqlite-event-log.test.ts#synchronous SQLite log pages resolve current ownership before projecting scoped events`
- 验收：`backend/tests/sqlite-event-log.test.ts#asynchronous SQLite log pages resolve current ownership before projecting scoped events`

- 验收：`backend/tests/status.test.ts#terminal Foreman history and active work are independent of human actions and health`
- 验收：`backend/tests/status.test.ts#emits the documented Prometheus families with sorted and escaped sample labels`
- 验收：`backend/tests/status.test.ts#station metrics use distinct scoped Run samples and persisted Gate history`
- 验收：`backend/tests/api.test.ts#replays multiple event pages and streams writes from a separate SQLite connection`
- 验收：`backend/tests/security-boundary.test.ts#scoped SSE filters foreign events and redacts event payloads`

## 8. 错误示范与正确示范

错误示范是看到历史失败次数非零就重启服务。正确做法是检查当前告警、就绪、相关运行与仍在等待的人工动作。

## 9. 风险与注意事项

事件流经过范围过滤，客户端看到的序号可以不连续。重连使用最后处理的序号，按事件标识去重。
