# 本机运行、容器引擎与角色沙箱

## 1. 目的与范围

定义 Registry 工位、业务 Operator 和可信厂长的容器执行边界。三者的权限与联网方式不同。原生宿主进程没有容器隔离。**可信厂长使用固定镜像时当前始终走 bridge，即使配置选择 none 也不会离线。**

## 2. 依赖

- 实现：`tools/start.ts#prepareFactory`
- 实现：`backend/src/platform-settings.ts#defaultPlatformSettings`
- 实现：`backend/runtime/local-mode.ts#isLocalRuntime`
- 实现：`backend/src/script-operator-container.ts#runOperatorScript`
- 实现：`backend/src/objective-discovery.ts#isLocalObjectiveProfile`
- 实现：`backend/runtime/selected.ts#selectedContainerClient`
- 实现：`backend/runtime/selected.ts#selectedContainerProvider`
- 实现：`backend/runtime/podman.ts#PodmanProvider`
- 实现：`backend/runtime/kiri.ts#resolveKiriClient`
- 实现：`backend/runtime/kiri.ts#KiriProvider`
- 实现：`backend/src/harness.ts#compileOperatorSandboxGrant`
- 实现：`backend/src/harness.ts#foremanContainerNetwork`
- 实现：`backend/src/operator-binding.ts#operatorContainerNetwork`
- 实现：`backend/src/harness-sandbox.ts#prepareHarnessEgress`
- 实现：`backend/src/legacy/sandbox.ts#LocalProvider`

- 实现：`backend/runtime/local-supervision.ts#LocalSupervisor`
- 实现：`backend/runtime/local-supervision.ts#startOwnedLocal`
- 实现：`backend/runtime/local-supervision.ts#waitForOwnedExit`

## 3. 接口

`selectedContainerClient` 读取运行时设置并确定命令与连接，`selectedContainerProvider` 构造本机、Podman 或 Kiri 提供方。Registry 通过 `open、exec、close` 管理沙箱，可对已运行的实例调用 `attach`。官方 Harness 通过独立的启动参数与授权检查运行。`LocalProvider` 映射挂载、工作目录、环境和标准输入，按参数数组启动宿主子进程。

## 4. 数据格式

| 路径 | 用户与写入 | 网络 |
|---|---|---|
| 本机脚本与 Machine | 当前系统用户，独立临时工作区和受限继承环境 | 宿主网络。显式出网计划可使用回环代理，无法强制拦截绕过代理的程序。 |
| Registry 容器工位 | 默认 `10001:10001`，移除全部能力，根文件系统只读，写入指定挂载与临时目录 | `none` 或有策略的 `egress` |
| Operator 容器 | 默认 `10001:10001`，移除全部能力，启用禁止提权，授权可改变指定选项 | 未设置时配置解析默认 `bridge`，明确 `none` 可禁网，`egress` 需要受管转发 |
| 可信厂长容器 | 容器内 `0:0`，独立 `/root` 与 `/workspace`，不授予宿主容器引擎 | 有镜像时 `foremanContainerNetwork` 固定返回 `bridge` |

`SandboxSpec` 描述镜像、命令、挂载、环境、CPU、内存、共享内存、临时空间、进程数和可写路径。Harness 的授权对象另含 UID/GID、Linux 能力、来源写权限、挂载、网络及 MCP 和服务清单。

## 5. 行为

1. 新工厂默认选 `local`。`bun start` 优先使用预构建 Web，缺失时按锁文件安装前端依赖并构建。浏览器驱动仅在需要启动浏览器时准备。本机就绪检查读取状态库、核对 Bun 可执行文件并测试临时目录的创建与回收，不探测容器。显式容器配置失败时保留错误。Kiri 在 Linux 支持通过兼容客户端连接绝对 Unix 套接字，也有 Kiri CLI 和命名上下文模式。只为已识别的本机服务套接字尝试托管启动，自定义端点由其管理者启动。镜像检查、启动和挂载能力判断使用同一客户端。
2. Registry 启动前校验固定摘要、路径和资源，拒绝引擎套接字或不支持的出网条件。挂载使用 `--mount`。受限出网须验证隔离的转发进程。详见 [启动与出网隔离](hardening.md)。
3. Operator 的容器授权要求固定镜像。可写挂载必须与批准的数量、顺序、目标和读写模式一致，源路径必须存在且已规范化。禁止根目录目标及引擎套接字。项目来源默认只读，工具授权须有平台契约挂载。输入物料只读，指定输出目录可写。带 `materialFiles` 时启动代码不追加 `--read-only`，不能将默认只读描述为所有路径的保证。
4. Operator 的 `bridge` 需要角色配置允许或显式网络授权。`egress` 要求本地 Linux 引擎、可用转发镜像和精确的端点主机列表。固定端点模式仅允许指定 HTTPS 主机。启动环境不满足要求时需报告并走授权处理，不能自行放宽。
5. 可信厂长独立使用经验证的镜像和工作区，不接受 Operator 沙箱授权。邮箱的请求目录可写，应答目录只读。容器内的高权限不代表获得业务系统的登记、绑定或执行授权。

