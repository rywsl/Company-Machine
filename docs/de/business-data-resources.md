# Geschäftsdaten archivieren

[Anleitungen](README.md) · [Orchestrierungsarchive](business-archives.md) · [Implementierung](../../backend/src/external-archive.ts)

## Ressourcen je Produktionslinie angeben

Tragen Sie die Ressourcen jeder Linie in `business-resources.json` im Registry-Stammverzeichnis ein. Der Export liest die für diesen Vorgang fixierte Registry-Datei und prüft deren SHA-256-Wert. Alternativ können Sie `businessResources` (`metadata`) in den Metadaten des Geschäftssystems angeben. Sind beide Angaben vorhanden, müssen sie übereinstimmen.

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

## Quelle und Ziel zuordnen

Setzen Sie auf den Hosts für Dienst und CLI `MAO_BUSINESS_RESOURCE_CONFIG` auf den Pfad der vom Administrator bereitgestellten JSON-Datei. In `bindings` steht zuerst die ID des Quellsystems und darunter die Ressourcen-ID. Passen Sie die Namen der Umgebungsvariablen an Ihre Installation an.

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

## Konsistente Daten sichern

Für mehrere externe Ressourcen richten Sie eine Schreibsperre auf dem Host ein. Bevor `acquire` Erfolg meldet, müssen alle beteiligten Schreibvorgänge von Anwendung, Datenbank und Wiki einschließlich Erfassung und Veröffentlichung angehalten und laufende Schreibvorgänge abgeschlossen sein. `release` hebt die Sperre auf. Befehle und Argumente stammen vom Host. Das importierte Archiv liefert nur Daten. Ohne Sperre bleiben mehrere externe Ressourcen ungebunden. Ein vollständiges Archiv mit erforderlichen Ressourcen schlägt dann fehl.

### PostgreSQL

- **Zeilen.** Im Standardmodus `rows` liest die Quelle in einer schreibgeschützten Transaktion mit wiederholbarem Lesen. Erstellen Sie am Ziel mit dem Schema-Initialisierungsbefehl der Anwendung leere Tabellen. Ordnen Sie in `tables` referenzierte Tabellen vor den abhängigen Tabellen an. Verwenden Sie für `identity` einen Primärschlüssel oder einen eindeutigen Schlüssel ohne NULL-Werte. Jede gemeinsam genutzte Tabelle benötigt `scopeColumn` und `scopeValue`. Bei eigenen Tabellen dürfen diese Angaben entfallen. PostgreSQL exportiert die Textdarstellung der Spaltenwerte. Beim Einlesen werden Typen, Zeilenzahlen und Inhaltsprüfsummen geprüft. Geben Sie für CLI-Freigabepakete unter `redact` nur ersetzbare Textspalten an. Primärschlüssel und Bereichsspalten sind geschützt.
- **Native Sicherung.** Wählen Sie `native-database` für eine eigene Datenbank oder `native-schema` für ein eigenes Schema. Vollständige Archive nutzen `pg_dump`. Sie können Argumentlisten für `dumpCommand` (`argv`) an der Quelle und `restoreCommand` am Ziel angeben. Der Ziel-DSN muss eine leere Datenbank bezeichnen. Für `native-schema` müssen die Schemanamen übereinstimmen. `pg_restore` erstellt Schema und Tabellen. Dumps enthalten ausführbare Definitionen. Hinterlegen Sie für die automatische HMAC-Prüfung über `signingKeyEnv` auf beiden Seiten denselben Base64-kodierten Schlüssel mit mindestens 32 Byte. Für einen Einzelimport ist auch `trustedDumpDigest` mit einer über einen vertrauenswürdigen Kanal erhaltenen Prüfsumme möglich.
- **Webexport.** Bei der Prüfung bekannter Zugangsdaten verarbeitet MAO Textfelder und darin enthaltene JSON-Zeichenketten der `COPY`-Daten aus einem schreibgeschützten PostgreSQL-TAR-Dump. Andere Daten und Strukturen bleiben erhalten. Entfernen Sie vor einem erneuten Export bekannte Zugangsdaten aus SQL-Definitionen, Kataloginformationen, großen Binärobjekten und hexadezimalen `bytea`-Inhalten. Dort führen sie zum Abbruch. Der Import prüft Original und Zuordnungen und trägt die Käuferwerte in eine temporäre Kopie für `pg_restore` ein. Fehlende Werte halten die Bindung offen. Platzhalter werden nicht als Daten übernommen.

