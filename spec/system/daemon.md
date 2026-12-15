# Bun 控制面进程和就绪探针

## 1. 目的与范围

控制面在一个 HTTP 监听器上提供业务 API、Web 资源和事件流。业务派发、Registry 执行与容器由各自模块管理。主机服务安装和外部守护进程见[部署说明](../../deploy/README.md)。

## 2. 依赖

- 实现：`backend/src/index.ts#controlPlaneMode`
- 实现：`backend/src/server.ts#startServer`
- 实现：`backend/src/async-server.ts#startAsyncServer`
- 实现：`backend/src/async-db.ts#checkReadiness`
- 实现：`backend/src/factory-releases.ts#releaseHealth`

## 3. 接口

在仓库根执行 `bun run backend:dev` 启动 `backend/src/index.ts`，默认端口同步为 3000、异步为 8787。`bun run factory serve` 和 `bun run factory web` 两种模式均默认 3000。`PORT` 可覆盖端口，`HOST` 默认 `127.0.0.1`，`web` 固定使用此回环地址。嵌入测试可直接调用 `createApp` 或 `createAsyncApp` 的 `fetch` 方法。

- `GET /healthz` 读取进程与发布身份。发布探针可校验 `buildRevision` 和 `constitutionVersion`。
- `GET /readyz` 确认状态库可查询且容器运行时可用。两条探针均可独立于业务 API 读取。

## 4. 数据格式

同步就绪响应包含 `ok`、`service`、运行时健康对象 `runtime` 与 `foreman_configured`。异步响应包含布尔值 `ready` 和运行时名称 `runtime`。调用方先读 HTTP 状态码，再按模式解析字段。

## 5. 行为

`MAO_ASYNC_SQL=1` 选择异步控制面。生产使用 PostgreSQL 或 MySQL 时必须显式设置，缺失时启动失败。异步接口支持把 `/api/v1/` 映射到 `/api/async/`，具体能力按对应路由核对。

两种模式每次检查就绪都查询 `SELECT 1`。并发的运行时探测共享进行中的请求，健康结果按单调时钟缓存 5 秒。探针只观察状态。异步服务周期性协调 Machine Web、恢复排队工作并清理过期回收站记录，关闭时停止轮询并等待清理。

## 6. 错误

数据库查询失败、运行时异常或不可用时就绪返回 503，正常返回 200。同步查询异常时返回 `ok: false` 和脱敏错误。异步返回 `ready: false`，不会回显数据库异常。进程仍可用于诊断和恢复。

## 7. 验收测试

- 验收：`backend/tests/async-server.test.ts#production defaults to the complete control loop and opts into async workers explicitly`
- 验收：`backend/tests/async-server.test.ts#async readiness probes SQL every time and refreshes runtime health after five seconds`
- 验收：`backend/tests/runtime.test.ts#reports the embedded provider and caches health probes`
- 验收：`backend/tests/factory-maintenance.test.ts#candidate identity and business probes gate publication and confirm rollback over HTTP`

## 8. 错误示范与正确示范

错误示范是收到 `/healthz` 的 200 就放行生产任务。正确做法是先检查发布身份和 `/readyz`，发布切换还要验证已登记的只读业务探针。

## 9. 风险与注意事项

就绪不证明模型凭据、外部目标、业务数据及镜像都可用。测试进程应等待 `shutdown()` 并使用独立的 `FACTORY_ROOT`。
