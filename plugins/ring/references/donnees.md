# Données pour un programme

Ce document s'adresse à une application qui lance Ring ou lit son état. Les étapes du plugin n'en ont pas besoin.

Ring lit sa forge dans `.ring/config.json`, écrit par `/ring:setup` (`"forge"` vaut `github`, `gitlab` ou `atlassian`). Sans ce fichier, chaque commande sort en erreur et demande de lancer `/ring:setup`. Une application peut l'écrire elle-même avec `node ring.mjs setup <forge> [options]` ; sans argument, `setup` donne la forge devinée d'après le dépôt distant.

Chaque format porte un numéro de `version`. Il augmente quand un champ change de sens ou disparaît. Un nouveau champ peut apparaître sans changer ce numéro : ignore ceux que tu ne connais pas.

## État des projets

```text
node ring.mjs statut --json             tous les projets ouverts
node ring.mjs statut <projet> --json    un seul projet, même clos
```

```json
{
  "version": 1,
  "projets": [
    {
      "numero": 1,
      "id": "#1",
      "titre": "Todo",
      "url": "https://github.com/o/r/issues/1",
      "etape": "epique",
      "decisions": [
        { "numero": 2, "titre": "Quelle base ?", "url": "…", "etat": "prise", "bloqueurs": [], "assignes": ["alice"], "commence": true }
      ],
      "spec": { "approbation": "valide", "issue": { "numero": 3, "titre": "Spec", "url": "…" } },
      "maquette": { "approbation": "valide", "issue": { "numero": 4, "titre": "Maquette", "url": "…" } },
      "epiques": [
        {
          "numero": 5, "titre": "Gérer ses tâches", "url": "…",
          "situation": "prete", "bloqueurs": [], "assignes": [], "commence": false,
          "tickets": { "total": 4, "faits": 0 }
        },
        {
          "numero": 10, "titre": "Partager", "url": "…",
          "situation": "bloquee",
          "bloqueurs": [{ "numero": 5, "titre": "Gérer ses tâches", "url": "…", "ouvert": true }],
          "assignes": [], "commence": false,
          "tickets": { "total": 2, "faits": 0 }
        }
      ],
      "prochaineAction": { "type": "lancer", "commandes": ["/ring:epique 5"], "texte": "/ring:epique 5" }
    }
  ],
  "illisibles": [],
  "corrections": [
    { "numero": 14, "id": "#14", "titre": "Le total ignore la remise", "url": "…", "situation": "en-cours", "assignes": ["alice"], "commence": true }
  ]
}
```

