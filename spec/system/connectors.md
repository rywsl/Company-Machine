# Source 采集与 Sink 发布回执

## 1. 目的与范围

Registry 产线通过 Source 将外部材料送交 Gate，通过 Sink 在发生外部副作用前认领幂等键。这里的回执跟踪工位发布，与业务系统的入站请求、Webhook 投递记录分开。

## 2. 依赖

- 实现：`backend/src/legacy/connectors.ts#recordSourceProvenance`
- 实现：`backend/src/legacy/connectors.ts#sinkKey`
- 实现：`backend/src/legacy/connectors.ts#ReceiptStore`
- 实现：`backend/src/legacy/connectors.ts#verifyStationReceipt`
- 实现：`backend/src/legacy/async-receipts.ts#AsyncReceiptRepository`

## 3. 接口

`sinkKey` 用工位快照、来料、参数和运行上下文渲染键。`claim` 返回新认领或已核验的重复结果。`publish` 登记回执，`settle` 写入核验结论，`void` 记录作废人和原因。

## 4. 数据格式

- Source 的 `source.ingested` 事件记录 Job、工位、参数、输出和外部来源标记。相同内容可复用 Bean 身份，各次采集仍保留来源证据。
- 回执记录工位全名、无版本工位名、幂等键及摘要、Job、可选 Run、输入和核验方式。载荷含非空 `target` 和字符串映射 `locator`。可选 `items` 逐项包含 `bean、locator` 和可选 `digest`，`note` 为字符串。

## 5. 行为

1. 以去掉版本的工位名、零字节分隔符及原始键计算 SHA-256 摘要。事务中查询有效占用并复核原始键。新认领为 `claimed`。
2. 读取 `receipt.json`，缺失时可按声明模板渲染。合法回执进入 `published`。核验可对已发布、已通过或曾失败的回执执行，结果为 `verified` 或 `failed`。
3. 重复认领已核验键时记录 `sink.duplicate` 并复用回执，跳过发布。结果不确定时保留占用，禁止自动重复发布。显式 `void` 后才释放该条占用。

## 6. 错误

`IDEMPOTENCY_KEY_EMPTY` 表示键无法生成。未完成的占用返回 `IDEMPOTENCY_CONFLICT`，核验失败的占用返回 `RECEIPT_UNVERIFIED_EXISTS`。载荷格式错误为 `RECEIPT_INVALID`，核验设施故障为 `RECEIPT_VERIFY_ERROR`。

## 7. 验收测试

- 验收：`backend/tests/legacy-connectors.test.ts#Source seals local input through Gate and records provenance for repeated content`
- 验收：`backend/tests/legacy-connectors.test.ts#Sink receipt claims reject an unresolved older version and release after voiding`
- 验收：`backend/tests/legacy-connectors.test.ts#Sink preserves the claim and prevents automatic retries after an uncertain result`
- 验收：`backend/tests/legacy-async-receipts.test.ts#claims, publishes, settles, lists and voids idempotently`

同一内容重复采集仍可追溯。发布结果不明时，重跑或升级相同名称的工位均不能绕过认领。异步仓库也要保留核验和作废状态。

## 8. 错误示范与正确示范

- 错误示范：发布超时后更换工位版本，再用同一业务键发送一次。
- 正确示范：查询原回执并核对外部目标。已有合法回执时重新核验，确认需要作废时先记录决定人和依据。

## 9. 风险与注意事项

作废只解除本地占用，外部操作不会自动回滚。幂等键应稳定表达一次业务发布，避免将每次变化的 Job ID 作为唯一依据。
