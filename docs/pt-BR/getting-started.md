# Primeira execução

No Windows, macOS ou Linux, execute este comando com o Bun 1.4.5 na raiz do repositório. Na primeira inicialização, o MAO baixa as dependências ausentes e compila o aplicativo web se necessário.

```bash
bun start
```

Mantenha o servidor em execução e abra o [aplicativo web](http://127.0.0.1:3000/). Os dados locais ficam em `.factory` por padrão.

Por padrão, instalações novas executam as tarefas localmente, sem contêineres, com as permissões da sua conta. Execute apenas projetos confiáveis. Para usar contêineres, selecione o Podman ou o Kiri nas configurações. [Operação e recuperação](runtime.md)

1. Configure o Harness e o modelo do Foreman. O MAO reutiliza o Codex CLI ou o Claude Code já instalado e baixa o adaptador ACP quando necessário. Faça login na CLI com a mesma conta do sistema. O uso do modelo pode gerar cobranças.
2. Abra a conversa com o Foreman. Se for trabalhar em uma unidade de produção existente, abra essa unidade primeiro. Descreva os dados de entrada e o resultado esperado. Você também pode incluir o link do repositório.
3. O Foreman só exibe o cartão “上传本地项目” quando precisa de um projeto local. Selecione uma pasta ou arquivos e clique em “上传并继续”. O Foreman retoma o trabalho na mesma conversa. No modo de planejamento, a configuração só começa depois que você aprova o plano. Insira as chaves nas solicitações de recursos.
4. Teste apenas a unidade atual no modo de depuração com uma amostra pequena. Confira os detalhes da execução, os arquivos e a origem dos dados antes de acionar as unidades seguintes. Verifique também os registros de entrega.

## Guias detalhados

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Guia da fábrica](README.md) · [Página do projeto](../../README_pt-BR.md)
