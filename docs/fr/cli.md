# Ligne de commande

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