### Dateien und Wikibase

Registrierte Dateien des Geschäfts-CAS sind im Plattformexport enthalten. Ergänzen Sie für externe Datenbankverweise eine `files`-Ressource in `dependsOn` der Datenbank. Die Quelle enthält je Datei `key`, einen absoluten `path` und optional `text`. Am Ziel geben Sie ein eigenes `directory` und dieselben Schlüssel unter `files` an. Nach Prüfung der Byte-Prüfsummen veröffentlicht der Adapter das Verzeichnis atomar. Der Geschäfts-Harness kann Textdateien prüfen und maskieren. Vollarchive können Binärdateien übertragen.

Wikibase verwendet die Versions-API von MediaWiki. Nehmen Sie alle lokalen Q/P-Abhängigkeiten der Beziehungen auf und passen Sie `itemPrefix`, `itemNamespace`, `propertyPrefix` und `propertyNamespace` an. Aktivieren Sie auf einem eigenen Ziel-Wiki `allowEntityImport` und geben Sie dem Archivkonto Bearbeitungsrechte und `importupload`. Der XML-Import erhält Titel, Versionsinhalte und Zeitstempel. Als Importeur wird die Archividentität erfasst. MediaWiki fügt einen Importprotokolleintrag als Version hinzu. Lokale Uploads können unter `media` mit ihren Dateiinhalten in Vollarchive aufgenommen werden. Dafür benötigt das Zielkonto `upload`. Bauen Sie die Suche im Ziel-Wiki neu auf.

## Prüfen und erneut exportieren

Das CLI-Freigabepaket prüft strukturierte Inhalte standardmäßig mit dem konfigurierten Geschäfts-Harness. Beim Webarchiv entfällt diese Prüfung. Erst nach erfolgreicher Verifikation ist eine Ressource wiederhergestellt. Bereiten Sie fehlende externe Ressourcen am Ziel vor und binden Sie diese mit `adoptExisting: true` im vertrauenswürdigen `target` erneut. Der Adapter prüft Zugriff und Bereich. Die Abnahme bleibt bis zur Vollständigkeit aller Pflichtressourcen offen. Fehlende Einträge mit `platform/` erfordern einen neuen Export aus einer Fabrik mit diesem Zustand und einen erneuten Import.

Ein erneuter Export bevorzugt die `source` der neuen lokalen Geschäfts-ID. Nach Abgleich der Konfigurationsprüfsumme kann er auch das bereits geprüfte `target` verwenden, um aktuelle Käuferdaten zu lesen. Nach Änderungen registrieren Sie die aktuelle `source` unter der neuen ID. Diese gilt auch für die Schreibsperre. Für `files` geben Sie die zur Prüfung freigegebenen Dateischlüssel unter `textFiles` am Ziel an.

Nur der Host registriert vertrauenswürdige lokale Module mit absoluten Pfaden unter `adapterModules`. Exportieren Sie einen `ExternalResourceAdapter` als Standard mit `version`, `capture`, `restore` und optional `verifyBinding`. `captureBinding` kann abweichende Zielkonfigurationen umwandeln. Schreiben Sie in das bereitgestellte temporäre Verzeichnis und rufen Sie vor der Rückgabe der Dateiliste `review` für alle zu teilenden Inhalte auf. Prüfen und veröffentlichen Sie in einer isolierten Ressource. `restoreKey` ermöglicht Wiederholungen derselben Installation.

## PostgreSQL für eine Machine

