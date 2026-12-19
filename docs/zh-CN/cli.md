[English](../en/cli.md) · **简体中文** · [日本語](../ja/cli.md) · [한국어](../ko/cli.md) · [Français](../fr/cli.md) · [Deutsch](../de/cli.md) · [Español](../es/cli.md) · [Português (BR)](../pt-BR/cli.md) · [Русский](../ru/cli.md)

# 命令行速查

如需使用简体中文，请在终端设置环境变量 `MAO_LOCALE=zh-CN`，再运行 `bun run factory status --help`。启动提示、命令帮助和常见参数错误依次使用 `MAO_LOCALE`、`LC_ALL`、`LC_MESSAGES`、`LANG` 中第一个非空值。未设置或语言不受支持时使用英语。命令、JSON 字段、原始诊断和退出码保持不变。

在仓库根目录运行。表中命令均接在 `bun run factory` 后面。将大写占位符替换为实际标识或路径，例如 `SYSTEM` 是业务系统 ID，`RUN` 是运行 ID。可用以下命令查看参数。

```bash
bun run factory --help
bun run factory project --help
bun run factory business --help
bun run factory runtime --help
bun run factory storage --help
bun run factory archive --help
```

## 本地工厂

| 命令 | 用途 |
| --- | --- |
| `serve` / `web` | 启动常驻服务，两种模式均默认端口 3000。前者读取监听配置，后者固定回环地址。先构建 Web。 |
| `status` | 查看本地状态。先核对当前目录及 `FACTORY_ROOT`。 |
| `runtime status` | 检查所选运行时。本机模式直接检查 Bun。 |
| `runtime ensure-ready` / `runtime doctor` | 尝试就绪并诊断。容器模式下，后者可用 `--image` 测试按 SHA-256 摘要固定的镜像。 |
| `project intake --name NAME --folder PATH` | 接入本地项目。也可改用 `--repo URL` 指向实际仓库。 |
| `business graph SYSTEM` / `business units SYSTEM` | 查看业务图和工位。 |
| `business bind SYSTEM UNIT --harness ID` | 修改 Operator 绑定，按需增加 `--model ID`。 |
| `business links` | 查看生产单元间的链接。 |
| `business run SYSTEM --mode debug` | 创建当前单元的调试运行。可加 `--input REF` 指定物料。选择 `--mode start` 会在成功后触发下游。 |
| `business runs SYSTEM` / `business run-show SYSTEM RUN` | 查询运行及诊断。 |
| `foreman inbox` | 检查厂长收件箱。 |
| `management help browser.authorization.start` | 查看登录授权参数、各模式必填字段和网页授权示例。 |
| `management help business.resource.resolve` | 查看如何使用原资源申请绑定已有账号、Machine 或密钥。 |
| `management help business.run.rebuild` | 查看厂长按新业务图重建原任务所需的运行、工位和尝试编号。 |

核对某个生产工位的操作要求时，厂长可在授权轮次中通过邮箱调用 `business.units`，同时传入 `systemId` 和 `unitId`。查看 `operatorInstructions.requirements` 及其来源。若 `source=revision`，可用 `revisionId` 定位当前生效的版本。若 `source=project`，则沿用项目要求。列表命令不展示正文。排查旧运行时，请另行核对该次运行启动时冻结的要求。

运行会保留启动时的主 Machine、工位职责与设计。仅变更脚本或 Harness 绑定时，厂长可在故障轮调用 `business.run.retry`。如果主 Machine 或职责设计已变化，厂长需在原故障或符合条件的资源申请轮次内调用 `business.run.rebuild`。平台检查能否安全重放，再沿用原输入创建关联运行并取消旧运行。重复申请只返回已关联的运行。运行诊断中，旧工位的 `replacementRunId` 指向新运行，新工位的 `rebuiltFrom` 指向原运行。旧运行已重建后，请在新运行中继续处理。

操作工可在初始任务或 `operator.task.get` 的 `runOrigin.kind` 中区分独立运行（`independent`）、同一工位重试（`retry`）、关联重建（`rebuild`）和故障验证（`verification`）。来源无法确认时显示 `unknown`。例如，从 Web 独立发起相同输入的任务时，上一次的风险停止记录只供参考，不能证明本次也遇到了风险。触发渠道 `web` 本身不授予访问权限。

