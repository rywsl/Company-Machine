# Archiver les données nécessaires à une activité

[Guides](README.md) · [Archives d’orchestration](business-archives.md) · [Implémentation](../../backend/src/external-archive.ts)

## Déclarer les ressources de chaque ligne

Décrivez les ressources par ligne dans `business-resources.json` à la racine du Registry. L’export lit la version figée du fichier et contrôle son empreinte SHA-256. Vous pouvez aussi déclarer `businessResources` (`metadata`) dans les métadonnées du système métier. Les deux déclarations doivent concorder si elles coexistent.

~~~json
{
  "format": "mao.business-resource-registry/1",
  "lines": {
    "hotspot-video@1": [
      {"id": "operations", "adapter": "postgresql", "required": true},
      {"id": "knowledge", "adapter": "wikibase", "required": true, "dependsOn": ["operations"]}
    ]
  }
}
~~~

## Relier la source et la cible

Sur les hôtes du service et de la CLI, faites pointer `MAO_BUSINESS_RESOURCE_CONFIG` vers le fichier JSON fourni par l’administrateur. Indexez `bindings` par identifiant du système métier source, puis par identifiant de ressource. Adaptez les noms de variables à votre déploiement.

~~~json
{
  "format": "mao.business-resource-config/1",
  "bindings": {
    "source-system-id": {
      "operations": {
        "adapter": "postgresql",
        "source": {
          "dsnEnv": "OPERATIONS_SOURCE_DSN",
          "schema": "production",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a", "redact": ["notes"]}
          ],
          "sequences": ["topics_id_seq"]
        },
        "target": {
          "dsnEnv": "OPERATIONS_TARGET_DSN",
          "schema": "restored_video",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a"}
          ],
          "sequences": ["topics_id_seq"]
        }
      },
      "knowledge": {
        "adapter": "wikibase",
        "source": {"apiUrl": "https://old-wiki.example/w/api.php", "entities": ["P1", "Q1", "Q2"]},
        "target": {
          "apiUrl": "https://new-wiki.example/w/api.php",
          "entities": ["P1", "Q1", "Q2"],
          "userEnv": "RESTORE_WIKI_BOT",
          "passwordEnv": "RESTORE_WIKI_BOT_PASSWORD"
        }
      }
    }
  },
  "barriers": {
    "source-system-id": {
      "acquire": ["/srv/hotspot/ops/pause-and-drain", "video-a"],
      "release": ["/srv/hotspot/ops/resume", "video-a"]
    }
  }
}
~~~

## Obtenir une copie cohérente

Pour plusieurs ressources externes, définissez une barrière d’écriture sur l’hôte. Avant de signaler sa réussite, `acquire` suspend les écritures de l’activité, de la base et du Wiki et attend la fin de celles en cours. Incluez la collecte et la publication. `release` relance les écritures. Les commandes et arguments proviennent de l’hôte. L’archive importée ne transporte que les données. Sans barrière, les ressources externes multiples restent à relier et l’archive complète incluant les ressources obligatoires échoue.

### PostgreSQL

- Le mode `rows` par défaut lit dans une transaction en lecture seule et à lecture répétable. Créez les tables vides sur la cible avec la commande d’initialisation du schéma de l’application. Dans `tables`, placez les parents avant les enfants selon les clés étrangères. Utilisez pour `identity` la clé primaire ou une clé unique non nulle. Indiquez `scopeColumn` et `scopeValue` sur chaque table partagée. Ces champs sont facultatifs sur une table dédiée. PostgreSQL exporte les valeurs sous forme de texte. À la restauration, la cible contrôle les types, le nombre de lignes et les empreintes du contenu. Pour un paquet CLI de partage, ne listez dans `redact` que les colonnes de texte remplaçables. L’adaptateur protège la clé primaire et les colonnes de périmètre.
- Pour une base dédiée, choisissez `native-database`. Pour un schéma dédié, choisissez `native-schema`. L’archive complète utilise `pg_dump`. Vous pouvez fournir des tableaux d’arguments pour `dumpCommand` (`argv`) à la source et `restoreCommand` à la cible. Le DSN cible doit désigner une base vide. En mode `native-schema`, les noms des schémas doivent être identiques. `pg_restore` crée le schéma et les tables. Le fichier contient des définitions exécutables. Configurez la même clé d’au moins 32 octets encodée en Base64 via `signingKeyEnv` des deux côtés pour une vérification HMAC automatique. Pour un import unique, `trustedDumpDigest` accepte aussi une empreinte obtenue par un canal fiable.
- Lors du contrôle des identifiants connus, le Web traite les champs texte et leurs chaînes JSON dans les données `COPY` d’une sauvegarde TAR PostgreSQL en lecture seule. Les autres contenus et structures sont préservés. Retirez les identifiants des définitions SQL, des métadonnées du catalogue, des grands objets binaires et des valeurs `bytea` hexadécimales avant de relancer un export bloqué. L’import vérifie le fichier original et les liens des identifiants, puis insère les valeurs de l’acheteur dans une copie temporaire pour `pg_restore`. En cas de manque, la ressource reste à relier sans restaurer de valeurs fictives.

### Fichiers et Wikibase

Les fichiers enregistrés dans le CAS métier sont exportés avec la plateforme. Pour les fichiers externes référencés par la base, ajoutez une ressource `files` à son `dependsOn`. À la source, indiquez `key`, un `path` absolu et éventuellement `text`. Sur la cible, indiquez un `directory` dédié et les mêmes clés dans `files`. L’adaptateur vérifie les empreintes des octets puis publie le répertoire en une seule opération. Le Harness métier peut examiner et masquer le texte. Une archive complète peut inclure les fichiers binaires.

