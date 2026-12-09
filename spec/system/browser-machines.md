# 浏览器 Machine

## 1. 目的与范围

浏览器 Machine 是可调用的业务单元。它记录命名账号、入口页面和可选流程，复用该账号在内置 Chrome 中的登录态。Foreman 通过 `business.machine.browser.publish` 登记 Machine，使用 `business.resource.bind` 绑定 `browser_account`。跨生产单元调用时，还需要给调用方绑定该 `machine` 资源。Operator 通过 `machine.list` 发现可调用的网页 Machine。

Foreman 和 Operator 还可以使用研究浏览器处理公开的 JavaScript 页面。Foreman 通过 `research.browser.open`、`research.browser.observe`、`research.browser.step` 和 `research.browser.close` 控制当前轮次的研究会话。对公开 HTTPS GET 页面，`research.fetch` 在 HTTP 或传输错误后自动借用独立研究浏览器完成一次页面读取，成功时沿用 fetch 回执结构，浏览器也失败时才把原错误返回给 Foreman。Operator 使用同名空间下的 `browser.research.*` 操作控制当前 UnitRun 的研究会话，并可用 `browser.research.screenshot` 获取当前页面的私有截图。研究运行时复用浏览器工作台的 `ManagedBrowser`、Chrome 可执行文件、代理配置、账号 profile 和登录态。`research.browser.open` 可以携带 `accountId`，其值来自 `factory.resources` 返回的已登录浏览器账号。每个会话只新增一个受租约保护的标签页，调用 `close` 或服务关闭时清理该标签页，不关闭共享浏览器。研究浏览器仍通过公开 HTTPS 地址校验和站点租约限制导航范围。

本文件同时规定 Operator 对已登录业务标签页的会话操作，以及脚本闭环与 Operator 开环的分工：

- **脚本闭环**：Machine recipe 只放可复用的业务选择器步骤；平台按检查点执行、验回执、恢复。
- **Operator 开环**：可见验证码 / 验证提示出现时，Machine 暂停；Operator 用受保护的截图和验证码动作自己解决，再用原 `machine.call` 从原检查点恢复。
- **人工兜底**：Operator 多次失败或用户明确要求时才使用 Chrome 工作台；平台不自动升级到人。

## 2. 依赖

- 内置 Chrome 账号档案、标签页和租约。
- 操作工邮箱、`platform-contract` 和 `operator-machine-client`。
- 业务回执 / `verify` 条件。
- 截图附件服务和本次 Operator attempt 的私有视觉目录。
- 登录授权的确认与恢复逻辑。

## 3. 接口

### 3.1 会话与 Machine 操作

Foreman 为 Operator 完成网页登录后，该工位可以通过邮箱操作 `browser.session.list` 查到已验证的会话，使用 `browser.session.observe` 和 `browser.session.step` 在原标签页完成业务。`machine.call` 执行已发布 recipe；`machine.browser.observe/step/repair` 用于同页接管。

平台在每次操作时核对工位、账号授权、原标签页、站点 origin 和调用输入摘要。撤销授权后，该会话会从列表中移除并停止接受 Operator 的操作。

### 3.2 验证码操作

Machine 暂停在 `reason="captcha"` 时，原 Operator 可以调用：

```text
machine.browser.captcha {
  machineId, requestId, input,
  action: { ... }
}
```

已验证登录标签页可以直接调用：

```text
browser.session.captcha {
  sessionId,
  action: { ... }
}
```

两个 op 共享动作：

| action | 参数 | 作用 |
|---|---|---|
| `scan` | 可选 `settleMs`（0–2000） | 详细扫描验证码/验证提示 |
| `look` | 无 | 截取 `itemBox`（缺失时 `box`）局部图，返回附件和 `coordinateSpace` |
| `open` | 无 | 点击“重新验证 / 重新进行验证 / 停留在当前页 / 去验证 / 继续验证”提示 |
| `clickAt` | `x,y` CSS 视口坐标 | 在验证码区域内点选 |
| `drag` | `fromX,fromY,toX,toY` | 滑块拖拽，两端都必须在验证码区域内 |
| `commit` | 无 | 点击验证码的“确认/确定/通过验证”按钮 |
| `fill` | `text`，可选 `submit` | 填写图形码；`submit` 时按 Enter |

