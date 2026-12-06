# 厂长故障恢复验收

## 贺卡运行

隔离工厂的第一次调度要求 Codex，但当时只有 Kimi Operator profile。厂长从故障轮读取原运行，创建具名 Codex profile、绑定工位、委派同端点模型调用权，随后重试。第二次尝试通过真实 Codex ACP 会话完成。HTML 和 PDF 的大小与 SHA-256 均可在回执中核对，运行后撤销委派。[事件与摘要](greeting/verified-evidence.json) · [HTML](greeting/greeting-card.html) · [PDF](greeting/greeting-card.pdf)

Kimi 对照在独立夹具中启用 Kimi ACP，使用既有 `operator:kimi-code` 配置，经官方端点完成。平台模型名为 `kimi-code/k3`，官方端点接收 `k3`。[Kimi 执行记录](greeting/kimi-comparison.json)

## 界面

Playwright 从故障会话打开了原运行，展开了两次尝试的调度历史，并在工位面板读回绑定。这组截图来自最终前端构建和隔离测试数据。[故障与原运行](final-fault-original-run.png) · [工位绑定](final-fault-workstation-binding.png) · [具名配置](operator-named-settings.png)

运行等待供应商等外部条件时，详情显示依赖、责任方以及下一次唤醒条件。[等待外部条件](external-wait.png)

## 数据库与宿主

各报告包含 Bun 版本、迁移摘要、通过数、跳过数和实际 provider 信息。报告采自集成期间的运行。对照 MySQL 两份报告时需分别使用其中的迁移摘要。[SQLite 空库](sqlite-fresh.json) · [SQLite 重复迁移](sqlite-repeat.json) · [PostgreSQL 空库](postgres-fresh.json) · [PostgreSQL 重复迁移](postgres-repeat.json) · [MySQL 空库](mysql-fresh.json) · [MySQL 重复迁移](mysql-repeat.json)

Windows 演练使用独立计划任务重启测试服务，恢复后探测健康和就绪。Linux 演练使用 WSL 中的 MAO 发布槽，对照实际版本、就绪和代表业务结果。坏候选通过了存活和就绪检查，业务探针失败后维护器回退并复核上一版本。[Windows 恢复](windows-task-recovery.json) · [发布与回滚](linux-release-rollback.json)

独立 rootless Podman 实例的专属 socket 在停止服务后不可用，恢复同一实例后重新可用。[运行时中断记录](podman-private-runtime.log)

冻结同一份恢复逻辑后，PostgreSQL 与 MySQL 分别通过 7 项跟进断言，包含人卡、并发、证据变更与取消。发布验证使用禁网 rootless Podman，从预热缓存安装依赖并运行完整门禁。[PostgreSQL 跟进](postgres-operator-fault-followup-verified.json) · [MySQL 跟进](mysql-operator-fault-followup-verified.json) · [离线发布校验](offline-release-verification.json)

## 分阶段门禁

| 提交 | 标准门禁结果 |
| --- | --- |
| `3cf78f9` | 964 项业务验收，125 个文件；18 项代码策略测试；726 项 MRL；后端和前端类型检查及发布构建通过 |
| `3449e64` | 992 项业务验收，130 个文件；18 项代码策略测试；726 项 MRL；后端和前端类型检查及发布构建通过 |

两阶段均从 Git 索引归档重建检出，使用临时 SQLite 和本地占位 Git 源。第二阶段的标准门禁打印完成后，外层临时脚本因运行期间被修改而报 shell 解析错。最终版本的门禁使用固定脚本并核对退出码。

## 其他回归

| 场景 | 可重跑的验收 |
| --- | --- |
| 镜像缺失、配置到运行时不一致 | [异步调度](../../backend/tests/async-coordinators.test.ts) |
| Machine 源丢失与原运行重试 | [业务执行](../../backend/tests/business-runtime.test.ts) |
| 凭据撤销后再次调用 | [凭据委派与中继](../../backend/tests/operator-credential-delegation.test.ts) |
| 同一共享设置影响多个工位、没有业务运行时触发 | [配置预检与逐工位复核](../../backend/tests/operator-configuration-preflight.test.ts) |
| 缺产物、重试、取消、丢通知与回复后仍阻塞 | [产物验收](../../backend/tests/async-coordinators.test.ts) · [故障恢复](../../backend/tests/operator-faults.test.ts) |
| 控制面接管、回执丢失、外部长任务避免重复提交 | [异步控制面](../../backend/tests/async-server.test.ts) · [长任务恢复](../../backend/tests/legacy-runner.test.ts) |
| 真人签批、基线变更与重放 | [宪法治理](../../backend/tests/constitution-governance.test.ts) |
