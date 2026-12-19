[简体中文](../zh-CN/business-archives.md) · [English](../en/business-archives.md) · [日本語](../ja/business-archives.md) · [한국어](../ko/business-archives.md) · [Français](../fr/business-archives.md) · **Deutsch** · [Español](../es/business-archives.md) · [Português (BR)](../pt-BR/business-archives.md) · [Русский](../ru/business-archives.md)

# Orchestrierungsarchive

## Export

Wählen Sie auf der Fabrikansicht Produktionseinheiten für ein gemeinsames ZIP aus. Ein einzelner Geschäftsprozess lässt sich auch als TAR exportieren. Das Webarchiv enthält portable Definitionen, Geschäftsdaten, Anhänge und Daten konfigurierter Ressourcen. Die allgemeine Schwärzung und die Modellprüfung entfallen. Die Zielfabrik verwendet eigene Verbindungen und beginnt mit neuen Sitzungen und Warteschlangen.

Zugangsdaten aus dem Vault werden entfernt. Bekannte Werte und Verweise in unterstützten Texten, Dateien und Datenbankfeldern erhalten Platzhalter. Anfragen und zufällige Kennungen der Zielstellen bleiben erhalten. **Das Archiv ist unverschlüsselt.** Geschäftsdaten können weitere vertrauliche Informationen enthalten. Geben Sie es nur an berechtigte Empfänger weiter.

## Import und Abnahme

1. Laden Sie ZIP oder TAR in der Web-App der Zielfabrik hoch. Der Dienst prüft Dateien, Struktur und Prüfsummen. Bei einer Übertragung in Teilen prüft er jeden Teil und den SHA-256-Wert der zusammengesetzten Datei.
2. Benötigt die Wiederherstellung Zugangsdaten, hält der Import an. Füllen Sie die angezeigte Karte nur bei vertrauenswürdiger Herkunft aus. Nach Prüfung und Ablage im Vault setzt der Installer die Werte in den wiederhergestellten Daten ein. Das hochgeladene Archiv bleibt unverändert. Reine Laufzeitzugänge können Sie später ergänzen.
3. Bei doppelten JSON-Schlüsseln korrigieren Sie den betroffenen Wert auf der erneut geöffneten Karte. Wählen Sie nach einer Unterbrechung dieselbe Datei aus. Nach Ablauf des Imports sind Upload und Eingabe zu wiederholen.
4. Verbinden Sie die Ressourcen neu und konfigurieren Sie die Laufzeit. Öffnen Sie die Abnahme aus einer Produktionseinheit. Geben Sie Parameter und Material an und starten Sie den Lauf. Das offene Fenster prüft mit den ursprünglichen Werten. Nach dem Schließen oder Neuladen sind dieselben Eingaben und Registry-Zuordnungen erforderlich.

Ein Neustart oder die Ergebnisabfrage setzt ausstehende Arbeiten fort. Erst nach erfolgreicher Abnahme aller ZIP-Mitglieder werden das gesamte Paket und die zuvor aktiven Ein- und Ausgänge freigeschaltet. Bei einer bloßen Kopie fremder Zugangsdaten bleibt für spätere Einzelexporte eine separate Vault-Verknüpfung erhalten, ohne dem Operator Zugriff zu gewähren.

Vor der Abnahme können Administratoren den Import zurückrollen. Einheiten werden archiviert und ausgeblendet, offene und aktive Abnahmen abgebrochen und Verbindungen deaktiviert. Wiederholen Sie den Vorgang bei unterbrochenem Stopp. Bereits ausgeführte externe Aktionen bleiben bestehen. Nach der Abnahme ist kein Rollback mehr möglich.

## Grenzen der Wiederherstellung

Git unterstützt Ersetzungen in Dateiinhalten und Commit-Nachrichten. Bekannte Zugangsdaten in Datei- oder Zweignamen sowie Git-Identitäten verhindern den Export. PostgreSQL prüft eine vertrauenswürdige Signatur oder einen lokal festgelegten Prüfwert. Für verwaltete Machines ist die Signatur erforderlich. Textfelder in COPY sind unterstützt. Entfernen Sie Zugangsdaten vorher aus SQL-Definitionen und großen Objekten. Für konsistente externe Daten benötigen Sie eine Schreibsperre und eine leere Zieldatenbank oder einen isolierten Bereich.

[Anleitungen](README.md) · [CLI und Sicherungen](cli.md) · [Datenressourcen](business-data-resources.md)
