[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · **Español** · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

Convierte un proyecto en un proceso repetible. Describe el objetivo a Foreman y revisa el plan. Un Operator procesa las entradas con las herramientas de una Machine. Comprueba los archivos y su procedencia antes de entregarlos.

## Primera ejecución

Desde la raíz del repositorio ejecuta estos comandos con Bun 1.4.5.

```bash
bun install
bun run build:web
bun run backend:dev
```

Mantén el servidor en marcha y abre la [aplicación web](http://127.0.0.1:3000/). Los datos locales se guardan por defecto en `.factory`.

Configura el Harness y el modelo de Foreman. Prepara Podman o Kiri para tareas en contenedores. El uso del modelo puede generar costes.

[Primera ejecución](docs/es/getting-started.md) · [Guía de la fábrica](docs/es/README.md) · [Operación y recuperación](docs/es/runtime.md)
