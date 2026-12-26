[English](../en/runtime.md) · **简体中文** · [日本語](../ja/runtime.md) · [한국어](../ko/runtime.md) · [Français](../fr/runtime.md) · [Deutsch](../de/runtime.md) · [Español](../es/runtime.md) · [Português (BR)](../pt-BR/runtime.md) · [Русский](../ru/runtime.md)

# 运行与维护

### 让 Operator 按兴趣阅读网页

告诉厂长阅读目标和证据要求。例如「关注影响升级的兼容性变化。结合文章、评论和作者回复，找出升级后的真实问题与反例，选两条最值得开发者处理的发现」。交付两条并不限定阅读篇数。用户指定的范围写在 Operator 操作要求中，Operator 根据证据缺口判断阅读哪些线索、是否继续、何时停止。已有分析器也应一并核对工位说明、技能和主 Machine 的旧规则。

Operator 可以把提取、去重和保存断点的稳定步骤沉淀到自己的技能中。通过 `machine.mjs` 调用 `createBrowseReview({scope})`，用 `offer` 提供可见条目。每项提供稳定的字符串 `id`，可以附 `url`、同一事实的 `key`，评论和回复还可附 `parentId`。同一批可以连续调用 `choose(id, reason, parentId)`。用 `duplicates()` 查看相似项，必要时用 `revisit(item, reason)` 复核不同来源、更新或相反证据。保存 `checkpoint()` 后，在同一范围恢复时可以跳过已选内容。若 `review.remaining` 为零，说明旧预算已用完。只有操作要求已取消该预算时，才用 `createBrowseReview({scope, checkpoint, limit:null})` 恢复，保留已选内容和重复提示。实际访问、来源核对和交付要单独确认。

需要反复判断线索的工位可由厂长在 `business.unit.declare` 中声明 `automation.preferredMode=agent`，并在 `agentOnlyReason` 写明哪些判断由 Operator 负责。Operator 可保存私有程序和技能，主 Machine 的正式发布仍走现有授权流程。

工位调用主 Machine 时只使用目录声明的工具名。如果目录没有 `tools`，调用 `machine.call` 时省略 `tool`，按机器约定在 `input` 里传递操作。入口文件名不能代替工具名。

调整已有项目的阅读要求时，请厂长在对应 Operator 的运行修订中完整填写 `configuration.requirements`，保留仍适用的要求。该版本生效后，采用它的调度会收到更新后的操作要求。初建需求保留在项目记录，未填写新要求时继续沿用。更新要求不会授予额外权限或变更验收条件。

历史限制只说明过去发生过什么。原任务仍在禁止访问期时应继续暂停。新任务在允许的范围内先核对当前页面。只有登录确实缺失时才使用授权卡片，出现当前访问限制时停止并保存进度。

排查时打开关联运行的工作日志。会话列表只表示查过授权目录，页面观察回执表示本轮尝试核验了页面。请结合核验时间、状态和页面实际提示判断原因。取消复查后可在详情核对取消时间，原业务仍保留未解决状态。

### 会话中断与重试

普通新会话仅输出文字时，首次达到输出上限可以在同一 ACP 会话接写一次。如果已经调用工具、会话被取消、再次截断或终态不明，请在故障记录中核对停止原因、已登记产物和外部回执，再决定是否继续。平台不会把这些中断当作正常交付。

## 服务和健康检查

在仓库根目录按[首次运行](getting-started.md)构建并启动服务。`bun run backend:dev` 默认监听 `127.0.0.1:3000`，启用 `MAO_ASYNC_SQL=1` 时默认端口为 `8787`。`bun run factory serve` 和 `bun run factory web` 在两种模式下都默认使用 `3000`。通过 `PORT` 指定其他端口，`HOST` 控制监听地址，其中 `factory web` 固定绑定 `127.0.0.1`。服务和管理命令应使用同一账号、`FACTORY_ROOT` 和存储配置。修改进程环境后重启服务。

- `GET /healthz` 检查进程及发布健康状态。
- `GET /readyz` 检查数据库和所选运行时。默认模式看 `ok`，异步模式看 `ready`，均以 HTTP 200 判断就绪。遇到 503 时保留服务排查，两种模式每次均检查数据库，运行时健康结果按单调时钟缓存 5 秒。另行验证模型、物料存储、凭据和一次实际业务运行。

## 本机桌面控制

在「设置」的浏览器区域开启「本机桌面控制」。开启前 MAO 不会请求组件、启动 CrossDesk Host 或采集画面。桌面 Machine 必须先绑定统一生命周期监管器，缺少监管器时会在下载和启动前失败关闭。服务端还必须配置 `MAO_DESKTOP_MACHINE_ID` 并指向已登记的 desktop Machine 生命周期，缺少该标识或登记记录时会硬失败，不会静默启用未受监管的桌面。下载和校验后，工作台显示当前平台的桌面标签。初始只能观看，点击「接管」后才允许输入，结束时选择交还或结束控制。Windows 继续使用本机确认的兼容窗口，并可按 Ctrl+Shift+F10 重新选择。Windows 按 Ctrl+Shift+F12 可在本机直接停止共享。macOS 需要 Screen Recording 和 Accessibility 权限，Linux 使用可用的 X11、Wayland Portal 或 AT-SPI 后端。关闭后重新开启需要再次确认。

管理员须配置 `MAO_CROSSDESK_MANIFEST` 和 `MAO_CROSSDESK_PUBLIC_KEY`。前者是 HTTPS 清单地址，后者是本机受信任的 Ed25519 公钥 PEM 文件路径。清单外层含 manifest、signature 和 url。签名覆盖规范 JSON 编码的 manifest，使用标准 Base64。manifest 包含 component 为 host、platform 为当前目标平台（win32、darwin 或 linux）、arch、version、source 对应的完整提交号、protocol 为 mao.crossdesk.local/1、size 字节数和以 sha256: 为前缀的 digest。url 可以是临时的 S3 或 COS 地址。仅回环测试允许 HTTP。请勿部署测试宿主或将私钥放到工作台。

服务端要求清单内含已签名的 `channel` 对象。把 `sequence` 设置为递增正整数，`expiresAt` 使用 UTC 到期时间。需要允许回退时，将上一获准版本的完整摘要写入 `fallbackDigest`。更新清单或延长有效期都要增加序号并重新签名。MAO 在启用时运行无控制权的 `--self-test`。仅在当前签名授权时才会回退到已通过体检的缓存版本。测试版不能用作发行程序。

Windows 版本只支持能在后台绘制并接受窗口消息的兼容应用。macOS 和 Linux 版本以显示器为控制面，暂不提供每窗口裁剪和复选框自动化。需要全局鼠标、粘贴板、系统热键或切换工作区的操作不在此范围。宿主默认不接受 Agent 写入。部署方接入受信 MCU 运行时并获得本机确认后才能启用。

宿主可将 `crossDeskMcu({createHost, authorize, events})` 作为 `desktopRuntime` 传入服务。`createHost` 用受信的 MCU V6.2 入口 `createMaoV62Host(native, connect)` 和已核准的本机库创建宿主。默认只观察。工位对 `desktop.local` 调用 `mcu.observe`，需要完整控件清单时使用 `includePage: true`。结构信息可以指示控件位置，无法据此认定该控件可操作。

低风险文本输入需要另行提供 `approval` 和应用专用的 `text` 策略，包括目标检查、当前焦点、允许的文本、独立效果回读和持久日志路径。变更策略须提升 taskRevision。没有这些条件时请使用人工接管。每次接管或重新共享后要重新观察。

## Inside 接口

管理员在工厂目录的 `capabilities/inside.json` 中登记可信服务。没有登记或工位没有分配时，不会查找服务或启动子进程。下面的示例只授予某个已发布主 Machine 的两项读取操作。把业务、工位、Machine、源码引用、回环地址和操作名替换为实际值。不要在清单中存放密钥。

```json
{"version":1,"bindings":[{
  "businessSystemId":"example","operatorId":"review","machineId":"project",
  "machineRef":"cas://sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "sources":[{"id":"editor","machine":"project","protocol":"mcp","url":"http://127.0.0.1:8943/mcp",
    "allow":{"inspect":{"effect":"read"},"history":{"effect":"read"}}}]
}]}
```

Foreman 在该 Operator 的 `metadata.capabilityPlan` 中配置 `{"editor.inspect":"native","editor.history":"cli"}`。资源和提示词可以独立于工具授权，例如 `{"resources":{"knowledge":{"surface":"native","allow":["memo://example"]}},"prompts":{"knowledge":{"surface":"cli","allow":["summarize"]}}}`，因此允许一个没有工具 grant 的 MCP source 只提供 resources 或 prompts。整个 source 都允许时仍可使用字符串形式。也可提供 `{"mrl":"…"}`，以工位 ID 作为 unit 输入，输出 proposal 三元组。MRL proposal 的名称使用 `resource:<uri-or-name>` 或 `prompt:<name>` 可分别指定资源和提示词入口。一个操作、资源 source 或提示词 source 只能选一个入口。原生入口要求支持 MCP 的本地 ACP 会话，普通 CLI 或独立脚本请选择 cli。切换配置后重新启动尝试，旧会话无法沿用变更后的目录。

在平台契约目录内运行 `bun --no-env-file mcp2cli.mjs list`、`describe editor.history` 或 `editor.history --id doc1`。资源和提示词可分别使用 `resource list`、`resource read memo://example`、`resource subscribe memo://example`、`prompt list` 和 `prompt get summarize --input '{"text":"hello"}'`。也可以传 `--input` 加 JSON 对象或 `--stdin`。只使用随工位下发的邮箱。MCP stdio 使用绝对路径的 argv 替代 url。OpenAPI 使用 protocol 为 openapi、url 和内嵌 spec，支持 JSON 请求体和简单路径、查询参数。GraphQL 使用 graphql 和 url，支持内省、标量参数及白名单 fields。