- 动作只由验证码 op 构造，不进入 recipe、`machine.browser.step` 或 `browser.session.step` 的公开动作解析。
- 动作使用 `captcha` lease。只有该 lease 可以在验证页执行点击/拖拽；普通 `agent`、`script`、`human` lease 的页面动作仍按原语义被验证码拦截。授权卡和登录授权路径不获得该能力。
- `clickAt`/`drag` 坐标必须落在最新扫描的 `itemBox ?? box` 内，越界返回 `BROWSER_INPUT_INVALID`，因此不能借验证码入口点击验证区域以外的业务按钮。
- `captcha` 只返回扫描和截图，不改变调用的 phase/reason/checkpoint/pending。

### 3.3 图形观察

`browser.session.observe`、`machine.browser.observe`、`machine.browser.captcha look` 和 `browser.session.captcha look` 返回的图片只在本 Operator attempt 内可用。全视口截图和局部验证码截图都返回：

```json
{
  "type": "viewport-css | captcha-region",
  "usableForClickAt": true,
  "origin": {"x": 0, "y": 0},
  "viewportCss": {"width": 1280, "height": 720, "scrollY": 0},
  "imagePixels": {"width": 1280, "height": 720},
  "cssPerImagePixel": {"x": 1, "y": 1},
  "note": "clickAt uses CSS viewport coordinates"
}
```

局部图使用 `origin`、`viewportCss` 和 `cssPerImagePixel`：CSS 坐标 = `origin + 图像像素 × cssPerImagePixel`。坐标始终是 CSS 视口像素，不是 PNG 像素。

### 3.4 图形监听

工位沙箱里的自编程序或已挂载的项目版本可以从 `$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs` 导入 `mountVisualWatcher(target, handler)`。传入会话 ID，或网页 Machine 的原调用参数。画面发生变化时，回调可调用 `screenshot()` 获取文件路径，或调用 `notify(message)` 通知当前 Operator。通过 `watch.notices()` 接收通知，`watch.close()` 结束挂载。其他语言可使用同一工位邮箱中的 `browser.session.watch`、`machine.browser.watch`、`browser.watch.frame`、`browser.watch.notify`、`browser.watch.unmount`。传入上次序号调用 `browser.watch.next` 或 `browser.watch.nextNotice` 可等待下一次变化，即使容器挂载目录无法转发操作系统通知也可用。监听标志只携带序号和状态，像素按需读取。

管理员工作台以一次性同源票据建立 WebSocket。首次连接或重连推送状态快照，然后推送变化、输入回执与 JPEG 预览。旁观上限为 15 FPS，输入时提高至 30 FPS。隐藏工作台或离开其标签页会退订预览。观看者和图形监听程序共享该标签的画面采集，最后一个订阅者离开时停止采集。

### 3.5 授权卡的网页操作

内置 Chrome 的启用状态和「显示浏览器工作台」独立保存，完整工作台默认为关闭。需要管理员参与时，授权卡显示真实站点域名、当前阶段和 Agent 根据页面选择的操作。

Foreman 使用 `browser.authorization.step` 的 `snapshot` 观察可见控件，通过 `browser.authorization.present` 提交 `projectId`、`authorizationId` 和 `actions`。每项包含操作 `id` 和站点上的控件名称 `name`，可用 `role` 或 `selector` 消除歧义。平台校验控件唯一可见，卡片只接收操作标识和显示名。用户点击时，平台重新校验授权事项、当前标签、文档和真实控件，然后向 Chrome 发送鼠标事件。相同修订只消费一次。Foreman 可在下一次快照的 `cardReceipt` 中读取结果，继续观察并生成下一步。重新连接不会重发已经消费的操作。

