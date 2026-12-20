# 管理端访问、静态资源与授权

## 1. 目的与范围

本篇约束控制面内置 Web 应用的访问入口和认证。页面行为见[Web 应用](web-app.md)，Machine 暴露的业务页面另见[网关指南](../../docs/zh-CN/machine-web-gateway.md)。

## 2. 依赖

- 实现：`tools/web-licenses.ts#copyWebLicenses`

- 实现：`backend/src/web-static.ts#webStaticResponse`
- 实现：`backend/src/machine-web-messages.ts#gatewayLocale`
- 实现：`backend/src/machine-web-gateway.ts#tokenPage`
- 实现：`backend/src/machine-web-gateway.ts#gatewayProblem`
- 实现：`backend/src/server.ts#authenticateRequest`
- 实现：`backend/src/server.ts#authorizedRequest`
- 实现：`backend/src/async-server.ts#authenticateRequest`
- 实现：`backend/src/async-server.ts#authorizedRequest`

## 3. 接口

`bun run build:web` 构建前端。`bun run factory web` 在回环地址启动控制面。首页读取 `/`，管理请求使用 `/api/web/` 和业务 API。公开入站由[各路由独立认证](ingress.md)，健康与就绪探针见[服务进程](daemon.md)。

## 4. 数据格式

静态目录默认 `frontend/dist`，可由 `MAO_WEB_DIST` 覆盖。部署可配置 `MAO_AUTH_SCOPES_JSON`，以令牌为键定义 `role`、`business_systems`、`projects`。未指定角色时按 viewer 处理。`MAO_AUTH_TOKEN` 是单令牌管理员模式。

## 5. 行为

1. 优先读取范围配置，再检查单管理员令牌。启用任一配置后，受保护请求使用 `Authorization: Bearer …`，写请求还须提供与 `MAO_CSRF_TOKEN` 一致的 `x-mao-csrf`。
2. 未配置令牌时，服务按请求 URL 主机名识别本机单用户访问。角色校验和资源范围校验共同决定可访问的数据与操作。项目授权不会自动赋予所有业务系统写权限。
3. 静态页面路由对无扩展名的前端路径使用入口文件，对缺失的具体静态文件返回 404。API 使用独立路由。
4. Machine 网关生成的外层页面、访问凭据表单及访问错误按请求的 `Accept-Language` 选择支持的最高正权重语言，同权时采用最先出现的语言。无匹配项时使用平台界面语言。响应通过 `Content-Language` 和 `Vary` 标记所选语言与协商依据。网关不翻译业务名称、应用正文或上游响应，访问校验与授权范围保持不变。
   独立来源的凭据表单跟随系统明暗主题，输入框和提交按钮提供键盘焦点提示。提交失败时保留字段标签并将错误信息关联到输入框。页面无需加载外部资源。

5. Web 构建在 `frontend/dist/licenses` 中保留项目声明、完整 AGPLv3、前端依赖声明和字体许可。项目许可证或依赖声明缺失时，复制失败会中止构建。

## 6. 错误

身份不成立或受保护写请求缺少必要凭据时拒绝请求。没有资源权限时可返回 403、隐藏记录或只返回范围内的列表。管理 UI 必须展示服务错误，不得把拒绝当成写入成功。

## 7. 验收测试

- 验收：`backend/tests/bun-runtime.test.ts#Web releases carry the project license and third-party notices`

- 验收：`backend/tests/machine-web-gateway.test.ts#Machine access pages negotiate all nine languages without translating application data`

- 验收：`backend/tests/api.test.ts#keeps loopback single-user access and protects token deployments`
- 验收：`backend/tests/async-security.test.ts#async control plane requires bearer auth and CSRF on protected writes`
- 验收：`backend/tests/security-boundary.test.ts#scoped credentials cannot cross business systems or mutate global control`
- 验收：`backend/tests/async-server.test.ts#async HTTP serves the configured Web build and preserves API routing`

## 8. 错误示范与正确示范

错误示范是以首页能加载判断业务 API 已授权。正确做法是用受限身份验证读取范围，并用越界写请求确认资源未改变。

## 9. 风险与注意事项

反向代理可重写 Host。非本机部署必须配置身份验证，并限制可达来源。令牌、CSRF 值和私密业务内容不得进入示例或访问日志。