MRL 除了解析和求值外还提供可执行的闭环证明检查。运行 `bun run mrl prove policy.mrl --facts @facts.json --responsibility responsibility --decision candidate --terminal admit --json`。检查会确认输出关系是闭合且可达的、没有静态警告、责任人唯一、每个阶段只有一个下一步动作且期限有限。零期限只允许用于显式声明的终态动作。缺少关系、空结果或歧义结果都会失败关闭。该检查是有界运行时验证，不能替代发布授权和业务效果核验。

写入前用 `--dry-run` 核对 inputDigest 和 revision。由管理员在相应绑定的 approvals 数组中单独登记唯一 id、operation、unitRunId、attempt、inputDigest、revision。超时或 EFFECT_UNKNOWN 时先核对实际业务结果，不能通过更换操作号补发。当前只支持管理员提供的受信任服务，stdio 程序以本机用户权限运行。

### 通过 CrossDesk 维护应用 MCP

支持原生复选框的 Windows 受控端可以用结构化状态核对设置。宿主审核配方可指定 `enable={"type":"enable_checkbox","box":[20,96,140,120]}`，坐标应来自目标窗口本次观察。只有唯一、可用、未勾选的标准复选框才能启用。配方仍需区分用户主动停用和受管设置漂移。若无法确认或应用不支持，停止自动操作。重启后核对未决设置只会观察，无须取得输入权。

只有集成了 `desktopApplications` 的宿主支持此配置。先确认受控窗口并登记应用专用的只读身份检查、允许的工具合同、受管设置识别和已批准的启用动作。在 MCP 源中加入 `application` 字段，包含 `mode=custom`、`template=crossdesk_app_mcp`、`recipeRef` 和宿主审核的 `revision`。普通 MCP 源无需此字段。禁止把用户关闭或无法解释的变化判成受管漂移。

首次连接失败时，MAO 会先尝试重连。需要维护时才使用已授权的窗口。每次设置输入后复查画面、身份和工具。人工接管后要明确交还并重新建立绑定。写操作丢失回执时，可通过已登记的只读查询核对原效果键。无法证明已生效时保持挂起。查看 `application.lifecycle` 事件了解原因，避免更换审批号重复提交。

## Registry 常驻进程

`instance list` 查看最近一次观测。使用 `instance stop INSTANCE_OR_STATION` 停用后，常驻工位在服务重启后仍保持停用。`instance restart INSTANCE_OR_STATION` 请求下一轮调度重新启动。工位的 `/factory/state` 在换代时保留。停用前请先确认作业状态。

看到 `reconciling` 时，请保留实例目录和日志，核对原执行主机、监督进程、运行配置及未完成的作业。此状态不能证明进程已经退出。旧版本的本机进程如果没有监督记录，不会自动接管或再启动一份。Windows 常驻主命令由系统作业对象管理。其他平台当前只能确认直接子进程的退出。

健康检查的超时和间隔均默认 30 秒，池化重置默认允许 120 秒。重启退避从 5 秒开始，最多 600 秒。空闲期限默认 600 秒。常驻检查失败时，可在实例错误的 check 字段中查看失败阶段和原因。

常驻 Machine 可省略 runtime.lifecycle 使用默认策略。要在健康检查之前验证应用，先在 runtime.health.probes 中登记允许重复执行的只读探针，再将以下配置放在 runtime 下。每个 step 给出阶段、探针名、下一阶段和超时秒数。不得把有业务副作用的命令当成探针。

```yaml
instance: resident
health:
  probes:
    project: ["check-project"]
    catalog: ["check-tools"]
lifecycle:
  mode: custom
  baseRef: "sha256:9ed7634576696e826f794f3a6f4d202b37d03878a34cd65af6e6ab173050a642"
  mrl: |
    module readiness.
    rel step(stage:string, hook:string, target:string, seconds:int).
    step("attached", "project", "check_tools", 15).
    step("check_tools", "catalog", "probe", 10).
```

## 本机运行

在仓库根目录执行 `bun start`。首次启动在 `.factory` 初始化 SQLite、文件存储和本地保险箱，不安装浏览器驱动。已有 Web 构建时无需全量安装开发依赖。受限网络可以在启动前设置 `BUN_CONFIG_REGISTRY`。切换运行模式无需重新初始化数据。

- 在「设置 → 运行环境」选择本机、Podman 或 Kiri。新工厂默认使用本机，也可通过 `MAO_CONTAINER_RUNTIME` 指定 `local`、`podman` 或 `kiri`。保存后，新启动的源码 Machine、Web Machine 和 Registry 工位使用所选环境，已运行的应用不会自动迁移。已保存的选择优先于环境变量。
- 在选择器下方可管理 Harness 的运行位置、安装和升级，配置厂长与 Operator 的参数和凭据，以及设置 [Machine 应用网关](machine-web-gateway.md)。窄屏上，运行位置和启用开关显示在对应的 Harness 名称下方。设置保存期间开关暂不可用。选择 Podman 或 Kiri 时还会显示对应的引擎和出网设置。
- 点击「编辑厂长参数」可在设置页直接配置厂长。关闭面板后仍停留在原处，尚未保存的运行环境设置会保留，厂长对话不会自动打开。
- 全局切回本机时，已有 Harness 临时在本机执行，原镜像绑定保留。容器模式下可以单独更改某种 Harness 的运行位置。将该行改为本机会同时更新使用它的厂长和 Operator 配置，并清除这些配置的原镜像绑定。
- 脚本 Operator 默认在 MAO 所在主机上执行。启用异步控制面（`MAO_ASYNC_SQL=1`）后，脚本才跟随所选运行环境。
- 本机模式按系统账号权限启动子进程。工位使用独立工作目录、临时文件和邮箱，源码副本与凭据按任务准备。Web Machine 使用本机回环端口。程序仍有该系统账号的文件和网络权限。只运行可信代码。需要硬性网络、文件或资源隔离时，应使用支持这些限制的容器并单独验收。
- 临时命令和 Web 服务随所属控制进程退出，Registry 常驻主进程允许恢复连接。Windows 会核对受管进程组是否已清空，其他平台当前只核对直接子进程。执行节点报告 `stop_unconfirmed` 时请保留原工作目录和监督记录，先核对旧实例，再单独核对业务操作是否生效。
- 选择 Codex 或 Claude Code 时优先复用已有 ACP 程序和 CLI。缺少适配器或 CLI 时按所选 Harness 准备锁定的受管包，JavaScript 入口使用 Bun，无需安装 Node.js。首次安装需要网络。登录、密钥和模型服务需自行提供。仅有镜像的业务需要提供本机可执行入口。自备启动器与业务程序仍可能要求其他运行时。
- DeepSeek 受管 ACP 的可选 PTC 工具使用独立 Bun 进程，无需安装 Node.js。支持逐次执行（`per-call`）、保留内存状态（`persistent-in-memory`）和脚本（`vm-script`）三种模式。所选文件沙箱不可用时，执行会失败。全权限模式下程序拥有当前系统账号的权限。内存预算按进程常驻内存增量定期检查，严格限额请在容器或操作系统中配置。
- 内置浏览器在设置中单独管理，始终在 MAO 所在主机上运行。浏览器工作台、调研和浏览器 Machine 都使用这个浏览器。默认优先使用本机 Chrome 或 Chromium 程序，各账号使用 MAO 独立资料目录，不读取或改写个人 Chrome 默认档案。可用 `MAO_CHROME_EXECUTABLE` 指定程序，按需用 `MAO_CHROME_MAJOR` 固定主版本。无可用浏览器时，默认 `rebrowser` 驱动会独立安装 Chrome for Testing，`MAO_CHROME_CFT_VERSION` 只指定下载版本。Linux 还需要浏览器所需的系统库和可用的沙箱。
- 登录监听使用当前文档的隔离绑定，不调用 `Runtime.enable`。跳转和重载后自动重装，授权或会话恢复检查结束时释放监听。页面主世界不会增加监听变量，浏览器原型保持原样。已授权的页面脚本和显式 CDP 命令保留原有行为。此项减少一处自动化信号，不能保证网站接受自动化访问。
- 可选的 CloakBrowser 驱动通过 `MAO_BROWSER_DRIVER=cloakbrowser` 启用。将 `MAO_CLOAKBROWSER_ROOT` 指向单独准备的安装目录。仓库不增加 CloakBrowser 依赖，驱动包和它的二进制需自行准备。示例安装方式如下。请通过宿主服务的安全环境配置提供有效的 `CLOAKBROWSER_LICENSE_KEY`，不要把密钥写入仓库或前端。启动时若包、许可或二进制不可用会明确报错，不会切换到 `rebrowser`。

```powershell
$browserRoot = Join-Path $env:LOCALAPPDATA 'machine-agent-org\cloakbrowser'
npm install --prefix $browserRoot --no-save cloakbrowser@0.8.1 puppeteer-core@26.3.0
$env:MAO_BROWSER_DRIVER = 'cloakbrowser'
$env:MAO_CLOAKBROWSER_ROOT = $browserRoot
```

- 也可用 `MAO_CHROME_CDP_URL` 接入已启动的本机 Chrome，例如 `http://127.0.0.1:9222`。Chrome 必须显式指定 `--remote-debugging-address=127.0.0.1`、调试端口和一个非默认的 `--user-data-dir`。示例会启动一个独立 Chrome 资料目录，不会打开或接管已运行的默认个人档案。

