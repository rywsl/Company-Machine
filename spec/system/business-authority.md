# MAO 业务基座权责与闭环

本文是活动 Bun 业务基座的权责补充。历史 M1–M16 文档保留旧工厂审批模型时，业务基座以本文、platform-contract.md 和 operator-signals.md 为准。

## 权责

- Foreman 是业务系统最高权力。用户作为股东提供目标、资源和反馈，平台不把用户变成每个高风险动作的审批人。
- Operator 负责 Machine 内部实现和能力边界。Operator 或脚本遇到权限、资源、工具、失败或问题时，只向 Foreman 发消息。
- Foreman 决策重试、等待资源、修改 Machine 或 Operator、热补丁和重启。风险操作写入审计事件并继续执行，不自动升级给人。
- Foreman 无法解决资源问题时，业务进入可见的等待状态。用户主动打开 Foreman 对话或资源面板后再提供所需资源。

## 最简业务 产线

业务图只展示业务级 Machine、Operator 和物料流转。一个开源项目及其工具组合保持为一个 Machine，内部工具安装、切换、重试、进程时序和脚本由 Machine 内部 Operator 处理。Foreman 只维护节点、输入输出关系和最少的转换，不微操内部步骤。

普通业务 产线 保存草稿和发布时，平台选取当前业务系统最近五个已完成 Run，以冻结边、工位输入输出、封存记录和 CAS 文件授权作为样本。候选图按依赖先后回放，并比较每个已覆盖工位的有序物料身份。回放使用已封存的输出，运行 Harness、调用 Sink 和生成新业务产物的步骤均不参与。候选版本与回放报告一起记录，已有 Run 继续使用原冻结拓扑。

样本显示物料输入变化时，普通发布和直接更新返回 `GRAPH_SHADOW_FAILED`。有意改变物料流时，可以在草稿发布请求中提交 `expectedInputChanges`。每项包含报告中的 `runId`、`unitId` 和 `inputDigests`，发布时按最新样本重新匹配。报告记录确认的输入变化和未覆盖工位。缺少有效样本、覆盖不全或采用了变化的物料输入时，发布记录标记 `not_performed`。回滚继承所选历史版本的报告。

`POST /api/v1/business-systems/{id}/graph/releases` 的 `offlineSamples` 可为图中的 Operator 声明合成验收样本。每项提供 `unitId`、`profileId`、`runtime`、`model`、`image`、可选 `baseUrl`、`task` 和 `outputDigests`。每个输出摘要取 `{kind, recordType, summary}` 的规范 JSON 字节的 SHA-256，并带 `sha256:` 前缀。声明按工位持久保存，后续图包含该工位时继续要求离线验收。更新样本须在新草稿声明。

`POST /api/v1/business-systems/{id}/graph/releases/{releaseId}/shadow` 使用生产选中的 Harness、模型和固定镜像执行合成样本。支持预载镜像和隔离的 Linux 容器，容器仅使用回环网络。当前执行从头读取合成任务并比对结构化记录，不带生产密钥、文件挂载、邮箱或会话。执行结果按图、样本、当前工位绑定和修订归档。发布或回滚包含声明工位的图时，当前版本须有全部通过且摘要匹配的执行结果。直接更新入口对这些图返回 `GRAPH_OFFLINE_SHADOW_REQUIRED`。声明工位以外的物料依赖继续使用封存物料回放验证。

异步生产入口可用 `network: "egress"` 声明固定供应商合成验收，默认关闭。部署方在 `MAO_GRAPH_SHADOW_PROVIDER` 配置一个 JSON 对象，包含 `systemId`、`fixtureDigest`、`baseUrl` 和 `credentialRef`。样本摘要是 `{unitId,profileId,runtime,model,image,baseUrl,task,expected,network}` 规范 JSON 字节的 SHA-256，其中 `expected` 为排序后的 `outputDigests`。端点须与生产工位配置及授权完全一致。凭据从独立的 `vault://shadow/` 路径读取。

外部样本使用预载且固定摘要的 Harness 和 `MAO_EGRESS_RELAY_IMAGE`。受管代理仅允许访问已批准的 HTTPS 主机。影子容器只接收合成任务和本轮凭据，输出仅保存结构化记录摘要。授权变化会使旧影子证据失效。同步入口支持离线样本。

`vault://shadow/` 和 `vault://kms/` 是部署保留的密钥命名空间。项目密钥接口在创建申请、提供密钥、标记就绪、拒绝、撤销和轮换时检查管理员权限，包括历史申请和 OpenBao 中指向同一保留路径的引用。部署方可以直接通过活动 SecretProvider 配置影子凭据。

## 对话与唤醒

