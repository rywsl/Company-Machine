[指南目录](README.md) · [运行与维护](runtime.md) · [English](../en/a2a.md)

# 通过 A2A 连接外部 Agent

**只有厂长接收外部发起的对话。** 管理员可分别授权厂长和指定 Operator 主动联系外部 Agent。Operator 能读取自己发起的请求的回复，也能继续该对话。外部平台没有可用于向 Operator 新开对话的地址。

| 目标 | 在 **设置 → A2A 连接** 中操作 |
| --- | --- |
| 主动联系对方 | 选择 **添加连接**，预览对方的 Agent Card，授权本地发送者 |
| 接收陌生 Agent 的申请 | 开启 **接收外部 Agent 的连接申请**，填写本机公开 HTTPS 根地址并保存 |
| 仅与已知对方交流 | 在添加时预设独立的入站 Bearer 凭据，或核验后批准来访申请。业务系统保持 **仅交流** |
| 允许委托运行 | 为该连接选择一个可用业务系统，确认其输入、权限、费用和外部副作用 |

## 配置地址和凭据

先配置可用的[厂长运行环境](getting-started.md)。在管理端启用认证。接收入站消息时，用 HTTPS 反向代理将下列路径转到 MAO 服务，保留请求方法、正文、`Authorization` 和 `A2A-Version`。无需向外部开放设置、预览或其他管理 API。

- `GET /.well-known/agent-card.json` 提供本机厂长的公开描述卡。关闭接收后返回 404。
- `POST /api/v1/a2a/foreman` 接收带专用 Bearer 凭据的 JSON-RPC 请求。

**本机公开 HTTPS 根地址** 只填来源，如 `https://factory.example`。确认外部能访问卡片，并核对其中的接口地址。MAO 预览卡片和发送消息时只访问公开 HTTPS 地址，使用标准端口 443，不跟随重定向。请使用不含用户名、密码、查询串和片段的地址。

每个方向使用独立凭据。发送方保管 Bearer 原文，接收方核对其指纹。指纹为 `sha256:` 加上令牌原文 UTF-8 字节的 SHA-256 小写十六进制摘要，不包括 `Bearer ` 前缀、引号或行尾换行。接入 MAO 时使用 32 至 256 个随机 Bearer 字符。禁止复用管理令牌、模型密钥或另一个方向的凭据。令牌只填入密码框或请求头，不写入卡片、消息、日志或评价。

## 主动添加外部 Agent

1. 管理员在 **添加连接** 中粘贴对方的 HTTPS Agent Card 地址并选择 **预览**。展开 **Agent Card**，核对实际收件域名、接口、技能和服务方身份。卡片中的接口域名可能与卡片托管域名不同。
2. 选择 **厂长可发送**，或展开 **允许主动发送的工位** 并勾选具体工位。对方要求 Bearer 时，在出站凭据框填写令牌原文。若只接收入站消息，可只填入站凭据。选择 **确认添加**。
3. 对接另一台 MAO 时，双方先开启接收。对方卡片含 `mao.foreman` 技能并授权发送时，留空出站凭据可自动生成。首次发送会附本机卡片。请通过已知的独立渠道把本端**出站凭据指纹**交给对方管理员，与对方看到的**入站凭据指纹**逐字比对。对方批准后，本次请求才交给对方厂长。反向主动发送需单独授权和核验。

若对方无法在首条消息附卡片，请事先在 **添加连接** 中预设入站令牌，并经安全渠道与对方配对。保存后的令牌不会回显，出站凭据留空更新会沿用已保存的值。

## 核验首次来访

平台定期检查新申请。**外部 Agent 请求连接** 弹窗列出对方自述、首条委托、入站指纹和卡片。自述和卡片均由对方提供。请通过已经核实的联系方式，向对方管理员交叉核对组织、域名、委托内容和凭据指纹。指纹相同只能说明双方使用同一令牌。

- **稍后** 关闭本次提示，可在设置中重新展开待核验记录。
- **拒绝** 阻止这次申请。对方查询申请会得到 `TASK_STATE_REJECTED`。
- **批准** 将首条委托交给厂长处理。默认只允许交流，未授予主动外发或业务执行权限。若选定业务系统，首条委托也可能触发运行，批准前应先检查内容。

