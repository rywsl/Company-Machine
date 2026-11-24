\n` 规范成 `\n`。
- 宿主路径传给 docker 时，用 `--mount type=bind,source=<绝对路径>,target=<虚拟路径>`。`-v` 写法在 Windows 盘符路径上有歧义，**禁止**使用。

---

## 4. 跨组件接口（规范性）

本节固定组件之间互相调用的签名。组件规范可以增加方法，但**禁止**改变这里列出的签名和语义。所有数据类都用 `@dataclass(frozen=True)`，有特别说明的除外。

### 4.1 `mao.base`、`mao.errors`、`mao.db`、`mao.context`（foundation.md）

```python
# mao.base
def canonical_json(obj: Any) -> str
def canonical_bytes(obj: Any) -> bytes
def digest_bytes(data: bytes) -> str                  # "sha256:<hex>"
def digest_file(path: Path) -> str
def utc_iso(dt: datetime) -> str
def parse_duration(text: str) -> float                # 秒；格式不对 → FactoryError("DURATION_INVALID")
class SystemClock; class FakeClock; class RandomIds; class CounterIds   # 见 3.4

# mao.errors
CODES: dict[str, str]                                 # 错误码 → 中文说明
class FactoryError(Exception):
    code: str; message: str; detail: dict[str, Any]
    def __init__(self, code: str, message: str, **detail: Any) -> None   # 未登记的 code → AssertionError
    def to_json(self) -> dict[str, Any]               # {"code","message","detail"}

# mao.db
class Database:
    def __init__(self, path: Path) -> None
    def migrate(self) -> int                          # 返回迁移后的版本号
    def tx(self) -> ContextManager[sqlite3.Connection]
    def query(self, sql: str, params: Sequence[Any] = ()) -> list[sqlite3.Row]
    def close(self) -> None

# mao.context
@dataclass
class Context:                                        # 不冻结：持有连接
    root: Path
    clock: Clock
    ids: IdSource
    db: Database
    warehouse: "Warehouse"
    provider: "SandboxProvider"
    @classmethod
    def open(cls, root: Path, *, provider: "SandboxProvider",
             clock: Clock | None = None, ids: IdSource | None = None) -> "Context"
    def close(self) -> None
```

### 4.2 `mao.snapshot.Snapshot`（snapshot.md）

```python
class Snapshot:
    root: Path
    epoch: str
    result: mrl.factory.check.CheckResult
    @classmethod
    def load(cls, root: Path) -> "Snapshot"           # 有 error → FactoryError("REGISTRY_INVALID", diags=[...])
    def key(self, kind: str, ref: str) -> str         # "explainer@3" → "Station:explainer@3"；接受已完整的 key
    def doc(self, key: str) -> dict[str, Any]         # 原始文档的深拷贝
    def spec(self, key: str) -> dict[str, Any]        # doc(key)["spec"]
    def type_key(self, tid: str) -> str               # "video.mp4@1" → "Type:video.mp4@1.3"（同 major 的最新 minor）
    def is_subtype(self, t: str, s: str) -> bool      # 类型 ID 之间；自反；与内核 subtype 关系一致
    def facts_decl(self, tid: str) -> dict[str, str]  # 含继承
    def validators(self, tid: str) -> list[dict[str, Any]]   # 该类型最新 minor 自身声明的 validator（与内核语义一致）
    def properties(self, tid: str) -> dict[str, "CompiledExpr"]   # 可见的命名属性（含继承），已编译
    def always(self, tid: str) -> frozenset[str]
    def compiled(self, subject: str) -> "CompiledExpr | CompiledTemplate"
        # factory-profile 第 4 章的每一个表达式位置，按 subject 取出已编译的形式（编译期与运行期用同一份）
    def keys(self, kind: str | None = None) -> list[str]
        # M5-01 增补：本快照全部 Spec 键（"Station:upper@1" 这种形式），升序；给出 kind 时只列该 kind。
        # 其他模块要遍历 Spec 时只能用它，禁止读 Snapshot 的私有成员（plan/drift.md D-02）
