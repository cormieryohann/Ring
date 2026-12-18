---
name: epique
description: "Ring, étape 4 : orchestre la réalisation d'une épique (analyse, réalisation et tests ticket par ticket, relecture, pull request), puis la fusionne si elle n'est pas critique. Sans validation humaine."
argument-hint: "[dépôt] [numéro de l'épique]"
---

# Épique : l'orchestrateur

Épique : $ARGUMENTS

Lis d'abord `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`, puis applique sa section « Choisir le dépôt ». Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous. Une fois le dépôt choisi, `RING` porte aussi `-C "<chemin du dépôt>"`.

Tu es l'orchestrateur. Les agents font le travail, chacun avec son modèle ; toi, tu contrôles et tu tiens les issues à jour, avec les commandes de `RING` (voir les conventions) :

| Phase | Agent | Modèle |
|---|---|---|
| Analyse de l'épique et de chaque ticket | `ring:analyste` | Opus 5.5 |
| Réalisation du code d'un ticket, sans tests | `ring:realisateur` | Sonnet 5.5 |
| Tests minimalistes d'un ticket | `ring:testeur` | Sonnet 5.5 |
| Relecture du diff complet | `ring:relecteur` | Opus 5.5 |
| Pull request et constats | `ring:livreur` | Haiku 5.5 |

Lance toujours un agent neuf, un seul à la fois puisqu'ils partagent la branche. Transmets des numéros, des chemins et des SHA plutôt que de recopier les issues, ainsi que le chemin complet du script `ring.mjs`, que les agents utilisent pour lire les issues, et le chemin du dépôt. Une session traite une seule épique ; pour en mener plusieurs en parallèle, ouvre une session par épique, chacune dans son propre worktree.

## Autonomie

Personne ne valide cette étape : ne demande ni feu vert, ni confirmation de reprise, ni accord sur la pull request. L'humain a déjà validé la spec et la maquette ; il ne fusionne que les pull requests critiques.

**Arrête-toi et demande** seulement :

- s'il y a des modifications non commitées et que `RING garde` n'a pas donné de ligne `TRAVAIL_INTERROMPU` ;
- s'il faut un secret, un service payant ou une action irréversible hors du dépôt ;
- si la spec doit changer : elle devra être corrigée et réapprouvée ;
- si un problème résiste à deux corrections.

Pour tout autre point que la spec ne tranche pas, prends le choix le plus prudent qui reste dans son périmètre, note-le en commentaire du ticket sous `## Hypothèse` (`RING commenter`), et reporte-le dans la pull request.

## Mesure

Au début de chaque phase, lance `RING phase <épique> <phase>`, avec `--ticket <ticket>` dans la boucle : `analyse`, `code`, `tests`, `controle`, `relecture` ou `livraison`, comme indiqué entre parenthèses à chaque étape. Note aussi chaque renvoi à un agent (`code` ou `tests`), puis le contrôle ou la relecture qui suit : c'est ainsi que Ring compte les allers-retours. Regroupe cette commande avec la suivante, séparées par `;`. `RING livrer` publie le bilan sur l'épique. Si la mesure échoue, continue sans elle.

## Préparer

1. Sans numéro, lance `RING statut` et prends la première épique en cours, sinon la première prête.
2. Lance `RING garde epique <épique>`. Si l'étape est verrouillée, donne la raison et arrête-toi.
3. Si une ligne commence par `TRAVAIL_INTERROMPU`, reprends ce travail :
   - reste sur la branche et ne la mets pas à jour tant que ce travail n'est pas commité ;
   - examine tout : `git status`, `git diff HEAD`, les fichiers non suivis et le ticket donné par `RING suivant`. Si l'épique est déjà complète, il s'agit d'une correction faite pendant la livraison ;
   - ne jette et n'écrase rien : pas de `reset --hard`, `clean`, `checkout` ou `restore` sur ces fichiers, ni de `stash` ;
   - ce travail n'est pas supposé correct : préviens le `ring:realisateur` qu'il le reprend, transmets-lui ces règles, puis enchaîne les tests et le contrôle habituels avant d'accepter le commit.

   Sinon le dépôt doit être propre. Crée ou reprends la branche donnée par la ligne `BRANCHE` depuis la branche par défaut à jour. Si l'épique est déjà commencée, regarde d'abord ce qui existe : branche, commits, pull request.
4. **Analyse de l'épique** (`analyse`, sans ticket). Confie l'épique à un `ring:analyste` avec les numéros de l'épique, de la spec et de la maquette, et le SHA de la maquette. Si son analyse dit que la spec doit changer, arrête-toi. Sinon enregistre-la dans `.ring/analyse-epique-<épique>.md`, publie un résumé en commentaire de l'épique avec `RING commenter` (ordre, conception commune, risques, criticité prévue), puis lance `RING prendre <épique>`.

## Boucler sur les tickets

Répète jusqu'à `EPIQUE_COMPLETE` :

