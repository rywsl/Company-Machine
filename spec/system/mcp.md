# Objective Worker 的 MCP 工具边界

## 1. 目的与范围

离线 Objective Worker 通过 Kimi ACP 桥接访问分配给自己的运行。Registry 服务网关另提供工具描述清单，两者的能力和授权路径独立。

## 2. 依赖

- 实现：`backend/src/objective-worker-mcp.ts#openObjectiveWorkerMcp`
- 实现：`backend/src/objective-worker-mcp.ts#objectiveWorkerToolFromTitle`
- 实现：`backend/src/legacy/service-gateway.ts#mcpManifest`

## 3. 接口

会话通过 `bind` 绑定，`allowOnce` 按会话、工具调用编号和工具名授予一次调用。桥接处理 `initialize`、`ping`、`tools/list` 和 `tools/call`。`close` 关闭邮箱并清理临时目录。

## 4. 数据格式

邮箱操作为 `mcp`，`args.message` 包含 JSON-RPC 2.0 消息。`run_start` 仅接受空对象，`run_get` 只接受字符串 `run_id`。Registry 的 `claude-json` 清单在 `mcpServers.factory.tools` 下列出 `name`、`description` 和 `input_schema`。

## 5. 行为

本机 MCP 桥由控制面所用的 Bun 启动。容器内的桥使用 `/usr/local/bin/bun` 与固定路径 `/factory/objective-worker/bridge.mjs`。授权和邮箱范围保持一致。

1. 初始化后只公布 `run_start` 与 `run_get`。ACP 工具标题分别映射自 `mcp__factory__run_start` 和 `mcp__factory__run_get`。
2. 当前绑定最多接纳 32 个不同调用编号。每次工具调用消耗相应工具的一次许可。重新绑定清空授权、计数和可读取的运行标识。
3. 首次成功启动后保留分配的运行标识，再次获准启动时复用该标识。只返回此运行的状态。

## 6. 错误

非法请求、未知方法、无效参数分别返回 `-32600`、`-32601`、`-32602`。缺少许可或运行不匹配时工具返回 `isError` 和 `Assigned Run is unavailable`。

## 7. 验收测试

- 验收：`backend/tests/objective-worker-mcp.test.ts#offline objective Worker scopes Kimi ACP run_start and run_get to its assigned Run`
- 验收：`backend/tests/service-gateway.test.ts#produces a stable Claude MCP manifest`

验证 Worker 只能启动和读取已分配运行，另检查服务工具清单结构稳定。

## 8. 错误示范与正确示范

错误做法是向 `run_start` 填入任意产线与输入。正确做法是传空对象，由派工上下文确定运行，再用回执中的标识读取状态。

## 9. 风险与注意事项

工具清单只描述可用调用形状。读取清单不会开启通用管理服务，也不会授予运行权限。