```

### 4.3 `mao.values`（snapshot.md）

运行期的值必须与 `mrl.factory.sites` 中的类型一一对应：

```python
def bean_value(bean: "Bean") -> dict[str, Any]
    # {"id","type","facts","meta","payload":[{"path","digest","size","media_type"}]}
    # 未封存的候选 Bean 的 facts 为 {}
def inputs_value(inputs: Mapping[str, "Bean | Sequence[Bean]"]) -> dict[str, Any]
def params_value(snapshot: Snapshot, station_key: str, given: Mapping[str, Any]) -> dict[str, Any]
    # 填默认值、按声明类型校验；不合法 → FactoryError("PARAM_INVALID")
def property_env(bean) -> dict;  def accept_env(out, inputs, params) -> dict
def approval_env(phase, payload, inputs, params) -> dict
def recipe_env(inputs, params) -> dict;  def runtime_env(brief, limits, operator) -> dict
```

### 4.4 `mao.warehouse`（warehouse.md）

```python
@dataclass(frozen=True)
class PayloadFile:
    path: str; digest: str; size: int; media_type: str

@dataclass(frozen=True)
class Bean:
    id: str                    # "sha256:<hex>"，内容地址，算法见 warehouse.md
    type: str                  # 带 minor 的类型名，如 "video.mp4@1.3"
    meta: dict[str, Any]
    payload: tuple[PayloadFile, ...]   # 按 path 排序
    facts: dict[str, Any]      # 首次封存时的实测值；未封存时为 {}
    sealed: bool
    created_at: str

@dataclass(frozen=True)
class BeanDraft:
    type: str; meta: dict[str, Any]; files: Mapping[str, Path]   # payload 相对路径 → 宿主文件

class Warehouse:
    def __init__(self, root: Path, db: Database, clock: Clock) -> None
    def put_file(self, path: Path) -> str              # 返回摘要；重复内容不重复存储
    def blob_path(self, digest: str) -> Path
    def add(self, draft: BeanDraft) -> Bean            # 登记候选 Bean（未封存）；幂等
    def get(self, bean_id: str) -> Bean                # 不存在 → FactoryError("BEAN_NOT_FOUND")
    def seal_many(self, items: Sequence[tuple[str, dict[str, Any]]], *,
                  job_id: str | None, report_digest: str) -> None   # [(bean_id, facts)]，同一事务
    def materialize(self, bean_id: str, dest: Path, *, layout: Literal["port", "bean"]) -> None
    def record_lineage(self, job_id: str, inputs: Mapping[str, Sequence[str]],
                       outputs: Mapping[str, Sequence[str]]) -> None
    def lineage(self, bean_id: str, direction: Literal["up", "down"]) -> dict[str, Any]
    def list(self, *, type_prefix: str | None = None, sealed_only: bool = True) -> list[Bean]
    def verify(self) -> list[dict[str, Any]]           # CAS 与索引的一致性问题清单；空表示完好
```

### 4.5 `mao.sandbox`（sandbox.md）

```python
@dataclass(frozen=True)
class Mount:
    source: str                # 宿主绝对路径，或 "volume:<名字>"
    target: str                # 沙箱内的虚拟路径（第 5 节）
    readonly: bool

@dataclass(frozen=True)
class SandboxSpec:
    name: str                  # 唯一名字，如 "mao-j-0001-1"
    image: str                 # "<repo>@sha256:<64位hex>"；LocalProvider 忽略
    mounts: tuple[Mount, ...]
    workdir: str = "/workspace"
    env: Mapping[str, str] = field(default_factory=dict)
    network: Literal["none", "egress"] = "none"
    cpus: float | None = None
    memory_mb: int | None = None
    workspace_volume: str | None = None   # Docker：挂到 /workspace 的命名卷（用镜像 workdir 的内容初始化）

@dataclass(frozen=True)
class ExecResult:
    exit_code: int | None      # 超时时为 None
    timed_out: bool
    duration_s: float

class Sandbox(Protocol):
    name: str
    def exec(self, argv: Sequence[str], *, timeout_s: float, stdout: Path, stderr: Path,
             env: Mapping[str, str] | None = None, workdir: str | None = None) -> ExecResult
    def close(self) -> None    # 销毁容器；不删除 workspace 卷

