# 官方 Harness 的启动、协议与验证

## 1. 目的与范围

区分业务图使用的官方 Harness 会话和 Registry 工位使用的 OperatorRuntime 配方。前者由厂长或 Operator 协调器启动，后者由 Runner 根据冻结规格执行。平台补充任务、工具契约和运行环境，模型交互由对应 Harness 负责。

## 2. 依赖

- 实现：`backend/src/harness.ts#officialHarness`
- 实现：`backend/src/perception-harness.ts#perceptionHarnessCapabilities`
- 实现：`backend/src/perception-harness.ts#recordPerceptionHarnessEvent`
- 实现：`backend/src/operator-perception.ts#withPerceptionTurn`

- 实现：`backend/src/a2a-mailbox.ts#externalForemanPermission`

- 实现：`backend/src/harness.ts#HarnessSessionRequest`
- 实现：`backend/src/harness.ts#harnessPrompt`
- 实现：`backend/src/dsh-perception.ts#openDshPerception`
- 实现：`backend/src/acp.ts#AcpSession`
- 实现：`backend/src/prompt-library.ts#PromptLibrary`

- 实现：`backend/src/acp.ts#configureAcpModel`
- 实现：`backend/src/acp.ts#resolveRequestedModel`
- 实现：`backend/src/acp.ts#acpSpawnForRoot`
- 实现：`backend/src/harness-adapters.ts#localHarnessStatus`
- 实现：`backend/src/harness-local-routes.ts#localHarnesses`
- 实现：`backend/src/harness-local-routes.ts#installLocalHarness`
- 实现：`backend/src/harness.ts#officialHarnesses`
- 实现：`backend/src/harness.ts#useAcpProcess`
- 实现：`backend/src/harness.ts#harnessEndpointEnv`
- 实现：`backend/src/acp.ts#AcpTransport`
- 实现：`backend/src/acp.ts#acpStopOutcome`
- 实现：`backend/src/acp.ts#codexThreadFailed`
- 实现：`backend/src/harness.ts#harnessFailurePayload`
- 实现：`backend/src/operator-faults.ts#unitFaultDetails`
- 实现：`backend/src/operator-binding.ts#missingNamedCodexCredential`
- 实现：`backend/src/harness-credential-card.ts#operatorCredentialWait`
- 实现：`backend/src/harness-credential-card.ts#wakeCredentialDiagnosis`
- 实现：`backend/src/operator-acp-permission.ts#operatorAcpPermission`
- 实现：`backend/src/acp.ts#defaultAcpSpawn`
- 实现：`backend/src/harness-local.ts#hostHarness`
- 实现：`backend/src/harness-local.ts#localHarnessCommand`
- 实现：`backend/src/harness-local.ts#harnessBunCommand`
- 实现：`backend/src/harness-adapters.ts#managedAcpCommand`
- 实现：`deploy/harness/deepseek-bun.mjs#bunPtcArgs`
- 实现：`deploy/harness/deepseek-ptc-types.mjs#stripTypeScriptTypes`
- 实现：`deploy/harness/deepseek-ptc.mjs#ControlPipe`
- 实现：`backend/src/factory-release-builder.ts#checkBunReleaseArtifacts`
- 实现：`backend/src/zcode-harness.ts#zcodeBackendEnv`
- 实现：`backend/src/harness-adapters.ts#ensureHarnessAdapter`
- 实现：`backend/src/harness-adapters.ts#adapterOnlyRelease`
- 实现：`backend/src/deepseek-checkpoint-handoff.ts#checkpointTransferCommand`
- 实现：`backend/src/harness-verification.ts#verifyHarness`
- 实现：`backend/src/foreman-credentials.ts#resolveCredential`
- 实现：`backend/src/legacy/operator.ts#buildInvocation`
- 实现：`backend/src/legacy/operator.ts#parseTranscript`

## 3. 接口

