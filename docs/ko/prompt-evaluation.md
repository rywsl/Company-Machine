[简体中文](../zh-CN/prompt-evaluation.md) · [English](../en/prompt-evaluation.md) · [日本語](../ja/prompt-evaluation.md) · **한국어** · [Français](../fr/prompt-evaluation.md) · [Deutsch](../de/prompt-evaluation.md) · [Español](../es/prompt-evaluation.md) · [Português (BR)](../pt-BR/prompt-evaluation.md) · [Русский](../ru/prompt-evaluation.md)

# 프롬프트 평가

## 오프라인 확인

프로젝트 루트에서 실행하세요. 다음 명령은 모델을 호출하지 않습니다.

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

9개 언어의 입력을 비교하고 변수, 역할, 허용된 작업, 중지 조건을 확인합니다. 한국어만 보려면 `--all-locales` 대신 `--locale ko-KR`을 사용하세요. 화면 언어와 프롬프트 언어는 독립적이며 변경 사항은 다음 턴부터 적용됩니다.

`prompts/manifest.yaml`의 `locales.native`에 등록된 템플릿은 9개 언어의 변수와 참조가 일치해야 합니다. 공통 기술 규약과 번역이 없는 테스트 입력은 영어를 사용합니다. 원본 YAML을 수정하고 파일을 추가하거나 이동한 뒤 `bun run prompt:index`로 색인과 스킬을 재생성하세요.

## 검증 범위

예제에서는 재시도 한도를 소진한 Operator가 체크포인트와 재개 시각을 Foreman에 전달하는지 확인합니다. 역할 필터를 적용해도 협업 시나리오에는 두 역할이 모두 포함됩니다. L4 프로그램 검증에는 지정된 이미지와 Docker 또는 Podman이 필요합니다.

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

실제 모델 평가에는 명시적인 `--live`가 필요하며 비용이 발생할 수 있습니다. 예산, 전송 내용, ACP 모델 및 권한을 확인하세요. 신뢰하는 비밀 관리자를 통해 프로세스에 자격 증명을 전달하고 저장소에는 남기지 마세요. 사서함은 모의 환경이지만 Harness는 호스트에서 동작합니다.

`output/prompt-evals/` 아래 실행별 `summary.json`을 먼저 확인합니다. `pass`는 지정 조건 통과, `fail`은 동작 불일치, `unavailable`은 환경 또는 증거 부족입니다. 오프라인 통과만으로 실제 모델 동작을 확인할 수 없습니다.

[가이드](README.md) · [ACP](runtime.md) · [English](../en/prompt-evaluation.md) · [简体中文](../zh-CN/prompt-evaluation.md)
