# Web Machine 网关部署

[指南目录](README.md) · [管理端访问与认证](runtime.md) · [网关实现](../../backend/src/machine-web-gateway.ts)

## 配置入口

在 **设置 → 运行环境 → Machine 应用网关** 选择映射方式。网关始终在 MAO 所在主机上监听并转发请求。新启动的 Web Machine 使用已保存的运行环境。切换运行环境不会自动迁移正在运行的应用。

如果看到“旧实例尚未确认停止”，MAO 会保留工作目录、暂停该 Machine 的新启动，并自动复查。厂长会收到核对任务。请先恢复原执行主机或容器引擎的连接，保留 `machine-web-instances` 中的记录。确认回收后 MAO 可以继续恢复已批准的版本。其他应用仍可独立运行。

选择 **端口映射**，可以为每个应用分配独立端口，通过该端口的根路径访问。选择 **路径映射**，可以设置共享应用端口，并为每个应用填写子路径，选择挂载到共享端口、管理端口或两者。列表按当前选项显示各应用的访问地址。两种映射可以同时使用，切换选项只切换设置视图。

编辑应用入口后提交申请，由厂长或管理员批准。已发布应用在候选配置准备就绪后切换。厂长可在执行轮通过 `machine.dev.request` 和 `machine.dev.decide` 管理应用映射，在工厂级执行轮通过 `machine.gateway.settings.configure` 修改共享端口，再用 `machine.gateway.settings.get` 读回有效地址和运行状态。

例如，管理端为 3000、共享端口为 8080，Machine 子路径为 /orders，独立端口为 9101 时，三个入口分别为 http://127.0.0.1:3000/orders/、http://127.0.0.1:8080/orders/ 和 http://127.0.0.1:9101/。本机 Bun 网关直接监听这些端口。

## 控制已发布的实例

厂长通过 `machine.instance.inspect` 读取 `generation`、`desired` 和 `observed`。调 `machine.instance.stop`、`machine.instance.start` 或 `machine.instance.restart` 时传入同一业务和 Machine 标识，以及唯一的 `requestId` 和上次读取的 `expectedGeneration`。响应丢失时沿用原请求编号和代次。核对 `observed` 确认操作完成。

手动停止后，已审批的地址保留并返回 503。重启 MAO 后仍保持停止。明确启动或重启该实例后才能继续发布。看到 `reconciling` 时请保留原主机的退出记录。

## 自定义启动检查

默认检查 `healthPath`。如果还要等待文档或插件就绪，在 `machine.web.json` 加入 `"healthProbes":{"document":"/ready/document","tools":"/ready/tools"}`。这些端点应只读，就绪时返回 2xx。

1. 厂长用 `machine.policy.validate` 指定 `systemId`、`machineId`、`commit`，读取 `lifecycle.baseRef` 和 `available`。
2. 将下面的规则放入 `lifecycle.mrl`，同时提供 `mode=custom` 和返回的 `baseRef`。用 `machine.policy.simulate` 和 `frame={"stage":"check_tools","outcome":"unknown"}` 检查故障去向。预演不会启动应用。
3. 用 `machine.policy.draft` 保存提交与规则，核对 `machine.policy.diff` 后，将草案的 `commit` 与 `lifecycle.revision` 作为 `commit` 和 `revision` 提交给 `machine.policy.publish`。仍需有效的入口审批。用 `machine.policy.explain` 查看生效规则，或用 `machine.policy.rollback` 指定 `releaseId` 恢复对应代码和策略。

```text
module orders.
rel step(stage:string, hook:string, target:string, seconds:int).
step("attached","document","check_tools",10).
step("check_tools","tools","probe",5).
```

两个额外检查通过后仍会检查 `healthPath`。要恢复默认流程，显式提交 `lifecycle={"mode":"default"}`。

## 应用页面和 API

将容器内 HTTP 服务绑定到 0.0.0.0 并在 machine.web.json 中填写 internalPort。浏览器在每台 Machine 的独立来源加载应用，因此可从 / 引用脚本、样式和 API。打开管理站或共享网关上的深层链接时，浏览器地址保留原子路径，应用收到移除入口前缀后的路径和查询串。独立端口上的浏览器页面直接跳转到该 Machine 的浏览器来源。独立来源在本机形如 http://m-〈Machine 标识的摘要〉.localhost:3000。

直接通过共享路径调用 API 时，服务可从 X-Forwarded-Prefix、X-Forwarded-Host 和 X-Forwarded-Proto 读取入口信息。管理站和共享路径只放行安全内容类型的直接响应，其他内容作为附件提供。可在应用的独立来源获取可执行页面和应用自管的 Cookie。网关支持 HTTP 流式请求和响应、SSE 及 WebSocket。

Machine 自管凭据时，在管理站和共享路径的程序请求中使用 X-Machine-Authorization，例如值为 Bearer 加 Machine 自己签发的凭据。网关将此字段作为应用的 Authorization。专属浏览器来源支持应用的普通 Authorization 和 Cookie。

选择平台专用凭据时，在设置页生成凭据交给访客。浏览器首次进入会显示凭据表单。表单跟随系统的深浅色设置，输入后按回车即可提交。凭据无效时，输入框下方会显示错误。程序客户端发送 Authorization: Bearer 或 X-Machine-Token。更换凭据立即结束旧会话并使旧凭据失效。

## 生产环境使用 Nginx

将控制面与应用监听绑定到回环地址。为管理入口、共享入口和每台 Machine 的浏览器来源配置不同的域名。通配应用域名应位于独立站点，并为相应域名配置 DNS 和 TLS 证书。应用站点包含互不信任的 Machine 时，请选用具有公共后缀隔离的应用域，便于浏览器分别限制各站点的 Domain Cookie 和存储。

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

在 Nginx 的 `http` 块中按下例配置，将两个 server 的上游端口设为 Bun 管理端口。Bun 根据保留的 Host 和已批准的范围分流。关闭共享端口后，共享域的路径及依赖共享入口的 Machine 浏览器来源停止服务，已挂载到管理端口的 Machine 浏览器来源仍可访问。通过 Nginx 暴露独立端口时，沿用应用 server 的域名、TLS、Host 和代理设置，在对外 IP 上监听已批准的端口并访问同端口的 Bun 回环监听。管理站的认证配置由控制面维护。开放代理前先设置管理端认证。下例中的域名、证书、密钥路径和监听地址需按部署环境替换。

~~~nginx
map $http_upgrade $machine_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name work.example.com;
    ssl_certificate     /etc/nginx/tls/work.pem;
    ssl_certificate_key /etc/nginx/tls/work.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}

server {
    listen 443 ssl;
    server_name apps.example.net *.apps.example.net;
    ssl_certificate     /etc/nginx/tls/apps.pem;
    ssl_certificate_key /etc/nginx/tls/apps.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}
~~~

网关会拒绝冲突的设置并保留原监听。启用、关闭或更改共享端口可直接在设置页完成。部署 Nginx 时可先用 nginx -t 检查配置，再重载 Nginx。

启动时发现原共享端口已被占用，管理站继续提供设置页，显示当前待绑定端口和失败原因。网关最多间隔 60 秒重试。应用恢复前，已批准的路径返回 HTTP 503。
