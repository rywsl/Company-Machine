# Registry 服务工位网关

## 1. 目的与范围

ServiceGateway 在沙箱内通过 `factoryctl service` 访问 Machine 服务，处理提交、轮询和取回。这里的 OpenAPI 映射与长任务协议只覆盖 Registry 服务配方，业务图的 Machine 工具调用另行授权。

## 2. 依赖

- 实现：`backend/src/legacy/service-gateway.ts#openapiToTools`
- 实现：`backend/src/legacy/service-gateway.ts#mcpManifest`
- 实现：`backend/src/legacy/service-gateway.ts#ServiceGateway`
- 实现：`backend/src/legacy/factoryctl.ts#serviceCommand`

## 3. 接口

`openapiToTools(document, allow)` 映射明确允许的操作，`mcpManifest(tools, "claude-json")` 输出工具清单。`runRecipe` 接收工位、配方、沙箱、Job、控制目录和时限，按服务声明执行。

## 4. 数据格式

- OpenAPI 3.x 文档须有 `paths`。仅支持 GET、POST、PUT、DELETE。`operationId` 以字母开头，只允许字母、数字和下划线。省略允许清单时不暴露工具，选中项按名称排序。
- `runtime.service` 提供名称与端口。`operate.long_task` 声明 `submit、poll、task_id、poll_every、done、fetch`。`task_id` 是 JSON 指针。`done` 返回布尔值，`fetch` 返回字符串列表，二者都读取 `response`。

## 5. 行为

1. 校验正数超时与轮询间隔。按配置执行健康检查，提交配方请求并提取非空任务 ID。带持久化操作记录时，已知任务可续查，未确定提交结果的操作须先对账。
2. 在轮询路径替换编码后的 `{task_id}`，更新 `service.json` 和轮询事件。条件成立后才计算取回清单。
3. 工位须恰有一个输出端口。文件取回限定沙箱挂载范围，HTTP 请求逐次核对重定向来源。列表产物按序写入 `/factory/out/<port>/<index>/`，交 Gate 检查。

## 6. 错误

无效 OpenAPI 为 `OPENAPI_INVALID`，指定操作不存在、重复或不可映射为 `OPENAPI_UNSUPPORTED`。配置错误为 `LONG_TASK_INVALID`。区分 `SERVICE_TIMEOUT`、`SERVICE_FAILED` 与 `SERVICE_OUTCOME_UNKNOWN`，最后一种禁止直接再次提交。

## 7. 验收测试

- 验收：`backend/tests/service-gateway.test.ts#maps the supported OpenAPI operations deterministically and honors an allow list`
- 验收：`backend/tests/service-gateway.test.ts#factoryctl service checks the configured origin at every redirect`
- 验收：`backend/tests/service-gateway.test.ts#AsyncRunner fetches a service workspace file through factoryctl and fences mount escapes`
- 验收：`backend/tests/legacy-runner.test.ts#Promise-only Runner preserves service operations through read failures, Gate retries and claim loss`

验证默认关闭工具暴露、逐跳来源检查、沙箱文件边界，以及读取失败、质检重试和失去认领时对原任务的保护。

## 8. 错误示范与正确示范

- 错误示范：服务使用 POST 提交，轮询短暂失败后再次执行 POST 并创建第二个任务。
- 正确示范：保留从 `/id` 提取的任务标识，恢复后继续查询 `GET /tasks/{task_id}`。结果未确定时先核实供应方状态。

## 9. 风险与注意事项

工具清单只映射支持的字段，不能替代完整 OpenAPI 校验。提交成功也不代表文件已取回、质检通过或 Bean 已封存。
