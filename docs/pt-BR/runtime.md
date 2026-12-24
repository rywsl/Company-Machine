# Operação e recuperação

Em “运行模式”, nas configurações, escolha “本机” para execução local, “容器 · Podman” ou “容器 · Kiri” e salve. Os processos locais têm as mesmas permissões de acesso a arquivos e à rede que a sua conta. Execute apenas código confiável.

Sem um endpoint personalizado, o MAO pode usar a sessão local do Codex CLI ou do Claude Code. Se faltar o adaptador ACP, o MAO o baixa com as dependências necessárias no primeiro uso.

Ao iniciar o navegador integrado pela primeira vez, o MAO reutiliza a versão de `rebrowser-puppeteer-core` definida pelo projeto, se estiver disponível. Caso contrário, instala essa versão com o Bun. O MAO detecta a versão instalada do Chrome ou Chromium e usa perfis próprios. Se não encontrar o navegador, baixa o Chrome for Testing sob demanda nas plataformas compatíveis. No Linux, o sistema precisa fornecer as bibliotecas necessárias e permitir o uso da sandbox do navegador.

Defina `MAO_BROWSER_DRIVER=cloakbrowser` para selecionar uma instalação externa do CloakBrowser indicada por `MAO_CLOAKBROWSER_ROOT`. O operador precisa fornecer o pacote, o binário e uma licença válida. `MAO_CHROME_CDP_URL` pode conectar ao Chrome em `http://127.0.0.1:<port>` se ele tiver sido iniciado com depuração remota e um diretório de dados próprio. O CDP aceita somente `127.0.0.1`, permite uma conta de navegador integrado por instância do MAO e desconecta sem fechar o Chrome. CloakBrowser e CDP não podem ser usados ao mesmo tempo.

`/healthz` indica o estado do serviço. `/readyz` verifica o banco de dados e o ambiente de execução selecionado. Retome uma sessão pausada no registro original. Antes de tentar novamente, confira a causa da falha e os efeitos externos. O contêiner do Foreman usa `bridge` mesmo com `none` selecionado.

## Guias detalhados

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[Guia da fábrica](README.md) · [Página do projeto](../README_pt-BR.md)
