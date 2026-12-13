# 厂长操作面（foreman.md）

> 规范性文档，M3。模块：`mao.foreman`（唤醒票、只读查询、ChangeSet 提交、跨 runtime 复核、转换需求、维护产线自举）。
> 依据：架构文档 9.5、11.1、11.5、11.8–11.10、12.2。
> 跨组件约定见 `README.md`。指针与流水线见 `governance.md`。审计发现见 `reconciler.md`。
> 控制面不调用任何 LLM API（D10）。厂长是仓库外的现成 CLI，通过本文件的命令或 stdio JSON-RPC 进来。
> 唤醒信号新增 `approval`、`inbox`、`monitor`，见 `delegation.md`、`inbox.md`、`capabilities.md`（M11）。
> **M12/M13 增补**：`instance` 唤醒票见 `instances.md` 5.5（M12）；`WakeQueue.next(signals=, exclude=)` 见 `agents.md` 5.8（M13）。冲突时以新规范为准。

## 当前业务基座补充
### 生产单元的最小人工与演进原则

生产单元以物料和产物的价值边界划分，而不是以 Operator 数量划分。凡生成物在目标系统环境下具有归档、阶段、复用或分叉价值，尤其是沿相同后续分支再次运行可能得到不同结果的生成物，都必须登记为产物并形成单元边界，不能藏在系统内部循环。只有没有独立物料/产物、没有独立重试价值、没有独立实现替换价值的紧耦合微步骤，才允许留在 Machine 内。

厂长为每个价值边界选择最少的执行人工：先复用已有 script/program，再实现能完成相同任务的最小 script/program；只有尚未能程序化的推理、外部交互或不确定例外才使用 AI agent。不得为了编排、审批或弥补契约不清而增加 agent，也不得为了减少 agent 而合并价值边界。AI Operator 是启动期或例外处理的可替换员工，不是业务系统的架构依赖；使用 agent 时必须声明 `replacementMode=script|program`，并稳定输入、输出、验收和血缘契约。

第一次成功运行就是可用业务，不得把已可运行的业务称为“搭建框架”或“MVP”。后续演进由厂长巡检或用户明确提出需求触发，优先替换单元实现、修复契约或增加有价值的产物边界，而不是重新搭建一套等待展示的骨架。

同步与异步 Bun 后端将用户对话、Operator 信号和到期复查交给配置的官方 Harness。厂长是本工厂最高运营管理员，负责业务系统、工位和已登记的平台与宿主资源。在执行轮中，厂长依据当次运行证据使用已授权的管理操作，自行诊断和修复，并以业务结果验证恢复。普通对话、系统唤醒和恢复的会话使用同一职责约定。计划轮和结果通知遵守各自的只读权限。

工具拒绝操作时，厂长读取具体回执、核对允许的操作和参数，并修正可在本厂解决的问题。确实需要真人提供材料、完成登录或行使保留的签批权时，厂长说明所需事项、办理入口及恢复条件，继续负责后续验证。登记等待仅安排厂长复查，报告已通知或已交付须有实际接收回执。修宪由真人发起并签批。

厂长在日常工作中可以通过邮箱 `foreman.experience.list` 查询本轮范围内已验证的方法，可指定 `key` 查询单条。执行轮通过 `foreman.experience.save` 用 `key`、`appliesWhen` 和 `guidance` 保存可复用的方法。工厂、业务系统和项目各自保存经验，当前轮次范围由服务端确定。保存及更新要求有效的领取凭据，经验应省略凭据、私密业务值和宿主路径。计划轮可以读取经验。经验写入只产生自身的操作回执，故障状态和巡检时间由原有业务及计划任务流程决定。Operator 在普通工位执行期间通过 `operator.skill.save` 主动沉淀和复用方法及 Bun 工具。

厂长负责 Machine 与 Operator 的 revision、重试、热补丁和重启，风险动作记录审计事件。业务系统由多个生产单元构成。每个生产单元绑定一个主要 Operator 和一个主要 Machine；Machine 内部可以组合多个工具，但不得把多阶段业务整体压入一个 Machine/Operator。凡能独立拥有输入、输出、阶段价值、失败重试或实现替换边界的步骤，都必须成为生产单元。编排、调度和人工闸门属于系统级控制能力，除非本身产生可归档产物。

