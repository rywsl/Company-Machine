# 已知问题统一登记

更新时间：2026-11-24  
审查基线：`main`，Bun/TypeScript 活动路径

本登记只收录已有代码或历史验收证据支持的缺陷。验证覆盖、待确认风险和无法从当前证据确认的推测不单列为缺陷。

状态含义如下。

- `open/current` 当前活动源码可以直接定位，尚未修复。
- `open/replay` 历史证据或旧实现已登记，需要在当前 Bun 基线重放后决定是否仍存在。
- `resolved` 只有修复、针对性回归和闭环验收全部完成后才能使用。

## 当前源码已确认

| ID | 优先级 | 领域 | 问题与影响 | 证据 | 状态 |
|---|---|---|---|---|---|
| ASYNC-001 | P0 | 异步安全 | async 控制面没有 Authorization、CSRF、角色和业务范围校验。备份、业务系统、运行、密钥、Foreman 与事件接口可匿名访问。 | `backend/src/async-server.ts:76-87,96-110,422-475` | resolved |
| ASYNC-002 | P0 | 状态完整性 | UnitRun complete 接口不校验 run/unit 归属、owner、当前状态或状态白名单，可伪造完成并注入任意输出。 | `backend/src/async-server.ts:416-420`; `backend/src/async-db.ts:915-933` | resolved |
| ASYNC-003 | P1 | 执行器 | async OperatorCoordinator 将 Machine 直接标记为 blocked，也没有 DAG predecessor、边和输入调度。包含 Machine 的业务系统无法完成。 | `backend/src/async-coordinators.ts:232-294`; `backend/src/async-db.ts:179-183` | resolved |
| ASYNC-004 | P1 | 运行输入 | async 创建 BusinessRun 不接收 inputs，所有 unit run 固定写入空输入。必填物料无法进入异步运行。 | `backend/src/async-server.ts:385-401`; `backend/src/async-db.ts:619-637` | resolved |
| ASYNC-005 | P1 | 运行终态 | async 业务系统没有可执行单元时仍创建 queued run，之后没有单元可以推进，运行永久停留在 queued。同步路径会创建 failed 终态。 | `backend/src/async-db.ts:619-637`; `backend/src/db.ts:756-780` | resolved |
| ASYNC-006 | P1 | Webhook | async 投递失败后只写 queued 和 next_attempt_at，没有定时调度，失败投递不会自动重试，恢复和人工 retry 还缺少 in-flight 去重。 | `backend/src/delivery-webhooks.ts:255-286` | resolved |
| ASYNC-007 | P1 | Ingress | 每次请求都新建 AsyncIngressService，实例级 accepted Map 被重置，rate limit 不能跨请求累计。 | `backend/src/async-server.ts:83-87`; `backend/src/ingress.ts:125-155` | resolved |
| ASYNC-008 | P1 | Ingress | 创建 materializing 请求后，Blob、Artifact、Run 或状态更新任一环节失败都会留下悬挂记录。相同幂等键之后会被当作 duplicate，无法恢复。 | `backend/src/ingress.ts:157-164` | resolved |
| ASYNC-009 | P1 | Ingress | retry 只修改状态，不重新物化、不重建 Run、不派发。cancel 只修改入口状态，不联动 BusinessRun 和 UnitRun。 | `backend/src/ingress.ts:146-147` | resolved |
| ASYNC-010 | P1 | 项目接入 | 前端文件上传使用 multipart，async server 只调用 request.json，异步 Intake 无法接收上传文件。 | `frontend/src/api.ts:126-139`; `backend/src/async-server.ts:18-21,290-295` | resolved |
| ASYNC-011 | P1 | 资源闭环 | async 没有 secret value、rotate、deny、revoke 路由。ready 只改数据库状态，不写 SecretProvider、不审计、不唤醒等待运行。 | `backend/src/async-server.ts:465-475`; `backend/src/async-db.ts:749-775` | resolved |
| ASYNC-012 | P1 | Harness | Harness verify 只追加 requested 事件，没有执行 verifyHarness、超时、并发去重或 completed/failed 持久化。 | `backend/src/async-server.ts:232-237` | resolved |
| ASYNC-013 | P2 | 可观测性 | async bootstrap 将运行汇总、Foreman 轮次、资源状态和宪法状态固定为空或 unavailable，资产分页也忽略 older 游标。 | `backend/src/async-server.ts:168-210` | resolved |
| ASYNC-014 | P2 | 实时反馈 | 前端订阅 async SSE 时没有发送 Accept: text/event-stream，async server 会返回 JSON 列表。运行和 Foreman 状态不会实时更新。 | `frontend/src/api.ts:184-188`; `backend/src/async-server.ts:422-455` | resolved |
| ASYNC-015 | P1 | 图一致性 | async 图更新没有调用 DAG、节点归属和边类型校验，可以保存循环、悬空节点或跨系统图。同步路径有对应校验。 | `backend/src/async-server.ts:270-283`; `backend/src/async-db.ts:396-403`; `backend/src/server.ts:1013-1015` | resolved |
| ASYNC-016 | P1 | 数据归属 | async 项目创建和图写入缺少系统归属、节点归属和引用存在性检查，已确认可以写入悬空 project 和循环 graph。数据库也没有对应外键。 | `backend/src/async-server.ts:261-288`; `backend/src/async-db.ts:211-226` | resolved |
| ASYNC-017 | P2 | 对话事务 | async talk feedback 先创建 Improvement，再独立 enqueue Foreman Talk。后一步失败会留下没有对话和处理者的孤立 Improvement。 | `backend/src/async-server.ts:190-200` | resolved |
| ASYNC-018 | P2 | Harness 绑定 | async Operator 找不到 unit 指定 Harness 时会静默回退到任意 Operator profile，按 profile id 命中时不检查 role。 | `backend/src/async-coordinators.ts:242-249` | resolved |
| ASYNC-019 | P2 | 错误契约 | async 顶层异常直接返回截断后的 error message 和 500，缺少脱敏、稳定 code、detail 和恢复动作。 | `backend/src/async-server.ts:477-480` | resolved |
| ASYNC-020 | P1 | 运行恢复 | async retryBusinessRun 只把状态重置为 queued，`/runs/:id/retry` 不调用 operator dispatcher，重试运行无人执行。 | `backend/src/async-server.ts:408-414`; `backend/src/async-db.ts:905-912` | resolved |
| ASYNC-021 | P2 | 运行状态 | failed 运行调用 dispatch 原先返回成功，但不会重置失败单元或形成可执行队列，调用方会误以为运行已重新派发。 | `backend/src/async-db.ts:981-984`; `backend/src/async-server.ts:886-902`; `backend/tests/async-server.test.ts` | resolved |
| ASYNC-022 | P2 | 生命周期 | async claim/complete 只更新 unit_runs 和 business_runs，不同步 business_units 生命周期，图投影和资源状态会长期显示 pending 或 ready。 | `backend/src/async-db.ts:687-694,915-933` | resolved |
| ASYNC-023 | P2 | Foreman 观测 | async Foreman claim、complete、cancel 直接更新数据库，不追加状态事件，SSE 和 UI 无法观察状态迁移。 | `backend/src/async-db.ts:852-863,882-886` | resolved |
| ASYNC-024 | P1 | Foreman 恢复 | async Foreman 只派发 queued 消息，没有 stale claimed 重排队、租约或 fence。进程在 claimed 状态崩溃后，消息会永久停留在 claimed。 | `backend/src/async-coordinators.ts:144-157`; `backend/src/async-server.ts:55-74` | resolved |
| ASYNC-025 | P1 | Operator 恢复 | async Operator claim 后变为 running，进程崩溃后没有 stale running 重置、owner 或 lease。重启不会重新处理，BusinessRun 会永久停留在 running。 | `backend/src/async-coordinators.ts:235-249`; `backend/src/async-db.ts:687-694` | resolved |
| ASYNC-026 | P1 | 资源恢复 | async Operator 收到 operator.signal 后只记录 signal 并派发 Foreman，不把 UnitRun 置为 waiting_resources，也没有 resume callback 或重新派发路径。 | `backend/src/async-coordinators.ts:281-285` | resolved |
| ASYNC-027 | P1 | 产物一致性 | async Operator 原先在收到 record 事件时立即提交 Artifact，UnitRun 终态随后单独提交。Harness 失败或进程在完成前退出时，失败尝试会留下已封存且未与成功 UnitRun 原子绑定的业务产物，业务资产面会把它当作可用记录。相同 project+ref 的重试已具备幂等复用，原先“必然插入独立 Artifact”的表述不成立。 | `backend/src/async-coordinators.ts:119-147,350-374`; `backend/src/async-db.ts:573-603,1007-1038`; `backend/tests/async-db.test.ts` | resolved |
| DELIVERY-001 | P2 | 重试调度 | delivery recover 查询 queued/delivering 时忽略 next_attempt_at，进程启动会绕过 backoff 立即重发未到期投递。 | `backend/src/db.ts:500-502`; `backend/src/async-db.ts:1125-1127` | resolved |
| DELIVERY-002 | P2 | 配置校验 | async Webhook PATCH 直接合并并写入 target_url、event_types 等字段，只在 create 时做 URL、事件和参数范围校验。 | `backend/src/delivery-webhooks.ts:275-279` | resolved |
| FOREMAN-001 | P1 | 所有权恢复 | 同步 Foreman stale claim 恢复时直接把旧 claim 改回 queued，没有 lease generation 或 claim token。旧 worker 仍可继续执行 mailbox 副作用，与新 worker 重复处理。 | `backend/src/server.ts:487-499`; `backend/src/db.ts:2012-2035` | resolved |
| OPERATOR-001 | P1 | 跨平台恢复 | Operator interrupted-run 回收依赖 Linux procfs。Windows 或非 Linux 上 owner scope 为空时直接跳过，进程崩溃后的 running UnitRun 不会回收或重排队。 | `backend/src/operator.ts:140-147`; `backend/src/unit-run-owner.ts:10-22` | resolved |
| BACKUP-001 | P1 | 恢复一致性 | SQLite restore 只清理少数 host-state 表，没有清理 unit_run_owners、machine_attempts 和 Foreman claimed 状态。恢复目录会保留旧 owner、attempt 和 claimed 状态。 | `backend/src/backup.ts:518-530` | resolved |
| SERVICE-001 | P1 | Service 形态 | legacy Runner 对 Source 工位绑定的 service machine 直接抛 FORM_UNSUPPORTED，仓库没有 ServiceGateway 实现。规格要求的服务型工位生产执行链没有闭合。 | `backend/src/legacy/runner.ts:130-136,370-381`; `backend/src/legacy/service-gateway.ts`; `backend/src/station-cli.ts:529-537`; `spec/system/gateway.md:162-193` | resolved |
| SERVICE-002 | P1 | Service 实例 | Registry 可以声明 `runtime.instance=pooled` 或 `resident`，但当前 Runner 没有 Instances、租借、reset、清理、健康恢复或旧句柄围栏实现。配置这些实例形态时不会按规范复用和隔离服务状态，业务任务无法形成可靠的实例生命周期闭环。 | `backend/src/legacy/runner.ts:342-381`; `backend/src/legacy/instances.ts`; `spec/system/instances.md:188-209,305-375`; `spec/system/continuity.md:279-283` | resolved |
| ASYNC-028 | P0 | 异步范围与角色 | scoped principal 的项目、运行、UnitRun、Ingress、Delivery、Secret、Talk、Foreman 和 Operator Signal 路由曾按 ID 直接读写，viewer 也能执行控制面写操作。可跨业务系统读取或推进运行，并修改其他项目资源。 | `backend/src/async-server.ts:220-276,287-349,613-819`; `backend/tests/async-security.test.ts` | resolved |
| ASYNC-029 | P0 | 异步系统级范围投影 | project-only principal 仍可通过业务系统级和 Web 聚合入口看到或操作同系统其他项目的 units、graph、runs、conversions、Ingress、Delivery、Improvement、Secret、Operator Signal、Foreman inbox、资产和 runtime 控制资源。系统详情与聚合接口会造成跨项目数据泄露，系统级写入口会越权修改共享业务系统。 | `backend/src/async-server.ts:234-273,411-540,584-887,984-992`; `backend/tests/async-security.test.ts` | resolved |
| SYNC-001 | P1 | 范围隔离 | 有项目范围但没有系统全范围的 scoped token，部分 Web 聚合和图接口只要该项目属于系统就被视为可访问整个系统。已复现 project-only token 读取包含未授权项目节点的 Web graph。 | `backend/src/server.ts:118-121,852-856` | resolved |
| SYNC-002 | P1 | 范围投影 | project-only token 被加入业务系统集合后，visibleProjectIds 会按系统返回全部项目。已复现 assets/page 返回未授权项目 Artifact。 | `backend/src/server.ts:127-142,165-181` | resolved |
| UI-001 | P1 | 业务运行 | Web 运行界面没有输入物料选择，始终提交空 inputs。必填输入业务只能进入失败或阻塞。 | `frontend/src/App.tsx:483-490`; `frontend/src/api.ts:100-108` | resolved |
| UI-002 | P1 | Registry Line | Registry Line 被投影成 workarea，前端却把所有 workarea 当 BusinessSystem，运行、Conversion 和添加项目请求会访问错误 API。 | `backend/src/server.ts:2236-2266,2432-2466`; `frontend/src/App.tsx:535-536` | resolved |
| UI-003 | P2 | Intake | Intake 成功后不关闭、不清空表单，用户可以重复提交相同项目，成功结果也没有明确项目状态跳转。 | `frontend/src/App.tsx:547-563` | resolved |
| UI-004 | P2 | SSE 恢复 | SSE 断线、401 或配置错误后每秒无限重试，没有退避、终止或重新认证动作。 | `frontend/src/api.ts:184-216` | resolved |
| DEPLOY-001 | P2 | 发布一致性 | systemd 直接提供 Git 跟踪的 frontend/dist，verify:bun 不执行 Web 构建，也不检查 dist 与源码一致。源码更新而 dist 未重建时，服务继续提供旧 bundle。 | `deploy/mao-control-plane.service:12-15`; `tools/harness.ts:93-106` | resolved |

