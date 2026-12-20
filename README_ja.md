[English](README.md) · [简体中文](README_zh-CN.md) · **日本語** · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

プロジェクトを繰り返し実行できる工程にします。Foreman に目標を伝え、計画を確認します。Operator は Machine のツールで入力を処理します。納品前に成果物とその出所を確認できます。

## 初回の実行

Windows、macOS、Linux で Bun 1.5.0 を用意し、リポジトリのルートで次のコマンドを実行します。ビルド済みの Web 画面がない場合のみ、MAO は必要な依存パッケージをインストールしてビルドします。ブラウザードライバーは内蔵ブラウザーの起動時に必要になります。

```bash
bun start
```

サーバーを起動したまま [Web 画面](http://127.0.0.1:3000/) を開きます。ローカルデータは既定で `.factory` に保存されます。

初回に簡体字中国語で表示されたら、**MAO → 设置 → 界面语言 → 日本語** を選択します。Foreman と Operator の次回以降の処理にも日本語を使う場合は、続けて **プロンプト言語 → 日本語** を選択します。

新規インストール時はコンテナを使わず、現在の OS ユーザーの権限で実行します。信頼できるプロジェクトだけを実行してください。コンテナを使う場合は設定で Podman または Kiri を選びます。

Foreman の Harness とモデルを設定します。インストール済みの Codex CLI または Claude Code を再利用し、不足している ACP アダプターを必要に応じて取得します。MAO と同じ OS ユーザーで各 CLI にログインしてください。モデルの利用には料金が発生する場合があります。

[初回の実行](docs/ja/getting-started.md) · [工場ガイド](docs/ja/README.md) · [運用と復旧](docs/ja/runtime.md)

[AGPL-3.0-only](LICENSE) · [ライセンスと特許](docs/legal/README.md) · [技術開示資料](docs/inventions/README.md) · [貢献方法](docs/CONTRIBUTING.md)
