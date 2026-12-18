---
name: correction
description: "Ring, circuit court : corrige un bug ou fait un petit ajustement sur un logiciel existant, sans spec, maquette ni découpage, puis livre la pull request. À utiliser quand l'humain demande à Ring une petite correction."
argument-hint: "[dépôt] <description du problème> ou <numéro de l'issue>"
---

# Correction : le circuit court

Demande : $ARGUMENTS

Lis d'abord `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`, puis applique sa section « Choisir le dépôt ». Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous. Une fois le dépôt choisi, `RING` porte aussi `-C "<chemin du dépôt>"`.

Une correction, c'est une issue, une branche et une pull request. Tu cadres, tu écris le test et tu contrôles ; un `ring:realisateur` corrige, un `ring:relecteur` relit. Lance chaque agent neuf, un seul à la fois, et transmets-lui le chemin du dépôt et celui de `ring.mjs`.

## Est-ce une correction ?

**Oui** : un bug, une régression, un texte, un petit ajustement d'un écran ou d'une règle qui existe déjà.

**Non** : un nouvel écran, un nouveau parcours, un choix de produit à faire, ou un changement qui contredit une spec approuvée. Dis pourquoi, propose `/ring:wayfinder <idée>` et arrête-toi. La même règle vaut en cours de route : si la correction se met à demander un choix de produit, arrête-toi, garde la branche et explique ce que tu as trouvé.

## Autonomie

L'humain a lancé la correction : ne demande ni feu vert, ni accord sur la pull request. Arrête-toi et demande seulement :

- si le résultat attendu est ambigu et que ni le code, ni une spec ne le tranchent ;
- s'il y a des modifications non commitées et que `RING garde` n'a pas donné de ligne `TRAVAIL_INTERROMPU` ;
- s'il faut un secret, un service payant ou une action irréversible hors du dépôt ;
- si un problème résiste à deux corrections.

## Mesure

Au début de chaque phase, lance `RING phase <issue> <phase>`, indiquée entre parenthèses dans les titres ci-dessous, y compris à chaque renvoi au `ring:realisateur` (`code`) et au contrôle qui suit. Regroupe cette commande avec la suivante, séparées par `;`. `RING livrer` publie le bilan sur l'issue. Si la mesure échoue, continue sans elle.

## 1. Cadrer

1. Selon la demande :
   - **vide** : lance `RING statut`, montre les corrections ouvertes et demande laquelle reprendre, ou quoi corriger ;
   - **un numéro d'issue** : lance `RING garde correction <issue>`. Si l'issue n'est pas une correction Ring, lance `RING adopter <issue>` ; s'il refuse, donne la raison et arrête-toi. Puis lis-la avec `RING lire <issue>` ;
   - **une description** : continue, l'issue sera créée au point 4.

   Si Ring n'est pas configuré dans ce dépôt, lance le skill `ring:setup`, puis reprends.
2. Lis le code concerné et trouve la **cause**, pas seulement le symptôme. Reproduis le problème si c'est rapide.
3. Vérifie qu'aucune spec n'est contredite : `git log` sur le code concerné cite les tickets (`(#N)`). `RING lire` remonte du ticket à l'épique puis au projet, et `RING statut <projet>` donne sa spec. Sans ticket cité, passe.
4. Écris l'issue, courte :

   ```markdown
   ## Problème
   ## Résultat attendu
   ## Cause
   ```

   Nouvelle : `RING creer correction "<titre>" --corps <fichier>`. Déjà existante : ne remplace pas son texte, ajoute la cause et le résultat attendu avec `RING commenter`.
5. Si c'est un défaut introduit par un ticket Ring retrouvé au point 3, rattache-le à son épique avec `RING origine <issue> <épique>`. Dans le doute, ou pour un simple ajustement, ne le fais pas : ce lien sert à compter les bugs que chaque épique a laissés passer.
6. Lance `RING prendre <issue>`, puis `RING garde correction <issue>`, qui donne la ligne `BRANCHE`.
   - Avec une ligne `TRAVAIL_INTERROMPU`, reprends ce travail : examine `git status`, `git diff HEAD` et les fichiers non suivis, ne jette et n'écrase rien (ni `reset --hard`, ni `clean`, ni `checkout` ou `restore` sur ces fichiers, ni `stash`), et ne le suppose pas correct.
   - Sinon le dépôt doit être propre. Crée la branche depuis la branche par défaut à jour, ou reprends-la si elle existe, en regardant d'abord ses commits et sa pull request.

