# Web-Machine-Gateway bereitstellen

[Anleitungen](README.md) · [Verwaltungszugriff und Anmeldung](runtime.md) · [Gateway-Implementierung](../../backend/src/machine-web-gateway.ts)

## Anwendung veröffentlichen

Öffnen Sie **Einstellungen → Laufzeitumgebung → Gateway für Machine-Apps**. Das Bun-Gateway empfängt und leitet Anfragen auf dem MAO-Host weiter. Neu gestartete Web Machines nutzen die gespeicherte Laufzeitumgebung. Laufende Anwendungen bleiben in ihrer bisherigen Umgebung.

1. Binden Sie den HTTP-Dienst im Container an `0.0.0.0` und setzen Sie `internalPort` in `machine.web.json`.
2. Mit **Portzuordnung** erhält die Anwendung einen eigenen Port mit Zugriff über `/`. Unter **Pfadzuordnung** legen Sie einen gemeinsamen Port fest und binden einen Pfad wie `/orders` am Verwaltungsport, am gemeinsamen Port oder an beiden ein. Beide Zuordnungen können gleichzeitig bestehen. Die Ansichten zeigen jeweils die passenden Adressen.
3. Reichen Sie die Änderungen zur Genehmigung durch Foreman oder einen Administrator ein. Eine veröffentlichte Anwendung wechselt, sobald die neue Konfiguration bereit ist. Foreman kann in einem Ausführungsdurchlauf `machine.dev.request` und `machine.dev.decide` verwenden. Für Änderungen am gemeinsamen Port mit `machine.gateway.settings.configure` ist ein fabrikweiter Durchlauf erforderlich. Prüfen Sie die aktiven Adressen und den Status mit `machine.gateway.settings.get`.

Für Verwaltungsport 3000, gemeinsamen Port 8080 und eigenen Port 9101 gelten lokal folgende Adressen.

~~~text
http://127.0.0.1:3000/orders/
http://127.0.0.1:8080/orders/
http://127.0.0.1:9101/
~~~

## Browser und API

Jede Machine erhält einen eigenen Browser-Ursprung wie `http://m-<digest>.localhost:3000`. Skripte, Stylesheets und APIs können ab `/` referenziert werden. Bei Unterseiten am Verwaltungsport oder gemeinsamen Port bleibt der öffentliche Pfad im Browser sichtbar. Die Anwendung erhält den Pfad ohne Präfix sowie die Abfrageparameter. Der eigene Port leitet den Browser direkt zum isolierten Ursprung um.

Direkte API-Aufrufe über zugeordnete Pfade übermitteln `X-Forwarded-Prefix`, `X-Forwarded-Host` und `X-Forwarded-Proto`. Verwaltungs- und gemeinsame Pfade zeigen nur sichere Inhaltstypen direkt an und liefern andere als Anhänge aus. Ausführbare Seiten und Anwendungscookies nutzen den isolierten Ursprung. Das Gateway unterstützt HTTP-Streaming für Anfragen und Antworten, SSE und WebSocket.

- **Verwaltung durch die Machine.** Senden Sie das von der Machine ausgestellte Token auf Verwaltungs- und gemeinsamen Pfaden als `X-Machine-Authorization: Bearer <token>`. Das Gateway übergibt es als `Authorization`. Am isolierten Ursprung funktionieren `Authorization` und Cookies wie gewohnt.
- **Plattformtoken.** Erzeugen Sie das Besuchertoken in den Einstellungen. Der Browser fragt beim ersten Zugriff danach. API-Clients senden `Authorization: Bearer <token>` oder `X-Machine-Token`. Beim Wechsel werden das alte Token und seine Sitzungen sofort ungültig.

## Nginx im Produktivbetrieb

Aktivieren Sie vor der Freigabe des Proxys die Verwaltungsanmeldung. Binden Sie Bun an die Loopback-Adresse. Trennen Sie die Hostnamen für Verwaltung, gemeinsamen Zugang und einzelne Machines. Verwenden Sie für die Wildcard-Domain der Apps eine separate Website mit DNS und TLS. Bei gegenseitig nicht vertrauenswürdigen Apps begrenzt eine Domain mit Public-Suffix-Isolierung den gemeinsamen Zugriff auf Domain-Cookies und Speicher.

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

Fügen Sie die Konfiguration in den Nginx-Block `http` ein. Passen Sie Domains, Listen-Adressen sowie Zertifikats- und Schlüsselpfade an. Beide Server leiten an den Bun-Verwaltungsport weiter. Behalten Sie `Host` für die Zuordnung genehmigter Routen bei. Für einen eigenen Port übernehmen Sie Domain, TLS und Proxy-Einstellungen des App-Servers. Leiten Sie vom genehmigten Port der öffentlichen IP an denselben Port der Loopback-Adresse weiter.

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

Prüfen Sie die Konfiguration vor dem Neuladen von Nginx mit `nginx -t`. Den gemeinsamen Port aktivieren, ändern oder deaktivieren Sie in den Einstellungen. Bei Konflikten bleibt der bisherige Listener aktiv. Das Deaktivieren beendet gemeinsame Pfade und ausschließlich davon abhängige Ursprünge. Über den Verwaltungsport eingebundene Ursprünge bleiben erreichbar.

Ist der gespeicherte Port beim Start belegt, zeigen die Einstellungen den betreffenden Port und die Ursache. Das Gateway versucht es in Abständen von höchstens 60 Sekunden erneut. Genehmigte Pfade liefern bis zur Wiederherstellung der Anwendung HTTP 503.
