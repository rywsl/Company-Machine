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

研究浏览器的 `accountId` 可以省略。省略时使用无登录的匿名 profile。需要登录态时先读取 `factory.resources`，再把 `browser_account` 的 `resourceId` 传给 `research.browser.open`。URL 使用纯 HTTPS 字符串，不传 Markdown 链接，也不要通过无关 CLI 拼接研究操作。

每次操作都读取同一请求的回执，根据 `ok`、`result` 和 `error` 决定下一步。缺少回执时保留等待状态并检查邮箱路径和消费者状态，不把超时当成成功。
