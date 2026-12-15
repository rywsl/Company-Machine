# Operator 模型凭据委托与撤销

## 1. 目的与范围

厂长配置的模型凭据可以授权给指定业务系统的具名 Operator 配置。授权仅覆盖匹配的模型服务，不授予项目资源、沙箱权限或厂长管理权限。

## 2. 依赖

- 实现：`backend/src/operator-credential-delegation.ts#operatorCredentialChange`
- 实现：`backend/src/operator-credential-delegation.ts#resolveOperatorCredentialGrant`
- 实现：`backend/src/operator-credential-delegation.ts#prepareOperatorCredentialDelegation`

## 3. 接口

变更接口接收目标 `unit`、`profileId`、`action` 和来源 `sourceProfileId`。执行前按目标配置读取委托，由独立中继进程处理上游调用，控制面通过私有进程通信逐次授权。

## 4. 数据格式

委托键为 `operator-model-credential:<profileId>`。记录含 `unitId`、`systemId`、`profileId`、`sourceProfileId`、`endpoint`、`protocol`、`model` 和 `status`。状态为 `active` 或 `revoked`。

## 5. 行为

1. 目标必须是未归档且显式绑定具名配置的 Operator，来源必须是已配置凭据的厂长配置。
2. 校验有效模型、协议和规范化后的服务端点完全相同。端点只接受 HTTP 或 HTTPS，移除末尾斜杠，拒绝内嵌账号密码、查询参数和片段。
3. 启动及每次调用前核对工作者领取权、当前绑定与持久委托。撤销时保留 `revoked` 状态，后续调用不能继续使用来源凭据。

## 6. 错误

目标错配返回 `operator-credential-delegation-target-mismatch`，范围不匹配返回 `operator-credential-delegation-scope-mismatch`，准备时已有委托失效则报 `operator-credential-delegation-unavailable`。

## 7. 验收测试

- 验收：`backend/tests/operator-credential-delegation.test.ts#delegation only accepts the exact selected model and provider endpoint`
- 验收：`backend/tests/operator-credential-delegation.test.ts#provider calls use the private source credential and stop after revocation`

校验模型或端点变化会阻止委托，并确认撤销后原中继不能继续发起获授权的调用。

## 8. 错误示范与正确示范

错误做法是向工位复制厂长密钥。正确做法是保存指定绑定的委托记录，逐次确认授权后由中继使用原凭据。

## 9. 风险与注意事项

同一服务商可提供多个模型和接口。共享域名不能证明端点、协议与模型一致。
