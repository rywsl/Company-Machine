[English](../en/development.md) · **简体中文** · [日本語](../ja/development.md) · [한국어](../ko/development.md) · [Français](../fr/development.md) · [Deutsch](../de/development.md) · [Español](../es/development.md) · [Português (BR)](../pt-BR/development.md) · [Русский](../ru/development.md)

# 开发与验证

先读[协作须知](../../AGENTS.md)、[架构导航](../architecture.md)和[规格目录](../../spec/README.md)。从仓库根目录运行 `bun install`。更改行为时，同时修改对应规格、实现和验收用例，并同步受影响的用户指南。命令和环境变量以[项目脚本](../../package.json)和相应源码入口为准。

## 日常校验

按改动选择定向检查。下面用厂长计划回归举例。保留无关改动，分阶段验证和本地提交。全部交付内容完成后运行最后一条命令，通过后统一推送。若交付内容再变更，应重新完整校验。

```bash
bun run docs:check
bun test ./backend/tests/foreman-plan-turn.test.ts
bun run check:web
bun run acceptance:bun
bun run verify:bun
```

文档检查用于发现引用与实现的偏差。活动验收由[校验入口](../../tools/harness.ts)按规格关联的测试组织。完整校验还涵盖策略回归、MRL、后端及 Web 类型检查、Web 回归和发布构建。遵守仓库约束，保持现有依赖、测试强度与密钥隔离，模型调用通过 Harness 完成。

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
