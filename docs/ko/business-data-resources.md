# 업무에 필요한 데이터 보관하기

[가이드 목록](README.md) · [오케스트레이션 아카이브](business-archives.md) · [외부 리소스 보관 구현](../../backend/src/external-archive.ts)

## 생산 라인별 리소스 선언

Registry 루트의 `business-resources.json`에 라인별 리소스를 선언합니다. 내보낼 때 고정한 Registry 파일을 읽고 SHA-256을 확인합니다. 업무 시스템 메타데이터의 `businessResources` (`metadata`)에도 선언할 수 있습니다. 양쪽에 선언했다면 내용이 일치해야 합니다.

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

## 원본과 대상 연결

서비스와 CLI를 실행하는 호스트에서 `MAO_BUSINESS_RESOURCE_CONFIG`에 관리자가 제공한 JSON 파일 경로를 지정합니다. `bindings`는 원본 업무 시스템 ID와 리소스 ID 순으로 찾습니다. 예시의 환경 변수 이름은 배포 환경에 맞게 변경하세요.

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

## 일관된 시점의 데이터 보관

외부 리소스 여러 개를 함께 보관할 때는 호스트에서 쓰기를 일시 중지합니다. `acquire`가 성공을 반환하기 전에 수집 및 게시를 포함한 업무, 데이터베이스, Wiki의 새 쓰기를 막고 기존 쓰기가 끝날 때까지 기다립니다. `release`로 쓰기를 재개합니다. 명령과 인수는 호스트 설정에서 가져오고 아카이브에서는 데이터만 가져옵니다. 이 절차가 없으면 복수의 외부 리소스가 연결 대기로 남으며 필수 리소스를 포함하는 전체 아카이브 생성은 실패합니다.

### PostgreSQL

- 기본 `rows` 모드는 읽기 전용 반복 가능 읽기 트랜잭션으로 데이터를 가져옵니다. 앱의 스키마 초기화 명령으로 대상에 빈 테이블을 만들고 `tables`에 외래 키의 부모부터 자식 순으로 나열합니다. `identity`에는 기본 키나 NULL을 허용하지 않는 고유 키를 사용합니다. 공유 테이블마다 `scopeColumn`과 `scopeValue`를 지정합니다. 전용 테이블에서는 생략할 수 있습니다. 열은 PostgreSQL 텍스트 표현으로 내보내며 대상에서 형식, 행 수, 내용 다이제스트를 확인합니다. CLI 공유 패키지의 `redact`에는 대체해도 되는 텍스트 열만 넣습니다. 기본 키와 범위 열은 보호됩니다.
- 독립 데이터베이스는 `native-database`, 독립 스키마는 `native-schema`를 사용할 수 있습니다. 전체 아카이브는 `pg_dump`로 만듭니다. 원본의 `dumpCommand` (`argv`)와 대상의 `restoreCommand`를 인수 배열로 지정할 수 있습니다. 대상 DSN은 빈 데이터베이스를 가리켜야 합니다. `native-schema`는 양쪽의 스키마 이름이 같아야 하며 `pg_restore`가 스키마와 테이블을 만듭니다. 덤프에는 실행되는 정의가 포함됩니다. 양쪽 `signingKeyEnv`에 동일한 32바이트 이상 키를 Base64로 설정해 HMAC을 자동 검증하거나, 일회성 가져오기에는 신뢰할 수 있는 경로에서 받은 다이제스트를 `trustedDumpDigest`로 지정합니다.
- 웹에서 알려진 자격 증명을 검사할 때 읽기 전용 PostgreSQL TAR 덤프의 `COPY` 텍스트 필드와 그 안의 JSON 문자열을 처리합니다. 나머지 데이터와 구조는 유지합니다. SQL 정의, 네이티브 카탈로그, 바이너리 대형 객체, 16진수 `bytea`에 자격 증명이 있으면 제거한 뒤 다시 내보내세요. 가져올 때 원본 덤프와 자격 증명 연결을 검증한 뒤 `pg_restore`용 임시 사본에 구매자의 값을 채웁니다. 누락된 경우 연결 대기로 유지하고 자리표시자는 복원하지 않습니다.