## 历史问题，需要当前基线重放

| ID | 来源 | 当前处理 | 状态 |
|---|---|---|---|
| M17-H/G/E/F | `plan/evidence/m17/closure.yaml` 与 `plan/journal/2026-11-16-*` | 保留原编号，逐项在当前 Bun、真实入口和 live 见证中重放。不能用设计映射替代修复证据。 | open/replay |
| DOC-001 | `docs/*/runtime.md` 2026-11-13 已知缺口 | 文档曾声称 receipt/source CLI、cache 和部分 ServiceGateway 缺失。各语言运行文档已同步标注这些历史缺口在当前 Bun 基线已解决。 | resolved |
| EVID-001 | `plan/evidence/m17/README.md`、`closure.yaml` | M17 仍是 design_frozen，真实 live witness 和生产修复状态需要重新生成实际证据。 | open/replay |

本轮历史重放记录如下。归档 Python 实现通过临时注入当前共享 Registry 夹具后，M17-01、M17-02、M17-04、M17-06、M17-08 离线场景、M17-09、M17-10、M17-11、M17-12 和 M17-13 的精确测试。归档目录本身缺少原始 `spec`、`registry-m2` 和安装环境，直接运行会在收集阶段失败，注入的夹具只用于重放，不改变归档源码。M17-08 的真实 C10 见证仍被授权状态阻断，现有授权文件的到期时间为 2026-11-18，且缺少本次 live 资格和产品见证，因此 M17-H/G/E/F 与 EVID-001 继续保持 `open/replay`。