生产单元的第一划分依据是物料和产物的价值边界，而不是 Operator 数量。生成物只要在目标系统环境下具有归档、阶段、复用或分叉价值（包括沿相同后续分支也可能得到不同结果），就必须登记为产物并形成单元边界，不能只在系统内部循环。每个单元都必须暴露机器可读的输入、输出、验收和血缘契约，使当前 AI Operator 可以被 script 或 program 替换。优先使用已有程序或脚本；AI agent 只是可替换的执行员工，用于启动期跑通流程或处理尚未确定的例外，不得成为系统不可替代的架构依赖。第一次成功运行即是可用业务，厂长不得把已能运行的业务描述为“搭建框架”或“MVP”；后续由厂长巡检或用户明确提出需求后逐单元演进。

厂长可以直接执行 `business permission-grant` CLI 或等价的 `business.permission.grant` mailbox 操作确认 Operator 权限请求。授权事务同时创建并激活 Operator revision、应用 `queued`、`running` 或 `future` control、记录 grant digest，并恢复关联的 `waiting-foreman-action` UnitRun。

当 Operator 的容器因受限模型出口缺少运行时或中继镜像而无法启动时，控制面代表该工位向厂长登记 `permission_request`。原工位保留运行 ID 和输入并等待处理。厂长可以通过 `business.run.show` 读出申请的权限、原因、目标工位和信号 ID，依据工厂策略审核。批准就提交与该请求匹配的授权，平台记录授权回执并恢复原工位。运行中普通工具或模型报错继续保留各自的故障原因。

引用具体工位或运行询问等待原因时，Foreman 从该范围的 UnitRun、信号、ActionRequest 和处理回执读取事实。普通邮箱的 `business.run.show` 接受 systemId 和 runId。需要修复时，`business.action.retry` 以 systemId、runId、unitRunId、actionId 重新派发仍然关联该等待的原处理轮次，保留此前失败回执和重试事件。厂长读回原运行状态后报告处理结果。项目源码等待以当前可供 Machine 使用的源码为验收依据。

厂长可以将工厂画布上两张获准管理的生产单元卡片串联。通过邮箱 `factory.links` 查询卡片和连线，向 `factory.link.connect` 传入上游 `sourceSystemId` 和下游 `targetSystemId`，通过 `factory.link.disconnect` 断开。重复连接同一对卡片只产生一条边。自连和形成环的连接会被拒绝。本机 CLI 提供对应的 `factory business links`、`link SOURCE_SYSTEM TARGET_SYSTEM` 和 `unlink SOURCE_SYSTEM TARGET_SYSTEM`。

### Foreman 主提示与按需技能

官方 Harness 的默认系统提示词、原生工具、MCP、终端、浏览器、图片和子代理能力保持在会话中。MAO 主提示只补充本轮业务范围、授权、回执和一个稳定的 Foreman 技能索引，不把所有工具协议拼入每轮动态消息。

有 `MAO_FOREMAN_MAILBOX` 时，平台同时设置 `MAO_PLATFORM_CONTRACT_ROOT`。Foreman 先读取 `$MAO_PLATFORM_CONTRACT_ROOT/contract/foreman/index.md`，只在需要时读取 `mailbox.md`、`diagnostics.md`、`research.md` 或 `business.md`。平台通过 `foreman-mailbox.mjs` 提供原子请求和回执读取，避免模型自行拼接 Shell 或 Python 邮箱协议。

邮箱请求的 JSON 字段固定为 `id`、`op` 和对象类型的 `args`。请求文件名和 `id` 使用同一个 `r-` 标识。回执固定包含 `id`、`ok`、`result` 和 `error`。模型必须读取同一请求的回执后继续，响应超时不能推断业务成功。能力未知时先读取 `management.capabilities` 或 `management.help` 的回执。

### 官方 Harness 原生能力透传

Foreman 使用当前官方 Harness 会话实际声明的原生工具。Claude Code、Codex、DeepSeek Harness、Pi、Qwen Code、Kimi Code、ZCode 和 Antigravity CLI 的 ACP 工具调用、图片、资源、MCP、subagent、终端和扩展事件均沿用各自协议。具体能力取决于 Harness 版本、模型、端点和会话配置。

官方 Harness 默认系统提示词、原生工具说明和会话能力始终保留。MAO 的 Foreman 和 Operator 上下文只补充当前业务范围、授权和回执要求，保持短提示结构，避免覆盖 Harness 的原生行为。

ACP 初始化按 adapter 声明协商客户端能力。没有 MAO Worker MCP 时通常不发送空的 `mcpServers` 覆盖，Harness 自己的 MCP、插件、技能和配置继续生效。Codex ACP protocol v1 的 `session/new`、`session/load` 和 `session/resume` 仍发送空数组以满足其请求 schema。需要 MAO Worker MCP 时只追加该服务。未知工具和未来事件保留为原始事件，并经过现有敏感信息脱敏和大小限制。

