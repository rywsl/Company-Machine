# Betrieb und Wiederaufnahme

Unter „运行模式“ wählen Sie „本机“ für die lokale Ausführung oder „容器 · Podman“ bzw. „容器 · Kiri“ und speichern die Auswahl. Lokal haben Prozesse die Dateisystem- und Netzwerkrechte Ihres Kontos. Verwenden Sie nur vertrauenswürdigen Code.

Ohne eigenen Endpunkt kann MAO die lokale Anmeldung bei Codex CLI oder Claude Code verwenden. Ein fehlender ACP-Adapter wird bei Bedarf mit seinen Abhängigkeiten geladen.

Beim ersten Start des integrierten Browsers verwendet MAO die festgelegte Version von `rebrowser-puppeteer-core`, sofern sie bereits verfügbar ist. Andernfalls installiert Bun sie bei Bedarf. MAO erkennt die Version des installierten Chrome oder Chromium und nutzt eigene Profile. Fehlt ein Browser, lädt MAO bei Bedarf Chrome for Testing für unterstützte Plattformen. Unter Linux müssen die erforderlichen Systembibliotheken und die Browser-Sandbox verfügbar sein.

`/healthz` zeigt den Dienstzustand an. `/readyz` prüft Datenbank und gewählte Laufzeit. `/readyz` prüft Datenbank und Containerlaufzeit. Setzen Sie pausierte Sitzungen im ursprünglichen Eintrag fort. Prüfen Sie vor einem erneuten Versuch Ursache und bisherige externe Aktionen. Der Foreman-Container verwendet selbst bei Auswahl von `none` das Netzwerk `bridge`.

## Ausführliche Anleitungen

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[Fabrikhandbuch](README.md) · [Projektstartseite](../../README_de.md)