登记边界复核如下。`ASYNC-001` 至 `ASYNC-029`、同步范围、交付、Foreman、Operator、备份、Service、UI 和部署条目均有当前源码定位或已重放的业务行为证据，保留在缺陷登记中。`DOC-001`、`EVID-001` 和 `M17-H/G/E/F` 属于文档、历史验收或 live 证据状态，继续单列追踪，不计入当前 Bun 源码缺陷数量。已确认的 P2 可观测性和恢复反馈问题即使不阻断主运行，也曾造成实际状态不可见、恢复动作缺少稳定契约或前端业务反馈失效，因此保留为已修复缺陷记录。

## 2026-11-24 复核与修复结论

本轮复核确认登记中的问题都有当前代码或历史验收证据，未发现应删除的虚假条目。已标记 `resolved` 的条目均完成针对性代码修复和回归测试。`ASYNC-021` 的状态门禁和 `ASYNC-027` 的产物原子性已通过当前 Bun 回归复现并修复。新增的 `ASYNC-028` 和 `ASYNC-029` 已完成范围和角色隔离修复并通过跨项目回归。`SERVICE-001` 的 submit、poll、fetch、OpenAPI 工具清单、健康检查和生产 Runner 接线已经闭环。`SERVICE-002` 已接入 pooled/resident Instances、持久实例表和生命周期事件、跨进程恢复、健康检查和退避、旧句柄围栏、调度准入、实例管理 CLI，以及 `factoryctl emit` 到 Runner/Gate/Warehouse 的产出链路。历史重放项仍保持 `open/replay`，因为缺少当前 Bun 真实入口或生产见证。

