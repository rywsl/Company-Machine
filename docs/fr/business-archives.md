[简体中文](../zh-CN/business-archives.md) · [English](../en/business-archives.md) · [日本語](../ja/business-archives.md) · [한국어](../ko/business-archives.md) · **Français** · [Deutsch](../de/business-archives.md) · [Español](../es/business-archives.md) · [Português (BR)](../pt-BR/business-archives.md) · [Русский](../ru/business-archives.md)

# Archives d’orchestration

## Exporter

Sur le canevas de l’usine, sélectionnez des unités de production pour créer un ZIP. Une activité peut aussi être exportée seule en TAR. L’archive Web contient la définition portable, les enregistrements métier, les pièces jointes et les données des ressources configurées. Elle échappe au masquage général et à la revue par modèle. La cible utilise ses propres connexions et démarre avec de nouvelles sessions et files d’attente.

Les identifiants du Vault sont retirés. Dans les formats pris en charge, les valeurs et références connues sont remplacées par des marqueurs. Les demandes et les identifiants aléatoires des emplacements restent dans le paquet. **Le fichier n’est pas chiffré.** Les données métier peuvent contenir des secrets absents du Vault. Ne le transmettez qu’à des destinataires autorisés.

## Importer et valider

1. Déposez le ZIP ou le TAR dans l’application Web cible. Le service vérifie la structure, les fichiers et leurs sommes de contrôle. Pour un transfert fractionné, il contrôle chaque fragment puis le SHA-256 de l’ensemble reconstitué.
2. Si la restauration nécessite des identifiants, l’importation s’arrête sur une fiche. Ne saisissez ceux de la cible que si vous faites confiance à la source. Après vérification et écriture dans le Vault cible, les valeurs sont réinsérées dans les données restaurées. Le fichier envoyé reste intact. Les valeurs nécessaires uniquement à l’exécution peuvent attendre la fin de l’installation.
3. Si la substitution crée des clés JSON en double, corrigez la valeur dans la fiche rouverte. Pour reprendre un transfert interrompu, choisissez le même fichier. Après expiration, recommencez l’envoi et la saisie.
4. Reliez les ressources et configurez l’environnement. Depuis une unité, ouvrez la recette, indiquez les paramètres et les matières puis lancez-la. Le panneau ouvert conserve les valeurs de départ pour consulter le résultat. Après fermeture ou actualisation, rétablissez les mêmes entrées et liaisons Registry.

Le redémarrage du service ou la consultation du résultat relance les travaux en file. Tous les membres du ZIP doivent réussir avant l’activation de l’ensemble et la réouverture des connexions précédemment actives. Une simple copie d’un secret d’un autre membre garde un lien séparé vers le Vault pour permettre un futur export sans accorder de droits à l’Operator.

Avant validation, un administrateur peut annuler l’importation. Les unités sont archivées et masquées, les tests en cours ou en attente sont annulés et les connecteurs désactivés. Réessayez si l’arrêt a été interrompu. Les effets externes restent acquis. Après validation, ce retour arrière est indisponible.

## Limites de restauration

Git permet la substitution dans les contenus et messages de commit. Un secret connu dans un nom de fichier ou de branche, ou dans une identité Git, bloque l’export. PostgreSQL vérifie une signature de confiance ou une empreinte fixée localement. La signature est obligatoire pour une Machine gérée. Les champs COPY texte sont pris en charge. Déplacez les secrets des définitions SQL et des objets volumineux avant l’export. Pour un instantané cohérent, bloquez les écritures et restaurez dans une base vide ou un espace isolé.

[Guides](README.md) · [CLI et sauvegardes](cli.md) · [Ressources de données](business-data-resources.md)
