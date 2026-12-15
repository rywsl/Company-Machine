# 测试分层与夹具（testing.md）

## Machine 唯一产出验收

验收必须覆盖 Operator 直接输出 `mao.record`、写产物暂存目录、调用 Artifact API 和提交未绑定 Machine 的 UnitRun 输出时的拒绝行为。Machine 工具返回 `products` 时，测试校验原子收货、文件授权、Machine provenance、幂等重试和 private revision 绑定。

> 规范性文档，M1。任务：**M1-10**。
> 本文件描述**已经存在**的替身、夹具 Registry 和测试镜像。不要改它们的文件名或契约来迁就新测试。
> **M12/M13 增补**：`tests/fakes/fake_agent.ts` 的续接、对话历史、`by_turn`、`usage` 增补见 `agents.md` 4.7（M13）。冲突时以新规范为准。

---

## 1. 目的与范围

`bun run verify:bun` 在 Web 类型检查和发布构建前执行 `bun test ./frontend/tests/`。归档续传回归使用本地 HTTP 处理器和模拟浏览器存储，检查相同内容改名续传、首尾字节相同但正文不同的文件隔离以及安装后的实际业务数据。

**做什么**

- 固定 M1 验收测试怎么分层、用哪些替身、夹具 Registry 里有什么、测试镜像怎么建。
- 端到端测试在 Bun 注入替身和 Podman/Kiri 容器下跑同一个业务单元，结果的记录摘要与 lineage 一致。

**不做什么**

- 不把测试镜像的构建放进 `harness gate`。镜像由人按第 5 节预先构建。
- 不新增第三方测试库。

---

## 2. 依赖

`tests/fakes/`、`tests/fixtures/registry-m1/`、`tests/fixtures/images/`、`tools/build_test_images.ts`。这些路径受保护。

---

## 3. 接口

```ts
function renderRegistry(destination: string, options?: { images?: Record<string, string> }): Promise<string>
function localCommands(): Record<string, string[]>
function imageIds(executable?: string): Promise<Record<string, string>>
```

这些函数在 `tests/fakes/fakelib.ts`，不是业务控制面的公共 API。Bun 验收测试可以 import 它们。

---

## 4. 数据格式

### 4.1 `fake_agent.ts`

命令行模仿 Claude Code 无头模式：`fake-agent -p TASK [--append-system-prompt TEXT] [--output-format stream-json] ...`。其余参数忽略。

脚本查找：`FAKE_AGENT_SCRIPT`，否则 `$FACTORY_IN/task/task.json`。字段：`cost_usd`、`turns`、`default`、`attempts`。动作有 `write`、`copy`、`delete`、`require`、`ctl`、`sleep`、`cost`、`emit`、`garbage`、`echo_task`、`exit`。路径前缀 `/factory/in`、`/factory/out`、`/factory/ctl`、`/workspace` 按对应环境变量替换。stdout 是 stream-json，最后一条是 `type=result`。

M5 起增加的动作与规则（`supervisor.md` 第 7 章）：`run`（执行 argv，可存输出）、`mcp`（经 Bun `factory mcp` 调用工具）；脚本有 `roles` 且 `FACTORY_ROLE` 在其中时按角色取动作。说明以 `tests/fakes/fake_agent.ts` 的文件头为准。

`fake_llm.ts`（M6）：脚本化的模型上游，实现 Anthropic Messages 与 OpenAI Responses 的最小子集，供真实 CLI 在测试里使用（`runtimes.md`、`live.md` 第 7 章）。它记录每个请求的路径、模型、请求头、轮次与工具结果，测试用这些记录断言秘密没有进入沙箱。

### 4.2 夹具工具

| 脚本 | 契约 |
|---|---|
| `upper_text.ts` | `upper-text IN OUT`。行 `#fail` 退出码 3；`#slow` 先睡 30 秒；`#keep-lower` 不转大写。由 Bun 执行 |
| `count_text.ts` | validator。接受时 stdout 是 `chars`、`lines`、`has_lower`。拒绝退出码 1。用法错误退出码 2 |
| `check_task.ts` | validator。接受时 stdout 是 `{"steps": N}`。拒绝退出码 1。用法错误退出码 2 |

### 4.3 夹具 Registry

`tests/fixtures/registry-m1/`：类型 `note`、`note.text`、`task`；机器 `toolbox`、`studio`；工位 `upper`、`writer`；runtime `script`、`fake-agent`。宪法副本必须与 `spec/mrl/constitution/invariants.mrl` 逐字节相同。镜像 digest 是占位值，Docker 测试用 `render_registry(..., images=...)` 替换。

---

## 5. 行为

### 5.1 构建镜像

```bash
bun run build:test-images
```

构建 `mao-test/tool`、`mao-test/studio`、`mao-test/operator`。上下文来自 `tests/fixtures/images/<名字>/`，并复制 `tests/fakes/`。复制时把文本文件的 CRLF 换成 LF。Linux Kiri 的构建和镜像检查使用与控制面相同的 Unix 套接字。构建通过 Kiri 提供的经典 Docker build API 提交。

`--save-to DIR` 为选中的每个夹具导出一个 Docker 格式的镜像归档。`--load-from DIR` 将归档装入所选引擎后检查夹具标签和摘要，供同架构的构建主机和无桌面 Kiri 主机之间传输。`--build-timeout SECONDS` 可覆盖经典 Kiri 构建的 300 秒默认时限。实机验收在探测引擎前检查 Registry 夹具所用的 `Bun.YAML` 接口，缺失时报告当前 Bun 版本。