已完成的异步闭环包括认证、CSRF、范围隔离、UnitRun 会话围栏、DAG 前置调度、Machine 默认执行、输入物料、无执行单元失败终态、Ingress 幂等失败恢复与取消联动、multipart Intake、SecretProvider 生命周期、Harness 实际验证、Webhook backoff、Foreman/Operator stale recovery、Foreman claim fencing、产物幂等、生命周期投影、同步 Web 范围过滤、前端输入选择和 SSE 恢复策略。

`ASYNC-013` 已闭环。异步 bootstrap 现在读取治理配置和 Registry 当前版本，提供运行、Foreman、资源和资产 older 游标状态。`SERVICE-001` 和 `SERVICE-002` 已闭环。SERVICE-002 的定向回归覆盖实例复用、reset 隔离、持久生命周期事件、调度容量和本地驻留进程，完整 `bun run verify:bun` 通过。

本轮定向回归覆盖异步协调器、异步数据库、异步服务、安全、Ingress、Webhook、备份、同步范围和 Foreman fencing。最终 `bun run verify:bun` 已通过，包含 609 项 Bun 验收、18 项策略回归、719 项 MRL 一致性、后端与 Web TypeScript 检查和生产 Web 构建。

## Python 生产路径退役

Python 已全量退役。活动生产入口统一为 Bun/TypeScript，Python 兼容入口、`removed/python/`、M17 Python witness、live image 目录和相关版本清单均已从工作树移除。活动策略拒绝 `backend/`、`tools/` 或 `tests/` 下的 Python 文件。需要复核旧实现时通过 Git 历史查看。

