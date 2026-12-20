[English](../en/development.md) · **简体中文** · [日本語](../ja/development.md) · [한국어](../ko/development.md) · [Français](../fr/development.md) · [Deutsch](../de/development.md) · [Español](../es/development.md) · [Português (BR)](../pt-BR/development.md) · [Русский](../ru/development.md)

# 开发与验证

先读[协作须知](../../AGENTS.md)、[架构导航](../architecture.md)和[规格目录](../../spec/README.md)。从仓库根目录运行 `bun install`。更改行为时，同时修改对应规格、实现和验收用例，并同步受影响的用户指南。命令和环境变量以[项目脚本](../../package.json)和相应源码入口为准。

运行 `bun run build:web` 会将项目许可证、项目声明、前端依赖及字体许可放入 `frontend/dist/licenses`。更新依赖时核对[第三方声明](../legal/NOTICE.md)，重新构建并保留该目录。发布前按[授权说明](../legal/README.md)准备对应源码。

## 日常校验

按改动选择定向检查。下面用厂长计划回归举例。保留无关改动，分阶段验证和本地提交。全部交付内容完成后运行最后一条命令，通过后统一推送。若交付内容再变更，应重新完整校验。

```bash
bun run docs:check
bun test ./backend/tests/foreman-plan-turn.test.ts
bun run check:web
bun run acceptance:bun
bun run verify:bun
```

活动验收和完整校验需要 Git 及无头 Chrome 或 Chromium。测试入口会查找已有浏览器和本机缓存。可先运行 `bun run verify:local --install --chrome` 准备浏览器并检查驱动。显式设置 `MAO_TEST_CHROME` 为可执行文件路径时，还会运行有界面的桌面授权测试。日常启动 MAO 不需要这些验收工具。

文档检查用于发现引用与实现的偏差。活动验收由[校验入口](../../tools/harness.ts)按规格关联的测试组织。完整校验还涵盖策略回归、MRL、后端及 Web 类型检查、Web 回归和发布构建。遵守仓库约束，保持现有依赖、测试强度与密钥隔离，模型调用通过 Harness 完成。

前端开发、类型检查和发布构建均使用 Bun。仓库脚本通过 `--bun` 运行 TypeScript 和 Vite，电脑上可以不安装 Node.js。本机 Machine 中的 `bun run` 也使用 Bun 处理包脚本里的 `node` 命令。显式调用外部程序时，请自行提供该程序需要的环境。

## 提示词评测

查看[提示词评测指南](prompt-evaluation.md)，从 YAML 追踪角色、情景和代码依赖，预览双语任务，并按需比较模型行为。`bun run eval:prompt` 默认只生成计划。真实模型调用需手动加 `--live`，可能产生费用，不纳入验收。

## 本机验收

运行 `bun run verify:local`。脚本复制运行中的 Bun，使用临时账号目录和仅含 Bun 的 PATH。检查双控制面、切换和重启、真实脚本与 Machine、Web 服务、浏览器安装包及 ACP 边界。加 `--install` 后还会在没有依赖和缓存的临时发布副本中启动两套服务，确认启动时未安装浏览器驱动，并分别请求首页、健康、就绪和引导接口。三系统工作流使用 `bun run verify:local --install --chrome`，额外用真实 Chrome 核对版本、独立档案、打印及主版本拒绝。浏览器测试按需安装驱动和 Chrome。模型协议夹具不能证明外部模型和登录状态。

三系统矩阵还验证执行节点在准备时复查容量，多台主机分别拒绝任务后独立等待。macOS 日志会列出当时的空闲内存和估算可用量，单位为 MiB。该采样只供诊断，每次任务仍按本机实时状态判断。

工作流随后运行 `bun test --no-env-file ./tools/management-inventory.test.ts`。这个独立步骤在临时目录中生成旧版工厂数据，检查运行中的业务会阻止切换，并演练副本转换和激活。它不会停用或转换现用工厂。

Linux 真实浏览器验收为 Chrome 启动脚本单独提供系统中的 `readlink`、`dirname`、`mkdir`、`touch` 和 `cat`。测试分别检查普通环境和浏览器环境均找不到 Node、npm、npx、Git 和容器工具。

本机验收还会检查平台与受管 Harness 的依赖清单和锁文件是否引入 Node 运行包。源码发布前核对实际文件，发现 Node 可执行文件或缺少 Harness 启动脚本时停止发布。已有版本仍可按原清单回滚。

