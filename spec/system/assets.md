# 工厂证据资产、契约登记与迁移

## 1. 目的与范围

工厂资产目录登记可追溯的 Job 证据、验收契约和 Objective。业务系统迁移另走业务包，目标端重新建立身份和授权。

## 2. 依赖

- 实现：`backend/src/asset-cli.ts#runAssetCli`
- 实现：`backend/src/job-evidence-assets.ts#JobEvidenceAssetStore`
- 实现：`backend/src/objective-authority.ts#ObjectiveContractAuthority`
- 实现：`backend/src/async-portability.ts#importAsyncBusinessSystem`

## 3. 接口

在 `factory.json` 配置非空 `assets.environment`。`factory asset put FILE --by NAME` 根据 JSON 的 `kind` 登记 `evidence`、`contract` 或 `objective`。`factory asset show ID` 当前只读 Job 证据资产。`factory knowledge authorize ID --by NAME` 按活动 Registry 快照授权契约。

## 4. 数据格式

证据文档包含 `key`、`kind`、`summary`、`scope`、`beans`、`requires`、`evidence` 和 `data`。范围为 `factory` 或 `station:<名称>@<版本>`。`evidence` 至少含一个 `{kind:"job",id}`。引用去重排序，规范 JSON 上限为 256 KiB，内容标识为 `asset:sha256:<64 位小写十六进制>`。

## 5. 行为

1. 登记前检查宿主审计身份与已知密钥。依赖资产须存在、未释放且摘要匹配。Job 必须处于执行阶段的终态，工位范围匹配，最后状态事件与尝试次数一致。
2. 有输出的 Job 须已封存。核对输入输出端口、次序、血缘和 Gate 封存报告，声明的 Bean 必须参与关联 Job。核查底层对象后，在同一事务内写入资产、引用边和 `asset.created` 事件。
3. 重复登记相同内容返回原记录。读取时重新计算摘要并验证直接引用边。契约授权和派工规则见 [autonomy.md](autonomy.md)。
4. `MAO_ASYNC_SQL=1` 下的业务包导入使用异步存储，重映射系统、项目、工位和业务记录引用，重建文件授权，按目标环境重新绑定凭据和 Harness。普通业务包的运行摘要不恢复源端执行队列、会话或宿主路径。

## 6. 错误

未配置环境报 `ASSET_NOT_ENABLED`，无法核实引用报 `ASSET_REFERENCE_INVALID`，发现已配置密钥报 `ASSET_SECRET`。契约授权缺少活动版本时报 `EPOCH_UNSET`。业务包导入发现无效记录时回滚状态事务。

## 7. 验收测试

- 验收：`backend/tests/job-evidence-assets.test.ts#host evidence assets keep real Job, Gate and Bean references in one immutable registration`
- 验收：`backend/tests/objective-authority.test.ts#host CLI freezes Registry contracts and manages durable versioned objective grants`
- 验收：`backend/tests/async-portability.test.ts#async business portability remaps business references across a provider boundary`
- 验收：`backend/tests/async-portability.test.ts#async import installs file grants and rejects host-bound source references`
- 验收：`backend/tests/async-portability.test.ts#async import rolls back state when a later record is invalid`

检查证据登记的不可变性、授权标准冻结、跨存储导入的引用重写、文件授权和失败回滚。

## 8. 错误示范与正确示范

错误做法是在 `data` 中写入“已通过”并引用无关 Bean。正确做法是引用真实终态 Job 和该 Job 使用或产出的物料，由仓库与事件记录交叉核验。

## 9. 风险与注意事项

已知密钥比对只能发现配置中可以读取的值。资产作者仍须移除敏感内容。工厂证据资产的登记也不能替代业务包的目标端接纳。