在实际容器引擎上运行工位验收：

```bash
MAO_CONTAINER_RUNTIME=kiri bun run build:test-images
MAO_CONTAINER_RUNTIME=kiri bun run tools/verify-runtime.ts
```

设为 `podman` 可以复用同一套验收。夹具在 UID 10001 下执行，核对只读输入和已安装的 `factoryctl`，并经文件邮箱完成预检和自动审批。宿主收货后核对封存内容、Gate facts 和来料血缘。失败保留临时工厂目录和日志以供复查。

在 Linux 宿主上通过实际容器引擎运行厂长验收。

```bash
MAO_CONTAINER_RUNTIME=kiri bun run build:test-images --only operator
MAO_CONTAINER_RUNTIME=kiri bun run tools/verify-runtime.ts --foreman
```

Kiri 厂长验收必须在 Linux 进程中执行。验收前用 `MAO_CONTAINER_RUNTIME=kiri bun run factory runtime doctor` 确认 headless Unix socket、Linux 容器平台和 Docker API 均可用。Windows Podman 只覆盖工位路径，不能作为容器厂长邮箱的实机证据。

设置 `MAO_CONTAINER_RUNTIME=podman` 可复用这套验收。容器内的 Bun 夹具通过厂长邮箱登记仓库、查询 Operator 和 Machine、保存 产线，并为登记的项目申请一个必需密钥。重复申请应复用同一记录。夹具再把第二个仓库加入同一业务系统并读取四个基础单元。随后通过项目接收入口提交文件夹和私有 CAS 上传文件，验证两项来源的挂载只读、交付字节正确、该轮无法登记其他仓库，以及会话结束时邮箱和暂存文件已清理。夹具通过官方 CLI 的 JSONL 适配器返回回复，运行时无需模型凭证。

同一命令执行两个 Operator。上游暂存二进制产物并通过官方 CLI 的 JSONL 适配器声明文件。宿主核对 CAS 摘要、项目下载权限和所属业务系统。产线 后继读取只读挂载并核对文件字节，结束后检查临时目录已清理。

厂长验收还会把登记的业务系统导出为业务包，在独立买方根目录完成静态校验和导入。买方不会继承卖方的运行队列、Harness 配置、来源主机路径或凭据值，项目密钥请求重新处于 `requested` 状态。随后买方只配置新的官方 Harness 镜像，创建一次业务运行，先让上游 Operator 读取导入包中的 CAS 物料，再让 产线 后继读取上游新产物。Kiri Linux headless 与 Podman 均需通过这条路径，且验收结束后只保留买方 CAS，来源暂存和 Operator 物料暂存全部清理。

### 5.2 端到端

活动 Bun 测试在 `backend/tests/legacy-runner.test.ts` 中用 `LocalProvider` 执行 `upper` 工位，检查已封存的输入、脚本执行和输出封存。业务 Harness 在容器启动前的就绪检查由 `backend/tests/business-runtime.test.ts` 覆盖。验证实际容器时，`MAO_CONTAINER_RUNTIME` 选择引擎，`imageIds` 提供已构建夹具的镜像 ID。用同一工位比较正文和 facts，Bean ID 可随规范化后的文件字节变化。

---

## 6. 错误

本文件不登记新的运行时错误码。夹具脚本的退出码就是契约：0 接受，1 拒绝，2 用法或设施，3 是 `upper_text` 的内容失败。

| 错误码 | 触发条件 | detail |
|---|---|---|
| `FIXTURE_IMAGE_MISSING` | 仅测试代码在 `MAO_REQUIRE_DOCKER=1` 且镜像不存在时抛出 | `name` |

这个码可以只出现在测试里。若登记进 `mao.errors.CODES`，就必须在本文件用反引号写出。默认不登记，测试直接失败并打印镜像名。

---

## 7. 验收测试

### 7.1 活动 Bun 验收

`bun run verify:bun` 校验系统规范章节、MRL 诊断码与标准库说明、工厂内核声明以及本表与活动测试目录之间的双向映射。校验实时输出测试进度，并按文件和用例名称索引 Bun 的 JUnit 报告。任何失败、跳过、待办或遗漏文件都会使验收失败。该命令还运行后端与 Web 的 TypeScript 检查，以及 `spec/mrl/conformance/` 中的 719 项一致性用例。通过的用例须覆盖全部内核诊断码，并实际触发全部 85 条内核诊断规则。

