[简体中文](../zh-CN/prompt-evaluation.md) · [English](../en/prompt-evaluation.md) · [日本語](../ja/prompt-evaluation.md) · [한국어](../ko/prompt-evaluation.md) · [Français](../fr/prompt-evaluation.md) · [Deutsch](../de/prompt-evaluation.md) · **Español** · [Português (BR)](../pt-BR/prompt-evaluation.md) · [Русский](../ru/prompt-evaluation.md)

# Evaluar las instrucciones

## Verificación sin conexión

Ejecuta estos comandos desde la raíz del proyecto. No necesitan credenciales ni realizan llamadas a modelos.

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

Compara las entradas de los nueve idiomas, las variables, las funciones de cada rol, las acciones autorizadas y las condiciones de parada. Para probar solo español, sustituye `--all-locales` por `--locale es-ES`. El idioma de las instrucciones es independiente de la interfaz y se aplica a los turnos siguientes.

Todas las plantillas, incluidas las instrucciones de los roles, las habilidades y los contratos técnicos, requieren textos en los nueve idiomas con las mismas variables y referencias. Si falta una traducción, la validación falla. Si un escenario carece de ejemplo en el idioma seleccionado, el evaluador prueba las instrucciones de ese idioma con el ejemplo en inglés. Edita el YAML de origen. Si añades o mueves archivos, regenera el índice y las habilidades con `bun run prompt:index`.

## Interpretación de resultados

El ejemplo comprueba si el Operator que agotó los reintentos entrega al Foreman el punto de control y el tiempo de espera. Los filtros por rol conservan los escenarios colaborativos completos. Las verificaciones de programas L4 requieren Docker o Podman y la imagen indicada.

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

Las pruebas con modelos reales requieren `--live` de forma explícita y pueden tener coste. Revisa antes el presupuesto, los datos enviados, el modelo ACP y los permisos. Entrega las credenciales al proceso mediante un gestor de secretos sin guardarlas en el repositorio. El Harness se ejecuta en el equipo con un buzón simulado.

Abre `summary.json` en el directorio de la ejecución bajo `output/prompt-evals/`. `pass` confirma las condiciones comprobadas, `fail` indica una desviación y `unavailable` indica falta de pruebas o de un entorno válido. Una simulación correcta no demuestra el comportamiento real del modelo.

[Guías](README.md) · [ACP](runtime.md) · [English](../en/prompt-evaluation.md) · [简体中文](../zh-CN/prompt-evaluation.md)
