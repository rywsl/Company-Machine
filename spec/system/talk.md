# 厂长对话、计划与轨迹

## 1. 目的与范围

对话记录保留轮次起点、触发来源、计划评审和执行关联。用户可以在原会话继续工作，重启后仍能区分草案与已授权执行。

## 2. 依赖

- 实现：`backend/src/foreman-plans.ts#nextForemanPlan`
- 实现：`backend/src/foreman-plan-turn.ts#ForemanPlanTurn`
- 实现：`backend/src/foreman-timeline.ts#projectForemanTimeline`
- 实现：`backend/src/foreman-talk-source.ts#projectForemanTalkSources`

## 3. 接口

按轮次读取历史与时间线。时间线查询可重复传入 `inboxId`，去重后接受 1 至 80 个非空标识，每个最长 192 字符。`after` 默认 0，只接受十进制非负安全整数。

## 4. 数据格式

计划含 `inboxId`、`version`、`body`、`entries`、`status`、`nativeReview`，执行时关联 `executionInboxId`。决策以 `scopeKey` 和 `decisionKey` 定位。时间线返回 `items`、`cursor`、`hasMore`。

## 5. 行为

1. 按轮次开始时间显示对话。保留暂停轮次及轨迹，普通窗口排除已取消的来源与回复。
2. 方案可以是 `draft`、`ready` 或 `withdrawn`。评审撤回后清理原评审凭据，只有新提案才能再次就绪。已确认的候选方案进入 `executing`，恢复时检查执行归属。
3. 时间线按序号扫描回复增量、工具开始与结束、邮箱操作，每页扫描 200 条，按所选轮次投影内容与诊断。

## 6. 错误

过期评审不能覆盖已批准的方案，也不能执行已转交给其他轮次的批准。无效时间线参数无法形成查询。

## 7. 验收测试

- 验收：`backend/tests/foreman-plan-turn.test.ts#orders Foreman turns by when they began while their replies and status change`
- 验收：`backend/tests/foreman-plan-turn.test.ts#recovering the original planning turn cannot execute a transferred approval`
- 验收：`backend/tests/foreman-plans-api.test.ts#async recovery dispatches no paused approval and resumes only its original inbox`

更新回复不改变开始顺序。重启时暂停中的审批不能自动派发，恢复和转交均须维持唯一执行归属。

## 8. 错误示范与正确示范

错误做法是按最后一次回复时间不断重排轮次。正确做法是按开始时间稳定排序，在原位置更新状态和回复。

## 9. 风险与注意事项

游标取扫描到的最后一行。即使 `items` 为空，只要 `hasMore` 为真也应使用返回的 `cursor` 继续查询。