Codex 的 browser、computer、web search、image、MCP 和 subagent 能力直接由 Codex 提供。Qwen Code 的 Computer Use 和 Browser Use 通过其原生 MCP 能力提供。其他 Harness 以当前会话实际声明为准。`research.browser.*` 复用 MAO 浏览器工作台的 Chrome 实例和选定账号 profile，研究会话只持有自己的标签页租约。

邮箱 `business.run` 和本机 `factory business run` 均可指定模式。`debug` 调试当前生产单元内的工位。`start` 从当前生产单元启动并冻结本轮可达的工厂连线，要求发起者具有下游的启动权限。每个成功完成的上游运行按每条出边派发一次，新运行继续执行自己的内部工位。多条上游分支汇入同一卡片时，每个成功的上游分别触发一次。服务恢复时继续处理待派发记录。历史运行和省略模式的旧调用沿用单卡行为。

厂长可用只读邮箱操作 `business.run.parameters` 按 `systemId` 查询当前生产单元声明的运行表单，结果的 `parameters` 列出字段名、类型、必填项、约束和选项。`business.run` 使用 `parameters` 对象提交表单值，使用 `inputs` 字符串数组传入物料引用。表单与 Web 启动使用相同校验，邮箱回传 `BUSINESS_RUN_PARAMETERS_INVALID` 和已知的 `error.detail.field`。把表单对象误放在 `inputs` 时返回 `BUSINESS_RUN_INPUTS_INVALID`。权限失败与无效的验证关联有各自的错误码。

---

### Foreman 对话的原生计划模式

Foreman 输入框的模式按钮显示服务端保存的当前模式，初始为「执行模式」。点击切换到「计划模式」，再次点击切回「执行模式」。人工对话入队时记录该轮模式，后续切换仅影响新消息。后台信号按原先的处理方式派发。新建或恢复 ACP 会话后，客户端依据会话公布的选项进入计划模式或恢复先前的普通模式，再提交本轮消息。请求计划模式且适配器无法确认时，该轮报告原因并停止。

选用官方 Codex CLI 的受信容器可通过业务邮箱读取上下文并提交 Markdown 方案。计划轮挂载只读业务工作区，邮箱按该轮权限拒绝写请求。批准当前方案版本后，新执行轮恢复原 Codex 会话，并由本轮业务权限控制邮箱写操作。恢复时需要 CLI 报告与请求一致的会话 ID。

计划轮次可以读取工厂状态。业务写操作由手动执行开启。客户端从适配器的提案正文、原生审核请求或计划标记生成卡片，保存 Markdown 正文、步骤、版本和来源轮次。用户可继续发送修改意见。点击「执行计划」会关闭全局开关，并按选定版本答复仍在等待的原生审核，或在相同业务范围排入包含完整计划的一轮普通对话。重复请求同一版本只启动一次，过期版本返回冲突。

- `PATCH /api/v1/foreman/plan-mode` 接受布尔字段 `enabled`。
- `GET /api/v1/foreman/inbox/{id}/plan` 读取当前可访问轮次的计划。
- ACP 撤回当前提案时，服务端保存递增的撤回版本，清除正文、步骤和审核请求，工作台移除计划卡片。撤回版本和被撤回版本的执行请求均返回 409。同轮再次提出计划时使用新的版本。已原子确认执行的计划保留执行记录。
- `POST /api/v1/foreman/inbox/{id}/plan/execute` 接受整数 `version`。引导数据和事件流同步计划卡片及模式开关。

## 1. 目的与范围

**做什么（M3）**

- 把需要人判断的信号写成唤醒票。外部进程轮询票，自己启动 agent CLI。控制面不启动模型，也不打开模型厂商的 URL。
- 操作面：只读查询，以及 ChangeSet 的提议、查询、撤回。不能合入，不能移动指针，不能改宪法。
- 跨 runtime 复核的**记录**。复核意见由另一个外部 CLI 提交。控制面只检查 runtime 是否不同、条数是否够，不阅读自然语言。
- ConversionRequest 的合并、状态与解决。
- 维护产线自举：`registry-sink` 只能提议，不能合入。自举命令只检查，不替人写 Spec。

**不做什么**

| 不做 | 归属 |
|---|---|
| 风险等级的计算、影子运行、金丝雀、回滚指针 | `governance.md` |
| 不变量扫描与镜像恢复 | `reconciler.md` |
| 在控制面进程里实现 agent 循环、MCP 里的模型客户端、或“帮厂长改宪法” | 禁止 |
| 取消 run、重试 job、隔离 Bean、代批审批 | 架构 11.5 有这些 L2 工具。本里程碑的操作面不暴露它们（`milestones.md` 只要求只读查询与 ChangeSet 提交） |
| 读取或返回密钥值 | 禁止（D13） |

