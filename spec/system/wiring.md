# Registry Source 来源与 Sink 交付回执

## 1. 目的与范围

规定 Registry 物料进入仓库和交付外部系统的证据边界。重点是审批顺序、幂等占用、发布、核验与作废。

## 2. 依赖

- 实现：`backend/src/legacy/connectors.ts#recordSourceProvenance`
- 实现：`backend/src/legacy/connectors.ts#ReceiptStore`
- 实现：`backend/src/legacy/async-receipts.ts#AsyncReceiptRepository`
- 实现：`backend/src/legacy/runner.ts#Runner`

## 3. 接口

Source 经 Gate 封存输入并记录来源。Sink 使用 `claim` 占用幂等键、`publish` 登记回执、`settle` 写入核验结果、`void` 记录作废人和原因。

## 4. 数据格式

回执身份由去除 `Station:` 前缀和版本的工位名与幂等键计算摘要。占用关联 Job、可选 Run、输入和核验方式。发布载荷含 `target`、字符串定位信息对象 `locator`，可带 `items` 和 `note`。各项含 `bean`、`locator` 与可选 `digest`。

## 5. 行为

1. 重复内容仍保留 Source 来源。需要两阶段审批的 Sink 在批准前不能占用回执或执行交付。拒绝后结束提案。
2. 新占用进入 `claimed`。同名工位跨版本共享幂等范围。已核验的重复请求复用原回执，无需再次执行外部交付。
3. 校验载荷后进入 `published`。依据核验结果写入 `verified` 或 `failed`，保留核验详情。允许对已核验或失败的记录复核。
4. 结果不确定时保留占用，禁止自动重发。明确作废后记为 `void` 并释放对应占用。

## 6. 错误

空键报 `IDEMPOTENCY_KEY_EMPTY`，活动占用冲突报 `IDEMPOTENCY_CONFLICT`，同键存在失败回执报 `RECEIPT_UNVERIFIED_EXISTS`。格式错误或缺失回执不能据此释放占用。

## 7. 验收测试

- 验收：`backend/tests/legacy-connectors.test.ts#Source seals local input through Gate and records provenance for repeated content`
- 验收：`backend/tests/legacy-two-phase.test.ts#Runner preserves pending Sink proposals without claiming or executing until a durable approval`
- 验收：`backend/tests/legacy-connectors.test.ts#Sink preserves the claim and prevents automatic retries after an uncertain result`
- 验收：`backend/tests/legacy-async-receipts.test.ts#rejects a second active claim and preserves failed receipts`

检查重复来源仍能追溯、审批前无交付、结果不明时阻止自动重试，以及异步竞争领取下失败记录仍可查。

## 8. 错误示范与正确示范

错误做法是外部请求超时后直接换键重发。正确做法是保留原占用，核查接收方状态，再复核或按授权作废。

## 9. 风险与注意事项

作废释放平台内的幂等占用，无法撤销外部系统已经发生的操作。
