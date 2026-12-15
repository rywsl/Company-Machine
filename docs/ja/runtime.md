# 運用と復旧

`/healthz` でサービスを、`/readyz` でデータベースとコンテナ環境を確認します。停止中のセッションは元の記録から再開します。失敗した場合は原因と外部処理の結果を確認してから再試行します。Foreman のコンテナは `none` を選んでも `bridge` を使用します。

## 詳細ガイド

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[工場ガイド](README.md) · [プロジェクトに戻る](../../README_ja.md)