若返回 `RUN_REBUILD_UNSAFE`，请停止重放，核对原尝试和关联调试中的 Machine、浏览器操作及交付记录。关联调试会实际执行工作，同一故障已有验证在进行时，请等待该次结果。即使验证失败，已发出的操作也会影响后续重试、重建和调试。已授权的网站仍须具备可用会话，重建后仍须通过业务验收。

首次故障处理期间，厂长可通过 `business.machine.publish` 沿用原主 Machine 的标识修复实现。若厂长尚未安排恢复，平台会在本轮结束时核对版本和执行风险，符合条件时用原输入重试该工位。只修改名称、说明或在日常维护时发布版本不会启动旧任务。

需要扫码登录时，厂长在原申请轮次使用 `mode=web` 和站点官方 HTTPS 入口。收到浏览器授权卡后，在 MAO 浏览器打开登录页，按站点提示扫码。若页面无法自动识别登录状态，管理员可在关联业务页确认。请勿将 Cookie 或验证码粘贴到对话中。授权完成后，平台在所需资源就绪时恢复任务，实际产物仍须通过业务验收。

若 Operator 或脚本通过普通资源申请请求网页登录，厂长可为原申请的绑定名发卡。重复请求沿用同一张卡，切换账号需要新的申请。登录成功后，若主 Machine 已更换或尚未就绪，任务会继续等待处理。厂长可以在原申请中继续修复。若要重建，平台会核对同一张已完成的卡及账号授权是否仍然有效。原运行已暂停时，完成登录也会保留暂停。

无论是 Operator 直接请求的登录卡，还是厂长为普通资源申请发出的登录卡，选择“取消事项”都会终止本次工位的登录等待。需要重新登录时，待运行进入失败状态后手动重试原任务。旧卡无法恢复新尝试。

常用的本地命令在当前进程内打开工厂，后台执行依赖常驻服务。生产 PostgreSQL 或 MySQL 的常规控制操作请使用异步 HTTP 服务。启用 HTTP 认证后也应使用带凭据的客户端。业务产物和转换记录由 Machine 工具生成，见[核心概念](concepts.md)。

## 厂长会话 API

管理员向 `POST /api/v1/foreman/sessions` 提交 `{"name":"业务开发"}`，保存响应里的 `id`。可选的 `business_system_id` 和 `project_id` 在创建时固定。向 `POST /api/web/talk` 发送 `text`、`foreman_session_id` 及相同的业务范围。省略会话 ID 时沿用默认对话。

具名会话按入队顺序运行。只有管理员可查看和控制具名会话中的消息、计划和待办。持有同一项目或业务授权的成员仍可按原权限使用默认对话。

通过 `GET /api/v1/foreman/sessions` 查看列表，追加 `/{id}` 查看历史。向 `/{id}/pause`、`/{id}/resume`、`/{id}/close` 发送 POST 请求可暂停派发、恢复或关闭。暂停时运行中的任务可完成。关闭前需先处理未结轮次和计划。向 `/{id}/plan-mode` 提交 `{"enabled":true}` 只改变该会话。裁决会话由系统建立，不能直接发送聊天消息。

## 工位中断核对 API

管理员通过 `GET /api/v1/recovery` 查询工位中断记录。遇到 `UNIT_RESULT_UNKNOWN` 先核对原服务的业务回执，遇到 `UNIT_HOST_BOUND` 先核对原主机和账号。请勿在核对信息中写入密钥或登录数据。

向 `POST /api/v1/recovery/{unit_run_id}/claim` 发送 `requestId`、`reviewId`（记录的 `id`）、`runId` 和 `attempt`。使用返回的 `result.token` 在 60 秒内向同路径下的 `resolve` 提交以下 JSON。替换示例标识并使用新的请求 ID。同一操作因网络中断重发时复用原请求 ID 和内容。

