# factoryctl 沙箱命令与宿主邮箱

## 1. 目的与范围

界定 Registry 工位沙箱和宿主 CtlServer 的文件协议。业务图内 `factoryctl submit` 和 `/factory/out` 属于 Machine 收货路径。Operator 通过 Machine Gateway 调用工具，不能直接提交或封存业务产物。新业务产物须有 Machine 执行证明。

## 2. 依赖

- 实现：`backend/src/legacy/factoryctl.ts#CtlServer`
- 实现：`backend/src/legacy/factoryctl.ts#request`
- 实现：`backend/src/legacy/factoryctl.ts#readMailboxJson`
- 实现：`backend/src/legacy/factoryctl.ts#submit`
- 实现：`backend/src/legacy/factoryctl.ts#harvest`

## 3. 接口

`FACTORY_CTL` 指向控制目录。`inputs` 和 `contract` 读取作业及契约。`check、approval、ask` 向宿主提出请求，`proposal` 和 `receipt` 写入方案与回执。`submit` 显式提交，`harvest` 按声明收货，`log` 和 `fail` 报告执行信息。

## 4. 数据格式

- 请求 `requests/<id>.json` 包含 `id、op、args`。ID 为 `r-` 加 8 或 32 位小写十六进制数。`responses/<id>.json` 含 `id、ok、result、error`，错误对象含代码、消息和可选详情。
- `submit <port> <path> [--meta KEY=VALUE]` 将普通文件复制到 `FACTORY_OUT` 下的端口目录，并原子写入 `submissions/<port>.json`。收货声明 `harvest.json` 以 `outputs` 映射端口到模式及可选的 `place_as、list、optional`。

## 5. 行为

1. 邮箱文件先写临时文件再发布。服务端仅处理完整、未应答的请求。等待中的操作可以延后回复，不能阻塞其他请求。应答发布后执行回调。
2. 邮箱 JSON 限 1 MiB，须为单链接普通文件。打开后复核文件身份及大小，禁止跟随符号链接。临时文件不作为请求。
3. 自动收货跳过显式提交过的端口，限定挂载根与路径段，拒绝链接越界。列表按匹配路径排序并以连续下标存放。可选端口无匹配时允许为空。

## 6. 错误

无控制目录触发 `CTL_UNAVAILABLE`，非法邮箱数据触发 `CTL_REQUEST_INVALID`，等待超时触发 `CTL_TIMEOUT`。必填端口无匹配、单值端口多匹配、收货读写失败分别为 `HARVEST_EMPTY、HARVEST_AMBIGUOUS、HARVEST_IO`。

## 7. 验收测试

- 验收：`backend/tests/legacy-mailbox.test.ts#defers an unanswered check, publishes its exact reply once and ignores partial files`
- 验收：`backend/tests/legacy-mailbox.test.ts#reads only regular proposal files and accepts an atomically replaced proposal`
- 验收：`backend/tests/legacy-harvest.test.ts#reports missing and ambiguous outputs, sorts list matches and honors submissions`
- 验收：`backend/tests/legacy-harvest.test.ts#keeps virtual source and destination paths inside a job`

验证异步等待不会重复派发完整应答，原子替换可读，显式提交优先，列表顺序稳定且源与目标均留在作业挂载范围内。

## 8. 错误示范与正确示范

- 错误示范：单值端口的模式同时匹配两份文件，期望系统任取其一。
- 正确示范：将模式收窄到唯一文件，或在契约允许多个结果时声明列表。Machine 也可用 `factoryctl submit report /workspace/report.txt` 显式交付。

## 9. 风险与注意事项

提交记录只表示候选已放入收货目录。Runner 仍需验证执行结果和 Gate 报告。客户端等待超时不能推断宿主尚未执行该操作。
