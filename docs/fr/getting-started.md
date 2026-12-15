# Première exécution

Sous Windows, macOS ou Linux, exécutez cette commande avec Bun 1.4.5 à la racine du dépôt. Au premier démarrage, MAO télécharge les dépendances manquantes et compile au besoin l’application web.

```bash
bun start
```

Laissez le serveur actif et ouvrez [l’application Web](http://127.0.0.1:3000/). Les données locales sont stockées par défaut dans `.factory`.

Une nouvelle installation fonctionne en local, sans conteneur. Les processus disposent des droits de votre compte. Exécutez uniquement des projets de confiance. Pour utiliser des conteneurs, choisissez Podman ou Kiri dans les paramètres. [Exploitation et reprise](runtime.md)

1. Configurez le Harness et le modèle de Foreman. MAO réutilise Codex CLI ou Claude Code déjà installé et télécharge au besoin l’adaptateur ACP. Connectez-vous dans l’outil choisi avec le même compte système. L’utilisation du modèle peut être facturée.
2. Dans le tableau de bord, choisissez « 导入项目 » et importez un dépôt, des fichiers ou un dossier que vous pouvez utiliser. Précisez les entrées et le résultat attendu. Examinez le plan en mode planification avant de l’exécuter. Saisissez les secrets dans les demandes de ressources.
3. Testez la seule unité courante en mode débogage avec un petit échantillon. Vérifiez les détails, les fichiers et leur provenance avant de démarrer les unités en aval. Contrôlez ensuite le journal des livraisons.

## Guides détaillés

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Guide de l’usine](README.md) · [Accueil du projet](../../README_fr.md)