```powershell
$profile = Join-Path $env:LOCALAPPDATA 'machine-agent-org\chrome-cdp-profile'
& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 "--user-data-dir=$profile" about:blank
$env:MAO_CHROME_CDP_URL = 'http://127.0.0.1:9222'
```

  CDP 模式只接受 `127.0.0.1`，每个 MAO 实例限一个内置浏览器账号。关闭 MAO 只断开 CDP，不会关闭 Chrome。CDP 与 CloakBrowser 不能同时启用。
- 进入浏览器工作台或私人授权页面时默认仅观看。选择「接管」后才能操作页面、回应弹窗和上传文件。空工作台先选择「接管浏览器」才能创建标签。新标签不会继承控制权。操作完成后选择「交还 Agent」或「结束控制」。切换标签、隐藏页面或断线会暂停控制。要让 Agent 继续，请回到原标签重新接管并明确交还。

- 浏览器工作台和登录授权页会按原比例居中显示完整画面。窗口较宽时左右留边，较高时上下留边。二维码保持正方形。点击或滚动留白处不会操作网页。
- Machine 自带源码版本管理可在没有 Git 的环境运行。未装 Git 时，厂长执行轮可下载已登记的公开 GitHub 仓库归档。私有源、其他 Git 主机或外部 Registry 操作可能需要 Git 和相应授权。
- 稀疏编辑时用 `deletedPaths` 明确删除旧文件。文件与同名目录互换时，需列出被替换的文件或旧目录下全部文件。Git 导入、导出和送审保留可执行位。Linux 和 macOS 工作区能提交执行位变更，Windows 工作区沿用基线。Windows 上可用 `git update-index --chmod=+x 文件名` 在推送前明确设置执行位。
- 开发 Machine 时，`machine.dev.checkout` 的 `paths` 可限定检出路径。提交只更新工作区中的文件，删除文件须在 `deletedPaths` 中逐项列出。连续提交时将上次返回的草稿提交作为 `expectedHead`。如遇竞争，请保留候选提交号供厂长审查。迁移旧工厂前请连同 `machine-git` 目录一起备份。
- 维护切换会在恢复副本中转换归档和空仓的 Machine，保留业务状态。若旧仓缺失、提交无效、CAS 校验失败或冻结后表数据变化，禁止激活。请重新核对原始备份，保持工厂停写并重新生成收据。
- 计划内转换完成后，使用完整报告激活。迁移工具会复核业务库、独立的工厂库、保留的 CAS 文件和裸仓内容。遇到旧转换报告缺少校验标记或副本已改变，请从排空的原工厂重新转换。切换前取消的未发 Git 推送仍需重新授权，历史备份中的推送须先核对远端。
- 管理冻结会停止已领取会话的续约和写回，同时阻止命令行向该工厂导入或验收业务，仍允许查阅原有记录。出现 `MANAGEMENT_FENCED` 时请核对当前写入端及待确认操作。激活后重启控制面，旧进程不能自动接管新代次。
- 迁移取消当前冻结代次中尚未领取的 Git 推送。切换后请重新核对远端并授权。历史备份或已派发的未决推送仍需先核对结果。
- 激活共享存储时保留完整的第二版迁移收据和目标保险箱中的迁移校验条目。保持目标数据库地址、对象存储端点、桶和前缀、保险箱地址及挂载点一致。激活会重新读取所有迁移对象并核对保险箱内容，请预留读取时间和流量，在整个维护窗口内禁止其他服务更改这些数据。核对失败时保持停写，检查配置和恢复材料。只有第一版跨存储迁移报告时，请从原冻结工厂重新迁移至空目标。原地维护和旧本机转换仍可使用第一版收据。
- 在设置的「运行环境」展开「Git 连接」。要创建仓库，在「代码仓库」选择「新建」，填写「名称」后点击「新建」或按回车。已有仓库可直接从列表选择，点击「刷新」更新列表。需要客户端凭据时，展开「Git 客户端令牌」设置权限和有效期。请在收起该区域前复制新令牌。
- 要在持有登录的主机上访问 Git，先由主机所有者登记账号和指定仓库的分支，再到「运行环境 → 绑定资源」授权该业务。在「Git 连接」中选仓库，再从「执行位置」选择已授权主机和分支。核对地址、账号和允许动作。拉取与推送分别授权，推送授权不会定时拉取。原授权失效时请刷新并重新选择。只有显式选择「本机」才会切换回本机登录。
- 对接 Git 客户端时，请在提供服务的控制面安装 Git。管理员按权限分仓，调用 `/api/v1/git/repositories` 创建仓库，并通过 `/api/v1/git/tokens` 单独签发令牌。用 `git clone https://管理地址/git/仓库名.git` 访问，用户名可填 `mao`，密码填签发的令牌。令牌只返回一次，默认只读且一天后过期。请勿将令牌写入 URL。向外部远端推送还需单独授权。远端引用变化或无法快进时，进入厂长的冲突裁决会话，核对原基线、目标提交和远端提交。结案前同一远端分支暂缓推送。保留当前状态或要求修订都不会触发推送。请拉取并核对最新提交后，明确发起新的推送。详细字段见 [Git 网关接口](../../spec/system/machine-development.md)。
- 通过受信管理入口配置 GitHub App 或 GitLab OAuth。前者按指定安装和单个仓库签发令牌。后者使用公共应用和 PKCE，在 GitLab 登记回调路径 `/git/oauth/仓库名/callback`，在发起授权的同一浏览器完成登录。集群中需将回调和后续 Git 操作送到登记登录的控制主机。若刷新结果待确认，重新授权后再继续。
- 将 Git 分支交给 Machine 时，先用 `/api/v1/git/import` 导入到 `machine:<Machine ID>`，再用 `/api/v1/git/promote` 提交返回的修订号和最新共享提交号。送审按完整目录比对，Git 中缺少的原文件将列为删除项。厂长需单独审批代码、核对入口授权并发布。普通 Git 推送不会改变已部署版本。
- 向共享存储迁移时，先备份工厂并排空任务，冻结管理写入。配置独立的空目标数据库、对象存储与密钥服务。先用 `factory storage migrate --dry-run --root 工厂目录` 盘点，再去掉 `--dry-run` 复制并核验。命令使用 Bun 内置 SQL 客户端。若迁移中断，保留原环境并换用干净目标库重试。存储指针更新后目标仍冻结，核对旧写端隔离、事务连续性及待确认投递，再激活新代次。重新配对远程主机并按需授权资源和 Git 连接。
- 分库工厂请同时停止两个库的写入。默认合并恢复目录中的 `factory.db` 和 `business.db`，其他路径用 `FACTORY_DB_PATH` 与 `BUSINESS_DB_PATH` 指定。`MAO_SQLITE_DSN` 优先指定源业务库。先按[维护窗口内转换](management-plane.md)转换旧 Machine，并用 `MAO_VAULT_PATH`、`MAO_VAULT_KEY_PATH` 指定单独恢复的保险箱。表结构、主键内容或唯一约束冲突会中止，需先核对两边的数据。
- 迁移会保留厂长和工位的 Harness 配置、保险箱引用、已重置的历史边界及每次运行的原始流程图。仅创建而未允许派发的任务仍需明确授权。原生登录不会随数据复制。若盘点报告配置或计划冲突、缺失凭据、待运行流程图缺失或校验不符，请核对原记录和备份，重新制作一致的副本再试。
- 升级至高可用集群时，目标端的迁移、激活及所有控制面都需设置 `MAO_DEPLOYMENT_MODE=ha`。迁移、激活和启动所有控制面时，统一设置 `MAO_STORAGE_MODE=production`、`MAO_ASYNC_SQL=1`、`MAO_STATE_PROVIDER=postgres` 或 `mysql`、相应 DSN、`MAO_BLOB_PROVIDER=s3` 和 `MAO_SECRET_PROVIDER=openbao` 及服务配置。保存正式迁移命令的完整 JSON 输出到独立的 `migration.json`。确认旧写端隔离及事务连续后，用 `bun --no-env-file tools/management-cutover.ts activate 工厂目录 migration.json --old-writer-isolated --continuity-verified` 在相同目标环境激活。该命令读取进程环境变量，`storage-active.json` 不会自动切换服务配置。请保留原始收据，禁止用事后重新冻结的报告代替。
- 对停止写入的本地工厂或其离线副本运行 `bun run tools/management-retention.ts 工厂目录`，可只读核验 CAS 并查看各类文件占用。默认读 `factory.db`，可在目录后指定其他 SQLite 文件。若多个数据库共用同一目录，分别检查各库。请保留 `unclassified` 下的对象和 `staging` 文件，其中可能有其他数据库或未完成传输仍需要的数据。出现缺失或损坏时先核对原始备份。

## 容器运行时

选择 Podman 时，Windows 或 macOS 上首次创建默认虚拟机时可执行下列命令。已有虚拟机时按需用 `podman machine start` 启动，Linux 本机可直接检查 rootless Podman。找不到可执行文件时设置 `MAO_PODMAN_EXECUTABLE`。

```bash
podman machine init --now podman-machine-default
bun run factory runtime doctor
```

