# Arquivar os dados de um negócio

[Guias](README.md) · [Arquivos de orquestração](business-archives.md) · [Implementação](../../backend/src/external-archive.ts)

## Declarar recursos da linha de produção

Liste os recursos de cada linha em `business-resources.json` na raiz do Registry. A exportação lê a versão fixada do arquivo e verifica o SHA-256. Você também pode declarar `businessResources` (`metadata`) nos metadados do sistema de negócio. Se usar os dois locais, mantenha as declarações idênticas.

~~~json
{
  "format": "mao.business-resource-registry/1",
  "lines": {
    "hotspot-video@1": [
      {"id": "operations", "adapter": "postgresql", "required": true},
      {"id": "knowledge", "adapter": "wikibase", "required": true, "dependsOn": ["operations"]}
    ]
  }
}
~~~

## Vincular origem e destino

Nos hosts do serviço e da CLI, aponte `MAO_BUSINESS_RESOURCE_CONFIG` para o arquivo JSON fornecido pelo administrador. Em `bindings`, use primeiro o ID do sistema de origem e depois o ID do recurso. Ajuste os nomes das variáveis de ambiente à instalação.

~~~json
{
  "format": "mao.business-resource-config/1",
  "bindings": {
    "source-system-id": {
      "operations": {
        "adapter": "postgresql",
        "source": {
          "dsnEnv": "OPERATIONS_SOURCE_DSN",
          "schema": "production",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a", "redact": ["notes"]}
          ],
          "sequences": ["topics_id_seq"]
        },
        "target": {
          "dsnEnv": "OPERATIONS_TARGET_DSN",
          "schema": "restored_video",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a"}
          ],
          "sequences": ["topics_id_seq"]
        }
      },
      "knowledge": {
        "adapter": "wikibase",
        "source": {"apiUrl": "https://old-wiki.example/w/api.php", "entities": ["P1", "Q1", "Q2"]},
        "target": {
          "apiUrl": "https://new-wiki.example/w/api.php",
          "entities": ["P1", "Q1", "Q2"],
          "userEnv": "RESTORE_WIKI_BOT",
          "passwordEnv": "RESTORE_WIKI_BOT_PASSWORD"
        }
      }
    }
  },
  "barriers": {
    "source-system-id": {
      "acquire": ["/srv/hotspot/ops/pause-and-drain", "video-a"],
      "release": ["/srv/hotspot/ops/resume", "video-a"]
    }
  }
}
~~~

## Obter uma cópia consistente

Ao arquivar vários recursos externos, configure uma barreira de gravação no host. Antes de retornar com sucesso, `acquire` deve suspender as gravações da aplicação, do banco e da Wiki e aguardar o fim das operações em andamento. Inclua coleta e publicação. `release` retoma as gravações. O host fornece os comandos e os argumentos. O arquivo importado traz somente dados. Sem a barreira, os vários recursos externos ficam com vínculo pendente e a geração do arquivo completo com recursos obrigatórios falha.

### PostgreSQL

- O modo padrão `rows` usa uma transação somente leitura com leitura repetível. Crie tabelas vazias no destino com o comando de inicialização do esquema da aplicação. Liste em `tables` as tabelas pai antes das filhas conforme as chaves estrangeiras. Use uma chave primária ou uma chave única sem valores nulos em `identity`. Defina `scopeColumn` e `scopeValue` em cada tabela compartilhada. Tabelas exclusivas podem omitir esses campos. O PostgreSQL exporta os valores em formato de texto. A restauração confere tipos, contagens de linhas e resumos do conteúdo. Em `redact` no pacote de compartilhamento da CLI, liste somente colunas de texto substituíveis. A chave primária e as colunas de escopo são protegidas.
- Para um banco dedicado, use `native-database`. Para um esquema dedicado, use `native-schema`. O arquivo completo utiliza `pg_dump`. É possível definir listas de argumentos em `dumpCommand` (`argv`) na origem e `restoreCommand` no destino. O DSN de destino deve apontar para um banco vazio. Em `native-schema`, use o mesmo nome de esquema nos dois lados. O `pg_restore` cria o esquema e as tabelas. O dump contém definições executáveis. Para validar o HMAC automaticamente, configure a mesma chave de pelo menos 32 bytes codificada em Base64 em `signingKeyEnv` nos dois lados. Em uma única importação, `trustedDumpDigest` aceita um resumo obtido por um canal confiável.
- Na inspeção de credenciais conhecidas, a interface web processa os campos de texto e as strings JSON em dados `COPY` de um dump TAR do PostgreSQL obtido em modo somente leitura. Os demais dados e a estrutura são preservados. A exportação falha se houver credenciais em definições SQL, metadados do catálogo, objetos binários grandes ou valores hexadecimais de `bytea`. Remova-as desses locais e exporte novamente. A importação verifica o original e os vínculos antes de inserir os valores do comprador na cópia temporária usada pelo `pg_restore`. Se faltarem credenciais, o vínculo fica pendente e nenhum marcador é restaurado como dado real.

### Arquivos e Wikibase

Os arquivos registrados no CAS do negócio acompanham a exportação. Para arquivos externos referenciados pelo banco, adicione um recurso `files` ao `dependsOn` do banco. Na origem, informe `key`, `path` absoluto e o sinalizador opcional `text`. No destino, informe um `directory` exclusivo e as mesmas chaves em `files`. O adaptador verifica os resumos dos bytes e publica o diretório em uma operação atômica. O Harness do negócio pode revisar e mascarar arquivos de texto. Arquivos binários podem ser migrados no pacote completo.

