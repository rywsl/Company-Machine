# 角色提示词与多语言资源

## 1. 目的与范围

MAO 将系统指令、角色契约、任务布局、按需技能、工具帮助和操作反馈保存在仓库的 `prompts/` 中，随代码一起构建和发布。同一角色及情景共用一份多语言定义。模型和推理强度由 Harness 配置决定，不参与提示词分支选择。

## 2. 依赖

- 实现：`backend/src/operator-machine-client.mjs#mcu`
- 实现：`backend/src/operator-perception.ts#perceptionTools`

- 实现：`backend/src/prompt-library.ts#PromptLibrary`
- 实现：`backend/src/prompt-library.ts#PromptRecord`
- 实现：`backend/src/prompt-library.ts#PromptManifest`
- 实现：`backend/src/prompt-library.ts#promptField`
- 实现：`backend/src/prompt-resources.ts#promptResources`
- 实现：`backend/src/prompt-catalog.ts#promptText`
- 实现：`backend/src/prompt-catalog.ts#promptLocale`
- 实现：`backend/src/foreman-resource-reply.ts#resourceTurnReply`
- 实现：`backend/src/foreman-resource-reply.ts#foremanNotice`
- 实现：`backend/src/prompt-composition.ts#foremanContract`
- 实现：`backend/src/prompt-composition.ts#operatorContract`
- 实现：`backend/src/prompt-composition.ts#composeForemanTask`
- 实现：`backend/src/prompt-composition.ts#composeOperatorTask`
- 实现：`backend/src/prompt-composition.ts#effectiveOperatorRequirements`
- 实现：`backend/src/platform-contract.ts#platformPromptFiles`
- 实现：`backend/src/platform-settings.ts#validatePlatformSettingsPatch`
- 实现：`backend/src/legacy/change-review.ts#ChangeSetReviewer`
- 实现：`backend/src/archive-review.ts#runArchiveReviewHarness`
- 实现：`backend/src/business-graph-harness-shadow.ts#runBusinessGraphHarnessShadow`
- 实现：`tools/prompt-index.ts#syncPromptFiles`
- 实现：`tools/prompt-audit.ts#auditPrompts`
- 实现：`tools/prompt.ts#main`

## 3. 接口

`capability.browser` 说明受信宿主可开放的 [MCU 感知、执行和对账操作](perception-runtime.md)。运行时仍按当前任务的 `mcu.operations` 目录和来源授权确定可用范围。自动等待先看任务中的 `mcu.waitForWake`。提示文本不能授予设备访问、输入或像素读取权限。桌面纠正使用 `mcu.correct`，须有当前租约的标注权限与新鲜依据，完成后重新观察。

从 [角色清单](../../prompts/manifest.yaml) 查找角色、可用事实、契约顺序及任务模板。查询单条文案时，`promptText` 继续接受已有的提示键和参数。`PromptLibrary.select` 返回本轮匹配的提示 ID，`contract` 按顺序生成契约，`render` 按 ID、语言和参数生成一条指令。同步、异步协调器共用这些入口。

在仓库根目录执行 `bun run prompt:index` 更新静态导入索引和技能文件。加 `--check` 时只比较文件。`bun run prompt:audit` 检查目录和依赖，输出条目数、错误与警告。`prompt:inspect` 按角色或 ID 展示多语言定义，`prompt:dependencies` 追踪引用及受影响情景，`prompt:render` 展示情景各步骤的契约、任务和挂载提示标识。

`bun run eval:prompt` 默认只预检情景、渲染并输出计划。显式添加 `--live` 才会通过真实 ACP Harness 观察基线模型。模型配置与生成指令分离。具体参数与安全边界见[提示词评测指南](../../docs/zh-CN/prompt-evaluation.md)。

## 4. 数据格式

| YAML 字段 | 审计时核对的内容 |
| --- | --- |
| `id`、`version`、`metadata` | 稳定标识、正整数版本、名称、分类和 `foreman`、`operator` 或 `shared` 角色 |
| `description` | `scenario` 描述使用情景，`purpose` 说明用途，`expected_effect` 说明预期结果 |
| `behavior` | `expected` 列出期望动作，`prohibited` 列出应避免的动作 |
| `activation.all` | 全部条件都须满足，每条按 `field` 读取事实，用 `equals` 比较值或用 `exists` 判断是否有值 |
| `dependencies` | `prompts`、`skills`、`capabilities`、`context` 分别列出关联模板、技能、能力和输入字段。`code` 的每项注明 `path`、`symbol` 和 `purpose` |
| `content` | 每份模板都必须包含清单中全部九种语言的非空正文。各语言使用相同的变量和片段引用，说明与行为元数据只供审计 |

