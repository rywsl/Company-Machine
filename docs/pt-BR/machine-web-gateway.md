# Implantar o gateway de Web Machines

[Guias](README.md) · [Acesso e autenticação da administração](runtime.md) · [Código do gateway](../../backend/src/machine-web-gateway.ts)

## Publicar um aplicativo

Abra **Configurações → Ambiente de execução → Gateway de aplicativos Machine**. O gateway do Bun recebe e encaminha as solicitações no host do MAO. As Web Machines iniciadas depois da alteração usam o ambiente de execução salvo. Os aplicativos já em execução permanecem no ambiente atual.

1. Vincule o serviço HTTP do contêiner a `0.0.0.0` e configure `internalPort` em `machine.web.json`.
2. Use **Mapeamento de porta** para atribuir uma porta dedicada com acesso pela raiz `/`. Em **Mapeamento de caminho**, configure a porta compartilhada e monte um caminho como `/orders` na porta de gerenciamento, na compartilhada ou em ambas. Os dois modos podem coexistir. Cada visualização mostra os endereços correspondentes.
3. Envie a solicitação para aprovação do Foreman ou de um administrador. O aplicativo publicado muda quando a nova configuração está pronta. Em um turno de execução, o Foreman pode usar `machine.dev.request` e `machine.dev.decide`. Alterar a porta compartilhada com `machine.gateway.settings.configure` exige um turno de toda a fábrica. Confira os endereços ativos e o status com `machine.gateway.settings.get`.

Com a porta de gerenciamento 3000, a compartilhada 8080 e a dedicada 9101, os endereços locais são os seguintes.

~~~text
http://127.0.0.1:3000/orders/
http://127.0.0.1:8080/orders/
http://127.0.0.1:9101/
~~~

## Navegador e API

Cada Machine recebe uma origem de navegador isolada, como `http://m-<digest>.localhost:3000`. Scripts, estilos e APIs podem usar caminhos a partir de `/`. Links profundos de gerenciamento e compartilhados preservam o caminho público na barra de endereços. O aplicativo recebe o caminho sem o prefixo e mantém os parâmetros de consulta. A porta dedicada redireciona o navegador para a origem isolada.

Chamadas diretas à API por um caminho mapeado incluem `X-Forwarded-Prefix`, `X-Forwarded-Host` e `X-Forwarded-Proto`. Os caminhos de gerenciamento e compartilhados exibem diretamente apenas tipos de conteúdo seguros e entregam os demais como anexos. Páginas executáveis e cookies do aplicativo usam a origem isolada. O gateway oferece suporte a streaming de solicitações e respostas HTTP, SSE e WebSocket.

- **Autenticação gerenciada pela Machine.** Nos caminhos de gerenciamento e compartilhados, envie o token emitido pela Machine em `X-Machine-Authorization: Bearer <token>`. O gateway o encaminha em `Authorization`. A origem isolada aceita o cabeçalho `Authorization` normal e cookies.
- **Token da plataforma.** Gere o token do visitante nas configurações. O navegador solicita o token no primeiro acesso. Clientes de API enviam `Authorization: Bearer <token>` ou `X-Machine-Token`. A troca invalida imediatamente o token anterior e as sessões associadas.

## Nginx em produção

Ative a autenticação da administração antes de expor o proxy. Vincule o Bun à interface de loopback. Use nomes de host distintos para a administração, o acesso compartilhado e cada Machine. Mantenha o domínio curinga dos aplicativos em um site separado com DNS e TLS. Se os aplicativos não confiarem uns nos outros, use um domínio com isolamento por sufixo público para limitar o compartilhamento de cookies de domínio e armazenamento.

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

Insira a configuração abaixo no bloco `http` do Nginx. Substitua os domínios, endereços de escuta e caminhos de certificados e chaves. Os dois servidores encaminham as solicitações à porta de gerenciamento do Bun. Preserve `Host` para aplicar as rotas aprovadas. Para expor uma porta dedicada, reutilize o domínio, o TLS e as configurações do proxy de aplicativos. Escute na porta aprovada do IP público e encaminhe para a mesma porta na interface de loopback.

~~~nginx
map $http_upgrade $machine_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name work.example.com;
    ssl_certificate     /etc/nginx/tls/work.pem;
    ssl_certificate_key /etc/nginx/tls/work.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}

server {
    listen 443 ssl;
    server_name apps.example.net *.apps.example.net;
    ssl_certificate     /etc/nginx/tls/apps.pem;
    ssl_certificate_key /etc/nginx/tls/apps.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}
~~~

Execute `nginx -t` antes de recarregar o Nginx. Ative, altere ou desative a porta compartilhada nas configurações. Em caso de conflito, o listener permanece como estava. Desativar a porta interrompe os caminhos compartilhados e as origens que dependem exclusivamente deles. As origens montadas na porta de gerenciamento continuam disponíveis.

Se a porta salva estiver ocupada na inicialização, as configurações exibirão a porta pendente e a causa da falha. O gateway tenta novamente em intervalos de até 60 segundos. Os caminhos aprovados retornam HTTP 503 até a recuperação do aplicativo.
