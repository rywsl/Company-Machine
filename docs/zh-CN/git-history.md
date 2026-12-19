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

回执丢失时原样重发请求。不同请求导入同一资源的同一 Git 对象时复用已有工作区，避免覆盖其中的后续编辑。若使用新的请求号且分支已变，先核对新提交再决定是否导入。导入历史中含有符号链接或受限文件时转换会停止，请先检查仓库范围。

Git LFS 指针按原始文件保存。子模块在修订索引中显示为 `gitlink` 和固定的提交号。普通文件读取不会展开子模块。稀疏修改其他文件并重新导出时，Git 仍会看到原始指针和 `160000` 子模块引用。分享包只携带这些引用，接收方须独立绑定并核验。含未展开子模块的修订不能直接送审为 Machine 源码。

将代码交给 Machine 时，按 `machine:<ID>` 选择资源，使用 `/api/v1/git/promote` 送审。代码审批、入口授权和发布仍分别执行。

## 单独授权读取子模块或 LFS 内容

管理员可为导入或导出过的修订授予持续只读权限。先将子仓库独立登记到 MAO 并同步所需分支，或为存放 LFS 对象的目标仓库配置 HTTPS 连接。解析不会访问 `.gitmodules` 或 `.lfsconfig` 指定的地址，也不会自动复用父仓登录。

以下操作均使用 `POST /api/v1/git/<操作名>`，每次新操作更换 `requestId`。先向 `reference` 提交父仓库和业务范围。

```json
{
  "repoId": "orders",
  "requestId": "inspect-lib-001",
  "resourceId": "project:orders",
  "revisionId": "replace-with-imported-revision",
  "path": "vendor/lib",
  "scope": "business-1"
}
```

返回值中的 `result` 提供只读动作 `action`、目标提交号或对象摘要 `oid` 和当前授权版本 `version`。登记时将下列字段并入上例，发给 `reference-grant`。用真实值替换示例中的编号，首次登记时 `expectedVersion` 为 0。默认有效期 24 小时。

| 用途 | 需要追加的字段 |
| --- | --- |
| 子模块 | `"action":"git.submodule.read"`、`"oid":"<40 位提交号>"`、`"targetRepoId":"library"`、`"targetBranch":"main"`、`"expectedVersion":0` |
| Git LFS | `"action":"git.lfs.read"`、`"oid":"<64 位 SHA-256，不带前缀>"`、`"targetRepoId":"assets"`、`"targetConnectionId":"<连接编号>"`、`"expectedVersion":0` |

子模块读取目标分支可达的指定提交。目标是远端追踪分支时追加 `"targetTracking":true`。子仓内的嵌套引用也需要单独登记。

LFS 目标连接编号取自 `GET /api/v1/git/repositories` 中对应仓库的 `remote.id`。支持公开 HTTPS、Personal Access Token、GitHub App 和 GitLab OAuth。仅处理规范的三行 v1 指针。默认只允许仓库同源下载。若 LFS 服务使用对象存储，可在登记时添加 `"downloadOrigins":["https://objects.example.org"]`，逐项列出完整 HTTPS 来源，最多 32 个，不带路径或通配符。跨源下载需使用服务返回的预签名地址，不转发认证头。同源下载仅接受下载动作单独给出的 Authorization。仓库凭据只用于 Batch 请求，下载拒绝重定向。

1. 取登记返回的新 `version`，更新 `expectedVersion`。保留其余目标与范围字段，移除仅在登记时使用的 `ttlSeconds` 和 `downloadOrigins`，发送给 `reference-resolve`。成功后返回对象摘要，子模块还返回文件索引 `files`。
2. 将相同参数发送给 `reference-read` 读取二进制内容。读取子仓文件时追加 `"file":"src/index.ts"`。分支头变化后先重新解析。命中缓存仍会检查授权、管理代次和目标连接。
3. 撤销时向 `reference-revoke` 发送最初的查询字段及当前 `expectedVersion`。换绑连接、权限失效或灾备恢复后，重新查询版本并登记。接收分享包的工厂须自行登记目标仓库和授权。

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

## 在其他管理主机上修改 Machine

使用 `machine.dev.checkout` 时通过 `paths` 选择文件或目录。提交时用 `deletedPaths` 明确列出删除的文件。未检出的内容会继续沿用基线。首次接手的管理主机可以直接使用 SQL 与 CAS 检出、提交和比较差异。若本机裸仓库缺少父提交，MAO 会暂缓同步该引用。需要直接使用该镜像时，可在维护窗口通过 `MachineDevelopment.migrateVersions` 重建。

工作区包含大文件时，可在 `machine.dev.commit` 中填写 `"changedPaths": ["src/parser.ts", "test/parser.ts"]`，只提交这两个文件。请提供相对工作区目录的完整文件名。仅删除文件时填写 `"changedPaths": []` 和 `"deletedPaths": ["src/old.ts"]`。省略 `changedPaths` 会比较整个已检出目录。审批将检查完整草稿，包括之前提交但尚未获批的改动。

对于超过 8 MiB 的 Machine 工作区文件，内置本地存储和 S3 存储按文件传输并核对摘要。提交时请为最大修改文件预留临时磁盘空间。文件内部改动仍会产生完整的新文件对象。正式发布和分享归档有各自的大小限制。

## 跨工厂分享 Machine

若源码来自外部 Git 仓库，请先导入到对应的 `machine:<machineId>`，再通过 `POST /api/v1/git/promote` 送审。送审会比较完整的文件清单，包括删除和执行权限变化。尚未批准的候选不会改变共享主线或生产版本。批准后仍需显式发布。

