# 可信 Harness 镜像与测试镜像

## 1. 目的与范围

区分 Foreman 使用的可信 Harness 镜像、Registry 中工位自行声明的运行镜像，以及验收所用的测试镜像。此处约束可信镜像的发现、准备和固定，不提供通用工位镜像发布命令。

## 2. 依赖

- 实现：`backend/runtime/machine-service-ports.ts#machineBaseImage`

- 实现：`backend/src/harness-image-upgrade.ts#buildLatestHarnessImage`
- 实现：`backend/src/harness-upgrade.ts#createHarnessUpgrade`
- 实现：`backend/src/trusted-foreman-image.ts#defaultTrustedForemanImage`
- 实现：`backend/src/trusted-foreman-image.ts#managedForemanImageCandidate`
- 实现：`backend/src/trusted-foreman-image.ts#ensureManagedForemanImage`
- 实现：`backend/src/trusted-foreman-image.ts#ManagedHarnessImageResolver`
- 实现：`backend/src/trusted-foreman-image.ts#HarnessImageWaits`
- 实现：`backend/src/trusted-foreman-image.ts#HarnessImagePreparation`

## 3. 接口

管理员通过 `POST /api/web/harnesses/upgrade` 传入官方 `runtime`。仅容器中的 Harness 可升级。同一服务内相同运行时的并发请求合并。按发行源的稳定版本生成独立构建上下文，校验安装包、构建候选镜像并检查入口。成功后在事务中更新受管配置和后续安装使用的默认摘要，返回 `image`、`versions` 和受影响的配置数 `updated`。受管仓库中已固定的摘要也可由管理员主动升级。外部自备镜像、本机配置和冻结的执行记录保留原值。失败保留原配置，连通性需另行验证。

`discoverTrustedForemanImage(env, runtime)` 查询可信默认值。`ensureManagedForemanImage(provider, runtime, requiredExecutable?)` 检查或构建所选 Harness 的托管镜像。`ManagedHarnessImageResolver.resolve` 按配置来源决定能否更新摘要。测试镜像由 `bun run build:test-images` 单独准备。

## 4. 数据格式

- `MAO_TRUSTED_FOREMAN_IMAGE` 必须是仓库引用加 `@sha256:` 和 64 位十六进制摘要。测试用 `mao-test/operator` 与其 `localhost/` 形式不能成为可信默认值。
- 合法 Runtime 名以小写字母或数字开头，其余可含短横线，最长 64 位。托管候选名称为 `localhost/mao-managed/foreman-<runtime>:acp`。配置用 `imageOrigin` 区分 `managed` 与 `pinned`。

## 5. 行为

工作区、CI、控制面和测试镜像使用同一 Bun 稳定版本。Machine 和受管厂长构建共用该版本的多架构镜像摘要。升级时同步核对 Docker Hub 的发布摘要与构建文件，保留用户显式指定的镜像。

1. 优先采用有效的显式默认摘要。测试环境跳过本机自动发现。其他环境只检查目标 Runtime 对应的托管候选，从检查结果提取固定摘要。
2. 准备可更新的托管镜像时，Podman 和 Kiri 在断网容器中验证声明的可执行程序、`/usr/local/bin/bun` 和 PATH 中没有 `node`。对旧摘要和原有标签执行同一检查，旧镜像不符合要求时由提供方重新构建，构建后再次验证。相同并发准备请求可共享解析工作。
3. 托管配置可在镜像轮换后重新解析。显式固定或已冻结的引用须精确匹配，不能静默指向另一个摘要。
4. 同一服务实例按配置区分镜像等待状态。首次失败、实际采用的镜像或原因变化、恢复后再次失败时写入 `harness.image.waiting`。配置未指定镜像时，也比较本次选用的托管默认摘要。重复检查不追加相同事件。等待原因仅在内存中按摘要比较。候选验证与正式派发的等待状态相互独立。服务重启或当前运行环境的有效配置改变后重新判断，修改界面语言不会清除状态。
5. 同步派发仍保留 5 秒重试。异步控制面通过恢复轮询为尚无镜像的受管配置预热。同一配置只允许一个在途准备任务，失败后按单调时钟等待 60 秒，到期后的下一次轮询可以重试。预热不限制业务派发时的镜像检查。

## 6. 错误

无效默认值不会被选用。缺少构建能力、无法执行所需程序或固定引用未就绪时应报告准备失败，禁止自动采用测试夹具。

## 7. 验收测试

- 验收：`backend/tests/deployment.test.ts#keeps Bun versions aligned across the workspace, CI and container builds`

- 验收：`backend/tests/harness-upgrade.test.ts#cancels obsolete verification probes only after a successful upgrade`
- 验收：`backend/tests/harness-image-upgrade.test.ts#stages stable CLI and ACP packages in an isolated upgrade context`
- 验收：`backend/tests/harness-image-upgrade.test.ts#checks native Linux release archives for both container architectures`
- 验收：`backend/tests/harness-image-upgrade.test.ts#the ZCode upgrade launcher verifies archives before extracting the CLI and provider catalog`
- 验收：`backend/tests/harness-image-upgrade.test.ts#rejects unstable or inconsistent package metadata before building`
- 验收：`backend/tests/harness-image-upgrade.test.ts#rejects unverified upgrade digests and cleans temporary contexts`
- 验收：`backend/tests/harness-upgrade.test.ts#upgrades only managed container profiles and coalesces concurrent requests`
- 验收：`backend/tests/harness-upgrade.test.ts#preserves the previous deployment on failure and refuses unsafe upgrades`
- 验收：`backend/tests/harness-upgrade.test.ts#persists a preinstalled Harness digest across restart`
- 验收：`backend/tests/trusted-foreman-image.test.ts#rejects a test fixture even when supplied as the default image`
- 验收：`backend/tests/trusted-foreman-image.test.ts#reuses an installed managed image only when it contains the declared ACP executable`
- 验收：`backend/tests/trusted-foreman-image.test.ts#resolves a rotated managed pin once per concurrent dispatch and keeps explicit or frozen pins exact`
- 验收：`backend/tests/trusted-foreman-image.test.ts#rebuilds legacy Node Harness images only for mutable managed profiles`
- 验收：`backend/tests/server-recovery.test.ts#image waiting keeps probing and emits only on a new wait or changed reason`
- 验收：`backend/tests/server-recovery.test.ts#retries a missing local Foreman pin and runs the original turn once after exact recovery`
- 验收：`backend/tests/async-coordinators.test.ts#async image preparation retries after 60 seconds and coalesces identical wait events`
- 验收：`backend/tests/trusted-foreman-image.test.ts#image waits separate candidate probes and reset only for effective runtime changes`
- 验收：`backend/tests/server-recovery.test.ts#unrelated platform settings do not reissue a waiting image event`

覆盖测试镜像隔离、安装后能力探测、托管摘要变更及显式固定引用不漂移。单元验收使用模拟提供方，不代表本机已成功构建镜像。

## 8. 错误示范与正确示范

- 错误示范：把 `mao-test/operator:dev` 用作可信 Foreman 默认镜像，或仅凭标签存在判定可运行。
- 正确示范：选择 `codex` 时检查 `localhost/mao-managed/foreman-codex:acp`，验证所需程序后记录真实摘要。显式固定时保留该摘要。

## 9. 风险与注意事项

镜像摘要能绑定镜像内容，无法单独证明外部服务、登录状态或模型访问可用。验收应分开记录镜像准备结果与真实业务执行结果。