授权卡的「在 MAO 浏览器中继续」在管理员的网页中打开服务端托管的 Chrome。该账号的持久档案与 Machine 共用。即使工作台入口已隐藏，管理员也可以用一次性同源票据进入该申请的标签页和关联子窗口。工作台显示实际站点来源，输入作用于原页。浏览器事件同步页面与 JavaScript 对话框。管理员从其他设备进入同一 MAO 服务时可以接续操作。

验证码 op 不改变授权卡：普通网页登录申请仍按原资源等待、自动验证条件和一次性验证码处理。账号持有人验证可由管理员在工作台完成，Operator 的 Machine/会话验证码能力不作用于授权卡。

## 4. 数据格式

### 4.1 扫描结果

```json
{
  "found": true,
  "kind": "geetest | point-select | image-code | slider-generic | managed-challenge | verification-gate | captcha",
  "label": "极验验证",
  "instruction": "请点击与灰色物体有相同形状的大体积绿色物品",
  "hint": "页面提示摘要",
  "box": {"x": 520, "y": 180, "width": 340, "height": 360},
  "selector": ".geetest_holder",
  "itemBox": {"x": 540, "y": 210, "width": 300, "height": 300},
  "commitBox": {"x": 760, "y": 530, "width": 80, "height": 36},
  "viewport": {"width": 1280, "height": 720, "scrollX": 0, "scrollY": 0},
  "canvas": false,
  "recommended": "point-select | drag | handoff | open"
}
```

几何字段都是 CSS 视口像素。`found:false` 时仍返回 `viewport`；`captcha` 动作返回完整对象，其余动作发现验证码时返回失败。

`verification-gate` 表示可见的“验证已过期 / 重新验证 / 停留在当前页”提示；`open` 只点击这些验证提示按钮。

### 4.2 Machine 暂停响应

```json
{
  "status": "needs_agent",
  "reason": "captcha",
  "tabId": "...",
  "checkpoint": 0,
  "uncertainStep": false,
  "captcha": { "...": "scan" }
}
```

- `checkpoint` 是已完成步骤数，不包含 `pending`。
- `uncertainStep=true` 表示某个 click/press 可能已经派发但回执尚未确认；恢复时必须先核对回执。
- `reason="captcha"` 是唯一可由原 `machine.call` 自动扫描并继续的暂停原因。

### 4.3 调用状态

持久状态为 `browser_machine_calls.state` JSON，新增可选：

```ts
entered?: boolean;
captcha?: CaptchaScan;
```

无数据库迁移。`entered` 在入口导航成功后为真；标签页实例变化时复位。`captcha` 是最近一次暂停时看到的最小扫描结果。

### 4.4 调用身份与输入

调用标识包含 `machine.id`、`caller.unitRunId` 和 `requestId`。恢复必须由**原 UnitRun** 发起，并携带完全相同的 `machineId`、`requestId` 和 `input`。

`machine.browser.observe/step/repair/watch/captcha` 也校验原输入摘要。原调用带 `input` 时，后续调用省略或改变 `input` 会返回 `BROWSER_MACHINE_CALL_CONFLICT`。换一个 UnitRun 即使参数相同也会建立新调用，不是恢复。

### 4.5 动作数据

```json
{"type":"scan"}
{"type":"look"}
{"type":"open"}
{"type":"clickAt","x":690,"y":360}
{"type":"drag","fromX":760,"fromY":548,"toX":1010,"toY":548}
{"type":"commit"}
{"type":"fill","text":"a1b2","submit":true}
```

动作只在验证码 op 内有效。`clickAt`/`drag` 坐标越界、`fill` 超长、未知动作返回 `BROWSER_MACHINE_INVALID` 或 `BROWSER_INPUT_INVALID`。

### 4.6 事件与审计

`operator.machine.call.finished` 在 `status=needs_agent` 时包含 `reason`、`tabId`、`checkpoint`、`uncertainStep` 和最小 `captcha`（found/kind/label）。

验证码 op 写入 `operator.browser.captcha` 事件，只含 `action`、`found` 和 `kind`，不含题目、坐标、图片、输入或秘密。

## 5. 行为

