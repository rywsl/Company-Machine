[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · **한국어** · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

프로젝트를 반복 실행할 수 있는 작업 흐름으로 만듭니다. Foreman에게 목표를 설명하고 계획을 검토합니다. Operator는 Machine 도구로 입력을 처리합니다. 전달 전에 결과물과 출처를 확인할 수 있습니다.

## 첫 실행

Windows, macOS 또는 Linux에서 Bun 1.4.5를 설치한 뒤 저장소 루트에서 다음 명령을 실행합니다. 미리 빌드된 웹 앱이 없을 때만 MAO가 빌드에 필요한 패키지를 설치하고 웹 앱을 빌드합니다. 브라우저 드라이버는 내장 브라우저를 실행할 때만 필요합니다.

```bash
bun start
```

서버를 실행한 상태로 [웹 앱](http://127.0.0.1:3000/)을 엽니다. 로컬 데이터의 기본 경로는 `.factory`입니다.

처음에 중국어 간체로 표시되면 **MAO → 设置 → 界面语言 → 한국어** 를 선택하세요. 이후 Foreman과 Operator의 작업에도 한국어를 사용하려면 **프롬프트 언어 → 한국어** 도 선택하세요.

새로 설치하면 기본적으로 컨테이너 없이 현재 사용자 계정의 권한으로 실행됩니다. 신뢰하는 프로젝트만 실행하세요. 컨테이너가 필요하면 설정에서 Podman 또는 Kiri를 선택합니다.

Foreman의 Harness와 모델을 설정합니다. MAO는 이미 설치된 Codex CLI 또는 Claude Code를 사용하고 필요한 경우 ACP 어댑터를 다운로드합니다. MAO를 실행하는 것과 같은 OS 계정으로 해당 CLI에 로그인하세요. 모델 사용료가 발생할 수 있습니다.

[첫 실행](docs/ko/getting-started.md) · [공장 안내서](docs/ko/README.md) · [운영과 복구](docs/ko/runtime.md)

[AGPL-3.0-only](LICENSE) · [라이선스 및 특허](docs/legal/README.md) · [기술 공개 자료](docs/inventions/README.md) · [기여 방법](docs/CONTRIBUTING.md)