## 5. 行为

项目生产工位采用平台为该次执行选择的 Operator 修订。仅当其 `configuration.requirements` 为非空字符串时，才以该完整要求替代初建文本。同步和异步的 Harness 任务与脚本项目输入均遵循该规则。原项目需求保留在项目记录。业务输入、网页内容和 Machine 修订不能替换工位要求。开发工位保留原任务说明。该选择不变更授权、冻结契约或验收。

1. 界面语言和提示词语言独立设置，默认均为简体中文。当前轮次选择一种提示词语言，并用于[厂长](foreman.md)或 [Operator](operator.md) 的契约、任务、[平台文件](platform-contract.md)和 [Harness](runtimes.md) 共享前缀。操作名、请求字段及错误码保留原协议拼写。
   两项设置都接受 `zh-CN`、`en-US`、`ja-JP`、`ko-KR`、`fr-FR`、`de-DE`、`es-ES`、`pt-BR` 和 `ru-RU`。角色职责、提问、任务说明、技术契约、操作反馈和挂载技能按本轮语言渲染，嵌套片段沿用同一语言。正文缺失或为空时渲染报错。用户输入、代码及指定输出格式保持原样。
   同步和异步 Foreman 依据本轮提示词语言生成平台回复，包括资源等待、登录确认、重试、重建和业务验收进度。轮次执行期间修改语言只影响后续轮次。新运行结束后仍须有验收凭据才能报告通过。
2. 按角色清单的 `when` 及模板的 `activation.all` 筛选契约。列表条件表示任选其一，比较保留类型。要嵌入 `{{>foreman.project-system}}`，父模板必须声明对 `foreman.project-system` 的依赖。片段条件从本次渲染参数读取。普通变量 `{{field}}` 只替换一次，消息、历史和项目资料里的同形文本原样保留。
3. 运行时从静态导入的 YAML 生成角色文件。外部 `skills/mao-foreman/SKILL.md`、`skills/mao-factory/SKILL.md`、`skills/mao-operator/SKILL.md` 均从各自的九语源生成英文入口。修改源文件后同步索引和镜像，部署时使用同一版本。
4. 静态审计核对代码声明、工具注册、技能、角色条件、上下文字段和模板依赖。声明某个工具不会授予调用权限，邮箱仍按本轮实际授权检查操作。
5. [目标规划](autonomy.md)、归档审查、Registry 工位及变更复核、[影子验证](corrections.md)和 Harness 连通性检查也从 YAML 读取对应指令。每个入口继续使用自己的输入、授权、回执格式和成功条件。
6. 按需评测按角色、情景、语言、等级或提示词筛选。工具操作使用合成邮箱及预设回执。脚本题还在禁网容器中核实程序行为，跨角色题以实际成功操作和回执进行交接。比较某次提交时只读取其提示词 YAML，两组使用当前执行器、场景与断言。报告分别记录符合预期、违反断言和环境不可用的样本。
   `--all-locales` 覆盖九种提示词语言。情景仍须提供中英文输入，可以增补其他语言。缺少所选语言的情景输入时使用英文样本，角色指令保持所选语言。模拟邮箱以同一条输入核对站点范围。

7. Operator 在 `choose` 分支先区分只读咨询、当前状态核查和实际操作。已确认的 `questionAnswers` 直接用于本次工作。具名登录绑定应保留登录页路径和原始名称，目标来源不匹配时不探测该会话。浏览器回执 `available` 表示已有可用会话，`waiting_human` 表示交回平台等待授权。托管程序接受启动或恢复、阻塞信号获受理时，评测与生产均按平台交接规则结束会话。
8. 评测报告保留角色基线与 ACP 确认结果、模板版本摘要、工具调用和失败判据。环境不可用、临时文件清理告警、行为失败独立记录。按需运行的真实评测不作为构建、代码推送或业务交付的门槛。
9. 九种语言的通用指引共用 `shared.work-contract`。厂长从 `foreman.unit-contract` 了解如何按业务建立工位。先读当前业务架构、指定生产工位的有效要求、技能和回执。将目标、判断规则、例外、停止条件和验收写入对应业务契约与工位要求。历史任务按当次冻结设计诊断。只在契约允许时由业务 Machine 随产物声明 `$preview` 展示字段。业务名称、物料字段和页面内容不会选择平台指令。计划模式只制定方案，研究权限不授予业务写入，结果通知不追加执行指令。
10. 生产 Operator 通过 `productionTask.runOrigin` 区分独立任务与重放，按 `contract/machines.md` 核对本次证据与生效中的限制。仅在授权允许且访问风险未明时核验一次。普通登录缺失走原授权流程，真实限制立即停。按需用 `machine.mjs` 的 `createBrowseReview` 多选候选、复核重复内容并保存断点，默认不设数量上限。生产 Operator 核对固定版本的适用范围、输入、权限和执行分工，将确定性步骤沉淀为私有程序与技能。主 Machine 修订需经过授权开发、隔离试用和审批。选择记录不能替代交付回执，冻结的执行分工继续生效。

