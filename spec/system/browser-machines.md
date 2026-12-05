# 浏览器 Machine

## 1. 目的与范围

浏览器 Machine 是可调用的业务单元。它记录命名账号、入口页面和可选流程，复用该账号在内置 Chrome 中的登录态。Foreman 通过 `business.machine.browser.publish` 登记 Machine，使用 `business.resource.bind` 绑定 `browser_account`。跨生产单元调用时，还需要给调用方绑定该 `machine` 资源。Operator 通过 `machine.list` 发现可调用的网页 Machine。

## 2. 依赖

持久账号档案由内置 Chrome 托管，业务数据库保存 Machine 版本、调用检查点和工位授权。只有活动工位可以通过邮箱领取页面控制权。

## 3. 接口

网页登录通过自动验证或管理员确认后，获授权的工位可以通过邮箱操作 `browser.session.list` 查到会话，并使用 `browser.session.observe` 和 `browser.session.step` 在已确认的标签页完成业务。每次操作均核对工位、账号授权、标签页及登记的业务站点。管理员确认的会话只能在当时确认的标签页中使用。撤销授权后，列表和操作随即失去该会话的访问权限。

### 图形观察和监听

Operator 在 `browser.session.observe` 或 `machine.browser.observe` 中传入 `screenshot: true`，可以读取当前标签原始分辨率的 PNG。返回值中的 `attachment.path` 相对于 `MAO_OPERATOR_MAILBOX`，只在本次工位执行期间可用。取图前后都校验工位、授权、标签实例和站点。

工位沙箱里的自编程序或已挂载的项目版本可以从 `$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs` 导入 `mountVisualWatcher(target, handler)`。传入会话 ID，或网页 Machine 的原调用参数。画面发生变化时，回调可调用 `screenshot()` 获取文件路径，或调用 `notify(message)` 通知当前 Operator。通过 `watch.notices()` 接收通知，`watch.close()` 结束挂载。其他语言可使用同一工位邮箱中的 `browser.session.watch`、`machine.browser.watch`、`browser.watch.frame`、`browser.watch.notify`、`browser.watch.unmount`。传入上次序号调用 `browser.watch.next` 或 `browser.watch.nextNotice` 可等待下一次变化，即使容器挂载目录无法转发操作系统通知也可用。监听标志只携带序号和状态，像素按需读取。

管理员工作台以一次性同源票据建立 WebSocket。首次连接或重连推送状态快照，然后推送变化、输入回执与 JPEG 预览。画面静止约 450 毫秒后，工作台补发当前视口的无损 PNG，保留小字和二维码的细节。旁观上限为 15 FPS，输入时提高至 30 FPS。隐藏工作台或离开其标签页会退订预览。观看者和图形监听程序共享该标签的画面采集，最后一个订阅者离开时停止采集。授权卡和网页登录监听独立于面板运行。

### 授权卡的网页操作

内置 Chrome 的启用状态和「显示浏览器工作台」独立保存，完整工作台默认为关闭。需要管理员参与时，授权卡显示真实站点域名、当前阶段和 Agent 根据页面选择的操作。

Foreman 使用 `browser.authorization.step` 的 `snapshot` 观察可见控件，通过 `browser.authorization.present` 提交 `projectId`、`authorizationId` 和 `actions`。每项包含操作 `id` 和站点上的控件名称 `name`，可用 `role` 或 `selector` 消除歧义。例如 `{"id":"choose-method","role":"tab","name":"其他登录方式"}`。平台校验控件唯一可见，卡片只接收操作标识和显示名。用户点击时，平台重新校验授权事项、当前标签、文档和真实控件，然后向 Chrome 发送鼠标事件。相同修订只消费一次。Foreman 可在下一次快照的 `cardReceipt` 中读取结果，继续观察并生成下一步。重新连接不会重发已经消费的操作。

授权卡的「在 MAO 浏览器中继续」在管理员的网页中打开服务端托管的 Chrome。该账号的持久档案与 Machine 共用。即使工作台入口已隐藏，管理员也可以用一次性同源票据进入该申请的标签页和关联子窗口。工作台显示实际站点来源，输入作用于原页。浏览器事件同步页面与 JavaScript 对话框。管理员从其他设备进入同一 MAO 服务时可以接续操作。

普通网页登录申请随原资源等待保留。Foreman 登记登录入口，必要时单独登记业务站点 `businessOrigin`。配置自动验证时，后台在原授权标签及关联窗口检测已登记的页面和登录后可见的元素。管理员也可在业务站点的授权标签中确认登录，完成授权后恢复原任务。管理员可从卡片或工作台打开已登记的验证页，或选择「取消授权」以关闭该申请的标签页和关联弹窗。OAuth 授权码和设备码遵循服务商期限，WebSocket 连接票据单独过期。

## 4. 数据格式

`machine.call` 接收 `machineId`、`requestId` 和业务输入 `input`。平台将调用限定在 Machine 入口站点，并用原 `UnitRun` 和 `requestId` 将调用关联到持久标签页和流程版本。相同请求标识和输入会复用进度或已完成的回执。

## 5. 行为

流程支持 `navigate`、`click`、`fill`、`press` 和 `waitFor`。`fill` 引用输入字段名，检查点保存步骤和输入摘要。`click` 或 `press` 会先持久化检查点。涉及订单、消息等外部状态的操作应声明独立回执条件，操作前检查该回执尚未出现，操作后确认它确实出现。中断后先检查原回执，状态不明确时把页面交回 Operator。

## 6. 错误

缺少流程、选择器变更或标签页重启导致无法继续时，调用返回 `needs_agent`。Operator 保留原请求标识和输入，使用 `machine.browser.observe` 检查现有页面，再用 `machine.browser.step` 完成并记录普通网页操作。站点要求账户持有人参加验证时，可在 Chrome 工作台接管该标签页。平台收回输入权限后，Operator 可重新检查页面。

### 流程修复

Operator 使用 `machine.browser.repair` 传入业务结果的 `verify` 条件。平台检查实际结果，将已走通的步骤保存为新版本。其他调用已发布更新时，本次完成回执仍然有效，更新过的版本继续生效。Foreman 使用 `business.machine.browser.rollback` 恢复上一可用版本。

## 7. 验收测试

`backend/tests/browser-machine.test.ts` 覆盖同页接管、修改选择器、回执核验、自动启用、回退和同一请求重放。设置 `MAO_TEST_CHROME_EXECUTABLE` 后可用真实 Chrome 运行该回归。`backend/tests/authored-machine.test.ts` 覆盖现有 Bun Machine 调用契约。

## 8. 错误示范与正确示范

订单按钮发生变化时，直接重放整个流程会重复提交已成功的订单。Operator 应读取当前页的订单回执，从第一个未完成步骤继续，并以本次实际结果验证新版本。

## 9. 风险与注意事项

每次会话操作都核对授权、工位有效性和站点源。人工接管时，同标签页中的脚本等待控制权释放。恢复后的流程通过业务回执判断外部操作是否完成。

内置浏览器优先使用固定版本的正式 Google Chrome；没有可用安装时，启用后才下载 Chrome for Testing。桌面环境以 headed Chrome 去除自动化标记，无显示容器回退无头模式。站点仍可能按 IP、访问行为或自身策略要求验证；当前以正式 Chrome 打开知乎问题页作为兼容性验收，不承诺绕过站点风控。
