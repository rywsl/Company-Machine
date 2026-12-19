# 生产发布与回滚

管理员可在同一个业务中查询生效版本、发布候选图，或从已发布的历史版本发起回滚。新建运行使用当前有效的图。既有运行保留创建时的快照和交付记录。

## 查看生效版本

请求 `GET /api/v1/releases?businessId={业务编号}`，核对以下字段。

| 字段 | 用途 |
|---|---|
| `activeGraphId` 和 `active` | 当前生效图及其正式发布清单。没有可证明的发布记录时，清单为空。 |
| `baseRevision` 和 `resourcesDigest` | 当前图和资源的校验值，提交时按原值传回。 |
| `resourcesChanged` | 当前资源和生效清单是否有差异。可用于发现新增技能、授权变动和工位调整。 |
| `publications` | 最近 500 条发布清单，包含版本、配置摘要、验证摘要及回滚来源。 |
| `releases` | 最近 500 条运行快照。可通过 `manifest.publicationId` 对照正式发布记录。 |
| `architectureManaged` | 为真时，请通过生产架构配置预览、校验和提交变更。普通图接口不接受此类业务的发布或回滚。 |

## 发布普通图

1. 用 `POST /api/v1/business-systems/{业务编号}/graph/releases` 保存图草案，记下返回的图编号。声明了离线样本时，先在该草案的 `/shadow` 接口完成验证。
2. 核对图、工位、主 Machine、授权和资源变化。读取最新的 `baseRevision` 和 `resourcesDigest`。
3. 请求 `POST /api/v1/releases/{草案图编号}/publish`，使用 JSON 请求体。

```json
{
  "businessId": "business-01",
  "requestId": "publish-20261219-01",
  "expectedRevision": "<baseRevision>",
  "expectedResources": "<resourcesDigest>"
}
```

有意变更历史样本输入时，另附逐个运行和工位核对过的 `expectedInputChanges`。不要将凭据填入请求体。已有 Machine 审批、运行时授权与预算规则继续生效。

如果已保存草案的原图或依赖发生竞争，发布返回 409，并附上 `conflictId` 和 `candidate`。原草案仍可查看，未生效。相同草案从其他入口重试会关联已有案件。裁决期间可保存新草案，发布和直接替换生产图会被阻止。请先在对应裁决会话中处理，再从当前版本重新验证。只填错版本号、未实际发生竞争时无需裁决。

连接中断后，使用相同请求编号和内容重试。响应的 `replay` 为真时，返回的是原发布记录。查询当前生效版本可确认是否已有后续发布。

## 发布后修改工位

普通图显式发布或回滚后，新建运行和已排队运行继续使用各自发布时的 Operator 脚本、Machine 源码和技能版本。重试也沿用原技能，不会自动试用待审核的技能。要让新代码进入生产，请保存新草案、验证并再次发布。直接写图和按生产架构配置的业务保持原有运行规则。

新建运行或领取工位时会核对资源与授权。出现 `PRODUCTION_RELEASE_GRANT_CHANGED` 时，请检查账号和资源委托。出现 `PRODUCTION_RELEASE_UNAVAILABLE` 时，请检查脚本封存记录、Machine 定义及运行环境。无法还原的旧版本需要重新验证和发布。旧发布只保留摘要时，平台仅接受与原摘要一致的内容。需要重试历史运行时，请先核对外部操作回执。

## 回滚普通图

迁移前已排队的运行在新存储首次领取时也会核对原发布。如果旧运行尚未建立执行快照，平台从封存记录恢复脚本，无法核实版本或权限时会阻止运行。

从 `publications` 选取同一业务的历史 `graphId`，以新的请求编号和当前校验值请求 `POST /api/v1/releases/{历史图编号}/rollback`。回滚会重新核对样本和资源，生成新图版本，并在 `rollbackOf` 标出来源。它不撤销已发生的业务动作，也不恢复已撤销的账号权限。

升级前没有输入证明的旧版本可继续查看。遇到 `GRAPH_RELEASE_STALE`、`PRODUCTION_RESOURCES_MOVED` 或 `PRODUCTION_ROLLBACK_REVALIDATION_REQUIRED` 时，先核对当前资源，把目标图保存为新草案，再执行验收和发布。不要使用历史配置推测旧账号授权。

## 追溯执行

在「业务运行 → 详情」展开「版本 · 血缘 · 执行位置」。新运行会列出运行版本采用的工位。使用 Registry 时，还可以核对执行或验证快照、生产配方、实际生效版本或候选版本。历史缺少的关联不会用当前配置补齐。

管理员可从 `run:{运行编号}` 追踪关联发布、工位运行和任务，也可从 `artifact:{产物编号}` 查询来源。比如 `GET /api/v1/lineage?resourceId=artifact%3Aexample&direction=upstream&depth=5&limit=100` 会查询产物的五层上游。将 `direction` 改为 `downstream` 查询影响范围，改为 `both` 分别查询上下游。省略参数时默认双向一层。失败或结果待核对的记录不能当作交付成功证明。

返回 `nextCursor` 时，把它编码后作为 `cursor` 参数追加到原查询继续翻页。如果期间关联发生变化，请重新查询第一页。单页最多 256 条，单次遍历最多八层、512 条关系。`boundary` 为 `depth` 或 `capacity` 表示分别达到层数或总数限制。可以选取返回的 `source_id` 或 `target_id` 作为新起点。主机和节点是执行位置，若要查询同一主机的其他分配，需以它的标识重新查询。
