# 容器网络能力申请与恢复

## 1. 目的与范围

区分厂长容器和 Operator 工位的网络选择，规定启动阶段缺少网络能力时如何申请、核验和恢复。模型凭据另见 [delegation.md](delegation.md)。

## 2. 依赖

- 实现：`backend/src/harness.ts#foremanContainerNetwork`
- 实现：`backend/src/operator-binding.ts#operatorContainerNetwork`
- 实现：`backend/src/operator-network-recovery.ts#canResumeNetworkWait`
- 实现：`backend/src/operator-permission-feedback.ts#isPlatformNetworkRequest`

## 3. 接口

容器启动读取配置和有效 `sandboxGrant`。平台发起的网络申请具有 `kind=permission_request`、`source=platform` 和 `required_resource=sandbox-network`。厂长的处理结果通过原信号及动作回执反馈。

## 4. 数据格式

`NetworkWait` 关联 `business_system_id`、`run_id`、`unit_run_id`、`unit_id`、`signal_id`、`action_id` 和 `foreman_inbox_id`。申请参数不能代替已生效的授权。

## 5. 行为

1. Operator 未设置网络时默认为 `bridge`，显式 `egress` 或 `bridge` 保持原值，其他值归为 `none`。可信厂长配置镜像时当前强制使用 `bridge`，即使配置写为 `none`。
2. 只对提出申请的工位核验授权并更新版本。无镜像时不能凭网络许可直接启动。
3. 对曾经得到 `no_change` 回执的启动申请，恢复过程须核对活动业务系统、运行、等待中的工位和对应厂长轮次。固定配置有镜像且有效网络为 `bridge` 后，才可清理旧会话、解除等待并重新排队。

## 6. 错误

授权不满足要求时保留等待或按明确的拒绝处置结算。单纯调整治理策略不会自动证明原申请已获批准。

## 7. 验收测试

- 验收：`backend/tests/harness.test.ts#keeps trusted Foreman containers on a network that can reach their provider`
- 验收：`backend/tests/async-coordinators.test.ts#async Operator requests and resumes the exact startup network permission`
- 验收：`backend/tests/operator-signals.test.ts#preflights a sandbox grant before activating a revision when the Operator has no image`

分别验证厂长实际网络、原工位网络申请的恢复以及无镜像时的授权预检。

## 8. 错误示范与正确示范

错误做法是给整条产线统一开放网络以恢复一个工位。正确做法是查找原申请，核验该工位镜像和网络配置，仅恢复匹配的执行。

## 9. 风险与注意事项

可信厂长的 `none` 当前不提供断网保证。部署时应按实际容器网络评估隔离边界。
