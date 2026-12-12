# Operator 到 Foreman 的消息契约

Operator 运行期间遇到能力边界、缺少资源、权限请求、失败或产生可交付物时，平台把消息持久化为 `operator_foreman_signals`，同时写入业务 talk 并排入 Foreman inbox。该路径只唤醒 Foreman，不向人发起审批或高风险通知。

## 消息字段

每条消息包含 `runId`、`unitRunId`、`unitId`、`businessSystemId`、面向人的 `summary`，可选的 `detail`、`requiredResource`、`requestedAction` 和文件或物料 `refs`。`kind` 支持 `permission_request`、`secret_request`、`resource_request`、`blocked`、`failed`、`artifact_produced`、`completed` 和 `question`。`severity` 支持 `info`、`warning`、`blocking` 和 `error`。`permission_request` 可以增加结构化 `permissionRequest`，字段包括 `runAs`、`uid`、`gid`、`linuxCapabilities`、`noNewPrivileges`、`readOnly`、`writableMounts`、`sourceWrite`、`mcpTools`、`services` 和 `network`。`question` 还要求 `options` 为非空的 `{value,label}` 数组，可选 `allow_custom` 布尔值。未提供 `allow_custom` 时人工问题卡保留第四行自由文本输入，传入 `false` 时只接受预置选项。自由文本与预置选项都沿用原 Foreman `inboxId` 追加回答，长度上限为 4000 个字符。

Harness 可以通过 `mao.operator_signal` 事件发送消息。脚本 Operator 使用同一平台消息端口，平台写入 `MAO_PLATFORM_CONTRACT_ROOT/AGENTS.md` 和按需读取的 `contract/` 文件，项目自身的 `AGENTS.md` 与文档仍属于项目输入。

官方 Harness 的 `mao.secret_request` 会按工位运行收集去重后的密钥名称，生成一条阻塞的 `secret_request` 消息。Foreman 通过 `factory.resources` 检索工厂中可调度的业务资源，并通过 `business.resource.resolve` 逐项处理。只有 Foreman 选择 `request_human` 时才会为密钥补充创建人工待办。

资源绑定默认长期有效，按工位和用途名称保存。Foreman 通过 `business.resource.bind` 预先配置绑定，也可以通过 `business.resource.revoke` 撤销。绑定使用资源 ID，密钥仍由 Vault 在执行阶段读取。所有本轮申请项就绪后，平台写入处理回执并重新排队。Foreman 的文本回复和无关业务操作不会解除资源等待。已存在的项目密钥和人工卡按原流程处理。

可信容器中的 Foreman 负责仓库和工具准备。控制面可以挂载 local folder 或 uploaded file，repository URL 由 Foreman 在 `/workspace` 内安装工具后自行获取。Foreman 完成本轮并实际执行工具或业务写操作后，平台自动重试因能力边界暂停的原 Run。Foreman 只有文字回复时，原 Run 保持等待，等待下一次资源或运行时动作。

Legacy/script Operator 使用同一条恢复语义。`factoryctl ask` 返回前，Legacy Job 暂停为 `AWAITING_FOREMAN`。Foreman 的实际动作释放该轮等待回调，Job 回到 `RUNNING` 后继续当前尝试并进入后续验收。控制面关闭时释放未完成等待，避免服务关闭卡住。

## 生命周期

平台按 `unitRunId + kind + resource/ref/summary` 去重。消息入队后状态为 `queued`，Foreman claim 后为 `acknowledged`，Foreman 轮次完成后为 `resolved`，取消轮次为 `cancelled`。重复发送返回原消息和原 inbox，不创建重复轮次。

## 安全边界

消息、事件和数据库只保存资源名称、引用和摘要，不保存密钥值。Foreman 是业务系统的最高执行权主体。平台记录操作和失败，能力边界由 Operator 向 Foreman 报告并由 Foreman 决策恢复、重试、修改 Machine 或 Operator。

厂长确认权限请求时直接执行 `factory business permission-grant <system-id> --target-id <operator-id> --grant-file <path> [--scope queued|running|future]`。该命令原子创建并激活 Operator revision、应用 runtime control、记录 grant digest，并恢复关联的等待 UnitRun。没有固定容器镜像的 Operator 保持等待并记录 `SANDBOX_GRANT_UNSUPPORTED`。

## 1. 目的与范围

本文规定活动 Bun Operator 到 Foreman 的持久化消息、唤醒、去重和状态生命周期。

## 2. 依赖

依赖 SqliteStore、业务事件流、Foreman inbox、官方 Harness/ACP 事件解码和 factoryctl 文件邮箱。

## 3. 接口

Harness 使用 operator.signal 或 mao.operator_signal。脚本使用 factoryctl ask --summary，两者都生成同一类平台消息。

## 4. 数据格式

消息包含 UnitRun、业务系统、面向人的摘要、可选资源、动作和引用，不包含密钥值。

## 5. 行为

相同 UnitRun 的同类资源或引用只创建一条信号。需要动作的信号唤醒 Foreman，并让当前 Operator 轮次结束为可重试状态。Foreman 产生实际工具或业务写操作后恢复原 Run，完成和产物信号保留为对话上下文。

## 6. 错误

邮箱参数不合法、信号无法持久化或 Foreman 轮次不存在时返回明确错误并保留事件原因。

## 7. 验收测试

backend/tests/operator-signals.test.ts 覆盖信号去重、Harness 事件解码和统一消息链路。

## 8. 错误示范与正确示范

错误做法是让 Operator 直接通知人或把完成消息重复唤醒 Foreman。正确做法是只对需要动作的边界消息自动唤醒 Foreman。

## 9. 风险与注意事项

平台在入库前脱敏凭据，风险动作由 Foreman 决策并审计，不自动创建人工审批。
