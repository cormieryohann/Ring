---
name: maquette
description: "Ring, étape 2 : construit une maquette front-end cliquable, sans back-end, à partir de la spec approuvée."
argument-hint: "<numéro du projet>"
disable-model-invocation: true
---

# Maquette : montrer avant de construire

Projet : $ARGUMENTS

Lis d'abord `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`. Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous.

1. **Porte.** Lance `RING garde maquette <projet>`. Si l'étape est verrouillée, donne la raison et arrête-toi. Sans numéro de projet, passe par `RING statut`.
2. **Contexte.** Lis le projet, la spec et, si elle existe, l'issue `ring:maquette` avec ses commentaires.

   Si le produit n'a pas d'interface, propose de sauter l'étape : crée l'issue `ring:maquette` avec le corps « Sans objet : <raison> », puis va au point 7.
3. **Direction visuelle.** S'il existe déjà une interface ou une charte, respecte-la. Sinon, propose deux ou trois directions réellement différentes (ambiance, densité, navigation) et laisse l'humain choisir avant de construire tous les écrans.
4. **Construction.** Le dépôt doit être propre ; sinon demande quoi faire des modifications. Crée ou reprends la branche `ring/maquette-<projet>` depuis la branche par défaut à jour, puis travaille dans `maquettes/<projet>/`.

   - HTML, CSS et JavaScript simples : `index.html` s'ouvre par double-clic, sans installation.
   - **Front-end uniquement.** Aucun serveur, aucune requête réseau, aucun secret. Les données sont fictives et regroupées dans `donnees.js`.
   - Tous les écrans de la spec, reliés par une vraie navigation. Les actions modifient l'état en mémoire pour que les parcours se jouent en entier.
   - Les états vide, chargement et erreur sont accessibles depuis un sélecteur discret, réservé à la maquette.
   - Lisible sur mobile et sur ordinateur, utilisable au clavier, contrastes suffisants.
   - Chaque écran a un identifiant stable (`E1`, `E2`…), affiché dans le sélecteur : les tickets s'y référeront.
5. **Vérification.** Ouvre la maquette dans un navigateur si tu en as un et joue chaque parcours de la spec. Corrige les erreurs de console et les liens morts. Sans navigateur, dis clairement que ce contrôle n'a pas été fait.
6. **Présentation.** Commite et pousse la branche. Crée ou mets à jour l'issue `ring:maquette`, rattachée au projet :

   ```markdown
   ## Où la voir         (branche, dossier et SHA complet du commit)
   ## Écrans             (identifiant, nom, parcours et règles couverts)
   ## Choix d'interface
   ## Écarts avec la spec
   ```

   Montre-la à l'humain et recueille ses retours. Pour chaque retour : corrige, commite, pousse, puis mets à jour le SHA. Si un retour change une règle ou un parcours, il faut aussi corriger la spec et la faire réapprouver : préviens avant de le faire.
7. **Validation.** Quand l'humain est satisfait, lance `RING approuver <numéro de la maquette>`.
8. Indique la suite : `/ring:tickets <projet>`.

La branche de la maquette n'est jamais fusionnée : c'est une référence visuelle, pas du code de production. Reviens à la branche de départ à la fin.
