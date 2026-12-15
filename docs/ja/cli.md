# コマンド一覧

`bun start` で MAO を起動します。新規環境では `MAO_CONTAINER_RUNTIME` に `local`（既定）、`podman`、`kiri` のいずれかを指定できます。`runtime doctor` で選択中の実行環境を確認します。`--image` はコンテナ専用です。

ブラウザーの実行ファイルは `MAO_CHROME_EXECUTABLE` で指定できます。メジャーバージョンを固定する場合のみ `MAO_CHROME_MAJOR` を設定してください。

同じ作業ディレクトリと `FACTORY_ROOT` を使用します。次のコマンドで現在のローカル工場とコマンドの引数を確認できます。

```bash
bun run factory status
bun run factory runtime doctor
bun run factory --help
bun run factory storage --help
```

## 詳細ガイド

[English](../en/cli.md) · [简体中文](../zh-CN/cli.md)

[工場ガイド](README.md) · [プロジェクトに戻る](../../README_ja.md)
