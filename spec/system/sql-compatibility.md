# SQL 兼容性与安全边界

## 1. 目的与范围

活动 Bun 代码使用参数化 SQL、类型化 Repository 和 Provider 方言边界。SQLite、PostgreSQL 和 MySQL 都必须通过同一业务接口验证。

## 2. 依赖

Repository 依赖 `AsyncStateDatabase`、同步 `StateDatabase` 和 Provider 的方言能力。业务层不依赖 ORM。

## 3. 接口

`SqlStatement` 保存操作名、固定 SQL 模板和参数数组。`assertIdentifier`、`assertAllowedTable`、`assertAllowedColumn`、`assertAllowedOrder` 和 `buildInClause` 负责动态标识符与 IN 参数安全。

## 4. 数据格式

兼容性报告使用 `mao.sql-compatibility/1`，只包含 provider、版本、迁移摘要、测试计数、安全状态和失败码，不包含 DSN 或凭据。

## 5. 行为

Repository 只创建固定 SQL 模板与参数数组。SQLite、PostgreSQL 和 MySQL 的占位符、upsert、事务和迁移差异由 Provider 处理。Provider 不可用时返回 `PROVIDER_UNAVAILABLE`。

`tools/sql-compatibility-harness.ts --database sqlite|postgres|mysql|all` 运行真实数据库路径。SQLite 使用 Bun.SQL 内存数据库，PostgreSQL 和 MySQL 使用 `MAO_POSTGRES_DSN` 与 `MAO_MYSQL_DSN`。Harness 覆盖业务系统、项目、Artifact、Material、BusinessRun、幂等键和事件追加，并输出迁移摘要、schema 统计、安全检查和业务路径计数。缺失或不可用的真实 provider 使命令失败，`skipped` 保持为零。

SQL policy 运行在 `bun run verify:bun` 中。所有 HTTP、Webhook、Foreman mailbox、Operator signal、CLI、Artifact、Material 和交付配置值都只能进入参数数组。固定 schema 内部的动态标识符也必须经过 `assertIdentifier` 或 allowlist 校验。

## 6. 错误

动态 SQL 值、未校验标识符、Provider 边界外的 `Bun.SQL.unsafe`、方言不兼容或真实数据库不可用都必须失败。测试不得使用隐藏 skip。

## 7. 验收测试

`tools/sql-policy.ts` 扫描活动生产源码，`tools/sql-policy.test.ts` 验证注入 corpus、参数绑定、IN 占位符和标识符 allowlist。`tools/sql-compatibility-harness.ts` 运行 SQLite、PostgreSQL、MySQL 的迁移和业务路径验证。

## 8. 错误示范与正确示范

```ts
// 错误：`SELECT * FROM ${table}`
// 正确：assertAllowedTable(table, allowedTables)，值继续通过参数绑定
```

## 9. 风险与注意事项

SQLite 专用 `PRAGMA`、JSON 函数和锁语义只能保留在 SQLite Provider、备份适配器或迁移适配器中。远程数据库验证失败时报告失败原因并停止兼容性 Harness。