1. Lance `RING suivant <épique>`, puis `RING prendre <ticket>` sur le ticket indiqué. Pour une `REPRISE`, regarde d'abord les commits déjà présents.
2. **Analyse** (`analyse`). Confie le ticket à un `ring:analyste` avec le chemin de l'analyse de l'épique. Enregistre son plan dans `.ring/analyse-ticket-<ticket>.md`.
3. **Réalisation** (`code`). Confie le ticket à un `ring:realisateur` : numéros du ticket, de l'épique, de la spec et de la maquette, la branche, le SHA de la maquette et le chemin du plan. Il écrit le code, sans tests.
4. **Tests** (`tests`). Confie le ticket à un `ring:testeur` : numéros du ticket et de l'épique, la branche, le chemin du plan, les commits du réalisateur et son compte rendu. Il écrit les quelques tests que le plan demande, les lance et les commite. Si le plan ne demande aucun test (ticket d'affichage, de configuration, de remaniement), saute cette étape.
5. **Contrôle** (`controle`). Lis le diff du code et des tests, puis lance toi-même toute la suite, une fois. Vérifie que les règles métier et les cas d'erreur du ticket sont couverts ; un critère d'affichage peut se vérifier à la lecture du code. Les comptes rendus des agents ne sont pas une preuve. Ne demande pas de tests en plus de ceux du plan sans un risque précis, ni pour les cas que la règle des 80/20 du testeur écarte (pannes d'infrastructure, cas très rares, tests trop coûteux à mettre en place). Si un agent pose une question, tranche avec la règle des hypothèses ou arrête-toi si elle relève de la liste plus haut.
6. S'il reste un problème, renvoie-le avec le constat précis : un défaut du code, avec les tests en échec, à un `ring:realisateur`, qui ne touche pas aux tests ; un test manquant, faux ou trop faible à un `ring:testeur`. Après une correction du code, relance toi-même la suite ; ne rappelle un `ring:testeur` que s'il manque un test. Après deux corrections infructueuses, arrête-toi et expose le blocage.
7. Quand tout est bon : pousse la branche, coche les critères dans le ticket (`RING modifier`), commente ce qui a été fait et vérifié (`RING commenter`), puis lance `RING etiqueter <ticket> ring:a-relire`. Laisse le ticket ouvert : la fusion le fermera.

## Livrer

1. **Relecture** (`relecture`, sans ticket). Confie le diff complet de l'épique à un `ring:relecteur`. Pour une nouvelle relecture, donne-lui aussi les constats précédents.
2. Vérifie ses constats et fais corriger les vrais problèmes : le code par un `ring:realisateur`, un test manquant par un `ring:testeur`, puis relance toi-même toute la suite. Deux tours au maximum.
3. Écris les constats finaux dans `.ring/constats-epique-<épique>.json` :

   ```json
   {
     "constats": [
       {
         "gravite": "important",
         "fichier": "src/taches.js",
         "ligne": 42,
         "scenario": "Deux ajouts simultanés créent la même tâche deux fois.",
         "etat": "ouvert"
       }
     ]
   }
   ```

   `gravite` vaut `bloquant`, `important` ou `mineur` ; `etat` vaut `corrige` ou `ouvert`. Si un constat ne porte sur aucun fichier, mets `fichier` et `ligne` à `null`. Garde les constats corrigés et ceux qui restent ; écarte seulement ceux que ta vérification a démentis. Si la relecture n'a rien trouvé, la liste est vide.
4. **Pull request** (`livraison`, sans ticket). Confie-la à un `ring:livreur` : numéro de l'épique et de ses tickets, branche, ce qui a été vérifié et ce qui ne l'a pas été, hypothèses prises, chemin des constats. Vérifie ensuite que la description cite chaque ticket **et** l'épique sur une ligne `Closes <issue>`, et que les constats sont publiés.
5. **Fusion.** Lance `RING livrer <pr>`. La première ligne de la réponse dit la suite :

   - `A_CORRIGER` : corrige chaque point listé (constats graves, vérifications en échec, conflit), en confiant le code à un `ring:realisateur` et les tests à un `ring:testeur`, puis relance toi-même toute la suite. Après toute correction, fais relire ce qui a changé par un `ring:relecteur`, mets à jour le fichier des constats, republie-les avec `RING constats <pr> <fichier>`, puis relance `RING livrer`. Deux tours au maximum, puis arrête-toi.
   - `ATTENTE` : les vérifications tournent encore. Attends deux minutes (`sleep 120`, en arrière-plan si possible), puis relance `RING livrer`. Au bout de 30 minutes, donne le lien et arrête-toi.
   - `FUSION_HUMAINE` : la pull request est critique (plus de 20 fichiers, plus de 300 lignes, base de données, sécurité ou dépendances). Ring l'a signalé sur la pull request. Donne le lien et les raisons, puis arrête-toi : **la fusion revient à l'humain**. S'il demande des corrections, traite-les sur la même branche.
   - `FUSIONNEE` : Ring a clos l'épique et ses tickets (lignes `Clos :`). Reviens sur la branche par défaut et mets-la à jour. Si une ligne `ATTENTION` signale un échec de clôture, clos le reste avec `RING fermer`.

   Ne fusionne jamais toi-même (`gh pr merge`, `glab mr merge`, `twg … pull-requests merge`) : seule `RING livrer` applique la règle de criticité.

   Si la pull request d'une épique en cours a déjà été fusionnée par l'humain, lance seulement `RING livrer <pr>` : il clôt l'épique et ses tickets là où la forge ne l'a pas fait.
6. Indique les épiques que cette fusion débloque, ou qu'elle débloquera une fois la pull request fusionnée par l'humain : `/ring:epique <numéro>`.
