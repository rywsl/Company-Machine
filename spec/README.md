# 活动规格

先从[系统组件目录](system/README.md)按问题定位职责。要使用产品，请读[首次运行](../docs/zh-CN/getting-started.md)。要追踪一次请求穿过哪些模块，请读[架构与源码导航](../docs/architecture.md)。

| 问题 | 依据 |
| --- | --- |
| 业务编排、授权、运行、数据和部署的行为 | [系统组件](system/README.md) |
| 表达式、模板、类型、规则和错误语义 | [MRL 1.0](mrl/mrl-1.0.md) |
| Registry 事实抽取、诊断、约束和宪法 | [Factory Profile](mrl/factory-profile.md)、[内核规则](mrl/kernel)、[结构定义](schemas) |
| 在 Bun 中嵌入和调用 MRL | [TypeScript 运行时](mrl/typescript-runtime.md)、[一致性样例](mrl/conformance) |
| 验收如何运行、哪些文件纳入 | [测试规范](system/testing.md)、[校验入口](../tools/harness.ts) |

## 如何修改一条契约

1. 明确受影响的入口、可观察结果、权限、失败与恢复条件。用最小测试重现差异，核对实现与约定。将预期行为及未经证实的外部条件分开写。
2. 同一变更更新系统规格第 2 章的实现声明和第 7 章的验收引用。新建组件时登记到[目录](system/README.md)，新增活动验收文件时补入[测试映射](system/testing.md)。用户可见变化同步到对应指南。
3. 执行 `bun run docs:check`。它解析 TypeScript 声明、静态用例名、章节、活动验收清单、MRL 约束、文档导航、本地链接与命令示例。静态检查不执行文档提供的命令，也无法判断每句自然语言是否正确。
4. 执行针对性测试，推送前在根目录运行 `bun run verify:bun`。校验器按 JUnit 文件名与用例名核实被引用行为已运行并通过。真实外部环境另行报告结果。

[历史设计](../plan/README.md)保留原始上下文。当前规格不继承旧任务编号、阶段门或已经移除的执行入口。
