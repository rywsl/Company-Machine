# コマンド一覧

日本語で確認するには、環境変数 `MAO_LOCALE=ja-JP` を設定して `bun run factory status --help` を実行します。起動メッセージ、ヘルプ、主な引数エラーには `MAO_LOCALE`、`LC_ALL`、`LC_MESSAGES`、`LANG` の順に最初の空でない値を使います。未設定または未対応の言語の場合は英語になります。コマンド、JSON フィールド、元の診断、終了コードは変わりません。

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