---

## 2. 依赖

| 依赖 | 用到的接口 |
|---|---|
| `ChangePipeline`、`EpochStore` | `propose`、`withdraw`、`get`、`add_review`、`approvals`；`pointers`、`materialize` |
| `Reconciler` | `findings`、`holds` |
| `Warehouse` | `get`、`lineage`、`list` |
| `Snapshot` | `doc`、`spec`、`result.resolutions` |
| `mao.base` | `Clock`、`IdSource`、`canonical_json` |
| `mao.db` | 迁移 `023_foreman.sql` |

不新增第三方依赖（D2）。JSON-RPC 用标准库 `json`，在 stdio 上逐行收发。不引入 MCP SDK。

---

## 3. 接口

### 3.1 唤醒

```python
@dataclass(frozen=True)
class Wake:
    id: str                      # "wk-0001"
    signal: str                  # conversion | drift | invariant | review | dead-letter | other
    subject: str
    payload: dict[str, Any]      # 只有 id 与错误码，没有密钥、没有 transcript 全文
    status: str                  # open | taken | done
    at: str

class WakeQueue:
    def __init__(self, ctx: Context) -> None
    def file(self, signal: str, subject: str, payload: Mapping[str, Any]) -> Wake
        # 相同 (signal, subject) 已有 open 票时返回原票，不新开。
    def next(self, *, by: str) -> Wake | None
        # 取最早的 open 票，标 taken。没有则 None。
    def done(self, wake_id: str, *, by: str) -> Wake
    def list(self, *, status: str | None = None) -> list[Wake]
```

`file` 不创建子进程，不写 HTTP 请求。调用方（治理、调和器）只负责写票。

### 3.2 只读查询

```python
class ForemanQuery:
    def __init__(self, ctx: Context, epochs: "EpochStore") -> None
    def registry_get(self, key: str) -> dict[str, Any]
    def registry_list(self, kind: str) -> list[str]
    def registry_diff(self, base: str, commit: str, *, timeout_s: float) -> dict[str, Any]
        # {files: [...], stat: "..."}。stat 来自 git diff --stat。超时由调用方传入。
    def epoch_list(self) -> list[dict[str, Any]]
    def epoch_show(self, commit: str | None = None) -> dict[str, Any]
    def bean_get(self, bean_id: str) -> dict[str, Any]
    def bean_lineage(self, bean_id: str, direction: str) -> dict[str, Any]
    def job_get(self, job_id: str) -> dict[str, Any]
    def job_transcript(self, job_id: str) -> str
        # 返回文本前先按 5.2 节打码。
    def dlq_list(self) -> list[dict[str, Any]]          # state == DEAD 的 job
    def drift_list(self) -> list[dict[str, Any]]
    def invariant_report(self) -> list[dict[str, Any]]
    def metrics_query(self, station: str, metric: str) -> dict[str, Any]
        # 只返回 governance.md 5.6 认识的三个指标名。其他 → QUERY_DENIED。
    def approval_list(self) -> list[dict[str, Any]]     # 只读，不含决定动作
```

每个返回值在送出前过 `redact`（5.2）。打码后仍像密钥 → 抛 `SECRET_LEAK`，调用方把整段响应换成错误，不返回半截原文。

### 3.3 ChangeSet 与复核

```python
class ForemanSubmit:
    def __init__(self, ctx: Context, pipeline: "ChangePipeline") -> None
    def propose(self, document: Mapping[str, Any], commit: str, *, by: str,
                timeout_s: float) -> "ChangeSet"
        # 转给 pipeline.propose。不调用 advance，不合入。
    def status(self, changeset_id: str) -> "ChangeSet"
    def withdraw(self, changeset_id: str, *, by: str) -> "ChangeSet"
    def review(self, changeset_id: str, verdict: Mapping[str, Any], *, by: str) -> str
        # 返回复核 id "rv-0001"。见 5.3。
```

没有 `merge`、`rollback`、`advance`。外部 CLI 要推进流水线时，不能通过本操作面；`advance` 只在治理 CLI 里，由进程内的发布循环调用，不交给厂长。

### 3.4 转换需求

