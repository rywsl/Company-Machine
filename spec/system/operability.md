# 主机维护、发布与运行验证

## 1. 目的与范围

运营方通过独立维护服务管理登记的主机资源。部署步骤见[运行手册](../../deploy/README.md)，Registry 变更发布另见[治理](governance.md)。

## 2. 依赖

- 实现：`backend/src/factory-maintenance.ts#maintenanceRegistration`
- 实现：`backend/src/factory-maintenance.ts#FactoryMaintenance`
- 实现：`backend/src/factory-maintenance.ts#verifyReleaseProbes`
- 实现：`backend/src/factory-releases.ts#releaseManifest`
- 实现：`backend/src/factory-releases.ts#releaseHealth`
- 实现：`backend/src/factory-release-builder.ts#checkBunReleaseArtifacts`

## 3. 接口

设置 `MAO_MAINTENANCE_DIR` 后，通过 `bun run factory maintenance --help` 查看命令。`enroll` 登记，`serve` 启动维护进程，`launch` 启动已登记的发布。`resources`、`jobs` 和 `releases` 提供查询。`repair RESOURCE REQUEST_ID` 请求修复。

## 4. 数据格式

维护注册指定受管服务与本地探针。`release`、`rollback` 依次接收目标修订、预期当前修订和请求 ID。受保护的发布清单记录修订、验证状态、文件、检查点和回滚兼容性。

## 5. 行为

1. 维护服务限制可修复的目标与探针。检查自己的操作日志及上次重启结果，避免把一次请求重复执行。
2. 启动候选前核验清单、目录和文件。切换后核对 `/healthz` 的构建修订及宪法版本、`/readyz` 和代表性只读业务探针。失败回滚后再次核验恢复结果。
3. 容器诊断使用 `bun run factory runtime doctor`。Harness 版本、ACP 会话、官方 CLI、厂长轮次和真实业务见证分开记录，相关命令见[开发与验证](../../docs/zh-CN/development.md)。
4. 构建新源码发布时，检查暂存清单中没有名为 `node`、`nodejs` 及其 Windows 可执行文件的条目，并核对受管 Harness 安装器和兼容脚本齐全。原有版本仍按原登记清单验证，保留可用的回滚目标。

## 6. 错误

未登记资源、非本地探针、修订与清单不符、检查点缺失或验收未完成时拒绝操作。候选身份或业务探针不符不能视为切换成功。

## 7. 验收测试

- 验收：`backend/tests/bun-runtime.test.ts#Bun runtime manifests and resolved Harness packages exclude Node binaries`
- 验收：`backend/tests/bun-runtime.test.ts#Bun runtime release checks reject bundled executables and missing Harness launchers`

- 验收：`backend/tests/factory-maintenance.test.ts#supervisor detects failure, reconciles a previous restart and verifies recovery with its own journal`
- 验收：`backend/tests/factory-maintenance.test.ts#maintenance registration limits targets to enrolled local services and rejects remote probes`
- 验收：`backend/tests/factory-maintenance.test.ts#candidate identity and business probes gate publication and confirm rollback over HTTP`
- 验收：`backend/tests/harness-verification.test.ts#checks a fresh ACP session and requires the official prompt to end normally`

## 8. 错误示范与正确示范

错误示范是看到进程启动就宣告新版本可用。正确做法是核对实际修订、宪法版本、就绪和业务探针，保存本次操作回执。

## 9. 风险与注意事项

生产维护需要独立授权与目标配置。真实 Harness 见证可能消耗外部额度，缺少依赖时应记录未验证。超时后先查询回执，再决定是否重试。
