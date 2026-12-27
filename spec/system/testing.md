# 规格校验、测试映射与验证边界

## 1. 目的与范围

本篇定义哪些测试随仓库运行、哪些验证需要真实外部依赖。每个组件第 7 章列出代表性行为，本章维护活动验收文件全集。
默认单元测试和 Bun 验收不得依赖已安装的浏览器、CrossDesk、Lean、Git、Docker/Podman、WSL、数据库服务或在线模型。带有 `@external-acceptance-file` 标记的测试文件不会进入默认验收分片，只由独立的 `bun run acceptance:external` 运行。未配置的外部条件按条件跳过。

## 2. 依赖

- 实现：`tools/harness.ts#acceptance`
- 实现：`backend/src/chrome-install.ts#resolveChrome`
- 实现：`backend/src/browser-runtime.ts#browserRuntimeSettings`
- 实现：`backend/src/browser-runtime.ts#localCdpUrl`
- 实现：`backend/src/browser-runtime.ts#cloakBrowserModulePath`
- 实现：`tools/acceptance-git-fixture.ts#prepareAcceptanceGitFixture`
- 实现：`tools/spec-consistency.ts#inspectSpecifications`
- 实现：`tools/spec-consistency.ts#acceptanceProblems`
- 实现：`tools/module-policy.ts#modulePolicyProblems`
- 实现：`tools/documentation-policy.ts#inspectComponents`
- 实现：`tools/documentation-policy.ts#documentationProblems`
- 实现：`tools/documentation-policy.ts#inspectPages`
- 实现：`tools/prompt-audit.ts#auditPrompts`
- 实现：`tools/prompt-index.ts#syncPromptFiles`
- 实现：`tools/mrl-conformance.ts#runMrlConformance`
- 实现：`tools/test-windows.ts#testProcessWindowPolicy`
- 实现：`tools/external-acceptance-paths.ts#unmarkedExternalCommandTests`
- 实现：`tools/acceptance-paths.ts#exactBunTestPath`
- 入口：`tools/external-acceptance.ts`

## 3. 接口

在根目录使用 `bun run docs:check` 做快速静态检查。`bun run acceptance:bun` 执行活动规范、代码策略与 Bun 验收。`bun run backend:test` 只运行后端自包含测试，自动排除 `@external-acceptance-file` 文件。`bun run tools/harness.ts parity --json` 额外输出覆盖情况并检查后端类型。推送前运行 `bun run verify:bun`。

## 4. 数据格式

活动文件来自 `backend/tests`、`backend/runtime`、`backend/mrl` 和 `tests/fakes` 下的 `*.test.ts`。表中每个路径对应一个文件。组件验收绑定使用文件路径和静态用例名称。JUnit 按 `file`、`name` 标识结果，Windows 分隔符统一转成斜线。

## 5. 行为

类型检查、Vite 开发服务和发布构建在执行包内命令时指定 `--bun`，即使系统已安装 Node，带 Node 启动声明的工具也使用 Bun 执行。

文档、模块策略、提示词与界面文案检查使用前端工作区的 TypeScript 7 原生编译器。前端引用后端共享模块时同时加载 `backend/bun-shim.d.ts`，保持 Bun 的 `.mrl` 文本模块和运行时全局类型一致。检查通过异步接口读取语法树和符号，等待全部诊断完成后释放编译器。安装依赖时须保留当前平台的 TypeScript 二进制包。