```python
class ConversionState(StrEnum):
    OPEN = "open"
    IN_PROGRESS = "in_progress"
    RESOLVED = "resolved"

@dataclass(frozen=True)
class ConversionRequest:
    id: str                      # "cr-0001"
    from_type: str
    from_guarantees: tuple[str, ...]
    to_type: str
    to_requires: tuple[str, ...]
    found_at: tuple[dict[str, Any], ...]
    samples: tuple[str, ...]
    blocked_runs: tuple[str, ...]
    status: ConversionState
    changeset_id: str | None
    at: str

class ConversionStore:
    def __init__(self, ctx: Context) -> None
    def open_or_merge(self, *, from_type: str, guarantees: Sequence[str], to_type: str,
                      requires: Sequence[str], found_at: Mapping[str, Any],
                      sample: str | None = None, run_id: str | None = None) -> ConversionRequest
        # 键是 (from_type, 排序后的 guarantees, to_type, 排序后的 requires)。已有 open 或 in_progress 则合并 found_at / samples / blocked_runs。
    def list(self, *, status: str | None = None) -> list[ConversionRequest]
    def mark(self, request_id: str, status: str, *, changeset_id: str | None = None) -> ConversionRequest
    def resolve_matching(self, changeset_id: str, snapshot: "Snapshot") -> list[str]
        # 该 ChangeSet 已 active 后：若新解析表对这条需求是 direct 或 convert，则标 resolved。返回解决了的 id。
```

`resolve_matching` 只读新 epoch 的解析表（或对这条需求调用与编译期相同的 `resolve`，结果追加到该 epoch 的表，不改已有行）。I14：追加不得改变已有键的链。

Bun 的 Planner 将缺失转换写入 `ConversionStore`。来源类型、目标类型及排序后的属性构成合并键。重复发现位置、样本和阻塞 Run 去重。`factory foreman conversion ls [--status open|in_progress|resolved]` 从工厂数据库输出 `ConversionRequest` 文档。ChangeSet 晋升时，在更新 active 的同一事务中按冻结 Registry 重新解析需求。类型和属性均满足时记录 `resolved` 和对应 ChangeSet，保留发现位置和样本以供追溯。

观察期回滚时，按恢复的冻结 Registry 重新判断这次晋升结案的需求。恢复后仍满足的需求保持结案。失去可用转换时重新打开需求，或把原发现位置、样本与阻塞 Run 合并到同一契约已有的待处理记录。该操作与 epoch 指针回滚在同一 SQLite 事务中执行。

### 3.5 自举

```python
@dataclass(frozen=True)
class BootstrapReport:
    ok: bool
    missing: tuple[str, ...]     # 缺少的 Spec 键或检查名
    sink_can_merge: bool

def bootstrap_check(snapshot: "Snapshot", sink_token_ops: Sequence[str]) -> BootstrapReport
    # 纯函数。不写 Git，不写数据库。
```

要求 `active` 快照里存在 `Line:onboard-machine@*`（取该名字的最新非 retired 版本）和 `Station:registry-sink@*`。`sink_token_ops` 是这个 Sink 的凭据实际能调用的操作名列表，由调用方从配置读出后传入。列表里若有 `changeset.advance`、`epoch.rollback`、`changeset.merge` 中的任一个，`sink_can_merge` 为真，`ok` 为假。

### 3.6 CLI 与 stdio

```
factory foreman next [--json]
factory foreman done WAKE_ID
factory foreman get KEY [--json]
factory foreman list KIND [--json]
factory foreman diff BASE COMMIT [--json]
factory foreman bean get BEAN_ID [--json]
factory foreman bean lineage BEAN_ID up|down [--json]
factory foreman job get JOB_ID [--json]
factory foreman job transcript JOB_ID
factory foreman dlq ls [--json]
factory foreman drift ls [--json]
factory foreman invariant ls [--json]
factory foreman metrics STATION METRIC [--json]
factory foreman approval ls [--json]
factory foreman changeset propose --doc FILE --commit SHA [--json]
factory foreman changeset status ID [--json]
factory foreman changeset withdraw ID
factory foreman review ID --runtime RUNTIME --verdict approve|deny --note TEXT
factory foreman conversion ls [--status S] [--json]
factory maintain bootstrap [--json]
factory mcp
```

`factory mcp` 在 stdin/stdout 上跑 JSON-RPC 2.0，一行一个消息。方法名与上表命令对应：`foreman.get`、`foreman.changeset.propose`、`foreman.review` 等。未知方法 → JSON-RPC 错误，HTTP 不使用。这个服务器不是工位里的机器网关（那是 `gateway.md`），也不转发到模型 API。

`registry-sink` 在沙箱里通过 `factoryctl` 新增请求 `changeset.propose`（只增命令，不改已有 ctl 动词）。宿主 `CtlHandler` 用 Sink 的凭据调用 `ForemanSubmit.propose`。该凭据的允许操作只有这一项。

退出码：业务拒绝为 1，用法为 2，环境为 4。查询成功为 0，即使结果是空列表。

