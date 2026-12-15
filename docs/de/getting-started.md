# Erster Lauf

Führen Sie im Stammverzeichnis des Repositorys unter Windows, macOS oder Linux mit Bun 1.4.5 diesen Befehl aus. Beim ersten Start lädt MAO fehlende Abhängigkeiten herunter und erstellt bei Bedarf die Webanwendung.

```bash
bun start
```

Lassen Sie den Server laufen und öffnen Sie die [Webanwendung](http://127.0.0.1:3000/). Lokale Daten liegen standardmäßig in `.factory`.

Neue Installationen starten lokal ohne Container. Führen Sie nur vertrauenswürdige Projekte aus, da die Prozesse mit Ihren Benutzerrechten laufen. Für Container können Sie in den Einstellungen Podman oder Kiri auswählen. [Betrieb und Wiederaufnahme](runtime.md)

1. Wählen Sie für Foreman ein Harness und ein Modell. MAO verwendet ein vorhandenes Codex CLI oder Claude Code und installiert bei Bedarf den ACP-Adapter. Melden Sie sich im jeweiligen CLI mit demselben Systemkonto an. Modellaufrufe können Kosten verursachen.
2. Wählen Sie im Dashboard „导入项目“ und importieren Sie ein freigegebenes Repository, Dateien oder einen Ordner. Beschreiben Sie Eingaben und gewünschtes Ergebnis. Prüfen Sie den Plan im Planungsmodus vor der Ausführung. Tragen Sie Schlüssel in den Ressourcenanfragen ein.
3. Testen Sie im Debugmodus zunächst nur die aktuelle Produktionseinheit mit wenigen Beispieldaten. Prüfen Sie Laufdetails, Ergebnisse und Herkunft, bevor Sie nachgelagerte Einheiten einbeziehen. Kontrollieren Sie auch den Zustellbericht.

## Ausführliche Anleitungen

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Fabrikhandbuch](README.md) · [Projektstartseite](../../README_de.md)
