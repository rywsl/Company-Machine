# Registry 沙箱启动与出网隔离

## 1. 目的与范围

约束 Registry 工位从规格校验到容器关闭之间的隔离。沙箱必须在启动前验证镜像、挂载、资源和出网方式。工位的域名和方法规则见 [出网策略](egress.md)，持久化恢复见 [执行权与中断恢复](durable.md)。

## 2. 依赖

- 实现：`backend/runtime/podman.ts#PodmanProvider`
- 实现：`backend/runtime/podman.ts#resolveContainerImage`
- 实现：`backend/src/legacy/sandbox-egress.ts#egressPlanFor`
- 实现：`backend/src/legacy/sandbox-egress.ts#startLocalSandboxEgress`
- 实现：`backend/src/legacy/egress-forwarder.ts#startEgressForwarder`

## 3. 接口

`PodmanProvider.buildRunArgv` 构造受限启动参数，`open` 准备真实运行和关联转发器。`egressPlanFor` 验证网络模式与计划一致。`startEgressForwarder` 创建具有独立授权的监听器并返回关闭函数。

## 4. 数据格式

`SandboxSpec` 提供名称、镜像、挂载、环境、资源与网络模式。运行镜像固定到摘要。网络为 `none` 或 `egress`。受管代理环境只接受 `ALL_PROXY、HTTP_PROXY、HTTPS_PROXY、NO_PROXY`。转发器监听回环地址或宿主拥有的私有 Unix 套接字。

## 5. 行为

1. 拒绝不安全的挂载、重复挂载目标、引擎套接字、非法名称和不合法的资源参数。Linux 下检查 rootless Podman。使用 `10001:10001` 用户、只读根文件系统、移除全部能力、禁止获取新权限，限制进程数并隔离临时写入。
2. Registry 带出网计划的容器要求受支持的本地 Linux 引擎及固定摘要的 `MAO_EGRESS_RELAY_IMAGE`。仅设置一个网桥不能满足条件。LocalProvider 通过所选运行时注入回环代理。直接构造时也须提供出网代理。
3. 代理先鉴权和检查请求允许范围，再解析并核对目标地址，连接固定到已校验的地址。HTTP 只转发端到端头。CONNECT 无法证明隧道内方法受限或必须经监控批准时拒绝。
4. 启动中途失败时清理已创建的转发器。超时要停止并清理沙箱，关闭监听器及现存隧道，清理需要重试时仍禁止复用该沙箱。

## 6. 错误

非法规格和镜像分别可报 `SANDBOX_SPEC_INVALID` 与 `IMAGE_REF_INVALID`。出网计划不符为 `EGRESS_CONFIG_INVALID`，缺少受管能力为 `EGRESS_UNSUPPORTED`，本地代理启动失败为 `EGRESS_PROXY_UNAVAILABLE`。不得因此放宽网络或退回宿主执行。

## 7. 验收测试

- 验收：`backend/runtime/podman.test.ts#emits the ordered Podman run contract and protects fixed environment entries`
- 验收：`backend/runtime/podman.test.ts#rejects Registry egress before querying an engine with only a configured bridge`
- 验收：`backend/runtime/podman.test.ts#rejects mounted engine sockets, invalid names and mutable image tags`
- 验收：`backend/runtime/podman.test.ts#keeps a sandbox closed when timeout cleanup has to be retried`
- 验收：`backend/tests/legacy-egress-forwarder.test.ts#authenticates HTTP, pins the resolved address and forwards only the allowed method and end-to-end headers`
- 验收：`backend/tests/legacy-egress-forwarder.test.ts#rejects a CONNECT if the HTTPS method is opaque or a monitor must authorize it`

检查实际构造的参数、启动前拒绝条件、受管监听器流量与超时后的关闭状态。真实引擎部署还需要单独的运行环境验收。

## 8. 错误示范与正确示范

- 错误示范：只检测代理端口可连接就允许工位启动，或把所有宿主环境变量传给容器。
- 正确示范：无需出网的工位保持 `network="none"`。需要出网时绑定该次执行的计划与受管转发器，启动失败时释放已分配资源。

## 9. 风险与注意事项

代理凭据仅供当前执行持有，日志和错误不得暴露授权值。本机 LocalProvider 只能证明相应协议行为，不能证明真实容器的文件系统和网络隔离。
