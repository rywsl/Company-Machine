[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · **Deutsch** · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

Machen Sie aus einem Projekt einen wiederholbaren Ablauf. Beschreiben Sie Foreman das Ziel und prüfen Sie den Plan. Ein Operator verarbeitet die Eingaben mit den Werkzeugen einer Machine. Kontrollieren Sie Dateien und Herkunft vor der Auslieferung.

## Erster Lauf

Führen Sie im Stammverzeichnis des Repositorys unter Windows, macOS oder Linux mit Bun 1.4.5 diesen Befehl aus. MAO installiert die Build-Abhängigkeiten und erstellt die Webanwendung nur, wenn die fertige Version fehlt. Der Browsertreiber wird erst beim Start des integrierten Browsers benötigt.

```bash
bun start
```

Lassen Sie den Server laufen und öffnen Sie die [Webanwendung](http://127.0.0.1:3000/). Lokale Daten liegen standardmäßig in `.factory`.

Wenn MAO auf vereinfachtem Chinesisch startet, wählen Sie **MAO → 设置 → 界面语言 → Deutsch**. Für künftige Anweisungen an Foreman und Operator wählen Sie zusätzlich **Prompt-Sprache → Deutsch**.

Neue Installationen starten lokal ohne Container. Führen Sie nur vertrauenswürdige Projekte aus, da die Prozesse mit Ihren Benutzerrechten laufen. Für Container können Sie in den Einstellungen Podman oder Kiri auswählen.

Wählen Sie für Foreman ein Harness und ein Modell. MAO verwendet ein vorhandenes Codex CLI oder Claude Code und installiert bei Bedarf den ACP-Adapter. Melden Sie sich im jeweiligen CLI mit demselben Systemkonto an. Modellaufrufe können Kosten verursachen.

[Erster Lauf](docs/de/getting-started.md) · [Fabrikhandbuch](docs/de/README.md) · [Betrieb und Wiederaufnahme](docs/de/runtime.md)

[AGPL-3.0-only](LICENSE) · [Lizenz und Patente](docs/legal/README.md) · [Technische Offenlegungen](docs/inventions/README.md) · [Mitwirken](docs/CONTRIBUTING.md)
