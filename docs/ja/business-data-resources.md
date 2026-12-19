# 業務に必要なデータをアーカイブする

[ガイド一覧](README.md) · [構成のアーカイブ](business-archives.md) · [外部アーカイブの実装](../../backend/src/external-archive.ts)

## 生産ラインごとのリソースを宣言する

Registry 直下の `business-resources.json` にラインごとのリソースを記述します。エクスポート時に固定した Registry ファイルを読み、SHA-256 を照合します。業務システムのメタデータの `businessResources` (`metadata`) にも宣言できます。両方にある場合は内容を一致させます。

~~~json
{
  "format": "mao.business-resource-registry/1",
  "lines": {
    "hotspot-video@1": [
      {"id": "operations", "adapter": "postgresql", "required": true},
      {"id": "knowledge", "adapter": "wikibase", "required": true, "dependsOn": ["operations"]}
    ]
  }
}
~~~

## 移行元と移行先を設定する

サービスと CLI を実行するホストで `MAO_BUSINESS_RESOURCE_CONFIG` に管理者が用意した JSON のパスを指定します。`bindings` は移行元の業務システム ID、リソース ID の順に設定します。例の環境変数名は実環境に合わせてください。

~~~json
{
  "format": "mao.business-resource-config/1",
  "bindings": {
    "source-system-id": {
      "operations": {
        "adapter": "postgresql",
        "source": {
          "dsnEnv": "OPERATIONS_SOURCE_DSN",
          "schema": "production",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a", "redact": ["notes"]}
          ],
          "sequences": ["topics_id_seq"]
        },
        "target": {
          "dsnEnv": "OPERATIONS_TARGET_DSN",
          "schema": "restored_video",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a"}
          ],
          "sequences": ["topics_id_seq"]
        }
      },
      "knowledge": {
        "adapter": "wikibase",
        "source": {"apiUrl": "https://old-wiki.example/w/api.php", "entities": ["P1", "Q1", "Q2"]},
        "target": {
          "apiUrl": "https://new-wiki.example/w/api.php",
          "entities": ["P1", "Q1", "Q2"],
          "userEnv": "RESTORE_WIKI_BOT",
          "passwordEnv": "RESTORE_WIKI_BOT_PASSWORD"
        }
      }
    }
  },
  "barriers": {
    "source-system-id": {
      "acquire": ["/srv/hotspot/ops/pause-and-drain", "video-a"],
      "release": ["/srv/hotspot/ops/resume", "video-a"]
    }
  }
}
~~~

## 整合性を保って保存する

複数の外部リソースをまとめるときは、書き込みを一時停止する仕組みが必要です。`acquire` が成功を返す前に、収集・公開を含む業務、データベース、Wiki の書き込みを止め、処理中の書き込みの完了を待ちます。`release` で再開します。コマンドと引数はホスト側で指定し、アーカイブからはデータのみを読みます。この仕組みがないと複数の外部リソースは接続待ちになり、必須リソースを含む完全アーカイブは失敗します。

### PostgreSQL

- 既定の `rows` は読み取り専用の反復可能読み取りトランザクションを使います。移行先でアプリのスキーマ初期化コマンドを実行して空のテーブルを用意し、`tables` に外部キーの親から子の順で記載します。`identity` は主キーまたは NULL 不可の一意キーです。共有テーブルごとに `scopeColumn` と `scopeValue` が必要です。専用なら省略できます。列値は PostgreSQL のテキスト表現で出力し、復元時に型、行数、内容のダイジェストを確認します。CLI 共有パッケージの `redact` には置換可能なテキスト列のみ指定します。主キーと範囲列は保護されます。
- 専用データベースには `native-database`、専用スキーマには `native-schema` を使えます。完全アーカイブには `pg_dump` を使い、必要に応じて移行元の `dumpCommand` (`argv`) と移行先の `restoreCommand` を引数配列で指定します。移行先の DSN は空のデータベースを指します。`native-schema` は双方のスキーマ名を合わせ、`pg_restore` がスキーマとテーブルを作成します。ダンプには実行可能な定義が含まれます。双方の `signingKeyEnv` に同じ 32 バイト以上の鍵を Base64 で設定して HMAC を自動検証します。単発の移行では信頼できる経路から取得したダイジェストを `trustedDumpDigest` に設定することもできます。
- Web で既知の認証情報を確認する場合、読み取り専用の PostgreSQL TAR ダンプの `COPY` データからテキスト列とその中の JSON 文字列を処理します。ほかのデータと構造は維持します。SQL 定義、ネイティブのカタログ情報、バイナリラージオブジェクト、16 進の `bytea` に認証情報がある場合は取り除いて再出力します。インポート時は元のダンプと認証情報の関連を検証し、`pg_restore` 用の一時コピーに購入者の値を反映します。不足時は接続待ちになり、仮の値は復元されません。

### ファイルと Wikibase

業務 CAS に登録されたファイルは一緒に出力されます。外部ファイルは `files` リソースとして登録し、データベースの `dependsOn` に追加します。移行元の各項目に `key`、絶対 `path`、任意の `text` を指定し、移行先には専用 `directory` と同じキーの `files` を指定します。バイト列のダイジェストを照合後、ディレクトリを一括で公開します。テキストは業務 Harness で審査・マスキングでき、バイナリは完全アーカイブで移行できます。

