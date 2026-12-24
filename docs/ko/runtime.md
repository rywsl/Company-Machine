# 운영과 복구

설정의 ‘运行模式’에서 로컬 실행을 위한 ‘本机’, ‘容器 · Podman’, ‘容器 · Kiri’ 중 하나를 선택하고 저장합니다. 로컬 프로세스는 현재 계정과 같은 권한으로 파일과 네트워크에 접근하므로 신뢰할 수 있는 코드만 실행하세요.

사용자 지정 엔드포인트를 설정하지 않으면 Codex CLI 또는 Claude Code의 로컬 로그인 정보를 사용할 수 있습니다. ACP 어댑터가 없으면 필요할 때 종속 패키지와 함께 다운로드합니다.

내장 브라우저를 처음 실행할 때 MAO는 프로젝트에 지정된 버전의 `rebrowser-puppeteer-core`를 사용할 수 있으면 그대로 사용합니다. 없으면 Bun으로 설치합니다. 설치된 Chrome 또는 Chromium의 버전을 감지해 MAO 전용 프로필로 실행합니다. 브라우저가 없으면 지원되는 플랫폼에서 필요할 때 Chrome for Testing을 다운로드합니다. Linux에서는 시스템에 필요한 라이브러리가 설치되어 있고 브라우저 샌드박스를 사용할 수 있어야 합니다.

`MAO_BROWSER_DRIVER=cloakbrowser`를 설정하면 `MAO_CLOAKBROWSER_ROOT`가 가리키는 외부 CloakBrowser 설치를 선택합니다. 패키지와 브라우저 바이너리, 유효한 라이선스는 운영자가 준비해야 합니다. 원격 디버깅과 별도 사용자 데이터 디렉터리로 실행한 Chrome은 `MAO_CHROME_CDP_URL`에 `http://127.0.0.1:<port>`를 지정해 연결할 수 있습니다. CDP는 `127.0.0.1`만 허용하고 MAO 인스턴스마다 내장 브라우저 계정 하나만 사용할 수 있습니다. 연결 해제 시 Chrome은 계속 실행됩니다. CloakBrowser와 CDP는 함께 사용할 수 없습니다.

`/healthz`로 서비스 상태를, `/readyz`로 데이터베이스와 선택한 실행 환경을 확인합니다. 일시 정지된 세션은 원래 기록에서 이어 갑니다. 실패하면 원인과 이미 처리된 외부 작업을 확인한 후 재시도합니다. Foreman 컨테이너는 `none`을 선택해도 `bridge`를 사용합니다.

## 상세 안내서

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[공장 안내서](README.md) · [프로젝트 홈](../README_ko.md)