1. 检查组件、手册、MRL 诊断与标准库、Factory Profile 输入关系、测试清单。根目录只保留英文首页 `README.md`，各翻译版位于 `docs/README_<语言代码>.md`。所有首页都检查本地链接和 Bun 版本。按目录收集验收文件，使用仓库根相对的显式文件路径交给 Bun，避免按名称筛选命中 `output` 内的旧副本。不从文档中拼接待执行命令。
2. 默认分片只运行自包含验收，合并 JUnit，检查绑定用例真实通过，不定位、下载或启动浏览器，也不连接 CrossDesk、Lean、Git、容器、WSL、数据库服务或在线模型。直接启动 Git 等外部命令的测试必须带 `@external-acceptance-file` 标记，由静态门禁拒绝未标记的测试。带有该标记的文件由 `bun run acceptance:external` 单独运行，命令只复用已提供的外部环境，不负责下载或安装。Windows 测试子进程默认隐藏独立控制台窗口，CrossDesk 原生窗口夹具仍保持可见。`test-windows` 的静态门禁会拒绝测试源码中未明确设置 `windowsHide: true` 的 Node `child_process` 调用，也会拒绝 `MAO_CROSSDESK_TEST_WINDOW` 或 `MAO_CROSSDESK_TEST_HOST` 仿真进程的可见 Bun 子进程调用，包括先保存到局部变量再启动的间接调用。测试派生的 Bun 子进程会自动预加载同一门禁，因此嵌套 worker 不能绕过隐藏规则，防止新增测试绕过策略并避免 Windows 终端窗口反复弹出。验收分片中每个用例默认限时 15 秒，以容纳并行归档与恢复的磁盘开销。用例显式指定的时限优先。`tests/fakes` 提供转录、校验器与上游替身。Machine 产物验收覆盖直接写入被拒、授权、来源证明、重试及私有修订。
3. 完整校验还执行 `bun test ./tools/`、MRL 一致性数据与内核规则触发检查、后端类型检查、Web 回归、前端类型和发布构建。工具目录含文档与代码策略回归、SQLite 兼容性和缺失 PostgreSQL 配置时的拒绝测试。新增标准函数、诊断或规则必须同步更新语言资料与覆盖证据。
4. 异步业务迁移检查引用重映射、文件授权、失败回滚、凭据重新配置与历史运行隔离。真实 SQL 环境另见[兼容性验收](sql-compatibility.md)。
5. `bun run test:harness-matrix` 执行离线 ACP 矩阵。标准验收按 `ACP/运行时/角色/组/场景` 核对 JUnit，每个组合须恰好成功一次。清单和运行时注册表不匹配、缺项、重复或跳过均阻止通过。
6. 两工位交付用例按下游任务声明的容器路径匹配暂存文件，核对实际字节。在支持本地挂载的环境还检查启动命令将同一文件只读挂到该路径。
7. 验收入口把测试项目的占位 Git 地址定向到临时仓库。直接交付拦截用例的 `https://example.test/producer` 没有 `.git` 后缀，也需要单独映射，确保能走到产物校验。
8. [角色提示词](prompts.md)的离线测试比较九语模板、条件分支、角色文件、工具帮助和错误回执。工具测试还检查 YAML 依赖、代码声明、资源索引与技能镜像。真实模型评测单独按需发起，不列入活动验收、离线 ACP 矩阵或推送前校验，离线通过也不代表真实模型已对齐。
9. [dsh 感知联验](../../docs/zh-CN/perception-acceptance.md#使用本机-dsh-验收)显式运行 `bun --no-env-file tools/validate-dsh-mcu-perception.ts output/validation/<new-run-directory>`。需要本机 dsh、`DEEPSEEK_API_KEY`、MCU 原生库、默认模型和固定摘要的 XCalc 录制帧。结果包括 `report.json`、`trace.json`、`requests.jsonl`、`timeline.jsonl`、截图与清单。此项使用在线模型，独立于默认离线验收。

## 6. 错误

失败、跳过、空报告、漏跑已登记文件或绑定用例、未知验收文件以及 `.only` 均会阻止通过。标记为 `@external-acceptance-file` 的文件只由独立外部验收命令执行，默认验收不会把它们视为已运行。部分外部验证按条件注册。未启用时，不能据此声称已验证对应环境。

## 7. 验收测试

- 验收：`backend/tests/test-windows.test.ts#Windows test processes hide console windows including CrossDesk fixtures`
- 验收：`backend/tests/test-windows.test.ts#test sources cannot spawn Node child processes without an explicit hidden-console option`
- 验收：`backend/tests/test-windows.test.ts#standalone test helpers hide nested Bun launches outside the test preload`
- 验收：`backend/tests/test-windows.test.ts#Bun acceptance uses exact repository-relative files and cannot select output copies`

测试预加载只作用于测试进程。独立 Agent 夹具、嵌套启动器、Git 验收准备和本机监督器须在各自的 Bun 启动点隐藏 Windows 控制台。验收同时扫描测试辅助文件，防止独立进程绕开预加载。

- 验收：`backend/tests/business-recycle.test.ts#every README language requires its exact recycle confirmation with the original unit name`

- 验收：`backend/tests/prompt-catalog.test.ts#keeps history boundaries and interpolated messages opaque in the localized catalog`

- 验收：`backend/tests/harness-matrix.test.ts#covers every official Harness and role with unique offline ACP scenarios`
- 验收：`backend/tests/harness-matrix.test.ts#rejects incomplete or inconsistent static ACP dialogues`
- 验收：`backend/tests/business-runtime.test.ts#rejects direct staged Operator products before downstream dispatch`

- 验收：`backend/mrl/checker.test.ts#applies the evaluation budget separately to each template interpolation`
- 验收：`backend/mrl/rules.test.ts#counts derived bindings against the rule budget independently of input row count`
- 验收：`tests/fakes/fakes.test.ts#emits the official stream-json-shaped fake agent result`
- 验收：`tests/fakes/fakes.test.ts#serves the scripted Anthropic fixture without a model API`
- 验收：`backend/mrl/mrl.test.ts#reports stable MRL runtime codes`
- 验收：`backend/mrl/proof.test.ts#MRL closed-loop proof establishes an owner and a finite next step`
- 验收：`backend/tests/inside-capabilities.test.ts#Inside capability sessions bind the shared Machine runtime lifecycle when configured`
- 验收：`backend/tests/inside-capabilities.test.ts#resource-only and prompt-only MCP sources keep their independent surfaces`
- 验收：`backend/tests/inside-capabilities.test.ts#Foreman MRL can independently route resource and prompt surfaces`
- 验收：`backend/tests/inside-capabilities.test.ts#OpenAPI and GraphQL adapters forward revision and source generation metadata`
- 验收：`backend/tests/inside-capabilities.test.ts#Catalog reopen closes stale providers and rediscoveries without replaying writes`
- 验收：`backend/tests/inside-capabilities.test.ts#Catalog performs one shared read handshake after transport loss and never replays a write`
- 验收：`backend/tests/crossdesk-local.test.ts#CrossDesk runtime bridge retires the capability registry across desktop generations`
- 验收：`backend/tests/capability-registry.test.ts#capability registry accepts a reviewed cluster projection without relay credentials`
- 验收：`backend/tests/async-portability.test.ts#async business portability remaps business references across a provider boundary`

### 7.1 活动 Bun 验收

| 文件 | 验证 |
|---|---|
| `backend/tests/test-windows.test.ts` | Windows 子进程隐藏控制台的策略、Node 调用静态门禁、精确验收路径，同时保留 CrossDesk 原生窗口夹具的可见性 |
| `backend/tests/a2a-client.test.ts` | 外部 Agent 客户端的收发、句柄归属、协议与网络限制 |
| `backend/tests/a2a-delegation.test.ts` | 两种控制面的外部委托核验与运行入库 |
| `backend/tests/a2a-directory.test.ts` | 两台离线工厂的双向连接、凭据指纹和角色授权 |
| `backend/tests/a2a-http.test.ts` | 两种控制面的厂长发现、申请、授权、任务查询和撤销 |
| `backend/tests/a2a-mailboxes.test.ts` | 两类受信邮箱、委托范围、逐轮核验和凭据保护 |
| `backend/tests/a2a-turns.test.ts` | 外部轮次的会话隔离、事务去重与回复范围 |
| `backend/tests/sqlite-event-log.test.ts` | 同步、异步 SQLite 的事件索引升级、稀疏历史、分类、作用域、当前归属与游标翻页 |
| `backend/tests/api.test.ts` | 业务系统和项目接收、密钥保险箱与资源恢复、source-tool 资源就绪后的 UnitRun 恢复、资产限量与归档排序、对话入队及取消、SSE 分页回放与跨进程写入 |
| `backend/tests/prompt-catalog.test.ts` | 界面和提示词语言独立设置、九语模板完整性、兼容输出、角色与项目条件、历史边界、用户文本不重复展开及按需技能入口 |
| `backend/tests/storage-providers.test.ts` | 默认本地 provider 选择、远程生产状态的同步 `createApp` 拒绝、OpenBao KV/Transit HTTP 边界、S3 凭据错误、幂等读写与回滚删除、同步生产状态 provider 注入兼容，以及本地应用 provider 状态投影 |
| `backend/tests/storage-cutover.test.ts` | 冻结工厂迁移、跨存储内容核验、旧授权失效、会话与回执延续、三连接接管与代次隔离 |
| `backend/tests/legacy-authority.test.ts` | 异步和本地仓储在冻结与切换后的会话隔离、只读查询和嵌套事务 |
| `backend/tests/management-retention.test.ts` | 离线 CAS 可达性审计、版本树和检查点验证、历史保留、未分类与暂存字节统计、损坏和缺失对象 |
| `backend/tests/storage-bun-sql.test.ts` | Bun 原生 SQLite/PostgreSQL/MySQL 连接池、Promise-only 异步数据库边界、异步事务、占位符转换、MySQL 保留标识符转义、迁移、provider fail-closed，以及异步工厂不构造同步 CLI SQL provider 的静态门禁 |
| `backend/tests/async-db.test.ts` | Promise-only AsyncBusinessStore 的业务系统、项目、业务单元、物料、Run、密钥申请、对话、Foreman 队列和事件事务。覆盖厂长开单的可信来源、终态事件绑定和两个连接恢复同一封结果 |
| `backend/tests/secret-validator.test.ts` | 两个入口按领取与失败代次重试厂长消息，项目密钥首次提交的多入口竞争、撤销、回滚、Vault 回读、验证摘要、失败重开与成功后请求可用 |
| `backend/tests/crossdesk-local.test.ts` | 桌面组件按需获取、签名和缓存、工作台交接、旧代次拒绝。Windows 可选 MAO_CROSSDESK_TEST_HOST 和 MAO_CROSSDESK_TEST_WINDOW 运行 fork 实际 IPC 验收。再指定 MAO_MCU_TEST_MODULE、MAO_MCU_TEST_LIBRARY 和 MAO_MCU_TEST_ORT 验证模型、控件和单次获准输入。MAO_CROSSDESK_PREFLIGHT_HOST 指向发行构建，验证离线体检。设置 MAO_CROSSDESK_CANDIDATE_MANIFEST 后用临时测试签名验证本地候选的完整安装 |
| `backend/tests/capability-registry.test.ts` | reviewed cluster projection 的 Machine capability registry 校验，拒绝把 relay、应用或生命周期令牌混入 source manifest |
| `backend/tests/crossdesk-lifecycle-registration.test.ts` | 同步与异步服务在缺少 `MAO_DESKTOP_MACHINE_ID` 时拒绝启用本机 CrossDesk，验证桌面不会绕过统一 Machine 生命周期监管器 |
| `backend/tests/external-app-process.test.ts` | 独立外部应用进程的 CrossDesk 配置、应用故障、CrossDesk 修复、MCP 恢复、丢失客户端回执后的 effect evidence/reconcile，以及进程重启后 generation 变化、旧回执阻断和新实例空状态对账 |
| `backend/tests/mcp2cli-ledger.test.ts` | mcp2cli 持久台账的 requestId 与 surface 幂等、并发 claim、late-claim 过期租约回收、server clock skew 拒绝、事务状态转换、事件 counter、schema version、provisional recovery、对账证据身份、独立 machine/operator/foreman 授权回调、MCP/OpenAPI/GraphQL 统一 Catalog bridge、真实 Catalog 写 action 的台账接线与回放，以及 reviewed CrossDesk application 写调用的 requestId 回放和 unknown/reconcile fencing |
| `backend/mrl/kernel.test.ts` | MRL Kernel Stage 1 的模块/import、inductive、typed definition、归约、结构递归边界、函数签名应用类型检查、theorem equality 类型检查、`by decide` Bool 边界、dependent proof bridge 和文本 proof-term bridge 验证 |
| `backend/mrl/dependent.test.ts` | MRL Kernel Stage 3 依赖类型 vertical slice 的多级 Universe、Pi 层级、lambda、应用、beta 归约、捕获避免和非法 universe 拒绝 |
| `backend/mrl/inductive.test.ts` | MRL Kernel Stage 5/8 的 Nat/Bool 构造器、字段类型声明验证、模式覆盖接入、嵌套子模式、分支绑定、直接递归归纳假设、显式 dependent motive 和受限归纳消去验证 |
| `backend/mrl/implicit.test.ts` | MRL Kernel Stage 6 的隐式参数推断、预期结果约束、类型类实例解析、缺失/歧义实例与稳定边界诊断 |
| `backend/mrl/pattern-coverage.test.ts` | MRL Kernel Stage 7 的有限构造器覆盖、嵌套模式、冗余分支、构造器元数和递归深度边界 |
| `backend/mrl/proof-terms.test.ts` | MRL Kernel Stage 4 proof-term/elaborator vertical slice 的变量、lambda、应用、`rfl`、`Eq.rec`、theorem API 与稳定失败诊断 |
| `backend/mrl/universe.test.ts` | MRL Kernel Stage 6 universe arithmetic 的显式 level、`max` 归一化、累积排序与参数上下文验证 |
| `backend/tests/crossdesk-device-registry.test.ts` | CrossDesk 一次性设备引导凭据、平台范围、持久登记、撤销和重启恢复、设备令牌一次性回执、心跳续租、活动投影绑定的租约、确定性冲突仲裁、投影删除/过期时的租约清理、事务化控制面事件台账、过期 sweep、事件游标与令牌不泄漏 |
| `backend/tests/crossdesk-device-source.test.ts` | MAO 节点间受管理员 Bearer 保护的 relay-projections 读取、集群筛选、地址校验、恶意投影回执拒绝，多 peer 相同回执合并和冲突拒绝，以及单 peer 暂时失联时保留最近成功投影、全 peer 失联时失败关闭 |
| `backend/tests/crossdesk-device-route.test.ts` | 同步和异步 MAO HTTP 路由允许设备令牌完成注册、自身桌面投影和 lease acquire/renew/release，不把设备请求误判为缺少 MAO Bearer；同步 relay-projections 与 browser desktop relay 验证管理员 Bearer、投影脱敏和目标中继行为；事件查询验证管理员 Bearer、游标分页与凭据不泄漏，同时拒绝伪造凭据 |
| `backend/tests/crossdesk-device-lease.test.ts` | 宿主持有注册回执的内存心跳客户端、首个心跳失败阻止 LocalDesktop ready、撤销停止续租、传输重试、可选 projection/self 自注册、桌面 Machine 绑定 fencing 和桌面停用清理 |
| `backend/tests/crossdesk-application-catalog.test.ts` | 受控主机通过 CrossDesk pipe 发现受限 application MCP tools/resources/prompts，校验应用身份、代次、目录边界并通过同一传输调用 |
| `backend/tests/desktop-sharing.test.ts` | 多桌面目录登记与按目标路由、远端桌面只读观看、显式接管、输入和交还、投影 reconcile、重复标识与同一 Machine surface 冲突拒绝（含本机/静态桌面冲突）、relay 凭据轮换时连接代次推进并撤销旧写租约、旧帧回放退休和坏节点隔离、按 Machine 解析本机或集群应用 MCP catalog/provider、拒绝歧义 Machine 路由、按 requestId 区分远端写者，并验证远端 application observe/dispatch 修复代次及 resources/prompts 读取 |
| `backend/tests/machine-lifecycle-contract.test.ts` | 配置任务的 default/custom 生命周期、运行能力生命周期、责任交接、配置摘要一致性、代次和截止期限，以及逾期监管判定 |
| `backend/tests/managed-browser.test.ts` | 托管 Chrome 默认关闭，复用已安装版本，持久化账号并校验目标地址。离线核对绑定输入在异步查找后复查文档和控制权。验证 CloakBrowser 外置驱动配置、127.0.0.1 CDP URL 校验和单账号限制。无头验收自动启动临时独立 CDP Chrome，验证连接、导航、断开后 Chrome 继续运行。真实 Chrome 还覆盖正式 Chrome 定位与版本固定、普通浏览无头桌面指纹（`navigator.webdriver`、User-Agent、屏幕/窗口关系）、headed 授权探针指纹、国内/国外下载镜像选择、登录、弹出标签页、高分屏截图、连续投影及断开后的页面操作、账号隔离与重启恢复；`MAO_TEST_ZHIHU=1` 时实时验收所选驱动打开知乎问题页的正常内容 |
| `backend/tests/browser-login-observer.test.ts` | 显式隔离上下文中的登录绑定不启用 Runtime，过滤其他会话及旧文档事件。覆盖导航中的上下文销毁、重试、安装失败清理、共享调用方取消、挂起安装和 CDP 断开。无头验收自动验证真实 Chrome 在 Runtime 事件关闭时仍接收 DOM 通知，重定向、重载及延迟账号标志有效，页面主世界无新增监听变量，停止后不再通知或重新安装 |
| `backend/tests/host-browser.test.ts` | 主机所有者与工位双向授权、专用登录与登记轮换、提交结果核对和阻止重放。配置 `MAO_TEST_CHROME` 后以本机合成页面验证精确地址、账号标志和原生表单。 |
| `backend/tests/host-git.test.ts` | 已配对主机的单分支拉取、单仓库部署密钥、授权撤销、分块推送与断线后的远端引用核对。 |
| `backend/tests/capability-resolution.test.ts` | 同步和异步 SANDBOX_GRANT_UNSUPPORTED capability resolution 的结构化动作、运行恢复和无镜像权限边界 |
| `backend/tests/constitution-action.test.ts` | 同步和异步 Constitution 修改申请卡片、结构化选项和治理边界，不直接写入 Registry |
| `backend/tests/constitution-governance.test.ts` | 核对默认正文、修改方案与完整草案的厂长对话、发起人、原子签批、生效基线及历史记录迁移 |
| `backend/tests/factory-maintenance.test.ts` | 独立宿主日志、受管服务恢复、候选工作区路径限制与发布探针 |
| `backend/tests/management-capabilities.test.ts` | 厂长邮箱、CLI 和 Web 的管理契约，九语帮助、示例、资源目录标识映射及轮次内参数、资源和重建诊断的语言一致性 |
| `backend/tests/foreman-skill.test.ts` | 厂长专用技能、邮箱协议、请求助手、角色隔离，九语挂载文件与评测上下文逐文件一致 |
| `backend/tests/operator-configuration-preflight.test.ts` | 同步与异步服务在无运行时检测共享配置影响，派发受影响工位，核对修复结果 |
| `backend/tests/operator-credential-delegation.test.ts` | 具名工位分配、端点及模型授权与撤销 |
| `backend/tests/operator-faults.test.ts` | 故障去重、丢失通知补建、显式重试和产物验证 |
| `backend/tests/fault-wait-api.test.ts` | 定时复查的取消回执、访问权限、CSRF、过期请求和幂等性，以及历史复查日志的项目隔离、游标分页与 SSE |
| `backend/tests/operator-experience-review.test.ts` | 厂长巡检开关与恢复、逐次取消、空闲跳过、业务变更唤醒与打印产物回执 |
| `backend/tests/operator-machine-client.test.ts` | 已安装 SDK 的单次交付、回执和退避、分片校验、浏览器会话和批处理调用。通过真实文件邮箱核对原会话与暂停 Machine 的完整观察、历史复读、快照兼容及完成后拒绝，另核对桌面标注依据、纠正、撤销和九种语言的权限说明 |
| `backend/tests/desktop-mailbox.test.ts` | Operator 真实文件邮箱和模拟桌面源，覆盖授权范围、精确附件、脚本交接、任务失效与邮箱销毁 |
| `backend/tests/continuous-perception.test.ts` | 核对单飞调度、撤销唤醒、过期拒绝、增量基准和引用轮换 |
| `backend/tests/execution-authority.test.ts` | 核对审批前计划冻结、尝试与用途绑定、同一输入域的别名互斥、接管、撤权和对账授权 |
| `backend/tests/perception-lease.test.ts` | 校验尝试和代次绑定、租约过期与撤销、权限隔离、恢复重授权、预算原子扣减和续期保留用量、可信决策切换、迟到扣费与同编号重入 |
| `backend/tests/desktop-execution.test.ts` | 在审批前检查宿主能力交集、逐步证据、输入与等待上限、签发记录淘汰和异步结束回执 |
| `backend/tests/perception-runtime.test.ts` | 使用模拟来源和 SQLite，校验授权、在途撤销、桌面纠正、画布重置与迟到交付、图片和计划失效、标注迁移与撤销、回执绑定与旧依据失效、已交付的决策依据、动作审批、异步中断与恢复、重开租约的用量和游标、计时、经验重绑、受信检查点、短时监听、跨来源工位预算、监听详情与事件分页、迟到扣费、并发等待、提前确认、完成写入时的阻断竞争与重启恢复，以及持续帧摘要注入、同回合读取配对 PNG、缓存授权撤销和同一回合预算 |
| `backend/tests/operator-perception.test.ts` | 经 Operator 文件邮箱和同步、异步 SQLite 核对感知操作目录、持续帧读取参数传递、桌面区域纠正的同租约授权和修订检查、计划依据、防篡改与防重放、交接后租约失效和撤权、本地 Harness 生命周期、原会话唤醒、防止重复恢复与日志脱敏 |
| `backend/tests/perception-scheduler.test.ts` | 校验调度与专家预算、每租约串行、资源限额、公平性和取消，以及兼容来源的采集合并、撤权和历史隔离 |
| `backend/tests/perception-sharing-stress.test.ts` | 32 个模拟 Agent 对照私有与共享采集，核对逆序并发、撤权取消、失败重试、过载拒绝及资源回收 |
| `backend/tests/perception-wake.test.ts` | 使用同步与异步事件库验证等待登记、落库触发、回合中暂存、重建调度器后恢复、取消和撤权 |
| `backend/tests/perception-wake-acceptance.test.ts` | 用短时受控文件和隔离 Harness 验证等待登记、落库、单次恢复与确认。十分钟记录由独立脚本生成 |
| `backend/tests/perception-harness.test.ts` | 核对 Harness 能力、回合间事件预览、低优先级可靠事件消费确认、未读预览不得确认、外部来源缺口、决策依据失效和 DeepSeek 离线用量估算 |
| `backend/tests/perception-context.test.ts` | 核对初始结构、可信增量、同帧修订、已交付引用与标注来源、缺口重建、事件详情排序去重与完整省略数、稳定上下文、阶段性压缩、图片分级、去重扣费、拼图编号及像素权限复验 |
| `backend/tests/perception-events.test.ts` | 使用同步和异步 SQLite 核对订阅隔离、关键事件、连续确认、队列缺口，并验证监听停滞、失联、超时、证据引用上限、目标关闭与产物复核 |
| `backend/tests/perception-experience.test.ts` | 验证受信检查点、独立复核、跨运行核验、目标重绑和建议计划的独立审批 |
| `backend/tests/perception-trace.test.ts` | 核对执行经验复核、跨会话重绑定与失效，验证分段计时、缺失费用、并发时钟和配对实验的失败记录 |
| `backend/tests/perception-trace-adapter.test.ts` | 核对 Harness、工具请求和执行控制回执的关联，验证尝试隔离、异步受理与终态、取消及缺失时间点 |
| `backend/tests/desktop-continuous.test.ts` | 核对桌面预热、精确同帧、缺帧、授权、冷启动、过期、收回和经验范围 |
| `backend/tests/browser-continuous-perception.test.ts` | 核对浏览器持续融合、动作隔离、只读快照、撤权、冷启动、增量读取和无头页面观察 |
| `backend/tests/desktop-perception.test.ts` | 模拟 RGB 源和原生会话，核对帧序、来源、回收、尺寸变化、降质拒绝、撤权、并发、像素及诊断隔离，验证连续新观察的像素比较独立于控件数量和历史复读 |
| `backend/tests/desktop-perception-experience.test.ts` | 模拟桌面会话，核对最新精确帧的已展示引用、经验写入权限、核准修订回填与宿主证据隔离。覆盖误检预筛、跳过项的修订复核、伪造命中、缓存副本隔离、误检隐藏、冲突与容器保护、教学限制、撤销竞争、空列表通知、256 与 257 条记录的边界、原始像素和历史复读 |
| `backend/tests/desktop-experience-operator.test.ts` | 经 Operator 调用同步和异步 SQLite，核对桌面候选与审核、误检隐藏与更正恢复、修订和撤销、跨尝试复用与旧帧拒绝，以及授权归属和来源隔离 |
| `backend/tests/desktop-experience.test.ts` | 同步和异步 SQLite 关闭重开后的桌面经验、图标与上下文证据校验、误检记录的三项证据和审批要求、网页拒绝误检写入、宿主授权和复核、网页及应用分区隔离、并发修订、撤销和永久清理，以及 MCU 纠正候选、审批竞争和失效 |
| `backend/tests/ui-experience.test.ts` | 外部验收文件。覆盖 UI 经验的宿主审核、权限隔离、并发改标、撤销与同步及异步业务清理。默认仅使用本地模拟页面，不进入默认单元或 Bun 验收。设置 `MAO_TEST_UI_CHROME` 后使用隔离 Chrome 实测同页截图、控件框与重开后的读取。再将 `MAO_TEST_UI_NATIVE_HOST` 设为独立仓库 `integration/mao-experience-native.ts` 的绝对路径，并将 `MAO_TEST_UI_LIBRARY` 指向受信任的 MCU 库，在独立测试进程用临时副本验证 Rust 图标移位匹配、上下文隔离、空白拒绝与冲突处理 |
| `backend/tests/machine-proof.test.ts` | 对照默认脚本边界的生产求值、调度表和 Lean 证明。设置 `LEAN_EXE` 后另验内核证明及未知效果重试反例 |
| `backend/tests/lean-runtime.test.ts` | Lean/Elan 工具链默认不下载，显式启用时使用固定版本、平台资产和 SHA-256 清单，未验证的本地副本保持 blocked |
| `backend/tests/operator-program.test.ts` | 托管脚本接管、自动化声明、断点、限流、失联恢复、连续故障升级与领取权 |
| `backend/tests/inside-capabilities.test.ts` | Inside 三协议发现、原生 MCP 单次调用、MCP/OpenAPI/GraphQL revision 与 source generation 传递、分配、动态撤权、审批和未决效果 |
| `backend/tests/operator-program-delivery.test.ts` | 不依赖 MCU 的实际 CLI 派发、 双控制面下技能独立试用、漏交后修复、拒绝重复执行、Machine 交付、暂停恢复及幂等 |
| `backend/tests/operator-skills.test.ts` | 工位自存技能、独立运行验证、并发试用与授权分享 |
| `backend/tests/bun-runtime.test.ts` | 验证启动与前端构建不安装浏览器驱动、驱动按需安装与重试、外置固定版 CloakBrowser 可由 Bun 加载，核对 Web 构建内的许可证和第三方声明。核对根包、前端和全部受管 Harness 的清单、锁定依赖及候选发布文件，防止重新附带 Node 运行程序 |
| `backend/tests/management-writer.test.ts` | HA 配置缺失、权威记录丢失、写端未知时冻结与外部动作核对 |
| `backend/tests/management-core.test.ts` | 管理命令、会话竞争、写端身份核对、权威切换、外部结果和审计 |
| `backend/tests/execution-plane.test.ts` | 主机登记、资源匹配、任务执行、接管与传输，受托服务逐项登记、共享范围、节点缓存与撤销检查、执行主机断连/撤销对绑定 Machine 的生命周期回调、历史任务核对及安全点让出 |
| `backend/tests/execution-capacity-backoff.test.ts` | 多主机容量拒绝独立退避、到期重试、启动清理、连接换代与检查点归还 |
| `backend/tests/execution-bandwidth.test.ts` | 节点共享上传与下载带宽、确定性计时、取消、重试、配对节点分段传输及断点恢复 |
| `backend/tests/deepseek-ptc.test.ts` | DeepSeek PTC 的 Bun 类型擦除、末表达式、异步函数体、禁用宏、受管子进程启动及私有管道多轮收发 |
| `backend/tests/operator-tools.test.ts` | Bun 工具发现、直接打印禁令、尝试所有权和托管程序交接前后的邮箱反馈语言 |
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
| `backend/tests/async-server.test.ts` | 异步就绪与运行时缓存、业务系统、项目、Talk、Foreman、平台备份、异步入站和幂等运行 HTTP 路由闭环 |
| `backend/tests/async-security.test.ts` | Promise-only async 控制面 Bearer 身份认证、CSRF 写请求约束、公开 Ingress、业务系统范围隔离及 Run 证据的项目范围和凭据边界 |
| `backend/tests/objective-authority.test.ts` | 工位契约和目标授权、密钥拒绝、恢复泵生成只读发现资产、事件水位、跨连接预算竞争和 UTC 日界 |
| `backend/tests/objective-rules.test.ts` | 目标规则的有限事实求值、成功率阈值、预算请求创建和事件去重 |
| `backend/tests/objective-source-closure.test.ts` | 远程目标历史的 CAS、冻结 Registry 和 Vault 引用校验，隔离源读取配置与目标配置 |
| `backend/tests/objective-source-release.test.ts` | 远程目标源端释放、暂停及未收尾检查、移交标识重放、并发放行和独立目标恢复代次 |
| `backend/tests/job-evidence-assets.test.ts` | 工位证据资产登记和读取、Job Gate 封存与物料引用、重复登记、密钥与缺引用拒绝 |
| `backend/tests/objective-plan.test.ts` | 目标计划结构、资产与执行来源、Registry 授权交集、已封存物料、认领围栏、重复提交及阻塞周期结案 |
| `backend/tests/m17-witness.test.ts` | M17 配置预检、终态输入与固定镜像、含共享语言资源、YAML 和技能目录的隔离源码、真实 Bun 子进程证据、事件水位与协议快照 |
| `backend/tests/m17-live-resources.test.ts` | 固定提交的见证资源清单、单格与四格的产线依赖、资格凭据引用、缺资源及拒绝结果中的私密值 |
| `backend/tests/objective-dispatch.test.ts` | 固定 Worker 运行时、跨连接认领、单次 Run 绑定、Job 来源、预算保留和结算、终态及撤销拒绝 |
| `backend/tests/objective-worker-mcp.test.ts` | 经离线 Worker 注册 MCP，按 ACP 会话及工具消耗单次授权，拒绝越权参数与其他 Run，重放开单并读取已持久化终态 |
| `backend/tests/objective-evaluation.test.ts` | 受控 Job 证据、实际脚本和 Gate、来源链与事实校验、收尾租约接管和原子结算 |
| `backend/tests/objective-worker.test.ts` | 双语目标规划和证据选择的环境与授权分支、两个异步入口的离线发现、Worker 开单、Registry 实际脚本工位、唯一 Run 及 Foreman 契约结案，双控制面按主机分别授权规划、Registry Worker 和收尾 |
| `backend/tests/async-coordinators.test.ts` | 默认 Promise-only Foreman/Operator 执行器、官方 Harness 会话回执、新建会话时保留在途任务并隔离历史续聊、缺失 Harness 时的等待和恢复，HA 原生账号授权和跨主机会话隔离 |
| `backend/tests/async-foreman-control.test.ts` | 反馈与厂长轮次关联、幂等创建改进运行、修订生效、精确终止和重派 |
| `backend/tests/ingress.test.ts` | 认证入站 Webhook、JSON Material、幂等重复请求、BusinessRun 触发、二进制 CAS、文件下载和 AsyncIngressService Repository 边界、事务内并发限流、重启与同键异文冲突 |
| `backend/tests/delivery-webhooks.test.ts` | 项目范围、回执防递归、Webhook HMAC 签名、状态持久化、失败重试和取消，以及 AsyncDeliveryWebhookManager 通过 AsyncBusinessStore Repository 访问 SQL 的边界、按可见范围倒序查询最近投递 |
| `backend/tests/backup.test.ts` | SQLite、CAS 与 Registry Git bundle 备份，检查原 ID、仓库与上传文件字节、Git 引用、凭据边界和损坏情况，历史队列及在途工作逐项核对 |
| `backend/tests/platform-backup.test.ts` | `mao-platform-backup/1` 多业务系统导出、CAS 闭集、目标 provider 导入、业务标识重映射以及多系统事务失败回滚 |
| `backend/tests/business-records.test.ts` | 物料查询、业务 产线 迁移与长链环路校验、跨平台 URI 凭据脱敏，以及同一 Conversion 从 planned/running 幂等升级为 completed 的状态合并 |
| `backend/tests/business-runtime.test.ts` | 业务 产线 节点集合限定执行范围、Operator 来源只读交接、缺少来源工具时的 waiting_resources 和资源请求、暂存物料的成功登记和下游挂载、文件下载授权、超时清理、启动前的运行时就绪和容器 Operator 的 ACP 能力边界 |
| `backend/tests/business-resource-descriptors.test.ts` | 外部资源的 provider、认证方式、能力和绑定目标投影，以及 secret value 不进入资源描述 |
| `backend/tests/machine-exec.test.ts` | Machine 原生终端的 argv、cwd、stdin、原始输出和退出回执 |
| `backend/tests/machine-output-evidence.test.ts` | Machine 通用输出保留来源 URL、采集时间、授权状态、置信度和原始命令等证据字段 |
| `backend/tests/factory-run.test.ts` | 工厂级调试和启动模式、跨生产单元成功派发、冻结连线、重启恢复、重复完成和下游准入失败、按目标冻结汇合策略、缺参等待及补参防重 |
| `backend/tests/business-recycle.test.ts` | 生产单元删除范围、二次确认、取消运行、授权隔离、恢复与 24 小时到期边界 |
| `backend/tests/async-business-recycle.test.ts` | 异步生产单元回收站、执行器停止、恢复授权及服务重启后的清理 |
| `backend/tests/business-purge.test.ts` | 同步与异步永久清除、外键顺序、共享记录与其他生产单元保护 |
| `backend/tests/recycle-executions.test.ts` | 删除正在运行的生产单元时中止脚本和 Registry 沙箱，恢复后保持旧运行已取消 |
| `backend/tests/business-graph-shadow.test.ts` | 同步和异步发布回放已封存物料，校验输入变化、未覆盖工位、预期改线与拒绝时的生效版本 |
| `backend/tests/production-releases.test.ts` | 两个控制面的发布与回滚、事务中断、请求重放、资源变更、运行版本冻结、检查点接管及失败尝试血缘、显式发布固定脚本、Machine 与技能、领取时复核授权、多跳血缘分页、防环、截断、主机隔离与物料别名 |
| `backend/tests/production-setup.test.ts` | 两套控制面的架构预检、工位预留、项目隔离、版本冲突与引用校验、发布版本与实际执行一致、旧画布冲突 |
| `backend/tests/production-delivery.test.ts` | 两种控制面按端口收货、数值条件、独立质检发布与文件复核、篡改和旧回执拒绝、手动物料筛选、ACP 空交付拦截、主 Machine 查询、替换后受控重建、邮箱重建反馈语言及新旧运行验收关联、领取权、血缘校验、重试、故障核销、历史契约升级和只读待核对清单 |
| `backend/tests/production-architecture.test.ts` | 以物料/产物价值边界划分生产单元、隐含多阶段与多价值产物警告、空输入契约、AI bootstrap 的 script/program 替换目标、同步架构投影及产物 supersedes 血缘、显式端口隔离、类型与结构兼容校验 |
| `backend/tests/business-graph-harness-shadow.test.ts` | 同步和异步发布的离线 Harness 样本、固定启动配置、输出摘要、重复执行、绑定变化后的证据失效及异步外部合成样本的授权和凭据隔离 |
| `backend/tests/material-files.test.ts` | 验证暂存普通文件、按摘要复用输入挂载、跨读取边界的密钥检测及临时文件清理 |
| `backend/tests/cli.test.ts` | 分组帮助、禁用的业务写入、Bun 工厂命令、生产远程 provider 的同步 CLI 拒绝和 async server 边界、平台备份 CLI 的创建、校验和恢复、登记仓库与读取生产单元 产线、只读 Registry 检查与用法、缓存查询和失效、跨 epoch 重建、从冻结快照恢复审批和调度运行 |
| `backend/tests/status.test.ts` | 工厂状态、按告警确定退出码、费用口径、Prometheus 文本及按活跃工位查询持久 Run 指标 |
| `backend/tests/business-package.test.ts` | 业务包 CLI 跨目录移交、平台隔离清单、字节闭包校验、生产导入失败后的 blob 回滚、未来保护 envelope 拒绝和已知密钥拒绝、单包参数绑定、整包原子验收、回退和重启恢复 |
| `backend/tests/business-bundle.test.ts` | 多生产单元选择性 ZIP bundle、共享 CAS 去重、成员文档闭包校验和跨主机 ID 重映射 |
| `backend/tests/archive-transfer.test.ts` | Web 分块上传回执、暂存凭据的验证和重试、安装前输入阻断、ZIP/TAR 安装结果恢复与幂等、过期清理保护已提交的凭据 |
| `backend/tests/archive-linked-git.test.ts` | Machine Git 历史中的已知凭据替换、未改内容保持原对象、提交和合并关系重写、分支与草稿引用及 Git 完整性校验 |
| `backend/tests/archive-json-strings.test.ts` | 分块处理 JSON 和 JSONL 字符串，保留未修改字节并处理跨块转义和无效输入 |
| `backend/tests/archive-linked-credentials.test.ts` | 编排数据与文件中保险箱关联值的去重、跨块替换、回填转义、正文键名、冲突和标签保护 |
| `backend/tests/external-archive.test.ts` | 使用冻结 Registry 声明的外部资源、脱敏与 CAS 摘要绑定、恢复与目标资源重绑 |
| `backend/tests/machine-postgres.test.ts` | 拒绝越界 PostgreSQL 连接，覆盖封存与撤销。设置 `MAO_TEST_MACHINE_POSTGRES_DSN` 后另验真实 PostgreSQL 事务、Git 与数据库跨工厂归档、迁移后写入及再次迁移。 |
| `backend/tests/postgres-native-credentials.test.ts` | 原生 PostgreSQL TAR 的 COPY 字段替换、其他字节保留与不受支持区段拒绝。设置 `MAO_TEST_POSTGRES_NATIVE_DSN` 后另验真实 PostgreSQL 的源库保护、HMAC 与摘要固定校验、缺少凭据时阻断和目标数据恢复。 |
| `backend/tests/archive-review.test.ts` | 业务指定 Operator 的审查配置、与输入摘要绑定的脱敏、CAS 附件闭包、不可审查内容排除和篡改校验 |
| `backend/tests/machine-development-trial.test.ts` | 双控制面 Git 私有修订、试运行状态与回执隔离、开发授权撤销及发布基线变动 |
| `backend/tests/machine-development.test.ts` | Machine Git 分支、签出、并发提交保留、发布与回滚审批、PostgreSQL 版本兼容声明、跨工厂业务包恢复及授权重置 |
| `backend/tests/git-lfs.test.ts` | Git LFS 指针、仓库与下载来源隔离、跨域只读授权、传输完整性和撤销 |
| `backend/tests/git-gateway.test.ts` | Git 独立令牌、保险箱连接、真实客户端互操作、引用保护和资源修订映射 |
| `backend/tests/authored-machine.test.ts` | Bun Machine 固定源码快照、共享状态并发写入、防止过期工位提交、调用回执幂等和 Bundle 导入后两个无项目 Operator 通过邮箱客户端共享状态。设置 `MAO_TEST_AUTHORED_MACHINE_PODMAN=1` 让导入回归使用真实 Podman 容器执行 TS 入口 |
| `backend/tests/browser-machine.test.ts` | 网页 Machine 同页交接、验证码暂停与原页恢复、pre/post dispatch pending 与回执、原 UnitRun/input、Agent 验证码动作边界、Session 验证码、回退与幂等。设置 `MAO_TEST_CHROME_EXECUTABLE` 时用真实 Chrome 走验证提示/点选解题/原调用恰好一次、入口第一步暂停、轮播不暂停和选择器变化回归 |
| `backend/tests/browser-capabilities.test.ts` | 浏览器能力版本、CDP 方法作用域、页面级与浏览器级命令授权边界 |
| `backend/tests/browser-perception.test.ts` | 使用模拟感知宿主核对帧与视图配对、裁图和详情质量限制、并发与空闲回收、授权复查、关闭时拒绝在途发布及可选原生处理失败时保留原页面 |
| `backend/tests/browser-file.test.ts` | 工作台文件分块暂存、内联文件句柄、大小边界和服务关闭后的临时文件清理 |
| `backend/tests/machine-web-gateway.test.ts` | 真实 Bun HTTP 监听验证管理子路径、共享与独立端口、浏览器来源隔离、两类鉴权、TLS 前置 Host、端口重绑、流与 WebSocket。 |
| `backend/tests/machine-web-runtime.test.ts` | 同步和异步管理入口、申请所属业务隔离。设置 `MAO_TEST_WEB_RUNTIME=1` 后以真实 OCI Containerfile 验证健康切换、失败保留旧服务、进程重启与 Git 版本回滚。 |
| `backend/tests/browser-captcha.test.ts` | 验证码模式与轮播排除、推荐策略、扫描脱敏、截图坐标空间与局部 CAPTCHA 附件绑定 |
| `backend/tests/browser-authorization.test.ts` | 浏览器验证页与可见登录标识、登录弹窗和后台恢复、OAuth PKCE 状态和授权码幂等、设备码退避及 Vault 凭据边界；无头验收自动用真实 Chrome 验证整页登录跳转后延迟账号标记仍自动确认授权 |
| `backend/tests/portable-sanitizer.test.ts` | CLI 分享包及其他继续调用通用脱敏规则的路径，覆盖提示词、嵌套配置、本地路径、URL 凭据和跨读取边界密钥 |
| `backend/tests/changesets.test.ts` | ChangeSet 受理、Git 候选、MRL 风险、合同验证和影子运行 |
| `backend/tests/foreman-sources.test.ts` | 厂长接入项目时加载已授权来源，遮蔽凭据并在取消后释放挂载 |
| `backend/tests/foreman-project-upload.test.ts` | 两套控制面核验本地项目上传卡权限、文件路径和摘要，排除私密文件，检查原会话只恢复一次 |
| `backend/tests/foreman-talk-attachments.test.ts` | 同步和异步厂长对话的实际文件提交、追加、范围校验、伪造引用拒绝、挂载字节及临时目录清理 |
| `backend/tests/harness-credential-target.test.ts` | 共享密钥轮换、具名配置定向复用、厂长凭据委托与撤销、同步和异步服务的越权及失效来源检查 |
| `backend/tests/foreman.test.ts` | 厂长队列、跨重开状态库的队列序号、运行中取消、新建会话及历史续聊的上下文隔离、官方 Harness 回复与完成事务、容器邮箱的业务持久化、生产单元登记、单个项目密钥请求、项目来源交接和暂存文件清理 |
| `backend/tests/remote-harness.test.ts` | 双入口远程工位的实际派发、工具逐次验权与回执复用、主机绑定纯文本对话、节点登录范围、固定命令和环境、领取后失权、取消、结果待核对及禁止本机回退 |
| `backend/tests/foreman-action-context.test.ts` | 同步和异步存储按项目、运行、工位引用解析等待请求、信号和回执，包括旧版等待记录 |
| `backend/tests/foreman-plan-turn.test.ts` | 厂长计划正文、澄清回复、原生审核和只读业务邮箱 |
| `backend/tests/foreman-talk-source.test.ts` | 同步及异步对话历史和 SSE 按项目范围投影触发消息，恢复在最近窗口之外有回复或正在运行的轮次来源 |
| `backend/tests/foreman-cancelled.test.ts` | 同步及异步服务按权限分页读取全状态历史，合并计划、执行轮、追加和回复。兼容最近 24 小时取消列表，验证队尾重试、重复请求、问题与权限办理、旧卡失效和原业务状态 |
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
| `backend/tests/api-messages.test.ts` | 两种 HTTP 入口的消息标识、原始诊断、按错误码及文案区分的九语错误消息，覆盖脚本竞争、图版本和发布资源核验失败 |
| `backend/tests/web-runtime-settings.test.ts` | 九语界面与提示词独立选择、浏览器工作台投影比例、画布像素、坐标换算和拖动边界。设置页运行环境的连续布局、三种模式的说明与字段、Harness 运行位置和宿主机边界。设置 `MAO_TEST_CHROME` 后验证设置草稿、首屏重试、桌面与窄屏导航、看板和跨页滚动边界、焦点、资源空态、宪法修改方案、从生产单元标题引用到厂长草稿、跨单元保留厂长对话和实时状态、历史对话续聊和新建会话。 |
| `backend/tests/web-contract.test.ts` | Web 图查询边界、增量日志游标、Foreman 事件游标和业务记录元数据脱敏 |
| `backend/tests/operator-recovery.test.ts` | Operator 领取归属、会话更新和结果提交的归属校验、Linux 确认原进程退出后的恢复及其他环境保留未知状态 |
| `backend/tests/operator-handoff.test.ts` | 两种控制面的 Operator 信号默认值、阻塞升级、非法请求、问题处理，以及业务暂停期间的答复、授权、资源和取消重试 |
| `backend/tests/operator-signals.test.ts` | Operator → Foreman 信号去重、Harness 事件解码和统一消息链路 |
| `backend/tests/harness-matrix.test.ts` | 八种 Harness 的离线 ACP 矩阵，160 个双角色通用检查、80 个厂长和 80 个 Operator 业务检查。对不支持的能力验证明确拒绝及无副作用。 |
| `backend/tests/acp-upstream-model.test.ts` | 八个官方 Harness 的上游模型传入、新建与恢复、现代和旧版 ACP 协商、配置回调中的模型标识及拒绝时阻止提示发送 |
| `backend/tests/harness-provider-model.test.ts` | ZCode、Antigravity 的本机与容器模型配置和隔离挂载 |
| `backend/tests/harness-local-routes.test.ts` | 本机探测、管理员下载、复检和路径保密 |
| `backend/tests/harness-local-status.test.ts` | 本机完整受管包和仅补齐适配器的检测与缓存复用 |
| `backend/tests/harness-image-upgrade.test.ts` | 动态发行包解析、校验与隔离构建 |
| `backend/tests/harness-upgrade.test.ts` | 同步和异步容器升级、并发合并、失败回滚、冻结任务及重启后默认摘要 |
| `backend/tests/harness.test.ts` | 八个官方 Harness 的目录、双语角色文件、共享提示前缀、Claude/Codex 思考与预算参数、可信 Foreman 官方无人值守参数、Pi 与 Qwen Code CLI 参数、Windows 原生 Claude Code 路径、ACP 会话和执行参数协商、事件流、有界脱敏 stderr，以及可信 Foreman 的 root 工作区和隔离 bridge 网络边界 |
| `backend/tests/thinking-capabilities.test.ts` | Harness、模型和思考效果选项的能力映射与端点过滤 |
| `backend/tests/trusted-foreman-image.test.ts` | 受管 Foreman 镜像按 Harness runtime 选择、拒绝 `mao-test/operator` 测试夹具，并清理历史错误镜像 |
| `backend/tests/harness-verification.test.ts` | Harness 配置通过官方 CLI 和 ACP 验证，检查结果投影、运行时就绪、超时和配置更新 |
| `backend/tests/deployment.test.ts` | 生产 systemd user service 不固定 Podman，Podman/Kiri readiness 由 Bun 控制面选择，生产镜像使用 Bun frozen lockfile 构建并排除运行态构建上下文 |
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
| `backend/tests/local-business-matrix.test.ts` | 本机双控制面通过脚本 Operator 调用真实 Bun Machine，核验产物、回执和失败状态。显式发布后修改脚本和 Machine 仍交付原版本。 |
| `backend/tests/local-runtime.test.ts` | 新工厂默认本机、两套控制面切换和重启、就绪探测、子进程环境与目录隔离。 |
| `backend/tests/runtime.test.ts` | 运行时状态缓存、就绪去重与失败诊断 |
| `backend/tests/harness-interfaces.test.ts` | OpenAI、Anthropic、Gemini 模型目录解析，New API 兼容响应和模型到官方 Harness 的确定性匹配 |
| `backend/runtime/kiri.test.ts` | Linux 套接字、标准和 headless 私有 socket 的服务就绪与受限容器参数 |
| `backend/runtime/podman.test.ts` | 沙箱参数、受管出网配置、rootless 探测、Linux 服务恢复诊断和命令日志 |
| `backend/runtime/dockerhub-mirror.test.ts` | Docker Hub 镜像引用解析、GeoIP 多端点回退、区域判断、manifest 吞吐排序和失败回退 |
| `backend/mrl/checker.test.ts` | MRL 表达式静态类型、模板和分段求值预算 |
| `backend/mrl/cli.test.ts` | MRL 命令行输出和用法 |
| `backend/mrl/factory.test.ts` | Registry YAML、布局和 schema |
| `backend/mrl/mrl.test.ts` | MRL 求值、宏和关系查询 |
| `backend/mrl/rules.test.ts` | MRL 规则解析、连接、守卫、否定和派生步骤预算 |
| `backend/mrl/proof.test.ts` | MRL 责任人、下一步决策和有限期限的闭环证明 |
| `backend/mrl/machine-v2-design.test.ts` | 对 `output/design/mao-machine-v2` 的 default/custom 生命周期、脚本作者责任和有限下一步执行组合证明 |
| `tests/fakes/fakes.test.ts` | Bun validator、官方转录形状和模型上游夹具 |

### 7.2 独立验证

工具策略回归和 Web 测试由完整校验分开运行。真实 SQL 兼容性、官方 Harness 会话、浏览器、CrossDesk、容器、Lean 和数据库见证按所选环境单列结果。默认 `bun run verify:bun` 只运行自包含的单元和 Bun 验收。`bun run acceptance:external` 只运行带有 `@external-acceptance-file` 标记的主机集成测试文件，不负责下载或安装依赖。

`backend/tests/web-runtime-settings.test.ts` 检查厂长时间线、事项回执、运行、业务包与交付状态的本地化。设置 `MAO_TEST_CHROME` 后还检查九语往返切换、提示词独立性、浏览器授权弹窗标题、用户名称、实时调用与历史记录的状态，以及暂停和恢复时的说明。`frontend/tests/foreman-draft.test.ts` 核对引用类型与用户原文的显示。`frontend/tests/i18n.test.ts` 验证九语目录、插值和复数、原始内容与诊断标识，并检查 JSX 正文、标题、占位和无障碍属性中直接写入的中文常量，`backend/tests/business-recycle.test.ts` 将 README 语言列表与删除确认契约对照。

`frontend/tests/action-messages.test.tsx` 验证事项卡片仅本地化类型、参数与模板全部匹配的平台通知和上传回执，保留用户原文。`frontend/tests/project-upload.test.tsx` 检查只有待处理的厂长上传卡提供本地项目选择，以及浏览器端的私密文件过滤、相对路径和答复内容。

`frontend/tests/browser-authorization.test.ts` 检查普通登录卡缺少活动页面时的操作提示、验证状态、九语授权页签及工作台错误提示。

`frontend/tests/asset-preview.test.tsx` 覆盖按需读取单项产物正文、预览身份匹配、嵌套记录与来源展示、链接安全、表格和截断提示。

`frontend/tests/harness-credential.test.tsx` 检查凭据卡的目标、同 Harness 密钥复用、指定工位授权和选项请求。设置 `MAO_TEST_CHROME` 后，`backend/tests/web-runtime-settings.test.ts` 还验证真实弹窗提交及密钥隔离。

`frontend/tests/foreman-draft.test.ts` 覆盖同一工厂内跨单元共享草稿、独立页面内存隔离、收起重开、在途编辑及新建会话后的草稿清理。`frontend/tests/foreman-talk-history.test.ts` 覆盖同一故障的修复、重跑与验收消息归并、跨单元追加的业务归属、历史对话续聊、计划执行合并、跨页暂停恢复、增量回复和新旧会话隔离。`frontend/tests/archive-import.test.ts` 覆盖验收参数快照与整包重开。`frontend/tests/harness-settings.test.ts` 覆盖角色和 Harness 切换、网络控件及验证状态。

## 8. 错误示范与正确示范

省略路径开头的 `./` 时，Bun 可能按名称匹配发布目录的测试副本。先执行 `bun test ./backend/tests/cli.test.ts` 等定向测试，再执行完整校验，并单独报告有环境要求的项目。

## 9. 风险与注意事项

旧的阶段表和测试数量仅用于历史追踪。真实数据库、容器、浏览器与官方 Harness 的验证需要对应环境、镜像或凭据，按[开发指南](../../docs/zh-CN/development.md)单独执行。

