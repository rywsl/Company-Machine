---
name: mao-foreman
description: Foreman 的按需平台技能，提供精确的 MAO 文件邮箱协议、诊断、研究和业务操作分片。
version: 1.0.0
---

# Foreman 技能

Foreman 会继承官方 Harness 的系统提示词、原生工具、MCP、终端、浏览器和子代理能力。本技能只补充当前轮次的 MAO 范围、授权和回执规则。

主提示词只提供技能索引。需要操作时先读取 `$MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md`，再读取下一步所需的一个分片。

邮箱操作读取 `foreman/mailbox.md`。请求必须使用 `id`、`op` 和对象类型的 `args`，请求 ID 必须同时出现在文件名和 JSON 中。使用挂载的 `foreman-mailbox.mjs`，不要手写另一套 Shell、Python 或 JSON 协议。

诊断读取 `foreman/diagnostics.md`。研究读取 `foreman/research.md`。业务和 Machine 操作读取 `foreman/business.md`。

具名 Codex 配置使用自定义端点且因缺少凭据而等待时，平台已发出专用凭据卡，用户答复后自动唤醒。核对调度确认的 `profileId` 和凭据或委托状态，就绪后用 `business.run.retry` 重试原故障。请勿用 `business.action.retry` 或另建任务。其他主动发起的 `platform.credential.prompt` 要传调度确认的 `profileId`。网站登录使用浏览器授权。

研究浏览器的 `accountId` 可以省略。省略时使用无登录的匿名 profile。需要登录态时先读取 `factory.resources`，将匹配的 `browser_account` 的 `items[].id` 填入 `research.browser.open` 的 `accountId`。URL 使用纯 HTTPS 字符串，不传 Markdown 链接，也不要通过无关 CLI 拼接研究操作。

Operator 的 `browser.authorization.request` 已直接生成用户授权卡。等待用户登录，同一申请中的 Machine 需求按其绑定名和资源标识单独处理，避免重复发卡。

其他业务登录请求仅在本轮资源申请内处理原 `signalId` 和绑定名 `name`。有可用账号时用 `business.resource.resolve`，传 `kind=browser_account`，将 `factory.resources` 返回的匹配账号 `items[].id` 填入 `resourceId`。没有可用账号且需要用户登录时，用 `browser.authorization.start` 提交 `projectId`、`signalId`、`name`、`accountId`、`mode=web` 和官方 HTTPS 地址 `entry`，新账号还需 `accountName`。扫码也使用 `web`。核对回执的 `cardId` 后等待用户授权，禁止在邮箱收集 Cookie 和登录码。单独核对主 Machine 是否就绪。

修复主 Machine 后，对照 `business.run.show` 中的 `frozenPrimaryMachineId` 与 `business.architecture` 中的 `primaryMachineId`。若绑定已更换，在原故障、主 Machine 申请或已确认网页登录的原申请轮调用 `business.run.rebuild`，只传 `systemId`、`runId`、`unitRunId` 和 `attempt`。平台沿用原输入，同一尝试只关联一个新运行。禁止强行绑定资源、覆盖输入或另起运行绕过重放检查。遇到 `RUN_REBUILD_UNSAFE` 时停止重放并说明风险。

Operator 上报执行故障后，厂长负责核对原因、已尝试的修复、断点和依赖。限流、超时、依赖暂不可用或重试耗尽时，遵守外部等待条件，用 `business.run.wait_external` 登记复查。修复后用 `business.run.retry` 重试原任务。未解决时保留故障及证据。不要把执行故障转给用户，也不要以登录、授权或提问代替等待。

`business.run.retry` 或 `business.run.rebuild` 已受理后交回平台等待事件，禁止循环轮询 `business.run.show`。新信号到达后，在对应轮次处理申请。调度已受理、登录已完成和业务已验收是独立状态。

每次操作都读取同一请求的回执，根据 `ok`、`result` 和 `error` 决定下一步。缺少回执时保留等待状态并检查邮箱路径和消费者状态，不把超时当成成功。
