# Déployer la passerelle Web Machine

[Guides](README.md) · [Accès et authentification de l’administration](runtime.md) · [Code de la passerelle](../../backend/src/machine-web-gateway.ts)

## Publier une application

Ouvrez **Paramètres → Environnement d’exécution → Passerelle des applications Machine**. Bun reçoit et transmet les requêtes sur l’hôte MAO. L’environnement enregistré s’applique aux nouveaux démarrages des Web Machine. Les applications en cours restent dans leur environnement actuel.

1. Dans le conteneur, liez le service HTTP à `0.0.0.0` et définissez `internalPort` dans `machine.web.json`.
2. Utilisez **Mappage de port** pour attribuer un port dédié donnant accès à la racine `/`. Dans **Mappage de chemin**, définissez le port partagé et montez un chemin tel que `/orders` sur le port de gestion, le port partagé ou les deux. Les deux modes peuvent coexister. Chaque vue affiche les adresses correspondantes.
3. Soumettez la demande à Foreman ou à un administrateur pour approbation. Une application publiée bascule dès que la nouvelle configuration est prête. Pendant un tour d’exécution, Foreman dispose de `machine.dev.request` et `machine.dev.decide`. Pour modifier le port partagé via `machine.gateway.settings.configure`, utilisez un tour couvrant toute l’usine. Contrôlez les adresses actives et leur état via `machine.gateway.settings.get`.

Avec le port de gestion 3000, le port partagé 8080 et le port dédié 9101, les adresses locales sont les suivantes.

~~~text
http://127.0.0.1:3000/orders/
http://127.0.0.1:8080/orders/
http://127.0.0.1:9101/
~~~

## Navigateur et API

Chaque Machine possède une origine distincte, par exemple `http://m-<digest>.localhost:3000`. Les scripts, styles et API peuvent utiliser `/` comme racine. Pour un lien profond sur le port de gestion ou le port partagé, la barre d’adresse conserve le chemin public. L’application reçoit le chemin sans préfixe et les paramètres de requête. Le port dédié redirige le navigateur vers l’origine isolée.

Les appels directs à l’API via un chemin transmettent `X-Forwarded-Prefix`, `X-Forwarded-Host` et `X-Forwarded-Proto`. Les chemins de gestion et les chemins partagés affichent uniquement les types de contenu sûrs et proposent les autres en pièces jointes. Les pages exécutables et les cookies applicatifs utilisent l’origine isolée. La passerelle prend en charge les flux de requêtes et de réponses HTTP, SSE et WebSocket.

- **Authentification gérée par la Machine.** Sur les chemins de gestion ou partagés, envoyez le jeton émis par la Machine dans `X-Machine-Authorization: Bearer <token>`. La passerelle le transmet dans `Authorization`. L’origine isolée accepte l’en-tête `Authorization` habituel et les cookies.
- **Jeton de plateforme.** Générez le jeton du visiteur dans les paramètres. Le navigateur le demande au premier accès. Les clients API envoient `Authorization: Bearer <token>` ou `X-Machine-Token`. Le remplacement du jeton invalide immédiatement l’ancien jeton et les sessions associées.

## Nginx en production

Activez l’authentification de l’administration avant d’exposer le proxy. Limitez Bun à l’interface de bouclage. Utilisez des noms d’hôte distincts pour l’administration, le point d’accès partagé et chaque Machine. Hébergez le domaine générique des applications sur un site séparé avec DNS et TLS. Si les applications ne se font pas confiance, choisissez un domaine permettant l’isolation par suffixe public afin de cloisonner les cookies de domaine et le stockage.

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

Insérez cette configuration dans le bloc `http` de Nginx. Adaptez les domaines, les adresses d’écoute et les chemins des certificats et des clés. Les deux serveurs transmettent au port de gestion de Bun. Conservez `Host` pour appliquer les routes approuvées. Pour un port dédié, reprenez le domaine, TLS et les réglages du proxy applicatif. Écoutez sur le port approuvé de l’IP publique et transmettez au même port sur l’interface de bouclage.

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

Vérifiez la configuration avec `nginx -t` avant de recharger Nginx. Activez, modifiez ou désactivez le port partagé dans les paramètres. Un conflit préserve le point d’écoute existant. Désactiver le port coupe les chemins partagés et les origines qui en dépendent exclusivement. Les origines montées sur le port de gestion restent disponibles.

Si le port enregistré est occupé au démarrage, les paramètres affichent le port en attente et la cause de l’échec. La passerelle réessaie à intervalles de 60 secondes au maximum. Les chemins approuvés renvoient HTTP 503 jusqu’au rétablissement de l’application.
