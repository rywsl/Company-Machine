# MCU V6.2 在 MAO 的验收范围

本表按照原提案第 25.2 节排列。脚本调用方法见[运行指南](runtime.md#使用-v62-感知租约与条件执行)，第 7 章的[验收清单](../../spec/system/perception-runtime.md#7-验收测试)列出测试的完整名称。表中“离线”指使用模拟来源、受控回执、本地文件或 SQLite 的检查。只有带真实来源、原始计时和独立业务凭据的记录才能说明部署效果。

## 完成条件与证据

| 编号 | 完成条件 | MAO 实现与检查入口 | 证据能说明什么 | 仍需核实 |
| --- | --- | --- | --- | --- |
| 1 | Agent 自主决定观察模式 | [租约](../../backend/src/perception-lease.ts) · [工位邮箱](../../backend/tests/operator-perception.test.ts) | 离线检查授权来源上的启动、调整、暂停和释放 | 真实任务的模式选择质量 |
| 2 | 推理期间独立维护结构 | [运行时](../../backend/src/perception-runtime.ts) · [连续观察](../../backend/tests/perception-runtime.test.ts) | 离线检查后台采集串行、过期和撤权 | 真实长推理期间的结构连续性和滚动关联 |
| 3 | 按任务调频 | [调度器](../../backend/src/perception-scheduler.ts) · [调度用例](../../backend/tests/perception-scheduler.test.ts) | 离线检查模式、稳定期、异常和资源上限 | 实机负载和尾延迟 |
| 4 | 持续观察控制模型消耗 | [预算](../../backend/src/perception-budget.ts) · [额度用例](../../backend/tests/perception-lease.test.ts) · [跨来源用量](../../backend/tests/perception-runtime.test.ts) | 离线检查扣减、同一决定下五次查询、图像额度、滚动窗口和重开租约 | 真实供应商的计费差额 |
| 5 | 按需读结构、变化、图片和历史 | [上下文](../../backend/src/perception-context.ts) · [图片及摘要](../../backend/tests/perception-context.test.ts) · [历史复读](../../spec/system/browser-machines.md) | 离线检查初始结构、增量、修订、连续性缺口、图片去重和预算。历史查询沿用既有观察入口 | 真实应用内变化证据的覆盖率 |
| 6 | 一次决策控制多步动作 | [计划](../../backend/src/desktop-execution.ts) · [能力交集](../../backend/tests/desktop-execution.test.ts) · [受权派发](../../backend/tests/perception-runtime.test.ts) | 离线检查签发依据、冻结审批和异步中断 | 真实驱动逐步核验以及连续动作成功率 |
| 7 | 约束静默动作 | [计划字段](../../backend/src/desktop-execution.ts) · [建议计划](../../backend/tests/perception-experience.test.ts) | MAO 核对延迟核验策略上限。经验建议关闭延迟核验 | 驱动侧的数量、时间、核验距离及未决恢复 |
| 8 | 分别核对动作前后和业务结果 | [审批](../../backend/src/execution-authority.ts) · [动作后取证](../../backend/tests/perception-runtime.test.ts) · [浏览器检查](../../backend/tests/managed-browser.test.ts) | 离线检查身份、文档、目标和证据请求 | 独立业务回执以及真实应用输入到达情况 |
| 9 | 保留短暂异常 | [事件存储](../../backend/src/perception-events.ts) · [事件用例](../../backend/tests/perception-events.test.ts) | 离线检查关键事件持久化、缓冲压力与缺口阻断 | 真实驱动在两次采样之间捕获异常的能力 |
| 10 | 接管阻断旧决定和后续输入 | [仲裁](../../backend/src/execution-authority.ts) · [接管用例](../../backend/tests/execution-authority.test.ts) | 离线检查进行中的审批、来源别名及撤销代次 | 原生输入设备接管时延与系统权限 |
| 11 | 崩溃后对账并避免重复操作 | [恢复关联](../../backend/src/unit-recovery.ts) · [工位恢复](../../backend/tests/operator-recovery.test.ts) · [执行对账](../../backend/tests/perception-runtime.test.ts) | 待核查动作阻止自动回放。原执行段单独申请恢复授权 | 驱动与真实业务系统联合断电演练 |
| 12 | 长时间监听无需模型轮询 | [监听](../../backend/src/perception-watch.ts) · [调度器恢复](../../backend/tests/perception-wake.test.ts) · [短时唤醒](../../backend/tests/perception-wake-acceptance.test.ts) | 离线检查等待登记、事件暂存、重建调度器后恢复及原会话核对 | 真实十分钟视频导出、官方会话恢复与模型计费须分别取证 |
| 13 | 多 Agent 隔离并复用兼容资源 | [共享边界](../../backend/src/perception-sharing.ts) · [并发用例](../../backend/tests/perception-sharing-stress.test.ts) | 离线检查兼容的采集复用、取消和私有历史 | 持续高并发的实机资源、权限及模型状态隔离 |
| 14 | 复用核准经验 | [经验服务](../../backend/src/perception-experience.ts) · [跨运行重绑](../../backend/tests/perception-experience.test.ts) | 离线检查独立复核、目标更新、建议和再次审批 | 应用升级后重新验证的效果 |
| 15 | 测量用户指令到实际作用 | [计时适配器](../../backend/src/perception-trace-adapter.ts) · [关联检查](../../backend/tests/perception-trace-adapter.test.ts) | 分开记录工具提交、异步受理、实际派发、反馈、独立确认与终态回执，缺项保留未知 | 同一真实任务的提交、模型、驱动和最终交付回执 |
| 16 | 统计实际用量、费用和资源 | [报告](../../backend/src/perception-trace.ts) · [离线回放](../../backend/tests/perception-harness.test.ts) | 缓存命中、未命中和输出费用可按指定费率估算。会话账单单列 | 同一任务的实际逐请求用量、账单及 CPU、内存、显存记录 |
| 17 | 验收故障、长期运行与真实对照 | [对照规则](../../backend/src/perception-trace.ts) · [对照用例](../../backend/tests/perception-trace.test.ts) | 离线检查 A 至 E 组匹配条件、失败记录和计时缺失 | 八小时运行、真实工作负载故障注入和配对结果 |
| 18 | 保持架构、接口、测试和手册一致 | [架构](../architecture.md) · [规范](../../spec/system/perception-runtime.md) · [测试映射](../../spec/system/testing.md) · [英文指南](../en/runtime.md) | `bun run docs:check` 核对声明、路径和测试名 | 每次变更后重新检查并运行完整验证 |

## V6.2.1 桌面标注基线

[工位邮箱](../../backend/tests/operator-perception.test.ts)、[感知运行时](../../backend/tests/perception-runtime.test.ts)和[摘要](../../backend/tests/perception-context.test.ts)分别核对入口、授权与交付。运行方法见下文。对照原生重编码行为时，要使用同一个已授权的桌面租约，记录原始帧、采集序号、结构修订和实际显示的目标。详情见[区域纠正](../../spec/system/perception-runtime.md#56-桌面区域纠正)。

本次离线回归新增 8 项标注检查并全部通过。同步与异步 SQLite 共用一项邮箱测试，覆盖新增、修改、否定和撤销。另有 2 项摘要测试和 5 项运行时测试，检查可用引用、输入竞争、接管、额度耗尽和被后台更新替换的帧。

| 场景 | 必须核查的结果 |
| --- | --- |
| 同帧写入与读回 | 只使用当前已交付引用。成功修订后重新观察，名称或用途应出现在预期区域，旧依据不能用于输入 |
| 重复画面与强制重编码 | 分开记录结构复用和实际新编码。对照名称、误检和手工框，核对当前页中的唯一目标及重复框数量 |
| 相邻相似控件、遮挡或换源 | 不得让邻近控件继承旧名称或被错误隐藏。区分仍可见的标注、挂起的修订与已经撤销的修订 |
| 替换、撤销与重新打开 | 核对原租约的历史回执、最新结构和实际可见结果。重新打开后禁止使用旧租约的回执修改新工作区 |
| 撤权或输入竞争 | 拒绝越权的纠正。同一控制域内不得将标注和输入并行派发。核对驱动没有因纠正而点击或键入 |

邮箱模拟和结构摘要断言只能核对 MAO 侧行为。强制重编码后的目标保持、混淆范围和跨会话持久性须分别查看原生回放与宿主存储证据。标注成功数不能代替上述核查。

## 持续复核与事件唤醒

用 `mcu.perception.start({surfaceId,mode:"continuous",purpose:"review"})` 开启已授权的持续复核。按需使用 `on_demand`。在 `PerceptionRuntime` 配置中提供 `images` 并授予像素权限后，支持图像的 ACP 可接收当前帧和结构。配置 `contextInjection:false` 可以单独关闭自动注入。

对照 `observation.objects` 和同帧图片，发现确定的偏差后用当前 `frame`、`structureRevision` 和已展示的引用调用 `mcu.correct`。以 `consistency:"fresh",includePage:true` 核验。注意 `objectsOmitted`，避免把预算省略当成漏检。精确帧过期、画面变化或授权撤销后旧证据失效。精确帧保留时间应覆盖预期审阅延迟，并遵守宿主留存政策。用同一租约调用 `mcu.perception.update` 即可切回按需模式。

需要长时间等待时，确认 `mcu.waitForWake` 可用，调用 `mcu.watch({surfaceId,leaseId,watch:{timeoutMs:90000},waitForWake:true})`，登记成功后结束本轮。恢复原会话后通过 `mcu.events.read` 读取，处理后用 `mcu.events.ack` 确认已读序号。

### 使用本机 dsh 验收

[验收程序](../../tools/validate-dsh-mcu-perception.ts) 使用真实 dsh、默认 V1.4 INT8 和固定摘要的 XCalc 录制帧。每种模式使用独立的临时会话目录和 SQLite 数据库。程序向 DeepSeek 提交测试图文并可能产生费用。没有连接业务桌面。

准备 `DEEPSEEK_API_KEY`、`MCU_HOST_ROOT`（MCU 仓库）、`MCU_HOST_DLL`、`MCU_HOST_RUNTIME`、`MCU_V5_TIMED_INPUT`（含原始 `s0-000.rgb` 与 `s0-006.rgb`）及已核验的默认模型。从 MAO 根目录运行，使用新输出目录。

```powershell
bun --no-env-file tools/validate-dsh-mcu-perception.ts output/validation/xcalc-run
```

核对 `report.json` 中的结论、`requests.jsonl` 中的原生请求尝试与消息接收记录、`timeline.jsonl` 中的采样和工具回执。将同目录的 PNG、页面 JSON 与清单回执交叉核对。30 次变化采样期间不应新增模型请求。两种模式均需自行定位错误、修订、复读和提交清单。持续任务还要切回按需模式独立复读。等待任务需恢复原会话并只确认一次已处理的事件。结果仅覆盖这些录制帧和本次租约。

## 离线检查

在 PowerShell 中从仓库根目录运行下列检查。浏览器用例限定为模拟文档与输入通道。完整仓库验证另用 `bun run verify:bun`。

2026 年 12 月 22 日的本地回归中，15 个文件的 128 项用例全部通过，另行运行的浏览器输入保护用例通过。其中包含受控文件的短时唤醒检查。独立计时的条件与结果见下文。

```powershell
bun run docs:check
bun test --no-env-file ./backend/tests/perception-lease.test.ts ./backend/tests/perception-context.test.ts ./backend/tests/perception-events.test.ts ./backend/tests/perception-scheduler.test.ts ./backend/tests/perception-sharing-stress.test.ts
bun test --no-env-file ./backend/tests/perception-harness.test.ts ./backend/tests/perception-wake.test.ts ./backend/tests/perception-wake-acceptance.test.ts ./backend/tests/perception-runtime.test.ts ./backend/tests/operator-perception.test.ts
bun test --no-env-file ./backend/tests/perception-experience.test.ts ./backend/tests/perception-trace.test.ts ./backend/tests/perception-trace-adapter.test.ts ./backend/tests/execution-authority.test.ts ./backend/tests/desktop-execution.test.ts
bun test --no-env-file --test-name-pattern=bound.browser.actions ./backend/tests/managed-browser.test.ts
```

## 受控监听和共享压力测试

[唤醒验收脚本](../../tools/verify-perception-wake.ts)使用真实计时器、本地文件和 SQLite，Harness 由隔离的测试函数代替。短测的 `tenMinuteAcceptance` 固定为 `false`。从仓库根目录运行完整计时检查时，把下列路径替换为尚不存在的新报告目录。

```sh
bun --no-env-file tools/verify-perception-wake.ts ./wake-report-01
```

核对 `report.json` 中的 `passed`、`tenMinuteAcceptance`、`counts.idleHarnessCalls` 和 `counts.resumes`。按 `timeline.jsonl` 和 `events.sqlite` 检查等待登记、写入和恢复的先后顺序，对照 `continued.json` 的事件标识与确认位置。真实视频导出、原生采集、官方 Harness、供应商费用和进程重启需要独立验证。

2026 年 12 月 22 日两次完整等待分别持续 603.330 和 603.324 秒，均有 129 次本地观察。每次只有登记和恢复两次 Harness 回调，等待期间零次空轮询。首轮发现确认后仍残留一条等待记录。第二轮在可靠 P2 `VERIFIED` 落盘后恢复一次，确认一次，独立连接查得未确认事件与等待记录均为零。第二轮 `v62-wake-02/report.json` 摘要为 `04b6423a42a49aa5c94876db288a4eb8bb0a69e02edd11bbcf022241c526f193`。运行期间四份源码发生变动，证据属于启动时版本。并发登记、同回合确认和重启重放另由运行时回归覆盖。

[共享压力测试](../../backend/tests/perception-sharing-stress.test.ts)用 32 个模拟 Agent，各读取 24 轮 160×90 的合成帧。七次独立 Bun 进程的离线回放中，三组均交付 768 次。私有组采集 768 次，允许兼容来源共享的正序与逆序组分别采集 192 次。撤权和取消后剩余的 28 个读取者在故障后显式重试成功。256 个同时提交的请求中，32 个完成，8 个取消，216 个因容量不足被拒，释放资源后 216 个重试完成。上述计数只反映该分组与调度上限，无法推算真实模型的显存或延迟收益。

## 联合验收如何记录

1. 固定应用版本、初始状态、输入、权限、模型版本和验收方法。冷启动与暖启动分别比较，保留所有失败、未知和人工接管的样本。
2. 十分钟导出需在首轮推理结束后持续监听，记录等待开始、采样、事件持久化、恢复调度、后续推理和产物复核。单独统计等待区间内的无效模型轮询，目标为零。记录一次完成对应多少次恢复，以及重复事件、取消、撤权与重启后的实际行为。
3. 同一模型决定内连续查看多个来源，记录每次新增文本、图片与被拒绝的请求。对比完整页面和默认变化摘要。只有宿主可以确认进入下一次决定。
4. 固定动作安全要求，分别报告任务成功率、端到端耗时、模型决策次数、实际 Token、费用、资源占用和人工干预次数。缺失费用、时钟域或核实证据时明确保留缺项。

宿主按来源启用能力并保留旧接口。离线验收使用隔离数据，禁止自动上传原始录制、训练材料或敏感证据。工程样本与独立模型验收集分开管理。