Wikibase は MediaWiki の版管理 API を使います。関連するローカルの Q/P 依存関係を含め、`itemPrefix`、`itemNamespace`、`propertyPrefix`、`propertyNamespace` を環境に合わせます。専用の移行先 Wiki で `allowEntityImport` を有効にし、アーカイブ用アカウントに編集と `importupload` の権限を付与します。XML 復元はタイトル、各版の内容、元の時刻を保持します。インポート実行者はアーカイブ用の識別情報で記録され、取り込みログの版が追加されます。ローカルのアップロードを `media` に指定すると、完全アーカイブに実データが入り、移行先で `upload` 権限が必要です。検索は移行先で再構築します。

## 検証と再出力

CLI の既定の共有パッケージは構造化データを業務 Harness で審査します。Web の構成アーカイブではこの審査を省きます。復元完了には検証の成功が必要です。省略されたリソースは移行先にデータを用意し、信頼済みの `target` で `adoptExisting: true` を設定して再接続します。アクセスと範囲を検証し、必須リソースが揃うまで受入待ちになります。`platform/` で始まる不足項目は、その状態のある工場から改めて出力してインポートします。再接続は外部リソースに限ります。

再出力では新しいローカル業務 ID の `source` を優先します。初回の検証済み `target` も設定ダイジェストの照合後に購入者の現在のデータを読み取るために使えます。設定変更後は新 ID に現在の `source` を登録します。書き込み停止の設定も新 ID を使います。`files` の共有パッケージでは審査対象キーを移行先の `textFiles` に列挙します。

独自モジュールはホストの `adapterModules` に信頼できる絶対パスで登録します。`ExternalResourceAdapter` を既定でエクスポートし、`version`、`capture`、`restore`、任意の `verifyBinding` を実装します。設定形式が異なる場合は `captureBinding` で変換できます。提供された一時ディレクトリに保存し、共有する全項目に `review` を実行後、一覧を返します。復元は独立した場所で検証・公開し、`restoreKey` で同じインストールの再試行を可能にします。

## Machine から PostgreSQL を使う

Foreman が承認すると対象の Machine にのみ `DATABASE_URL` を渡します。インスタンス専用のループバックポートでログイン名とデータベースを確認します。標準ドライバーでテーブル作成とトランザクションを実行できます。呼び出しごとに動く Bun Machine は `business.machine.publish` に `usesPostgres: true` を指定し、同じ Machine の有効な権限を実行時に確認します。結果取得前に中断するとリクエスト ID を保持し、`AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN` を返します。SQL の業務キーでコミット済みか確認してください。

- **自動割り当て**では `postgres: { mode: "managed", resourceId: "orders" }` を指定します。専用サーバーの `MAO_MACHINE_POSTGRES_ADMIN_DSN` にログインとデータベースを作成し所有者を指定できるアカウントを設定します。`MAO_MACHINE_POSTGRES_KEY` は工場ごとに固定した 32 バイト以上の乱数鍵を Base64 で設定します。データベース名、ユーザー名、パスワードの導出に使うため、鍵と割り当てサーバーをバックアップします。既存リソースの消失時は空のデータベースで起動せず、利用不可と表示します。`sslmode=verify-full` が既定で、`require` と `disable` も使えます。
- **事前接続**では `postgres: { mode: "binding", resourceId: "orders" }` を指定します。`bindings` の `orders` に保存用の `source` と `target` を残し、`runtime: { "dsnEnv": "ORDERS_MACHINE_DSN" }` を追加します。初回移行時は `targetRuntime: { "dsnEnv": "ORDERS_TARGET_MACHINE_DSN" }` も追加します。専用の実行アカウントにはテーブル作成と操作に必要な最小権限のみを付与します。復元後は同じリソース ID を使い、移行先で再承認します。

管理対象のデータベースは完全アーカイブでデータベース全体を移行します。Web は選択した業務の設定済みリソースを保存し、CLI は範囲を指定できます。対象の Machine データベースだけで新規接続を拒否し、アイドル接続を閉じ、実行中のトランザクションのコミットかロールバックを待ちます。Wiki、別の書き込み元、複数ホストがある場合は同じ期間にホスト側で書き込みを停止します。セッションや未完了のトランザクションは移行しません。

双方で同じ `MAO_MACHINE_POSTGRES_ARCHIVE_KEY` を使い署名を検証し、割り当て用の鍵は個別に保持します。ホストに `pg_dump` と `pg_restore` を用意するか、`MAO_MACHINE_POSTGRES_DUMP_COMMAND` と `MAO_MACHINE_POSTGRES_RESTORE_COMMAND` に JSON 引数配列を指定します。アーカイブ検証後に専用データベースを割り当て、復元と検証に合格してから実行できます。失敗時は新規作成され業務に未割り当てのデータベースとロールを回収します。

共有パッケージで元のデータベースが省略された場合は、移行元の業務 ID とリソース ID に `adapter: "machine-postgresql"` を登録します。`target` に `mode: "native-database"`、`adoptExisting: true` とアーカイブ用の `dsnEnv`、`targetRuntime` に Machine 用の `dsnEnv` を設定します。ホスト、ポート、データベースは同じで、実行用には別の低権限アカウントを使います。業務テーブルを用意して再接続し、検証後に利用を開始します。