## 2. Prouver (`tests`)

Écris **un seul test**, qui échoue à cause du problème, en suivant les conventions de test du dépôt. Lance-le et vérifie qu'il échoue pour la bonne raison. Commite-le avec un message qui cite l'issue sous la forme `(#N)`, sans `Closes`.

N'écris pas de test pour de l'affichage pur ou un texte, s'il n'y a aucun outillage de test, ou si sa mise en place est plus longue que la correction. Dis-le alors dans la pull request.

## 3. Corriger (`code`)

Confie la correction à un `ring:realisateur` : numéro de l'issue, branche, cause trouvée et fichiers en jeu, et la commande qui lance le test s'il y en a un. Il corrige le code sans toucher au test.

## 4. Contrôler (`controle`)

Lis le diff, puis lance toi-même toute la suite, une fois. Le compte rendu de l'agent n'est pas une preuve. S'il reste un problème, renvoie le constat précis à un `ring:realisateur`. Après deux corrections infructueuses, arrête-toi et expose le blocage. Quand tout est bon, pousse la branche.

## 5. Relire (`relecture`)

Confie le diff complet à un `ring:relecteur` : numéro de l'issue, branche, et le fait qu'il s'agit d'une correction sans spec ni ticket. Vérifie ses constats, et fais corriger les vrais problèmes en **un seul tour** : le code par un `ring:realisateur`, le test par toi. Relance alors la suite, pousse, et fais relire ce qui a changé.

Écris les constats dans `.ring/constats-correction-<issue>.json`, au format de l'étape « Livrer » de `${CLAUDE_PLUGIN_ROOT}/skills/epique/SKILL.md`. Garde les constats corrigés et ceux qui restent ouverts ; la liste est vide si la relecture n'a rien trouvé.

## 6. Livrer (`livraison`)

1. Écris la description dans `.ring/pr-correction-<issue>.md` :

   ```markdown
   ## Problème corrigé
   ## Cause et correction
   ## Ce qui a été vérifié
   ## Ce qui ne l'a pas été

   Closes <issue>     (l'issue écrite comme Ring l'affiche : #12 ou PROJ-12)
   ```

2. Lance `RING pr <branche> --titre "<titre de l'issue>" --corps <fichier>`, puis `RING constats <pr> <fichier des constats>`, puis `RING etiqueter <issue> ring:a-relire`.
3. Lance `RING livrer <pr>`. La première ligne de la réponse dit la suite :
   - `A_CORRIGER` : corrige les points listés, fais relire ce qui a changé, republie les constats, puis relance. Une seule fois, puis arrête-toi et donne le lien.
   - `ATTENTE` : les vérifications tournent encore. Attends deux minutes (`sleep 120`, en arrière-plan si possible), puis relance. Au bout de 30 minutes, donne le lien et arrête-toi.
   - `FUSION_HUMAINE` : plus de 5 fichiers, plus de 100 lignes, base de données, sécurité ou dépendances. Donne le lien et les raisons, puis arrête-toi : **la fusion revient à l'humain**. Ne découpe pas la correction pour passer sous les seuils.
   - `FUSIONNEE` : Ring a clos l'issue (ligne `Clos :`). Reviens sur la branche par défaut et mets-la à jour. Si une ligne `ATTENTION` signale un échec de clôture, clos l'issue avec `RING fermer`.

   Ne fusionne jamais toi-même (`gh pr merge`, `glab mr merge`, `twg … pull-requests merge`).

   Si l'humain a déjà fusionné la pull request, lance seulement `RING livrer <pr>` : il clôt l'issue là où la forge ne l'a pas fait.
4. Termine en deux ou trois phrases : la cause, ce qui a changé, et l'état de la pull request avec son lien.
