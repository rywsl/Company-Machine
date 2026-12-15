# 운영과 복구

`/healthz`로 서비스 상태를, `/readyz`로 데이터베이스와 컨테이너 환경을 확인합니다. 일시 정지된 세션은 원래 기록에서 이어 갑니다. 실패하면 원인과 이미 처리된 외부 작업을 확인한 후 재시도합니다. Foreman 컨테이너는 `none`을 선택해도 `bridge`를 사용합니다.

## 상세 안내서

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[공장 안내서](README.md) · [프로젝트 홈](../../README_ko.md)
