[English](README.md) · [简体中文](README_zh-CN.md) · **日本語** · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

プロジェクトを繰り返し実行できる工程にします。Foreman に目標を伝え、計画を確認します。Operator は Machine のツールで入力を処理します。納品前に成果物とその出所を確認できます。

## 初回の実行

リポジトリのルートで Bun 1.4.5 を使って次のコマンドを実行します。

```bash
bun install
bun run build:web
bun run backend:dev
```

サーバーを起動したまま [Web 画面](http://127.0.0.1:3000/) を開きます。ローカルデータは既定で `.factory` に保存されます。

実行前に Foreman の Harness とモデルを設定します。コンテナを使う場合は Podman または Kiri を用意します。モデルの利用には料金が発生する場合があります。

[初回の実行](docs/ja/getting-started.md) · [工場ガイド](docs/ja/README.md) · [運用と復旧](docs/ja/runtime.md)