---

## 4. 数据格式

### 4.1 迁移 `src/mao/migrations/023_foreman.sql`

```sql
CREATE TABLE wakes (
  id       TEXT PRIMARY KEY,
  signal   TEXT NOT NULL,
  subject  TEXT NOT NULL,
  payload  TEXT NOT NULL,
  status   TEXT NOT NULL,
  by       TEXT,
  at       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE conversion_requests (
  id            TEXT PRIMARY KEY,
  from_type     TEXT NOT NULL,
  guarantees    TEXT NOT NULL,           -- 排序后的 JSON 数组
  to_type       TEXT NOT NULL,
  requires      TEXT NOT NULL,
  found_at      TEXT NOT NULL,
  samples       TEXT NOT NULL,
  blocked_runs  TEXT NOT NULL,
  status        TEXT NOT NULL,
  changeset_id  TEXT,
  at            TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX conversion_key ON conversion_requests(from_type, guarantees, to_type, requires)
  WHERE status IN ('open', 'in_progress');
```

### 4.2 复核文档

`review` 的 `verdict` 只能是 `approve` 或 `deny`。`runtime` 必须是候选 epoch 里存在的 `OperatorRuntime` 键。`note` 最长 2000 个 Unicode 码点，超长 → `REVIEW_INVALID`。控制面不根据 `note` 的词改变状态。

### 4.3 转换需求文档

对外查询时组装成 `records.schema.json` 的 `conversionRequest` 形状，以便和架构 9.5 的字段对齐。存储仍以上表为准。`status` 只有 `open`、`in_progress`、`resolved`。

### 4.4 打码

送出任何字符串之前，删除：

- 环境变量值，若变量名出现在任一 Policy 的 `secrets` 或 Machine 的 `needs.secrets` 里；
- 匹配 `(?i)(api[_-]?key|secret|token|password)\s*[:=]\s*\S+` 的片段，换成 `[REDACTED]`；
- transcript 里同样的片段。

打码是最好努力。5.2 的二次检查失败则整段拒绝。

---

## 5. 行为

### 5.1 唤醒

1. `file` 在一个事务里按 `(signal, subject)` 查找 `open` 票。有则返回。没有则插入。
2. `payload` 只允许 JSON 对象，键是字符串。值若是长度超过 500 的字符串，拒绝写入（调用方应只放 id）。这不是业务阈值，是防止把 transcript 塞进票。
3. `next` 按 `at`、`id` 升序取一条，标 `taken`。两个进程同时取时，靠事务只有一个成功。
4. 控制面代码路径上禁止出现模型厂商主机名的 HTTP 客户端。验收测试用静态扫描辅助，规范要求：`mao.foreman` 不得 `import` 网络客户端去调用模型。

### 5.2 查询与打码

1. `registry_get` 未知键 → `QUERY_DENIED`，`detail.reason = "not-found"`。不把文件系统路径返回给调用方。
2. `job_transcript` 读 `jobs/<id>/<attempt>/logs/` 下的 transcript。文件不存在 → 空串，不报错。
3. 打码之后，若结果仍包含任一已知密钥值（测试注入的假密钥，或 `SecretStore` 能列出的值——只比较，不记录）→ `SECRET_LEAK`。生产里 `SecretStore` 若不能列出值，则只靠 4.4 的模式。比较用过的值不得写入异常 `detail`。
4. `metrics_query` 的 metric 不在 `success_rate`、`gate_reject_rate`、`cost_per_run_usd` 之中 → `QUERY_DENIED`。

### 5.3 复核

复核记录在 `governance.md` 的 `reviews` 表（迁移 `021_governance.sql`），规则由 `ChangePipeline.add_review`（`governance.md` 5.8）实现。`ForemanSubmit.review(changeset_id, verdict, *, by)` 只把 `verdict["verdict"]`、`verdict["runtime"]`、`verdict.get("note", "")` 转发过去。下面的规则与那里一致，列在这里便于厂长阅读：

1. ChangeSet 必须处于 `verified`、`shadow` 或 `canary`。`draft` 或 `rejected` → `CHANGESET_STATE_INVALID`。
2. `runtime` 在候选快照里解析不到 → `REVIEW_INVALID`。
3. `runtime` 等于提出者的 runtime → `REVIEW_SAME_RUNTIME`。提出者 runtime 的取法同 `governance.md` 5.5。
4. 同一 ChangeSet、同一 runtime 已有复核 → 覆盖 verdict 与 note，不新开 id（最后一次提交有效）。
5. `deny` 不自动把 ChangeSet 打成 `rejected`。发布循环在 `governance.md` 只数 `approve`。两条不同 runtime 的 `deny` 也不会被控制面“理解”成自然语言否决以外的动作；它们只是不计入通过条数，流水线因此停在 `verified`。
6. 控制面不启动复核者的 CLI。外部监督进程看到 `review` 类唤醒票后自己启动另一个 OperatorRuntime。

