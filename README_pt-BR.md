[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · [Deutsch](README_de.md) · [Español](README_es.md) · **Português (BR)** · [Русский](README_ru.md)

# Machine Agent Org

Transforme um projeto em um fluxo de trabalho repetível. Descreva o objetivo ao Foreman e revise o plano. Um Operator processa as entradas com as ferramentas de uma Machine. Confira os arquivos e a origem dos dados antes da entrega.

## Primeira execução

No Windows, macOS ou Linux, execute este comando com o Bun 1.4.5 na raiz do repositório. Se o aplicativo web pré-compilado estiver ausente, o MAO instala as dependências de compilação e gera o aplicativo. O driver só é necessário ao iniciar o navegador integrado.

```bash
bun start
```

Mantenha o servidor em execução e abra o [aplicativo web](http://127.0.0.1:3000/). Os dados locais ficam em `.factory` por padrão.

Se o MAO abrir em chinês simplificado, escolha **MAO → 设置 → 界面语言 → Português (BR)**. Para usar português nas próximas interações do Foreman e do Operator, selecione também **Idioma dos prompts → Português (BR)**.

Por padrão, instalações novas executam as tarefas localmente, sem contêineres, com as permissões da sua conta. Execute apenas projetos confiáveis. Para usar contêineres, selecione o Podman ou o Kiri nas configurações.

Configure o Harness e o modelo do Foreman. O MAO reutiliza o Codex CLI ou o Claude Code já instalado e baixa o adaptador ACP quando necessário. Faça login na CLI com a mesma conta do sistema. O uso do modelo pode gerar cobranças.

[Primeira execução](docs/pt-BR/getting-started.md) · [Guia da fábrica](docs/pt-BR/README.md) · [Operação e recuperação](docs/pt-BR/runtime.md)

[AGPL-3.0-only](LICENSE) · [Licença e patentes](docs/legal/README.md) · [Publicações técnicas](docs/inventions/README.md) · [Como contribuir](docs/CONTRIBUTING.md)
