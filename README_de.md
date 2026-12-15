[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · [Français](README_fr.md) · **Deutsch** · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

Machen Sie aus einem Projekt einen wiederholbaren Ablauf. Beschreiben Sie Foreman das Ziel und prüfen Sie den Plan. Ein Operator verarbeitet die Eingaben mit den Werkzeugen einer Machine. Kontrollieren Sie Dateien und Herkunft vor der Auslieferung.

## Erster Lauf

Führen Sie die folgenden Befehle mit Bun 1.4.5 im Stammverzeichnis des Repositorys aus.

```bash
bun install
bun run build:web
bun run backend:dev
```

Lassen Sie den Server laufen und öffnen Sie die [Webanwendung](http://127.0.0.1:3000/). Lokale Daten liegen standardmäßig in `.factory`.

Richten Sie Harness und Modell für Foreman ein. Für Containeraufgaben benötigen Sie Podman oder Kiri. Modellaufrufe können Kosten verursachen.

[Erster Lauf](docs/de/getting-started.md) · [Fabrikhandbuch](docs/de/README.md) · [Betrieb und Wiederaufnahme](docs/de/runtime.md)