### 5.4 转换需求

1. 合并键不含 `found_at`。同一对类型与属性集合只有一张未完成的单。
2. `samples` 只接受已封存 Bean 的 id。未封存 → 忽略该 sample，不失败整次合并。
3. `mark(in_progress)` 只从 `open` 来。`resolved` 只能由 `resolve_matching` 写入，外部 CLI 不能直接标 resolved（否则可以假装转换已经存在）。外部调用 `mark("resolved")` → `CONVERSION_STATE_INVALID`。
4. `resolve_matching` 在 ChangeSet 变为 `active` 之后由治理流水线调用。解析结果不是 `direct` 或 `convert` 的需求保持 `open`，并再写一张唤醒票。

### 5.5 自举

1. `factory maintain bootstrap` 调用 `bootstrap_check`。`ok` 为假时退出码 1，`missing` 列出缺的键。命令不创建提交，不调用 `propose`。
2. 缺的 Spec 由人写进初始提交，或由厂长经普通 ChangeSet 提交。自举不绕过流水线。
3. `registry-sink` 的实现是控制面里的 Sink 分支：收到 `changeset.propose` 就调用 `ForemanSubmit.propose`。它没有调用 `advance` 的代码路径。凭据配置里若出现禁止的操作名，`bootstrap_check` 失败，Sink 在运行期也拒绝，错误码 `SINK_TOKEN_FORBIDDEN`。
4. 维护产线的其他工位仍是普通工位，走 `lines.md` 的 run。控制面不因为“这是维护”而放宽检验。

### 5.6 宪法

任何查询或提交若试图读取之后再写回 `constitution/` 下的文件，拒绝，`FOREMAN_FORBIDDEN`。只读 `registry_get` 可以返回宪法文本（厂长需要知道规则），但不能提交修改宪法的 commit。那条路径已由 `governance.md` 的 `CONSTITUTION_FORBIDDEN` 挡住；这里再挡一次，避免操作面把宪法文件当作普通 upsert。

---

## 6. 错误

| 错误码 | 触发条件 | detail |
|---|---|---|
| `WAKE_NOT_FOUND` | `done` 的 id 不存在 | `id` |
| `QUERY_DENIED` | 键不存在，或指标名不在允许集合 | `reason, key` |
| `SECRET_LEAK` | 打码后的响应仍含密钥值 | `channel`。不得包含值本身 |
| `CONVERSION_NOT_FOUND` | 转换需求 id 不存在 | `id` |
| `CONVERSION_STATE_INVALID` | 外部把状态直接标成 `resolved`，或从 `resolved` 退回 | `id, state, op` |
| `REVIEW_INVALID` | runtime 不存在，verdict 非法，或 note 超长 | `reason` |
| `REVIEW_SAME_RUNTIME` | 复核 runtime 与提出者相同 | `runtime` |
| `REVIEW_NOT_FOUND` | 查询的复核 id 不存在 | `id` |
| `MAINTENANCE_LINE_MISSING` | 自举检查失败 | `missing` |
| `FOREMAN_FORBIDDEN` | 操作面被要求修改宪法、合入、回滚或调用未开放的 L2 动作 | `op` |
| `SINK_TOKEN_FORBIDDEN` | registry-sink 的凭据含有合入类操作，或运行期调用了这些操作 | `op` |

`governance.md` 已有的错误码（`CHANGESET_STALE`、`CONSTITUTION_FORBIDDEN` 等）原样抛出，不在这里换名字。

---

## 7. 验收测试

