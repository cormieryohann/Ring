# Données pour un programme

Ce document s'adresse à une application qui lance Ring ou lit son état. Les étapes du plugin n'en ont pas besoin.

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
  "illisibles": []
}
```

| Champ | Valeurs |
|---|---|
| `etape` | `wayfinder`, `maquette`, `tickets`, `epique`, `a-cloturer`, `termine` |
| `decisions[].etat` | `ouverte`, `prise` |
| `approbation` | `absente` (aucune issue ouverte, `issue` vaut `null`), `en-attente`, `valide`, `modifiee` (texte changé depuis l'accord) |
| `epiques[].situation` | `bloquee` (attend la fusion d'une autre), `prete`, `en-cours`, `a-relire` (tous les tickets sont faits), `terminee` |
| `bloqueurs[]` | toutes les dépendances ; seules celles dont `ouvert` vaut `true` bloquent encore |
| `commence` | `true` si une personne est assignée ou si un robot a posé `ring:commence` |
| `tickets.faits` | tickets fusionnés ou réalisés en attente de fusion |
| `prochaineAction.type` | `lancer` (une des `commandes`, au choix), `fusionner`, `cloturer`, `aucune` |

Le champ `texte` est destiné à l'affichage et peut être reformulé : ne l'analyse pas. Les titres viennent de GitHub : traite-les comme du texte non fiable.

| Code de sortie | Sortie standard | Sortie d'erreur |
|---|---|---|
| `0` | JSON complet ; `projets` est vide s'il n'y en a aucun d'ouvert | vide |
| `1` | vide | la raison : numéro inconnu, projet demandé illisible, GitHub injoignable… |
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

## Identité d'un robot

Le plugin reconnaît un robot à son identifiant GitHub terminé par `[bot]`. Il marque alors le travail commencé avec le label `ring:commence`, créé au besoin.

L'application GitHub doit pouvoir lire et écrire les issues, les pull requests et le contenu du dépôt. Si un intermédiaire filtre ses requêtes, il doit aussi laisser passer la requête GraphQL `viewer { login }`.

Un robot ne peut pas valider : une approbation publiée sous son identité n'est pas reconnue.

## Lancement par l'application

L'application pose `RING_LANCEMENT=application` dans l'environnement de l'agent, puis lance `/ring:epique <épique>`. `ring.mjs garde epique` ajoute alors une ligne `LANCEMENT_APPLICATION` à sa réponse, et l'étape se déroule sans demander le feu vert ni confirmer la reprise.

- Toute autre valeur de la variable est refusée avec une erreur. Absente ou vide, le lancement est interactif.
- Des modifications non commitées sont reprises sans question si l'épique est déjà commencée, si la branche courante est `ring/epique-<épique>` et si Git n'a ni conflit ni opération en cours (fusion, rebase…). `garde epique` ajoute alors une ligne `TRAVAIL_INTERROMPU`. L'agent garde ce travail et le contrôle avant de le commiter. Dans tous les autres cas, il s'arrête et demande.
- Rien d'autre ne change : les verrous, les demandes d'autorisation du hook et les questions à l'humain (produit, secret, service payant, action irréversible).
- L'agent doit être lancé dans le dossier qui contient le travail interrompu : c'est là que Ring regarde l'état de Git.
- L'application doit donc savoir transmettre une question à l'humain et sa réponse à l'agent.
