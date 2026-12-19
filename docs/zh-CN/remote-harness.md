# 在指定主机上使用厂长对话和工位登录

此功能默认关闭。主机所有者可以把本机专用 Claude Code 登录授权给一个具名会话。每次只发送当前用户消息和必要的身份、模型及范围标识。会话历史保存在管理端。远程运行不加载以往聊天、本机项目文件、原生续聊游标或厂长工具。

厂长对话和生产工位的登录需分别登记。即使是同一业务、同一台设备，厂长的 `harness.chat` 授权也不能用于 `harness.operator` 工位任务。

## 高可用控制面上的原生登录

在 HA 控制面主机直接运行 Harness 时，先按[执行节点指南](execution-nodes.md)登记并批准 `harness.login`。没有授权时，对应任务保持等待。更换账号或撤销授权后，旧轮次的回复和结果无法提交。单机与轻量部署无需这项额外配置。

配置共享保险箱后，厂长具名会话的新消息可以由另一控制面根据正式对话历史处理。中断的轮次需要回到原主机继续。Operator 的原生会话也只能在原主机恢复，已有 DeepSeek 封存交接验收通过时例外。

从旧系统迁移时，如果旧游标缺少主机归属，请先核对该轮次可能产生的交付、推送等外部操作。核对完成后取消旧轮次，重新绑定登录，再发起需要执行的新轮次。不要把旧游标手工复制到另一台主机。

如果目标周期使用本机登录，规划和收尾占用厂长登录名额。为 Registry Worker 单独登记 `login:worker:Agent:text-worker@1` 这类包含版本的名称，授权范围填写目标 ID。厂长与 Worker 可以使用不同主机。未获授权的主机会保留待办并等待绑定，等待期间不消耗收尾重试次数。

## 准备专用登录

在执行节点上安装支持安全模式、限制模式和关闭工具的官方 Claude Code 原生程序。首次部署时，请在本机使用单独的登录配置目录 `<MAO_NODE_ROOT>/harness-profiles/team-chat`，通过官方入口登录。该目录对应 `CLAUDE_CONFIG_DIR`。保留账号和凭据文件在本机。

仅支持专用配置目录内的文件式登录 `.credentials.json`。文件必须为普通文件，不能通过符号链接或硬链接借用个人配置。Unix 系统要求该文件仅限当前账号访问。仅使用系统钥匙串的配置暂不支持。不要复制其他设备的凭据、密钥、个人主目录或浏览器档案。

## 在节点本地授权

先在管理端新建具名会话，核对主机编号、会话编号和业务范围。由主机所有者在 `<MAO_NODE_ROOT>/harness.json` 中写入同一组标识。以下示例的模型名和编号都需替换为实际值。

```json
{
  "harness:fs-3fd5fddc-48ee-4421-8b1d-80d61f674245": {
    "enabled": true,
    "hostId": "host-A",
    "scope": "business-A",
    "projectId": "project-A",
    "runtime": "claude-code",
    "model": "your-approved-model",
    "profile": "team-chat"
  }
}
```

全厂范围填写 `"scope": "factory"`。未指定项目时省略 `projectId`。模型名必须与管理端当前选定的模型一致。首次添加配置后重启节点，使其登记 `host.harness.1`。限制节点目录和配置文件的写入权限。该配置不接受密码、环境变量、可执行路径或命令。

## 在管理端绑定

在「绑定资源」选择所属业务和 Harness，「资源标识」只列出该业务已在主机上登记且具备专用登录文件的会话。全厂范围可使用 API。管理员从 `GET /api/v1/hosts` 中该主机的 `capability.ownerResources` 找到会话，复制条目的 `ownerVersion`。向 `POST /api/v1/resource-bindings` 提交以下字段。请替换示例版本和此次授权的实际截止时间，时间使用 Unix 毫秒时间戳。

```json
{
  "resourceId": "harness:fs-3fd5fddc-48ee-4421-8b1d-80d61f674245",
  "hostId": "host-A",
  "scope": "business-A",
  "kind": "harness",
  "action": "harness.chat",
  "ownerVersion": "sha256:请填入该主机返回的完整登记摘要",
  "limit": 1,
  "expiresAt": 1800000000000
}
```

请在这个会话中仅发送普通文本。文本会经过管理端和执行节点，并提交给该登录对应的模型服务，可能产生费用。不要输入任何密钥或敏感信息。系统会阻止常见凭据格式，无法保证识别所有敏感内容。

## 登记工位专用登录

在相同的 `harness.json` 中另设 `harness:operator:reporter` 条目，用实际工位 ID 替换 `reporter`。工位登记必须指定所属业务的 `scope` 和项目的 `projectId`。管理员在「运行环境 → 绑定资源」的同一业务范围内选择 Harness，核对「工位执行 · 报表工位」与「厂长对话 · 会话」的区别。选择工位后，允许动作使用 `harness.operator`。模型、业务或项目不匹配时节点会拒绝读取工位指令。

绑定生效后，当前工位的工作指令、可读物料摘要、问题答复及获准工具的结果会发送给该主机及其模型服务。请先确认对方有权处理这些数据。所选工位须已配置相同的 Claude Code 模型。支持 `operator.task.get`、`machine.list`、`machine.call`、独立授权的 `browser.operator`、需要厂长处理的 `operator.signal` 和结束请求。工具逐次在管理端验权，最终产物仍须通过 Machine 登记和业务校验。远程进程无权直接调用终端、读取项目目录、安装程序或使用管理端的密钥。

每次提交给主机的文本最多 64 KiB，单次调度遵循工位轮数限制，默认 20 轮、最多 32 轮。遇到超过限制的工作，请缩减交付范围或改用能在本机处理完整物料的工位。绑定失效时先核对派单和已完成的 Machine 回执，之后再重启任务。禁止把原生续聊会话当作可跨主机的检查点。

## 撤销和恢复

主机所有者将该条目的 `enabled` 改为 `false`，可停止后续授权。管理员通过 `GET /api/v1/resource-bindings` 核对版本，向 `POST /api/v1/resource-bindings/{资源编号}/revoke` 提交 `expectedVersion`。已经发送给外部服务的消息无法撤回。

下次心跳或重新连接后，在管理端刷新列表。修改模型、项目或专用登录目录后须由管理员重新授权，同时传入最新的登记版本 `ownerVersion` 和原绑定的当前版本 `expectedVersion`。

绑定过期或撤销后，此会话不会自动转回管理主机。需要本地工具或计划模式时，请使用另一个未绑定的会话。出现 `REMOTE_HARNESS_DENIED` 时核对授权范围、模型及消息类型。出现 `REMOTE_HARNESS_UNKNOWN` 时先检查执行记录和服务方结果，避免重复提交。
