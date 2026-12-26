# 浏览器 Machine、会话与业务回执

## 1. 目的与范围

浏览器 Machine 复用命名账号、入口页和版本化流程。脚本执行可复用业务步骤，Operator 处理页面变化和暂停。管理员可在工作台接管。公开页面研究使用独立的研究会话，不计入业务交付。

## 2. 依赖

- 实现：`backend/src/browser-capabilities.ts#browserCapabilities`
- 实现：`backend/src/browser-capabilities.ts#browserBatchLimits`
- 实现：`backend/src/operator-machine-client.mjs#createBrowseReview`
- 实现：`backend/src/operator-machine-client.mjs#mcu`

- 实现：`backend/src/browser-capabilities.ts#scopedBrowserActions`
- 实现：`backend/src/chrome-locate.ts#locateChrome`
- 实现：`backend/src/browser-runtime.ts#browserRuntimeSettings`
- 实现：`backend/src/browser-runtime.ts#localCdpUrl`
- 实现：`backend/src/browser-runtime.ts#cloakBrowserModulePath`
- 实现：`backend/src/chrome-install.ts#resolveChrome`
- 实现：`backend/src/chrome-install.ts#installChrome`
- 实现：`backend/src/browser-driver.ts#ensureBrowserDriver`
- 实现：`backend/src/chrome-session.ts#ChromeSession`
- 实现：`backend/src/managed-browser.ts#ManagedBrowser`
- 实现：`backend/src/managed-browser.ts#watchLogin`
- 实现：`backend/src/browser-login-observer.ts#BrowserLoginObserver`
- 实现：`backend/src/managed-browser.ts#perform`
- 实现：`backend/src/managed-browser-page.ts#browserPageAction`
- 实现：`backend/src/host-browser.ts#executeHostBrowser`
- 实现：`backend/src/host-browser.ts#approvedBrowser`
- 实现：`backend/src/host-browser-login.ts#loginBrowser`
- 实现：`backend/src/host-browser-login.ts#browserLoginVersion`
- 实现：`backend/src/host-browser-action.ts#runBrowserRule`
- 实现：`backend/src/browser-operator.ts#runBrowserOperator`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/effect-review.ts#reviewEffect`
- 实现：`backend/src/production-lineage.ts#recordExecutionHistory`
- 实现：`backend/src/host-browser.ts#checkBrowserMarker`
- 实现：`backend/src/operator-machines.ts#operatorMachines`
- 实现：`backend/src/operator-print.ts#operatorPrintChrome`
- 实现：`backend/src/browser-machine.ts#BrowserMachineRuntime`
- 实现：`backend/src/ui-experience.ts#UiExperienceStore`
- 实现：`backend/src/ui-experience.ts#DesktopExperienceStore`
- 实现：`backend/src/ui-experience.ts#DesktopCorrection`
- 实现：`backend/src/ui-experience.ts#DesktopExperienceCache`
- 实现：`backend/src/ui-experience.ts#matchWindow`
- 实现：`backend/src/ui-experience.ts#DesktopExperienceScope`
- 实现：`backend/src/ui-experience.ts#UiAnnotation`
- 实现：`backend/src/ui-experience.ts#parseUiAnnotation`
- 实现：`backend/src/ui-experience.ts#uiExperienceSchema`
- 实现：`backend/src/ui-experience.ts#observeUiExperience`
- 实现：`backend/src/ui-experience.ts#matchVerifiedStructure`
- 实现：`backend/src/ui-experience-icons.ts#createUiIconExperience`
- 实现：`backend/src/ui-experience-png.ts#decodeChromeViewport`
- 实现：`backend/src/operator-machine-client.mjs#browserPage`
- 实现：`backend/src/browser-machine.ts#parseBrowserMachinePublication`
- 实现：`backend/src/browser-vision.ts#AttemptBrowserVision`
- 实现：`backend/src/browser-vision.ts#bindPerception`
- 实现：`backend/src/platform-contract.ts#openOperatorMailbox`
- 实现：`backend/src/continuous-perception.ts#ContinuousPolicy`
- 实现：`backend/src/continuous-perception.ts#PublicationTiming`
- 实现：`backend/src/continuous-perception.ts#PerceptionLoop`
- 实现：`backend/src/continuous-perception.ts#PublicationHistory`
- 实现：`backend/src/browser-perception.ts#BrowserPerceptionScope`
- 实现：`backend/src/browser-perception.ts#BrowserPerceptionHost`
- 实现：`backend/src/browser-perception.ts#BrowserPerceptionSession`
- 实现：`backend/src/browser-perception.ts#perceptionQuery`
- 实现：`backend/src/browser-perception.ts#BrowserPerceptionPool`
- 实现：`backend/src/browser-perception.ts#presentPerception`
- 实现：`backend/src/browser-perception.ts#validBox`
- 实现：`backend/src/browser-perception.ts#publishPerception`
- 实现：`backend/src/desktop-perception.ts#DesktopPerceptionScope`
- 实现：`backend/src/desktop-perception.ts#DesktopPerceptionHost`
- 实现：`backend/src/desktop-perception.ts#DesktopPerceptionSession`
- 实现：`backend/src/desktop-perception.ts#DesktopPerceptionPool`
- 实现：`backend/src/desktop-perception.ts#observe`
- 实现：`backend/src/desktop-perception.ts#annotate`
- 实现：`backend/src/desktop-experience.ts#DesktopExperienceSession`
- 实现：`backend/src/desktop-experience.ts#desktopStore`
- 实现：`backend/src/desktop-experience.ts#desktopTargets`
- 实现：`backend/src/desktop-experience.ts#matchDesktopExperience`
- 实现：`backend/src/desktop-experience.ts#saveDesktopExperience`
- 实现：`backend/src/authored-machine.ts#AuthoredMachineRuntime`
- 实现：`backend/src/operator-machine-client.mjs#desktopSurface`
- 实现：`backend/src/server.ts#createApp`
- 实现：`backend/src/async-server.ts#createAsyncApp`
- 实现：`backend/src/browser-card-actions.ts#BrowserCardActions`
- 实现：`backend/src/browser-socket.ts#WorkbenchSockets`
- 实现：`backend/src/browser-authorization.ts#BrowserAuthorizations`
- 实现：`backend/src/browser-session-health.ts#browserHealthSchema`
- 实现：`backend/src/browser-session-health.ts#browserHealthOperation`
- 实现：`backend/src/browser-session-health.ts#listBrowserHealthTargets`
- 实现：`backend/src/browser-session-health.ts#sessionMarker`
- 实现：`backend/src/browser-workbench.ts#BrowserWorkbench`
- 实现：`backend/src/browser-control.ts#BrowserControl`
- 实现：`backend/src/crossdesk-release.ts#CrossDeskRelease`
- 实现：`backend/src/crossdesk-device-registry.ts#CrossDeskDeviceRegistry`
- 实现：`backend/src/crossdesk-release.ts#preflightHost`
- 实现：`backend/src/crossdesk-mcu.ts#crossDeskMcu`
- 实现：`backend/src/crossdesk-mcu.ts#mergeDesktopControls`
- 实现：`backend/src/crossdesk-local.ts#LocalDesktop`
- 实现：`backend/src/crossdesk-local.ts#desktopPlatformTitle`
- 实现：`backend/src/crossdesk-local.ts#startCrossDesk`
- 实现：`backend/src/crossdesk-local.ts#desktopBitmap`
- 实现：`backend/src/desktop-sharing.ts#DesktopSharingHub`
- 实现：`backend/src/desktop-sharing.ts#RemoteDesktop`
- 实现：`backend/src/desktop-sharing.ts#remoteDesktopHttpCall`
- 实现：`backend/src/business-resource-grants.ts#getPendingBusinessResourceSignal`
- 实现：`backend/src/business-resource-grants.ts#completeBrowserResource`
- 实现：`backend/src/business-resource-grants.ts#recoverBusinessResourceWaits`
- 实现：`backend/src/operator-login-cancel.ts#cancelledLoginWait`
- 实现：`backend/src/db.ts#cancelOperatorLogin`
- 实现：`backend/src/async-db.ts#cancelOperatorLogin`
- 实现：`backend/src/research-browser.ts#ResearchBrowserRuntime`

## 3. 接口

已授权的 `browser.session.step` 和 `browser.session.batch` 通过 `{type:"fill",selector:"#search",text:"example"}` 填写文字。兼容字面量 `value`，冲突值、缺失选择器、超过 8192 个字符或混入配方字段 `input` 均在执行前拒绝。批次内任一填写参数错误，整批不执行。Machine 配方仍从原始输入按 `input` 字段名取值。

工位可从随附的 `machine.mjs` 导入 `createBrowseReview({scope,checkpoint})`，按项目和本次业务边界划定范围。`offer` 对当前可见候选按稳定字符串 id、去除常见推广参数的链接及同一事实 key 去重，保留业务查询参数及片段路由。带 parentId 的子记录按父项与子项标识区分，允许同一页面存在多个独立记录。

Operator 根据问题和证据缺口调用 `choose(id, reason, parentId?)`，同一批可连续选择。用 `duplicates()` 保留供复核的相似项，`revisit(item, reason)` 按当前已提供的原始条目返回，允许核实反例及新证据。下一次 `offer` 替换可选条目。默认不限制选择数量。`checkpoint()` 保留范围摘要及已选标识摘要，恢复拒绝不同范围。兼容操作要求中显式指定的 `limit` 和旧断点的明确预算。`remaining` 为零表示预算已用尽，不能视为页面结束。恢复时省略 `limit` 保留原预算。仅在新操作要求已取消旧预算时传 `limit:null`，保留范围校验和去重历史，后续断点不再携带旧上限。操作范围由业务契约指定。选择记录不代表已访问、获得授权或已交付。辅助方法不访问站点，调用方仍须核验当前授权、限制和回执。

脚本通过 `browserPage` 绑定已授权的会话，或带原输入和请求标识的暂停 Machine。可观察页面、等待元素、调用页面脚本、订阅变化，也可通过 `browser.session.batch` 或 `machine.browser.batch` 批量执行。批次预先验证 1 至 16 个动作，单次持有同一租约，逐项复查权限。30 秒内不再启动到期后的动作，结果总量不超过 768 KiB，返回各步耗时。失败停止后续操作，已产生的外部效果仍须核对回执。

会话目录 `browser.session.capabilities` 核验 sessionId 和当前授权。Machine 目录 `machine.browser.capabilities` 核验 machineId 和账号。返回的 actions 使用各自的操作前缀，required 列出各项参数。继续暂停的 Machine 需沿用原 requestId 和 input。旧名称只在目标唯一时转交相同的授权检查。

