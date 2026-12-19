# 명령어

한국어를 사용하려면 환경 변수 `MAO_LOCALE=ko-KR`을 설정하고 `bun run factory status --help`를 실행하세요. 시작 메시지, 도움말과 주요 인수 오류에는 `MAO_LOCALE`, `LC_ALL`, `LC_MESSAGES`, `LANG` 중 비어 있지 않은 첫 번째 값을 사용합니다. 설정이 없거나 지원하지 않는 언어이면 영어로 표시됩니다. 명령어, JSON 필드, 진단 원문과 종료 코드는 바뀌지 않습니다.

`bun start`로 MAO를 시작합니다. 새로 설치할 때 `MAO_CONTAINER_RUNTIME`을 `local`(기본값), `podman` 또는 `kiri`로 설정할 수 있습니다. `runtime doctor`로 선택한 실행 환경을 확인합니다. `--image`는 컨테이너 전용입니다.

브라우저 실행 파일 경로는 `MAO_CHROME_EXECUTABLE`로 지정합니다. 주 버전을 고정할 때만 `MAO_CHROME_MAJOR`를 설정하세요.

같은 작업 디렉터리와 `FACTORY_ROOT`를 사용합니다. 아래 명령으로 로컬 공장 상태와 옵션을 확인합니다.

```bash
bun run factory status
bun run factory runtime doctor
bun run factory --help
bun run factory storage --help
```

## 상세 안내서

[English](../en/cli.md) · [简体中文](../zh-CN/cli.md)

[공장 안내서](README.md) · [프로젝트 홈](../../README_ko.md)