O Wikibase usa a API de revisões do MediaWiki. Inclua as dependências locais Q/P das relações e ajuste `itemPrefix`, `itemNamespace`, `propertyPrefix` e `propertyNamespace`. Na Wiki de destino dedicada, ative `allowEntityImport` e conceda à conta de arquivamento as permissões de edição e `importupload`. A restauração XML preserva títulos, conteúdo histórico e datas originais. A identidade de arquivamento fica registrada como importador e o MediaWiki adiciona uma revisão ao log de importação. Inclua os uploads locais em `media` para levar os bytes no pacote completo. A conta de destino precisa de `upload`. Reconstrua a pesquisa na Wiki de destino.

## Validar e exportar novamente

O pacote de compartilhamento padrão da CLI submete o conteúdo estruturado à revisão do Harness configurado. O arquivo de orquestração web dispensa essa revisão. A restauração só termina após a verificação. Para um recurso omitido, prepare os dados no destino, use `adoptExisting: true` no `target` confiável e refaça o vínculo. O adaptador verifica acesso e escopo. A validação fica pendente até que todos os recursos obrigatórios estejam disponíveis. Se faltar um item `platform/`, exporte novamente de uma fábrica com esse estado e importe o novo arquivo. A revinculação só abrange recursos externos.

Uma nova exportação prioriza `source` no novo ID local do negócio. Após verificar o resumo da configuração, a plataforma pode reutilizar o `target` validado anteriormente para ler os dados atuais do comprador. Se a configuração mudar, registre o `source` atual no novo ID. Use esse ID também para a barreira de gravação. Para compartilhar novamente com `files`, liste em `textFiles` do destino as chaves de arquivos que podem ser revisados.

Somente o host registra módulos locais confiáveis por caminho absoluto em `adapterModules`. Exporte por padrão um `ExternalResourceAdapter` com `version`, `capture`, `restore` e, opcionalmente, `verifyBinding`. Use `captureBinding` para converter configurações de destino diferentes. Grave no diretório temporário fornecido e chame `review` para todo o conteúdo a compartilhar antes de retornar a lista. Verifique e publique em um recurso isolado. Use `restoreKey` para repetir a mesma instalação com segurança.

## Usar PostgreSQL em uma Machine

Após aprovação do Foreman, somente a Machine autorizada recebe `DATABASE_URL`. A plataforma verifica login e banco pela porta de loopback privada da instância. Use o driver padrão para tabelas e transações. Para uma Machine Bun executada por chamada, declare `usesPostgres: true` em `business.machine.publish`. A autorização da mesma Machine é conferida durante a execução. Se a chamada for interrompida antes do resultado, o MAO mantém o ID da solicitação e retorna `AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN`. Consulte a chave de negócio no SQL para saber se a transação foi confirmada.

- **Alocação automática.** Use `postgres: { mode: "managed", resourceId: "orders" }`. Em `MAO_MACHINE_POSTGRES_ADMIN_DSN`, informe um servidor dedicado e uma conta que possa criar logins e bancos e atribuir proprietários. Em `MAO_MACHINE_POSTGRES_KEY`, configure uma chave aleatória fixa por fábrica com pelo menos 32 bytes em Base64. Ela determina nomes dos bancos, usuários e senhas. Faça backup da chave e do servidor. Se um recurso existente desaparecer, o vínculo fica indisponível para evitar uma inicialização com banco vazio. O padrão é `sslmode=verify-full` e há suporte a `require` e `disable`.
- **Vínculo prévio.** Use `postgres: { mode: "binding", resourceId: "orders" }`. Em `bindings` para `orders`, mantenha `source` e `target` e acrescente `runtime: { "dsnEnv": "ORDERS_MACHINE_DSN" }`. Na primeira migração, adicione `targetRuntime: { "dsnEnv": "ORDERS_TARGET_MACHINE_DSN" }`. A conta separada de execução deve ter apenas os privilégios necessários para criar e usar tabelas. Após a restauração, preserve o ID do recurso e renove a autorização local no destino.

Bancos gerenciados migram por inteiro em dumps nativos no arquivo completo. A web inclui os recursos configurados dos negócios selecionados. A CLI permite escolher o escopo. O MAO pausa apenas os bancos participantes, recusa novas conexões, fecha sessões ociosas e aguarda a confirmação ou reversão das transações. Com Wikibase, outros processos de gravação ou vários hosts, use a barreira no mesmo intervalo. Sessões e transações em andamento não migram.

Os dois lados usam a mesma `MAO_MACHINE_POSTGRES_ARCHIVE_KEY` confiável para verificar assinaturas e mantêm chaves de alocação separadas. Instale `pg_dump` e `pg_restore` ou configure listas de argumentos JSON em `MAO_MACHINE_POSTGRES_DUMP_COMMAND` e `MAO_MACHINE_POSTGRES_RESTORE_COMMAND`. O destino verifica o arquivo antes de alocar um banco exclusivo. A execução só começa após restauração e verificação. Em caso de falha, o MAO remove bancos e funções recém-criados ainda sem vínculo com o negócio.

Se o pacote compartilhado omitir o banco nativo, registre `adapter: "machine-postgresql"` nos IDs arquivados do negócio de origem e do recurso. Em `target`, defina `mode: "native-database"`, `adoptExisting: true` e o `dsnEnv` da conta de arquivamento. Em `targetRuntime`, informe o `dsnEnv` da conta separada de execução com privilégios mínimos. Ambas devem usar o mesmo host, porta e banco. Quando as tabelas estiverem prontas, refaça o vínculo. A Machine poderá usar o banco após a validação.