| 入口 | 范围与用途 |
|---|---|
| `business.machine.browser.publish` | 厂长登记项目、名称、账号、入口、访问范围和可选流程。用 `business.resource.bind` 绑定 `browser_account`，跨系统调用还要核对 `machine` 访问授权 |
| `machine.list`、`machine.call` | 查询可调用的 Machine，执行或恢复原调用 |
| `machine.browser.observe`、`step`、`repair` | 在当前调用的标签页观察、执行一个业务步骤或提交最终验证条件 |
| `browser.session.list`、`observe`、`step` | 列表返回授权、当前只读检查 `health`、可选后台记录 `lastCheck` 和 `recoverable`。操作时复查授权和原标签页。人工确认的会话不得切换到同站其他标签页。撤销后移除会话并拒绝操作 |
| `browser.authorization.list` | Foreman 按 `projectId` 查询本轮可见项目下的有效授权。可用 `name` 限定绑定，`after` 翻页。每页至多 50 条，返回 `authorizationId`、工位、绑定、来源、`healthRuleConfigured` 和最近后台状态。不返回规则、页面文本或账号档案 |
| `browser.authorization.health` | 传 `projectId`、`authorizationId` 和 `operation`。用 `get` 读取状态，`set` 写入或更新检查条件，`clear` 删除条件。返回 `configured`、`health` 和可选 `lastCheck` |
| `machine.browser.captcha`、`browser.session.captcha` | 仅处理当前可见验证区域，不能替代普通业务操作 |
| `browser.authorization.step`、`browser.authorization.present` | 观察登录页面并将已核验的可见控件提供给授权卡 |
| `browser.authorization.start` | 厂长可在当前普通浏览器资源申请轮次内用 `mode=web` 发起网页授权。项目、信号和绑定名必须匹配该申请 |
| `research.browser.*`、`browser.research.*` | 分别供厂长轮次和 Operator 尝试使用，按所有者打开、观察、操作和关闭研究标签页 |

Operator 将 `browser.research.open` 返回的 `id` 作为后续操作的 `sessionId`。仅省略 `accountId` 的匿名公开 HTTPS 会话在 `browser.research.step` 执行未指定 `frameId` 的顶层 `script` 时返回本次脚本的 `value`。平台复查公开地址、会话归属和工位领取权。脚本结果按 JSON 的 UTF-8 字节数计，默认 512 KiB，`maxBytes` 上限 4 MiB。没有返回值时省略字段，保留显式的 `null`、空串、零和布尔值。其他操作、指定账号和厂长调研仍只返回原有快照。后续观察不复用脚本值。浏览器操作事件只记录调用与状态，不附脚本和返回内容。

脚本应在同一次读取中提供来源网址、稳定条目标识和实际链接。父子关系依赖页面中的明确证据，不能通过快照文本顺序推断。平台核对脚本执行、等待、快照和正文读取时浏览器报告的完整网址和文档标识。切换网址或同页重新加载时返回 `BROWSER_DOCUMENT_CHANGED`，需重新观察并核对上次操作。跳至非公开地址时继续按公开网页访问限制拒绝。

## 4. 数据格式

### 4.1 调用与流程

调用身份由 `machineId`、原 `unitRunId` 和 `requestId` 确定，另核对 `input` 摘要与 `machineRef`。`recipe` 由 `steps` 与 `verify` 构成。持久状态保留 `tabId`、`tabIncarnation`、`recipeId`、`headGeneration`、`entered`、已完成步骤、可选 `pending` 和修订号。

`phase` 为 `running`、`needs_agent` 或 `completed`。暂停响应包含 `reason`、`tabId`、`checkpoint`、`uncertainStep` 和可选 `captcha`。检查点为已完成步骤数，`uncertainStep` 反映是否有待确认动作。成功输出包含 `verified`、`recipeId` 和 `tabId`。

### 4.2 观察与授权

附加检查条件独立保存在 `browser_session_health_rules`，按授权票据隔离，业务永久清理时删除。每次写入产生新修订，后台样本只在修订匹配时可见。清除附加条件后仍沿用原有登录验证标识（如有）。`healthRuleConfigured` 仅指附加条件，不代替登录证明。

`observe` 使用 `screenshot:true` 时返回本次尝试的私有附件和 `coordinateSpace`。附件路径相对 `MAO_OPERATOR_MAILBOX`。视口与局部截图用 `origin`、`viewportCss`、`imagePixels`、`cssPerImagePixel` 描述坐标空间。验证扫描仅保留必要的可见状态、提示、区域与视口，普通动作不得越过验证暂停。

普通 `browser.session.observe` 和暂停中的 `machine.browser.observe` 保留原有 `page` 和调用状态。邮箱参数 `perception` 可含 `source`、`viewId`、`frame`、`details`、`region`、`since`。SDK 的 `browserPage(target).observe(perception?)` 返回完整响应，`snapshot()` 仍只取 `page`。原有截图、监听和独立研究会话不使用此参数。

| 读取方式 | 返回范围 |
|---|---|
| 省略参数 | 宿主启用且授权时附加 `perception`，默认 `source: "fused"`，合并网页结构和视觉证据 |
| `source: "browser"` | 新观察只走原页面读取流程。指定历史帧时读取该帧的网页结构，不支持 `details: true` |
| `source: "vision"` 或 `"fused"` | 分别读取视觉或融合对象，可用 `details: true` 展开最多 12 项视觉细节 |
| 同时传入 `viewId` 和 `frame` | 用同一工作区已发出的帧号复读。此时 `perception.retained` 为真，顶层 `page` 仍描述当前页面 |
| 在复读请求中追加 `region: [left, top, right, bottom]` | 以该帧的图像像素指定非空整数矩形，边界左闭右开、上闭下开。另经像素授权后在 `perception.attachment` 返回本次尝试的 PNG 附件 |

感知结果包含 `viewId`、`frame`、`epoch`、`source`、`width`、`height`、`quality`、`retained`、`keyframes` 和最多 512 项 `objects`。每项的 `agreement` 表示单路证据、空间对应、冲突或歧义。新观察中的结构对象可用 `index` 对应 `page.elements`，同时取得该项已核准的 `annotations`。纯视觉对象不绑定网页下标。对象和细节均为 `can_act: false`，不签发输入权限。

授权卡提交 `projectId`、`authorizationId` 和 `actions`。控件按 `id`、`name` 标识，可用 `role` 或 `selector` 消除歧义。卡片只向用户提供操作标识和展示名，厂长在后续快照读取 `cardReceipt`。

### V6.1 连续观察和增量页

可信宿主可在各自的 `desktopPerception`、`browserPerception` 中配置 `continuous: { intervalMs, maxAgeMs }`。两个值均为 1 至 60000 的整数毫秒，分别约束采集间隔和交付时的画面年龄。脚本无法修改两个字段。未配置时保留按请求采集。支持预生成的会话返回 `timing.ageMs`、`timing.waitMs` 和 `timing.precomputed`，分别表示本地采集至交付耗时、请求等待和是否复用就绪观察。冷启动过期可在同次授权内重采一次。已经参与图标匹配的旧图像不能换成新图作证。

在新观察中传入 `since: {viewId, frame}`，请求相对上一次成功交付的普通精确页的变化。禁止同时指定复读帧、区域或详情。只在来源、视图、代次、尺寸和基准一致时返回 `delta`。重绑、降质、含经验标注、同帧修订或基准不匹配时返回完整结果。同帧内容更改后，旧游标无法区分修订，直到下一帧先返回完整结果才能重新建立基准。后台采集、保留帧复读和像素裁片不能成为增量基准。

- `delta.previous` 是基准帧编号，`count` 是当前页总行数。`changes` 按 `objects` 的返回顺序给出当前槽位 `index` 和 `added`、`changed` 或 `text_changed`，后者仅表示其他字段相同且公开文本变化。删减行按总数截短。
- `unchangedObjects` 统计内容相同的行。`retained` 中的 `[index, ref]` 给出这些行已轮换的当前引用。重建时先应用新行和引用，再将未变化行的父引用按原父槽位更新。`invalidated` 列出旧引用已不存在的原槽位。槽位仅用于压缩展示，不承诺跨帧身份。感知结果始终只读。

## 5. 行为

### 5.1 检查点与恢复

1. 首次进入且没有步骤或待确认动作时才导航入口，成功后保存 `entered`。标签页实例变化且有业务进度时暂停为 `tab-restarted`，不直接重新提交。无进度时可重新进入入口。
2. 派发动作前持久化 `pending`。执行前已存在相同回执时拒绝派发。只有确认尚未派发的验证拦截才能清除该次占用。派发后出现超时、断连或验证提示时保留不确定状态。
3. 遇到可见验证时暂停并交回原 Operator。验证操作使用专门的受限租约，检查原输入和页面范围。观察、截图和验证本身不推进业务检查点，不将一次性验证动作写入流程。需要人工接手时由管理员在原标签页处理，平台不自动升级。
4. 验证暂停解除后，用原 `machine.call`、原输入和原工位恢复。先核查已有回执，确认后补登步骤，再继续剩余流程。已完成调用重放返回原结果。其他暂停原因通过观察、步骤与修复处理，单独重放不能消除暂停。
5. 缺少流程时返回 `no-recipe`。`step` 仅在动作获确认后追加步骤，`repair` 须核验未决回执和最终条件，才可将实际成功步骤提交为候选流程。按原流程头与代次核对后提升版本。

### 5.2 授权、图形监听与研究

- 管理员或持有有效执行轮且可访问对应项目的 Foreman 可管理生效的网页授权。校验项目、业务、工位、资源绑定和授权回执。原授权的验证、恢复和撤销规则保持独立。检查条件的 `origin` 须严格匹配业务来源，`pathPrefix` 使用绝对路径，`selector` 支持标签、ID、类、常见属性、后代和直接子元素。可传 `text`，启用 `exactText` 时按归一化空白后的完整文本比较。不接受脚本、跳转或任意操作。损坏的附加条件不能产生已验证状态。
- 内置浏览器就绪时每五分钟轮查最多 16 条有效工位直连授权或另有检查规则的授权。后台只读原目标，不启动档案、刷新页面、续期或创建人工卡。Operator 列表重新检查当前状态，`verified` 仅指登记的标识命中，`reachable` 仅指同源可达。`unknown`、`dormant`、`missing` 和 `off_origin` 分别表示无法判断、未运行、标签缺失和偏离站点，均不证明账号已退出。
- 仅平台为工位直接创建、未共享且已由管理员确认原始根标签的专属账号，才可在原标签缺失时用 `browser.session.observe` 重新打开原登记的同源 HTTPS 入口。重查项目、工位、绑定和授权回执。保留原账号与标签标识，拒绝代选兄弟页、切换站点或重放操作。带单独验证规则的授权沿用其验证流程。页面仍在加载返回 `BROWSER_SESSION_LOADING`，动作要求先观察时返回 `BROWSER_SESSION_OBSERVE_REQUIRED`。网页明确要求登录时仍可申请人工授权。
- 恢复休眠中的原标签或重建获准入口后，首次观察先核对实际文档的来源。即使 Chrome 已显示目标地址，空白文档也要等待同源文档就绪。轮询窗口为 3 秒，超过窗口仍未就绪返回 `BROWSER_SESSION_LOADING`。等待期间持续复查授权，遇撤销或跨站跳转停止。就绪只表示可以读取页面，登录有效性另行核对。

