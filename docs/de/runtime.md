# Betrieb und Wiederaufnahme

Unter „运行模式“ wählen Sie „本机“ für die lokale Ausführung oder „容器 · Podman“ bzw. „容器 · Kiri“ und speichern die Auswahl. Lokal haben Prozesse die Dateisystem- und Netzwerkrechte Ihres Kontos. Verwenden Sie nur vertrauenswürdigen Code.

Ohne eigenen Endpunkt kann MAO die lokale Anmeldung bei Codex CLI oder Claude Code verwenden. Ein fehlender ACP-Adapter wird bei Bedarf mit seinen Abhängigkeiten geladen.

Beim ersten Start des integrierten Browsers verwendet MAO standardmäßig die lokal installierte Chrome- oder Chromium-Anwendung mit eigenen Profilen. Fehlt ein Browser, lädt der Standardtreiber `rebrowser` bei Bedarf Chrome for Testing herunter. `MAO_BROWSER_DRIVER=cloakbrowser` aktiviert optional eine separat installierte CloakBrowser-Version, die über `MAO_CLOAKBROWSER_ROOT` angegeben wird. Paket, Binärdatei und gültige Lizenz müssen vom Betreiber bereitgestellt werden. Bei Fehlern erfolgt kein stiller Wechsel zu `rebrowser`. Mit `MAO_CHROME_CDP_URL` kann eine Chrome-Instanz über `http://127.0.0.1:<port>` verbunden werden, die mit Remote-Debugging und einem eigenen `--user-data-dir` gestartet wurde. CDP ist auf `127.0.0.1` und ein Browserkonto pro MAO-Instanz beschränkt. MAO trennt die Verbindung, schließt Chrome aber nicht. Unter Linux müssen die erforderlichen Systembibliotheken und die Browser-Sandbox verfügbar sein.

`/healthz` zeigt den Dienstzustand an. `/readyz` prüft Datenbank und gewählte Laufzeit. `/readyz` prüft Datenbank und Containerlaufzeit. Setzen Sie pausierte Sitzungen im ursprünglichen Eintrag fort. Prüfen Sie vor einem erneuten Versuch Ursache und bisherige externe Aktionen. Der Foreman-Container verwendet selbst bei Auswahl von `none` das Netzwerk `bridge`.

## Ausführliche Anleitungen

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[Fabrikhandbuch](README.md) · [Projektstartseite](../README_de.md)
