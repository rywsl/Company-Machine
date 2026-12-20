# 业务归档与整包验收 / Portable business archives and bundle acceptance

## 1. 跨环境迁移业务与凭据重绑

**问题**　多个业务可能共享一个密钥。即使删除连接器配置中的凭据，附件和数据资源里也可能保留副本。

**方法**　Web 导出将单业务写成 TAR，多个业务可合为 ZIP。ZIP 为每个成员保存业务定义和记录，按内容摘要去重附件及资源文件，在清单中登记路径、摘要和大小。导出器按保险箱引用或相同的凭据值分配共享随机 ID，在受支持的正文和文件中分别用 `__MAO_ref_<ID>__` 和 `__MAO_value_<ID>__` 替换引用和值。导入端按 ID 收集目标凭据，回填新引用和值，更新改写文件的摘要和大小，再安装资源与业务。

**示例与失败处理**　订单业务引用密钥，发货业务的 JSON 附件含同一密钥值。接收方填一次即可恢复两处。若回填使两个 JSON 字段同名，安装暂停，要求重填冲突项，避免覆盖字段。归档未加密，未登记的敏感内容可能保留。

## 2. 多成员独立验收与统一启用

**问题**　订单和发货业务各自运行验收。如果订单入口提前开放，发货业务可能还无法接收任务。

**方法**　导入事务将安装 ID、固定成员集合和 `needs_acceptance` 状态一起登记。成员可以先后完成验收。全部就绪后，提交事务先锁定安装记录，再按 ID 顺序锁定成员，核对集合和归属。事务恢复原先启用的连接器，逐成员写入验收事件，将安装标为 `accepted`。并发重试复用已提交结果。

**示例与失败处理**　测试在第二个成员写入时触发数据库错误。整个事务回滚，两个入口均保持关闭，验收事件为零。重试成功后每个成员只有一条事件。管理员也可在验收提交前回退安装，取消未结束的运行，归档隐藏成员并记录 `rolled_back`。停止执行的请求在事务提交后发出，失败可重试。已经完成的外部操作无法自动撤销。

## 1. Moving business systems and rebinding credentials

**Problem**　Several systems may share a secret. Removing it from a connector configuration can leave copies in attachments and data resources.

**Method**　The Web exporter writes one system to a TAR or groups multiple systems in a ZIP. Each ZIP member has its own definition and records. The exporter deduplicates attachments and resource files by content digest and records their paths, digests and sizes in a manifest. Matching vault references or equal credential values share a random ID. In supported content and files, the exporter replaces references with `__MAO_ref_<ID>__` and values with `__MAO_value_<ID>__`. The importer collects destination credentials by ID, restores references and values, updates the digests and sizes of rewritten files, then installs resources and systems.

**Example and failure handling**　An order system references a key whose value also appears in a shipping system’s JSON attachment. One destination credential restores both occurrences. If substitution creates duplicate JSON keys, installation pauses for corrected input to avoid overwriting a field. The archive is unencrypted and may retain sensitive content unknown to the vault.

## 2. Independent acceptance runs and atomic activation

**Problem**　Order intake and shipping run separate acceptance checks. Opening intake early could admit orders before shipping can handle them.

**Method**　The import transaction records the installation ID, fixed membership and `needs_acceptance` state. Members may finish checks at different times. Once all are ready, the commit transaction locks the installation first and members in ID order, then verifies membership and ownership. It restores previously enabled connectors, records one acceptance event per member and marks the installation `accepted`. Concurrent retries reuse the committed result.

**Example and failure handling**　A test injects a database error on the second member update. The transaction rolls back, leaving both routes disabled and zero acceptance events. Successful retries produce one event per member. Before acceptance commits, an administrator may also roll back the installation. This cancels unfinished runs, archives and hides members and records `rolled_back`. Worker stop requests run after commit and can be retried on failure. Completed external actions are not automatically reversed.

## 源码与验证 / Implementation and tests

MAO `36239c0e88094429408ab9b99697e027b677468d`

| 主题 / Topic | 实现 / Implementation | 测试 / Tests |
| --- | --- | --- |
| 归档与重绑 / Archiving and rebinding | [ZIP 清单 / Manifest](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/business-bundle.ts#L189-L232) · [凭据映射 / Credentials](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/archive-linked-credentials.ts#L32-L112) · [资源安装 / Resources](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/business-bundle.ts#L288-L343) | [TAR 和 ZIP / TAR and ZIP](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/business-package.test.ts#L372-L519) · [字段冲突 / Key collision](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/business-package.test.ts#L521-L608) |
| 验收与回退 / Acceptance and rollback | [加锁与状态转换 / Locks and transitions](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/src/business-bundle-installation.ts#L45-L110) | [写入失败与重试 / Write failure and retries](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/business-package.test.ts#L123-L167) · [回退与恢复 / Rollback and recovery](https://github.com/rywsl/machine-agent-org/blob/36239c0e88094429408ab9b99697e027b677468d/backend/tests/business-package.test.ts#L169-L209) |