Linux 无桌面部署可安装匹配系统和架构的 [Kiri Lite](https://runkiri.com/releases/) 与 Docker 兼容 CLI。以运行工厂的账号操作。若授权提示文件系统 ACL 不可用，重新登录后再执行后续步骤。WSL 下将工厂根目录放在 Linux 文件系统，确保邮箱目录权限生效。

```bash
sudo systemctl enable --now kiri.service
sudo kiri host-access "$USER"
export FACTORY_ROOT="$HOME/.local/share/mao"
export MAO_CONTAINER_RUNTIME=kiri
bun run factory runtime ensure-ready
bun run factory runtime doctor
bun run backend:dev
```

Kiri 可发现 `/run/kiri/docker.sock` 或 `/var/lib/kiri-daemon/.kiri/run/docker.sock`。自定义时设置 `MAO_KIRI_SOCKET` 和 `MAO_DOCKER_EXECUTABLE`。若 80 或 443 被占用，可在 Kiri 服务环境中设置 `KIRI_HTTP_PORT=18080` 和 `KIRI_HTTPS_PORT=18443`，重启 Kiri 后复查。持久化服务需在服务配置里单独设置相同的环境变量。参阅[部署说明](../../deploy/README.md)。

## Harness 与网络边界

在「设置 → 运行环境 → Harness」中，运行位置为「本机」的行会自动检测当前机器上的程序和受管安装包。点击刷新可重新检查。显示「缺少 ACP」时点「下载」补齐适配器，显示「未安装」时下载所需运行包。检测和下载不会启用 Harness，也不会调用模型。指定路径无效时请先修正路径。

容器行的「升级到最新版」会获取稳定发行版，构建并检查新镜像。升级成功后，后续任务和同一 Harness 的受管厂长、Operator 配置使用新镜像。失败时保留旧镜像。正在执行和已冻结的任务不切换镜像。自备镜像请自行更新摘要。

在「管理 Harness 凭据」中先选目标角色和 Harness，再输入密钥。切换任一项都会清空未保存的密钥，并从对应的共享配置加载模型和服务地址。没有共享配置时两项留空。这里不会修改具名 Operator 配置。清空服务地址并绑定密钥可恢复官方默认地址。

使用自定义服务地址的专用 Codex 工位缺少模型凭据时，会在执行前暂停。请在凭据卡核对工位和专用配置，选择可用的密钥、授权匹配的厂长凭据或填写新密钥。提交后系统唤醒原故障对应的厂长轮次，厂长可以重试原任务。无需再次提交任务。

在厂长或 Operator 配置中修改模型、地址或凭据后，面板会提示「更改尚未保存」并隐藏上次验证结果。保存配置或恢复原值后，才能点击「验证连通性」。验证可能产生模型调用费用。

如果运行记录显示「Codex 会话报告系统错误」，先核对这次调度的 Harness 配置和执行记录。会话号只表示已建立会话。出现「Codex 会话缺少 OPENAI_API_KEY」时，请核对工位选中的配置或授权来源。网站扫码登录需在独立的浏览器授权中完成。

使用自定义上游时，选择或输入上游提供的完整模型 ID。即使 ACP 目录尚未列出，平台也会尝试通过原生模型配置或 ACP 选择目标。若适配器拒绝或返回了其他模型，先升级该 Harness 并核对接口、模型权限。安装成功不代表上游模型已验证。

首次使用旧版受管镜像时，平台会检查 Bun 和 Harness 入口，发现仍依赖 Node 时会重新准备镜像。已固定的镜像及已冻结的执行记录继续使用原摘要。自备镜像如需使用 Objective Worker 的 MCP 桥，请提供 `/usr/local/bin/bun`。DeepSeek 会话迁移也需要镜像内可运行 Bun。

Qwen Code 厂长可使用本配置保存的 API Key。默认通过 `OPENAI_API_KEY` 传给 Qwen，不会使用 Codex 的部署密钥。Codex 厂长验证会忽略平台记录的权限模式。模型必须只回复 `MAO-OK` 并正常结束会话，工具和业务操作需要单独验收。

- 本机执行 `native_host` 使用宿主进程的权限，配置面板隐藏「容器网络」。仅向可信项目开放。项目凭据与模型凭据分别管理。Web 表单可选已有密钥来源或写入保险箱。使用部署凭据时，按[厂长凭据解析规则](../../backend/src/foreman-credentials.ts)设置相应的 API Key 和匹配的 Base URL。
- 厂长可信容器 `trusted_container` 使用带官方 Harness、按摘要固定的镜像。可用 `MAO_TRUSTED_FOREMAN_IMAGE` 提供默认镜像。**厂长容器固定使用「桥接联网」(`bridge`)，此项只读。** 容器不使用宿主网络或宿主引擎套接字。要求离线时需另行实施并验证外部网络限制。
- 工位取消或重试后，旧权限申请及其待办失效。遇到 `PERMISSION_GRANT_SIGNAL_INVALID` 时，重新打开当前工位的等待，核对本次申请的权限和信号编号，再由厂长处理。重复提交已生效的批准不会再次启动工位。
- 普通 Operator 容器未指定网络时使用 `bridge`。可选择 `none` 关闭容器网络，或选择 `egress` 经受限中继连接。中继需要本机 Linux 运行时和包含 Bun 的可信固定摘要镜像 `MAO_EGRESS_RELAY_IMAGE`。核对服务地址及 `MAO_HARNESS_EGRESS_HOSTS` 中的额外主机。检查实际授权和启动记录。

## 处理外部等待与浏览器操作

网站要求登录时，Operator 先检查当前工位可用的同站会话。没有可用会话时，通过 `browser.authorization.request` 发起网页登录，平台直接显示「浏览器授权」卡。请核对站点和用途，在卡片里打开 MAO 浏览器或桌面 Chrome，在网站上完成扫码并确认登录。不要把登录凭据发到对话框。工位可从原标签页继续，其他资源仍缺失时会继续等待。已暂停的业务须手动恢复。

如果卡片提示「等待启用内置浏览器」，点击「打开浏览器设置」即可定位到开关。启用后从待处理事项重新打开授权卡。进入 MAO 浏览器后，在授权栏右侧按需要选择「打开验证页」或「我已登录，继续任务」。窄屏上按钮会换行。要暂时离开可用左上角返回，只有决定终止这次授权时才点击「取消授权」。网站弹出输入框时可按回车提交，允许取消的对话框可按 Esc 关闭。

浏览器启用后，MAO 定期只读检查已打开的工位授权页面，不会刷新网站或延长登录期限。`browser.session.list` 的 `health` 显示本次检查，`lastCheck` 显示最近一次后台检查。页面可达仍需核对登录状态。工位专属账号的原标签丢失且 `recoverable=true` 时，用原 `sessionId` 执行 `browser.session.observe`，平台会在同一账号中重新打开已登记的入口。仅在页面确实要求登录或授权范围需要重新确认时申请授权。遇到站点限制时保留进度并停止。

要区分「页面可达」和「已看到登录标识」，可请厂长用 `browser.authorization.list` 按 `projectId` 和绑定名 `name` 找到当前工位的 `authorizationId`，再调用 `browser.authorization.health`。例如以下规则查找账号菜单中的公开链接与完整文字。

```json
{"projectId":"project-1","authorizationId":"authorization-1","operation":"set","origin":"https://example.com","pathPrefix":"/","selector":"a[href*=\"/profile/\"]","text":"我的主页","exactText":true}
```

仅选择登录后才出现的稳定标识，不填写账号、密钥或个人资料。将示例来源和标识替换为已授权页面的实际值。再次 `set` 更新规则，`get` 查看状态，`clear` 删除附加规则。后两种操作仅传项目、授权编号和操作名。管理员也可通过 `GET /api/v1/browser/authorizations?projectId=...` 查询，向 `POST /api/v1/browser/authorizations/{authorizationId}/health` 提交去掉 `authorizationId` 的同一请求。检查未命中时先核对原页，不据此认定已退出登录。

浏览器重启后，首次观察会等待原标签页的实际文档加载到获准站点。若收到 `BROWSER_SESSION_LOADING`，请稍后在同一会话重新观察，无需因此重新扫码。平台不会重放之前的点击或输入。

申请示例为 `{"name":"SEARCH_BROWSER","entry":"https://example.org/login","purpose":"读取搜索结果"}`。请将地址替换为实际站点的 HTTPS 登录页，移除查询参数和片段。授权后，会话单步和批量填写使用 `{"type":"fill","selector":"#search","text":"示例"}`，也兼容 `value`。Machine 配方使用 `input` 指定输入字段名。邮箱返回 `available` 时使用返回的 `sessionId` 继续操作。该会话仍提示登录时，带上 `reauthorize: true` 和新 `requestId` 重新申请。若还需绑定特定 Machine，请附上 `machineId`。工位技能支持根目录 `SKILL.md`，同一目录中的文件名不能仅靠大小写区分。

普通资源申请会在厂长本轮结束时核对绑定。若申请仍未解决，请核对申请中的资源名、工位与授权状态，再重试原待办。运行启动时已确定交付用的主 Machine。若已换成新 ID，需按新架构重建运行，使用旧名称绑定新 Machine 无法恢复原任务。

Operator 的原生工具只能对当前领取且已有权限的操作申请单次允许。修改只读项目来源会转交厂长审核。收到 `operator-permission-unverified` 时，改用已授权的工位邮箱，或提交具体的沙箱权限申请。看到重复调用提示时，先核对第一次调用的回执。

故障需要等待外部条件时，厂长可在当前故障轮通过 `management.help` 查询 `business.run.wait_external`，填写依赖、唤醒时间与证据变化条件，并核对返回的等待记录。

厂长处理首次故障并修复对应工位后，会在当前会话内按原输入恢复任务。如果只改了脚本或 Harness 绑定，平台会尝试定向重试。如果改了主 Machine、工位职责或设计，平台会检查能否安全重建。厂长已安排复查、存在待确认事项或已处理恢复时，不会再自动启动一次。重试或重建仍失败时，厂长需重新判断原因。

遇到已经开始的 Machine 调用、可能改变网站状态的操作或结果不明的请求，平台会保留故障，避免重复执行。即使正式产物为零，也要先核对原调用和外部结果。厂长会话结束后，请在关联运行中查看业务验收状态。只有新任务实际交付并通过验收，原故障才会标为已验证。

如果平台上次因 `RUN_REBUILD_UNSAFE` 拒绝重放，且该工位仍有执行风险，仅更换主 Machine 等配置不会让厂长再次收到同一故障。原故障仍待处理。已登记的复查和后续人工答复仍按原流程处理，独立启动的新任务不会自动销掉旧故障。

Operator 用 `browser.session.list` 找到授权会话，带上 `sessionId` 查询 `browser.session.capabilities`。网页 Machine 则用 `machineId` 查询 `machine.browser.capabilities`。按 `actions` 中的完整操作名和 `required` 调用。恢复暂停的 Machine 时请沿用原请求编号和输入。

在授权会话或等待接管的网页 Machine 上，`browser.session.observe` 和 `machine.browser.observe` 保留当前页面结构 `page`。宿主通过 `browserPerception` 接入 MCU 原生视觉模型并授权后，普通观察默认附带 `perception`，其中 `source: "fused"` 表示融合网页结构和视觉结果。可用它核对工具栏和画布区域。匹配到网页控件时，`index` 对应 `page.elements` 的下标，可同时读到已核准的标注。感知对象标有 `can_act: false`，操作仍走原有授权流程。未启用、未获准或页面出现验证码时，普通观察不附加该视图。

脚本用 `const tab = browserPage(target)` 绑定原目标。调用 `await tab.observe()` 读取完整结果，`await tab.snapshot()` 仅返回 `page`。只需当前网页结构时用 `await tab.observe({source: "browser"})` 跳过 MCU 采集。直接调用邮箱时将同样的选项放在 `perception` 字段中。

从返回的 `perception` 取出 `viewId` 和 `frame`，用 `await tab.observe({source: "vision", viewId, frame, details: true})` 复读同帧视觉细节。`perception.retained` 为真时，只有 `perception` 对应历史画面，`page` 仍是当前页面。细节和裁图要求 `quality: "exact"`。取得独立像素授权后可加 `region: [left, top, right, bottom]`，按原图像素计，右、下边界不包含在内。相对当前尝试邮箱的 PNG 路径见 `perception.attachment.path`。

复读不会延长保留期，也不会把当前标注套用到旧帧。请在同一尝试、原授权会话或暂停调用、原标签页和文档内使用。遇到 `BROWSER_PERCEPTION_EXPIRED` 时重新观察，`BROWSER_PERCEPTION_DENIED` 时停止读取受限画面。不要用历史帧标注当前控件或确认业务结果。

宿主启用控件经验后，读取页面可在 `page.elements[i].annotations` 中看到已核准的用途、适用条件和核验方法。记录限定在当前业务系统、项目、工位与站点。再次领取任务时可以复用这些记录。执行期间仅当前获授权的任务可以读写，暂停时停止访问。普通观察不会主动发消息，也不会替你点击。仍应核对实际业务回执。

宿主可以选用 Rust 图标匹配。启用前须指定可信动态库，分别授权图标读取和经验采纳。只有能与页面正文分离、具备实际控件框且处于允许范围内的图标才适合提取原型。图标移位后仍可能匹配。出现相互矛盾的解释或视觉证据不足时，请重新查看当前画面。

为陌生图标补充说明时，在原授权会话或暂停的 Machine 上调用 `observe` 并传 `forAnnotation: true`。使用返回的 `annotationVersion` 和从零开始的控件下标 `index` 调用同范围的 `annotate`。脚本可用 `browserPage(target).annotationBasis()` 和 `annotate(annotation, { annotationVersion, index })`。首次写入用 `revision: 0`，更正时沿用回执里的 ID 与修订号。只填写可复用的说明，切勿写入页面正文或私密资料。候选须经宿主审核，撤销时传 `{id, revision, revoke: true}`。详见[控件标注字段和授权范围](../../spec/system/browser-machines.md)。

同步和异步宿主可通过 `desktopPerception` 开启桌面观察。获准的 Operator 和脚本可向邮箱发送 `desktop.observe`，参数为宿主分配的 `surfaceId` 和可选的 `perception`。只使用本次授权给出的标识。接口不接受连接地址、目标覆盖或输入动作。桌面只支持默认来源 `vision`，返回 `{perception}`。

脚本从 `machine.mjs` 导入 `desktopSurface`。用 `const desk = desktopSurface(surfaceId)` 绑定目标，先调用 `await desk.observe()`，从返回的 `perception` 取得 `viewId` 和 `frame`。用 `await desk.observe({viewId, frame, details: true})` 复读细节，不重新截图。加上 `region` 读取裁图需独立像素授权，坐标和附件路径与网页感知一致。

### 使用 V6.1 就绪页和变化摘要

浏览器感知在本机使用无损快速截图。连续观察仍会重新采集视口，画面和布局都未变时可以跳过重复解码。快速编码可能增加本机传输的 PNG 字节数，普通截图附件的编码方式保持不变。无需调整脚本或开启额外图片授权。

宿主按来源选择开启持续感知，例如 `continuous: { intervalMs: 100, maxAgeMs: 300 }`。第一次授权观察后，工作区会在空闲回收前定期检查画面。后台只预生成只读结构。撤权、页面变化或来源切换会停止旧观察。脚本不能自行开启采集。

用 `await desk.observe({ since: { viewId, frame } })` 或同样的浏览器观察参数请求变化。传入上次实际收到的页面标识。若有 `perception.delta`，按 `changes` 标注的顺序读取变化行，并按 `retained` 更新已轮换的引用。未返回增量时使用新的完整页。详情和裁图另按原帧单独请求。`timing` 可区分采集年龄、请求等待和预生成命中。动作前必须重新核验目标，首次画面变化不能证明操作成功。详见[浏览器与桌面接口](../../spec/system/browser-machines.md)。

宿主支持整帧像素比较时，连续两次成功的新观察均为精确帧，且视图和尺寸相同，第二次结果可带 `perception.pixelChange`。`previousFrame` 指向上次成功的新观察。`status` 为 `unchanged` 时，即使模型识别出的控件数量变了，两次画面的 RGB 仍完全相同。`changed` 只表示画面有变化，判断操作是否成功还需核对预期结果。历史复读不参与比较。字段缺失或状态为 `unknown` 时，无法据此判断画面是否变化。

历史仅在同一尝试、桌面标识、连接和授权代次内可用。脚本接手后先重新观察。遇到 `DESKTOP_PERCEPTION_EXPIRED` 时获取新帧，`DESKTOP_PERCEPTION_DENIED` 时停止读取，`DESKTOP_PERCEPTION_BUSY` 时等待上次读取结束。遇到 `DESKTOP_PERCEPTION_INVALID` 时检查参数，`DESKTOP_PERCEPTION_UNAVAILABLE` 时核对宿主服务状态。

桌面经验默认关闭。宿主授予 `experience: "read"` 或 `"write"` 后，在最新的 `exact` 帧上观察且不指定 `region`，可从匹配对象或显式细节的 `annotations` 读取已核准的经验。`matched_details` 和 `objects[].details` 中没有 `ref` 的匹配项只供参考。要给其中的图标补充说明，先用 `details: true` 展开并核对对应的 `ref`。标注是参考数据，不能据此执行输入、导出像素或确认业务结果。

只有 `experience: "write"` 允许提交、纠正或撤销。新建或更正前，请在取得写入权限后重新观察。用 `await desk.annotate(annotation, {viewId, frame, target})`，其中 `target` 是最新精确帧中已展示的 `objects[i].ref` 或 `details[i].ref`。直接调用邮箱时发送 `desktop.annotate` 和 `{surfaceId, viewId, frame, target, annotation}`。标注字段与[网页标注](../../spec/system/browser-machines.md#55-读取时附带控件经验)一致，只写可复用的用途、条件和核验方法。新建用 `revision: 0`，更正用当前修订号并重新核对画面。回执为 `{id, revision, status}`。宿主通过 `approveExperience` 明确批准后，记录才可作为 `verified` 回填。保留为 `candidate` 的记录不能覆盖已核准的经验。撤销用 `await desk.annotate({id, revision, revoke: true})`，无需帧号或目标。撤销后的 ID 不能复用。

如果视频中的装饰图案被误识别为控件，确认后可用同一写入方式提交 `kind: "hallucination"`，说明适用场景及复核方法。仅桌面支持，宿主会话须显式启用 `supportsNegative: true` 并核对当前图标、上下文及外围布局。审核通过且匹配唯一时，当前观察会隐藏误检行，`perception.suppressed_count` 给出本次隐藏数量。与正向经验冲突的行、有子节点或挂载细节的容器仍然可见。隐藏引用不能用于新标注。发现误判时用原记录的 ID 和当前修订撤销，再复读画面。历史和获准的区域裁图仍然可用。

撤销最后一条已核准记录后，下次授权读取当前精确帧时，已启用误检反馈的匹配器会收到空候选列表，以便清除本地跟踪状态。MAO 忽略匹配器针对空列表返回的任何命中。

每个桌面分区最多核对 256 条已核准记录。达到 257 条后，窗口外可能有相反证据，MAO 会保留全部对象，只匹配最近 256 条中的正向说明。已核准记录降至 256 条或以下后，下次读取即可恢复误检过滤。

当前桌面会话可复用 ID、修订和存储内容均未变化的解码结果。每次读取都会重新核验授权。若匹配期间已核准的记录集合或修订发生变化，MAO 在本次读取中保留全部对象。正向说明也须经复核确认修订仍然有效才会返回。

启用 `supportsNegative: true` 的宿主可同步实现 `acceptsNegative(id, revision, iconGroup)`。返回 `true` 表示本次需要匹配这条已核准的误检记录。省略该接口时，宿主仍会收到所有符合条件的误检记录。跳过的记录仍计入容量上限和修订复核，正向经验不受预筛影响。

宿主通过 `DesktopExperienceStore` 按业务系统、项目、工位和稳定的 `surfaceId` 跨会话保存经验。切换应用时须重新核验授权。用 `saveObserved` 在写入前复核画面版本。授权覆盖图标周围时，宿主还可保存外围描述符 `surround`，读取时须同时匹配外围布局。误检反馈必须提供此描述符。只有图标原型和上下文摘要齐备且经过复核的记录才会出现在匹配候选中。不同应用及网页的记录分别保存。详见[桌面经验分区](../../spec/system/browser-machines.md#57-桌面宿主的经验分区)。

调研公开 HTTPS 页面时，Operator 可以省略 `accountId` 调用 `browser.research.open`，将返回的 `id` 用作 `sessionId`。通过 `browser.research.step` 执行顶层页面脚本时，从 `value` 读取当次结果，默认上限 512 KiB。请让脚本同时返回页面网址、稳定条目标识和可核对的链接。只有页面明确显示回复关系时才记录父项，避免按显示顺序猜测。页面跳转或重新加载时，先重新观察，核对上次操作是否生效。指定账号、指定页面框架或使用 CDP 时只返回快照。完成后调用 `browser.research.close`。

## 使用 V6.2 感知租约与条件执行

在本机 Operator 的 `productionTask.mcu.operations` 或 `operator.task.get` 返回的 `mcu.operations` 中检查可用操作。宿主还需提供当前尝试获准使用的 `surfaceId`。看不到目录时，先确认宿主是否开启 V6.2。原有 `desktopSurface`、`browserPage` 及 V6.1 就绪页继续按原方式使用。

### 先观察，再决定是否执行

下面的脚本在本次工位邮箱内观察一个已授权来源。调用方传入宿主给出的来源标识和类型。按需读取用 `on_demand`，需要在两次调用之间保持观察时可申请 `continuous`。后者需要持续观察授权。

```js
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const client = join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")
const { mcu } = await import(pathToFileURL(client).href)

export async function inspectSurface(surfaceId, kind = "desktop") {
  const surface = { surfaceId, kind }
  const { leaseId } = await mcu.perception.start({
    ...surface, mode: "continuous", purpose: "inspect-toolbar",
    focus: ["toolbar", "active-dialog"], durationMs: 60_000
  })
  const target = { ...surface, leaseId }
  let failure
  try {
    const view = await mcu.observe({
      ...target, consistency: "fresh", includePage: true,
      freshness: { maxPixelAgeMs: 150 }, timeoutMs: 1_000
    })
    if (view.status !== "ok") return { ready: false, status: view.status }
    if (view.blocked || view.continuityGap || view.pendingChanges) {
      return { ready: false, status: view.status, events: await mcu.events.read(target) }
    }
    return { ready: true, page: view.page, freshness: view.freshness }
  } catch (error) {
    failure = error
    throw error
  } finally {
    try {
      await mcu.perception.stop(target)
    } catch (error) {
      if (failure) throw new AggregateError([failure, error])
      throw error
    }
  }
}
```

本例退出时关闭租约，返回的页面只供阅读。浏览器调用传入 `"browser"`，使用宿主登记的浏览器来源。默认读取包含 `summary`，需要完整结构时再像示例这样指定 `includePage: true`。只需一个已核准区域的图片时，有像素授权的调用方可加 `image: {relevant: true, level: 3, regions: [{ref, box}]}`，使用当前来源核准的引用和边界。重复画面或图片超出预算时可能省略图片。

日常观察可省略 `includePage`。当 `view.summary.tail` 非空时，用 `JSON.parse(view.summary.tail)` 查看初始结构、变化和待处理事件编号。`revisionChanged` 表示同一帧的修订发生变化。`baseline: "reset"` 时依据当前结构重新判断。`omitted` 大于零时可缩小关注范围，不能将未展示项当作没有变化。

示例中的时间为请求参数，实际新鲜度由驱动回执给出。`latest` 用于普通查看，`fresh` 要求满足指定的年龄限制。`afterAction` 带原 `actionId` 及所需证明，例如 `require: ["captured_after_dispatch"]`。这只能证明取图与派发的先后顺序。

需要继续工作时，在关闭租约前完成以下操作。

1. 用 `mcu.perception.status(target)` 查看期限、调度计数和监听状态。用 `mcu.perception.update({...target, focus: ["export-progress"]})` 调整关注点。暂停和恢复用 `pause`、`resume`，更换意图或恢复后重新观察。同一决策的观察、监听详情、事件、经验与局部图片共享预算，切换来源或重复请求不会增加额度。暂停或额度不足时 `watch.detailsOmitted` 提示仅保留必要状态。
2. 等待导出时用 `mcu.watch({...target, watch: {timeoutMs: 45000, stallTimeoutMs: 10000, completion: {onTargetClosed: "verify-output"}}})`。按 `mcu.events.read(target)` 返回的事件 ID 去重。处理完连续的一段后调用 `mcu.events.ack({...target, through})`，其中 `through` 是已处理的最后一个序号。出现缺口时先核对遗漏区间。若 `summary.pendingEventsOmitted` 为真，另读事件。`more: true` 时按已交付的 `lastSequence` 继续读取。额度不足时保留事件，待下一决策再读。`preview: true` 只能提示阻断，不能用来确认。若单项详情超出整轮上限，返回的精简记录带有序号及 `detailsOmitted: true`，需先单独核验。目标窗口关闭后还要核实产物。
3. 需要输入时先取得独立授权。查看 `mcu.perception.status(target)` 的 `capabilities`，先核对 `supportedActions`、`supportedEvidence`、`maxSteps`、`maxInputSteps` 和 `maxDurationMs`。未开启动作期监控时，单份计划最多含一个输入步骤。确认观察未阻断、没有缺口和待处理变化，用本租约观察中的 `scope` 和 `decision` 作为计划的 `scope` 和 `basis`。把通过宿主条件检查的计划交给 `mcu.execute({...target, plan})`。`supportsAsync` 为真时，长任务可使用 `mcu.executeAsync`，保存 `executionId`，用 `mcu.execution.status({...target, executionId})` 查看进度或用 `mcu.execution.interrupt` 请求中断。
4. 发生接管、超时或返回 `unknown` 时停止新输入。取消脚本等待不会撤回已派发动作。重新取得授权、核对来源与未决日志后，在 `supportsRecovery` 为真时用 `mcu.recover({...target, recovery: {segmentId}})` 请求原执行段对账。结果不明时交由人工核验，禁止重新发送原动作。

如有可复用的已核实经验，在执行空闲且已取得有效观察时调用 `mcu.experience({...target, experience: {experienceId, version}})`。`unavailable` 时重新核对版本和当前画面。返回 `planSuggestion` 时先检查目标和条件。建议本身不授予输入权限。

### 在当前桌面租约内纠正区域

V6.2.1 的 `mcu.correct` 适用于已经授予 `observe` 与 `annotate` 的桌面租约。保持租约开放。若默认摘要中已给出当前目标的 `ref`，可以使用该引用。需要检查完整结构时，先用 `const view = await mcu.observe({...target, consistency: "fresh", includePage: true})`。看清区域后，从同一份 `view.page.objects` 中选出已核对的 `ref`。下面的函数只提交一次名称更正。

```js
async function nameRegion(mcu, target, view, ref, name) {
  if (view.status !== "ok" || view.blocked || view.continuityGap || view.pendingChanges) {
    throw new Error("Observation unavailable")
  }
  const matches = view.page?.objects?.filter(row => row.ref === ref)
  if (!ref || matches?.length !== 1) throw new Error("Check the region again")
  return mcu.correct({
    surfaceId: target.surfaceId, kind: "desktop", leaseId: target.leaseId,
    frame: view.page.frame, structureRevision: view.structureRevision,
    change: { op: "update", target: ref, name }
  })
}
```

示例中的 `frame` 取自 `view.page.frame`。使用精简摘要时取 `JSON.parse(view.summary.tail).frame`。两者都要配合同一次观察的 `view.structureRevision`。不要使用 `frameId`、槽位编号或截图坐标代替引用。成功时保存回执的 `structureRevision`。用同一租约重新请求 `fresh`，核对目标位置、名称和当前修订。遇到 `PERCEPTION_CORRECTION_STALE` 时先获取新观察，不能重放旧请求。

在 `summary.tail` 的变化项中，`sources` 指出支持当前标注的修订，`name` 和 `purpose` 表示名称和用途。展开页的 `active` 和 `suspended` 可用于区分仍有效和暂时挂起的修订。摘要可能因预算省略名称。先核对完整结构，再判断标注有没有丢失。即使写入结果不明也须重新观察，不要沿用旧计划或重发纠正。

漏检用 `add` 和原图的 `box`，误检用 `hallucination` 和当前 `target`。撤销时在新观察的帧号与结构修订下提交 `change: {op: "revoke", revision: savedRevision}`，其中 `savedRevision` 在原画布内取本租约先前签发的纠正修订号。更正不会授予输入权。旧版 `desktop.annotate` 继续用于控件经验。详见[区域纠正字段与限制](../../spec/system/perception-runtime.md#56-桌面区域纠正)。

宿主启用 `visualExperience`，且租约另有像素、经验和持久化权限时，系统会把有可信图标和周边证据的纠正登记为本项目的候选。宿主通过 `approveExperience` 独立复核后，同一账号、工位和桌面上的后续会话可用 `includePage: true` 查看唯一匹配的 `page.objects[].annotations`。替换会使旧记录失效，新记录需要重新复核。撤销会清除对应经验。纠正成功只确认当前结构已修改。项目经验不包含原图，不用于训练，不授予输入权限。

#### 教一次相对位置

若按钮随聊天气泡变宽而移动，在具备像素权限时，把同帧原图的气泡框和按钮框一起交给宿主。示例中按钮跟随气泡顶部中央，图标可以还没有区域引用。

```js
const view = await mcu.observe({ ...target, consistency: "fresh" })
const receipt = await mcu.correct({
  ...target, frame: view.summary.frame, structureRevision: view.structureRevision,
  change: { op: "relate", anchor: bubbleBox, box: copyBox, name: "复制",
    alignX: "center", alignY: "top" }
})
const next = await mcu.observe({ ...target, consistency: "fresh" })
```

先看 `receipt.relation.state`。只有 `verified` 表示模型已确认当前按钮，`no_model` 表示重查仍没有命中。再看 `storage`，`lease` 只在当前租约有效，`project` 可在原项目的相同授权上下文自动复用，`none` 表示未保存。之后直接看 `next.relations`。没有结果时不能按预期位置猜测。多行同名时仍要核对具体消息。撤销用新观察的帧与版本提交 `change: {op: "unrelate", id: receipt.relation.id}`。详见[组件关系](../../spec/system/perception-runtime.md#组件关系)。

第二版宿主支持嵌套部件。给 `relate` 加 `part: "region"` 可从实体内部选择一个区域。点、线段和多边形用 `point`、`segment`、`polygon`，并在 `points` 中给出原图坐标。可用 `parents` 从内向外指定父框，`peers` 指定相邻参照。教学和撤销后，即使屏幕不变也要使用新修订。

若控件只在悬停后出现，在显现后教学并传 `reveal: "hover"` 和实际触发框 `trigger`。持续感知会在下一次正常决策中按预算附带关系。`latent_role` 仅表示显现条件，`selection` 表示只读选区。先经授权触发，再观察当前目标及可用性。只有 `instance: "verified"` 确认跨帧身份，动作仍须单独授权。

第二版拓扑会话默认在常规步骤只附加结构变化、关系和实例状态。初次观察、界面大幅变化、标注修订、歧义和定期复核可附同帧图。需要补看图片时，按当前观察的 `pairedImageRead` 请求。逐步纠错任务可由宿主指定 `contextImagePolicy: "paired"`。宿主拒绝晋升为项目经验时，已获授权的本地规则仍可在当前租约使用。

#### 桌面画布变化后如何继续

桌面宽高或画布代次 `epoch` 改变，或出现 `reset`、连续性缺口时，即使租约未变，也要丢弃旧计划、区域引用和图片编号。重置页带 `blocked: true` 和 `continuityGap: true`，只供阅读，不含图片和动作证明。此时 `latest` 不能解除阻断，`afterAction` 返回 `unknown_action`。再调用 `await mcu.observe({...target, consistency: "fresh", includePage: true})`。确认状态为 `ok`，没有阻断、缺口和待处理变化后，再核对目标、申请图片或准备新计划。

若宿主已将本租约的标注迁移到新画布，撤销时使用新修订号。它必须高于旧画布修订上界、仍处于 `active`，并且已在摘要变化项的 `sources` 或展开页的 `active` 中展示。宿主私下核对迁移关系。同名区域、旧编号或仅挂起的修订都不够。遇到 `PERCEPTION_CORRECTION_STALE` 时重新观察，不要猜测修订号。

### 等待事件后继续原会话

只有可恢复原会话的本地 Harness 才能请求自动唤醒。检查任务中的 `mcu.waitForWake`，只有值为 `true` 时才登记自动等待。脚本工位可使用普通监听。下面以已启动的长时间导出为例。为 `target` 单独申请持续时间超过 11 分钟的 `watch` 租约，不能沿用上面的 60 秒只读示例。按任务的实际进度周期设定停滞时限。

```js
await mcu.watch({
  ...target, waitForWake: true,
  watch: {
    timeoutMs: 660_000, stallTimeoutMs: 120_000,
    notify: ["VERIFIED", "FAILED", "TIMEOUT", "STALLED", "OBSERVATION_LOST"],
    completion: { onTargetClosed: "verify-output" }
  }
})
```

一次任务尝试只登记一个自动等待。登记成功后结束本轮推理，保持租约开放。同一轮内已确认终态时无需再次等待。收到 `perceptionWake` 后，按其中的 `surfaceId`、`kind` 和 `leaseId` 重新组成 `target`，读取并处理事件，核实相应产物。通知中的 `through` 只指明唤醒范围，仍要按实际已处理的连续页确认。若有缺口、撤权或会话不匹配，先停止输入并对账。若需继续等待，处理并确认本次事件后重新登记。任务结束后再关闭租约。

### 宿主接入

宿主在 `createApp` 或 `createAsyncApp` 的选项中传入 `perceptionRuntime`。用 [PerceptionRuntime](../../backend/src/perception-runtime.ts) 绑定可信的 `host.open`、`authorize` 和 [PerceptionEventService](../../backend/src/perception-events.ts)。同步存储使用 `SyncPerceptionEventStore`，异步存储先等待 `AsyncPerceptionEventStore.initialize()`。使用持久状态库保留待确认事件。只读宿主可以拒绝所有输入。开放执行前再配置计划审批、独立恢复审批和真实驱动的持久日志，同一输入设备的所有别名共用控制域。运行时不会自动连接本机桌面。驱动会话未声明 `capabilities` 时只读。自动唤醒要求宿主提供 `wake` 并授予持久化权限。

下面的同步示例从仓库根目录导入模块。`options` 沿用现有应用选项，`db` 是宿主管理的持久 `StateDatabase`。驱动、授权函数、审批服务由可信宿主提供。

```js
import { createApp } from "./backend/src/server"
import { PerceptionRuntime } from "./backend/src/perception-runtime"
import { PerceptionWakeScheduler } from "./backend/src/perception-wake"
import { PerceptionEventService, SyncPerceptionEventStore } from "./backend/src/perception-events"

export function connectPerception(options, db, host, authorize, approval) {
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db))
  const wake = new PerceptionWakeScheduler(db, events)
  const perceptionRuntime = new PerceptionRuntime({ host, authorize, events, wake, approval })
  return createApp({ ...options, perceptionRuntime })
}
```

需要图片或经验时分别配置 `images`、`experience`，并授予相应权限。声明 `metered: true` 的驱动在每次采集或推理前先向 `control.charge` 申请额度，未获批准时停止操作。通过 `tracing` 注入计时适配器后，由宿主在实际提交和交付时记录起止时间。离线估算与实际费用分开统计。

参见 [V6.2 组件规范](../../spec/system/perception-runtime.md)和[验收矩阵](perception-acceptance.md)。从仓库根目录运行[模拟驱动](../../backend/tests/perception-runtime.test.ts)与[工位邮箱](../../backend/tests/operator-perception.test.ts)离线用例。

```sh
bun test --no-env-file ./backend/tests/perception-runtime.test.ts ./backend/tests/operator-perception.test.ts
```

## 重试 Machine 调用

若执行后登记中断，请用原 `machineId`、`tool`、`requestId` 和输入重试。核对回执中的 `originalAttempt` 与 `replayed`。输入、版本或权限发生变化时，应先查原业务记录，确认需要重新生产后再使用新请求编号。共享工具的 `productScope=caller-project` 表示产物归当前工位项目，`output-only` 只提供普通返回值。

对会改变外部业务状态的工具，请在 `effects` 中声明 `write`，并为每个业务动作固定一个 `requestId`。收到 `AUTHORED_MACHINE_OUTCOME_UNKNOWN` 时，先用只读查询核对原操作是否生效。不要通过改工具名、换请求号或重新点击来补发。

## 共享访问

默认仅用于受信本机。未配置认证时，回环主机请求可获得管理员权限。对外开放或设置反向代理前启用 TLS 与认证，并限制管理端口。

1. 为管理 API 配置 `MAO_AUTH_TOKEN` 和独立的 `MAO_CSRF_TOKEN`。读请求使用 `Authorization: Bearer …`，写请求还要带 `x-mao-csrf` 并满足来源检查。[Web 客户端](../../frontend/src/api.ts)可从运行时变量 `__MAO_AUTH_TOKEN__` 和 `__MAO_CSRF_TOKEN__` 取值。按用户安全下发，避免把共享密钥打进公开前端。
2. 多用户场景可设置 `MAO_AUTH_SCOPES_JSON`，以令牌为键，值包含 `role`、`business_systems` 和 `projects`。配置后优先使用这张表，回环请求也要认证。保留 CSRF 配置。角色可选 `admin`、`foreman`、`operator`、`viewer`，管理员可跨范围访问。
3. 按需授权生产单元或项目。项目权限不能替代整条业务系统的管理授权。写入入站路由、控制请求和配置 Webhook 时检查目标业务系统及角色。Web Machine 的入口和凭据另见[应用网关](machine-web-gateway.md)。

入站请求按路由限制最近 60 秒内的新请求数，重启后继续计数。重发请保留幂等键和原始正文，原样重发不重复计数。修改正文须使用新的幂等键和事件标识，否则会收到 409。收到 429 后请等待窗口释放再试。「最近投递记录」按创建时间倒序显示最新 8 条。

同步模式下，日志列表和实时事件流使用相同的权限规则。项目授权可以查看该项目的日志。普通事件明确标注业务系统或仅标注运行时，需要对应业务系统的授权。

## 厂长环境阻塞

默认同步模式下，运行环境未就绪时，厂长消息保留在队列中。无需重复提交。可以在轮次的 `runtimeBlock` 查看阻塞检查次数、首次和最近一次阻塞时间。恢复后由原轮次继续执行。

本机厂长在长时间分析、等待工具和跟踪验收期间会持续续期。`MAO_FOREMAN_CLAIM_TIMEOUT_S` 默认 900 秒，表示失去续期后可等待的时间。正常工作超过 15 分钟仍由原轮次继续处理。

订阅 `foreman.failed` 可在首次阻塞、原因或执行模式变化、恢复后再次阻塞时收到通知。连续重试同一阻塞时只更新统计。通知只发给归属明确的业务系统及匹配的项目订阅，全局会话不外发。

镜像准备失败后，重复检查相同原因时不重复写入 `harness.image.waiting`。同步派发仍会在 5 秒后重试。异步模式首次准备受管镜像失败后，满 60 秒的下一次轮询可再次尝试。即使没有新的等待日志，重试也会继续。

## 状态、文件和密钥

本地 `FACTORY_ROOT` 默认是 `.factory`。默认状态库为 `factory.db`，文件在 `cas/`，保险箱使用 `vault.json` 和 `vault.key`。保护整个目录和备份，勿提交到仓库。单独复制数据库会遗漏文件和凭据。

| 配置 | 本地默认 | `MAO_STORAGE_MODE=production` 默认 |
| --- | --- | --- |
| `MAO_STATE_PROVIDER` | `sqlite` | `postgres`，也支持 `mysql` |
| `MAO_BLOB_PROVIDER` | `local` | `s3` |
| `MAO_SECRET_PROVIDER` | `local` | `openbao` |

`MAO_ASYNC_SQL=1` 选择异步控制面及 Bun.SQL。生产环境的 PostgreSQL 或 MySQL 必须启用它，并配置 `MAO_POSTGRES_DSN` 或 `MAO_MYSQL_DSN`。按所选提供方准备 [S3](../../backend/src/storage-s3.ts) 的端点、桶和访问凭据，以及 [OpenBao](../../backend/src/storage-openbao.ts) 的地址、认证和挂载。切换配置前先备份并在隔离目标演练恢复。[存储命令](cli.md)可检查当前环境。

```bash
bun run factory storage status --json
bun run factory storage verify --json
```

## 试运行私有 Machine 修订

开发型 Operator 修改自己负责的文件后，使用 `machine.dev.commit` 返回的 `revisionId` 调用 `machine.call`。回执中的 `trial=true` 表示本次使用独立测试状态，不能计入生产验收。试运行不会连接已发布 Machine 的 PostgreSQL 数据库。通过验证后仍需走厂长发布流程。

若收到 `MACHINE_REVISION_STALE`，请用 `machine.dev.checkout` 重新检出最新基线，合并改动后提交新修订。若收到 `MACHINE_REVISION_FORBIDDEN`，请检查当前工位是否为修订所有者并仍有开发权限。

## 工位等待处理

厂长处理资源申请后，聊天和时间线会显示工位的实际状态。看到「仍在等待资源」时，请在关联运行中核对当前申请和授权卡。看到「已重新排队」时，请等待工位执行和业务验收。业务暂停时，资源就绪后仍需手动恢复。

即使厂长轮次已结束，仍可在有效的「浏览器授权」卡中完成登录。若重启后看到「请打开登录页，完成后回到这里确认」，用原卡打开登录页，完成登录后返回原卡点击「我已登录，继续任务」。无需再次提交采集任务。登录成功后若工位仍在等待，请查看主 Machine 是否就绪、绑定是否变更。解决后可重试原待办。

主 Machine 绑定变更后，如果平台已按当前架构重建运行，厂长会给出新运行编号。原运行保留历史记录，状态为已取消。请按新编号跟进产物，只有与原验收要求匹配的交付得到确认后，平台才会报告业务验收已通过。

Operator 的 `question` 默认等待厂长处理。仅通知时请显式设置 `requires_action=false`。脚本可输出单行 `{"type":"mao.signal","kind":"question","summary":"请选择币种","requestId":"invoice-currency"}`。同一尝试重发同一问题时沿用原请求标识。缺少摘要或信号字段冲突时，按回执中的字段名修正请求。

厂长有已确认的决定时，可用 `business.question.answer` 提交 `signalId` 和 `value`。需要用户选择时，通过 `operator.signal` 转交原 `signalId`、选项和自定义规则。只有关联原问题的回答才会恢复工位。Operator 在下一次输入的 `questionAnswers` 里读取答案和来源，在 `previousOutputs` 里读取先前产物引用。每道新题使用独立的 `requestId`，重发已答请求会返回原答案，厂长无需再次暂停。

取消运行或重试进入新尝试时，旧尝试的待答问题和澄清卡会同时失效。若仍看到旧卡，请刷新待办列表，按当前请求作答。

仅取消厂长轮次时，工位会保留原等待。请从已取消的轮次中重新提交，再使用新卡回答问题或办理权限。取消接口返回 `retryAvailable`，可重试时向 `retryPath` 发起 `POST` 请求，不可重试时查看 `retryReason`。

## 投递故障

在「入站与交付」核对订阅事件、目标、项目范围和尝试次数。密钥缺失也会消耗尝试次数。按 `x-mao-event-id` 核对接收方记录，避免重复处理。HMAC 模式下，接收方用共享密钥对 `x-mao-timestamp` 的值、一个英文句点及原始请求体依次计算 HMAC-SHA256，与 `x-mao-signature` 中 `sha256=` 后的十六进制摘要比对。Bearer 模式核对授权头。

订阅 `delivery.completed` 或 `delivery.failed` 时，只转发原始投递的一层结果。结果通知自身的投递不会继续产生下一层通知。

[指南目录](README.md) · [备份与归档](business-archives.md) · [业务数据资源](business-data-resources.md)

## Operator 如何复用工作程序

开始生产时，Operator 先核对已挂载技能的适用范围和授权。需要判断时也可复用只读辅助脚本。由本工位要求与冻结契约决定判断标准、例外和交付条件。仅运行测试文件不能验证生产流程。

若保存或启动时报 `OPERATOR_SKILL_SYNTAX_INVALID`，请检查脚本是否把整份源码的换行重复转义成了字面量 `\n`。保留字符串中的合法转义。历史版本的 `operator-skills.json` 会在 `repair.files` 列出要检查的文件。工位离线验证后，使用原 key 和完整文件集保存新版本。原文件保持不变。

工位可把可重复的操作及其适用条件保存为私有技能。首次执行可以直接使用本轮草稿。后续独立运行试用并通过业务验收后，工位才会把它作为稳定版本复用。纯文字经验也可以保留。本机执行程序具有当前宿主用户的权限。容器执行程序使用独立的运行环境和授权挂载。

每个工位一次试用一个候选版本。暂停或等待登录时，恢复后继续试用原版本。如果执行故障需要另起一次尝试，后续独立运行可以在故障诊断期间试用其他候选版本。原试用的使用记录会保留，故障中断的版本不会因此成为稳定版本。

复用脚本出错时，MAO 按执行的修订找回同一业务内的原编写工位。作者在独立维修会话中读取原脚本并提交候选修订。另一次运行必须实际调用修订入口并通过交付验收。其他工位采用时还需要发布新版本。可以安全继续时，系统唤醒出错的那次尝试并保留原输入。作者无法解决、授权失效、超时或需要核对检查点时，厂长接手。重试前必须核实先前操作的实际结果。

成熟任务由 Agent 选择版本并启动脚本。脚本通过授权邮箱调用工具和 Machine，自行报告进度并保存断点。运行记录中的 `programHistory` 显示各次尝试使用的版本、脚本执行次数、等待次数、修复介入和是否已有断点。等待时间与活跃时间在状态更新时累计。程序的完成状态和业务验收结果应分别查看。

新运行会保留工位的自动化声明。有必交产物且输入可确定的工位，若选择混合、脚本或程序模式并且没有声明需要 Agent 独立判断，支持托管程序的 Agent 首次就要保存或复用程序。启动受理后 Agent 立即结束本轮。每次都需要独立判断的工作可以保留 Agent 模式。已有运行继续使用自己的快照。

程序漏交时，工位必须先修复代码再启动，不能由 Agent 补交后恢复原程序。单次交付可用 `script.deliver` 检查已有回执、调用主 Machine 并复核结果。必交产物已齐时平台拒绝 Agent 再次启动。相同的执行故障在两轮修复后仍出现时，平台交给厂长处理。

限流、超时或外部服务暂时不可用时，系统先等待并续跑。没有恢复时间时按退避策略重试。脚本无法继续时由工位修复和验证新版本，仍无法处理时交给厂长。无需人工确认限流解除。确实需要用户本人登录时仍使用原授权卡。

暂停或恢复请使用原运行的控制入口，以便继续使用已确认的进度。程序应在产生外部效果后核对回执，再保存进度。长时间计算应定期报告进度，连续五分钟没有邮箱活动会触发诊断。