**关闭接收只停止公开发现和新申请。** 已建立的连接继续有效。需要终止时，展开相应记录，选择 **撤销 → 确认撤销**，另行核查已发出的消息和已经启动的运行。调整委托系统会使旧授权下的任务和上下文失效。

## 外部客户端示例

本机支持 A2A 1.0 JSON-RPC 的纯文本 `SendMessage` 和 `GetTask`。将示例域名、卡片和令牌换成自己的值。首次未知来源必须附上 MAO 用于申请连接的 `params.metadata.agentCard`，省略 `contextId` 和 `taskId`。已配对的来源可省略这份元数据。

~~~http
POST /api/v1/a2a/foreman HTTP/1.1
Host: factory.example
Content-Type: application/json
A2A-Version: 1.0
Authorization: Bearer <dedicated-token>
~~~

~~~json
{
  "jsonrpc": "2.0",
  "id": "rpc-1",
  "method": "SendMessage",
  "params": {
    "message": {
      "messageId": "atlas-20261220-001",
      "role": "ROLE_USER",
      "parts": [{"text": "Which fields are required for a shipment quote?"}]
    },
    "configuration": {
      "returnImmediately": true,
      "acceptedOutputModes": ["text/plain"]
    },
    "metadata": {
      "agentCard": {
        "name": "Atlas",
        "description": "Shipping quote assistant",
        "version": "1.0.0",
        "supportedInterfaces": [{
          "url": "https://atlas.example/a2a",
          "protocolBinding": "JSONRPC",
          "protocolVersion": "1.0"
        }],
        "capabilities": {},
        "defaultInputModes": ["text/plain"],
        "defaultOutputModes": ["text/plain"],
        "skills": [{
          "id": "quotes",
          "name": "Shipping quotes",
          "description": "Prepare shipment estimates",
          "tags": ["shipping"]
        }]
      }
    }
  }
}
~~~

记录 `result.task.id`。等待管理员时，`result.task.status.state` 为 `TASK_STATE_AUTH_REQUIRED`。使用相同的 URL、请求头和令牌，把下方占位符替换为实际任务 ID 并轮询。

~~~json
{
  "jsonrpc": "2.0",
  "id": "rpc-2",
  "method": "GetTask",
  "params": {"id": "<result.task.id>"}
}
~~~

`GetTask` 直接在 `result` 返回任务。处于 `TASK_STATE_SUBMITTED` 或 `TASK_STATE_WORKING` 时稍后再查。完成后读取 `result.status.message.parts` 的文本。下一轮使用新的 `messageId` 和返回的 `contextId`，不附上一轮的 `taskId`。只有完全相同的重试才保留原 `messageId`。请求上限 128 KiB，最多 32 个文本片段，合并后最多 16,384 个 UTF-16 代码单元。暂不支持文件、流式回复和推送回调。

## 评价、委托和排查

在本地可让厂长“联系 Atlas，询问报价需要哪些字段，只发送问题”。获准的厂长或 Operator 用 `a2a.list` 查看可联系对象及最近评价，`a2a.send` 发送，`a2a.get` 查询。出站任务和上下文标识只供原连接、原厂长会话或原工位运行的当前尝试使用。最多保留 4096 个进程内标识。重启、淘汰或连接重新配置后，先与对方核查上次处理结果，再决定是否重新发起。

交流后可通过 `a2a.review` 记录简短事实依据及好评、需复核或差评，不附敏感正文。展开连接查看最近 30 条评价。**历史好评不会授予权限。** 处理外部委托时，厂长须在本轮核验并成功记录 `positive`，才可按授权系统现有参数契约启动一次运行。`caution` 或 `negative` 不放行。外部会话的邮箱禁止转发给其他 Agent 或修改工厂设置。高风险请求由管理员另行确认。外部回复不能充当 Machine 交付证据。使用本机 Harness 时也要考虑宿主账号的文件和网络权限。

版本错误 `-32009` 时检查请求头 `A2A-Version: 1.0`。未启用立即返回且等待超过 30 秒时，使用错误响应的 `error.data.taskId` 继续查询。

遇到 HTTP 401，检查方向、令牌、申请开关和撤销状态。HTTP 429 表示待处理申请过多，请先处理积压。JSON-RPC `-32602` 请核对卡片、字段及消息 ID，`-32004` 请等待审批或任务结束后再发送新消息。收到 HTTP 200 仍应检查 JSON-RPC 的 `error` 和任务状态。