### 파일과 Wikibase

업무 CAS에 등록된 파일은 함께 내보냅니다. 데이터베이스가 참조하는 외부 파일은 `files` 리소스로 등록해 데이터베이스의 `dependsOn`에 추가합니다. 각 원본에 `key`, 절대 `path`, 선택 사항인 `text`를 지정하고 대상에는 별도 `directory`와 동일한 키 목록을 `files`에 지정합니다. 바이트 다이제스트를 확인한 뒤 디렉터리 전체를 한 번에 게시합니다. 텍스트는 업무 Harness 검토와 마스킹이 가능하고 바이너리 파일은 전체 아카이브로 이전합니다.

Wikibase는 MediaWiki 판 API를 사용합니다. 관계에 필요한 로컬 Q/P 의존성을 모두 포함하고 `itemPrefix`, `itemNamespace`, `propertyPrefix`, `propertyNamespace`를 배포 환경에 맞춥니다. 별도 대상 Wiki에서 `allowEntityImport`를 활성화하고 아카이브 계정에 편집 및 `importupload` 권한을 부여합니다. XML 복원은 제목, 이전 판의 내용과 시간을 유지합니다. 가져온 사용자는 아카이브 계정으로 기록되며 MediaWiki가 가져오기 로그 판을 추가합니다. 로컬 업로드를 `media`로 지정하면 전체 아카이브가 파일 내용도 포함하며 대상에 `upload` 권한이 필요합니다. 검색은 대상 Wiki에서 다시 구축합니다.

## 검수 및 다시 내보내기

기본 CLI 공유 패키지는 구조화된 내용에 설정된 업무 Harness 검토를 실행합니다. 웹 오케스트레이션 아카이브는 이 검토를 건너뜁니다. 검증을 통과해야 복원이 완료됩니다. 누락된 리소스는 대상에 데이터를 준비하고 신뢰된 `target`에서 `adoptExisting: true`를 지정한 뒤 다시 연결합니다. 어댑터가 접근성과 범위를 검증하며 필수 리소스가 모두 갖춰질 때까지 검수 대기 상태가 유지됩니다. `platform/`으로 시작하는 누락 항목은 해당 상태가 있는 공장에서 다시 내보내 가져와야 합니다. 재연결은 외부 리소스에만 적용됩니다.

다시 내보낼 때 새 로컬 업무 ID의 `source`를 우선 사용합니다. 이전에 검증한 `target`의 설정 다이제스트가 일치하면 구매자의 현재 데이터를 읽을 수 있습니다. 설정이 바뀌면 새 ID에 현재 `source`를 등록하세요. 쓰기 중지 설정도 새 ID를 사용합니다. `files` 공유 패키지를 다시 내보낼 때 대상의 `textFiles`에 검토 가능한 파일 키를 나열합니다.

신뢰하는 로컬 모듈만 호스트의 `adapterModules`에 절대 경로로 등록합니다. `ExternalResourceAdapter`를 기본으로 내보내고 `version`, `capture`, `restore` 및 선택적 `verifyBinding`을 구현합니다. 형식 변환에는 `captureBinding`을 사용합니다. 주어진 임시 디렉터리에 데이터를 저장하고 공유할 모든 항목에 `review`를 호출한 뒤 파일 목록을 반환합니다. 격리된 리소스에서 복원을 확인하고 게시하며 `restoreKey`로 동일 설치를 재시도할 수 있게 합니다.

## Machine에서 PostgreSQL 사용하기