- 对于 Harness 或脚本提出的普通资源申请，厂长只能针对当前尝试的 `required_resource` 发起登录，引用列表中的其他名称和主 Machine 标识不能作为登录名。同一信号复用一张授权卡。登录确认后平台核对票据、账号、有效绑定和工位状态。主 Machine 更换或不可用时保留等待，运行已暂停时保留暂停。重启后可继续处理仍有效的卡片。取消卡片仅终止匹配的等待尝试，失效的授权不能唤醒新尝试。

- 厂长首次发起登录授权时写入 `human-action.created`，同一申请的幂等重放不会重复通知。事件只携带卡片标识、类型、状态及项目范围。
- 取消 Operator 直接申请的登录卡后，按登录票据、信号、当前等待和尝试号终止对应工位及其厂长待办。合并申请中的 Machine 处置不能唤醒该尝试。若取消过程中服务重启，清理任务继续终结原等待。工位记录 `BROWSER_AUTHORIZATION_CANCELLED`，保留其他工位的执行和独立暂停状态。用户可在运行失败后手动重试，平台不为主动取消派发自动诊断。

- 授权卡只接收唯一可见的真实控件。点击前重新核验事项、标签、文档和控件，同一修订仅消费一次。授权卡可用一次性同源票据打开原标签及关联窗口。工作台入口的显示与 Chrome 启用状态独立。
- Operator 可从 `machine.mjs` 使用 `mountVisualWatcher(target, handler)`。`screenshot()` 按需获取画面，`notify` 与 `watch.notices()` 传递通知，`watch.close()` 释放监听。邮箱支持 `browser.session.watch`、`machine.browser.watch` 和 `browser.watch.*`。按序号等待变化，授权撤销或最后一名订阅者离开时停止对应采集。
- 研究会话优先复用工作台浏览器。显式选择 `accountId` 时使用该档案，未选择时用匿名档案。创建独立浏览器的回退路径使用临时档案。公开页面入口和显式导航检查目标地址。同一所有者新开会话前关闭原会话，关闭共享标签时保留共享浏览器。

工作台的普通与私人投影均默认只读。只有已验证来源、权限和一次性连接票据的工作台，才能在当前画面已确认或弹窗编号匹配后提交 takeover。挑战绑定当前连接、目标与代次，有效期 90 秒，用后失效。空工作区需单独申请创建权。服务端拒绝旧 claim、直接 HTTP 写标签、重复命令序号、其他连接的令牌和过时代次。普通观看按原尺寸取帧，浏览器端本地缩放，不能因观看清空已有控制权。

人工接管先等待标签串行队列，确认后才签发租约。心跳每 8 秒续期，30 秒无续期即停写。导航、关闭、键鼠、中文输入、上传分块和弹窗答复都要持有效授权。失焦清理已按下的键鼠，隐藏、换页或断线撤回本连接的控制权并保留持久暂停。手势结束没有自动交还。重新接管后须明确交还，旧的 Agent 令牌始终失效。交还后重新取得标签控制权与业务效果核对是独立步骤，不能据此重放未知效果。

本机 Windows 窗口的开关使用独立的管理员入口 `POST /api/v1/browser/desktop`，只接受布尔 enabled。要求有效来源并禁止邮箱请求。未开启时不访问制品源、缓存或宿主进程。宿主校验可信公钥对规范 JSON 清单的签名及系统、架构、协议、长度和摘要。并发开启合并，撤销使所有未完成的启动回调失效。启用后父子进程使用匿名管道，受控端在本机选择和确认单个窗口并能独立停止共享。断开、退出和进程重启不自动重新授权。

使用 crossDeskMcu 时，授权回调绑定业务、工位、尝试、来源和权限代次。观察不申请输入。Windows 受控端按显式请求收集同进程可见子控件类型、相对位置和启用状态，最多 256 个。不查询控件名称、内容和系统句柄，不向 Agent 发布原始像素。密码输入框不进入控件列表，窗口图像仍可能包含敏感信息。仅同序号独立新鲜帧允许关联。交并比达到 0.8 且双向唯一的相容记录可补充视觉区域。歧义单列，保留模型下标，结构单独不能提供输入权。无标注视觉对象的空来源、零组号和否定的可选标记可以省略，保留权限和所有非默认事实。

启用输入还要求宿主为目标提供持久日志、任务审批、单步低风险文本策略和独立目标检查。每个计划最多一条文本动作。仅在批准后进入目标复核才领取控制。检查版本、可见性、焦点、唯一性、遮挡及启用状态后，在输入边界再次检查控件几何和像素。效果证据要求相同目标修订的后续观测和宿主确认。此适配器不提供业务验收证明、拖放或高风险输入。宿主更新映射或操作许可必须推进任务修订。

服务端启用路径要求签名覆盖 channel.sequence、channel.expiresAt 和可选 channel.fallbackDigest。本机持久化已验证的最高序号和最近通过自检的版本，不保存临时 URL、配对信息或控制租约。过期清单、序号倒退、同序号内容改变和签名失败均阻止加载。下载或体检失败时只允许回退到当前清单明确批准、已通过签名验证的上次版本。运行 --self-test 前后均复核二进制文件，要求明确返回无输入权的协议体检回执。升级和回退均需重新确认共享。单独使用 CrossDeskRelease 读取旧格式仅限从未使用过签名频道的兼容入口。

工作台不要求同时开启 Chrome。管理员连接按当前代次订阅已授权窗口，私人浏览器连接不发布桌面。画面使用 BGRX32 到 BMP 的局部适配，当前仅用于本机兼容窗口。手动输入沿用显式接管。可选的受信 `desktopRuntime` 为已授权 MCU 会话提供 RGB 观察、输入前复核和授权失效通知。未配置时仅开放人工操作。接管先冻结旧代，新输入需等待原生进程确认释放。Agent 每次发送前要有未消费、未过期且与当前内容一致的观察。输入已分发不代表业务成功。

工作台的桌面入口由 `DesktopControl` 统一表示。本机 `LocalDesktop` 与通过受信节点连接登记的 `RemoteDesktop` 都必须提供相同的观察、接管、输入、心跳和交还语义。`LocalDesktop.enable()` 还必须先绑定 Machine 生命周期监管器，缺少监管器时在下载和启动 CrossDesk 前失败关闭，禁止 legacy 桌面绕过统一生命周期。同步和异步服务注册的监管钩子必须要求 `MAO_DESKTOP_MACHINE_ID` 指向已登记且 `kind=desktop` 的 Machine 运行生命周期。缺少环境标识或生命周期记录时，钩子必须返回 `MACHINE_RUNTIME_LIFECYCLE_REQUIRED`，不得静默丢弃 start、ready、degrade、stop 或 stopped 事件。`DesktopSharingHub` 只路由已登记的桌面，不保存 CrossDesk 凭据。一个工作台可以显示多个已登记桌面，按 `accountId` 与 `tabId` 选择目标。观看不会取得写权，所有来源仍由目标桌面自己的代次和租约裁决。远端传输失效时只撤销该桌面，不把输入转到另一台机器。集群内的应用能力也按 Machine 统一解析。`DesktopSharingHub.applicationCatalogForMachine(machineId)` 只能从已登记且当前已启用的本机或远端桌面取得 `CrossDeskApplicationCatalog`，`applicationProviderForMachine` 复用相同目录返回 provider。调用方不提交 relay 地址、令牌或窗口句柄，目录和工具调用继续由 CrossDesk 的 application revision、desktop generation 与 connection epoch 共同裁决。未登记、未启用或没有应用目录的 Machine 直接失败关闭。

受管应用 MCP 也沿用这条 CrossDesk host pipe。本机 `LocalDesktop` 在 host 发现应用 provider 时处理父端回调，只允许当前桌面 generation 登记的 provider，并在应用修订、工具名称、输入、结果大小或人工接管状态不匹配时拒绝。应用目录和调用都经过 host 的 `application.catalog`、`application.call`，资源和提示词读取分别经过 `application.resource.read`、`application.prompt.get`，父进程不直接把 Bun provider 暴露给工作台。 集群 relay 还提供 generation/authorityEpoch 约束的 application observe/dispatch，允许同一 reviewed custom 阶段在远端 MCP 失效后通过 CrossDesk 完成受限修复，再回到 MCP。`application.call` 同样在目标 MAO 取得 durable agent lease 后才进入 host pipe，调用结束或失败立即释放，不能与另一节点或人工接管并发写入。

集群节点之间的观看和输入可以通过受保护的 `/api/v1/browser/desktop/relay` 或异步等价入口转发。中继只接受管理员 Bearer 身份，目标节点从自己的登记表取得桌面，不接受调用方提交的 CrossDesk 地址、可执行文件或窗口句柄。每次绑定返回目标代次，截图和输入都核对该代次以及最新帧，接管、心跳、交还沿用目标端租约。对于绑定了活动 CrossDesk 投影的目标，relay 接管还必须向目标节点的 `CrossDeskDeviceRegistry` 申请 durable human write lease，输入和心跳续租，交还、关闭、失效或节点停机释放租约。该台账租约与目标桌面租约共同裁决写权，旧代次、撤销投影或租约失效时不得继续输入。远端节点撤销或掉线时调用失败并撤销该桌面，工作台移除失效的远端标签，不切换到另一台桌面。启停时单个远端失败不会阻断本机或其他健康桌面。

同步和异步应用都可以在创建时通过 `desktopPeers` 注入远端登记，也可以设置 `desktopProjectionClusterId` 从本机受保护的 `CrossDeskDeviceRegistry` 投影启动远端桌面。需要接入已有集群目录时可提供已认证的 `desktopProjectionSource`，或提供 `desktopProjectionPeer` 让 MAO 调用对端 `/crossdesk/devices/relay-projections`。需要从多个 MAO 管理节点读取共享目录时使用 `desktopProjectionPeers`。各 peer 返回的同一桌面回执必须完全一致，重复回执会合并，冲突回执会拒绝整次同步，避免在网关切换期间随机选择旧令牌或旧连接代次。多 peer 读取采用部分成功策略，单个节点暂时不可达时保留健康节点的登记，只有全部节点不可达才清理动态投影。传输失败可以按部分成功处理，未授权、非法协议、错误集群归属、损坏回执和重复或冲突投影必须拒绝整次同步，不能让健康节点掩盖控制面数据异常。 `DesktopSharingHub.syncRemotes` 还会拒绝同一批回执中的重复桌面标识，以及指向同一 Machine 和 surface 的不同登记，不能用 Map 的后写覆盖掩盖 split-brain。该内部入口只接受管理员 Bearer，按 `clusterId` 返回带中继令牌的短期登记，普通 `projections` 入口仍只返回脱敏元数据。控制面会按 `desktopProjectionRefreshMs` 定期运行 `DesktopSharingHub.syncRemotes`，启动、更新和撤销都能在工作台运行期间生效，重叠刷新按序号丢弃较旧回执，不能回放旧令牌或连接代次。管理员通过 `/api/v1/crossdesk/devices/projection` 写入节点、Machine、平台、受信中继地址和短期 Bearer 令牌。已登记设备也可以通过 `/api/v1/crossdesk/devices/projection/self` 携带自身 `deviceId` 与一次性设备令牌完成自注册，响应只返回公开投影元数据，不返回中继令牌。运行时使用受保护的内部投影读取将令牌交给 `DesktopSharingHub.reconcile`，工作台状态和普通 API 响应不会带出令牌。撤销设备、投影源失联、连接代次变化或中继令牌轮换会清理动态投影，不能继续观看或接管旧桌面。本机桌面和静态 peer 不受动态投影源故障影响。未调用 `enable` 前远端桌面不会发起网络连接。