6. 本机运行在同步和异步控制面使用相同的运行时选择，脚本 Operator、Machine 与 Web 服务使用本机执行。运行时选择持久化，切换时丢弃旧探测结果，保留容器配置。对本机覆盖下的 Harness 做连通性验证也不得擦除镜像。容器专属授权不能在宿主进程里伪装成已生效。
7. 连续目标任务可选本机厂长，规划、Worker、评估分别使用独立临时目录。配置摘要区分本机与固定镜像。仅容器请求发送镜像拉取策略。原有目标授权、预算、来源和幂等约束继续生效。宿主执行不保证断网。

8. Registry 本机常驻主命令通过独立监督进程启动。Windows 启动器在执行应用前加入专用 Job Object，监督器在关闭时检查活跃进程数为零。其他系统当前仅跟踪直接子进程，退出记录中的 remaining 为 null。历史记录缺失或监督器失联时不得补造存活和停止回执。普通本机作业的 reap 只回收当前提供方登记的指定尝试。

9. 一次性命令、池化主程序、重置和健康检查、Machine 终端、安装依赖及执行节点上的源码任务使用独立的监督代次。控制管道与程序的标准输入分开。管道断开、取消和超时要求监督器停机。只有匹配本次启动的退出回执可以结束资源占用。常驻主进程仍按持久化期望状态管理，执行它的某次健康检查结束不会使常驻主进程退出。

## 6. 错误

非法规格或不安全挂载应在启动前失败。无可用受管出网能力时 Registry 报 `EGRESS_UNSUPPORTED`，Harness 可产生待处理的启动网络授权请求。无镜像却携带 Operator 沙箱授权时返回 `SANDBOX_GRANT_UNSUPPORTED`。无法附着已消失的实例时报告 `INSTANCE_LOST`。

## 7. 验收测试

- 验收：`backend/tests/legacy-instances.test.ts#local reattachment requires a live supervisor for the exact generation and stops owned descendants`
- 验收：`backend/tests/legacy-instances.test.ts#local reaping is scoped to the owned job attempt and is idempotent`

- 验收：`backend/tests/bun-runtime.test.ts#Bun runtime starts with prebuilt or missing Web assets without installing the browser driver`
- 验收：`backend/tests/local-runtime.test.ts#fresh factories use local Bun and retain the selected provider across restarts on both stores`
- 验收：`backend/tests/local-runtime.test.ts#local CLI login does not inject a separate deployment key`
- 验收：`backend/tests/local-runtime.test.ts#local execution isolates scratch paths, maps stdin and rejects traversal or use after close`
- 验收：`backend/tests/local-runtime.test.ts#a completed local command releases its process group before the sandbox can be reused`
- 验收：`backend/tests/local-business-matrix.test.ts#local business runs a script Operator and a Bun Machine with real receipts and product validation on both stores`
- 验收：`backend/tests/objective-worker.test.ts#local objective planning, Worker execution and evaluation use private host workspaces`
- 验收：`backend/runtime/kiri.test.ts#routes Linux sandbox and Harness commands to the official Unix socket`
- 验收：`backend/runtime/kiri.test.ts#reports systemd failures and leaves custom sockets to their supervisor`
- 验收：`backend/runtime/kiri.test.ts#rejects invalid endpoints and the host network`
- 验收：`backend/runtime/podman.test.ts#requires a rootless Podman service on Linux`
- 验收：`backend/tests/harness.test.ts#uses the saved runtime client and connection for Harness startup and mount checks`
- 验收：`backend/tests/harness.test.ts#keeps trusted Foreman containers on a network that can reach their provider`
- 验收：`backend/tests/harness.test.ts#compiles an approved Operator sandbox grant into container flags and a tool manifest`
- 验收：`backend/tests/harness.test.ts#rejects unresolved or unsafe Operator sandbox mounts`
- 验收：`backend/tests/async-coordinators.test.ts#async Operator requests and resumes the exact startup network permission`

验证客户端及套接字选择、隔离与授权参数、可信厂长的有效网络、Operator 挂载校验和申请后精确恢复。夹具通过不能替代目标主机实际容器与网络检查。

## 8. 错误示范与正确示范

- 错误示范：为可信厂长配置 `network="none"` 后，直接宣称容器已与网络隔离。
- 正确示范：将镜像存在时的有效网络记为 `bridge`。若任务必须离线，不能以该配置证明隔离。Operator 则应分别检查有效授权与最终网络参数。

## 9. 风险与注意事项

桥接网络的可达范围可能超出模型端点，不能当作域名允许列表。跨平台部署需复核真实引擎、挂载可见性及出网能力，尤其要区分本地 Linux 套接字、桌面运行时和远程客户端。
