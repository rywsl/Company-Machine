[English](../en/concepts.md) · **简体中文** · [日本語](../ja/concepts.md) · [한국어](../ko/concepts.md) · [Français](../fr/concepts.md) · [Deutsch](../de/concepts.md) · [Español](../es/concepts.md) · [Português (BR)](../pt-BR/concepts.md) · [Русский](../ru/concepts.md)

# 核心概念

## 从工厂看一次运行

| 层次 | 在哪里核对 |
| --- | --- |
| 工厂与生产单元 | 工厂图展示生产单元和上下游链接。进入一个单元查看对应业务系统 `BusinessSystem` 的内部图、项目和运行。 |
| 项目 | 保存工作来源、需求和资源请求。同一系统可以关联多个项目。 |
| 厂长与 Harness | 厂长负责理解目标、编排和排障。Harness 负责实际运行代理会话。厂长与 Operator 可以分别配置。 |
| Operator 与 Machine | Operator 执行工作，调用 Machine 提供的工具。Machine 封装业务能力、共享状态和资源绑定。 |
| 业务运行与工位运行 | 一条 `BusinessRun` 记录整体结果。`UnitRun` 记录具体工位的尝试、会话、输入、输出和错误。 |
| 物料与产物 | 物料是可引用的输入。业务产物带有生产来源，可在后续运行中选用。 |

## 如何核对编排版本

在「编排版本」查看生效图。首次发布前，每次打开列表都会重新读取当前工位和连线，其他窗口刚接入的项目也会显示。普通图保存或回滚时如果提示版本已变化，先记下本页修改，再重新打开版本列表，将修改合并到最新图。已声明生产架构的系统在这里仅供查看，请由厂长更新架构。新运行使用变更后的图和工位契约，旧运行继续按原版本执行。

已有发布版本、影子样本或生产架构时，登记新项目会保留当前编排和参数。要让新工位参加生产，请通过编排发布或由厂长更新生产架构。

在另一个页面继续暂停的厂长会话后，保持连接的页面会同步显示排队和处理状态。

## 同名端口如何分配输入

两个工位都使用 `client` 时，为它们分别声明系统参数 `client` 和 `otherClient`，用 `targetUnitId` 指向各自的生产单元，并将 `targetPortId` 设为 `client`。这样两位客户的数据会分别进入对应工位。普通物料只会自动分配给唯一尚未填值的同类输入。多个输入都符合时，请改用具名参数。

系统输出的 `artifactKind` 应与目标工位的输出一致。转换两端的产物和物料类型也应一致，并检查双方声明的 Schema 类型是否兼容。

## 怎样查看产物内容

在「资产」列表或产物详情中点击「预览内容」。在独立窗口按组查看记录，展开单条记录核对证据，或打开来源链接。切换到 JSON 视图可以查看字段的层级、数值和列表。

预览只读取当前项目可见的已保存业务字段，会过滤凭据和本机路径。出现截断提示时，JSON 视图也只包含预览中的部分数据。需要完整内容时，请查看产物附带的原始文件。若只有摘要，且没有正文或附件，请厂长核对主 Machine 实际交付的内容。

预览默认保留原始字段名。如果业务契约允许，可由 Machine 在产物正文或 JSON 附件中声明显示名称、列表标题、正文、链接字段及摘要分组。字段名只对当前文档生效，链接必须来自记录本身。无声明的历史产物仍可逐项查看，原件保持不变。

```json
{
  "$preview": {
    "version": 1,
    "labels": { "rows": "条目", "total": "总数" },
    "groups": { "rows": { "title": "name", "body": "note", "link": "url", "linkLabel": "打开" } },
    "summary": "stats"
  },
  "rows": [{ "name": "A", "note": "OK", "url": "https://example.org/a" }],
  "stats": { "total": 1 }
}
```

## 如何验收业务质量

在输出端口的 `acceptance.criteria` 中填写 `total >= 100`，主 Machine 在产物的 `evidence.total` 提供数值。平台逐条计算工位和系统的条件。字符串 `"100"`、缺失字段和自报合格都不能代替数值。

对“报告是否专业”这类条件，请厂长先在本系统发布另一台质检 Machine，再用 `acceptance.reviewMachineId` 指定它。需要特定工具时填写 `reviewTool`。缺少配置会阻止发布。质检 Machine 可读取独立的文件副本，需返回 `{ "output": { "passed": true, "evidence": { "reason": "已核对术语和引用" } } }`。业务包安装时会重新绑定质检 Machine。

