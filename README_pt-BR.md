[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · **Português (BR)** · [Русский](README_ru.md)

# Machine Agent Org

Transforme um projeto em um fluxo de trabalho repetível. Descreva o objetivo ao Foreman e revise o plano. Um Operator processa as entradas com as ferramentas de uma Machine. Confira os arquivos e a origem dos dados antes da entrega.

## Primeira execução

Na raiz do repositório, execute os comandos a seguir com o Bun 1.4.5.

```bash
bun install
bun run build:web
bun run backend:dev
```

Mantenha o servidor em execução e abra o [aplicativo web](http://127.0.0.1:3000/). Os dados locais ficam em `.factory` por padrão.

Configure o Harness e o modelo do Foreman. Prepare o Podman ou o Kiri para as tarefas em contêineres. O uso do modelo pode gerar cobranças.

[Primeira execução](docs/pt-BR/getting-started.md) · [Guia da fábrica](docs/pt-BR/README.md) · [Operação e recuperação](docs/pt-BR/runtime.md)
