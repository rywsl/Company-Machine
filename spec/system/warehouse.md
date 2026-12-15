# Bean 仓库、内容存储与血缘

## 1. 目的与范围

Registry 仓库按字节保存文件，按类型、元数据和文件清单识别 Bean。登记、封存、标签和血缘分开管理，保证相同内容可以复用且不同生产过程可追溯。

## 2. 依赖

- 实现：`backend/src/legacy/warehouse.ts#Warehouse`
- 实现：`backend/src/legacy/warehouse.ts#beanId`
- 实现：`backend/src/legacy/async-warehouse.ts#AsyncWarehouse`

## 3. 接口

`add(draft)` 登记候选，`get/list` 读取记录。`sealMany(items, jobId, reportDigest)` 批量封存，`materialize(id, destination, layout)` 写入作业目录。`recordLineage` 保存 Job 的输入输出，`lineage(id, direction)` 向上或向下追溯，`verify` 检查一致性。

## 4. 数据格式

草稿含带主次版本的 `type`、可选 `meta` 和相对路径到源文件的 `files`。每项清单含 `path、digest、size、media_type`，按路径 UTF-8 字节排序。Bean ID 为 `{type,meta,payload}` 的规范字节摘要。实测事实、标签、时间和 Job ID 不参与身份计算。

## 5. 行为

1. 写入时检查路径及字节数，以摘要定位内容。重复登记可返回已有 Bean。新记录初始未封存，事实为空。
2. 同批封存在事务内完成，缺失对象或事实冲突令整批回滚。同一事实重复封存保持幂等，封存记录关联报告及生产来源。
3. `port` 布局把文件写在目标目录，`bean` 布局写在 `payload/` 下，二者均在目标根生成 `bean.json`。过期 Bean 不可物化。
4. Job 血缘替换时保留端口与序号，遍历对已访问对象去重，遇环仍能终止。

## 6. 错误

非法路径为 `PAYLOAD_PATH_INVALID`，缺少次版本为 `BEAN_TYPE_INVALID`，缺失对象为 `BEAN_NOT_FOUND`，重新封存事实不符为 `FACTS_CONFLICT`。底层内容无法取得为 `CAS_MISSING`，已过期则为 `BEAN_EXPIRED`。

## 7. 验收测试

- 验收：`backend/tests/legacy-core.test.ts#rolls back a failed Bean seal and keeps facts stable across resealing`
- 验收：`backend/tests/legacy-core.test.ts#materializes both warehouse layouts with identical canonical Bean metadata`
- 验收：`backend/tests/legacy-core.test.ts#replaces lineage atomically and traverses cycles without losing port ordinals`
- 验收：`backend/tests/legacy-async-warehouse.test.ts#keeps idempotent sealing and rejects conflicting facts`

覆盖事务回滚、两种物化布局、循环血缘与异步重复封存。回滚后原事实必须保持不变。

## 8. 错误示范与正确示范

- 错误示范：以 `../a.txt` 登记文件或用新版检测值覆盖旧 Bean 的首次封存事实。
- 正确示范：以 `note@1.0` 和 `docs/a.txt` 登记候选，通过 Gate 后封存。新的业务分类可单独附加标签。

## 9. 风险与注意事项

同一 Bean 可由多次作业产生。审计具体运行应结合 Job 血缘与事件，单个内容摘要不能证明本次实际执行。