Foreman이 승인한 Machine에만 `DATABASE_URL`이 제공됩니다. 인스턴스 전용 루프백 포트에서 로그인과 데이터베이스 이름을 확인합니다. 표준 드라이버로 테이블을 만들고 트랜잭션을 실행할 수 있습니다. 호출 단위 Bun Machine은 `business.machine.publish`에 `usesPostgres: true`를 지정합니다. 실행 시 동일 Machine의 권한을 확인합니다. 결과를 받기 전에 중단되면 요청 ID를 유지하고 `AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN`을 반환합니다. SQL에서 업무 키로 커밋 여부를 확인하세요.

- **자동 할당**은 `postgres: { mode: "managed", resourceId: "orders" }`를 사용합니다. `MAO_MACHINE_POSTGRES_ADMIN_DSN`에는 로그인과 데이터베이스를 만들고 소유자를 지정할 수 있는 전용 할당 서버 계정을 설정합니다. `MAO_MACHINE_POSTGRES_KEY`에는 공장별로 고정된 32바이트 이상의 임의 키를 Base64로 지정합니다. 데이터베이스 이름, 사용자 이름과 암호를 생성하는 키이므로 할당 서버와 함께 백업하세요. 기존 리소스가 사라지면 빈 데이터베이스로 시작하지 않고 연결 불가로 표시합니다. `sslmode=verify-full`이 기본이며 `require`와 `disable`도 지원합니다.
- **사전 연결**은 `postgres: { mode: "binding", resourceId: "orders" }`를 사용합니다. `bindings`의 `orders`에 보관용 `source`와 `target`을 유지하고 `runtime: { "dsnEnv": "ORDERS_MACHINE_DSN" }`을 추가합니다. 최초 이전 시 `targetRuntime: { "dsnEnv": "ORDERS_TARGET_MACHINE_DSN" }`도 추가합니다. 전용 실행 계정에는 테이블 생성과 작업에 필요한 최소 권한만 부여합니다. 복원 후 같은 리소스 ID를 사용하고 대상에서 다시 승인받습니다.

전체 아카이브는 관리 대상 데이터베이스 전체를 네이티브 덤프로 이전합니다. 웹은 선택한 업무의 구성된 리소스를 포함하고 CLI는 범위를 지정할 수 있습니다. 대상 Machine 데이터베이스에서만 새 연결을 막고 유휴 세션을 닫으며 진행 중인 트랜잭션의 커밋이나 롤백을 기다립니다. Wikibase, 다른 작성자 또는 여러 공장 호스트가 있다면 같은 시간에 호스트에서 쓰기를 중지하고 완료를 기다립니다. 활성 세션과 진행 중인 트랜잭션은 이전하지 않습니다.

양쪽이 같은 `MAO_MACHINE_POSTGRES_ARCHIVE_KEY`로 서명을 검증하고 할당 키는 각자 보관합니다. 호스트에 `pg_dump`와 `pg_restore`를 설치하거나 `MAO_MACHINE_POSTGRES_DUMP_COMMAND`와 `MAO_MACHINE_POSTGRES_RESTORE_COMMAND`에 JSON 인수 배열을 지정합니다. 대상은 아카이브를 검사한 뒤 독립 데이터베이스를 할당합니다. 복원과 검증이 끝나야 실행할 수 있습니다. 설치 실패 시 이번에 만든 미할당 데이터베이스와 역할을 회수합니다.

공유 패키지가 네이티브 데이터베이스를 생략하면 원본 업무 ID 및 리소스 ID 아래에 `adapter: "machine-postgresql"`을 등록합니다. `target`에 `mode: "native-database"`, `adoptExisting: true` 및 아카이브 계정의 `dsnEnv`를, `targetRuntime`에 Machine 계정의 `dsnEnv`를 지정합니다. 호스트, 포트, 데이터베이스는 같아야 하며 실행에는 별도의 저권한 계정을 사용합니다. 업무 테이블이 준비되면 다시 연결하고 검증 후 사용하세요.
