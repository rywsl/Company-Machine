# Web Machine ゲートウェイの導入

[ガイド一覧](README.md) · [管理画面へのアクセスと認証](runtime.md) · [ゲートウェイの実装](../../backend/src/machine-web-gateway.ts)

## アプリの公開

**設定 → 実行環境 → Machine アプリゲートウェイ** を開きます。Bun ゲートウェイは MAO のホストでリクエストを受けて転送します。保存した実行環境は新しく起動する Web Machine に適用されます。起動中のアプリはそのまま動作します。

1. コンテナ内の HTTP サービスを `0.0.0.0` にバインドし、`machine.web.json` に `internalPort` を設定します。
2. **ポートマッピング** ではアプリごとに専用ポートを割り当て、`/` からアクセスします。**パスマッピング** では共有ポートを設定し、`/orders` などのパスを管理ポート、共有ポート、または両方に割り当てます。両方式は併用でき、表示を切り替えると対応するアドレスを確認できます。
3. 変更を申請し、Foreman または管理者の承認を受けます。公開済みのアプリは新しい設定の準備が整うと切り替わります。Foreman は実行ターンで `machine.dev.request` と `machine.dev.decide` を使用できます。共有ポートを `machine.gateway.settings.configure` で変更するには工場全体の実行ターンが必要です。`machine.gateway.settings.get` で有効なアドレスと状態を確認します。

管理ポート 3000、共有ポート 8080、専用ポート 9101 の場合、ローカルの接続先は次のとおりです。

~~~text
http://127.0.0.1:3000/orders/
http://127.0.0.1:8080/orders/
http://127.0.0.1:9101/
~~~

## ブラウザーと API

Machine ごとに `http://m-<digest>.localhost:3000` のような独立したオリジンがあり、スクリプト、スタイル、API を `/` から参照できます。管理ポートと共有ポートで深いリンクを開くと、アドレス欄には公開パスが残り、アプリには接頭辞を除いたパスとクエリが渡されます。専用ポートからは独立オリジンにリダイレクトされます。

パス経由の API 呼び出しでは `X-Forwarded-Prefix`、`X-Forwarded-Host`、`X-Forwarded-Proto` を参照できます。管理パスと共有パスでは安全な型のみ直接表示し、ほかは添付ファイルとして返します。実行可能なページとアプリの Cookie は独立オリジンで利用します。HTTP の双方向ストリーミング、SSE、WebSocket に対応しています。

- **Machine 管理の認証**。管理パスと共有パスでは Machine が発行した認証情報を `X-Machine-Authorization: Bearer <token>` で送信します。アプリには `Authorization` として転送されます。独立オリジンでは通常の `Authorization` と Cookie が使えます。
- **プラットフォームの専用トークン**。設定で発行し、利用者に渡します。ブラウザーでは初回アクセス時に入力します。API では `Authorization: Bearer <token>` または `X-Machine-Token` を使います。更新すると旧トークンと既存のセッションは直ちに無効になります。

## 本番環境での Nginx

公開前に管理画面の認証を有効にします。Bun はループバックで待ち受け、管理用、共有用、各 Machine 用に異なるホスト名を使います。アプリ用ワイルドカードドメインは別サイトに置き、DNS と TLS を設定します。互いに信頼できないアプリでは、パブリックサフィックスによる分離が可能なドメインを使い、ドメイン Cookie やストレージの共有を制限します。

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

以下を Nginx の `http` ブロックに置き、ホスト名、待ち受け先、証明書と鍵のパスを置き換えます。両サーバーから Bun の管理ポートに転送します。承認済みの範囲でルーティングするため `Host` を維持します。専用ポートを公開する場合は、アプリ用サーバーのドメイン、TLS、プロキシ設定を使い、公開 IP の承認済みポートで受けてループバックの同じポートに転送します。

~~~nginx
map $http_upgrade $machine_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name work.example.com;
    ssl_certificate     /etc/nginx/tls/work.pem;
    ssl_certificate_key /etc/nginx/tls/work.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}

server {
    listen 443 ssl;
    server_name apps.example.net *.apps.example.net;
    ssl_certificate     /etc/nginx/tls/apps.pem;
    ssl_certificate_key /etc/nginx/tls/apps.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}
~~~

`nginx -t` で確認してから再読み込みします。共有ポートは設定で有効化、変更、無効化できます。競合時は元のリスナーが維持されます。無効化すると共有パスと共有パスだけに依存するオリジンが停止します。管理ポートにも割り当てたオリジンは引き続き利用できます。

起動時にポートが使用中の場合、管理画面の設定に待機中のポートと原因が表示されます。再試行の間隔は最長 60 秒です。復旧まで承認済みのパスは HTTP 503 を返します。