设备注册台账由 `CrossDeskDeviceRegistry` 持久化。管理员通过 `/api/v1/crossdesk/devices/invite` 或异步等价入口签发一次性引导凭据，目标端只提交该凭据、平台和架构到 `/api/v1/crossdesk/devices/register`。注册成功后凭据立即核销，平台不符、过期、重复消费和已撤销设备均拒绝。管理员可通过 `revoke` 使设备失效，重启后登记状态和撤销状态保持不变。桌面投影必须绑定活动设备，校验 HTTPS 或本机回环中继地址、节点和 Machine 标识。管理员可以写入或读取投影元数据，已登记设备只能通过 `projection/self` 携带自身设备令牌写入自己的投影，任何公开读取都不返回中继凭据。设备也可以使用自身令牌调用 `lease/acquire`、`lease/renew` 和 `lease/release`，变更活动投影对应的单写者桌面租约。租约凭据只在 acquire 回执中返回，续租和释放必须带当前 holder、epoch 和令牌。

控制面同时持久化 CrossDesk 桌面事件台账。设备注册、撤销、投影更新或删除、投影和租约过期、租约领取、续租和释放均写入事件，状态变更与事件在同一 SQLite 事务内提交。事件只含集群、设备、Machine、surface、holder、epoch 与时间等可审计元数据，不保存 relay token、设备令牌、输入内容或画面。通过 `CrossDeskDeviceRegistry.listDesktopEvents` 或管理员保护的 `GET /api/v1/crossdesk/devices/events`（异步控制面使用对应 `/api/async` 路径）可按集群、设备或 Machine 查询有界事件序列，并用 `after` 事件 ID 游标继续分页，重启后仍可回读。`sweepExpired()` 与 `tick()` 可由控制面定时调用，原子清理过期投影和租约并避免重复事件。事件台账用于故障复盘和责任核对，不替代当前投影与租约状态。

Machine 监管器按固定周期巡检配置任务与运行生命周期的 `nextWakeAt` 和 `totalDeadline`。非终态记录错过检查点或超过期限时，控制面以稳定键写入一条 Foreman supervision 任务，包含 Machine、配置或运行生命周期引用、当前 epoch/generation、责任人和时间边界。重复巡检只复用原任务，不能重复派单。任务未被领取前不得恢复写入或重启，确保任何自定义生命周期都不会落入无人负责状态。

注册响应返回一次设备心跳令牌和可直接交给宿主租约的 `endpoint`，台账仅保存令牌摘要，后续设备查询和桌面投影读取均不返回明文令牌。可选的 `crossdeskDeviceBootstrap` 配置会在首次启用桌面时才提交一次性引导令牌、领取设备回执并启动心跳，未启用时不注册、不下载、不启动宿主。该配置可额外声明 `projection`，注册成功后立即通过同一设备令牌调用 `projection/self` 发布节点、Machine、surface 和中继信息。MAO 已知 `MAO_DESKTOP_MACHINE_ID` 时会把它注入为预期 Machine，投影标识不一致会在发布前失败关闭。未声明 `projection` 时不会产生额外投影请求，保持注册和心跳的兼容行为。设备通过该 `endpoint`（通常为 `/api/v1/crossdesk/devices/heartbeat` 或异步等价入口）使用令牌续租，活动桌面投影的默认租约为 30 秒，投影平台必须与设备登记平台一致。集群写租约只能绑定活动投影，投影撤销、冲突替换、设备撤销或投影删除会同步清理对应写租约，不能继续用旧令牌续租或接管。中继令牌轮换或撤销投影重新激活时递增 `connectionEpoch`，清理旧写租约并阻断旧连接代次，即使地址和其他绑定字段没有变化也不能复用旧连接。宿主收到设备撤销或不存在的心跳结果时必须停止设备租约并将本地 `LocalDesktop` 置为 failed，关闭 CrossDesk 管道并结束对应 Machine 生命周期，防止撤销设备继续保持 watch 或接收输入。租约到期的投影被标记为撤销并从下一次集群同步中移除，设备需要重新提交投影登记才能恢复。相同集群、Machine 和桌面表面的并发登记按 `deviceId` 的稳定字典序裁决，字典序较小者保留，较大者不能通过心跳复活冲突投影。该机制提供注册、续租、投影绑定、过期和冲突处理的最小闭环，节点间发现仍以受信投影源为边界。

本机宿主接入注册回执时必须把 `deviceId`、`authToken` 和心跳 API 地址交给 `CrossDeskDeviceLease`。令牌只保存在宿主进程内存中。`LocalDesktop` 启动并完成首帧后先发送一次心跳，首个心跳失败会阻止桌面进入 `ready` 并进入 `degrade`。启用期间默认每 10 秒续租一次，临时传输失败仅在下一次脉冲重试，设备被撤销时停止续租。桌面停用、进程关闭或更换回执时清理计时器。未提供注册回执时不启动心跳客户端，保持本机兼容模式。

### 5.3 本机浏览器

- 工作台、研究会话和打印默认使用 `rebrowser`。先检查显式指定的程序或 `MAO_CHROME_EXECUTABLE`，再查找系统安装的 Chrome、Chromium 和 MAO 已缓存的 Chrome for Testing。指定的路径无效时直接报告错误。浏览器程序默认使用本机安装版本，账号使用 MAO 独立档案，不读取或改写个人 Chrome 默认档案。
- 登录监听通过 `Page.createIsolatedWorld` 显式取得顶层文档的隔离上下文，再为该上下文安装 `Runtime.addBinding` 和 DOM 观察器，不调用 `Runtime.enable`，也不注册跨文档常驻脚本。隔离世界和绑定按监听器生成独立名称，不向页面主世界添加全局变量或改写浏览器原型。仅接收当前 CDP 会话和当前上下文的状态通知。整页跳转和重载后重新安装，安装过程中发生跳转时放弃旧上下文并重试，临时安装错误每 250 毫秒重试直到成功或停止。同一条件的调用方可共享监听，最后一个调用方取消、授权完成或失败、恢复检查结束、标签关闭和浏览器关闭时停止监听并清理绑定。仅在安装或重装时进行上述协议请求，正常 DOM 变化通过绑定事件通知。显式授权的页面脚本和 CDP 能力继续按原有边界执行，调用方主动启用 `Runtime` 的行为不受此约束。此项减少一处可观察的自动化信号，不能保证网站不识别自动化。
- 可将 `MAO_BROWSER_DRIVER` 设为 `cloakbrowser` 选择 CloakBrowser。该选项通过 `MAO_CLOAKBROWSER_ROOT` 指向独立安装目录中的 `cloakbrowser@0.8.1` 和 `puppeteer-core@26.3.0`，不增加项目依赖。浏览器宿主由 Bun 加载其 Puppeteer API。CloakBrowser 二进制及其许可由操作者配置，MAO 不自动安装该包或替它申请许可。未能加载、核验许可或启动时明确失败，不静默切回 `rebrowser`。真实站点验收须使用 CloakBrowser 自己的二进制，测试系统 Chrome 覆盖只能验证调用接线。
- 如需连接已启动的 Chrome，可设置 `MAO_CHROME_CDP_URL=http://127.0.0.1:<port>`。Chrome 必须由用户显式以 `--remote-debugging-address=127.0.0.1`、`--remote-debugging-port` 和非默认 `--user-data-dir` 启动。MAO 只接受 `127.0.0.1` 的 HTTP 端点，校验 DevTools 返回的 WebSocket 地址后连接。关闭 MAO 只断开连接，不关闭 Chrome。此模式使用外部 Chrome 的同一档案，所以每个 MAO 实例只允许一个内置浏览器账号，并且不能与 CloakBrowser 同时启用。没有 CDP 设置时仍按本节首条查找并启动本机浏览器。
- 实际启动浏览器宿主前才检查所选驱动。`rebrowser-puppeteer-core` 使用项目锁定版本，缺少或无法加载时由 Bun 安装根项目生产依赖，禁用安装脚本并重新核验。CloakBrowser 使用其单独安装目录并只做加载验证。启用工作台、恢复已启用的浏览器、调研或打印时共用相应检查。并发启动共享一次准备过程，失败后可重试。
- 默认通过无头探针读取浏览器实际版本，账号会话使用本次探测到的主版本。设置 `MAO_CHROME_MAJOR` 时严格核验主版本。设置 `MAO_CHROME_CFT_VERSION` 只约束托管安装包及缓存。打印使用临时档案，渲染页面时禁止联网。启动握手失败时，先通知浏览器宿主取消未完成的启动，等待宿主退出并释放档案。
- 默认 `rebrowser` 驱动且无本机浏览器时，启用浏览器或执行打印会按需下载当前平台的 Chrome for Testing，校验后由 Bun 流式解压至用户缓存。解压限定包内路径、文件类型、条目数量和展开大小，校验 CRC，保留可执行位，最后才创建受限相对链接。平台需提供匹配的安装包和浏览器所需的系统库与沙箱能力。CloakBrowser 模式使用它提供的二进制，不触发 Chrome for Testing 回退。CDP 模式只连接已运行的本机 Chrome。

交互式浏览器在校验动作和取得必要的标签页租约后登记工位、尝试和调用摘要。非法批次在执行前拒绝，不创建待核对调用。执行中断后按该次调用归属核对外部结果。

远程执行节点仅在本机登记和有效的 `browser.check` 授权同时存在时检查已登记的 MAO 浏览器账号。执行主机自行指定准确的 HTTPS 地址、账号和可见标记，管理请求不得传递这些参数。检查只在本机专用账号目录启动已安装的 Chrome，打开目标页、确认标记后关闭，返回值只包含状态。仅完整页面地址一致、无验证挑战且唯一标记的可见文字匹配时报告 `verified`。缺少本机档案报告 `missing`，证据不足或浏览器不可用报告 `unknown`。

### 5.4 受托工位操作

本机执行节点的 `browser-login` 子命令只接受本机已登记的资源编号。先核对设备身份和规则，再打开本机专用 Chrome 档案，只由设备所有者完成登录。登录期间不登记此档案，窗口关闭后轮换所有者版本。原账号、凭据、网址、选择器及页面内容留在设备。详见[执行节点指南](../../docs/zh-CN/execution-nodes.md)。

每条 `browser.operator` 规则只委托一个业务工位的一项命名操作。设备所有者登记后还须管理员独立授权。调用只接受 `type`、`name` 和稳定的 `requestId`，工位归属、尝试、活动令牌摘要、发布和主机均由平台核对。与普通 `browser.check` 的绑定和调用不可互用。

