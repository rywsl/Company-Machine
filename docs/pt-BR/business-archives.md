[简体中文](../zh-CN/business-archives.md) · [English](../en/business-archives.md) · [日本語](../ja/business-archives.md) · [한국어](../ko/business-archives.md) · [Français](../fr/business-archives.md) · [Deutsch](../de/business-archives.md) · [Español](../es/business-archives.md) · **Português (BR)** · [Русский](../ru/business-archives.md)

# Arquivos de orquestração

## Exportar

Selecione unidades de produção na tela da fábrica para exportá-las em um ZIP. Um único processo também pode ser exportado como TAR. O arquivo da Web inclui definições portáteis, registros de negócio, anexos e dados dos recursos configurados. O mascaramento geral e a revisão pelo modelo são ignorados. O destino usa conexões próprias e começa com sessões e filas novas.

As credenciais do Vault são removidas. Valores e referências conhecidos em textos, arquivos e registros compatíveis são substituídos por marcadores. As solicitações e os identificadores aleatórios dos locais de uso são preservados. **O arquivo não é criptografado.** Dados comerciais podem conter informações sigilosas fora do Vault. Compartilhe apenas com pessoas autorizadas.

## Importar e validar

1. Envie o ZIP ou TAR no aplicativo Web de destino. O serviço confere estrutura, arquivos e somas de verificação. No envio em partes, verifica cada trecho e o SHA-256 do arquivo montado.
2. A importação pausa quando a restauração exige credenciais. Preencha o cartão apenas se confiar na origem. Depois da validação e da gravação no Vault de destino, o instalador insere os valores nos dados restaurados. O arquivo enviado não muda. Credenciais usadas somente na execução podem ser informadas depois.
3. Se houver chaves JSON duplicadas, corrija o valor no cartão reaberto. Para retomar uma importação interrompida, escolha o mesmo arquivo. Se ela expirar, envie o arquivo e informe as credenciais novamente.
4. Vincule os recursos e configure o ambiente. Abra o aceite em uma unidade de produção, informe parâmetros e materiais e inicie o teste. O painel aberto verifica o resultado com os dados iniciais. Após fechar ou recarregar, informe novamente as mesmas entradas e vinculações do Registry.

O serviço retoma as tarefas pendentes ao reiniciar ou consultar o resultado. Todos os membros do ZIP precisam passar antes da ativação do pacote e da restauração das conexões de entrada e entrega antes habilitadas. Quando um membro só contém a cópia de uma credencial de outro, um vínculo separado com o Vault permite reexportá-lo sem conceder acesso ao Operator.

Antes do aceite, o administrador pode reverter a importação. As unidades são arquivadas e ocultadas, os testes em fila ou em execução são cancelados e os conectores são desativados. Se a parada for interrompida, tente novamente. A reversão mantém os efeitos externos já produzidos e fica indisponível após o aceite.

## Limites

O Git permite substituir valores em conteúdo de arquivos e mensagens de commit. A exportação para ao encontrar credenciais conhecidas em nomes de arquivos, branches ou identidades do Git. O PostgreSQL verifica uma assinatura confiável ou um resumo fixado localmente. Machines gerenciadas exigem assinatura. Campos COPY de texto são aceitos. Antes de exportar, remova credenciais de definições SQL e objetos grandes. Para obter uma cópia consistente, bloqueie as gravações e restaure em banco vazio ou área isolada.

[Guias](README.md) · [CLI e backups](cli.md) · [Recursos de dados](business-data-resources.md)
