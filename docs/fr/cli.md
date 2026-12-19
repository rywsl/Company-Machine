# Ligne de commande

Pour utiliser le français, définissez la variable d’environnement `MAO_LOCALE=fr-FR`, puis exécutez `bun run factory status --help`. Les messages de démarrage, l’aide et les principales erreurs d’arguments utilisent la première valeur non vide parmi `MAO_LOCALE`, `LC_ALL`, `LC_MESSAGES` et `LANG`, dans cet ordre. La langue par défaut est l’anglais si la valeur est absente ou non prise en charge. Les commandes, les champs JSON, les diagnostics bruts et les codes de sortie restent inchangés.

Démarrez MAO avec `bun start`. Pour une nouvelle installation, `MAO_CONTAINER_RUNTIME` accepte `local` (par défaut), `podman` ou `kiri`. `runtime doctor` vérifie l’environnement sélectionné. L’option `--image` est réservée aux conteneurs.

Indiquez le chemin du navigateur avec `MAO_CHROME_EXECUTABLE`. Définissez `MAO_CHROME_MAJOR` uniquement pour imposer une version majeure.

Utilisez le même répertoire et la même valeur de `FACTORY_ROOT`. Ces commandes affichent l’état de l’usine locale et les options disponibles.

```bash
bun run factory status
bun run factory runtime doctor
bun run factory --help
bun run factory storage --help
```

## Guides détaillés

[English](../en/cli.md) · [简体中文](../zh-CN/cli.md)

[Guide de l’usine](README.md) · [Accueil du projet](../../README_fr.md)
