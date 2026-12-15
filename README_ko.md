[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · **한국어** · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

프로젝트를 반복 실행할 수 있는 작업 흐름으로 만듭니다. Foreman에게 목표를 설명하고 계획을 검토합니다. Operator는 Machine 도구로 입력을 처리합니다. 전달 전에 결과물과 출처를 확인할 수 있습니다.

## 첫 실행

저장소 루트에서 Bun 1.4.5로 다음 명령을 실행합니다.

```bash
bun install
bun run build:web
bun run backend:dev
```

서버를 실행한 상태로 [웹 앱](http://127.0.0.1:3000/)을 엽니다. 로컬 데이터의 기본 경로는 `.factory`입니다.

실행 전에 Foreman의 Harness와 모델을 설정합니다. 컨테이너 작업에는 Podman 또는 Kiri가 필요합니다. 모델 사용료가 발생할 수 있습니다.

[첫 실행](docs/ko/getting-started.md) · [공장 안내서](docs/ko/README.md) · [운영과 복구](docs/ko/runtime.md)
