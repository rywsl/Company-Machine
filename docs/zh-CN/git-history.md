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