业务需登录检查时，厂长按项目和绑定在 `browser.authorization.list` 查找已授权的目标，获准后用 `browser.authorization.health` 维护业务提供的条件。普通后台检查不调用模型。授权目录查询、访问尝试、同源可达和业务条件命中须分别判断。历史警告、缺失字段或未命中不足以证明账号退出。明确限制依然生效。

## 6. 错误

重复 ID、未知模板、缺少选中语言的正文、未声明的片段、循环展开及缺少必需变量会导致加载或渲染失败。静态审计也会报告失效的代码绑定、过期索引和不一致的技能文件。未发现静态入口的条目单列为警告，需检查是否仍有兼容调用。

## 7. 验收测试

- 验收：`backend/tests/operator-perception.test.ts#Operator MCU contracts explain lease and execution boundaries in every locale`

- 验收：`backend/tests/prompt-catalog.test.ts#technical templates require the requested language and preserve legacy output formats`
- 验收：`backend/tests/prompt-catalog.test.ts#native role, context and parameter prompts preserve references, mailbox paths and opaque values`
- 验收：`backend/tests/prompt-catalog.test.ts#native feedback and diagnostics preserve protocol fields, literal escapes and structured examples`

- 验收：`backend/tests/foreman-skill.test.ts#only explicit Operator revisions replace initial project instructions for a production dispatch`

- 验收：`backend/tests/prompt-catalog.test.ts#defaults both locales to Simplified Chinese`
- 验收：`backend/tests/prompt-catalog.test.ts#validates independent UI and prompt locales`
- 验收：`backend/tests/prompt-catalog.test.ts#all nine prompt locales preserve role protocols, native replies and shared technical help`
- 验收：`backend/tests/operator-handoff.test.ts#resource replies distinguish pause, queue, changed Machine, and verified replacement`
- 验收：`backend/tests/operator-handoff.test.ts#resource replies keep the selected prompt language across a mid-turn settings change`
- 验收：`backend/tests/prompt-catalog.test.ts#renders equivalent Foreman and Operator prompts in English`
- 验收：`backend/tests/prompt-catalog.test.ts#project context and source preparation honor the YAML activation facts in both languages`
- 验收：`backend/tests/prompt-catalog.test.ts#keeps history boundaries and interpolated messages opaque in the localized catalog`
- 验收：`backend/tests/prompt-catalog.test.ts#keeps role contracts short and leaves native Harness capabilities open`
- 验收：`backend/tests/foreman-skill.test.ts#mounted MAO role files match the evaluation context in all nine prompt locales`
- 验收：`backend/tests/foreman-skill.test.ts#unit contracts reach Foreman design and Operator execution in both locales without expanding read-only authority`
- 验收：`backend/tests/foreman-skill.test.ts#site analysis preserves Operator choice over discussions, counterevidence and private automation`
- 验收：`backend/tests/archive-review.test.ts#archive review settings dispatch to the selected official Operator transport`
- 验收：`backend/tests/business-graph-harness-shadow.test.ts#offline Harness shadow uses the declared production binding and compares actual records`

## 8. 错误示范与正确示范

把项目名中的 `{{>foreman.identity}}` 当成模板会改变消息边界。正确做法是只展开受信模板里的引用，保留项目名原文。只有协调器提供了非空的 `systemId`，项目上下文才追加业务系统标识。

## 9. 风险与注意事项

静态检查和渲染测试能识别结构与传参问题，无法证明某个模型会遵守指令。真实模型的理解和操作表现由独立的按需评测观察，不接入业务验收或发布门槛。历史输入、诊断文本和第三方回执保持原有语言，继续受各自的脱敏和授权规则约束。
