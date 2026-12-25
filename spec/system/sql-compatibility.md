# SQL 参数、方言与兼容性验收

## 1. 目的与范围

约束 SQLite、PostgreSQL、MySQL 共用仓储的查询、迁移和事务。业务输入只能作为参数传递。方言转换、驱动结果适配及元数据查询由存储边界处理。

## 2. 依赖

- 实现：`backend/src/business-conversions.ts#planConversionUpgrade`
- 实现：`backend/src/sqlite-business-indexes.ts#sqliteBusinessIndexes`
- 实现：`backend/src/db.ts#previousForemanTurns`
- 实现：`backend/src/operator-faults.ts#unattendedFaults`
- 实现：`backend/src/operator-permission-feedback.ts#returnedPermissionForResume`
- 实现：`backend/src/sql.ts#assertAllowedTable`
- 实现：`backend/src/sql.ts#buildInClause`
- 实现：`backend/src/storage-sql.ts#normalizeSql`
- 实现：`backend/src/storage-sql.ts#bindSqlParameters`
- 实现：`backend/src/storage-bun-sql.ts#BunSqlStateProvider`
- 实现：`backend/src/storage-sql.ts#redactSqlDiagnostic`

## 3. 接口

`assertAllowedTable、assertAllowedColumn、assertAllowedOrder` 校验动态标识符，`buildInClause` 构造占位符和参数。`insertIgnore、upsert` 生成方言相关写入。异步入口通过 `BunSqlStateProvider` 使用连接池，同步 CLI 兼容适配器保留独立的模板转换与绑定步骤。

## 4. 数据格式

- 仓储使用固定 SQL 与参数数组。PostgreSQL 适配器转换占位符为编号参数，MySQL 保留问号。空 IN 列表由帮助函数返回 `sql="NULL"` 和空参数数组。
- 转换记录的 `identity_digest` 覆盖业务系统、类型、摘要文本、输入和输出。同名转换不能跨系统合并。Sink 的 `idempotency_digest` 以无版本工位名与完整幂等键为输入，仍保留原键比对。
- MySQL 索引标识符须有长度上界，非索引 JSON、计划、回执和日志保留长文本。`payload_files.position` 保存 Bean 文件顺序，事件用显式 `seq` 游标。

## 5. 行为

1. 先校验动态表、列和排序字段，再组合模板。值始终绑定。同步 CLI 路径先转换固定模板，再编码参数，不能对传入的 JSON 或普通文本执行方言替换。客户端命令前缀必须为参数数组。
2. 转换时区分字符串、注释、标识符和 DDL 关键字。SQLite 特有的 PRAGMA、rowid 和触发器不能直接交给远程库。远程资产分页可使用 `(created_at,id)`。MySQL `affectedRows` 在事务内外均归一为 `changes`，条件更新必须检查实际影响行数。
3. 事务回调使用同一事务客户端。异步仓储全程等待查询与提交，不能调用同步 CLI 代替。迁移须兼容新建与重复初始化，既有转换按完整字段去重后再补摘要及唯一边界。
4. `tools/sql-policy.ts` 检查生产源码中的标识符、值绑定与受控原始查询。跨库验证使用 `bun run tools/sql-compatibility-harness.ts --all`，也可用 `--database sqlite` 定位单库。全量验证要覆盖空库与已有库重复迁移，并发领取问题卡和扫描队列时保持领取有效，卡片取消后能恢复原轮次。权限答复场景须在三个数据库上核验暂停、接受修改意见和继续原尝试。恢复时把收件箱参数与来源列比较，避免 PostgreSQL 无法从独立空值判断推断参数类型。
5. SQLite 初始化时检查转换唯一索引和空摘要。需要升级时，按数据库的 ID 顺序计算五个字段的摘要，每组保留最小 ID。先删除重复行，再回填摘要并建立唯一索引。重复启动不再逐行读取转换，新增转换直接用摘要查重。
6. SQLite 补齐历史列后，用 `unit_runs_run` 的前两列支持按运行和状态查询，移除三个重复索引。故障恢复按故障单元及尝试查验证记录，分别按来源和关联 ID 查待办卡，按收件箱及状态查信号。
7. 同步 SQLite 只取当前厂长轮次之前最近四条已完成的用户、人工或操作员消息，按队列顺序提供上下文。仅匹配元数据中字符串类型的 `inbox_id`，忽略损坏的 JSON，按时间再按 ID 取各轮最新回复。其他提供方不执行 SQLite 表达式索引语句。
8. 异步 SQLite 的单条语句或事务第一条语句遇到 SQLITE_BUSY 时让出事件循环，最多退避 12 次。多语句、已读后的锁升级和事务回调均不重放。等待耗尽则返回失败。

## 6. 错误

非法标识符或不在允许集合内的字段须立即拒绝。数据库不可用为 `PROVIDER_UNAVAILABLE`。日志可保留安全列名，必须掩码连接串、凭据和 SQL 字面量。兼容性报告中任一提供方不可用、测试失败或跳过、业务路径失败、安全检查未通过，整体校验均应失败。

## 7. 验收测试

- 验收：`backend/tests/storage-providers.test.ts#SQLite upgrades conversion identities once and checks new rows by digest`
- 验收：`backend/tests/storage-providers.test.ts#SQLite replaces duplicate unit indexes and probes fault evidence by key`
- 验收：`backend/tests/storage-providers.test.ts#SQLite fetches four eligible Foreman turns and the latest indexed replies`
- 验收：`backend/tests/storage-bun-sql.test.ts#async SQLite waits for an external writer without replaying the transaction callback`
- 验收：`backend/tests/storage-bun-sql.test.ts#Bun SQLite upgrades mixed conversion rows and installs fault indexes on reopen`
- 验收：`backend/tests/storage-bun-sql.test.ts#SQLite conversion indexes tolerate concurrent initialization on one file`
- 验收：`backend/tests/operator-handoff.test.ts#a permission grant during business pause settles the exact wait without dispatching`
- 验收：`backend/tests/storage-providers.test.ts#CLI provider dialect normalization runs before binding caller values`
- 验收：`backend/tests/storage-providers.test.ts#MySQL SQL normalization bounds every indexed legacy text identifier`
- 验收：`backend/tests/storage-bun-sql.test.ts#Bun PostgreSQL provider translates placeholders and uses a pooled transaction client`
- 验收：`backend/tests/storage-bun-sql.test.ts#Bun MySQL provider reports affected rows for guarded writes inside and outside transactions`
- 验收：`backend/tests/storage-bun-sql.test.ts#Bun MySQL provider quotes reserved trigger identifiers without changing literals or comments`
- 验收：`backend/tests/storage-bun-sql.test.ts#fresh MySQL async Run and Warehouse schemas bound indexed identifiers`

覆盖先转换后绑定、保留字、长索引、事务一致性与受保护更新。适配器单元测试和本地 SQLite 成功都不足以证明真实远程库兼容。

## 8. 错误示范与正确示范

- 错误示范：把请求中的排序字段直接插入 SQL，或先把值拼入 SQL 再全局替换关键字。
- 正确示范：通过 `assertAllowedOrder(order, ["created_at","id"])` 取得允许的字段。过滤条件写为 `WHERE business_system_id=?`，值从参数数组传入。

## 9. 风险与注意事项

切换提供方前应核对目标库实际索引、迁移摘要、长字段往返与事务回滚。文件级 SQLite 检查点只适用于对应的本地文件，跨库迁移的验收见 [存储提供方](backends.md)。
