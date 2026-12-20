# Erster Lauf

Führen Sie im Stammverzeichnis des Repositorys unter Windows, macOS oder Linux mit Bun 1.5.0 diesen Befehl aus. MAO installiert die Build-Abhängigkeiten und erstellt die Webanwendung nur, wenn die fertige Version fehlt. Der Browsertreiber wird erst beim Start des integrierten Browsers benötigt.

```bash
bun start
```

Lassen Sie den Server laufen und öffnen Sie die [Webanwendung](http://127.0.0.1:3000/). Lokale Daten liegen standardmäßig in `.factory`.

Wenn MAO auf vereinfachtem Chinesisch startet, wählen Sie **MAO → 设置 → 界面语言 → Deutsch**. Für künftige Anweisungen an Foreman und Operator wählen Sie zusätzlich **Prompt-Sprache → Deutsch**.

Die in diesem Browser gewählte Oberflächensprache hat Vorrang. Ohne gespeicherte Auswahl verwendet MAO die Standardsprache der Plattform, andernfalls vereinfachtes Chinesisch. Wenn Administratoren die Sprache ändern, aktualisieren sie auch den Plattformstandard. Ohne Zugriff auf die Plattformeinstellungen gilt die Änderung nur für diesen Browser.

Die Prompt-Sprache ist eine eigene Plattformeinstellung. Sie gilt ab dem nächsten Austausch. Der laufende Austausch und der Chatverlauf bleiben unverändert. Rollenanweisungen, integrierte Fertigkeiten und technische Verträge sind in allen neun Sprachen verfügbar. Benutzereingaben, Werkzeugnamen, Protokollfelder und Code bleiben unverändert.

Neue Installationen starten lokal ohne Container. Führen Sie nur vertrauenswürdige Projekte aus, da die Prozesse mit Ihren Benutzerrechten laufen. Für Container können Sie in den Einstellungen Podman oder Kiri auswählen. [Betrieb und Wiederaufnahme](runtime.md)

1. Wählen Sie im Chat **Foreman konfigurieren** und legen Sie Harness und Modell fest. MAO verwendet ein vorhandenes Codex CLI oder Claude Code und installiert bei Bedarf den ACP-Adapter. Melden Sie sich im jeweiligen CLI mit demselben Systemkonto an. Modellaufrufe können Kosten verursachen.
2. Öffnen Sie den Chat mit Foreman. Wenn Sie an einer bestehenden Produktionseinheit arbeiten, öffnen Sie zuerst diese Einheit. Beschreiben Sie die Eingaben und das gewünschte Ergebnis. Bei Bedarf können Sie einen Link zum Repository angeben.
3. Nur wenn Foreman ein lokales Projekt benötigt, erscheint die Karte „Lokales Projekt hochladen“. Wählen Sie einen Ordner oder einzelne Dateien und klicken Sie auf „Hochladen und fortfahren“. Foreman setzt das Gespräch im selben Chat fort. Im Planungsmodus beginnt die Einrichtung erst nach Ihrer Freigabe des Plans. Tragen Sie Schlüssel in den Ressourcenanfragen ein.
4. Wählen Sie **Debuggen**, um nur die aktuelle Produktionseinheit mit wenigen Beispieldaten zu testen. Prüfen Sie Laufdetails, Ergebnisse und Herkunft. Mit **Starten** beziehen Sie die nachgelagerten Einheiten ein. Kontrollieren Sie auch den Zustellbericht.

## Ausführliche Anleitungen

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Fabrikhandbuch](README.md) · [Projektstartseite](../../README_de.md)
