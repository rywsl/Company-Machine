[简体中文](../zh-CN/prompt-evaluation.md) · [English](../en/prompt-evaluation.md) · **日本語** · [한국어](../ko/prompt-evaluation.md) · [Français](../fr/prompt-evaluation.md) · [Deutsch](../de/prompt-evaluation.md) · [Español](../es/prompt-evaluation.md) · [Português (BR)](../pt-BR/prompt-evaluation.md) · [Русский](../ru/prompt-evaluation.md)

# プロンプトの評価

## オフラインで確認

プロジェクトのルートで実行してください。次のコマンドはモデルに接続しません。

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

全 9 言語の入力を比較し、変数、役割、許可された操作、停止条件を照合します。言語を 1 つに絞る場合は `--all-locales` を `--locale ja-JP` に置き換えます。画面の言語とプロンプトの言語は独立しています。設定の変更は次のターンから適用されます。

役割の指示、スキル、技術契約を含むすべてのテンプレートに、変数と参照が一致する 9 言語の本文が必要です。翻訳が欠けると検証に失敗します。評価シナリオの入力例に選択した言語がない場合、英語の例でその言語の指示を検証します。編集するのは元の YAML です。ファイルの追加や移動後は `bun run prompt:index` で索引とスキルを再生成します。

## 検証の範囲

例のシナリオでは、再試行を使い切った Operator が再開地点と再試行可能な時刻を Foreman に渡すかを確認します。ロールで絞り込んでも共同シナリオには両者が含まれます。L4 のプログラム検証には指定イメージと Docker または Podman が必要です。

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

実モデルでの評価には明示的な `--live` が必要で、料金が発生する場合があります。実行前に予算、送信内容、ACP のモデルと権限を確認します。認証情報は信頼できる仕組みからプロセスに渡し、リポジトリには保存しないでください。メールボックスが模擬環境でも Harness はホスト上で動作します。

`output/prompt-evals/` の各実行の `summary.json` から調査します。`pass` は指定した条件に合格、`fail` は動作の不一致、`unavailable` は実行環境や証拠の不足です。オフラインの成功だけでは実モデルの動作は確認できません。

[ガイド](README.md) · [ACP](runtime.md) · [English](../en/prompt-evaluation.md) · [简体中文](../zh-CN/prompt-evaluation.md)