| 文件 | 验证 |
|---|---|
| `backend/tests/api.test.ts` | 业务系统和项目接收、密钥保险箱与资源恢复、source-tool 资源就绪后的 UnitRun 恢复、资产限量与归档排序、对话入队及取消、SSE 分页回放与跨进程写入 |
| `backend/tests/prompt-catalog.test.ts` | 独立 UI/提示词语言默认值、校验和英文提示词渲染 |
| `backend/tests/storage-providers.test.ts` | 默认本地 provider 选择、远程生产状态的同步 `createApp` 拒绝、OpenBao KV/Transit HTTP 边界、S3 凭据错误、幂等读写与回滚删除、同步生产状态 provider 注入兼容，以及本地应用 provider 状态投影 |
| `backend/tests/storage-bun-sql.test.ts` | Bun 原生 SQLite/PostgreSQL/MySQL 连接池、Promise-only 异步数据库边界、异步事务、占位符转换、MySQL 保留标识符转义、迁移、provider fail-closed，以及异步工厂不构造同步 CLI SQL provider 的静态门禁 |
| `tools/sql-compatibility-harness.ts` | 真实 SQLite、PostgreSQL、MySQL provider 的异步服务启动、HTTP 健康检查、连接校验、重复 schema 初始化、迁移摘要和版本、表与索引统计、参数安全、幂等 BusinessRun、Artifact/Material、事件追加、并发序号分配、HMAC Ingress、Bearer 二进制 CAS 摄入、Ingress 重放保护、Delivery Webhook 失败重试、交付回执、Promise-only AsyncRunRepository、AsyncWarehouse、AsyncReceiptRepository、AsyncApprovalRepository、AsyncSchedulerRepository、AsyncLineRunner、AsyncJobCache 的 Job/Run、CAS/封存/血缘/物化、审批、调度、缓存和校验路径。动态异步路径还验证 Map 展开与 max_parallel 恢复、Subline 父子 Run、Until 迭代恢复和 Planner 冻结计划挂接、Registry 脚本工位从入队到封存输出的执行，以及通过同步 StateDatabase 注入的 Legacy JobStore、RunStore、LineRunner、Warehouse、ReceiptStore、TriggerEngine 和 Scheduler/Sink smoke。每个真实 provider 应达到 54 项测试和 52 条业务路径。真实 provider 不可用时失败且不产生隐藏 skip |
| `backend/tests/async-db.test.ts` | Promise-only AsyncBusinessStore 的业务系统、项目、业务单元、物料、Run、密钥申请、对话、Foreman 队列和事件事务。覆盖厂长开单的可信来源、终态事件绑定和两个连接恢复同一封结果 |
| `backend/tests/secret-validator.test.ts` | 固定非 LLM 项目密钥 validator 的 Vault 回读、验证摘要、失败后卡片重开与成功后请求可用，覆盖同步和异步控制面 |
| `backend/tests/managed-browser.test.ts` | 托管 Chrome 默认关闭，复用已安装版本，持久化账号并校验目标地址。配置 `MAO_TEST_CHROME` 后用真实 Chrome 验证正式 Chrome 定位与版本固定、普通浏览无头桌面指纹（`navigator.webdriver`、User-Agent、屏幕/窗口关系）、headed 授权探针指纹、国内/国外下载镜像选择、登录、弹出标签页、高分屏截图、连续投影及断开后的页面操作、账号隔离与重启恢复；`MAO_TEST_ZHIHU=1` 时实时验收知乎问题页正常内容 |
| `backend/tests/capability-resolution.test.ts` | 同步和异步 SANDBOX_GRANT_UNSUPPORTED capability resolution 的结构化动作、运行恢复和无镜像权限边界 |
| `backend/tests/constitution-action.test.ts` | 同步和异步 Constitution 修改申请卡片、结构化选项和治理边界，不直接写入 Registry |
| `backend/tests/constitution-governance.test.ts` | 核对宪法草案、发起人、原子签批、生效基线及历史记录迁移 |
| `backend/tests/factory-maintenance.test.ts` | 独立宿主日志、受管服务恢复与发布探针 |
| `backend/tests/management-capabilities.test.ts` | 厂长邮箱、CLI 和 Web 管理能力目录与实际操作契约一致 |
| `backend/tests/foreman-skill.test.ts` | Foreman 专属按需 skill 分片、精确邮箱请求协议、原子请求 helper 及 Foreman/Operator skill 隔离 |
| `backend/tests/operator-configuration-preflight.test.ts` | 同步与异步服务在无运行时检测共享配置影响，派发受影响工位，核对修复结果 |
| `backend/tests/operator-credential-delegation.test.ts` | 具名工位分配、端点及模型授权与撤销 |
| `backend/tests/operator-faults.test.ts` | 故障去重、丢失通知补建、显式重试和产物验证 |
| `backend/tests/fault-wait-api.test.ts` | 定时复查的取消回执、访问权限、CSRF、过期请求和幂等性，以及历史复查日志的项目隔离、游标分页与 SSE |
| `backend/tests/operator-experience-review.test.ts` | 厂长巡检开关与恢复、逐次取消、空闲跳过、业务变更唤醒与打印产物回执 |
| `backend/tests/operator-skills.test.ts` | 工位自存技能、独立运行验证、并发试用与授权分享 |
| `backend/tests/operator-tools.test.ts` | Bun 工具发现、离线打印与尝试所有权 |
| `backend/tests/legacy-async.test.ts` | Promise-only AsyncJobRepository 的 Job 创建、状态迁移、领域错误恢复和并发事件序号 |
| `backend/tests/legacy-async-runs.test.ts` | Promise-only AsyncRunRepository 的计划摘要、Run/Node 读取、状态迁移、事件和并发序号 |
| `backend/tests/legacy-async-warehouse.test.ts` | Promise-only AsyncWarehouse 的 CAS Bean 登记、封存幂等与 facts 冲突、血缘遍历、文件物化和 SQLite provider 校验 |
| `backend/tests/legacy-async-receipts.test.ts` | Promise-only AsyncReceiptRepository 的 claim 幂等、publish、settle、void、list 和失败回执状态边界 |
| `backend/tests/legacy-async-approvals.test.ts` | Promise-only AsyncApprovalRepository 的 request 幂等、payload 脱敏、决定和超时状态边界 |
| `backend/tests/legacy-async-scheduler.test.ts` | Promise-only AsyncSchedulerRepository 的队列、claim/release、死信、Bean pending、触发游标、Bean fire 去重和 cron fire 边界 |
| `backend/tests/legacy-async-line-runner.test.ts` | Promise-only AsyncLineRunner 的节点依赖、Job 提交、Job 结算和 Run 输出闭环 |
| `backend/tests/async-kernel.test.ts` | Promise-only Registry 快照、实际脚本工位、Gate、封存、重开后的恢复、业务物料文件授权及金丝雀开单重检和幂等重放 |
| `backend/tests/legacy-async-cache.test.ts` | Promise-only AsyncJobCache 的绑定、封存 Job 命中和 Bean 失效边界 |
| `backend/tests/async-portability.test.ts` | Promise-only 业务包导出与导入的 ID 重映射、graph/lineage/file grant 重写、历史 Run 不入队、SecretProvider 脱敏、事务失败回滚和 BlobProvider 新对象清理 |
| `backend/tests/db-portability.test.ts` | 同步 Repository 在 SQLite 方言边界上的参数绑定、事务和动态标识符安全回归 |
| `backend/tests/async-server.test.ts` | Promise-only async server 的业务系统、项目、Talk、Foreman、平台备份、异步入站和幂等运行 HTTP 路由闭环 |
| `backend/tests/async-security.test.ts` | Promise-only async 控制面 Bearer 身份认证、CSRF 写请求约束、公开 Ingress、业务系统范围隔离及 Run 证据的项目范围和凭据边界 |
| `backend/tests/objective-authority.test.ts` | 工位契约和目标授权、密钥拒绝、恢复泵生成只读发现资产、事件水位、跨连接预算竞争和 UTC 日界 |
| `backend/tests/objective-rules.test.ts` | 目标规则的有限事实求值、成功率阈值、预算请求创建和事件去重 |
| `backend/tests/objective-source-closure.test.ts` | 远程目标历史的 CAS、冻结 Registry 和 Vault 引用校验，隔离源读取配置与目标配置 |
| `backend/tests/objective-source-release.test.ts` | 远程目标源端释放、暂停及未收尾检查、移交标识重放、并发放行和独立目标恢复代次 |
| `backend/tests/job-evidence-assets.test.ts` | 工位证据资产登记和读取、Job Gate 封存与物料引用、重复登记、密钥与缺引用拒绝 |
| `backend/tests/objective-plan.test.ts` | 目标计划结构、资产与执行来源、Registry 授权交集、已封存物料、认领围栏、重复提交及阻塞周期结案 |
| `backend/tests/m17-witness.test.ts` | M17 配置预检、终态见证的输入范围和固定镜像、真实 Bun 子进程证据、事件水位和协议快照校验 |
| `backend/tests/m17-live-resources.test.ts` | 固定提交的见证资源清单、单格与四格的产线依赖、资格凭据引用、缺资源及拒绝结果中的私密值 |
| `backend/tests/objective-dispatch.test.ts` | 固定 Worker 运行时、跨连接认领、单次 Run 绑定、Job 来源、预算保留和结算、终态及撤销拒绝 |
| `backend/tests/objective-worker-mcp.test.ts` | 经离线 Worker 注册 MCP，按 ACP 会话及工具消耗单次授权，拒绝越权参数与其他 Run，重放开单并读取已持久化终态 |
| `backend/tests/objective-evaluation.test.ts` | 受控 Job 证据、实际脚本和 Gate、来源链与事实校验、收尾租约接管和原子结算 |
| `backend/tests/objective-worker.test.ts` | 两个异步入口的离线发现、Worker 开单、Registry 实际脚本工位、唯一 Run 及 Foreman 契约结案 |
| `backend/tests/async-coordinators.test.ts` | 默认 Promise-only Foreman/Operator 执行器、官方 Harness 会话回执、缺失 Harness 时 queued waiting 以及配置后的自动恢复 |
| `backend/tests/async-foreman-control.test.ts` | 反馈与厂长轮次关联、幂等创建改进运行、修订生效、精确终止和重派 |
| `backend/tests/ingress.test.ts` | 认证入站 Webhook、JSON Material、幂等重复请求、BusinessRun 触发、二进制 CAS、文件下载和 AsyncIngressService Repository 边界 |
| `backend/tests/delivery-webhooks.test.ts` | Delivery Webhook HMAC 签名、状态持久化、失败重试和取消，以及 AsyncDeliveryWebhookManager 通过 AsyncBusinessStore Repository 访问 SQL 的边界 |
| `backend/tests/backup.test.ts` | SQLite、CAS 与 Registry Git bundle 备份，检查原 ID、仓库与上传文件字节、Git 引用、凭据边界和损坏情况 |
| `backend/tests/platform-backup.test.ts` | `mao-platform-backup/1` 多业务系统导出、CAS 闭集、目标 provider 导入、业务标识重映射以及多系统事务失败回滚 |
| `backend/tests/business-records.test.ts` | 物料查询、业务 产线 迁移与长链环路校验、跨平台 URI 凭据脱敏，以及同一 Conversion 从 planned/running 幂等升级为 completed 的状态合并 |
| `backend/tests/business-runtime.test.ts` | 业务 产线 节点集合限定执行范围、Operator 来源只读交接、缺少来源工具时的 waiting_resources 和资源请求、暂存物料的成功登记和下游挂载、文件下载授权、超时清理、启动前的运行时就绪和容器 Operator 的 ACP 能力边界 |
| `backend/tests/business-resource-descriptors.test.ts` | 外部资源的 provider、认证方式、能力和绑定目标投影，以及 secret value 不进入资源描述 |
| `backend/tests/machine-exec.test.ts` | Machine 原生终端的 argv、cwd、stdin、原始输出和退出回执 |
| `backend/tests/machine-output-evidence.test.ts` | Machine 通用输出保留来源 URL、采集时间、授权状态、置信度和原始命令等证据字段 |
| `backend/tests/factory-run.test.ts` | 工厂级调试和启动模式、跨生产单元成功派发、冻结连线、重启恢复、重复完成和下游准入失败 |
| `backend/tests/business-recycle.test.ts` | 生产单元删除范围、二次确认、取消运行、授权隔离、恢复与 24 小时到期边界 |
| `backend/tests/async-business-recycle.test.ts` | 异步生产单元回收站、执行器停止、恢复授权及服务重启后的清理 |
| `backend/tests/business-purge.test.ts` | 同步与异步永久清除、外键顺序、共享记录与其他生产单元保护 |
| `backend/tests/recycle-executions.test.ts` | 删除正在运行的生产单元时中止脚本和 Registry 沙箱，恢复后保持旧运行已取消 |
| `backend/tests/business-graph-shadow.test.ts` | 同步和异步发布回放已封存物料，校验输入变化、未覆盖工位、预期改线与拒绝时的生效版本 |
| `backend/tests/production-architecture.test.ts` | 以物料/产物价值边界划分生产单元、隐含多阶段与多价值产物警告、空输入契约、AI bootstrap 的 script/program 替换目标、同步架构投影及产物 supersedes 血缘 |
| `backend/tests/business-graph-harness-shadow.test.ts` | 同步和异步发布的离线 Harness 样本、固定启动配置、输出摘要、重复执行、绑定变化后的证据失效及异步外部合成样本的授权和凭据隔离 |
| `backend/tests/material-files.test.ts` | 验证暂存普通文件、按摘要复用输入挂载、跨读取边界的密钥检测及临时文件清理 |
| `backend/tests/cli.test.ts` | Bun 工厂命令、生产远程 provider 的同步 CLI 拒绝和 async server 边界、平台备份 CLI 的创建、校验和恢复、登记仓库与读取生产单元 产线、只读 Registry 检查与用法、缓存查询和失效、跨 epoch 重建、从冻结快照恢复审批和调度运行 |
| `backend/tests/status.test.ts` | 工厂状态、按告警确定退出码、费用口径、Prometheus 文本及按活跃工位查询持久 Run 指标 |
| `backend/tests/business-package.test.ts` | 业务包 CLI 跨目录移交、平台隔离清单、字节闭包校验、生产导入失败后的 blob 回滚、未来保护 envelope 拒绝和已知密钥拒绝 |
| `backend/tests/business-bundle.test.ts` | 多生产单元选择性 ZIP bundle、共享 CAS 去重、成员文档闭包校验和跨主机 ID 重映射 |
| `backend/tests/archive-transfer.test.ts` | Web 分块上传回执、暂存凭据的验证和重试、安装前输入阻断、ZIP/TAR 安装结果恢复与幂等、过期清理保护已提交的凭据 |
| `backend/tests/archive-linked-git.test.ts` | Machine Git 历史中的已知凭据替换、未改内容保持原对象、提交和合并关系重写、分支与草稿引用及 Git 完整性校验 |
| `backend/tests/archive-json-strings.test.ts` | 分块处理 JSON 和 JSONL 字符串，保留未修改字节并处理跨块转义和无效输入 |
| `backend/tests/archive-linked-credentials.test.ts` | 编排数据与文件中保险箱关联值的去重、跨块替换、回填转义、正文键名、冲突和标签保护 |
| `backend/tests/external-archive.test.ts` | 使用冻结 Registry 声明的外部资源、脱敏与 CAS 摘要绑定、恢复与目标资源重绑 |
| `backend/tests/machine-postgres.test.ts` | 拒绝越界 PostgreSQL 连接，覆盖封存与撤销。设置 `MAO_TEST_MACHINE_POSTGRES_DSN` 后另验真实 PostgreSQL 事务、Git 与数据库跨工厂归档、迁移后写入及再次迁移。 |
| `backend/tests/postgres-native-credentials.test.ts` | 原生 PostgreSQL TAR 的 COPY 字段替换、其他字节保留与不受支持区段拒绝。设置 `MAO_TEST_POSTGRES_NATIVE_DSN` 后另验真实 PostgreSQL 的源库保护、HMAC 与摘要固定校验、缺少凭据时阻断和目标数据恢复。 |
| `backend/tests/archive-review.test.ts` | 业务指定 Operator 的审查配置、与输入摘要绑定的脱敏、CAS 附件闭包、不可审查内容排除和篡改校验 |
| `backend/tests/machine-development.test.ts` | Machine Git 分支、签出、并发提交保留、发布与回滚审批、PostgreSQL 版本兼容声明、跨工厂业务包恢复及授权重置 |
| `backend/tests/authored-machine.test.ts` | Bun Machine 固定源码快照、共享状态并发写入、防止过期工位提交、调用回执幂等和 Bundle 导入后两个无项目 Operator 通过邮箱客户端共享状态。设置 `MAO_TEST_AUTHORED_MACHINE_PODMAN=1` 让导入回归使用真实 Podman 容器执行 TS 入口 |
| `backend/tests/browser-machine.test.ts` | 网页 Machine 同页交接、验证码暂停与原页恢复、pre/post dispatch pending 与回执、原 UnitRun/input、Agent 验证码动作边界、Session 验证码、回退与幂等。设置 `MAO_TEST_CHROME_EXECUTABLE` 时用真实 Chrome 走验证提示/点选解题/原调用恰好一次、入口第一步暂停、轮播不暂停和选择器变化回归 |
| `backend/tests/browser-capabilities.test.ts` | 浏览器能力版本、CDP 方法作用域、页面级与浏览器级命令授权边界 |
| `backend/tests/browser-file.test.ts` | 工作台文件分块暂存、内联文件句柄、大小边界和服务关闭后的临时文件清理 |
| `backend/tests/machine-web-gateway.test.ts` | 真实 Bun HTTP 监听验证管理子路径、共享与独立端口、浏览器来源隔离、两类鉴权、TLS 前置 Host、端口重绑、流与 WebSocket。 |
| `backend/tests/machine-web-runtime.test.ts` | 同步和异步管理入口、申请所属业务隔离。设置 `MAO_TEST_WEB_RUNTIME=1` 后以真实 OCI Containerfile 验证健康切换、失败保留旧服务、进程重启与 Git 版本回滚。 |
| `backend/tests/browser-captcha.test.ts` | 验证码模式与轮播排除、推荐策略、扫描脱敏、截图坐标空间与局部 CAPTCHA 附件绑定 |
| `backend/tests/browser-authorization.test.ts` | 浏览器验证页与可见登录标识、登录弹窗和后台恢复、OAuth PKCE 状态和授权码幂等、设备码退避及 Vault 凭据边界；配置 `MAO_TEST_CHROME` 后用真实 Chrome 验证整页登录跳转后延迟账号标记仍自动确认授权 |
| `backend/tests/portable-sanitizer.test.ts` | CLI 分享包及其他继续调用通用脱敏规则的路径，覆盖提示词、嵌套配置、本地路径、URL 凭据和跨读取边界密钥 |
| `backend/tests/changesets.test.ts` | ChangeSet 受理、Git 候选、MRL 风险、合同验证和影子运行 |
| `backend/tests/foreman.test.ts` | 厂长队列、跨重开状态库的队列序号、运行中取消、官方 Harness 回复与完成事务、容器邮箱的业务持久化、生产单元登记、单个项目密钥请求、项目来源交接和暂存文件清理 |
| `backend/tests/foreman-action-context.test.ts` | 同步和异步存储按项目、运行、工位引用解析等待请求、信号和回执，包括旧版等待记录 |
| `backend/tests/foreman-plan-turn.test.ts` | 厂长计划正文、澄清回复、原生审核和只读业务邮箱 |
| `backend/tests/foreman-talk-source.test.ts` | 同步及异步对话历史和 SSE 按项目范围投影触发消息，恢复在最近窗口之外有回复或正在运行的轮次来源 |
| `backend/tests/foreman-cancelled.test.ts` | 同步及异步服务按取消时间和可见范围分页读取最近 24 小时的取消轮次，验证队尾重试、重复请求和原业务状态 |
| `backend/tests/foreman-plan-acp.test.ts` | 从人工对话、ACP 审阅到执行回执和业务写入的完整链路 |
| `backend/tests/foreman-research.test.ts` | 外部研究请求的公开 HTTPS、SSRF、重定向、超时、请求方法、搜索结果和临时工作区边界 |
| `backend/tests/research-browser.test.ts` | Foreman/Operator 共享浏览器工作台的账号 profile、动态导航和公开地址解析边界 |
| `backend/tests/foreman-plans-api.test.ts` | 同步和异步服务的全局计划模式、持久化版本、轮次归属和幂等执行 |
| `backend/tests/conversion-requests.test.ts` | 转换需求跨重启合并，按冻结契约结案和回滚恢复，厂长 CLI 状态筛选 |
| `backend/tests/server-recovery.test.ts` | 重开 SQLite 后恢复可派发的队列及密钥全部就绪的已授权工位，保留外部结果未知的执行状态，检查运行时就绪等待期间停止服务 |
| `backend/tests/control-loop.test.ts` | 运行中取消停止官方 Harness、失败或取消后的单次重试，以及 JSON/SSE CORS 来源边界 |
| `backend/tests/kernel-material-bridge.test.ts` | 业务 Material 文件转封存 legacy Bean、元数据回写、双向 Conversion 和重试幂等 |
| `backend/tests/legacy-sse.test.ts` | legacy MAO 事件到业务 SSE 的实时桥接、持久去重和日志投影去重，同步与异步 HTTP 空闲连接的首帧、心跳、游标与关闭 |
| `backend/tests/business-secret-governance.test.ts` | 业务 Material 与 Conversion 写入前的密钥字段和文本脱敏 |
| `backend/tests/security-boundary.test.ts` | Bearer scope 的业务系统、项目、密钥和角色边界，以及写请求的 CSRF 约束 |
| `backend/tests/web-contract.test.ts` | Web 图查询边界、增量日志游标、Foreman 事件游标和业务记录元数据脱敏 |
| `backend/tests/operator-recovery.test.ts` | Operator 领取归属、会话更新和结果提交的归属校验、Linux 确认原进程退出后的恢复及其他环境保留未知状态 |
| `backend/tests/operator-signals.test.ts` | Operator → Foreman 信号去重、Harness 事件解码和统一消息链路 |
| `backend/tests/harness.test.ts` | 七个官方 Harness 的目录、Claude/Codex 思考与预算参数、可信 Foreman 官方无人值守参数、Pi 与 Qwen Code CLI 参数、Windows 原生 Claude Code 路径、ACP 会话和执行参数协商、事件流、有界脱敏 stderr，以及可信 Foreman 的 root 工作区和隔离 bridge 网络边界 |
| `backend/tests/thinking-capabilities.test.ts` | Harness、模型和思考效果选项的能力映射与端点过滤 |
| `backend/tests/trusted-foreman-image.test.ts` | 受管 Foreman 镜像按 Harness runtime 选择、拒绝 `mao-test/operator` 测试夹具，并清理历史错误镜像 |
| `backend/tests/harness-verification.test.ts` | Harness 配置通过官方 CLI 和 ACP 验证，检查结果投影、运行时就绪、超时和配置更新 |
| `backend/tests/deployment.test.ts` | 生产 systemd user service 不固定 Podman，Podman/Kiri readiness 由 Bun 控制面选择，生产镜像使用 Bun frozen lockfile 构建并排除运行态构建上下文 |
| `tools/verify-official-harness.ts` | 真实官方 Harness 版本探测和声明传输握手；`--prompt-witness` 执行真实提示词会话，`--record-witness` 额外验证 `mao.record` 事件，`--acp-witness` 与 `--cli-witness` 可分别验证 ACP 和官方 CLI 的真实会话，`--foreman-witness` 额外执行真实 `ForemanCoordinator` 轮次并检查 Talk 回执。DeepSeek Harness 同时发现官方 `deepseek-harness` 和 `dsh-acp` 入口，未配置本机凭据时输出 `missing_credentials` |
| `backend/tests/source-fetcher.test.ts` | 持久化源码缓存、GitHub archive fallback、归档路径校验和无 Git 工具诊断 |
| `backend/tests/legacy-approvals.test.ts` | 工位审批的费用规则、尝试隔离、到期、缺失规则和不同 Runtime 的复核票数 |
| `backend/tests/legacy-contract.test.ts` | validator 正反样例、GoldenSet、Baseline、转换等价、差分及 Sink 方案试运行恢复 |
| `backend/tests/legacy-cache.test.ts` | 缓存键、候选可用性、失效范围与审计 |
| `backend/tests/legacy-core.test.ts` | 规范 JSON、SQLite 仓库、并发 CAS 提交、快照和值投影 |
| `backend/tests/legacy-snapshot.test.ts` | 目录树 epoch、类型索引、编译表达式查找、冻结快照重启读取、旧记录补齐和跨 epoch 执行保护 |
| `backend/tests/registry-epochs.test.ts` | Git 提交冻结、解析表保留、active 指针与引用、回滚、保留判定及签名边界 |
| `backend/tests/legacy-gate.test.ts` | 来料检查、空产物工位、列表产物、元数据、validator 结果及封存边界 |
| `backend/tests/admit-runtime.test.ts` | 通过 CLI、Runner 与产线验证实测 facts、参数、列表输入和 Source 汇合 |
| `backend/tests/admit-static.test.ts` | Registry CLI 准入表达式、诊断位置、严格模式和历史 conformance 用例 |
| `backend/tests/legacy-harvest.test.ts` | 工位产物采集、路径边界、匹配顺序和异常结果 |
| `backend/tests/legacy-connectors.test.ts` | Source 摄入与检验、Sink 幂等发布与核验、超时及拒绝的回执状态、回执血缘和沙箱命令 |
| `backend/tests/service-gateway.test.ts` | OpenAPI 3.x 工具映射、allowlist、Claude MCP manifest、沙箱文件取回和服务重定向边界 |
| `backend/tests/legacy-instances.test.ts` | pooled/resident 实例配置、租借复用、重置隔离、持久生命周期事件和本地驻留进程 |
| `backend/tests/legacy-egress.test.ts` | Registry 出网策略编译、授权等级、域名与方法匹配、CONNECT 和非法配置 |
| `backend/tests/legacy-egress-forwarder.test.ts` | 本地代理认证、域名和方法拒绝、地址固定、本地 HTTP 和 CONNECT 转发、Unix 套接字权限与清理 |
| `backend/tests/legacy-mailbox.test.ts` | 异步文件邮箱、并发请求、审批响应与异常路径 |
| `backend/tests/legacy-operator.test.ts` | 工位任务渲染、调用参数和官方 CLI 转录 |
| `backend/tests/legacy-runplan.test.ts` | 产线展开、绑定、执行顺序与计划持久化 |
| `backend/tests/dynamic-switch.test.ts` | switch 计划、条件顺序、默认分支、重启恢复和失败原子性 |
| `backend/tests/dynamic-until.test.ts` | until 有界执行、结果聚合、重启恢复和预算预留 |
| `backend/tests/dynamic-subline.test.ts` | Subline 冻结计划、父子运行关联、产物和费用结算 |
| `backend/tests/dynamic-map.test.ts` | Map 列表展开、保序聚合、溢出与单轮提交数量限制 |
| `backend/tests/dynamic-map-literal.test.ts` | 字面 Map 编译、实例转换、预算预留、持久化执行、分支跳过与存量计划恢复 |
| `backend/tests/dynamic-plan.test.ts` | Plan schema、展开限额和当前 Run 预算，Planner 退回重试、封存、附加子节点和重启恢复 |
| `backend/tests/legacy-runner.test.ts` | 工位执行、单元素列表物化和封存，Promise-only Runner 的认领围栏、血缘、方案审批和 Sink 回执去重 |
| `backend/tests/legacy-two-phase.test.ts` | 方案审批、运行中拒绝与恢复、按工位配置到期及 Sink 回执时序 |
| `backend/tests/legacy-runs.test.ts` | 运行恢复、事务回滚、预算和节点重试 |
| `backend/tests/legacy-sandbox.test.ts` | 本地夹具执行、超时和文件邮箱 |
| `backend/tests/legacy-scheduler.test.ts` | 任务准入、资源与隔舱配额、熔断探针、自动隔离、死信和审批到期 |
| `backend/tests/legacy-triggers.test.ts` | 事件去重、游标恢复、并发准入和定时触发 |
| `backend/tests/runtime.test.ts` | 运行时状态缓存、就绪去重与失败诊断 |
| `backend/tests/harness-interfaces.test.ts` | OpenAI、Anthropic、Gemini 模型目录解析，New API 兼容响应和模型到官方 Harness 的确定性匹配 |
| `backend/runtime/kiri.test.ts` | Linux 套接字、标准和 headless 私有 socket 的服务就绪与受限容器参数 |
| `backend/runtime/podman.test.ts` | 沙箱参数、受管出网配置、rootless 探测、Linux 服务恢复诊断和命令日志 |
| `backend/runtime/dockerhub-mirror.test.ts` | Docker Hub 镜像引用解析、GeoIP 多端点回退、区域判断、manifest 吞吐排序和失败回退 |
| `backend/mrl/checker.test.ts` | MRL 表达式静态类型和模板 |
| `backend/mrl/cli.test.ts` | MRL 命令行输出和用法 |
| `backend/mrl/factory.test.ts` | Registry YAML、布局和 schema |
| `backend/mrl/mrl.test.ts` | MRL 求值、宏和关系查询 |
| `backend/mrl/rules.test.ts` | MRL 规则解析、连接、守卫和否定 |
| `tests/fakes/fakes.test.ts` | Bun validator、官方转录形状和模型上游夹具 |

