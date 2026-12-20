[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · **Français** · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

Transformez un projet en processus reproductible. Décrivez le résultat à Foreman et examinez son plan. Un Operator traite les entrées avec les outils de la Machine. Vérifiez les fichiers et leur provenance avant la livraison.

## Première exécution

Sous Windows, macOS ou Linux, exécutez cette commande avec Bun 1.4.5 à la racine du dépôt. Si la version précompilée de l’application web manque, MAO installe les dépendances de compilation et génère l’application. Le pilote du navigateur est nécessaire uniquement au lancement du navigateur intégré.

```bash
bun start
```

Laissez le serveur actif et ouvrez [l’application Web](http://127.0.0.1:3000/). Les données locales sont stockées par défaut dans `.factory`.

Si MAO s’ouvre en chinois simplifié, choisissez **MAO → 设置 → 界面语言 → Français**. Pour les prochains échanges avec Foreman et Operator, sélectionnez aussi **Langue des instructions → Français**.

Une nouvelle installation fonctionne en local, sans conteneur. Les processus disposent des droits de votre compte. Exécutez uniquement des projets de confiance. Pour utiliser des conteneurs, choisissez Podman ou Kiri dans les paramètres.

Configurez le Harness et le modèle de Foreman. MAO réutilise Codex CLI ou Claude Code déjà installé et télécharge au besoin l’adaptateur ACP. Connectez-vous dans l’outil choisi avec le même compte système. L’utilisation du modèle peut être facturée.

[Première exécution](docs/fr/getting-started.md) · [Guide de l’usine](docs/fr/README.md) · [Exploitation et reprise](docs/fr/runtime.md)

[AGPL-3.0-only](LICENSE) · [Licence et brevets](docs/legal/README.md) · [Publications techniques](docs/inventions/README.md) · [Contribuer](docs/CONTRIBUTING.md)