每次执行使用独立受限标签页。浏览器只放行指定主文档的精确 GET，核验可见账号标记后，提交动作还可放行一次指定同源目标的原生 POST。提交前再次核对有效的执行令牌、工位、所有者版本和副作用领取。禁用网页脚本，拒绝重定向、子资源、其他请求和额外提交。只返回固定状态，提交回执还包含副作用编号及是否重放。

提交前在同一事务登记业务请求、工位恢复记录和外部操作并领取。确认须有准确目标页面及预设成功标志。结果未知时不得自动重发，同一资源不能通过更换请求号绕过核对。管理员核对须匹配目标、载荷摘要和领取版本，必须确认旧分配不再持有预留，写入独立 CAS 证据。核对只结算原操作。

浏览器提交在外部操作登记时关联原工位运行，实际分配后关联执行任务与外部操作。成功回执和人工核对证据分别通过 `receipt` 和 `reviewed` 关系追溯到对应的 CAS 对象。

### 5.5 读取时附带控件经验

MAO 持有标签页、租约和长期经验。同步和异步仓储共用 `ui_experience` 表。每条经验以调用方的业务系统、项目、工位、站点来源和经验 ID 隔离，永久清除业务系统时一并清理。通过其他系统的 Machine 访问网页时仍按原调用工位分区。没有项目的调用方保留原有观察能力，不能创建项目标注。

已授权网页会话保留工位处于 `ready` 时的读写规则。工位开始执行后，受管会话和暂停等待 Agent 的网页 Machine 使用调用者的 `runId` 和 `unitRunId`。读写经验时在同一条数据库语句中核对活动系统、项目、运行中的工位、所属业务运行和本次领取的工位运行，并在异步步骤前后复核任务及页面授权。更换运行不会改变经验分区。

1. 在有效的 `browser.session.observe` 或待 Agent 处理的 `machine.browser.observe` 上指定 `forAnnotation: true`。返回的 `annotationVersion` 绑定当前调用、标签页、文档、可见控件和视口。截图和监听不发布经验。SDK 使用 `browserPage(target).annotationBasis()` 取得依据。
2. 通过同一范围的 `browser.session.annotate` 或 `machine.browser.annotate` 提供 `annotationVersion`、从零开始的 `index` 和 `annotation`。标注含 `id`、`revision`、`kind`、`semanticKey`、`label`、`context`、`meaning`、`verify`。类别为 `tool` 或 `situation`。新建时修订为零，更正时传当前修订，条件写入只有一个竞争者成功。SDK 使用 `annotate(annotation, { annotationVersion, index })`。撤销传 `{id, revision, revoke: true}`，清空正文与原型，保留撤销版本。撤销后的 ID 不能再次使用。
3. 新标注默认是候选。宿主通过应用选项 `uiExperience.approve` 显式复核后才是已验证经验。输入端不能传入验证状态、向量、选择器或任意控件坐标。仅存可复用的语义摘要、匹配摘要与可选的 160 字节原型。不得提交页面正文、账号资料或凭据。结构匹配以路径及唯一控件的选择器、标签和角色生成摘要，不保存原选择器与截图。
4. 宿主可注入 `uiExperience.matcher` 和 `sampleIcons`。有精确且可见的控件框时，可从同一授权页面截取 PNG，由可信提取器按实际 CSS 框与视口生成固定长度原型。缺框时不猜坐标，不提取原型。只启用结构匹配时使用 `matchVerifiedStructure`。提取器和匹配器不接收输入句柄、账号或租约。
5. 读取时只匹配本分区最近更新的 256 项已验证记录。返回前复查授权、文档和修订。命中项在原 `page.elements[index].annotations` 中保留语义字段、修订和 `status=verified`。无匹配器、无候选或未命中时保留原观察。读取不会训练模型、累积正例、主动发送通知或派发页面动作。经验只提供判断依据，业务成功仍须独立核验。

### 5.6 可选的 Rust 图标匹配

应用宿主可以把 `createUiIconExperience({engine, iconContext, approve, decode})` 的返回值作为 `uiExperience` 传给同步或异步服务。MAO 控制面只调用注入的 `engine.prototype` 与 `engine.match`，不加载原生模块。要使用 Rust，宿主可从独立仓库 `mao-computer-use-runtime` 的 `integration/mao-experience-native.ts` 调用 `openNativeIconEngine(library)`，传入受信任的本机动态库绝对路径，并在所有读取结束后调用 `engine.close()`。默认解码器仅支持 Chrome 的非交错 8 位 RGB 或 RGBA PNG，校验块长度、校验和、像素上限与输出长度。宿主可以注入自己的 `decode`。

1. `iconContext` 根据当前范围、页面、下标和读取目的返回可复用的上下文标识。未授权时返回 `undefined`。页面文字和待保存的经验均不能自行授予像素权限。仅对无直接显示文字且通过多点可见性检查的小按钮取样，排除表单内容、视频、画布与嵌入页面。宿主仍须核实该图标确实可与私密内容分离。
2. 在同一工作区内，写入依据包含已批准的图标描述。提取原型时只传入裁切后的连续 RGB 数据和尺寸。匹配时只传入原型和本次同一上下文内的数字含义编号。图标变化、原型缺乏信息或上下文不符时不发布视觉结论。带原型的条目不会在图形匹配失败后退到原选择器。结构读取复查图标、授权、文档及经验修订。候选修改不能覆盖已核验条目。
3. 相同控件有多个不同工具解释时，保留独立的情境标注，暂不附加矛盾的工具解释。适配器只识别图标，不从文字自动推导业务事实。测试用环境变量仅供隔离验收，不能用来为服务加载动态库。

### 5.7 桌面宿主的经验分区

桌面仓储还接受 `kind: "hallucination"`，表示某个视觉候选在给定上下文中被误认为控件。其余语义字段与 `tool` 相同。网页写入拒绝该种类。此类桌面记录需要审批钩子和完整的 160 字节原型、144 字节外围描述符及 64 个小写十六进制字符的上下文摘要。宿主未明确批准的记录仅为候选。读取已核准记录时再次核验三份证据的格式，缺失或损坏的记录不可用于隐藏对象。

宿主可以直接构造 `DesktopExperienceStore(db, scope, check, now)`。这项接口只负责存取经验，不开放桌面会话、输入或服务路由。宿主从已有授权确定 `businessSystemId`、`projectId`、`unitId` 和 `surfaceId`。最后一项是跨会话稳定的应用或工作区标识，长度为 1 至 128 个 ASCII 字符，以字母或数字开头，后续还允许点、下划线和连字符。宿主应在切换应用时重新绑定，不能由 Agent 指定分区或用网络地址代替应用标识。

1. 同步和异步仓储共用 `ui_experience`。桌面分区的摘要输入为 `[businessSystemId, projectId, unitId, "desktop", surfaceId]`，网页继续使用原来的四项输入，末项为 `origin`。两者均要求系统处于活动状态、项目归属匹配且调用工位是 Operator。直接调用桌面或网页仓储时省略第五个参数，均要求工位为 `ready`。Operator 的桌面邮箱路径传入第五个参数 `{runId, unitRunId}`，要求工位、所属业务运行和该工位在该运行中的指定 UnitRun 均为 `running`，并用 `active()` 核验当前领取权。运行标识只用于授权校验，不改变经验分区。宿主注入的 `check()` 在授权无效时必须抛错。读写前后均检查权限，写入前在取证和复核后再次检查。永久清理业务系统时同时清除两种分区。
2. `save(value, evidence, approve?)` 使用 5.5 的标注、条件修订和撤销格式。宿主从当前授权区域提取证据，`evidence()` 必须同时提供 160 字节的 `Uint8Array` 原型 `prototype` 和由 64 个小写十六进制字符组成的上下文摘要 `iconGroup`。经授权的桌面宿主可同时提供 144 字节的 `Uint8Array` 外围描述符 `surround`，用于区分周边布局不同的同形图案。只允许宿主取证，网页和 Agent 参数不能提供。描述符随修订一并替换并在撤销时清空。使用这项依据的记录须复核当前外围，视野不足或缺少比较能力时不传播。桌面不接受网页结构锚点 `anchor`。工具和情境都需要视觉证据，纯文字情境不适用。撤销时跳过取证并清空载荷，保留修订号。
3. 绑定观测版本的宿主使用 `saveObserved(value, evidence, approve, stillCurrent)`。完成异步审批和最后一次授权检查后，在提交条件写入之前同步复查原始帧、代次、租约和证据。回调必须明确返回布尔值 true。版本已切换、缺少证据或返回 Promise 时不提交。这个检查只覆盖提交 SQL 前的版本，宿主仍需串行管理采集和写入。
4. 新建默认保存为候选，只有宿主的 `approve(scope, entry)` 明确返回 `true` 才可成为已验证记录。候选不能覆盖已验证记录，撤销后不能复活。`candidates()` 仅向宿主返回该分区最近更新的 256 条已验证记录范围内的候选。桌面查询多探测一条记录。当已验证记录恰有 256 条时仍可核对全部记录。从 257 条起，窗口之外可能有相反证据，只返回前 256 条中的正向记录，不扩大窗口或隐藏对象。匹配后复核同样受此约束。宿主负责核对当前上下文、图标匹配结果和修订，仅向调用者提供命中的语义说明，不传递原型或赋予操作权限。

