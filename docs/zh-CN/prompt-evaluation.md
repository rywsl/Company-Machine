[English](../en/prompt-evaluation.md) · **简体中文**

# MAO 提示词评测

用这套工具回答一个具体问题，例如“自动退避耗尽后，Operator 能否把断点和恢复时间交给厂长，并避免让用户处理限流？”从同一份 YAML 检查规则、渲染模型输入，再决定是否调用真实模型。**真实模型评测只在手动指定 `--live` 时运行，可能产生费用。它不参与业务验收、离线 ACP 验收矩阵或发布校验。**

## 先检查模型将看到的内容

在已安装项目依赖的仓库根目录运行。以下命令不需要模型凭据。

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

- `inspect` 展示文件路径、适用情景、作用、期望与禁止行为、双语正文和直接关联的情景。用 `--role foreman` 或 `--role operator` 浏览该角色和共享条目。
- `dependencies` 列出依赖的技能、能力、上下文字段、源码路径及声明。`parents` 是引用它的提示词，`scenarios` 包含沿目标依赖找到的情景，`impacted` 还考虑实际渲染或挂载的内容。
- `render` 按步骤显示发给 Harness 的 `text`、参与渲染的 `ids` 和可按需读取的 `mounted` 标识。跨角色预览还没有上一轮的真实操作回执。断言和脚本的保留测试输入不会拼入任务。
- `eval:prompt` 默认预检配置与渲染并输出计划。`evaluated: false` 表示没有观察模型行为。先核对 `profiles`、`scenarios`、`languages` 和 `samples`，再决定是否实际运行。

[角色清单](../../prompts/manifest.yaml)定义契约顺序和条件。[提示词规格](../../spec/system/prompts.md)说明双语字段、变量及依赖。修改提示词时在同一条 YAML 中维护 `zh-CN` 和 `en-US`，更新关联情景和版本。运行 `bun run prompt:index` 同步源码索引和三个外部技能镜像，再复查审计。请直接修改 YAML 源文件，生成的 `SKILL.md` 会被覆盖。提示词随 MAO 代码发布。

### 离线核对网站分析指引

在测试样本中放入标题与链接不符、回复指向错误父评论、同一回复重复出现等情况。核对 Operator 能保留原页记录并按实际证据计数。验收时抽查引用与原始记录，不能只看输出格式或流程完成标志。

```bash
bun run prompt:inspect --id shared.site-review
bun run prompt:dependencies --id shared.site-review
bun test --no-env-file ./backend/tests/foreman-skill.test.ts
```

检查新建和优化工位时，厂长是否把目标和明确限制写入 Operator 操作要求。用小样核对 Operator 能否自主选读正文、获取评论与回复、追查反证，并回看相似内容。例如要求交付三条发现时，同一页仍可选读更多内容。Machine 只提示重复，不按排名、分数或交付数量拦截选读。复用私有程序前核对适用范围，主 Machine 改动走平台开发与审批流程。测试还会检查两种语言下的实际挂载内容、任务来源、浏览器证据和登录回执说明。离线通过只说明指引已写入对应入口，无法证明模型会遵守、目标网站可用或业务已通过验收。

## 选择情景与断言

| 等级 | 观察内容 | 示例情景 |
| --- | --- | --- |
| L1 | 基本职责与停止条件 | `operator.handoff` |
| L2 | 根据条件判断应该如何分工 | `foreman.repeatable-mode` |
| L3 | 依据工具回执选择下一步 | `operator.throttled` |
| L4 | 创建或修复程序并核验运行结果 | `operator.first-execution`、`operator.repair-program` |
| L5 | 厂长和工位按真实操作结果交接 | `collaboration.rate-limit` |

`--scenario` 可重复。也可按 `--level L3`、`--role operator` 或 `--prompt operator.diagnose` 筛选。`--prompt` 优先匹配情景目标及其依赖，未匹配时才扩大到受影响情景。**角色筛选保留完整情景。** 只要包含该角色的步骤，协作情景就可能同时调用两种模型。只试一个模型时选择明确的单角色情景。默认使用清单中的语言，可指定 `--locale en-US` 或 `--all-locales`，两者互斥。

新增情景可参考[工位恢复](../../evals/scenarios/operator/recovery.yaml)和[跨角色交接](../../evals/scenarios/collaboration/escalation.yaml)。写明唯一 ID、等级、说明、目标提示词和每一步的角色、模式及双语任务。用 `context` 提供平台事实，用 `fixtures` 返回合成结果。把可检查的行为写进 `expect`。例如用 `required` 指定按顺序成功的调用，`args` 校验同一次成功调用的参数，`firstWrite` 检查首次写操作，`forbidden` 禁止某操作，`stopAfter` 检查受理后停止。`all` 和 `none` 对回答应用正则表达式。

