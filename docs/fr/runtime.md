# Exploitation et reprise

Dans les paramètres, sous « 运行模式 », choisissez « 本机 » pour le mode local, « 容器 · Podman » ou « 容器 · Kiri », puis enregistrez. En local, les processus disposent des droits de votre compte sur les fichiers et le réseau. Exécutez uniquement du code de confiance.

En l’absence de point de terminaison personnalisé, MAO peut réutiliser votre session locale Codex CLI ou Claude Code. Si l’adaptateur ACP manque, MAO le télécharge avec ses dépendances à la première utilisation.

Au premier lancement du navigateur intégré, MAO réutilise la version de `rebrowser-puppeteer-core` fixée par le projet si elle est disponible. Sinon, MAO l’installe avec Bun. MAO détecte la version de Chrome ou Chromium installée et utilise ses propres profils. Si aucun navigateur n’est disponible, MAO télécharge au besoin Chrome for Testing sur les plateformes compatibles. Sous Linux, le système doit fournir les bibliothèques requises et prendre en charge le bac à sable du navigateur.

Vous pouvez sélectionner une installation externe de CloakBrowser avec `MAO_BROWSER_DRIVER=cloakbrowser` et `MAO_CLOAKBROWSER_ROOT`. L’opérateur doit fournir le paquet, le binaire et une licence valide. `MAO_CHROME_CDP_URL` peut se connecter à Chrome sur `http://127.0.0.1:<port>` si le navigateur a été lancé avec le débogage distant et un répertoire de données distinct. CDP est limité à `127.0.0.1`, à un compte de navigateur intégré par instance MAO, puis se déconnecte sans fermer Chrome. CDP ne peut pas être utilisé en même temps que CloakBrowser.

`/healthz` indique l’état du service. `/readyz` vérifie la base de données et l’environnement d’exécution sélectionné. Reprenez une session suspendue depuis son historique. En cas d’échec, vérifiez la cause et les opérations externes déjà effectuées avant de réessayer. Le conteneur de Foreman utilise `bridge` même si vous choisissez `none`.

## Guides détaillés

[English](../en/runtime.md) · [简体中文](../zh-CN/runtime.md)

[Guide de l’usine](README.md) · [Accueil du projet](../README_fr.md)
