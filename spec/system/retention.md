# 业务回收站、归档暂存与过期物料

## 1. 目的与范围

明确三类独立的保留边界。生产单元有可恢复的删除窗口，归档上传和凭据有暂存期限，Registry 仓库保留已过期 Bean 的身份和血缘。当前接口未提供按任意保留策略定时清扫整个 CAS 的通用命令。

## 2. 依赖

- 实现：`backend/src/business-recycle.ts#handleRecycleRequest`
- 实现：`backend/src/business-recycle.ts#purgeExpiredBusinessSystems`
- 实现：`backend/src/business-recycle.ts#purgeExpiredAsyncBusinessSystems`
- 实现：`backend/src/business-purge.ts#purgeAsyncBusinessRows`
- 实现：`backend/src/archive-transfer.ts#stageArchiveCredentials`
- 实现：`backend/src/legacy/warehouse.ts#Warehouse`

## 3. 接口

`GET /api/v1/recycle-bin` 列出有权查看且未到期的记录。`DELETE /api/v1/business-systems/{id}` 移入回收站，`POST /api/v1/business-systems/{id}/restore` 恢复。异步入口也识别 `/api/async` 前缀。查看需要管理角色，写入另需整个生产单元的权限。

## 4. 数据格式

删除体含 `scope` 和 `confirmation`。`unit_only` 分离并保留项目，`unit_and_projects` 将所属项目纳入删除范围。确认文本必须是“确认删除 ”或“Confirm delete ”加当前完整名称。`business_recycle_bin` 保存旧状态、范围、项目数、删除时间和到期时间，保留期为 24 小时。

## 5. 行为

1. 取得写入锁后复查名称与时间。在同一事务中归档单元、处理未完成工作并记录删除事件，保留已结束的入站历史。事务提交后才通知执行器停止。即使已有一个工位失败，仍须停止其他活跃工位。只统计确认停止的运行。
2. 恢复条件为当前时间严格早于 `expires_at`。恢复原有状态及适用的项目关联，清理延迟轮次，不重跑被取消的工作。启动清理在事务内复查到期时间与归属，保留其他运行仍引用的输入和其他单元仍使用的技能版本。
3. 归档暂存独立使用 24 小时窗口。清理待补凭据时核查安装归属，仅移除未成功安装的暂存保险箱值。完整安装回执用于处理重复请求。
4. Bean 的 `expired_at` 保留历史身份。过期对象不可物化或命中缓存。检查点允许已过期记录的底层字节缺失，但活跃引用的内容必须存在并通过校验。

## 6. 错误

越权拒绝为 `403`，确认文本或删除范围无效为 `400`，已到期且尚未清理的恢复请求返回 `410 RECYCLE_EXPIRED`，不存在的回收项为 `404 RECYCLE_NOT_FOUND`。`RECYCLE_STOP_PENDING` 表示删除已提交且仍有停止请求待确认。

## 7. 验收测试

- 验收：`backend/tests/business-recycle.test.ts#24 hours is exclusive and server startup permanently removes only the chosen records`
- 验收：`backend/tests/async-business-recycle.test.ts#async recycling stops the active sibling of a failed run`
- 验收：`backend/tests/async-business-recycle.test.ts#async recycle-bin routes require Foreman access to the entire production unit`
- 验收：`backend/tests/business-purge.test.ts#asynchronous run inputs remain available through upstream deletion and are collected after the last consumer`
- 验收：`backend/tests/archive-transfer.test.ts#expired archive credential staging removes only uncommitted Vault values`
- 验收：`backend/tests/backup.test.ts#keeps expired Bean history after blob collection and rejects a missing live blob`

验证到期临界点、授权范围、并行工作停止、最后一个使用者、已安装凭据及过期 Bean 历史。

## 8. 错误示范与正确示范

- 错误示范：删除生产单元后立即按其产物列表删除所有内容，或在到期时刻仍允许恢复。
- 正确示范：仅删除单元时使用 `unit_only`，保留项目。在 24 小时内恢复，清理时复核其他单元与历史运行的引用。

## 9. 风险与注意事项

业务表中的局部引用无法证明共享 Blob 已无人使用。平台恢复失败、单元被清理或单个 Bean 过期，都不能单独作为跨状态库删除共享内容的依据。
