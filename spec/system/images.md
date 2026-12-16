# 可信 Harness 镜像与测试镜像

## 1. 目的与范围

区分 Foreman 使用的可信 Harness 镜像、Registry 中工位自行声明的运行镜像，以及验收所用的测试镜像。此处约束可信镜像的发现、准备和固定，不提供通用工位镜像发布命令。

## 2. 依赖

- 实现：`backend/src/trusted-foreman-image.ts#defaultTrustedForemanImage`
- 实现：`backend/src/trusted-foreman-image.ts#managedForemanImageCandidate`
- 实现：`backend/src/trusted-foreman-image.ts#ensureManagedForemanImage`
- 实现：`backend/src/trusted-foreman-image.ts#ManagedHarnessImageResolver`

## 3. 接口

`discoverTrustedForemanImage(env, runtime)` 查询可信默认值。`ensureManagedForemanImage(provider, runtime, requiredExecutable?)` 检查或构建所选 Harness 的托管镜像。`ManagedHarnessImageResolver.resolve` 按配置来源决定能否更新摘要。测试镜像由 `bun run build:test-images` 单独准备。

## 4. 数据格式

- `MAO_TRUSTED_FOREMAN_IMAGE` 必须是仓库引用加 `@sha256:` 和 64 位十六进制摘要。测试用 `mao-test/operator` 与其 `localhost/` 形式不能成为可信默认值。
- 合法 Runtime 名以小写字母或数字开头，其余可含短横线，最长 64 位。托管候选名称为 `localhost/mao-managed/foreman-<runtime>:acp`。配置用 `imageOrigin` 区分 `managed` 与 `pinned`。

## 5. 行为

1. 优先采用有效的显式默认摘要。测试环境跳过本机自动发现。其他环境只检查目标 Runtime 对应的托管候选，从检查结果提取固定摘要。
2. 准备可更新的托管镜像时，Podman 和 Kiri 在断网容器中验证声明的可执行程序、`/usr/local/bin/bun` 和 PATH 中没有 `node`。对旧摘要和原有标签执行同一检查，旧镜像不符合要求时由提供方重新构建，构建后再次验证。相同并发准备请求可共享解析工作。
3. 托管配置可在镜像轮换后重新解析。显式固定或已冻结的引用须精确匹配，不能静默指向另一个摘要。

## 6. 错误

无效默认值不会被选用。缺少构建能力、无法执行所需程序或固定引用未就绪时应报告准备失败，禁止自动采用测试夹具。

## 7. 验收测试

- 验收：`backend/tests/trusted-foreman-image.test.ts#rejects a test fixture even when supplied as the default image`
- 验收：`backend/tests/trusted-foreman-image.test.ts#reuses an installed managed image only when it contains the declared ACP executable`
- 验收：`backend/tests/trusted-foreman-image.test.ts#resolves a rotated managed pin once per concurrent dispatch and keeps explicit or frozen pins exact`
- 验收：`backend/tests/trusted-foreman-image.test.ts#rebuilds legacy Node Harness images only for mutable managed profiles`

覆盖测试镜像隔离、安装后能力探测、托管摘要变更及显式固定引用不漂移。单元验收使用模拟提供方，不代表本机已成功构建镜像。

## 8. 错误示范与正确示范

- 错误示范：把 `mao-test/operator:dev` 用作可信 Foreman 默认镜像，或仅凭标签存在判定可运行。
- 正确示范：选择 `codex` 时检查 `localhost/mao-managed/foreman-codex:acp`，验证所需程序后记录真实摘要。显式固定时保留该摘要。

## 9. 风险与注意事项

镜像摘要能绑定镜像内容，无法单独证明外部服务、登录状态或模型访问可用。验收应分开记录镜像准备结果与真实业务执行结果。
