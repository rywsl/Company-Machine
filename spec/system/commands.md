# 工厂 CLI 与 Registry 执行入口

## 1. 目的与范围

Bun CLI 统一分派业务系统操作和 Registry 工位命令。业务图用业务系统标识，Registry 使用版本化的工位、产线及运行标识。

## 2. 依赖

- 实现：`backend/src/cli.ts#main`
- 实现：`backend/src/station-cli.ts#runStationCli`
- 实现：`backend/src/station-cli.ts#stationErrorExit`
- 实现：`backend/src/changeset-cli.ts#runGovernanceCli`
- 实现：`backend/src/epoch-cli.ts#runEpochCli`

## 3. 接口

在仓库根目录运行 `bun run factory --help`。下文以 `factory` 简写 `bun run factory`，例如 `factory status` 对应 `bun run factory status`。仓库没有注册全局命令。

- `factory business graph ID` 读业务图，`factory business run ID` 启动业务运行，`factory business run-show SYSTEM RUN` 查看结果。
- `factory registry check PATH --json` 校验 Registry。`factory line plan LINE` 查看计划，`factory line run LINE` 运行产线，`factory job run STATION` 执行单个工位。
- `factory job events JOB` 和 `factory line events RUN` 读取历史事件。`factory epoch ls`、`factory changeset ls` 和 `factory governance safe-mode` 查看发布治理状态。

## 4. 数据格式

工位输入用可重复的 `--input PORT=BEAN`，产线输入用 `--in PORT=BEAN`。工位参数为 `--param NAME=JSON`。事件查询支持 `--since ISO`、`--kind PREFIX` 和 `--limit N`。

## 5. 行为

1. Registry 静态检查不创建工厂存储。计划在未治理且未指定版本时可直接读目录。已治理的 Registry 按活动版本选择，也可在计划时通过 `--epoch` 指定快照。
2. 恢复既有 Job 时读取其持久化版本。查询 Job 或 Run 的事件不依赖当前 Registry，按序号返回作用域内事件，起始时间包含边界，前缀按字面匹配。
3. 业务产物和转换须通过 Machine 工具生成。`business accept` 要求 `MAO_ASYNC_SQL=1`，接纳时按包的约束提供绑定。

## 6. 错误

`main` 返回进程退出码。用法错误为 2。工位异常映射中，`REGISTRY_INVALID` 为 3，已列入映射的镜像、运行环境、Git、存储或 CAS 异常为 4，其他异常为 1。命令也可根据自身检查结果直接返回非零值。

## 7. 验收测试

- 验收：`backend/tests/cli.test.ts#checks Registry references without creating factory storage`
- 验收：`backend/tests/cli.test.ts#reads job and run evidence through isolated scopes without a Registry`
- 验收：`backend/tests/cli.test.ts#approves and resumes a pending Job through the CLI after its Registry is removed`
- 验收：`backend/tests/cli.test.ts#returns stable usage errors instead of exiting during import`

检查静态检查无落库副作用、历史查询范围、已保存版本可恢复，以及导入调用时由返回值表达用法错误。

## 8. 错误示范与正确示范

错误做法是把业务系统 ID 当作 Registry 产线名传给 `line run`。正确做法是以 `business run ID` 启动业务图，再按业务系统和运行标识读取结果。

## 9. 风险与注意事项

`factory status` 区分当前告警和历史计数。既往失败次数不能单独说明服务当前不可用。
