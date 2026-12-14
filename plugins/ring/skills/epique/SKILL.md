---
name: epique
description: "Ring, étape 4 : réalise les tickets d'une épique dans l'ordre des dépendances, avec tests et relecture, puis ouvre une pull request."
argument-hint: "<numéro de l'épique>"
disable-model-invocation: true
---

# Épique : réaliser, ticket par ticket

Épique : $ARGUMENTS

Lis d'abord `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`. Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous.

Tu es le chef d'orchestre : les agents `ring:realisateur` et `ring:relecteur` font le travail, tu contrôles et tu tiens GitHub à jour. Une session traite une seule épique. Pour en mener plusieurs en parallèle, l'humain ouvre une session par épique, chacune dans son propre worktree.

## Préparer

1. Sans numéro, lance `RING statut` et demande quelle épique prendre.
2. Lance `RING garde epique <épique>`. Si l'étape est verrouillée, donne la raison et arrête-toi.
3. Lis l'épique, ses tickets, la spec et la maquette. Si l'épique est déjà assignée, demande s'il s'agit d'une reprise avant de continuer.
4. Le dépôt doit être propre ; sinon demande quoi faire des modifications. Crée ou reprends la branche `ring/epique-<épique>` depuis la branche par défaut à jour.
5. Résume à l'humain l'ordre des tickets et les points à risque, et demande le feu vert. Puis assigne l'épique avec `--add-assignee @me`.

## Boucler sur les tickets

Répète jusqu'à `EPIQUE_COMPLETE` :

1. Lance `RING suivant <épique>` et assigne le ticket indiqué. Pour une `REPRISE`, regarde d'abord les commits déjà présents.
2. Confie-le à un agent `ring:realisateur` neuf, un seul à la fois puisqu'ils partagent la branche. Transmets les numéros du ticket, de l'épique, de la spec et de la maquette, la branche et le SHA de la maquette. Ne recopie pas leur contenu.
3. Contrôle toi-même : lis le diff, lance les tests et vérifie chaque critère d'acceptation. Le compte rendu de l'agent n'est pas une preuve.
4. S'il reste un problème, renvoie-le à l'agent avec le constat précis. Après deux corrections infructueuses, arrête-toi et expose le blocage à l'humain.
5. Quand tout est bon : pousse la branche, coche les critères dans le ticket, commente ce qui a été fait et vérifié, puis ajoute le label `ring:a-relire`. Laisse le ticket ouvert : la fusion le fermera.

**Arrête-toi et demande** si la spec est ambiguë ou contredite par le code, si une décision de produit manque, ou s'il faut un secret, un service payant ou une action irréversible. Note la réponse en commentaire du ticket. Si elle modifie la spec, celle-ci doit être corrigée et réapprouvée.

## Livrer

1. Lance toute la suite de tests, puis confie le diff complet de l'épique à un agent `ring:relecteur`.
2. Vérifie ses constats et fais corriger les vrais problèmes par un `ring:realisateur`. Deux tours au maximum, puis signale ce qui reste.
3. Ouvre la pull request vers la branche par défaut : ce qui change pour l'utilisateur, comment l'essayer, ce qui a été vérifié, ce qui ne l'a pas été. Ajoute une ligne `Closes #N` pour chaque ticket **et** pour l'épique.
4. Donne le lien et arrête-toi. **La relecture finale et la fusion reviennent à l'humain.** S'il demande des corrections, traite-les sur la même branche.
5. Indique les épiques que cette fusion débloquera.
