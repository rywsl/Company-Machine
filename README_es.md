[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · **Español** · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

Convierte un proyecto en un proceso repetible. Describe el objetivo a Foreman y revisa el plan. Un Operator procesa las entradas con las herramientas de una Machine. Comprueba los archivos y su procedencia antes de entregarlos.

## Primera ejecución

En Windows, macOS o Linux, ejecuta este comando con Bun 1.5.0 desde la raíz del repositorio. Si falta la aplicación web precompilada, MAO instala las dependencias de compilación y la genera. El controlador solo se necesita al iniciar el navegador integrado.

```bash
bun start
```

Mantén el servidor en marcha y abre la [aplicación web](http://127.0.0.1:3000/). Los datos locales se guardan por defecto en `.factory`.

Si MAO se abre en chino simplificado, elige **MAO → 设置 → 界面语言 → Español**. Para usar español en los próximos turnos de Foreman y Operator, selecciona también **Idioma de las instrucciones → Español**.

Las instalaciones nuevas se ejecutan en local, sin contenedores. Usa solo proyectos de confianza, ya que se ejecutan con los permisos de tu cuenta. Para usar contenedores, elige Podman o Kiri en los ajustes.

Configura el Harness y el modelo de Foreman. MAO reutiliza Codex CLI o Claude Code si ya están instalados y descarga el adaptador ACP si hace falta. Inicia sesión en la CLI con la misma cuenta del sistema. El uso del modelo puede generar costes.

[Primera ejecución](docs/es/getting-started.md) · [Guía de la fábrica](docs/es/README.md) · [Operación y recuperación](docs/es/runtime.md)

[AGPL-3.0-only](LICENSE) · [Licencia y patentes](docs/legal/README.md) · [Publicaciones técnicas](docs/inventions/README.md) · [Cómo contribuir](docs/CONTRIBUTING.md)