### 5.1 首次进入与原页恢复

- 首次调用 `entered=false`；入口导航成功后保存 `entered=true`。
- 只有 `!entered && steps 为空 && pending 为空` 才导航入口。
- 标签页实例变化时：
  - 已有步骤或 pending：返回 `tab-restarted`，走原有 `observe/step/repair`；
  - 无步骤和 pending：复位 `entered`，下次恢复重新导航入口。
- 其他暂停原因在打开页面之前直接返回，不进入 captcha 恢复分支。

### 5.2 脚本闭环与暂停

recipe 执行期间，平台在以下位置扫描：

- 每一步执行前；
- `finish` 验证前；
- 回执等待期间约每 1 秒，以及等待超时时。

发现可见验证码 / 验证提示时：

1. 保存 `phase="needs_agent"`、`reason="captcha"`、`captcha`；
2. 不执行下一步；
3. 返回 `needs_agent`，`tabId`、`checkpoint`、`uncertainStep` 保持真实值。

`click`/`press` 在保存 `pending` 后、派发前被验证码拦截时，`BROWSER_HUMAN_VERIFICATION_REQUIRED` 带 `preDispatch=true`；只有这种可证明未派发的情况清除 `pending`，恢复后重跑该步。已经开始发送输入后的任何断连、超时或验证码都保留 `pending` 和 `uncertainStep=true`。

恢复 pending 时使用现有短时回执等待；回执稍后出现则自动补登步骤，不重复点击。验证码仍在则再次暂停。

### 5.3 原调用恢复

只有原 `machine.call` 的 captcha 分支可以清除暂停状态：

1. 打开原标签页、claim script lease、校验实例；
2. 扫描验证码；
3. 仍在 → 更新 captcha 并继续等待；
4. 已消失 → `phase="running"`，清 `reason/captcha`；
5. 需要时导航入口；
6. 取回原 recipe，先处理 pending 回执，再从 `steps.length` 继续；
7. 验证前再次扫描。

`machine.browser.observe/watch/step/repair`、`machine.browser.captcha` 和截图观察不改变 phase/reason/checkpoint/pending。截图观察即使看到验证码，也保留原 `reason`，只把当前验证码放进 `captcha` 字段。

### 5.4 Operator 解验证码

1. `scan` 得到 kind/instruction/box。
2. `look` 得到局部图、`captcha` 和 `coordinateSpace`；也可用 `observe screenshot:true` 看全视口。
3. 按类型操作：
   - gate：`open`；
   - 点选：按 `itemBox`/图像坐标多次 `clickAt`；
   - 滑块：`drag`；
   - 图形码：`fill`；
   - 点选/滑块后：`commit`。
4. 再次 `scan`。失败就换点/重试；成功则用原 `machine.call` 恢复。
5. 同一 requestId/input 的重放返回已完成回执，不重复业务提交。

验证码动作不写入 recipe。临时点击留在本次调用里，后续运行不会重放。

### 5.5 会话验证码

`browser.session.captcha` 在已验证登录标签页上执行同一套 scan/look/action。它不改变登录授权卡；会话继续用 `browser.session.observe/step`。

### 5.6 其他暂停原因

选择器变化、回执缺失、标签页重启等仍返回原 `needs_agent`，由 `machine.browser.observe/step/repair` 处理；captcha 恢复分支不接管。Operator 可以先在任意 `needs_agent` 状态用 captcha op 解掉页面上的验证码，但之后仍按原 reason 修复。

### 5.7 人工兜底

人工工作台保留。只有 Operator 多次失败、或用户明确要求接管时才使用；平台不会自动创建人工事项或升级到人。管理员接管时仍使用现有 human lease 和 raw input。

### 5.8 一次业务动作

带回执的 click/press 在派发前保存 pending。验证码中断后恢复时先核对原回执；已出现则补登并不再点击，未出现才报告不确定。服务端业务提交次数不得因验证码或恢复而增加。

## 6. 错误