class SandboxProvider(Protocol):
    name: str                  # "docker" | "local"
    def open(self, spec: SandboxSpec) -> Sandbox
    def remove_volume(self, name: str) -> None

class LocalProvider:           # 仅测试
    def __init__(self, root: Path, *, commands: Mapping[str, Sequence[str]] | None = None) -> None
class DockerProvider:
    def __init__(self, root: Path, *, docker: str = "docker", allow_unproxied_egress: bool = False) -> None
    def build_run_argv(self, spec: SandboxSpec) -> list[str]   # 纯函数，供测试锁定安全参数
```

### 4.6 `mao.ctl`（factoryctl.md）

- 工位客户端和文件邮箱在 `backend/src/legacy/factoryctl.ts`，安装由 `backend/src/legacy/context.ts` 负责。模型交互仍使用官方 CLI 或 ACP。
- 宿主侧：

```python
class CtlServer:
    def __init__(self, ctl_dir: Path, handler: "CtlHandler", clock: Clock) -> None
    def poll_once(self) -> int                         # 处理当前所有请求，返回处理的条数（测试用，确定性）
    def start(self, interval_s: float = 0.2) -> None   # 后台线程
    def stop(self) -> None

class CtlHandler(Protocol):
    def handle(self, request: dict[str, Any]) -> dict[str, Any] | None
        # 返回响应；返回 None 表示暂不答复（例如审批还没决定），下次轮询再问
```

### 4.7 `mao.gate`（gate.md）

```python
@dataclass(frozen=True)
class Check:
    port: str; index: int; stage: str; name: str; ok: bool; detail: str
    # stage ∈ {"structure", "validator", "property", "accept", "consistency"}

@dataclass(frozen=True)
class GateReport:
    job_id: str; station: str; attempt: int
    verdict: Literal["pass", "reject", "error"]   # error = 检验设施故障（不是产物的问题）
    outputs: dict[str, list[str]]                 # 端口 → 候选 Bean ID（已登记、未封存）
    facts: dict[str, dict[str, Any]]              # Bean ID → 实测 facts
    checks: tuple[Check, ...]
    feedback: str                                 # 给下一次 attempt 的反馈（Markdown）
    def to_json(self) -> dict[str, Any]
    def digest(self) -> str

class Gate:
    def __init__(self, snapshot: Snapshot, warehouse: Warehouse, provider: SandboxProvider,
                 clock: Clock, ids: IdSource, *, workdir: Path) -> None
    def check_inputs(self, station_key: str, inputs: Mapping[str, str | Sequence[str]]
                     ) -> dict[str, "Bean | list[Bean]"]     # 不合格 → FactoryError("INTAKE_REJECTED", problems=[...])
    def inspect(self, station_key: str, *, job_id: str, attempt: int, out_dir: Path,
                inputs: Mapping[str, "Bean | Sequence[Bean]"], params: Mapping[str, Any]) -> GateReport
    def admit_external(self, type_id: str, files: Mapping[str, Path], meta: Mapping[str, Any]
                       ) -> tuple[GateReport, "Bean | None"]  # 外部物料入库（M1：`factory bean import`）
```

### 4.8 `mao.operator` 与 `mao.brief`（operator.md）

```python
@dataclass(frozen=True)
class Brief:
    task: str; factory_contract: str; markdown: str

def render_brief(snapshot: Snapshot, station_key: str, *, inputs: Mapping[str, "Bean | Sequence[Bean]"],
                 params: Mapping[str, Any], attempt: int, feedback: str | None, budget_usd: float) -> Brief

@dataclass(frozen=True)
class Invocation:
    argv: tuple[str, ...]; env: dict[str, str]; timeout_s: float; transcript: str | None
    # transcript: None 或 "stream-json"

def build_invocation(snapshot: Snapshot, station_key: str, brief: Brief, *,
                     inputs: Mapping[str, "Bean | Sequence[Bean]"], params: Mapping[str, Any]) -> Invocation

