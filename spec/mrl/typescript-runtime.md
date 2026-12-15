# Bun / TypeScript MRL 运行时

[MRL 1.0](mrl-1.0.md) 定义语言语义，[Factory Profile](factory-profile.md) 定义工厂的输入事实、约束和诊断。本文说明宿主调用方式、检查结果和资源预算。

## 运行时入口

`backend/mrl/index.ts` 导出以下接口。调用示例和命令参数见 [MRL 1.0 第 10 章](mrl-1.0.md)。

| 任务 | 实现 | 宿主用法 |
|---|---|---|
| 词法和解析 | `lexer.ts`、`parser.ts` | `tokenize`、`parseExpression` 接收表达式文本 |
| 类型与静态检查 | `types.ts`、`checker.ts` | `parseType` 解析类型，`checkExpression` 校验环境、期望类型、可选字段和宏，并收集警告与访问路径 |
| 编译与求值 | `evaluator.ts` | `compileExpr` 后按相同类型环境多次调用 `evaluate`。直接调用顶层 `evaluate` 时不经过静态检查 |
| 模板 | `template.ts` | `compileTemplate` 后调用 `render`。插值的静态类型须为字符串、数字、布尔或 dyn |
| 规则 | `rules.ts` | `buildRuleProgram` 装配模块，`RuleProgram.evaluate` 分层计算固定点，`RuleModel.rowsOf` 返回有序行副本 |
| 关系行过滤 | `query.ts` | `queryRelation` 将行字段绑定到根名字。同名字段覆盖外部环境，只保留谓词严格返回 true 的行 |

数值辅助函数由 `backend/mrl/numbers.ts` 单独提供。安全整数使用 `number`，超出安全精度的 int64 可用 `bigint`，数值恰好是整数的浮点数用 `IntegralFloat` 保留类型。CLI 用 `mrlJsonReplacer` 序列化这些值。直接经普通 JSON 解析或序列化可能丢失精度或数值身份。

## Registry 检查路径

`backend/mrl/factory/check.ts` 的 `checkRegistry` 接受目录或已加载 Registry。检查不会启动 Job，也不要求先创建工厂数据库。

1. `paths.ts` 定位规范目录，`registry.ts` 识别 Spec 与宪法文件，`yamlio.ts` 在 Bun YAML 解析前检查重复键。按文档序号处理多文档输入。布局错误或未通过 `schema.ts` 校验的文档不进入事实抽取。
2. `references.ts` 的 `ReferenceFactsBuilder` 抽取关系与定位信息，排除类型表达式无效的文档并重建事实。宿主诊断通过 `host_diag` 提交给内核。
3. 检查器静态导入 `spec/mrl/kernel/` 内的 `schema.mrl`、`refs.mrl`、`codes.mrl`、`types.mrl`、`stations.mrl`、`lines.mrl` 和 `host.mrl`。`resolve.ts` 为程序提供 `resolve`、`resolveVia` 的签名与实现。设置 `MRL_SPEC_DIR` 不会替换这些静态导入。
4. 宪法可用时与内核共同求值。缺失、无法装配或求值失败时报告 `E-CONSTITUTION`，保留内核诊断。内核自身异常继续向调用方传播。
5. `sites.ts` 根据第一轮关系检查嵌入表达式与模板。若产生新诊断，回填 `host_diag` 并再次求值。已编译位置存入 `compiledSites`，可序列化的位置描述存入 `expressionSites`。
6. 宿主读取 `diagnostics`、`stats`、`typeRelations` 和逐边的 `resolutions`。CLI 只投影根目录、通过标记、计数、统计与诊断。严格模式下警告影响退出码，不改变原始 `ok`。

## 从检查到执行

`backend/src/legacy/snapshot.ts` 保存通过校验的 Registry 版本和编译所需数据。业务系统可在 `metadata.kernel` 绑定 Registry 产线。同步适配器 `backend/src/business-kernel-bridge.ts` 的 `createBusinessKernelExecution` 在有按 Line 端口分组的输入时通过 `Runner` 与 `LineRunner` 启动执行，恢复时使用原运行标识。仅有快照绑定不足以证明工位已执行或产物已封存。

异步路径由 `backend/src/async-kernel.ts` 管理，`backend/tests/async-kernel.test.ts` 覆盖冻结版本的恢复、审批取消、运行与入站执行和封存文件读取。生产交付应核对运行终态、工位记录及实际文件授权。

## 资源计数与诊断

| 入口 | 计量和输出 |
|---|---|
| `lexer.ts`、`template.ts` | 表达式源最多 1,048,576 个 UTF-16 码元。每个插值去掉首尾空白后独立解析，求值预算也独立，默认 100,000 步。 |
| `rules.ts` | 规则文件整体不受表达式源长度限制。一次规则求值按规则体产出的绑定计步，默认 100,000 步，各层和固定点迭代共用。输入事实不计步，没有独立元组总量限制。 |
| `factory/yamlio.ts` | 解析前检查重复键。数字键可能转为字符串，读取器不单独拒绝此类键。 |
| `factory/references.ts`、`factory/registry.ts` | Registry 每次规则求值传入 1,000,000 步。单独报告的宪法错误在前，随后按 `diag` 关系的规范行序返回。宿主位置优先，其余诊断按完整主体查找登记位置，可能只有文档起始位置或缺少坐标。 |

步数预算无法限制整个文件、关系、模板输出或中间值的大小。宿主应限制输入与输出规模，保护敏感信息，禁止通过动态执行宿主代码或外部命令解释 MRL 表达式。

## 验证

```sh
bun test ./backend/mrl/
bun run factory registry check spec/examples/registry --strict --json
bun run verify:bun
```

`backend/mrl/checker.test.ts` 验证每个插值独立计步，`backend/mrl/rules.test.ts` 验证输入行与派生绑定的计数，`backend/mrl/factory.test.ts` 验证嵌套重复键的行列号。示例命令检查一套完整工厂配置。全量校验另执行 `spec/mrl/conformance/` 下的套件，其中 `expr/limits.yaml` 覆盖表达式预算和嵌套深度。