| 码 | 何时 | detail |
|---|---|---|
| `BROWSER_HUMAN_VERIFICATION_REQUIRED` | 普通页面动作遇到可见验证码 | `captcha`，派发前拦截时 `preDispatch=true` |
| `BROWSER_INPUT_INVALID` | 验证码动作参数非法，或 clickAt/drag 超出验证区域 | — |
| `BROWSER_ELEMENT_UNAVAILABLE` | 没有可见验证码、确认按钮或验证码输入框 | — |
| `BROWSER_MACHINE_CALL_CONFLICT` | requestId/UnitRun 不匹配，或后续调用缺少原 input | — |
| `BROWSER_MACHINE_RECEIPT_REQUIRED` | pending 回执未确认，或 pending 先于新的页面操作 | — |
| `BROWSER_TAB_BUSY` | 标签页被另一个 lease 占用 | — |
| `BROWSER_MACHINE_BUSY` | 同一调用正在执行或检查点已变更 | — |

验证码不是自动升级原因；上述错误由 Operator 自己判断重试、观察或人工兜底。

## 7. 验收测试

- `backend/tests/browser-captcha.test.ts`：验证码 pattern、推荐策略、扫描脱敏、坐标换算、截图/captcha 绑定。
- `backend/tests/browser-machine.test.ts`：
  - 首次进入、原页恢复、entered 不重复导航；
  - preDispatch/postDispatch pending、回执等待、恰好一次；
  - 截图不改状态、保留原 reason；
  - 原 UnitRun、原 input、captcha 动作边界；
  - 真实 Chrome：验证提示 → 点选验证码 → Agent 解题 → 原调用恢复，订单计数为 1；
  - 真实 Chrome：入口页第一步之前暂停、恢复不重新请求入口；
  - 真实 Chrome：普通轮播不暂停；
  - Session captcha。
- `backend/tests/managed-browser.test.ts`：截图、标签页/profile 隔离和现有工作台行为。

设置 `MAO_TEST_CHROME_EXECUTABLE` 后运行真实 Chrome 回归。

## 8. 错误示范与正确示范

```text
✖ 验证码暂停后直接重试 machine.call，期望页面自己恢复
✔ 先 machine.browser.captcha scan/look/open/clickAt/drag/fill/commit，再 machine.call

✖ 开新 UnitRun 或重新发一个新的 requestId 去接旧暂停
✔ 用原 UnitRun、原 machineId、原 requestId、原 input 恢复

✖ 后续调用省略原 input
✔ 原调用带 input 时，observe/step/repair/captcha/恢复都带完全相同的 input

✖ 已点提交但回执未知时再次点击
✔ 保留 pending，恢复时先等待并核对原回执；已出现则补登，不再点击

✖ 用验证码 clickAt 去点页面上的业务按钮
✔ clickAt/drag 只允许验证码 itemBox/box 内；业务页面修复仍走 step/repair

✖ 截图看到验证码就覆盖原 reason
✔ 保留原 reason，把当前验证码放在 captcha 字段，由 Operator 决定修复顺序
```

## 9. 风险与注意事项

- **误报**：选择器只匹配验证专用类名；普通 `.slider`/`.slide` 轮播不触发。未知验证码可能漏检，按普通页面错误处理。
- **坐标**：clickAt/drag 使用 CSS 视口坐标；局部截图必须用 `origin` 和 `cssPerImagePixel` 换算。
- **权限**：只有 captcha lease 可在验证页动作；授权卡、Foreman 登录和普通 lease 的行为不变。
- **状态**：captcha op 和截图不改变调用状态；只有原 `machine.call` 恢复。原 UnitRun 和原 input 是身份边界。
- **业务副作用**：pending 回执未确认时不得开始新的页面操作；恢复等待有上限，超时后交回 Operator/人工判断。
- **人工兜底**：平台不自动升级到人；Operator 失败时由用户在现有工作台接管。
- **截图内容**：可能含账号信息；只写本次 Operator attempt 的私有目录，事件与日志不记录题目、坐标或图片。
- **recipe**：验证码点击和一次性操作不进入 recipe；recipe 只保留可复用的业务选择器步骤。
