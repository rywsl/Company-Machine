# Primeira execução

No Windows, macOS ou Linux, execute este comando com o Bun 1.4.5 na raiz do repositório. Se o aplicativo web pré-compilado estiver ausente, o MAO instala as dependências de compilação e gera o aplicativo. O driver só é necessário ao iniciar o navegador integrado.

```bash
bun start
```

Mantenha o servidor em execução e abra o [aplicativo web](http://127.0.0.1:3000/). Os dados locais ficam em `.factory` por padrão.

Se o MAO abrir em chinês simplificado, escolha **MAO → 设置 → 界面语言 → Português (BR)**. Para usar português nas próximas interações do Foreman e do Operator, selecione também **Idioma dos prompts → Português (BR)**.

O idioma da interface escolhido neste navegador tem prioridade. Se não houver uma escolha salva, o MAO usa o idioma padrão da plataforma e, na falta dele, o chinês simplificado. Quando um administrador altera o idioma, o padrão da plataforma também muda. Sem acesso às configurações da plataforma, a alteração vale apenas neste navegador.

O idioma dos prompts é uma configuração independente da plataforma. A mudança vale para as próximas interações e preserva a interação atual e o histórico. Instruções de funções, habilidades integradas e contratos técnicos estão disponíveis nos nove idiomas. O texto do usuário, os nomes das ferramentas, os campos do protocolo e o código permanecem inalterados.

Por padrão, instalações novas executam as tarefas localmente, sem contêineres, com as permissões da sua conta. Execute apenas projetos confiáveis. Para usar contêineres, selecione o Podman ou o Kiri nas configurações. [Operação e recuperação](runtime.md)

1. Na conversa, escolha **Configurar Foreman** e selecione o Harness e o modelo. O MAO reutiliza o Codex CLI ou o Claude Code já instalado e baixa o adaptador ACP quando necessário. Faça login na CLI com a mesma conta do sistema. O uso do modelo pode gerar cobranças.
2. Abra a conversa com o Foreman. Se for trabalhar em uma unidade de produção existente, abra essa unidade primeiro. Descreva os dados de entrada e o resultado esperado. Você também pode incluir o link do repositório.
3. O Foreman só exibe o cartão “Enviar projeto local” quando precisa de um projeto local. Selecione uma pasta ou arquivos e clique em “Enviar e continuar”. O Foreman retoma o trabalho na mesma conversa. No modo de planejamento, a configuração só começa depois que você aprova o plano. Insira as chaves nas solicitações de recursos.
4. Selecione **Depurar** para testar somente a unidade atual com uma amostra pequena. Confira os detalhes da execução, os arquivos e a origem dos dados antes de selecionar **Iniciar** para incluir as unidades seguintes. Verifique também os registros de entrega.

## Guias detalhados

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Guia da fábrica](README.md) · [Página do projeto](../../README_pt-BR.md)
