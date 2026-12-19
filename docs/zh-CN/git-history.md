# 在 Git 和 MAO 之间传递版本历史

在[运行环境](runtime.md)中配置 Git 网关，按读取权限边界分仓。以下操作由管理员通过获授权的管理入口提交，使用 JSON 请求体。外部 Git 客户端使用专门的仓库令牌。

## 导入已有分支

先用 Git 推送到 MAO，或拉取已授权的外部仓库。核对提交号后，向 `POST /api/v1/git/import` 提交请求。以下字段中的提交号请替换为真实值。

```json
{
  "repoId": "orders",
  "requestId": "import-orders-001",
  "resourceId": "project:orders",
  "branch": "main",
  "expectedOid": "0123456789abcdef0123456789abcdef01234567"
}
```

读取外部仓库追踪分支时增加 `tracking: true`。返回的 `revisionId` 指向导入的顶端修订，`workspaceId` 用于后续编辑。合并提交保留原有父提交顺序。没有文件变化的提交仍有单独的修订号。只在工作区生成草稿，版本目录和生产环境保持原样。

回执丢失时原样重发请求。不同请求导入同一资源的同一 Git 对象时复用已有工作区，避免覆盖其中的后续编辑。若使用新的请求号且分支已变，先核对新提交再决定是否导入。导入历史中含有符号链接、子模块或受限文件时转换会停止，请先检查仓库范围。

将代码交给 Machine 时，按 `machine:<ID>` 选择资源，使用 `/api/v1/git/promote` 送审。代码审批、入口授权和发布仍分别执行。

## 导出修订和合并历史

向 `POST /api/v1/git/export` 提交所选修订和目标分支。新分支的 `expectedOid` 填 null，已有分支填当前提交号。默认只发布所选修订。同仓已有完整映射时复用原提交和签名，否则在父链不完整时生成单独的内容快照。回执中 `history` 为 `complete` 表示保留了完整父链，`snapshot` 表示只导出了文件快照。

准备向另一个仓库共享完整历史时，请先核对目标仓库的读者范围、所有父提交以及曾经删除的文件。下例授权发布一条修订链，其中两项旧草稿已获单独批准。请替换示例编号。

```json
{
  "repoId": "orders-review",
  "requestId": "export-orders-001",
  "resourceId": "project:orders",
  "revisionId": "selected-revision",
  "branch": "review",
  "expectedOid": null,
  "includeHistory": true,
  "approvedAncestors": ["approved-draft-a", "approved-draft-b"]
}
```

遇到 `GIT_ANCESTOR_APPROVAL_REQUIRED` 时，先检查父修订中的私有草稿及竞争候选。只把批准共享的编号列入 `approvedAncestors`。若不共享这些历史，可以向新分支导出文件快照。原始签名随原 Git 对象保存，签名人的身份信任仍由接收方校验。历史导出只更新指定分支，源仓库的其他分支和标签不会自动复制。

旧版只保存文件快照的映射无法证明父链。需要完整历史时，请从仍保有原始对象的分支重新导入。请求响应丢失时使用原请求号和相同参数，避免创建第二次操作。

## 在登录主机上授权

既有 `git.json` 中省略 `action` 的记录仅允许检查分支。需要传输代码时，在登录主机上分别登记 `git.fetch` 或 `git.push`，并填写 `repoId`、`branch` 和业务范围。主机能力报告只公开选择授权所需的仓库标识、分支和登录方式，账号及仓库地址留在本机配置中。
