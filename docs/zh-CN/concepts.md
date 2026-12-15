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

## 为什么图上有 Machine，却没有单独的工位运行

按[领域模型](../../backend/src/models.ts)，声明 `authoredMachine` 或 `browserMachine` 的 Machine 供 Operator 调用。检查工具调用、生产证明和产物。图中独立调度的 Machine 则有自己的工位运行。并行时要等所有必需工位完成，单个 Operator 完成只代表该工位的进度。

业务运行状态包括 `queued`、`running`、`paused`、`completed`、`failed`、`cancelled`。工位还可能处于 `waiting_resources` 或 `blocked`。厂长回复、计划执行、业务运行和外部投递各有状态。验收时对照运行、产物和接收方回执。

## Registry 什么时候相关

Web 工厂以持久化业务图为主。需要运行版本化配方、检查类型与规则或治理发布时，再查看 Registry。Line 编排 Station，Job 记录执行，Bean 表示带类型的物料，MRL 描述规则。绑定 Registry 的业务可经桥接进入该执行流程。排障时从业务运行标识出发，再按关联查 Line 和 Job。

[指南目录](README.md) · [首次运行](getting-started.md) · [架构与源码](../architecture.md)
