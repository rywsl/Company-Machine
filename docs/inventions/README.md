# MAO 公开技术记录 / MAO technical disclosures

[架构 / Architecture](../architecture.md) · [公开版本 / Source snapshot](https://github.com/rywsl/machine-agent-org/tree/36239c0e88094429408ab9b99697e027b677468d) · [SHA-256](36239c0e.sha256)

这些记录把七项已公开实现与测试放在一起，方便检索、复现和比对。每篇都列出发生故障时的处理方式，并链接到固定版本的代码行。

These notes document seven public mechanisms, including failure cases and links to the exact lines of implementation and tests.

| 记录 / Note | 可核对的问题 / Questions to verify |
| --- | --- |
| [计划与执行 / Coordination](coordination.md) | 哪一轮能写入获批计划？资源换绑后能否继续？启动失败会不会重复提交？ / Which turn may execute a plan? Can a run resume after rebinding? Can a failed launch duplicate work? |
| [迁移与验收 / Portability](portability.md) | 如何跨业务重绑同一凭据？如何避免只启用半个包？ / How are shared credentials rebound? How does a bundle avoid partial activation? |
| [调度与接管 / Recovery](recovery.md) | 恢复后如何跳过错过的定时任务？如何处理跨主机任务的未知结果？ / How are missed timer slots skipped? How does takeover handle an uncertain outcome? |

## 复核记录 / Verification record

2026 年 12 月 20 日（UTC），通过无需登录的 GitHub 原始文件地址读取了上述说明引用的 22 个文件。文件内容与提交 `36239c0e88094429408ab9b99697e027b677468d` 中的 Git 对象逐一相符。清单使用原始字节，避免检出时的换行转换影响核对。

On 20 December 2026 (UTC), all 22 referenced files were retrieved from GitHub’s public raw file URLs without signing in. Each matched the Git blob in the pinned revision. To reproduce the check from a clone with that commit, use a fresh directory and check the archived bytes before any checkout line-ending conversion.

```sh
rev=36239c0e88094429408ab9b99697e027b677468d
snapshot=$(mktemp -d)
git -c core.autocrlf=false archive "$rev" backend/src backend/tests | tar -x -C "$snapshot"
manifest="$PWD/docs/inventions/36239c0e.sha256"
(cd "$snapshot" && sha256sum --check "$manifest")
```

观察日期只记录本次可访问性。提交时间、摘要与这份记录都无法单独证明最早公开日期、专利新颖性或权属。若要补充新版本，保留旧记录，另记完整提交号、公开地址、查验时间、摘要与独立存档凭据。公开前检查是否含有保密内容或仍待申请的技术。

The observation date records accessibility on that occasion. A commit time, digest or this record alone cannot establish first publication, patent novelty or ownership. For later versions, retain prior records and add the full revision, public URL, observation time, digests and independent archive receipts. Check for confidential material and pending filings before publication.