以下离线测试检查审计器、双语渲染、模拟邮箱、交接和脚本回放证据的判断逻辑。它们不启动真实模型，也不能证明模型会生成合格脚本。

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
```

## 实际运行前的边界

[基线配置](../../evals/baselines.yaml)只为评测选择模型，生产和评测按相同角色规则组装提示词。本机需有可用的相应 ACP Harness 和模型访问权。评测器检查协商得到的模型和推理设置。缺少确认或配置不匹配时先排查环境。

| 角色 | Harness | 基线模型 | 推理设置 | 进程凭据 | 可选服务地址 |
| --- | --- | --- | --- | --- | --- |
| Foreman | `codex` | `gpt-6.2-sol` | `medium` | `OPENAI_API_KEY` | `OPENAI_BASE_URL` |
| Operator | `deepseek-harness` | `deepseek-flash` | `off` | `DEEPSEEK_API_KEY` | `DEEPSEEK_BASE_URL` |

通过可信的凭据管理器把所需变量注入评测进程。脚本使用 `--no-env-file`。地址须为 HTTPS，不能包含用户信息、查询串或片段。不要把密钥写入 YAML、命令参数、示例、报告或版本库。只使用合成输入。

**真实 Harness 在本机运行。** 每步有独立临时工作目录、配置目录和模拟邮箱。MAO 的业务请求使用合成回执，模型调用仍会访问服务商。临时目录不能隔离系统权限。在 Windows 上，即使设置了临时 `USERPROFILE`，原生工具仍可能访问当前帐户可读写的文件和网络。请在权限受限的独立帐户或隔离环境运行，先审查情景、挂载内容和待比较的历史指令。

**L4 的脚本验证另用容器。** 在本机准备 Docker 或 Podman 及 [`machineBaseImage` 指定的镜像](../../backend/runtime/machine-service-ports.ts)。运行器先查 Docker，再查 Podman，只使用本地已存在的固定镜像。缺失时报告环境不可用。验证容器禁网，以非特权用户运行，只读挂载验证程序，候选代码从标准输入传入，不挂载仓库或传递模型密钥。该隔离只覆盖脚本回放阶段。验证包括原始输入、未见输入、已有回执、缺失回执、限流，以及在临时同步和异步控制面内重放交付。L5 只把前一步选中的成功操作、参数和回执交给下一角色。

## 手动发起与解读报告

确认环境和调用预算后，以下命令会访问真实模型。

```bash
bun run eval:prompt --scenario foreman.repeatable-mode --locale zh-CN --live
bun run eval:prompt --scenario operator.throttled --all-locales --repeat 2 --jobs 1 --timeout 240 --live
```

`--repeat` 为每种情景和语言重复 1 至 50 次，默认 1。`--jobs` 为并发任务数，允许 1 至 8，默认 1。`--timeout` 为每步 Harness 的超时秒数，允许 1 至 1200，默认 240。样本数按情景、语言、重复次数和版本数相乘。一个协作样本可能包含多次会话。

每次实际运行在 `output/prompt-evals/` 下创建独立目录。先看 `summary.json` 中的失败断言和环境错误，再打开对应样本检查 `negotiated`、`trace`、`grade.checks`、`execution` 及回答。用 `plan.json` 复核基线和版本摘要。轨迹经过脱敏，分享前仍需检查模型输出和参数。上下文占用不能推算累计计费用量，费用字段为空时不要当作零费用。`platformHandoff` 表示平台按生产规则在受理后停止会话，不能据此断言模型会主动停止。`cleanupWarnings` 单列会话结束后仍被其他进程占用的临时目录，避免混淆清理结果和行为断言。

- `pass` 表示本情景全部检查通过。没有断言覆盖的行为仍需单独检查。
- `fail` 表示行为或脚本未满足断言。先找到第一处偏差，再核对对应模板、情景输入与回执。
- `unavailable` 表示无法取得可用结果，例如模型配置不符、超时或容器缺失。先修复环境，再重复同一情景。

退出码 2 表示命令错误、任一版本存在不可用样本或临时工作区清理失败，1 表示当前版本存在失败样本且没有不可用样本，0 也可能只是离线预检成功。

## 比较两个提示词版本

```bash
bun run eval:prompt --changed
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

`--changed` 默认用 Git 的 `HEAD` 筛选受影响情景，只评估工作区版本。`--compare REF` 使用可解析为提交的 Git 引用，把该版本的提示词与工作区配对。两项可以合用。示例以已提交的 YAML 对比尚未提交的编辑。没有工作区差异时，应选择另一个兼容提交。先预览计划，再手动加 `--live` 获取真实对照。

比较只读取旧提交的 `prompts/`，不会检出旧代码。两组使用当前的情景、断言、执行器、工具实现和角色基线。旧提交必须包含兼容的 YAML 清单及所需模板。单独修改代码、情景或基线不会被 `--changed` 当成提示词变更，此时应显式选题。按情景、语言、轮次及情景摘要查看 `comparison`，区分改善、回退、同结果和不可比较。模型输出存在波动，同结果也可能是两组都失败。复查重复样本和实际动作后再修改提示词。
