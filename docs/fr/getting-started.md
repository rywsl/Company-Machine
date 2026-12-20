# Première exécution

Sous Windows, macOS ou Linux, exécutez cette commande avec Bun 1.5.0 à la racine du dépôt. Si la version précompilée de l’application web manque, MAO installe les dépendances de compilation et génère l’application. Le pilote du navigateur est nécessaire uniquement au lancement du navigateur intégré.

```bash
bun start
```

Laissez le serveur actif et ouvrez [l’application Web](http://127.0.0.1:3000/). Les données locales sont stockées par défaut dans `.factory`.

Si MAO s’ouvre en chinois simplifié, choisissez **MAO → 设置 → 界面语言 → Français**. Pour les prochains échanges avec Foreman et Operator, sélectionnez aussi **Langue des instructions → Français**.

La langue de l’interface choisie dans ce navigateur est prioritaire. Sans choix enregistré, MAO utilise la langue par défaut de la plateforme, puis le chinois simplifié. Une modification par un administrateur met aussi à jour la valeur par défaut de la plateforme. Sans accès aux paramètres de la plateforme, le changement se limite à ce navigateur.

La langue des instructions se règle séparément sur la plateforme. Elle s’applique aux prochains échanges. Le tour en cours et l’historique restent inchangés. Les instructions des rôles, les compétences intégrées et les contrats techniques sont disponibles dans les neuf langues. Les textes des utilisateurs, les noms d’outils, les champs du protocole et le code restent inchangés.

Une nouvelle installation fonctionne en local, sans conteneur. Les processus disposent des droits de votre compte. Exécutez uniquement des projets de confiance. Pour utiliser des conteneurs, choisissez Podman ou Kiri dans les paramètres. [Exploitation et reprise](runtime.md)

1. Dans la conversation, choisissez **Configurer Foreman**, puis sélectionnez le Harness et le modèle. MAO réutilise Codex CLI ou Claude Code déjà installé et télécharge au besoin l’adaptateur ACP. Connectez-vous dans l’outil choisi avec le même compte système. L’utilisation du modèle peut être facturée.
2. Ouvrez la conversation avec Foreman. Si vous travaillez sur une unité de production existante, ouvrez d’abord cette unité. Décrivez les données d’entrée et le résultat attendu. Vous pouvez inclure un lien vers le dépôt.
3. Foreman affiche la carte « Importer un projet local » uniquement si le projet local est nécessaire. Choisissez un dossier ou des fichiers, puis cliquez sur « Envoyer et continuer ». Foreman reprend la même conversation. En mode planification, la configuration commence après votre approbation du plan. Saisissez les secrets dans les demandes de ressources.
4. Choisissez **Déboguer** pour tester uniquement l’unité actuelle avec un petit échantillon. Vérifiez les détails, les fichiers et leur provenance avant de choisir **Démarrer** pour inclure les unités en aval. Contrôlez ensuite le journal des livraisons.

## Guides détaillés

[English](../en/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

[Guide de l’usine](README.md) · [Accueil du projet](../../README_fr.md)