```json
{"requestId":"resolve-1","reviewId":"review-id","runId":"run-id","attempt":1,"token":"claim-token","resolution":"not_applied","evidence":{"reference":"service-receipt-7","conclusion":"服务方确认该请求未执行"},"requeue":false}
```

已生效选择 `applied` 并保留 `requeue:false`，该工位将等待人工处理，系统不代替服务生成交付证明。未生效选择 `not_applied`，恢复主机绑定选择 `rebound`。这两种情况只在明确设置 `requeue:true` 时回到队列。仍有运行中的机器任务会阻止释放。

- 遇到 `UNIT_RECOVERY_TASK_ACTIVE` 时，先检查原分配。若任务处于 `result_unknown` 且仍占用资源，确认原进程停止后向 `POST /api/v1/allocations/{taskId}/release` 提交 `outcome:"stopped"`、原 `allocationId` 和停止证明的 `evidenceRef`（CAS 引用）。停止进程本身不能证明请求未生效。
- 遇到 `UNIT_RECOVERY_EFFECT_PENDING` 时，先等待在途浏览器提交结束。对 `uncertain` 记录，通过 `POST /api/v1/effects/{effectId}/reconcile` 提交 `requestId`、原 `target`、`specHash`、`fence`、`evidence` 和核实的 `state`。只有确证未生效时才选 `failed`。已生效选 `confirmed`，该工位不得重排。
- 遇到 `UNIT_RECOVERY_RECEIPT_REVIEW_REQUIRED` 时，先检查 Machine 暂存结果、迟到回执或网页 Machine 未决步骤。核实后按上例提交 `requeue:false`。再用新请求 ID 领取和提交 `requeue:true`。两次操作之间若有新回执，请按最新证据重新核对。重新排队只恢复工位，不复用已失效的执行授权。

## 存储、归档和恢复

**导入或恢复前先隔离目标环境。** `--root` 只指定工厂根目录。`BUSINESS_DB_PATH`、`FACTORY_DB_PATH`、`MAO_SQLITE_DSN` 以及远程数据库、对象存储和保险箱配置仍可指向源环境。单独准备目标进程的环境，移除或替换源端覆盖项，核对实际库、桶或前缀以及密钥存储后再执行。参阅[存储选择逻辑](../../backend/src/storage-factory.ts)。

| 命令 | 用途 |
| --- | --- |
| `storage status` / `storage verify` | 前者探测提供方，后者校验状态库和对象，可加 `--json`。 |
| `storage migrate --dry-run` | 预演迁移。先对照源、目标和提供方，确认备份可恢复后再决定是否写入。 |
| `archive inspect SOURCE` / `archive verify SOURCE` | 离线检查归档内容及完整性。 |
| `archive export DEST ID...` | 导出选定业务。按需重复 `--include-sensitive PATH`，仅授权交付时选取原始范围。 |
| `business export SYSTEM --package DEST` | 导出单业务审查副本。 |
| `business import PACKAGE --root NEW_ROOT` | 导入指定目标。含外部资源或 Registry 绑定时核对异步模式要求。 |
| `business accept SYSTEM` | 买方验收，需要 `MAO_ASYNC_SQL=1`，可加 `--bindings FILE`。 |
| `platform backup create DEST` / `platform backup verify DEST` | 创建及检查平台备份。 |
| `platform backup restore DEST --root NEW_ROOT` | 在独立目标恢复，核对资源与运行环境后再切换。 |

`storage status` 和 `storage verify` 使用[同步 SQL 提供方](../../backend/src/storage-sql.ts)。即使 HTTP 服务使用 Bun.SQL，诊断远程 PostgreSQL 或 MySQL 时仍需在命令行环境提供 `psql` 或 `mysql`。自定义路径可用 `MAO_POSTGRES_COMMAND` 或 `MAO_MYSQL_COMMAND` 指定。

需要回填凭据的 Web 归档请按[导入流程](business-archives.md)处理。Registry 的 `backup` 管理另一类备份。使用 `registry check PATH` 检查 Registry 定义，`bean help` 和 `job help` 列出该执行体系中的操作。

[指南目录](README.md) · [运行与维护](runtime.md) · [命令分派源码](../../backend/src/cli.ts)