| 文件 | 测试 | 验证什么 |
|---|---|---|
| `tests/acceptance/m3/test_m3_05_foreman.py` | `test_wake_dedup` | 同一 signal 与 subject 两次 `file` 得到同一个 id；`file` 期间没有子进程 |
| | `test_readonly_roundtrip` | `registry_get` / `bean_get` / `epoch_show` 返回的字段与快照一致 |
| | `test_secret_redacted` | transcript 含 `API_KEY=secret` 时，查询结果是 `[REDACTED]`，且 `detail` 不含原文 |
| | `test_propose_does_not_merge` | 用真实 commit `ForemanSubmit.propose` 之后指针不变，状态是 `draft` |
| | `test_no_merge_method` | JSON-RPC 调用 `foreman.changeset.merge` 得到错误，不是空成功 |
| | `test_constitution_write_forbidden` | 提议的 commit 含 `constitution/` 时，操作面返回 `CONSTITUTION_FORBIDDEN` 或 `FOREMAN_FORBIDDEN` |
| | `test_review_other_runtime` | draft 上复核 → `CHANGESET_STATE_INVALID`；verified 后同一 runtime → `REVIEW_SAME_RUNTIME`；另一个 runtime 的 `approve` 计入 `approvals` |
| | `test_conversion_merged` | 同一对类型两次 `open_or_merge` 只有一行，`found_at` 有两条 |
| | `test_cannot_self_resolve` | 外部 `mark(resolved)` → `CONVERSION_STATE_INVALID` |
| | `test_bootstrap_reports_missing` | 快照里没有 `registry-sink` → `ok` 为假，`missing` 含该键；数据库无新提交 |
| | `test_sink_token_cannot_promote` | 凭据列表含 `epoch.rollback` → `sink_can_merge` 为真，检查失败 |
| | `test_mcp_is_local_stdio` | `factory mcp` 的一次 `foreman.list` 不产生出站连接（测试用假网络钩子计数为 0） |

```
bun run verify:bun
```

零失败、零跳过。

---

## 8. 错误示范与正确示范

**8.1 控制面不叫模型**

```python
# ✖ 错误：唤醒时 requests.post("https://api.anthropic.com/...") 或 subprocess 启动 claude
# ✔ 正确：只插入 wakes 行。外部监督进程轮询 factory foreman next 后自己启动 CLI
```

**8.2 复核不是第二套等级**

```python
# ✖ 错误：复核 note 里写了“请按 T1 发布”，控制面就把 risk_tier 改成 T1
# ✔ 正确：note 只存储。等级仍是 governance.md 的 risk_tier。runtime 相同则 REVIEW_SAME_RUNTIME
```

**8.3 Sink 不能合入**

```python
# ✖ 错误：registry-sink 在 propose 成功后调用 pipeline.advance 直到 active
# ✔ 正确：CtlHandler 只调用 ForemanSubmit.propose。advance 不在凭据允许的操作里
```

**8.4 查询不返回密钥**

```python
# ✖ 错误：job_get 把 attempt 的 env 字典原样放进 JSON
# ✔ 正确：env 只保留名字；值一律省略。打码失败则 SECRET_LEAK，整段不返回
```

---

## 9. 风险与注意事项

- **stdio MCP 与工位 MCP 不是同一个进程**。不要把 `factory mcp` 绑到沙箱网关的端口上，也不要为它监听 TCP。
- **唤醒风暴**。合并键已经按 signal + subject 去重。不要为同一发现的每次审计再开一张票。
- **transcript 很大**。`job_transcript` 可以只读文件。调用方若只要尾部，仍必须先打码再截断，禁止先截断再打码（密钥可能被截成两半从而漏检）。打码在完整文本上做，然后可以按调用参数截断；本文件的 CLI 返回全文的打码结果。
- **自举空库**。第一个 commit 必须由人签名写入宪法。`bootstrap_check` 在没有 `active` 时 `ok` 为假，`missing` 含 `active`。它不运行 `git init`。
---

## 10. 任务拆分

| ID | 标题 | 依赖 | 规范章节 | 允许修改的路径 | 验收 | 规模 |
|---|---|---|---|---|---|---|
| M3-05 | 唤醒、只读查询、提议、转换需求与自举检查 | M3-01 | 3–7 | `src/mao/foreman.py`、`src/mao/migrations/023_foreman.sql`、`src/mao/cli.py`、`src/mao/errors.py`、`tests/system/test_foreman_*.py` | `test_m3_05_foreman.py`（第 7 章全部测试通过） | L |

`tests/acceptance/m3/` 属于预先写好的验收材料。任务执行者不得修改它们。

## 管理操作目录

厂长通过邮箱 `management.capabilities` 获取当前轮次的操作目录，可提供 `prefix`。`management.help` 接收 `op` 并返回单项契约。目录列出操作身份、授权范围、必填及可选参数、写入性质和读回操作。`available` 反映当前轮的入口、计划模式和维护服务配置，执行时仍按实际对象检查授权。计划模式下的写操作仅供阅读契约，不能调用。

Web 使用 `GET /api/web/management/capabilities` 并可传 `prefix` 或 `op`。本机 CLI 使用 `factory management discover [--prefix PREFIX]` 和 `factory management help OP`。三个入口返回同一版本化 JSON 结构。`machine.dev.*` 使用当前业务或项目授权。维护操作依赖已登记的维护服务，发行版本更新和回退通过本机维护身份执行。
