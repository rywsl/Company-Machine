[简体中文](../zh-CN/prompt-evaluation.md) · [English](../en/prompt-evaluation.md) · [日本語](../ja/prompt-evaluation.md) · [한국어](../ko/prompt-evaluation.md) · **Français** · [Deutsch](../de/prompt-evaluation.md) · [Español](../es/prompt-evaluation.md) · [Português (BR)](../pt-BR/prompt-evaluation.md) · [Русский](../ru/prompt-evaluation.md)

# Évaluer les instructions

## Vérification hors ligne

Depuis la racine du projet, exécutez ces commandes sans identifiants de modèle. Elles ne contactent aucun fournisseur.

```bash
bun run prompt:index --check
bun run prompt:audit
bun run prompt:inspect --id operator.diagnose
bun run prompt:dependencies --id operator.diagnose
bun run prompt:render --scenario operator.throttled --all-locales
bun run eval:prompt --scenario operator.throttled --scenario foreman.repeatable-mode --all-locales
```

Comparez les entrées dans les neuf langues, les variables, les rôles, les actions autorisées et les conditions d’arrêt. Pour le français seul, remplacez `--all-locales` par `--locale fr-FR`. La langue des instructions est indépendante de l’interface. Elle s’applique aux tours suivants.

Chaque modèle, y compris les instructions de rôle, les compétences et les contrats techniques, doit fournir les neuf traductions avec les mêmes variables et références. Une traduction manquante fait échouer la validation. Si le scénario ne fournit pas d’exemple dans la langue choisie, l’évaluateur teste les instructions dans cette langue avec l’exemple anglais. Modifiez les sources YAML. Après un ajout ou déplacement, lancez `bun run prompt:index` pour régénérer l’index et les compétences.

## Interpréter les résultats

Le scénario vérifie que l’Operator ayant épuisé les tentatives transmet au Foreman le point de reprise et le délai. Filtrer par rôle conserve tous les participants des scénarios collaboratifs. La vérification des programmes de niveau L4 exige Docker ou Podman et l’image spécifiée.

```bash
bun test --no-env-file ./tools/prompt-audit.test.ts ./tools/prompt-scenarios.test.ts ./tools/prompt-execution.test.ts ./tools/prompt.test.ts
bun run eval:prompt --compare HEAD --scenario operator.throttled --all-locales
```

Un essai réel exige explicitement `--live` et peut être facturé. Vérifiez le budget, le contenu envoyé, le modèle ACP et les autorisations. Transmettez les identifiants au processus via un gestionnaire de secrets, sans les enregistrer dans le dépôt. Le Harness tourne sur l’hôte avec une boîte de réception simulée.

Commencez par `summary.json` dans le dossier d’exécution sous `output/prompt-evals/`. `pass` valide les assertions prévues, `fail` signale un écart et `unavailable` une preuve ou un environnement manquant. Une simulation réussie ne démontre pas le comportement du modèle réel.

[Guides](README.md) · [ACP](runtime.md) · [English](../en/prompt-evaluation.md) · [简体中文](../zh-CN/prompt-evaluation.md)