@dataclass(frozen=True)
class TranscriptSummary:
    cost_usd: float; turns: int | None; is_error: bool; result: str | None; events: int; malformed: int

def parse_transcript(path: Path, fmt: str) -> TranscriptSummary
```

### 4.9 `mao.jobs` 与 `mao.runner`（runner.md）

```python
class JobState(StrEnum):
    PENDING; PROVISIONING; RUNNING; AWAITING_APPROVAL; GATING; SEALED; REJECTED; FAILED; DEAD
TERMINAL = {JobState.SEALED, JobState.DEAD}

@dataclass(frozen=True)
class Job:
    id: str; station: str; epoch: str; state: JobState; attempt: int
    inputs: dict[str, list[str]]; params: dict[str, Any]; outputs: dict[str, list[str]]
    cost_usd: float; error: dict[str, Any] | None; feedback: str | None
    created_at: str; updated_at: str

class Runner:
    def __init__(self, ctx: Context, snapshot: Snapshot) -> None
    def submit(self, station_ref: str, inputs: Mapping[str, str | Sequence[str]],
               params: Mapping[str, Any]) -> Job                # 先做来料检验，再创建 PENDING job
    def run(self, job_id: str) -> Job                          # 阻塞，直到 SEALED 或 DEAD
    def decide(self, approval_id: str, decision: Literal["approve", "deny"], *, by: str, note: str = "") -> None
