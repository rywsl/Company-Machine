# Kommandozeile

Setzen Sie für Deutsch die Umgebungsvariable `MAO_LOCALE=de-DE` und führen Sie `bun run factory status --help` aus. Startmeldungen, Hilfe und häufige Argumentfehler verwenden den ersten nicht leeren Wert aus `MAO_LOCALE`, `LC_ALL`, `LC_MESSAGES` und `LANG`. Fehlt der Wert oder wird die Sprache nicht unterstützt, erscheint der Text auf Englisch. Befehle, JSON-Felder, ursprüngliche Diagnosen und Exitcodes bleiben unverändert.

Starten Sie MAO mit `bun start`. Für eine neue Installation wählt `MAO_CONTAINER_RUNTIME` die Laufzeit (`local`, `podman` oder `kiri`). Standard ist `local`. `runtime doctor` prüft die gewählte Laufzeit. Die Option `--image` gilt nur für Container.

Mit `MAO_CHROME_EXECUTABLE` geben Sie den Browserpfad an. Setzen Sie `MAO_CHROME_MAJOR` nur, wenn Sie eine bestimmte Hauptversion verlangen.

Verwenden Sie dasselbe Arbeitsverzeichnis und denselben Wert für `FACTORY_ROOT`. Diese Befehle zeigen den lokalen Zustand und verfügbare Optionen.

```bash
bun run factory status
bun run factory runtime doctor
bun run factory --help
bun run factory storage --help
```

## Ausführliche Anleitungen

[English](../en/cli.md) · [简体中文](../zh-CN/cli.md)

[Fabrikhandbuch](README.md) · [Projektstartseite](../../README_de.md)