### 7.2 活动 Bun 验收覆盖

活动验收只使用 `backend/tests`、`backend/runtime`、`backend/mrl` 和 `tests/fakes` 下的 TypeScript 测试。规范映射、测试收集和策略检查由 `bun run verify:bun` 统一执行。

| 范围 | 入口 | 要求 |
|---|---|---|
| 活动业务验收 | `bun run acceptance:bun` | 全部测试通过，零失败、零错误、零跳过 |
| 完整活动校验 | `bun run verify:bun` | 规范一致性、MRL 覆盖、策略检查、类型检查和 Web 构建全部通过 |
| 活动 parity | `bun run tools/harness.ts parity --json` | 报告当前 Bun 验收和规范覆盖状态 |

旧验收实现已从工作树移除。历史版本和旧测试可通过 Git 历史查看。

---
## 8. 错误示范与正确示范

**8.1 在测试里 mock 掉 Runner**

```ts
// ✖ 用替身结果绕过业务运行时
runner.run = () => sealed;
// ✔ 使用 Bun fixture 和真实 ContainerProvider 边界
await runBusinessUnit({ provider, fixture: "upper" });
```

**8.2 把占位 digest 当成已构建**

```ts
// ✖ 占位值在本机并不存在
const image = "registry.local/machines/toolbox@sha256:dd22...";
// ✔ 测试用 imageIds 替换后再运行
await renderRegistry(dest, { images: await imageIds() });
```