Wikibase utilise l’API des révisions de MediaWiki. Incluez les dépendances locales Q/P des relations et ajustez `itemPrefix`, `itemNamespace`, `propertyPrefix` et `propertyNamespace`. Sur un Wiki cible dédié, activez `allowEntityImport` et accordez au compte d’archivage les droits de modification et `importupload`. La restauration XML conserve les titres, le contenu des révisions et leurs dates. Le compte d’archivage est enregistré comme importateur et MediaWiki ajoute une révision au journal d’import. Ajoutez les fichiers locaux à `media` pour en inclure les octets dans une archive complète. Le droit `upload` est requis sur la cible. Reconstruisez la recherche sur le Wiki cible.

## Vérifier et réexporter

Le paquet de partage CLI par défaut soumet les données structurées au Harness métier configuré. Le Web omet cette revue. La restauration n’est confirmée qu’après vérification. Pour une ressource omise, préparez ses données sur la cible, activez `adoptExisting: true` dans le `target` de confiance puis rétablissez la liaison. L’adaptateur contrôle l’accès et le périmètre. La validation reste en attente tant qu’une ressource obligatoire manque. Pour un élément `platform/` manquant, réexportez depuis une usine possédant cet état et réimportez. La liaison concerne les ressources externes uniquement.

La réexportation préfère la `source` du nouvel identifiant métier local. Elle peut relire les données actuelles de l’acheteur via la `target` déjà vérifiée après contrôle de l’empreinte de configuration. Si elle a changé, enregistrez la `source` actuelle sous le nouvel identifiant. Utilisez aussi cet identifiant pour la barrière. Pour un nouveau paquet de partage `files`, listez les clés des fichiers à examiner dans `textFiles` côté cible.

Seul l’hôte enregistre les modules locaux fiables par chemin absolu dans `adapterModules`. Exportez par défaut un `ExternalResourceAdapter` avec `version`, `capture`, `restore` et éventuellement `verifyBinding`. Convertissez la configuration cible avec `captureBinding` si nécessaire. Écrivez dans le répertoire temporaire fourni, appelez `review` pour chaque élément à partager puis renvoyez la liste. Restaurez, vérifiez et publiez en isolation avec `restoreKey` pour pouvoir relancer la même installation.

## Utiliser PostgreSQL depuis une Machine

Après approbation de Foreman, seule la Machine autorisée reçoit `DATABASE_URL`. La plateforme vérifie le compte et la base via un port local privé de l’instance. Utilisez un pilote standard pour les tables et transactions. Pour une Machine Bun à la demande, déclarez `usesPostgres: true` dans `business.machine.publish`. L’autorisation de cette Machine est contrôlée à l’exécution. En cas de coupure avant le résultat, MAO conserve l’identifiant de requête et renvoie `AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN`. Vérifiez en SQL avec la clé métier si la transaction a été validée.

- **Allocation automatique.** Utilisez `postgres: { mode: "managed", resourceId: "orders" }`. Dans `MAO_MACHINE_POSTGRES_ADMIN_DSN`, précisez le serveur dédié et un compte autorisé à créer des comptes de connexion, des bases et à attribuer les propriétaires. Définissez `MAO_MACHINE_POSTGRES_KEY` avec une clé aléatoire fixe par usine, d’au moins 32 octets, encodée en Base64. Elle sert à dériver les noms de bases, les comptes et les mots de passe. Sauvegardez cette clé et le serveur. Si une ressource existante disparaît, MAO signale son indisponibilité pour éviter un démarrage sur une base vide. Modes pris en charge : `sslmode=verify-full` par défaut, `require` et `disable`.
- **Liaison préalable.** Utilisez `postgres: { mode: "binding", resourceId: "orders" }`. Dans `bindings` pour `orders`, conservez `source` et `target` et ajoutez `runtime: { "dsnEnv": "ORDERS_MACHINE_DSN" }`. À la première migration, ajoutez `targetRuntime: { "dsnEnv": "ORDERS_TARGET_MACHINE_DSN" }`. Réservez un compte d’exécution distinct avec les droits minimaux de création et d’utilisation des tables. Après restauration, gardez l’identifiant de ressource et renouvelez l’autorisation locale sur la cible.

Les bases gérées migrent intégralement en mode natif dans les archives complètes. Le Web inclut les ressources configurées des activités sélectionnées. La CLI permet de choisir le périmètre. MAO suspend les seules bases participantes, refuse les nouvelles connexions, ferme les sessions inactives et attend la validation ou l’annulation des transactions. Avec Wikibase, d’autres auteurs d’écritures ou plusieurs hôtes, utilisez la barrière pendant la même période. Les sessions et transactions en cours ne migrent pas.

Partagez la clé fiable `MAO_MACHINE_POSTGRES_ARCHIVE_KEY` pour vérifier les signatures et gardez des clés d’allocation distinctes. Installez `pg_dump` et `pg_restore` ou fournissez des tableaux JSON dans `MAO_MACHINE_POSTGRES_DUMP_COMMAND` et `MAO_MACHINE_POSTGRES_RESTORE_COMMAND`. La cible vérifie l’archive avant d’allouer une base dédiée. La Machine attend la restauration et la vérification. En cas d’échec, MAO supprime les bases et rôles nouvellement créés encore sans affectation.

Si le paquet omet la base native, enregistrez `adapter: "machine-postgresql"` sous les identifiants d’activité source et de ressource archivés. Dans `target`, définissez `mode: "native-database"`, `adoptExisting: true` et le `dsnEnv` du compte d’archivage. Dans `targetRuntime`, indiquez celui du compte Machine distinct à privilèges réduits. Les deux doivent viser les mêmes hôte, port et base. Rétablissez la liaison quand les tables existent. La Machine utilise la base après vérification.
