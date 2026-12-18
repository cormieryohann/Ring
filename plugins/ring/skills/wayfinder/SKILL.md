---
name: wayfinder
description: "Ring, étape 1 : transforme une idée en décisions prises une par une avec l'humain, puis en spec approuvée."
argument-hint: "[dépôt] <idée> ou <numéro du projet>"
---

# Wayfinder : de l'idée à la spec

Demande : $ARGUMENTS

Lis d'abord `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`, puis applique sa section « Choisir le dépôt ». Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous. Une fois le dépôt choisi, `RING` porte aussi `-C "<chemin du dépôt>"`.

Cette étape produit des décisions et une spec, jamais de code.

Dans un espace qui contient plusieurs dépôts, une idée peut viser un logiciel qui n'a pas encore de dépôt. Si aucun dépôt n'est désigné, ou si celui qui est désigné est `INTROUVABLE`, propose de le créer comme le disent les conventions. Fais valider le nom du dépôt par l'humain avant de le créer.

- La demande est un numéro de projet : va à « Avancer ».
- La demande est une idée : va à « Tracer la carte ». Si c'est un bug ou un petit ajustement d'un logiciel existant, sans choix de produit à faire, propose plutôt `/ring:correction <description>`.
- La demande est vide : lance `RING statut`, puis demande quelle idée explorer ou quel projet reprendre.

## Tracer la carte

1. Lance `RING init`. Si Ring n'est pas configuré dans ce dépôt, lance le skill `ring:setup`, puis reprends. En cas d'autre échec, explique la correction à faire et arrête-toi.
2. Explore le dépôt : ce qui existe déjà est un fait, pas une question.
3. **Fixe la destination.** Demande à l'humain pour qui est le produit, quel problème il règle et à quoi on saura que c'est réussi. Reformule en deux phrases et fais-les confirmer.
4. **Balaye en largeur** avant de creuser : utilisateurs et droits, parcours, données, écrans, intégrations, contraintes techniques, sécurité et données personnelles, exploitation, hors périmètre. Repère ce qui reste à trancher.
5. Crée l'issue du projet avec `RING creer projet "<titre>" --corps <fichier>`, ce corps :

   ```markdown
   ## Destination
   ## Décisions prises
   ## Encore flou
   ## Hors périmètre
   ```

6. Crée une décision par question **déjà formulable précisément** : `RING creer decision "<question>" --parent <projet> [--bloque-par <décisions>] --corps <fichier>`. Son corps contient `## Question`, `## Options` et `## Recommandation`. Ce qui n'est pas encore formulable va dans « Encore flou » : ne le découpe pas d'avance.

   Si tout est déjà clair, ne crée aucune décision et passe à « Écrire la spec ».
7. Montre la carte, puis propose de commencer à trancher.

## Avancer

1. Lance `RING statut <projet>` et lis le projet avec `RING lire <projet>`. Si toutes les décisions sont prises, va à « Écrire la spec ».
2. Choisis la première décision prête (ou celle que l'humain désigne) et marque-la comme commencée avec `RING prendre <décision>`. Si elle est assignée à quelqu'un d'autre, prends la suivante.
3. Prépare le terrain : lis la décision et celles qui lui sont liées avec `RING lire`. Si un fait manque, cherche-le, au besoin avec un sous-agent.
4. Pose la question à l'humain et creuse jusqu'à obtenir une réponse sans ambiguïté. Pour une question d'apparence ou de navigation, note la préférence et laisse la maquette trancher.
5. Enregistre : `RING fermer <décision> --commentaire <fichier>`, avec un commentaire `## Réponse` (choix, raison, options écartées), puis une ligne dans « Décisions prises » du projet avec le lien (`RING modifier <projet> --corps <fichier>`).
6. Mets la carte à jour : ce qui est devenu formulable sort de « Encore flou » et devient une décision ; ce qui dépasse la destination va dans « Hors périmètre » ; une décision rendue caduque est close avec l'explication.
7. Propose la décision suivante. Après quatre ou cinq décisions, conseille plutôt de reprendre dans une nouvelle session avec `/ring:wayfinder <projet>` : rien ne sera perdu.

## Écrire la spec

À faire quand aucune décision n'est ouverte et que « Encore flou » est vide.

1. Synthétise uniquement ce qui a été décidé. S'il manque quelque chose, crée la décision au lieu de combler le trou.
2. Crée la spec avec `RING creer spec "<titre>" --parent <projet> --corps <fichier>`, ou mets à jour celle qui existe avec `RING modifier <spec> --corps <fichier>` :

   ```markdown
   ## Problème
   ## Solution
   ## Utilisateurs et droits
   ## Parcours            (numérotés P1, P2… : en tant que…, je veux…, afin de…)
   ## Règles métier       (numérotées R1, R2… avec les cas limites)
   ## Données
   ## Écrans attendus     (numérotés, avec leurs états vide, chargement et erreur)
   ## Choix techniques
   ## Stratégie de test
   ## Hors périmètre
   ```

   Chaque parcours et chaque règle doit être vérifiable. Pas de chemins de fichiers : ils se périment.
3. Donne le lien et résume les points qui engagent le plus. Demande ce qu'il faut corriger et itère.
4. Quand l'humain est satisfait, lance `RING approuver <numéro de la spec>`.
5. Indique la suite : `/ring:maquette <projet>`.
