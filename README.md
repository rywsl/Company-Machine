**English** · [Simplified Chinese](docs/README_zh-CN.md) · [Japanese](docs/README_ja.md) · [Korean](docs/README_ko.md) · [French](docs/README_fr.md) · [German](docs/README_de.md) · [Spanish](docs/README_es.md) · [Brazilian Portuguese](docs/README_pt-BR.md) · [Russian](docs/README_ru.md)

# Machine Agent Org

Turn a project into a repeatable workflow. Describe the result to **Foreman**, review the proposed steps and run a production unit. **Operators** use **Machines** to process inputs. Inspect the files, their origins and the delivery record before passing the result downstream.

## Open the local factory

From the repository root, use Bun (the [manifest](package.json) pins 1.5.0).

```bash
bun start
```

Leave the server running and open [the Web App](http://127.0.0.1:3000/). The default factory lives in `.factory`. New factories run locally. Startup initializes local storage. MAO installs the browser driver on demand when you first launch the built-in browser. Use trusted projects because tasks run with your OS account permissions. Choose a Harness and sign in or supply an API key. To use containers, choose Podman or Kiri under Settings. Provider usage may incur charges.

To use the app in English, open **MAO → Settings** and set **Interface language** to **English**. To use English for future Foreman and Operator turns, also set **Prompt language** to **English**.

1. [Complete a first run](docs/en/getting-started.md) from an empty factory, or [import an orchestration archive](docs/en/business-archives.md).
2. [Review the workflow](docs/en/concepts.md) and [operate the runtime](docs/en/runtime.md), including credentials, networking and recovery.
3. [Use the CLI](docs/en/cli.md) and [verify changes](docs/en/development.md).

[All guides](docs/en/README.md) · [Architecture](docs/architecture.md) · [Deployment](deploy/README.md) · [Specifications](spec/README.md)

[AGPL-3.0-only](LICENSE) · [Licensing and patents](docs/legal/README.md) · [Technical disclosures](docs/inventions/README.md) · [Contributing](docs/CONTRIBUTING.md)