用户对话和 Operator 信号都进入持久化 Foreman inbox。Operator 信号按 UnitRun 和资源或引用去重。只有 requiresAction=true 的边界消息自动创建新的 Foreman 轮次，完成和产物信息作为可追溯上下文写入 talk。

Foreman 轮次流式写入增量回复和耗时状态。用户引用 artifact 或 material 发起普通对话时，平台登记 ImprovementRequest，并把引用的产物、血缘、Run 和 revision 上下文交给 Foreman。

异步 Foreman 按工厂、生产单元或项目保存会话。同一范围的轮次串行领取，领取时固定 Harness 配置和密钥引用。支持续接的本机 Harness 返回会话 ID 时，当前领取者保存游标，成功回复与下一轮可使用的游标同时提交。过期轮次重取时使用原配置和已保存游标，平台校验恢复的会话 ID。密钥值由 SecretProvider 读取。更换模型、入口或密钥引用后，新轮次用当前范围的历史恢复上下文。临时会话目录中的容器和本机 Kimi 临时配置依靠已保存的对话恢复上下文。

异步文件邮箱写操作使用当前领取凭据执行。控制面按持久轮次 ID 和请求 ID 保存请求摘要与成功回执。业务变化、审计记录和回执在一个事务内提交。新领取者重放同一请求时读取原回执，参数变化时返回冲突。同步开单继续按业务系统、轮次 ID 和请求 ID 去重。

异步邮箱开单在入单事务中记录可信来源轮次。首次终态事件和待投递结果同时持久化。恢复循环按原 Run 及事件序号向相同业务范围投递一次结果。容器 Foreman 只能通过邮箱读取该 Run。本机 Foreman 将结果作为范围内的持久对话上下文。

厂长计划获准后，暂停保留原轮次的执行权。恢复巡检和重复批准都不能唤醒暂停轮次。只有用户继续后，持有当前领取凭据且与计划执行轮次一致的执行者才能写入。未消费审批的原轮次因断线重新排队时，转交审批与原轮次退出队列在同一事务内完成。

厂长问题卡使用原轮次的 Inbox ID 关联对话。登记问题和初始化待确认决策在同一事务内完成。回答时核对领取凭据、有效期、原消息的业务系统与项目范围，确保与卡片一致。答案、原会话追加消息、同范围决策、待派发状态和事件一并提交，随后唤醒原轮次。同一领取凭据重复提交只返回已有答案。决策回读保留原始 JSON 类型。

## 动态调整

Revision 保持 Machine 和 Operator 的业务身份稳定。Foreman 可以为任一节点创建 revision，选择 future、queued 或 running 范围的 patch 或 restart。restart 终止目标 UnitRun 或 Machine attempt，运行重新进入可派发路径。平台记录目标、原因、范围、状态和生效时间。

异步控制面在同一事务内记录反馈决策及其新 Run、重试、修订和控制变化。重复提交同一反馈决策返回已有结果。关联 Run 的排队、执行和终态更新反馈状态，单独的补丁决策在控制生效后完成。

新 Run 固定可执行单元和对应修订。future 使修订用于新 Run，queued 同时更新现有排队或等待的工位，running 同时更新运行中的目标工位并撤回该工位的领取凭据。旧领取凭据无法完成单元运行或提交产物。同一 Run 内的其他工位继续执行。

## 生产数据

产物和物料是人类可读的业务记录，稳定引用文件和摘要。UI 把这些记录投影为拓扑、血缘、状态和时间线，不直接向用户展示原始 JSON。

## 1. 目的与范围

本文规定活动 Bun 业务基座的 Foreman、Operator、Machine、对话、反馈和运行时控制边界。

## 2. 依赖

依赖 platform-contract.md、operator-signals.md、SQLite 业务状态库、官方 Harness 和现有文件邮箱。

## 3. 接口

用户通过 Foreman talk、产物反馈和资源面板操作。Operator 通过 operator.signal 向 Foreman 发送能力边界消息。

## 4. 数据格式

业务记录使用 mao.business-record/1，产物和物料通过稳定引用、摘要、血缘和文件引用传递。

## 5. 行为

平台持久化对话、信号、改进请求、revision、运行控制和审计事件，并按配置的范围恢复运行。

## 6. 错误

资源无法解决时进入可见等待状态。执行、重启或修订失败必须保留原因和目标上下文。

## 7. 验收测试

活动验收覆盖 backend/tests/operator-signals.test.ts、Foreman、业务运行和 Web contract 测试。

## 8. 错误示范与正确示范

错误做法是把 Machine 内部工具拆成多个业务节点或把普通边界消息升级给人。正确做法是保留一个 Machine，由 Operator 向 Foreman 报告并由 Foreman 处理。

## 9. 风险与注意事项

Foreman 容器只允许使用固定 digest、私有工作区和受控 bridge。审计记录风险动作，不把风险记录变成人工审批门槛。
