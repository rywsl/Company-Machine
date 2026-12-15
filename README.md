**English** · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

Turn a project into a repeatable workflow. Describe the result to **Foreman**, review the proposed steps and run a production unit. **Operators** use **Machines** to process inputs. Inspect the files, their origins and the delivery record before passing the result downstream.

## Open the local factory

From the repository root, use Bun (the [manifest](package.json) pins 1.4.5).

```bash
bun install
bun run build:web
bun run backend:dev
```

Leave the server running and open [the Web App](http://127.0.0.1:3000/). The default factory lives in `.factory`. The first page can open before a container runtime or Harness is ready. For real work, configure a supported Harness and prepare Podman or Kiri for container tasks. Provider usage may incur charges.

1. [Complete a first run](docs/en/getting-started.md) from an empty factory, or [import an orchestration archive](docs/en/business-archives.md).
2. [Review the workflow](docs/en/concepts.md) and [operate the runtime](docs/en/runtime.md), including credentials, networking and recovery.
3. [Use the CLI](docs/en/cli.md) and [verify changes](docs/en/development.md).

[All guides](docs/en/README.md) · [Architecture](docs/architecture.md) · [Deployment](deploy/README.md) · [Specifications](spec/README.md)
