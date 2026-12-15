---
name: maquette
description: "Ring, étape 2 : construit une maquette front-end cliquable, sans back-end, à partir de la spec approuvée, avec Impeccable pour le design."
argument-hint: "[dépôt] <numéro du projet>"
disable-model-invocation: true
---

# Maquette : montrer avant de construire

Projet : $ARGUMENTS

Lis d'abord `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`, puis applique sa section « Choisir le dépôt ». Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous. Une fois le dépôt choisi, `RING` porte aussi `-C "<chemin du dépôt>"`.

**Design avec [Impeccable](https://impeccable.style).** Le skill `impeccable` donne à la maquette son niveau de design : contexte produit, choix d'une direction, critique et finitions. Ses commandes s'écrivent `impeccable <commande>` ci-dessous. S'il n'est pas disponible dans la session, propose à l'humain de l'installer : `/plugin marketplace add pbakaus/impeccable`, puis `/plugin`, Discover, Impeccable, et relancer Claude Code avant de reprendre `/ring:maquette`. S'il préfère s'en passer, continue sans et dis-le dans l'issue. Le détecteur `npx --yes impeccable detect` fonctionne même sans le skill.

1. **Porte.** Lance `RING garde maquette <projet>`. Si l'étape est verrouillée, donne la raison et arrête-toi. Sans numéro de projet, passe par `RING statut`.
2. **Contexte.** Lis le projet, la spec et, si elle existe, l'issue `ring:maquette` avec ses commentaires.

   Si le produit n'a pas d'interface, propose de sauter l'étape : crée l'issue `ring:maquette` avec le corps « Sans objet : <raison> », puis va au point 8.
3. **Branche.** Le dépôt doit être propre ; sinon demande quoi faire des modifications. Crée ou reprends la branche `ring/maquette-<projet>` depuis la branche par défaut à jour. Tout ce qui suit, y compris les fichiers d'Impeccable, s'écrit sur cette branche.
4. **Direction visuelle.**

   - Si `PRODUCT.md` manque, lance `impeccable init` en lui transmettant ce que dit déjà la spec : public, objectifs, plateforme, contraintes, vocabulaire. L'humain n'a qu'à compléter ce qui manque.
   - S'il existe déjà une interface ou une charte, enregistre-la avec `impeccable document` (`DESIGN.md`) et respecte-la.
   - Sinon, demande à `impeccable` deux ou trois directions réellement différentes (ambiance, densité, navigation) pour l'écran central de la spec, et laisse l'humain choisir avant de construire tous les écrans.

   Sans Impeccable, applique les mêmes règles à la main : respecte l'existant, sinon propose deux ou trois directions et fais choisir.
5. **Construction.** Travaille dans `maquettes/<projet>/`. Impeccable construit et affine les écrans, mais dans ce cadre :

   - HTML, CSS et JavaScript simples : `index.html` s'ouvre par double-clic, sans installation ni étape de build.
   - **Front-end uniquement.** Aucun serveur, aucune requête réseau, aucun secret : pas de police ni de bibliothèque chargée depuis un CDN, seulement des polices système ou des fichiers copiés dans le dossier. Les données sont fictives et regroupées dans `donnees.js`.
   - Tous les écrans de la spec, reliés par une vraie navigation. Les actions modifient l'état en mémoire pour que les parcours se jouent en entier.
   - Les états vide, chargement et erreur sont accessibles depuis un sélecteur discret, réservé à la maquette.
   - Lisible sur mobile et sur ordinateur, utilisable au clavier, contrastes suffisants.
   - Chaque écran a un identifiant stable (`E1`, `E2`…), affiché dans le sélecteur : les tickets s'y référeront.
6. **Vérification.**

   - **Critique.** Passe `impeccable critique` sur les écrans principaux, traite ce qui compte, puis `impeccable polish`. Ces passes ne changent ni les parcours ni les règles de la spec.
   - **Détecteur.** Lance `npx --yes impeccable detect maquettes/<projet>/`. Code 0 : aucun constat ; code 2 : corrige chaque constat, ou garde un choix voulu et justifie-le dans l'issue ; code 1 : le scan a échoué, dis-le.
   - **Parcours.** Ouvre la maquette dans un navigateur si tu en as un et joue chaque parcours de la spec. Corrige les erreurs de console et les liens morts. Sans navigateur, dis clairement que ce contrôle n'a pas été fait.
7. **Présentation.** Commite et pousse la branche, avec les fichiers d'Impeccable (`PRODUCT.md`, `DESIGN.md`, `.impeccable/`). Crée l'issue de la maquette avec `RING creer maquette "<titre>" --parent <projet> --corps <fichier>`, ou mets à jour celle qui existe avec `RING modifier <maquette> --corps <fichier>` :

   ```markdown
   ## Où la voir         (branche, dossier et SHA complet du commit)
   ## Écrans             (identifiant, nom, parcours et règles couverts)
   ## Choix d'interface  (direction retenue, DESIGN.md s'il existe)
   ## Contrôle du design (critique, résultat du détecteur, choix gardés malgré un constat, ou ce qui n'a pas été fait)
   ## Écarts avec la spec
   ```

   Montre-la à l'humain et recueille ses retours. Pour un retour visuel, prends la commande ciblée d'Impeccable (`polish`, `layout`, `typeset`, `colorize`, `quieter`, `bolder`, `clarify`…). Pour chaque retour : corrige, relance le détecteur, commite, pousse, puis mets à jour le SHA. Si un retour change une règle ou un parcours, il faut aussi corriger la spec et la faire réapprouver : préviens avant de le faire.
8. **Validation.** Quand l'humain est satisfait, lance `RING approuver <numéro de la maquette>`.
9. Indique la suite : `/ring:tickets <projet>`.

La branche de la maquette n'est jamais fusionnée : c'est une référence visuelle, pas du code de production. Reviens à la branche de départ à la fin.
