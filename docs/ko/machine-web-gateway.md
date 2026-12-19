# Web Machine 게이트웨이 배포

[가이드 목록](README.md) · [관리 화면 접근 및 인증](runtime.md) · [게이트웨이 구현](../../backend/src/machine-web-gateway.ts)

## 앱 게시

**설정 → 실행 환경 → Machine 앱 게이트웨이**를 엽니다. Bun 게이트웨이는 MAO 호스트에서 요청을 수신하고 전달합니다. 저장한 실행 환경은 새로 시작하는 Web Machine에 적용되며 실행 중인 앱은 자동으로 이전되지 않습니다.

1. 컨테이너 안의 HTTP 서비스를 `0.0.0.0`에 바인딩하고 `machine.web.json`에 `internalPort`를 설정합니다.
2. **포트 매핑**에서 앱 전용 포트를 할당하면 `/`로 접근할 수 있습니다. **경로 매핑**에서는 공유 포트를 설정하고 `/orders` 같은 경로를 관리 포트, 공유 포트 또는 양쪽에 연결합니다. 두 방식을 함께 사용할 수 있습니다. 보기를 전환하면 각 방식의 주소가 표시됩니다.
3. 변경 요청을 제출하고 Foreman 또는 관리자의 승인을 받습니다. 게시된 앱은 새 설정이 준비되면 전환됩니다. Foreman은 실행 턴에서 `machine.dev.request`와 `machine.dev.decide`를 사용합니다. 공유 포트 변경은 공장 전체 실행 턴에서 `machine.gateway.settings.configure`로 수행합니다. `machine.gateway.settings.get`으로 적용된 주소와 상태를 확인합니다.

관리 포트가 3000, 공유 포트가 8080, 전용 포트가 9101이면 로컬 주소는 다음과 같습니다.

~~~text
http://127.0.0.1:3000/orders/
http://127.0.0.1:8080/orders/
http://127.0.0.1:9101/
~~~

## 브라우저와 API

Machine마다 `http://m-<digest>.localhost:3000` 같은 독립된 출처가 있어 `/`에서 스크립트, 스타일 및 API를 참조할 수 있습니다. 관리 포트와 공유 포트의 하위 링크는 주소 표시줄에 원래 공개 경로를 유지하며 앱에 접두사를 제거한 경로와 쿼리를 전달합니다. 전용 포트는 브라우저를 독립 출처로 리디렉션합니다.

경로를 통해 API를 직접 호출하면 `X-Forwarded-Prefix`, `X-Forwarded-Host`, `X-Forwarded-Proto`에서 진입 정보를 확인할 수 있습니다. 관리 경로와 공유 경로는 안전한 형식만 직접 표시하고 나머지는 첨부 파일로 제공합니다. 실행 가능한 페이지와 앱 쿠키는 독립 출처에서 사용합니다. HTTP 요청 및 응답 스트리밍, SSE와 WebSocket을 지원합니다.

- **Machine 자체 인증**을 사용하면 관리 경로와 공유 경로에서 Machine이 발급한 토큰을 `X-Machine-Authorization: Bearer <token>`으로 보냅니다. 앱에는 `Authorization`으로 전달됩니다. 독립 출처에서는 일반 `Authorization` 및 쿠키를 사용합니다.
- **플랫폼 전용 토큰**은 설정에서 생성하여 방문자에게 전달합니다. 브라우저는 첫 접속 시 토큰 입력을 요청합니다. API 클라이언트는 `Authorization: Bearer <token>` 또는 `X-Machine-Token`을 보냅니다. 토큰을 교체하면 기존 토큰과 세션은 즉시 무효화됩니다.

## 운영 환경의 Nginx

프록시를 공개하기 전에 관리 화면 인증을 설정하세요. Bun은 루프백에 바인딩하고 관리용, 공유용, 각 Machine용 호스트 이름을 구분하세요. 앱의 와일드카드 도메인은 별도 사이트에 두고 DNS와 TLS를 설정하세요. 서로 신뢰하지 않는 앱에는 공개 접미사 격리가 적용되는 도메인을 사용해 도메인 쿠키와 저장소 공유를 제한하세요.

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

Nginx의 `http` 블록에 아래 설정을 추가하고 호스트 이름, 수신 주소, 인증서 및 키 경로를 교체합니다. 두 서버 모두 Bun 관리 포트로 전달합니다. 승인된 경로를 구분하도록 `Host`를 보존합니다. 전용 포트를 공개하려면 앱 서버의 도메인, TLS 및 프록시 설정을 유지하고 외부 IP의 승인된 포트에서 루프백의 같은 포트로 전달합니다.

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

`nginx -t`로 확인한 뒤 Nginx를 다시 로드합니다. 설정에서 공유 포트를 활성화, 변경 또는 비활성화할 수 있습니다. 충돌 시 기존 리스너가 유지됩니다. 공유 포트를 끄면 공유 경로와 여기에만 의존하는 출처가 중지되며 관리 포트에 연결된 출처는 계속 작동합니다.

시작할 때 저장된 포트가 사용 중이면 관리 화면 설정에 대기 중인 포트와 실패 원인이 표시됩니다. 게이트웨이는 최대 60초 간격으로 재시도하며 앱이 복구될 때까지 승인된 경로는 HTTP 503을 반환합니다.