5. 可信 V6.2 宿主使用 `proposeCorrection` 登记[区域纠正](perception-runtime.md#56-桌面区域纠正)的候选。每次纠正使用独立的 `mcu.correct.` 加 64 位十六进制摘要作为 ID。版本 1 只保存候选，要求图标和外围双重证据。经 `reviewCorrection` 独立复核、检查实时权限和版本后，明确批准才升为版本 2。通用标注不能写入这一保留 ID。替换使旧项 `expired`，新项另建候选并记录旧 ID。撤销使对应项 `revoked`。两种终止操作均清空载荷、递增版本，阻止在途审批复活旧项。

### 5.8 当前页面与有界视觉历史

1. 同步和异步宿主通过 `browserPerception` 注入可信的 `BrowserPerceptionHost`。MAO 持有浏览器、标签页、授权和输入租约。宿主通过 `authorize(scope, "observe")` 批准当前范围的整幅视口感知，另用 `"pixels"` 批准返回指定区域的像素。调用者不能传入原生库、模型路径或权限。未接入宿主、缺少项目范围、初次检查未获视觉授权或出现验证码时，默认观察不附加感知结果。
2. 获取新帧时在截图前后核对文档、来源、页面地址、视口、滚动、缩放和控件布局。将视口 PNG 解码成 RGB，按实际宽高比例把控件框从 CSS 坐标换算到图像像素，缺框保留空值。工作区接收像素、尺寸和至多 120 项控件的角色、框与公开标签，不接收选择器、执行句柄或租约。不支持的视觉视口缩放不参与融合。图标匹配需要独立复采时保留两次采集，融合复用最后一次取证。推理完成后和发布裁图前重新核对授权、标签实例、主文档加载标识和工作区有效性。途中撤权不发布结果。
3. 每次 Operator 尝试的邮箱独立持有工作区池。按业务系统、项目、工位、运行、UnitRun、会话或 Machine 调用标识、账号、标签页及来源隔离。相同标签上的不同授权也不能互读。更换标签实例、文档、授权绑定版本或感知宿主后原视图失效。访问变化触发复查，撤权时释放相应订阅和工作区。关闭尝试同时关闭池，在途请求不能继续发布。
4. 每个池默认最多 4 个工作区，空闲 60 秒释放。满额时优先回收没有在途请求且最久未采集的工作区。每个工作区至多索引最近 128 个已发出的帧号。原生存储可提前回收或降质，复读不再截图，也不延长保留期。质量包括 `exact`、`reduced`、`coarse` 和 `media_skipped`。细节与裁图仅允许精确帧，裁图编码后还要复核原帧及请求范围内的图块仍精确、像素一致。已发布的附件按尝试邮箱的生命周期管理。
5. 复读时不运行当前控件经验匹配，不把当前标注附到旧帧。`perception` 与 `screenshot: true` 不能合用。历史帧不能与 `forAnnotation: true` 合用，写入标注仍须按 5.5 节获取当前依据。只读观察不派发动作，不改变 Machine 检查点或替代业务回执。

### 5.9 已授权桌面的视觉结构与历史

1. 同步和异步应用可注入 `desktopPerception`。宿主持有真实采集连接，在 `authorize(scope)` 核对业务系统、项目、工位、运行、UnitRun 和 `surfaceId`。只有当前尝试和宿主授权同时有效时，Operator 或接手脚本才能读取。默认关闭。传输、连接地址、凭据和模型加载都留在可信宿主。
2. `desktop.observe` 仅接受宿主分配的 `surfaceId` 和可选 `perception`。脚本用 `desktopSurface(surfaceId).observe(perception?)`。标识以 ASCII 字母或数字开头，后续只允许字母、数字、下划线、点或连字符，共 1 至 96 个字符。查询沿用 4.2 的帧、视图、细节和区域约束，仅允许视觉来源 `vision`，缺省即选该来源。返回 `{ perception }`，不提供网页元素、选择器或点击权限。视觉结构和详情均标记 `can_act:false`。观察不执行输入或写入经验，经验授权与标注请求见 5.10。
3. 宿主返回非空代次 `generation` 与独立的 `pixels` 许可。重新连接、授权重发或来源改绑必须轮换代次。可用 `onRevoke` 立即通知销毁。每次请求都复查授权，采集前后、推理后和裁图交付前也要复核。宿主提供同代次递增的 `sequence` 和 RGB 画面，每边最多 8192 像素，面积最多 16,777,216 像素。模型只接收三个字段 `rgb`、`width`、`height`。尺寸切换会新建视图。序号重复或回退不推进模型。
4. 每个尝试邮箱另有最多 4 个桌面工作区，单一范围串行读取，空闲 60 秒到期。每个工作区最多索引 128 个版本，原生历史可更早淘汰。指定原 `viewId` 与 `frame` 的读取不截图、不续期。只读详情和 PNG 要求精确证据，裁片还要求像素授权。编码后从原区域再取像素，与编码前的独立副本核对，避免原生缓冲复用或单独淘汰视频图块造成误发。
5. 撤权、关闭邮箱或交接脚本时旧视图不能继续读取。新脚本沿用原任务的宿主授权检查，必须重新观察。PNG 附件位于原尝试的 `responses/visual` 目录，随邮箱清理，交接时不复制到新邮箱。宿主负责停止自己管理的连接。业务经验的持久化边界见 5.7。
6. 可信桌面会话可提供同步的 `comparePixels(previous, current)`。仅当同一工作区、同一授权代次和尺寸下连续两次成功的新观察均为 `exact`，MAO 才在最后一次授权复查后调用它，并在当前结果中附带 `perception.pixelChange`。其中 `previousFrame` 由 MAO 指向上次成功的新观察，`status` 仅接受 `unchanged`、`changed` 或 `unknown`。宿主必须核验两帧完整的精确 RGB，任一图块已淘汰时返回 `unknown`。异常或其他返回值也按 `unknown` 处理。比较中撤权或过期时拒绝交付。首次观察、成功交付降质帧后的首次观察和未实现该能力的宿主均省略此字段。复读不触发比较、不返回此字段，也不更新比较基准。比较不传出像素，不改变裁片权限，不能据此判定动作成功。

### 5.10 桌面标注与经验回填

1. 在 5.9 的桌面授权中，宿主可另授予 `experience: "read"` 或 `"write"`。缺省不读写经验。两者都允许从 5.7 的当前分区匹配已核准经验，只有 `"write"` 可以新建、纠正和撤销。该授权独立于像素导出，不提供输入权限。调用方不能通过请求参数授予权限或指定分区。
2. `desktop.observe` 仅在最新帧的质量为 `exact` 且未请求 `region` 时附加经验。宿主会话可实现 `matchExperience`，用当前画面核对本分区的候选。匹配结果超过 512 项时不采用，匹配期间被修改或撤销的修订不得回填。同一目标有冲突的工具解释时只保留情境。仅返回匹配的已验证语义及其修订，不传递原型、上下文摘要或外围描述符。经验仅作参考，不能代替操作授权或业务回执。
3. 主对象和显式展开的细节可含 `annotations`。自动匹配到的未展开细节只返回 `{box, can_act:false, annotations}`，放在 `matched_details` 或 `objects[].details`，不发放引用。启用匹配时，`annotation_count` 为附带的标注总数，`annotated_count` 为带标注的目标数。两项均按此次响应计算。
4. `desktop.annotate` 新建或更正时接受 `{surfaceId, viewId, frame, target, annotation}`。脚本使用 `desktopSurface(surfaceId).annotate(annotation, {viewId, frame, target})`。宿主会话需提供 `experienceEvidence`。在有写入权限时观察最新精确帧，`target` 原样使用已展示、有边界框且唯一的主对象或显式细节 `ref`，不能用坐标、旧帧或尚未展开的细节替代。需要细节时在该帧调用 `observe({viewId, frame, details:true})` 后再选引用。读取旧帧不能把它变成当前帧。写入前须复查当前控件位置、所属关系和视觉证据。
5. `annotation` 沿用 5.5 的八个字段，无 `status`。`id` 和 `semanticKey` 须匹配 `^[a-z0-9][a-z0-9_.-]{0,95}$`，说明字段限 256 个字符，禁止提交凭据或私密内容。初始修订号为零，更正时提交当前修订。宿主可在 `approveExperience(scope, generation, annotation)` 中审核，只有明确批准的记录才能作为 `verified` 回填。未经批准的 `candidate` 不能覆盖已验证记录。撤销请求只传 `{surfaceId, annotation:{id, revision, revoke:true}}`，脚本省略第二参数，不取画面证据。写入回执为 `{id, revision, status}`，撤销回执的状态为 `revoked`。
6. 桌面误检反馈默认关闭。仅宿主打开的会话声明 `supportsNegative: true`，且实现 `matchExperience` 时，才向其传递 5.7 中的已核准误检记录。新增或更正为 `kind: "hallucination"` 还须有写授权、`experienceEvidence` 和宿主 `approveExperience`。授权与审批流程同上。未启用时禁止该类写入，已有记录仍可按修订撤销。
7. 匹配器核对当前上下文、原型及外围后，仅通过 `{id, revision, target}` 直接指向唯一的 `r` 对象或本帧已展开的 `g` 细节。MAO 复读已核准修订，若候选集合或任一修订在匹配期间变化，本次不隐藏对象。同一误检记录多次命中、引用重复、仅有坐标、同一目标有正向说明、目标有子节点或挂载的局部细节时均保留该行。即使子节点也需隐藏，仍保留原父节点。
8. 仅从交付给 Agent 的 `objects` 和 `details` 移除核准误检，保留其他引用及顺序。`suppressed_count` 是本次实际隐藏的唯一行数，未命中时为零，未启用或未匹配经验时省略。误检记录不加入 `annotations`，不计入标注条数。隐藏后的引用不能作为标注依据，提交前还会针对仍可用的引用重新匹配。更正或撤销后从下次读取起采用最新记录。原生工作区、历史、网页和按原像素授权读取的 `region` 不变。
9. 每个桌面会话只在当前数据库和经验分区内复用最近一次读取的至多 256 条解码结果。每次仍按授权查询已核准记录，记录 ID、修订或原始载荷变化时重新解码。关闭会话、改变授权代次或观察时失去经验授权会丢弃缓存。匹配器只接收副本。匹配返回命中后，MAO 重新按同一分区和运行归属检查已核准的 ID 与修订，查询前后均复核授权。两次窗口任一溢出或记录集合与修订不一致，均禁止本次误检隐藏。正向命中也必须仍在最近的 256 条内且修订未变。
10. 声明 `supportsNegative: true` 的可信会话可同步实现 `acceptsNegative(id, revision, iconGroup)`。MAO 仅对窗口完整、证据有效且已核准的误检记录调用。实现时仅明确返回 `true` 才复制该记录交给匹配器，缺省保留原行为。所有正向候选仍参与匹配。预筛后为空的授权观察仍调用匹配器。未交给匹配器的记录不能命中，但仍参与 256 条上限与完整修订集合复核。该接口不接受 Agent 参数。

9. 已启用误检反馈的宿主在每次有经验授权的最新精确观察中都会收到候选列表，包括撤销最后一条已验证记录后的空数组。宿主据此释放已失效的匹配轨迹。MAO 不采纳基于空列表的任何返回命中。写入前的复核、历史帧、区域裁片、未授权会话以及旧版匹配器不触发空列表通知。

### V6.1 持续感知的生命周期

本节描述 `browserPerception` 和 `desktopPerception` 的就绪页策略。需要由 Operator 显式管理观察周期或请求受控动作时，参见 [V6.2 感知租约与条件执行](perception-runtime.md)。旧观察接口继续提供只读引用，`viewId`、`frame`、`ref` 均不授予输入权限。新桌面租约中的 `r_6_` 引用仅供本次授权范围使用。修改区域用 [V6.2.1 的 `mcu.correct`](perception-runtime.md#56-桌面区域纠正)，原 `desktop.annotate` 沿用已展示的桌面控件引用。

宿主为 `ManagedBrowser.perform` 传入 `beforeInput` 时，必须同时校验目标文档，只接受带选择器的 `click`、`fill` 和 `press`。异步查找后复查文档与控制权。点击前须在悬停后复查遮挡与命中位置。退格、按键和写入文本前，复核目标唯一、可见、未被遮挡且仍持有焦点。已按下的鼠标仍需释放。普通浏览操作不自动开启这一模式。

一次成功的授权观察启动当前工作区的独立定时采集。每个工作区只允许一个在途采集，前台访问等待正在执行的采集结束。后台推进观察和完整有效页投影，不发放帧引用、不读取经验、不延长空闲期。前台仍复查有效质量、授权、文档和发布范围。撤销或关闭先摘除旧会话并唤醒等待读者，原生计算归还后再释放资源。迟到结果不得覆盖新工作区。会话撤权与在途任务取消同时发生时，保留宿主给出的会话拒绝原因。

桌面用来源序号辨别缺帧。仅连续、同尺寸、逐帧 RGB 摘要相同的采集可跳过重复编码。真正跳号切断关联，缺少支持的旧会话需要重建。浏览器通过授权的只读视口通道重新核对布局、标签实例、文档、来源和验证码。后台不持有短期动作租约，动作派发会使跨动作采集失效。屏幕变化不能证明业务成功，操作仍须当前租约和动作前核验。

浏览器感知内部的前台与后台采集均请求全视口无损 PNG，优先使用 Chrome 的快速编码。普通截图附件和验证码取证沿用各自的采集参数。PNG 解码器单独处理 Up 行滤波，保留 CRC、格式和解压长度校验。后台仍逐次截图。仅当当前工作区已有精确页、布局匹配、采集前后授权有效且新 PNG 与已校验 PNG 的 SHA-256 相同时，可跳过解码和 RGB 比较。仅为不超过 1 MiB 的 PNG 记录摘要，未命中时完整解码并比较像素。摘要随就绪页失效，不保存原始 PNG，也不赋予动作证明。

## 6. 错误

`DESKTOP_PERCEPTION_INVALID` 表示桌面请求或区域不合法，`DESKTOP_PERCEPTION_DENIED` 表示未安装服务或缺少授权。收到 `DESKTOP_PERCEPTION_EXPIRED` 时重新观察，不得以新帧顶替旧证据。`DESKTOP_PERCEPTION_BUSY` 表示同一桌面正在读取或池已满。`DESKTOP_PERCEPTION_UNAVAILABLE` 表示采集、格式或原生处理故障，调用方看不到内部诊断。工位已停止时沿用 `AUTHORED_MACHINE_CALL_ENDED`。

`BROWSER_MACHINE_CALL_CONFLICT` 表示复用调用标识时输入或定义不符。`BROWSER_MACHINE_BUSY` 表示并发调用或检查点变化。`BROWSER_MACHINE_RECEIPT_REQUIRED` 表示前一动作仍需核验。授权失效报 `BROWSER_MACHINE_ACCESS_ENDED`。普通页面动作遇到验证可返回 `BROWSER_HUMAN_VERIFICATION_REQUIRED`。

`UI_EXPERIENCE_INVALID` 表示字段、标注依据或原型无效。`UI_EXPERIENCE_NO_EVIDENCE` 表示没有可靠控件依据。`UI_EXPERIENCE_CONFLICT` 表示修订、归属或撤销状态不允许本次写入。`UI_EXPERIENCE_PAGE_CHANGED` 表示匹配期间页面已变化，应重新读取。原会话授权和 Machine 检查点失效仍沿用对应的浏览器错误。

| 感知错误 | 处理 |
|---|---|
| `BROWSER_PERCEPTION_INVALID` | 检查来源、字段、帧号与视图配对、细节选项或区域范围 |
| `BROWSER_PERCEPTION_DENIED` | 显式感知请求缺少宿主或授权、像素权限不足、复读与标注混用或读取期间视觉授权被撤销。停止读取受限证据 |
| `BROWSER_PERCEPTION_EXPIRED` | 视图或帧失效、跨范围复读、截图期间布局变化，或细节与裁图缺少精确证据。重新观察当前授权页 |
| `BROWSER_PERCEPTION_BUSY` | 同一范围仍有感知请求在途，等其结束 |
| `BROWSER_PERCEPTION_UNAVAILABLE` | 显式请求的原生处理失败或返回无效。默认观察在可选原生处理失败时复查授权，保留原页面，不回传宿主诊断 |

浏览器会话已撤销、Machine 授权已结束或检查点已变化时，原有会话和 Machine 错误继续生效。

## 7. 验收测试

- 验收：`backend/tests/crossdesk-local.test.ts#signed host upgrades preflight before activation and only fall back to a freshly authorized digest`
- 验收：`backend/tests/crossdesk-local.test.ts#the distribution binary can pass preflight without opening a desktop session`

- 验收：`backend/tests/crossdesk-local.test.ts#window semantics preserve model indices and conflicts without granting input`
- 验收：`backend/tests/crossdesk-local.test.ts#the native MCU model observes an authorized CrossDesk window and retains geometric controls`

- 验收：`backend/tests/crossdesk-local.test.ts#desktop installation is opt-in, coalesced, pinned to the platform and cancelled by revocation`
- 验收：`backend/tests/crossdesk-local.test.ts#a desktop-only workbench streams a real frame format, gates input on source confirmation and pauses on viewer loss`
- 验收：`backend/tests/crossdesk-local.test.ts#desktop takeover invalidates the old MCU source and requires a new observation before agent input`

- 验收：`backend/tests/managed-browser.test.ts#Chrome keeps a disconnected workbench paused until explicit handback and fences two viewers`
- 验收：`backend/tests/managed-browser.test.ts#workbench leases require explicit current challenges even for a blocking dialog or file staging`
- 验收：`backend/tests/web-runtime-settings.test.ts#the workbench watches by default and only explicit control can create, type or hand back`

- 验收：`backend/tests/operator-perception.test.ts#Operator MCU corrections require desktop annotation rights and a current observation in the same mailbox`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on SQLite`
- 验收：`backend/tests/operator-perception.test.ts#Operator MCU mailbox binds issued plans to a live attempt and rotates on handoff on async SQLite`

- 验收：`backend/tests/continuous-perception.test.ts#incremental reads only compare the last compatible published page and rotate current aliases`
- 验收：`backend/tests/continuous-perception.test.ts#expired views, annotations and incomplete pages cannot produce a misleading delta`
- 验收：`backend/tests/continuous-perception.test.ts#the perception loop bounds concurrent captures and releases waiters when revoked`
- 验收：`backend/tests/continuous-perception.test.ts#failed capture stops scheduling and untrusted cadence is rejected`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous prewarms effective pages without issuing unpublished frames`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous keeps real source gaps across identical captures`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous retires unsequenced legacy sessions and keeps default reads synchronous`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous refreshes cold starts and stale or evicted effective pages once`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous refresh never reuses an expired grant after slow initialization`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous serializes requests against native inference and defers native disposal`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous cancels pending capture on scope grant size or policy change`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous idle time never renews from polling or replay`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous refuses guest policy injection and suppresses deltas under experience grants`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous keeps rejected or revoked first frames out of history`
- 验收：`backend/tests/desktop-continuous.test.ts#desktop continuous never publishes a degraded or revoked prewarm as a fresh hit`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser continuous sampling warms fused pages, compares every pixel and never retains request leases`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser repeated PNGs still check layout and reject corrupt replacements`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser precomputation never becomes the since baseline until published`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser dispatch isolates tabs and discards a capture crossing an action or a layout change`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser background stops on grant, visual source, tab or document change and never renews idle expiry`
- 验收：`backend/tests/browser-continuous-perception.test.ts#cancelling browser inference detaches readers, forbids stale merges and closes after the worker settles`
- 验收：`backend/tests/browser-continuous-perception.test.ts#in-flight invalidation preserves a session denial and never publishes its frame`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser dispatch cancels in-flight native advances and retires that workspace`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser since rejects malformed cursors, retained or detail requests and guest policy controls`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser cold open refreshes stale pixels without recycling the workspace or rebinding matcher evidence`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser stale inference is not issued and degraded pages cannot renew a ready snapshot`
- 验收：`backend/tests/browser-continuous-perception.test.ts#browser policy withdrawal stops sampling and a synchronous host stays on demand`
- 验收：`backend/tests/operator-machine-client.test.ts#desktop SDK forwards the previous published cursor without switching surfaces`

- 验收：`backend/tests/desktop-perception.test.ts#desktop replays pinned vision frames and exact pixel crops without recapture`
- 验收：`backend/tests/desktop-perception.test.ts#desktop compares fresh exact pixels independently of changing object counts and replay`
- 验收：`backend/tests/desktop-perception.test.ts#desktop limits pixel status to trusted values and keeps only published exact baselines`
- 验收：`backend/tests/desktop-perception.test.ts#desktop compares pixels after the final grant check and rejects revocation during comparison`
- 验收：`backend/tests/desktop-perception.test.ts#desktop rejects invalid requests before authorization and redacts host diagnostics`
- 验收：`backend/tests/desktop-perception.test.ts#desktop rejects malformed captures and browser rows from the visual host`
- 验收：`backend/tests/desktop-perception.test.ts#desktop scopes frames to the attempt, surface, host and grant generation`
- 验收：`backend/tests/desktop-perception.test.ts#desktop retires resized sessions and rejects unsequenced captures and duplicate frames`
- 验收：`backend/tests/desktop-perception.test.ts#desktop rechecks access around capture, native inference and pixel publication`
- 验收：`backend/tests/desktop-perception.test.ts#desktop rejects degraded or changed pixels without exposing an attachment`
- 验收：`backend/tests/desktop-perception.test.ts#desktop rejects a crop overwritten in a reused native read buffer`
- 验收：`backend/tests/desktop-perception.test.ts#desktop serializes one surface and cancels pending work on revocation or close`
- 验收：`backend/tests/desktop-perception.test.ts#desktop bounds sessions and frame history without renewing either on replay`
- 验收：`backend/tests/desktop-mailbox.test.ts#desktop mailbox hands a script a fresh workspace and never forwards a client supplied endpoint`
- 验收：`backend/tests/operator-machine-client.test.ts#desktop SDK binds read-only observations and retained crops to one host surface`
- 验收：`backend/tests/operator-machine-client.test.ts#desktop SDK binds annotation edits to displayed references and revokes by revision`
- 验收：`backend/tests/operator-machine-client.test.ts#desktop contracts describe separate experience grants for Operators and scripts in every locale`
- 验收：`backend/tests/operator-machine-client.test.ts#desktop mailbox routes annotation checks through each attempt without enabling input`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop annotations require current published targets and explicit write access`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop hallucinations require explicit host capability and leave raw evidence intact`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop negative matches preserve ambiguous targets, annotated containers and current revisions`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop negative matchers receive empty authorized reads after revocation without publishing stale hits`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop suppresses at 256 verified records and preserves positives without suppression on overflow`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop prefilter skips only selected negatives and rejects stale, mutated or invented matches`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop prefilter counts every verified row and delivers empty reads across overflow and revocation`
- 验收：`backend/tests/desktop-perception-experience.test.ts#desktop experience joins verified revisions without exporting host evidence`
- 验收：`backend/tests/desktop-experience-operator.test.ts#Operator desktop experience survives attempts and isolates owners and surfaces on SQLite`
- 验收：`backend/tests/desktop-experience-operator.test.ts#Operator desktop experience survives attempts and isolates owners and surfaces on async SQLite`

- 验收：`backend/tests/ui-experience.test.ts#perception and full screenshot requests cannot be mixed on either browser route`
- 验收：`backend/tests/browser-perception.test.ts#perception rejects same-origin reloads during inference and crop reads`
- 验收：`backend/tests/browser-perception.test.ts#perception releases every subscription and workspace despite teardown failures`
- 验收：`backend/tests/browser-perception.test.ts#perception rejects degraded details and crops without dropping other frames`
- 验收：`backend/tests/browser-perception.test.ts#perception refuses uncalibrated viewport scales before inference`
- 验收：`backend/tests/browser-perception.test.ts#perception invalidates pending captures only within the selected attempt and resource`

- 验收：`backend/tests/browser-perception.test.ts#perception accepts only bound frame queries and never publishes the host interface`
- 验收：`backend/tests/browser-perception.test.ts#perception evicts bounded workspaces and releases subscriptions on idle and close`
- 验收：`backend/tests/browser-perception.test.ts#perception closes in-flight reads and refuses competing publication on one session`
- 验收：`backend/tests/browser-perception.test.ts#perception rechecks grants after native inference and before publishing any crop`
- 验收：`backend/tests/browser-perception.test.ts#optional native failure preserves ordinary observation and explicit reads report unavailable`
- 验收：`backend/tests/ui-experience.test.ts#browser observation preserves the original page and attaches verified experience only to authorized perception`
- 验收：`backend/tests/ui-experience.test.ts#perception history cannot cross an authorization, attempt, tab incarnation or document`
- 验收：`backend/tests/ui-experience.test.ts#paused Machine observations isolate each call and reject retained pixels after account revocation`
- 验收：`backend/tests/ui-experience.test.ts#perception frame reads require current visual and independent pixel grants`
- 验收：`backend/tests/ui-experience.test.ts#session grant revoked during screenshot prevents publishing the observation`
- 验收：`backend/tests/ui-experience.test.ts#perception keeps earlier frames in one document and rejects a scroll during capture`
- 验收：`backend/tests/operator-machine-client.test.ts#browser SDK preserves page snapshots and rereads perception within the original session or paused Machine call`

- 验收：`backend/tests/desktop-experience.test.ts#sync desktop experience persists approved evidence and isolates surfaces through revocation and purge`
- 验收：`backend/tests/desktop-experience.test.ts#async desktop experience persists approved evidence and isolates surfaces through revocation and purge`
- 验收：`backend/tests/ui-experience.test.ts#Operator session and paused Machine share authorized observations but not write authority from tool arguments`
- 验收：`backend/tests/ui-experience.test.ts#Browser experience follows the exact running Operator and stops on pause on SQLite`
- 验收：`backend/tests/ui-experience.test.ts#Browser experience follows the exact running Operator and stops on pause on async SQLite`
- 验收：`backend/tests/ui-experience.test.ts#read checks revision again after model inference and rejects a different document`
- 验收：`backend/tests/ui-experience.test.ts#missing geometry never triggers extraction and lost authorization prevents publication`
- 验收：`backend/tests/ui-experience.test.ts#conflicting verified tool meanings stay hidden without suppressing independent situation hints`
- 验收：`backend/tests/ui-experience.test.ts#Chrome PNG decoding verifies checksums, row filters and complete RGB or RGBA data`
- 验收：`backend/tests/ui-experience.test.ts#Chrome Up rows preserve first-row bytes, modulo overflow and split IDAT boundaries`
- 验收：`backend/tests/operator-machine-client.test.ts#browser SDK binds annotation versions to the authorized session and original Machine request`

- 验收：`backend/tests/host-browser.test.ts#browser-login resolves only a local enrolled target, withdraws the profile and rotates owner consent`
- 验收：`backend/tests/host-browser.test.ts#browser operator actions require exact owner and unit grants and never resend uncertain writes`
- 验收：`backend/tests/host-browser.test.ts#browser owner rules reject arbitrary targets, scripts and cross-origin form destinations`
- 验收：`backend/tests/host-browser.test.ts#an isolated Chrome profile submits one authorized same-origin form through the Operator channel`

- 验收：`backend/tests/host-browser.test.ts#host browser checks require owner approval and allow neither arbitrary targets nor page data in results`
- 验收：`backend/tests/host-browser.test.ts#a browser health request crosses the node channel without disclosing the local account or target`
- 验收：`backend/tests/host-browser.test.ts#real managed Chrome verifies the exact visible owner marker and rejects URL variants on a synthetic page`

- 验收：`backend/tests/browser-authorization.test.ts#applied web health rules stay scoped and independent of authorization on both stores`

- 验收：`backend/tests/browser-machine.test.ts#only a direct dedicated Operator grant can restore its missing root tab for observation`
- 验收：`backend/tests/browser-machine.test.ts#cold Operator observation waits for the committed document and stops on timeout, revocation or redirect`
- 验收：`backend/tests/browser-authorization.test.ts#an Operator login survives restart, confirms only the requested site and reuses its tab once`

- 验收：`backend/tests/browser-machine.test.ts#paused Machine batches validate the entire plan and retain uncertain receipts on failure`
- 验收：`backend/tests/browser-machine.test.ts#session batches share one lease and stop at revocation, timeout or oversized output`
- 验收：`backend/tests/operator-machine-client.test.ts#browser SDK keeps the session or paused call fixed across compact operations`
- 验收：`backend/tests/operator-machine-client.test.ts#interactive browse review chooses one visible candidate and restores scoped deduplication without network access`
- 验收：`backend/tests/operator-machine-client.test.ts#the Operator can follow several leads, comments and counterexamples without a default reading cap`

- 验收：`backend/tests/browser-authorization.test.ts#an ordinary browser request issues one scoped card and only its live attempt may resume after login`

- 验收：`backend/tests/browser-authorization.test.ts#generic card cancellation uses the authorization lifecycle in both control planes`
- 验收：`backend/tests/browser-authorization.test.ts#cancelling a direct login closes only its waiting attempt and preserves an independent pause`

- 验收：`backend/tests/browser-machine.test.ts#keeps an already dispatched action uncertain across a captcha pause and resumes after the receipt`
- 验收：`backend/tests/browser-machine.test.ts#hands over a page change, verifies the agent's actual steps, promotes the recipe, and replays success without clicking again`
- 验收：`backend/tests/browser-machine.test.ts#Operator resumes the exact verified tab and loses that session after revocation`
- 验收：`backend/tests/browser-machine.test.ts#Operator uses a manually confirmed business tab without a verification selector`
- 验收：`backend/tests/browser-machine.test.ts#authorized session fill accepts literal text and value without mixing in Machine input bindings`
- 验收：`backend/tests/browser-machine.test.ts#async Operator mailbox lists and calls a cross-system browser Machine only with both bindings`
- 验收：`backend/tests/browser-authorization.test.ts#an Agent's semantic card binds observed controls to one document and a single click`
- 验收：`backend/tests/browser-captcha.test.ts#captcha scan normalization keeps CSS geometry and redacts page copy`
- 验收：`backend/tests/research-browser.test.ts#research browser opens an anonymous profile when no account is selected`
- 验收：`backend/tests/research-browser.test.ts#anonymous Operator research returns only the current script value without recording page evidence in events`
- 验收：`backend/tests/research-browser.test.ts#research keeps named accounts, other owners, subframes and non-script actions snapshot-only`
- 验收：`backend/tests/research-browser.test.ts#anonymous research script values enforce byte limits, public pages and live ownership`
- 验收：`backend/tests/bun-runtime.test.ts#Bun runtime shares browser driver installation, retries a broken package and reuses a verified version offline`
- 验收：`backend/tests/managed-browser.test.ts#bound browser actions recheck authority and document after asynchronous lookup before dispatch`
- 验收：`backend/tests/browser-login-observer.test.ts#login observer scopes bindings to explicit isolated contexts without enabling Runtime`
- 验收：`backend/tests/browser-login-observer.test.ts#login observer reinstalls after navigation and recovers a context destroyed during installation`
- 验收：`backend/tests/browser-login-observer.test.ts#login observer releases every owner and stops retries and pending installation on cancellation`
- 验收：`backend/tests/browser-login-observer.test.ts#login observer retries transient navigation failures and closes when its CDP session detaches`
- 验收：`backend/tests/browser-login-observer.test.ts#login observer reports installation errors and removes partially installed bindings`
- 验收：`backend/tests/browser-login-observer.test.ts#real Chrome login bindings survive redirects and reloads with Runtime events disabled`
- 验收：`backend/tests/browser-authorization.test.ts#web authorization releases login observers on verification, cancellation, rejection and shutdown`
- 验收：`backend/tests/browser-authorization.test.ts#real Chrome confirms a web authorization after a full-page login redirect and a delayed marker`
- 验收：`backend/tests/managed-browser.test.ts#host Chrome uses its reported version unless a major is explicitly pinned`
- 验收：`backend/tests/managed-browser.test.ts#browser runtime selects CloakBrowser externally and limits Chrome CDP to loopback`
- 验收：`backend/tests/managed-browser.test.ts#a Chrome CDP connection cannot silently share one profile across named browser accounts`
- 验收：`backend/tests/managed-browser.test.ts#managed browser connects to a local CDP Chrome and detaches without closing it`
- 验收：`backend/tests/bun-runtime.test.ts#CloakBrowser can be loaded from a separately managed pinned runtime`
- 验收：`backend/tests/managed-browser.test.ts#Chrome installs from a verified ZIP with Bun alone and rejects paths outside its package`
- 验收：`backend/tests/managed-browser.test.ts#an existing Chrome installation can be reused offline without reporting download progress`

三系统本机验收额外执行 `bun run verify:local --install --chrome`，要求真实用例 `real local Chrome probes its version, enforces a pin and prints with separate profiles` 通过。该用例分别启动实际浏览器进行版本探测、独立资料目录打印和错误版本锁定检查。正常探测与错误版本检查均订阅状态变化，等待启动结束后分别断言就绪或版本不匹配，单次等待上限为 30 秒。真实浏览器结果单独记录。

Linux 仅在真实浏览器验收的 PATH 增加临时目录，按需链接系统提供的 `readlink`、`dirname`、`mkdir`、`touch` 和 `cat`，供 Chrome 启动脚本调用。普通验收和真实浏览器验收都在子进程中检查 Bun 运行时及 Node、npm、npx、Git 和容器工具不可见。

核对原页恢复、待确认动作保护、流程提升、跨系统授权、控件单次消费和匿名研究档案。`browser-machine.test.ts` 中的真实 Chrome 用例仅在设置 `MAO_TEST_CHROME_EXECUTABLE` 时注册，`managed-browser.test.ts` 的真实本机探测与打印用例使用 `MAO_TEST_CHROME` 指定浏览器程序，应与普通回归分开报告。

## 8. 错误示范与正确示范

错误做法是提交后遇到断连就换 `requestId` 重新点击。正确做法是保留原调用及输入，先核对业务回执。另一 UnitRun 即使输入完全一致也会建立新调用。

## 9. 风险与注意事项

页面可能含个人资料和登录凭据。图像只供本次尝试使用，验证审计不得写入题目、坐标、图像、输入或密钥。若接收方状态无法确认，必须保留不确定性，不能宣称交付成功。