**8.3 修改夹具来让测试变绿**

```text
✖ 改 upper.yaml 去掉验收条件
✔ 修实现。夹具与替身受保护
```

---

## 9. 风险与注意事项

- **R13**：容器验收使用 Podman 或 Kiri 的实际运行时，依赖缺失进入失败状态，不把 Local fixture 结果冒充容器证据。
- **R5**：构建上下文必须把 CRLF 换成 LF，否则 Linux 镜像里的 shebang 无法执行。
- **S4**：digest 以本机 inspect 为准，写进报告，不写死在受保护的 yaml 里。

## 10. 异步业务包和生产迁移验收

异步业务包测试运行在 `MAO_ASYNC_SQL=1` 下，并使用 Promise-only provider。最小闭环包括以下断言。

- 导出闭包包含选定业务的项目、Source、基础单元、产线、Artifact、Material、Conversion 和文件摘要，且不包含运行队列、Harness session、主机路径或明文密钥。
- 导入生成新的业务、项目、基础单元和记录标识，graph、lineage、inputs、outputs、Source 引用及文件授权全部重写，历史 Run 不进入执行队列。
- 相同文件摘要的授权写入可重复执行，重复导入不会产生重复授权或重复 Blob。
- 目标状态事务失败后状态完全回滚，只删除本次新写入且此前不存在的 Blob，源平台和共享 Blob 保持可用。
- 导入后密钥申请重新处于 `requested`，目标平台需要重新配置官方 Harness。未知 `protection.envelope` 在安装前拒绝。
- 生产 PostgreSQL、MySQL 和 S3 迁移通过业务包路径验证。文件级 Backup/Restore 在远程 provider 上必须返回 `BACKUP_UNSUPPORTED`。

对应 Bun 测试位于 `backend/tests/async-portability.test.ts`。标准门禁还要运行真实 provider Harness，确保 SQLite、PostgreSQL 和 MySQL 的异步路径均无失败和隐藏跳过。
