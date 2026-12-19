[简体中文](../zh-CN/prompt-evaluation.md) · [English](../en/prompt-evaluation.md) · [日本語](../ja/prompt-evaluation.md) · [한국어](../ko/prompt-evaluation.md) · [Français](../fr/prompt-evaluation.md) · [Deutsch](../de/prompt-evaluation.md) · [Español](../es/prompt-evaluation.md) · **Português (BR)** · [Русский](../ru/prompt-evaluation.md)

# Avaliar prompts

## Verificação offline

Execute estes comandos na raiz do projeto. Eles dispensam credenciais e não fazem chamadas a modelos.

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

Compare as entradas dos nove idiomas, as variáveis, as funções, as ações autorizadas e as condições de parada. Para testar apenas o português, substitua `--all-locales` por `--locale pt-BR`. O idioma dos prompts é independente da interface e vale para os próximos turnos.

Todos os modelos, incluindo instruções de funções, habilidades integradas e contratos técnicos, exigem textos nos nove idiomas com as mesmas variáveis e referências. Uma tradução ausente impede a validação. Se o cenário não tiver um exemplo no idioma selecionado, o avaliador testa as instruções nesse idioma com o exemplo em inglês. Edite os arquivos YAML de origem. Depois de adicionar ou mover arquivos, regenere o índice e as habilidades com `bun run prompt:index`.

## Interpretação dos resultados

O cenário verifica se o Operator, após esgotar as tentativas, informa ao Foreman o ponto de retomada e o tempo de espera. Um filtro por função mantém todos os participantes de um cenário colaborativo. A verificação de programas L4 exige Docker ou Podman e a imagem especificada.

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

O teste com modelos reais exige `--live` explícito e pode gerar custos. Confira o orçamento, os dados enviados, o modelo ACP e as permissões. Forneça credenciais ao processo com um gerenciador de segredos e mantenha as chaves fora do repositório. O Harness roda no host com uma caixa de entrada simulada.

Consulte primeiro `summary.json` na pasta da execução em `output/prompt-evals/`. `pass` confirma as verificações previstas, `fail` indica divergência e `unavailable` aponta falta de evidência ou ambiente inadequado. Um teste offline bem-sucedido não comprova o comportamento do modelo real.

[Guias](README.md) · [ACP](runtime.md) · [English](../en/prompt-evaluation.md) · [简体中文](../zh-CN/prompt-evaluation.md)