官方 Harness 描述的 `perceptionCapabilities` 声明传输类型、恢复能力、回合间事件唤醒、关闭会话取消和宿主授权图片交付。CLI 和 ACP 均不声明生成中途插入消息的能力。启用感知后，动态内容仅追加在完整任务末尾。本机 dsh ACP 还可在已有工具步骤完成后的下一次模型请求前追加最新的授权图文。DeepSeek 的离线回放按调用方提供的每百万 Token 费率分别计算缓存命中、未命中和输出费用，仅记录估算。控制面不直接请求模型。接入方式见 [V6.2 事件与决策](perception-runtime.md#52-事件与决策)。

本地回合从 `metadata.perceptionTrace` 读取请求标识、时钟域、工具关联与最终用量。ACP 明确报告取消且没有传输错误时，按尝试取消尚未完成的请求计时。正常关闭会话不产生取消记录。整会话费用与逐请求费用分开记录。

- `HarnessSessionRequest` 可带 `promptLocale`、`promptLibrary` 和 `onAcpConfiguration`。ACP 与 CLI 共用 `harnessPrompt`，以本次选择的[提示词库](prompts.md)和语言拼接共享前缀、角色契约与任务正文。省略时使用随 MAO 构建的资源和平台提示词语言。

- `officialHarnesses` 列出运行时，`useAcpProcess` 选择已提供的进程入口。常规业务启动走 `AcpTransport`。仅显式提供 CLI 启动器且未提供 ACP 启动器时才选 `OfficialCliTransport`。**常规路径的 ACP 启动失败不会自动改用 CLI。**
- `verifyHarness` 在临时目录进行独立连通性验证。容器镜像解析和角色网络边界见 [沙箱](sandbox.md)。
- Registry 的 `buildInvocation` 返回 `argv、env、timeoutS、transcript`，`expandControlVars` 在参数和环境中展开调用方提供的控制变量。`parseTranscript` 仅接受 `stream-json` 和 `codex-jsonl`。

## 4. 数据格式

ACP 完成配置协商后、发送首个 `session/prompt` 前，可向调用方报告一次配置。回调中的 `model` 为协商选择，`agent`、`version` 来自初始化响应，`effort` 是适配器报告的当前思考选项，`efforts` 列出可选值。未报告的可选字段可以缺省。回调只提供配置观测，不能证明上游已完成任务或确认资源交付。

以下为当前项目登记的运行时标识和典型 ACP 入口，实际可执行路径取决于宿主安装、托管适配器或固定镜像。

| 标识 | ACP 入口 | 自定义端点的传递方式 |
|---|---|---|
| `claude-code` | `claude-agent-acp` | `ANTHROPIC_BASE_URL` |
| `codex` | `codex-acp` | `OPENAI_BASE_URL`，合并 Codex provider 配置 |
| `deepseek-harness` | `dsh-acp` 或支持 ACP 的别名 | `DEEPSEEK_BASE_URL` |
| `kimi-code` | `kimi --model MODEL acp` | `KIMI_CODE_BASE_URL` 和 `KIMI_BASE_URL` |
| `pi` | `openma-pi-acp` | `MAO_PI_BASE_URL` 及私有模型配置 |
| `qwen-code` | `qwen --acp` | `OPENAI_BASE_URL` |
| `zcode` | `zcode-acp-server` | `MAO_ZCODE_BASE_URL` 及临时配置 |
| `antigravity-cli` | `agy acp` | `GOOGLE_GEMINI_BASE_URL` |

Base URL 只接受 HTTP(S)，禁止用户信息、片段及携带凭据的查询参数。Codex、Qwen Code 和 Kimi Code 的根路径补 `/v1`，显式路径保留。凭据通过对应运行时的专用变量或配置传递。

## 5. 行为

外部 A2A 厂长会话关闭原生工具直通和全权限自动批准。ACP 只对固定邮箱命令进行单次许可，实际操作仍由[外部委托](a2a.md)范围和本轮判断约束。

设置页通过 `GET /api/web/harnesses/local-status` 查询本机程序和受管安装目录，检测不执行程序、不下载、不涉及模型凭据。管理员可用 `POST /api/v1/harnesses/:runtime/install-adapter` 按需安装并复检。检测与启动复用相同的工厂目录及安装解析逻辑。已有 CLI 时优先补齐 ACP，指定的程序路径无效时提示修正。安装不改变启用开关。

新建或恢复会话之前，厂长、Operator 和连通性验证通过各 Harness 的原生配置传入明确的上游模型。Codex 合并 `CODEX_CONFIG.model` 和 `model_reasoning_effort`，保留其他配置。模型未进入内置目录时，Codex 可能省略思考选项，此时使用已提交的原生参数。Claude、DeepSeek、Pi、Qwen 使用适配器支持的模型变量，Kimi、ZCode 和 Antigravity 使用命令或私有配置。显式上游的模型 ID 不受静态推荐名单限制。ACP 未列出目标时，按原 ID 申请选择，接受配置响应或当前会话的选项更新，兼容旧版 `session/set_model`。明确拒绝、歧义或确认为其他模型时在提示发送前终止。禁止静默改用其他模型或重放业务提示。

DeepSeek 的已关闭会话通过固定镜像中的 Bun 进程迁移。进程禁用自动安装与环境文件加载，保留只读根目录、无网络、指定用户与挂载边界。Linux 验收使用真实 Bun 进程核对二进制内容往返与禁止覆盖。

1. 先核对配置和启用状态。全新本机配置走本机 ACP。按指定程序、PATH、常用用户安装目录查找已有入口，Windows 支持 npm 命令包装器。指定了不存在的程序会报错。已指定容器镜像时使用镜像中的程序，不依赖宿主 ACP 安装情况。
2. ACP 使用标准输入输出传递 JSON-RPC。初始化后建立或按已声明能力恢复会话，校验模型、思考选项与所需模式，再发送提示。默认系统指令由 Harness 提供，平台上下文追加到任务中。恢复时历史回放不得冒充本轮输出。
3. 按协议识别完成、失败和异常断流。收到有效的 ACP 本轮终态无需等待进程关闭。CLI 诊断路径按各自的原生格式解析，保留有界、脱敏的失败信息。恢复游标被拒绝时不得假称原会话已恢复。
4. 验证要求会话正常结束且去除首尾空白后只返回 `MAO-OK`。忽略平台在握手时自行生成的权限模式诊断。来自 Harness 的同名记录、工具调用、结构化记录、密钥申请和 Operator 信号仍须判为验证失败。相同验证可合并，配置更新后旧结果不得覆盖新状态。
5. Registry 的 `stream-json` 读取最后一条类型为 `result` 的记录，提取费用、轮次、输入用量及会话标识。`codex-jsonl` 至少需要一次 `turn.completed`，出现 `turn.failed` 或 `error` 时按错误处理。

Qwen Code 厂长使用当前配置保存在保险箱的密钥，默认传入 `OPENAI_API_KEY`，不会借用 Codex 的部署密钥。平台显式凭据映射优先。

本机优先复用已有 ACP 入口。若只有 Codex、Claude Code、Pi 或 ZCode，平台使用相应的 `CODEX_PATH`、`CLAUDE_CODE_EXECUTABLE`、`PI_ACP_PI_PACKAGE_DIR` 或 `ZCODE_BIN` 绑定本机程序。首次安装按锁文件保留协议桥及其依赖，跳过已有 CLI 的包和原生二进制。完整包和精简包分别缓存。受管 JavaScript 适配器用 Bun 的 `--frozen-lockfile --ignore-scripts` 安装，不附带 Node 运行包。Antigravity 直接准备官方原生程序，Windows ZIP 由平台解包。ZCode 的 XZ 发行包仍需能解 XZ 的系统 tar。

受管 JavaScript 入口、识别出的 npm 和 Pi 包装脚本、带标准 Node 或 Bun 声明的入口使用当前 Bun 进程路径启动，禁用自动安装、工作目录环境文件和项目 Bun 配置。外部原生程序和自定义启动器保留自身参数与运行环境。Antigravity 本机临时配置无需容器挂载。

ZCode 的便携脚本与应用服务使用 Bun，按普通文件运行。DeepSeek 受管 ACP 核对所选运行包与实际模块解析路径，路径不符即失败。普通会话仍须完成自身的登录和模型校验。

DeepSeek 的可选 PTC 工具使用独立 Bun 进程。受管入口在内存中适配锁定版官方运行包的启动参数，保留原包、工具绑定校验、文件沙箱和进程管理。通过私有文件描述符 7 收发协议 2 消息，标准输出和错误分别计入输出预算。类型转换禁用 Bun 宏，保留异步函数体和脚本末表达式。脚本和异步函数体开头的 `"use strict"` 指令在类型擦除后仍须生效。默认 `per-call` 每次新建进程，`persistent-in-memory` 按所有者保留 REPL 状态，`vm-script` 仅在开启 `scriptPersistence` 时保留状态。宿主在每次调用时重新检查可用工具。官方提供方负责撤销、超时、取消、输出和消息上限以及状态释放。

升级 DeepSeek 后，按 `deploy/README.md` 运行 `tools/verify-deepseek-ptc.ts` 离线核验三种执行模式。日志和返回值共用输出预算。日志超限时，运行包在 `output` 中保留可容纳的前缀并标记 `outputTruncated`。返回值本身超限时，调用以 `output-limit` 失败。

子进程禁用自动安装、项目配置和环境文件。启动时只保留官方允许的系统路径和临时目录等信息，执行程序前清空 `process.env`。Bun 按 `maxOldGenerationSizeMb` 指定的 MiB 数监测进程相对启动基线的常驻内存增长，每 20 毫秒检查一次，超限终止子进程。此预算与 V8 老生代堆上限口径不同，采样间可能短暂超限。要求硬上限时还需在容器或操作系统配置资源限制。

本机模型选择为 `default` 时继续使用会话当前模型。显式模型仍须确认。未指定外部端点时，本机 Codex 和 Claude Code 可沿用各自的配置目录。授权登录由对应 Harness 处理。Windows 的 Claude npm 包优先使用原生程序，旧版 JS 包复用自己的 `cli.js`。Codex 和 Claude Code 原生程序的绝对路径达到 260 个字符时，使用 Windows 扩展路径启动。已发现可执行文件、已安装协议桥、已完成 ACP 初始化和真实模型验证成功分别是不同状态。

新建和恢复会话都传 `mcpServers` 数组，没有客户端 MCP 时传空数组。本机按需下载有独立时限。默认连通性检查在进程启动后计时，调用方指定的超时仍覆盖准备阶段。Claude ACP 会额外推送带有 `_meta.claudeCode.kind=informational` 和 `level=warning` 的诊断消息。仅在连通性检查中将该独立消息与助手答复分开，普通文本仍须完整匹配，业务会话仍可见原始通知。

本机使用实际工作目录及单独的请求目录。Codex 会话可写入本轮邮箱请求。Operator 可以单次获准通过平台提供的 `machine.mjs` 访问本轮邮箱、读取契约和编辑分配给它的 Machine 工作区。邮箱继续检查调用身份与操作授权。Objective Worker 在本机和容器中都使用 Bun 启动 MCP 桥，容器使用固定的挂载目标。本机执行以当前操作系统账户权限运行，平台的调用检查无法提供容器级网络或文件隔离。

具名 Operator Codex 配置使用自定义服务地址时，两个传输入口均需要 `OPENAI_API_KEY`。在解析委托、项目、资源绑定和配置凭据后仍缺少该变量，工位以 `operator-codex-credential-required` 进入 `waiting_resources`。平台在故障事务中给原工位、原专用配置创建一张 `harness_credential` 卡。等待期间不启动会话或重试该故障。答复提交后唤醒原故障轮次，厂长可用 `business.run.retry` 按尝试号重新调度，重新读取凭据。取消运行同时撤销待处理卡。共享配置和未指定自定义服务的本机登录保留原有授权路径。

## 6. 错误

DeepSeek 启动协议不匹配、PTC 入口缺失、控制通道无效或所需文件沙箱不可用时拒绝执行，不自动改用全权限模式。明确选择 `danger-full-access` 时沿用官方的全权限语义。用户自备执行器仍按其配置启动。

Operator 的 ACP 授权核对会话、领取权、工具调用 ID 和已挂载范围，只能单次允许。未获授权的来源编辑产生阻塞权限申请。重复请求、未知参数或只有长期授权选项时拒绝或取消，记录原因，禁止将这次工具阻塞当作交付。Foreman 计划和 Worker 保留专用回调。

ACP 提示响应仅 `end_turn` 可进入验收。`cancelled`、`refusal`、缺失或未知终态均保留异常原因。普通新业务会话只产生文本且没有工具、请求、未完成记录或传输异常时，首次 `max_tokens` 可在原会话接写一次。接写沿用会话的提示词库和语言，只发送 `shared.continue` 指引。再次截断、已发生操作或其他不确定情形交由故障流程核对回执，不重放原任务。验证会话禁用接写。

未启用适配器、无法确认指定模型或要求的会话模式、启动超时及供应方拒绝都应保留失败。验证区分 `RUNTIME_UNAVAILABLE、SESSION_FAILED、TEXT_ONLY_REQUIRED、TIMEOUT` 等原因。Registry 调用可报告 `MODEL_NOT_ALLOWED、TIMEOUT_NOT_INTEGRAL、TRANSCRIPT_FORMAT、TRANSCRIPT_MISSING`。

Codex 在本轮提示发出后通过当前会话的 `session_info_update` 上报 `_meta.codex.threadStatus.type=systemError` 时，即使随后返回 `end_turn` 也判定为执行器故障，禁止接写及交付验收。诊断仅保留 `codex-acp-system-error`。只有同时收到完整的 `OPENAI_API_KEY` 环境变量缺失诊断才细分为 `codex-acp-missing-openai-api-key`。普通正文、其他会话和历史回放不能触发该判断。

## 7. 验收测试

- 验收：`backend/tests/perception-harness.test.ts#declares turn-boundary wakeups and forbids control-plane model calls`
- 验收：`backend/tests/perception-harness.test.ts#records DeepSeek replay as estimated cost without claiming actual billing`
- 验收：`backend/tests/perception-trace-adapter.test.ts#perception adapter joins Harness and runtime through a real execution control`
- 验收：`backend/tests/perception-trace-adapter.test.ts#perception adapter isolates attempts and tracks cancellation without guessing timestamps`

- 验收：`backend/tests/harness.test.ts#keeps external A2A Foreman launches out of autonomous CLI and ACP modes`

- 验收：`backend/tests/harness.test.ts#local dsh appends one authorized pair per native step and confirms only the matching session receipt`
- 验收：`backend/tests/harness.test.ts#appends negotiated ACP perception images after the stable text prompt`
- 验收：`backend/tests/harness.test.ts#preserves every stable Harness prefix byte and appends dynamic perception context at the prompt tail`
- 验收：`backend/tests/harness.test.ts#inherits the current local ACP model without sending a literal default model`

- 验收：`backend/tests/harness.test.ts#Codex ACP systemError overrides end_turn without trusting ordinary text or replayed diagnostics`
- 验收：`backend/tests/harness-credential-target.test.ts#named Codex credential preflight preserves native login, shared profiles and resolved credentials`
- 验收：`backend/tests/harness-credential-target.test.ts#missing named Codex credentials wait on one targeted card and wake the original fault once`

- 验收：`backend/tests/harness-local-status.test.ts#checks full local releases and CLI-only bridges without executing or downloading them`

- 验收：`backend/tests/acp-upstream-model.test.ts#seeds the requested upstream model before ACP startup for every official Harness`
- 验收：`backend/tests/acp-upstream-model.test.ts#negotiates an unlisted exact upstream ID on new and restored modern and legacy ACP sessions`
- 验收：`backend/tests/acp-upstream-model.test.ts#stops before prompting when ACP rejects or substitutes an upstream model`
- 验收：`backend/tests/harness-provider-model.test.ts#isolates ZCode provider models for native and container ACP`
- 验收：`backend/tests/harness-provider-model.test.ts#stages the requested Antigravity model in a private ACP home`
- 验收：`backend/tests/harness-provider-model.test.ts#mounts provider files under the effective Harness home without exposing credentials`
- 验收：`backend/tests/harness-local-routes.test.ts#detects local Harnesses and verifies adapter installation without exposing paths`
- 验收：`backend/tests/harness-local-routes.test.ts#restricts local Harness inspection and installation to administrators`
- 验收：`backend/tests/async-db.test.ts#uses an isolated Bun entrypoint for DeepSeek checkpoint transfer`

- 验收：`backend/tests/harness.test.ts#reuses a host ACP program and the selected CLI without installing packages or passing unrelated credentials`
- 验收：`backend/tests/harness.test.ts#resolves npm shims in paths with spaces and prefers the installed Claude native executable`
- 验收：`backend/tests/harness.test.ts#uses extended Windows paths for long managed executable names`
- 验收：`backend/tests/harness-verification.test.ts#checks the exact Claude reply separately from ACP gateway warnings`
- 验收：`backend/tests/harness.test.ts#keeps pinned ACP adapters without downloading a second host CLI`
- 验收：`backend/tests/harness.test.ts#runs host JavaScript Harness commands and npm shims with Bun without loading workspace secrets`
- 验收：`backend/tests/harness.test.ts#starts managed JavaScript ACP adapters under Bun without a Node executable`
- 验收：`backend/tests/harness.test.ts#runs portable ZCode CLI and ACP probes through the Bun compatibility preload`
- 验收：`backend/tests/harness.test.ts#binds the DeepSeek Bun resolver to the selected runtime and rejects unknown PTC launch protocols`
- 验收：`backend/tests/deepseek-ptc.test.ts#DeepSeek PTC keeps per-call wrapper offsets, await, return and multiline strings`
- 验收：`backend/tests/deepseek-ptc.test.ts#DeepSeek PTC preserves script declarations, last expressions and runtime environment`
- 验收：`backend/tests/deepseek-ptc.test.ts#DeepSeek PTC rejects TypeScript transforms while allowing literal and comment text`
- 验收：`backend/tests/deepseek-ptc.test.ts#DeepSeek PTC disables Bun macros before sandbox startup`
- 验收：`backend/tests/deepseek-ptc.test.ts#DeepSeek PTC launches a Bun child without Node and exchanges multiple private pipe messages`
- 验收：`backend/tests/harness.test.ts#uses a private local Antigravity home without requiring a container mount`
- 验收：`backend/tests/harness.test.ts#inherits the current local ACP model without sending a literal default model`
- 验收：`backend/tests/harness.test.ts#confines native Operator permission to a single mailbox call and assigned files`
- 验收：`backend/tests/harness.test.ts#starts the native Objective Worker MCP bridge with Bun and a private mailbox`
- 验收：`backend/tests/harness-matrix.test.ts#covers every official Harness and role with unique offline ACP scenarios`

- 验收：`backend/tests/harness-verification.test.ts#uses the saved Qwen Foreman credential without borrowing a Codex deployment key`
- 验收：`backend/tests/harness-verification.test.ts#excludes only local permission metadata from the Codex Foreman text probe`

- 验收：`backend/tests/harness.test.ts#limits Operator ACP permissions to one covered call and escalates an unexecuted source edit`

- 验收：`backend/tests/harness.test.ts#only accepts ACP end_turn and never continues after tool activity`
- 验收：`backend/tests/harness.test.ts#continues truncated prose once in the same ACP session without replaying the task`

- 验收：`backend/tests/foreman.test.ts#preserves a failed Kimi ACP startup without launching a CLI`
- 验收：`backend/tests/business-runtime.test.ts#uses ACP from a configured Operator image without host ACP discovery`
- 验收：`backend/tests/harness.test.ts#selects the exact advertised ACP model before sending the prompt`
- 验收：`backend/tests/harness.test.ts#uses the previous ACP session ID without publishing history replay as the current reply`
- 验收：`backend/tests/harness.test.ts#Pi binds a profile endpoint and emits only completed assistant output`
- 验收：`backend/tests/harness-verification.test.ts#checks a fresh ACP session and requires the official prompt to end normally`
- 验收：`backend/tests/harness-verification.test.ts#closes a timed-out startup, coalesces duplicate probes, and discards stale results after reconfiguration`
- 验收：`backend/tests/legacy-operator.test.ts#parses Codex completion and failure transcripts`

验收覆盖容器内启动、禁止隐式改用 CLI、模型确认、历史回放、端点设置、正常结束以及过时验证结果。另核对 Registry 转录的终态判定。

离线矩阵在 `AcpSpawn` 边界注入双向协议帧，模拟 Machine 容器、外部搜索和密钥，实际执行协调器、邮箱、状态库与产物验收。每种运行时和角色各有十项通用及十项业务检查。Qwen Code 未声明续会能力，恢复测试应拒绝用新会话替代丢失的检查点。对没有提供原生计划控制的样本，要求计划失败、禁止审批和业务写入。各项明细及实测样本的处理见[开发指南](../../docs/zh-CN/development.md)。

## 8. 错误示范与正确示范

- 错误示范：把找到 `codex` 命令、收到一段文本或配置保存成功当成 ACP 已连通。
- 正确示范：使用选定角色、端点、模型和真实执行环境启动新的验证会话，核对 `MAO-OK` 与协议终态。另用代表性工位检查实际工具调用和产物验收。

## 9. 风险与注意事项

协议夹具只能证明本地适配逻辑。真实供应方兼容性须注明已验证的运行时版本、模型、端点、网络和结果。连通性成功也不能证明所有原生功能、续会、工具和成本报告均可用。