在当前任务中查看 `operator.task.get` 的 `outstanding` 和 `receipts`。修正产物后重试，系统会重新质检。若质检 Machine 的发布版本已经变化，请核对配置后新建运行。

## 怎样核对工作单元的设计

厂长在发布时记录 Operator 与 Machine 的分工理由、异常处理、验证方式和本版变更。运行开始后保留这版说明。排查故障时，厂长在运行诊断里核对当时的设计与实际调用，再与当前版本比较。旧版没有填写设计说明时，仍可核对职责、输入、输出与绑定。

厂长处理故障时，会话中保留一条「正在自动恢复」消息。修复、重跑和验收进展都在这里更新。点「查看处理记录」核对每轮处理，点「查看关联运行」查看原执行状态、失败的工具调用和工作日志。恢复使用新运行时，点「查看恢复运行」查看实际交付。验收通过后才会显示「已通过验收」。需要你提供信息或无法安全重放时，原消息会说明当前状态。

## 为什么 Operator 回答完成后，下游还没有启动

浏览器授权记录仍在时，原标签页也可能已经关闭或离开授权站点。工作日志会保留具体的访问错误。需要重新确认时，请通过原任务的授权卡操作。遇到明确的风险停止，系统会保留停止条件，不会改用其他标签页继续访问。

搭建时可以先登记生产单元。请厂长在启动前核对 `business.architecture.validate` 返回的 `machineReadiness`。如果提示主 Machine 不可用，请先发布自编 Machine，再将发布返回的标识填入单元的 `primaryMachineId`。如果提示缺少产物类型，请核对生产工具实际返回的产物和 `productKinds`。仅能操作网页的 Machine 可以协助采集，业务产物仍需由主 Machine 登记交付。

项目自动登记的 Machine 可能仅用于准备来源。首次发布自编 Machine 时，厂长调用 `business.machine.publish` 并省略 `unitId`，再用 `business.graph` 绑定返回的标识。改绑后请发起新运行，重试旧运行会继续使用原来的主 Machine。更新已发布的同一台 Machine 时，可传入原标识，保留各单元仍需的产物类型。

运行中先查看缺失端口、产物类型和文件要求。Operator 可在当前任务中运行 `bun "$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs" operator.task.get` 核对输入、主 Machine、已收到的产物和缺项。主 Machine 不可用时，按返回的申请说明联系厂长。

同一类型对应多个端口时，由 Machine 在每个产品上指定 `portId`。厂长修复后重试原工位，由主 Machine 重新生产。下游只收到对应连接上的合格产物。业务成功后，系统按新生产证明核销匹配的故障。

## 升级后如何核对旧运行

旧运行的原始发布版本和工位快照足以证明交付约定时，升级会为尚未完成的工位恢复契约。已有工位完成、取消或证据不足时，管理员可调用 `backend/src/production-history.ts` 的 `inspectDeliveryHistory(store, systemId)`，按返回的运行编号、工位编号和空产出记录核对。该检查只读，不会重跑已完成业务。

## 为什么图上有 Machine，却没有单独的工位运行

按[领域模型](../../backend/src/models.ts)，声明 `authoredMachine` 或 `browserMachine` 的 Machine 供 Operator 调用。检查工具调用、生产证明和产物。图中独立调度的 Machine 则有自己的工位运行。并行时要等所有必需工位完成，单个 Operator 完成只代表该工位的进度。

业务运行状态包括 `queued`、`running`、`paused`、`completed`、`failed`、`cancelled`。工位还可能处于 `waiting_resources` 或 `blocked`。厂长回复、计划执行、业务运行和外部投递各有状态。验收时对照运行、产物和接收方回执。

## Registry 什么时候相关

发起业务运行时，MAO 从业务配置和已验证的快照确定 Registry 版本。请求中的自定义元数据不能指定内核运行、路由或关联的历史运行编号。

使用托管 Registry 和签名宪法时，同一份 Git 配方可能应用不同版本的规则。Git 提交号标识来源，快照 epoch 标识结合规则后实际生效的内容。灰度比例或指针在开单前发生变化时，需要按新配置重新发起运行。

Web 工厂以持久化业务图为主。需要运行版本化配方、检查类型与规则或治理发布时，再查看 Registry。Line 编排 Station，Job 记录执行，Bean 表示带类型的物料，MRL 描述规则。绑定 Registry 的业务可经桥接进入该执行流程。排障时从业务运行标识出发，再按关联查 Line 和 Job。

[指南目录](README.md) · [首次运行](getting-started.md) · [架构与源码](../architecture.md)