Nach Freigabe durch Foreman erhält nur die betreffende Machine `DATABASE_URL`. Die Plattform prüft Login und Datenbank über einen privaten Loopback-Port der Instanz. Tabellen und Transaktionen können mit Standardtreibern verwaltet werden. Setzen Sie bei einer pro Aufruf gestarteten Bun-Machine in `business.machine.publish` die Option `usesPostgres: true`. Die Berechtigung derselben Machine wird zur Laufzeit geprüft. Bricht der Aufruf vor dem Ergebnis ab, behält MAO die Anfrage-ID und meldet `AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN`. Prüfen Sie mit dem fachlichen Schlüssel in SQL, ob die Transaktion bestätigt wurde.

- **Automatische Zuweisung.** Verwenden Sie `postgres: { mode: "managed", resourceId: "orders" }`. Geben Sie über `MAO_MACHINE_POSTGRES_ADMIN_DSN` einen eigenen Bereitstellungsserver und ein Konto an, das Logins und Datenbanken erstellen und Eigentümer festlegen darf. Setzen Sie `MAO_MACHINE_POSTGRES_KEY` auf einen pro Fabrik festen, zufälligen, Base64-kodierten Schlüssel von mindestens 32 Byte. Daraus entstehen Datenbanknamen, Benutzernamen und Passwörter. Sichern Sie den Schlüssel und den Server. Fehlt eine bestehende Ressource, meldet die Plattform die Bindung als nicht verfügbar, um einen Start mit leerer Datenbank zu verhindern. Unterstützt werden `sslmode=verify-full` als Standard sowie `require` und `disable`.
- **Vorabbindung.** Nutzen Sie `postgres: { mode: "binding", resourceId: "orders" }`. Ergänzen Sie bei `orders` unter `bindings` neben `source` und `target` die Angabe `runtime: { "dsnEnv": "ORDERS_MACHINE_DSN" }`. Fügen Sie bei der ersten Migration `targetRuntime: { "dsnEnv": "ORDERS_TARGET_MACHINE_DSN" }` hinzu. Vergeben Sie für das separate Laufzeitkonto nur die erforderlichen Rechte zum Erstellen und Nutzen von Tabellen. Nach der Wiederherstellung bleibt die Ressourcen-ID erhalten. Erteilen Sie am Ziel erneut die lokale Freigabe.

Vollarchive übertragen verwaltete Datenbanken als native Komplettsicherung. Der Webexport erfasst konfigurierte Ressourcen der gewählten Geschäfte. In der CLI wählen Sie den Umfang. MAO pausiert nur beteiligte Machine-Datenbanken, lehnt neue Verbindungen ab, schließt inaktive Sitzungen und wartet auf Commit oder Rollback. Bei Wikibase, weiteren Schreibzugriffen oder mehreren Hosts verwenden Sie die gemeinsame Schreibsperre für denselben Zeitraum. Aktive Sitzungen und laufende Transaktionen werden nicht übertragen.

Beide Seiten verwenden denselben vertrauenswürdigen `MAO_MACHINE_POSTGRES_ARCHIVE_KEY` zur Signaturprüfung und getrennte Bereitstellungsschlüssel. Installieren Sie `pg_dump` und `pg_restore` oder setzen Sie JSON-Argumentlisten in `MAO_MACHINE_POSTGRES_DUMP_COMMAND` und `MAO_MACHINE_POSTGRES_RESTORE_COMMAND`. Das Ziel prüft das Archiv vor der Zuweisung einer eigenen Datenbank. Erst nach Wiederherstellung und Prüfung darf die Machine starten. Bei Fehlschlag entfernt MAO neu erstellte, noch nicht zugewiesene Datenbanken und Rollen.

Fehlt die native Datenbank im Freigabepaket, tragen Sie `adapter: "machine-postgresql"` unter der archivierten Quellgeschäfts-ID und Ressourcen-ID ein. Geben Sie im `target` die Werte `mode: "native-database"`, `adoptExisting: true` und den `dsnEnv` des Archivkontos an. `targetRuntime` enthält den `dsnEnv` des separaten, eingeschränkten Laufzeitkontos. Beide Konten müssen denselben Host, Port und dieselbe Datenbank verwenden. Binden Sie die Datenbank nach dem Anlegen der Geschäftstabellen erneut. Nach Prüfung darf die Machine sie verwenden.
