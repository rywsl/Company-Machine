[English](README.md) · [简体中文](README_zh-CN.md) · [日本語](README_ja.md) · [한국어](README_ko.md) · **Français** · [Deutsch](README_de.md) · [Español](README_es.md) · [Português (BR)](README_pt-BR.md) · [Русский](README_ru.md)

# Machine Agent Org

Transformez un projet en processus reproductible. Décrivez le résultat à Foreman et examinez son plan. Un Operator traite les entrées avec les outils de la Machine. Vérifiez les fichiers et leur provenance avant la livraison.

## Première exécution

À la racine du dépôt, utilisez Bun 1.4.5 pour lancer les commandes suivantes.

```bash
bun install
bun run build:web
bun run backend:dev
```

Laissez le serveur actif et ouvrez [l’application Web](http://127.0.0.1:3000/). Les données locales sont stockées par défaut dans `.factory`.

Configurez le Harness et le modèle de Foreman. Préparez Podman ou Kiri pour les tâches en conteneur. L’utilisation du modèle peut être facturée.

[Première exécution](docs/fr/getting-started.md) · [Guide de l’usine](docs/fr/README.md) · [Exploitation et reprise](docs/fr/runtime.md)
