[简体中文](../zh-CN/prompt-evaluation.md) · [English](../en/prompt-evaluation.md) · [日本語](../ja/prompt-evaluation.md) · [한국어](../ko/prompt-evaluation.md) · [Français](../fr/prompt-evaluation.md) · **Deutsch** · [Español](../es/prompt-evaluation.md) · [Português (BR)](../pt-BR/prompt-evaluation.md) · [Русский](../ru/prompt-evaluation.md)

# Prompts bewerten

## Offline prüfen

Führen Sie diese Befehle im Projektstamm aus. Dafür sind weder Modellzugangsdaten noch Anbieteranfragen nötig.

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

Vergleichen Sie die Eingaben für alle neun Sprachen einschließlich Variablen, Rollen, zulässiger Aktionen und Abbruchbedingungen. Für Deutsch allein ersetzen Sie `--all-locales` durch `--locale de-DE`. Die Prompt-Sprache ist unabhängig von der Oberfläche und gilt für die nächsten Runden.

Alle Vorlagen einschließlich Rollenanweisungen, Fertigkeiten und technischen Verträgen benötigen Texte mit denselben Variablen und Verweisen in allen neun Sprachen. Fehlt eine Übersetzung, schlägt die Prüfung fehl. Fehlt dem Testszenario ein Beispiel in der gewählten Sprache, prüft die Auswertung die Anweisungen dieser Sprache mit der englischen Beispieleingabe. Bearbeiten Sie die YAML-Quellen. Erzeugen Sie nach dem Hinzufügen oder Verschieben von Dateien den Index und die Skills mit `bun run prompt:index` neu.

## Ergebnisse auswerten

Das Beispiel prüft, ob der Operator nach ausgeschöpften Wiederholungen den letzten Prüfpunkt und die Wartezeit an Foreman übergibt. Rollenfilter behalten bei gemeinsamen Szenarien alle Teilnehmer bei. L4-Programmprüfungen benötigen Docker oder Podman sowie das vorgegebene Image.

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

Ein echter Modelltest benötigt ausdrücklich `--live` und kann Kosten verursachen. Prüfen Sie Budget, übermittelte Inhalte, ACP-Modell und Berechtigungen. Geben Sie Zugangsdaten über eine sichere Geheimnisverwaltung an den Prozess weiter. Speichern Sie keine Schlüssel im Repository. Das Harness läuft trotz simuliertem Postfach auf dem Host.

Öffnen Sie zunächst die Datei `summary.json` im Laufverzeichnis unter `output/prompt-evals/`. `pass` bestätigt die geprüften Bedingungen, `fail` eine Abweichung und `unavailable` fehlende Belege oder eine ungeeignete Umgebung. Ein erfolgreicher Offline-Test belegt kein reales Modellverhalten.

[Anleitungen](README.md) · [ACP](runtime.md) · [English](../en/prompt-evaluation.md) · [简体中文](../zh-CN/prompt-evaluation.md)