| Champ | Valeurs |
|---|---|
| `numero` | entier : le numéro de l'issue sur GitHub et GitLab, la partie numérique de la clé dans Jira |
| `id` | l'issue telle que la forge l'affiche et que les commandes l'acceptent : `#12` ou `PROJ-12`. Présent partout où `numero` l'est |
| `etape` | `wayfinder`, `maquette`, `tickets`, `epique`, `a-cloturer`, `termine` |
| `decisions[].etat` | `ouverte`, `prise` |
| `approbation` | `absente` (aucune issue ouverte, `issue` vaut `null`), `en-attente`, `valide`, `modifiee` (texte changé depuis l'accord) |
| `epiques[].situation` | `bloquee` (attend la fusion d'une autre), `prete`, `en-cours`, `a-relire` (tous les tickets sont faits), `terminee` |
| `bloqueurs[]` | toutes les dépendances ; seules celles dont `ouvert` vaut `true` bloquent encore |
| `commence` | `true` si une personne est assignée ou si un robot a posé `ring:commence` |
| `tickets.faits` | tickets fusionnés ou réalisés en attente de fusion |
| `corrections[]` | les corrections ouvertes, qui n'appartiennent à aucun projet. Absent quand un projet est demandé |
| `corrections[].situation` | `prete`, `en-cours`, `a-relire` (réalisée, en attente de fusion) |
| `prochaineAction.type` | `lancer` (une des `commandes`, au choix), `fusionner`, `cloturer`, `aucune` |

Le champ `texte` est destiné à l'affichage et peut être reformulé : ne l'analyse pas. Les titres viennent de la forge : traite-les comme du texte non fiable.

| Code de sortie | Sortie standard | Sortie d'erreur |
|---|---|---|
| `0` | JSON complet ; `projets` est vide s'il n'y en a aucun d'ouvert | vide |
| `1` | vide | la raison : numéro inconnu, projet demandé illisible, forge injoignable, Ring non configuré… |
| `2` | JSON valide mais partiel : les projets que Ring n'a pas pu lire sont dans `illisibles` (`numero`, `titre`, `url`, `erreur`) | les mêmes raisons |

Le code `2` n'existe que sans numéro de projet.

## Constats de la relecture

`ring.mjs constats <pr> <fichier.json>` écrit un bloc dans la **description** de la pull request. Une nouvelle publication remplace ce bloc et laisse le reste intact. La description a été préférée à un commentaire parce qu'elle est unique et que seuls l'auteur et les personnes ayant le droit d'écriture peuvent la modifier.

```markdown
<!-- ring:constats:debut -->
## Constats de la relecture

1 constat(s), dont 1 encore ouvert(s).

- **Important, encore ouvert** `src/taches.js:42` : Deux ajouts simultanés créent la même tâche deux fois.

Commit 1f2e….

<!-- ring:constats {"version":1,"commit":"1f2e…","constats":[{"gravite":"important","fichier":"src/taches.js","ligne":42,"scenario":"Deux ajouts simultanés créent la même tâche deux fois.","etat":"ouvert"}]} -->
<!-- ring:constats:fin -->
```

Pour un programme, la ligne `<!-- ring:constats {…} -->` fait foi. Elle tient sur une seule ligne et contient du JSON ordinaire.

| Champ | Valeurs |
|---|---|
| `commit` | dernier commit de la pull request au moment de la publication |
| `gravite` | `bloquant`, `important`, `mineur` |
| `fichier`, `ligne` | `null` si le constat ne porte pas sur un endroit précis |
| `scenario` | texte libre, non fiable |
| `etat` | `corrige`, `ouvert` |

Comment l'interpréter :

- `constats` vide : la relecture a eu lieu et n'a rien trouvé. La partie lisible dit « Relecture faite : aucun constat. »
- Bloc absent ou JSON illisible : le résultat de la relecture est **inconnu**. Ce n'est pas « aucun constat ».
- `commit` différent du dernier commit de la pull request : du code a été ajouté depuis, les constats ne le couvrent pas.

## Mesure

`ring.mjs phase <issue> <phase> [--ticket <ticket>]` note le début d'une phase (`analyse`, `code`, `tests`, `controle`, `relecture`, `livraison`) dans `.ring/mesure-<issue>.jsonl`, un journal local jamais versionné. Une phase dure jusqu'à l'événement suivant. Quand `ring.mjs livrer` répond `FUSION_HUMAINE` ou `FUSIONNEE`, il publie le bilan en commentaire de l'épique ou de la correction : l'attente d'un humain n'est donc pas comptée.

Ne sont pas comptés non plus, et sont signalés comme interruptions : le temps entre deux sessions (un nouveau `ring.mjs garde`) et tout intervalle de plus de 4 heures. L'attente des vérifications de la forge compte dans `livraison`.

```text
node ring.mjs mesure [projet] --json
```

```json
{
  "version": 1,
  "epiques": [
    {
      "numero": 4, "id": "#4", "titre": "Gérer ses tâches", "url": "…", "terminee": true, "bugs": ["#14"],
      "mesure": {
        "ring": "0.8.0", "genre": "epique", "fusion": "auto",
        "analyse": 540, "code": 1800, "tests": 420, "controle": 300, "relecture": 360, "livraison": 240,
        "renvois": 1, "interruptions": 0, "bloquant": 0, "important": 1, "mineur": 2, "fichiers": 9, "lignes": 210
      }
    }
  ],
  "corrections": [
    { "numero": 14, "id": "#14", "titre": "Le total ignore la remise", "url": "…", "terminee": true, "mesure": null, "origine": "#4" }
  ]
}
```

| Champ | Sens |
|---|---|
| `mesure` | `null` si aucun bilan n'a été publié : livraison antérieure à la 0.8.0, faite depuis une autre machine, ou pas encore faite |
| `analyse` … `livraison` | secondes de travail |
| `renvois` | retours au code ou aux tests après un contrôle, une relecture ou une livraison |
| `bloquant`, `important`, `mineur` | constats de la relecture, corrigés ou non. Absents si la relecture est inconnue |
| `fusion` | `auto`, ou `humaine` pour une pull request critique |
| `bugs` | corrections rattachées à l'épique par `ring.mjs origine` |

Ring relit au plus les 20 dernières épiques commencées et les 50 dernières corrections.

## Identité d'un robot

Le plugin reconnaît un robot ainsi, et marque alors le travail commencé avec le label `ring:commence` plutôt qu'en s'assignant l'issue :

| Forge | Robot | Approbation reconnue si le commentaire vient de… |
|---|---|---|
| GitHub | identifiant terminé par `[bot]` | un membre, propriétaire ou collaborateur du dépôt |
| GitLab | compte `bot`, ou robot de projet ou de groupe | un membre de niveau développeur ou plus, qui n'est pas un robot |
| Atlassian | compte d'application (`accountType` `app`) | un compte Atlassian de personne |

Sur GitHub, l'application doit pouvoir lire et écrire les issues, les pull requests et le contenu du dépôt. Si un intermédiaire filtre ses requêtes, il doit aussi laisser passer la requête GraphQL `viewer { login }`.

Un robot ne peut pas valider : une approbation publiée sous son identité n'est pas reconnue.

## Liens entre issues

GitHub garde le parent et les bloqueurs dans ses liens natifs. GitLab et Jira n'en ont pas d'équivalent fiable dans toutes leurs éditions : Ring les écrit sur la dernière ligne de la description, `[ring] parent=… bloque_par=… cle=…`, en commentaire HTML invisible dans GitLab et en texte visible dans Jira. Ne la modifie pas à la main. Dans Jira, une décision, une spec, une maquette ou un ticket reçoit aussi le parent natif (son Epic), pour que les tableaux restent lisibles. Les labels Ring s'écrivent avec un tiret dans Jira (`ring-epique`).

## Fusion automatique

`ring.mjs livrer <pr>` décide du sort de la pull request d'une épique (branche `ring/epique-<numéro>`) ou d'une correction (branche `ring/correction-<numéro>`). La première ligne de sa sortie commence par l'un de ces mots, suivi du lien ; les lignes suivantes donnent les raisons.

| Mot | Sens |
|---|---|
| `A_CORRIGER` | constats absents, publiés pour un autre commit ou encore ouverts en gravité bloquante ou importante ; vérifications en échec ; conflit ; brouillon |
| `ATTENTE` | vérifications en cours, ou la forge calcule encore si la fusion est possible |
| `FUSION_HUMAINE` | pull request critique : un humain fusionne |
| `FUSIONNEE` | fusionnée par Ring, ou déjà fusionnée par un humain ; dans les deux cas, Ring clôt l'épique et ses tickets encore ouverts, ou la correction (lignes `Clos :`) |

Une pull request est critique si l'une de ces conditions est vraie :

- plus de 20 fichiers modifiés, ou plus de 5 pour une correction ;
- plus de 300 lignes modifiées (ajouts et suppressions), ou plus de 100 pour une correction, qu'aucune spec approuvée n'encadre ;
- un changement de base de données : migrations, schémas, fichiers SQL ou Prisma, `CREATE`/`ALTER`/`DROP TABLE`, entités JPA… ;
- un changement de sécurité : authentification, droits, sessions, secrets, cryptographie, `.env`, workflows de CI (GitHub Actions, `.gitlab-ci.yml`, `bitbucket-pipelines.yml`)… ;
- un changement de dépendances (manifestes et fichiers de verrouillage), traité comme de la sécurité ;
- un diff que la forge n'a pas pu fournir ;
- une condition de fusion que seul un humain peut remplir : approbation exigée, discussions non résolues, contrôle de fusion Bitbucket non satisfait… ;
- la marque `ring:critique` déjà posée, par Ring ou par un humain qui veut fusionner lui-même : un label sur GitHub et GitLab, un commentaire contenant `[ring:critique]` sur Bitbucket, qui n'a pas de labels.

La détection lit les chemins et les lignes modifiées ; elle préfère signaler à tort que laisser passer. Ring pose alors la marque `ring:critique` et explique pourquoi dans un commentaire. Une pull request fusionnée par Ring porte un commentaire qui résume l'analyse, et le label `ring:fusion-auto` là où les labels existent. Ring fusionne seulement si aucun commit n'a été poussé depuis l'analyse :

- GitHub : en squash si le dépôt l'autorise, sinon par commit de fusion, sinon par rebase ;
- GitLab : selon le réglage de squash du projet ;
- Bitbucket : selon la stratégie choisie au setup (`merge_commit` par défaut).

Une protection de branche qui exige une revue empêche la fusion automatique : la pull request attend alors un humain. Pour garder la fusion automatique, exige plutôt que les vérifications passent.

Sur GitLab et Bitbucket, la forge ne ferme pas toujours les issues citées : c'est Ring qui clôt l'épique et ses tickets après une fusion, et, dans Jira, en leur donnant le statut choisi au setup. Après une fusion par un humain, relance `ring.mjs livrer <pr>` (ou `/ring:epique`) pour cette clôture.

## Lancement par une application

Après la maquette, aucune étape ne demande de feu vert : une application peut lancer `/ring:tickets <projet>` puis `/ring:epique <épique>` directement. `/ring:correction <description ou issue>` se lance à tout moment, sans projet. La variable `RING_LANCEMENT` n'a plus d'effet.

- `ring.mjs garde epique` ajoute une ligne `TRAVAIL_INTERROMPU` quand des modifications non commitées viennent d'une réalisation interrompue de l'épique : épique commencée, branche courante `ring/epique-<épique>`, ni conflit ni opération Git en cours (fusion, rebase…). L'agent reprend ce travail sans le jeter. Dans tous les autres cas, un dépôt qui n'est pas propre l'arrête. `ring.mjs garde correction` suit la même règle sur la branche `ring/correction-<numéro>`.
- L'agent doit être lancé dans le dossier qui contient le travail interrompu : c'est là que Ring regarde l'état de Git.
- Des questions restent possibles (secret, service payant, action irréversible, spec à corriger) : l'application doit savoir transmettre une question à l'humain et sa réponse à l'agent.

## Plusieurs dépôts dans un dossier

Lancée dans un dossier parent (l'espace), une application choisit le dépôt avant toute autre commande. L'espace est le dossier de lancement ; lancé depuis un dépôt, c'est le dossier qui le contient. `--espace <dossier>` le fixe. Ring cherche les dépôts dans l'espace et dans ses sous-dossiers directs.

```text
node ring.mjs depot liste
node ring.mjs depot trouver <référence>
node ring.mjs depot cloner <référence> [--dossier <nom>]
node ring.mjs depot creer <nom> [--distant github|gitlab|atlassian] [--proprietaire <owner>] [--visibilite privee|publique]
node ring.mjs -C <chemin du dépôt> <commande>
```

Une référence est un nom de dossier, `nom#12`, un chemin, `owner/nom`, l'URL d'un dépôt, d'une issue ou d'une pull request, ou une clé Jira (`PROJ-12`, ou son URL `…/browse/PROJ-12`). Une clé Jira désigne le dépôt dont `.ring/config.json` vise ce projet.

`depot trouver` répond par une première ligne qui dit la suite, suivie de lignes `CLÉ valeur` :

| Première ligne | Lignes suivantes | Sens |
|---|---|---|
| `DEPOT <chemin>` | `FORGE <forge ou absente>`, `ISSUE <id>` si la référence en cite une | Le dépôt est dans l'espace. `FORGE absente` : Ring n'y est pas configuré. |
| `CANDIDATS <n>` | une ligne `- <nom> (<chemin>) : …` par dépôt | Plusieurs dépôts conviennent, ou seulement une partie de leur nom. |
| `CLONABLE <url>` | `DOSSIER <chemin du clone>`, `ISSUE` | Le dépôt existe à distance : `depot cloner <url>`. |
| `INTROUVABLE <nom>` | `ESPACE`, `ESSAYE <url>` par adresse essayée, `PROPOSITION <forge> <propriétaire>` | Nulle part. La proposition vient des dépôts déjà présents. |

Pour un simple nom ou pour `owner/nom`, les adresses essayées reprennent l'hôte, la forme d'URL et le propriétaire des dépôts de l'espace, les plus fréquents d'abord, trois au plus. Git ne demande jamais de mot de passe : un dépôt inaccessible compte comme absent.

`depot cloner` et `depot creer` répondent `DEPOT <chemin>`, comme `trouver`. `creer` fait un premier commit sur `main`. Avec `--distant`, il crée d'abord le dépôt distant (`gh`, `glab` ou `twg`), privé par défaut, puis y pousse ce commit et ajoute une ligne `DISTANT <url>`. Si une autre commande est lancée dans l'espace sans `-C`, elle sort en erreur et demande de choisir un dépôt.