同一 Machine 的获授权开发者可以互相查看草稿。跨工厂分享业务时，MAO 只打包 `main`、已发布提交和它们的可达历史。曾经发布后又回滚的版本仍可通过原提交号查阅。未合入这些历史的分支、草稿和竞争候选留在原工厂。接收方需要重新授权才能发布。

分享前请核对完整历史。已经合入主线或发布版本的旧内容可能仍在祖先提交中，即使最新修订已经删除对应文件。需要保留所有开发分支时，使用工厂灾备。

## 核对备份中的 Git 历史

工厂离线时运行 `bun run tools/management-retention.ts <工厂目录>`。Git 网关的历史检查直接读取本地 SQL 快照和 CAS，无需连接远端或启动 Git。单个包的展开内容与增量合计上限为 512 MiB。子模块仓库和 Git LFS 的外部内容需要另外备份。

出现 `invalid_git_history` 时，先保留原数据库和 CAS。检查是否使用了同一恢复点、分支和标签是否齐全、映射的提交是否仍从当前引用可达，再重试校验。恢复后重新绑定外部账号并签发仓库令牌。

## 一次推送多个分支或标签

需要一起发布多个引用时，使用 `git push --atomic origin main feature refs/tags/v1.0`。任一引用未通过检查，整批都不会写入。普通推送可以只接受其中一部分，请按 Git 输出逐项核对。全部被拒绝或没有变化时，仓库版本保持不变。经过已有反向代理时，注意给 Git 操作预留足够的响应时间。MAO 的 Git 请求空闲超时为 255 秒。

## 在登录主机上授权

使用 Deploy Key 时，主机所有者在节点身份目录中创建 `git-keys` 子目录，把专用于该仓库的私钥放在 `git-keys/<repoId>.key`。请先在远端登记对应公钥，确认 SSH 主机密钥，按需要单独授予推送权限。使用适合无人值守的专用密钥。Unix 系统下目录权限设为 700，文件设为 600，Windows 下仅向节点运行账号授予访问权限。禁止符号链接和硬链接。换钥后须重新登记主机授权并更新连接。

既有 `git.json` 中省略 `action` 的记录仅允许检查分支。需要传输代码时，在登录主机上分别登记 `git.fetch` 或 `git.push`，并填写 `repoId`、`branch` 和业务范围。主机能力报告只公开选择授权所需的仓库标识、分支和登录方式，账号及仓库地址留在本机配置中。

1. 在管理机和执行主机上准备 Git。先配对主机，取得实际主机编号。在执行主机上准备 Deploy Key、已加载的 SSH Agent 或 Git Credential Manager 登录。SSH 连接需提前核对并信任远端主机密钥。
2. 在执行节点身份目录的 `git.json` 中登记下例并重启节点。请替换示例值。需要推送时另建一条资源记录，设置独立资源编号及 `"action": "git.push"`。每条授权只覆盖一个分支和一种动作。

```json
{
  "orders-reader": {
    "enabled": true,
    "hostId": "host-1",
    "scope": "business-1",
    "repoId": "orders",
    "account": "git",
    "login": "deploy-key",
    "url": "ssh://git@example.org/team/orders.git",
    "branch": "main",
    "action": "git.fetch"
  }
}
```

3. 在管理端按资源登记授权。打开“Git 连接”，在“执行位置”里选择对应的主机、分支和动作。示例中节点只使用本机的 `git-keys/orders.key`，管理端无需填写账号、地址或密钥。
4. 通过 API 配置时，从 `GET /api/v1/git/repositories` 的 `hostBindings` 选择所需资源。把其中的 `version` 作为 `expectedVersion`，向 `POST /api/v1/git/connect` 提交下例。Deploy Key 连接禁止提交账号、地址、私钥或文件路径。

```json
{
  "repoId": "orders",
  "requestId": "connect-orders-001",
  "login": "deploy-key",
  "write": false,
  "hostBinding": {
    "resourceId": "orders-reader",
    "scope": "business-1",
    "expectedVersion": 1,
    "branch": "main"
  }
}
```

如果使用 SSH Agent 或 Git Credential Manager，将节点策略和连接中的 `login` 同时设为 `ssh-agent` 或 `manager`。管理员还需在连接中填写与主机策略一致的 `account` 和 `url`，前者使用 SSH 地址，后者使用 HTTPS 地址。连接保存后管理员可以查看所填的账号和地址。私钥、凭据助手和 SSH Agent 留在原主机。

拉取只更新 `refs/remotes/origin/main`。导入时带上 `tracking: true`。需要推送时改用对应的写授权，设置 `write: true` 并关闭自动拉取。每个仓库同一时间使用一个连接。推送须显式指定目标分支、已批准的提交号 `oid` 和远端当前提交号 `expectedRemoteOid`，新分支的预期提交号填 null。主机传输所选分支可达的对象包，单包上限为 128 MiB。节点在后续传输准备时清理超过一小时的暂存文件。

若推送返回 `uncertain`，保留 `effectId`。等待主机恢复，先核对仍被占用的资源和旧进程已停止的证据，再向 `POST /api/v1/git/reconcile` 提交仓库编号、新请求编号和该 `effectId`。不能确认时保留待核对状态，勿重新推送。更换账号或修改本机策略后，重新登记并选择授权。主机离线或授权失效时，MAO 不会改用管理机上的个人登录。