## Harness 离线验收

在根目录运行 `bun run test:harness-matrix`。可以只调试一种 Harness 或其中一组，例如 `bun run ./backend/tests/harness-matrix/run.ts kimi-code operator`。省略组名可检查该 Harness 的全部 40 项。正式验收仍运行整个矩阵。

| 组 | 每种 Harness 检查的场景 | 组合数 |
|---|---|---:|
| `common`，两个角色分别执行 | 握手与启动参数、凭据、模型、思考选项、流式输出、工具授权、续会、取消、断流、终态 | 160 |
| `foreman` | 多轮对话、计划、审批、外部研究、登记业务、创建工位、配置并绑定、启动生产、处理工位请求、故障重试 | 80 |
| `operator` | 领取任务、读取材料、查询 Machine、调用与去重、提交回执、交付验收、申请权限、申请资源、中断恢复、重试 | 80 |

每个 Harness 用独立的 Bun 进程、临时主目录与内存 SQLite。子进程不继承宿主密钥，关闭环境文件加载和自动安装。测试使用合成 ACP 对话和虚拟凭据。在进程入口核对启动参数和协议帧，保留实际的任务调度、邮箱、物料存取和交付校验。研究供应方和容器执行由本地数据模拟。一个两工位成功运行支持六项独立断言，资源、授权、中断与重试使用单独的运行。

矩阵还会检查清单和回放器本身。重复请求、遗漏的授权答复、未关闭的模拟进程及预期中断以外的未完成请求都会导致失败。工作进程会拦截常用网络请求与子进程接口。需要系统级断网复核时，可在已有 Bun 的容器里指定 `--network=none`，只传入 Git 归档，运行相同的矩阵命令。

通过表示平台按样本声明的能力处理了请求。Qwen Code 未启用续会时要明确拒绝恢复。DeepSeek、Pi 和 Antigravity 的计划样本未提供原生控制，测试检查平台拒绝执行和审批。不能由此推断指定版本的官方程序是否具备这些能力。安装结果、镜像可运行性和真实供应方可用性应另行验证。

### 将实测问题加入离线回归

只在下节的独立验证环境中使用真实账号。保留触发问题的请求顺序、协商选项、权限选择、结束原因和可观察的业务结果。用固定测试值重建必要字段，将动态 ID 绑定到本次临时会话。不要把密钥、请求头、真实地址、原始对话或业务文件放进样本。用[回放工具](../../backend/tests/harness-matrix/replay.ts)给相应场景添加回归断言，同时确认错误请求会被拒绝。缺失样本时应明确失败，不可转到真实服务。新增运行时或场景还需更新[矩阵清单](../../backend/tests/harness-matrix/catalog.ts)和覆盖断言。

## 可选的实际环境验证

准备好 [Podman 或 Kiri](runtime.md) 后，构建测试镜像并分别验证工位和厂长邮箱。镜像构建会访问网络。默认基础镜像支持按地区选择镜像源，可设置 `MAO_GEOIP_COUNTRY`、`MAO_GEOIP_URL`、`MAO_DOCKERHUB_MIRRORS` 或用 `--base` 指定镜像。

```bash
bun run build:test-images
bun run tools/verify-runtime.ts
bun run tools/verify-runtime.ts --foreman
```

若 Kiri 构建超时，可在同架构 Podman 主机执行 `bun run build:test-images --save-to /tmp/mao-test-images`，传输该目录到 Kiri 主机后用 `bun run build:test-images --load-from /tmp/mao-test-images` 导入。先在目标主机设置 `MAO_CONTAINER_RUNTIME=kiri`。

已安装官方 Harness 的主机可用以下命令检查版本，并在支持 ACP 时执行 `initialize` 握手。默认探测不发送模型提示。

```bash
bun run verify:official-harness
bun run verify:official-harness --runtime kimi-code
```

真实会话需准备可用模型、账号与预算。[验证脚本](../../tools/verify-official-harness.ts)中的 `--prompt-witness`、`--acp-witness`、`--cli-witness` 和 `--foreman-witness` 会触发实际调用，可能产生费用。分别记录协议、模型、厂长回执和失败原因，避免把握手成功当作业务验收。

[指南目录](README.md) · [运行与维护](runtime.md)