```

### 4.10 `mao.cli`（cli.md）

- 命令行入口 `factory`。全局参数：`--root`、`--json`。
- 退出码：

  | 退出码 | 含义 |
  |---|---|
  | 0 | 成功 |
  | 1 | 业务失败（job DEAD、检验不通过、完整性问题） |
  | 2 | 用法错误 |
  | 3 | Registry 不合法 |
  | 4 | 环境或设施错误（如没有 Docker） |
  | 5 | 内部错误 |

---

## 5. 沙箱内文件系统契约

| 虚拟路径 | 读写 | 内容 |
|---|---|---|
| `/factory/in/<port>/` | 只读 | 输入 Bean：payload 文件按其 `path` 放置，另有 `bean.json`（`bean_value` 的规范 JSON）。`list<T>` 端口为 `/factory/in/<port>/<i>/…`，`i` 从 0 开始。Recipe 的 `place` 可以指定 `/factory/in/` 下的其他目录 |
| `/factory/out/<port>/` | 读写 | 候选产物：payload 文件按 `path` 放置，可选 `meta.json`。`list<T>` 端口为 `/factory/out/<port>/<i>/…` |
| `/factory/ctl/` | 读写 | 控制通道：`job.json`、`brief.md`、`contract.json`、`requests/`、`responses/`、`submissions/`、`log.jsonl`、`fail.json`、`harvest.json`、`harvest-result.json`（格式见 `factoryctl.md`） |
| `/workspace` | 读写 | 机器的工作区。Docker 下是命名卷，用镜像 `workdir` 的内容初始化；resume 重试时沿用 |
| `/opt/factory/bin/factoryctl` | 只读 | 控制通道客户端 |
| Runtime `inject.mount`（如 `/opt/operator`） | 只读 | 注入的 agent CLI |
| `/bean/payload/<path>`、`/bean/bean.json` | 只读 | 仅 validator 沙箱：被检验的候选 Bean |
| `/tmp` | 读写 | tmpfs；`HOME=/tmp/home` |

沙箱内总是设置这些环境变量：

| 变量 | 值 |
|---|---|
| `FACTORY_IN` | `/factory/in` |
| `FACTORY_OUT` | `/factory/out` |
| `FACTORY_CTL` | `/factory/ctl` |
| `FACTORY_WORKSPACE` | `/workspace` |
| `FACTORYCTL` | `/opt/factory/bin/factoryctl` |
| `FACTORY_JOB_ID` | 当前 job ID |
| `FACTORY_ATTEMPT` | 当前 attempt |
| `HOME` | `/tmp/home` |
| `PATH` | `/opt/factory/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` |

`LocalProvider` 的模拟规则：
- 把 argv 和 env 值中出现的上述虚拟路径前缀，替换成 attempt 目录下的真实路径。
- argv[0] 先查测试用 `commands` 映射。`/opt/factory/bin/factoryctl` 直接执行安装后的 Bun 客户端。

除此之外，它不提供任何隔离：没有只读挂载，没有网络限制，没有资源限制。

---

## 6. 共享数据形状

下面这些 JSON 会跨组件、跨进程传递。规范 JSON 写出，字段名固定。具体字段表在对应组件规范里，这里只列归属：

| 数据 | 文件或位置 | 归属规范 |
|---|---|---|
| `bean.json` | `/factory/in/<port>/bean.json`、`/bean/bean.json` | `snapshot.md`（即 `bean_value`） |
| `job.json` | `/factory/ctl/job.json` | `factoryctl.md` |
| `contract.json` | `/factory/ctl/contract.json` | `factoryctl.md` |
| ctl 请求与响应 | `/factory/ctl/requests/`、`responses/` | `factoryctl.md` |
| `harvest.json` / `harvest-result.json` | `/factory/ctl/` | `factoryctl.md` |
| validator 输出 | validator 的 stdout | `gate.md` |
| 检验报告 | CAS Blob（规范 JSON） | `gate.md` |
| 事件 | `events` 表 | `runner.md` |

---

## 7. 组件规范模板

每份组件规范都必须包含下面这些章节，章节名和顺序不变，便于任务卡按节号引用：

1. **目的与范围**：做什么、不做什么，以及属于哪个里程碑。
2. **依赖**：依赖哪些组件；只能用第 4 节列出的接口。
3. **接口**：完整的活动 Bun/TypeScript 签名，包括类、方法、参数、返回值和异常。
4. **数据格式**：文件、表结构（SQL）、JSON 字段表。
5. **行为**：逐条写算法和状态转换，要具体到可以照着实现。
6. **错误**：错误码表，列出错误码、触发条件和 `detail` 字段。
7. **验收测试**：活动 Bun 验收位于 `backend/tests`、`backend/runtime` 和 `backend/mrl`。
8. **错误示范与正确示范**：至少 3 组 ✖/✔ 对照，取最容易犯的错。
9. **风险与注意事项**：平台差异、并发、性能、安全。

---

## 8. 测试分层

| 层 | 位置 | 谁写 | 规则 |
|---|---|---|---|
| MRL 一致性 | `spec/mrl/conformance/` | M0 已完成 | 只增不改（`harness lock` 校验） |
| 单元测试 | `tests/system/` | 任务执行者 | 自由增加；不得依赖网络 |
| 活动验收测试 | `backend/tests`、`backend/runtime`、`backend/mrl` | 活动 | 由 `bun run verify:bun` 执行 |
| 活动验收测试 | `backend/tests/**/*.test.ts` | Bun | 任务完成的定义是全部通过 |
| 场景 | `plan/scenarios/` | 预先写好 | 受保护 |

pytest 标记：

- `docker`：需要 Docker 守护进程和测试镜像。没有 Docker 时自动跳过；但设置了 `MAO_REQUIRE_DOCKER=1` 时，不跳过而是直接失败。里程碑检验设置这个变量，所以 Docker 测试不能被悄悄跳过。
- `slow`：耗时超过 10 秒。

验收测试文件以 `pytest.importorskip("mao.<模块>")` 开头，所以模块还不存在时整个文件跳过，不影响全局 `pytest`。任务验收用 `harness pytest <文件>` 运行，并要求 `skipped == 0`。

替身、测试镜像和夹具 Registry 的完整说明见 `testing.md`。

---

## 9. 明确不做的事

- 控制面里不写任何 agent 逻辑，不直接调用模型 API（D10）。
- 不做 Web UI。人和厂长都通过 `factory` 命令行操作（M3 可以在其上加 MCP 包装）。
- M1 不做产线执行、缓存、Source/Sink、出网代理、秘密注入、两阶段工位、judge。它们分别属于 M2 到 M4，见 `plan/milestones.md`。
- 不为“以后可能需要”预留抽象。接口按本节点的需要设计，演进时走 ADR。
