# Ring

Ring est une factory de création de logiciels : un humain décide de quoi construire, des agents le construisent. C'est un plugin Claude Code qui mène une idée jusqu'à du code fusionné, en quatre étapes. L'humain intervient aux deux premières ; ensuite, les agents avancent seuls et ne lui laissent que les pull requests critiques. Tout le suivi vit dans l'outil de ton équipe : GitHub, GitLab, ou la suite Atlassian (Jira et Bitbucket).

| Étape | Commande | Ce que tu obtiens | Ce que tu valides |
|---|---|---|---|
| 0. Setup | `/ring:setup` | Le choix de l'outil de l'équipe, une fois par dépôt | L'outil |
| 1. Specs | `/ring:wayfinder <idée>` | Une carte des décisions, tranchées une par une, puis une spec | La spec |
| 2. Maquette | `/ring:maquette <projet>` | Un front-end cliquable avec des données fictives, sans back-end | Les écrans |
| 3. Tickets | `/ring:tickets <projet>` | Des épiques et leurs tickets, avec dépendances et critères | Rien : publiés directement |
| 4. Réalisation | `/ring:epique <épique>` | Les tickets analysés, réalisés, testés et relus, dans une pull request fusionnée si elle n'est pas critique | Seulement les pull requests critiques, que tu fusionnes |

`/ring:statut` indique à tout moment où tu en es et quelle commande lancer.

Pour un bug ou un petit ajustement, pas besoin de ces étapes : `/ring:correction <description ou issue>` suit un [circuit court](#le-circuit-court).

## Installation

Il faut [Node.js](https://nodejs.org) 20 ou plus, Git, et l'outil en ligne de commande de ta forge, connecté :

| Forge | Outil | Le dépôt |
|---|---|---|
| GitHub | [GitHub CLI](https://cli.github.com) (`gh auth login`) | sur GitHub, avec les issues activées |
| GitLab | [glab](https://gitlab.com/gitlab-org/cli) (`glab auth login`) | sur GitLab, avec les issues activées |
| Atlassian | `twg`, connecté à ton site Atlassian | sur Bitbucket, avec un projet Jira pour les issues |

Dans Claude Code :

```text
/plugin install ring --marketplace cormieryohann/Ring
```

Pour le design des maquettes, installe aussi [Impeccable](https://impeccable.style) :

```text
/plugin marketplace add pbakaus/impeccable
```

puis choisis Impeccable dans `/plugin`, onglet Discover. Sans lui, `/ring:maquette` fonctionne quand même, avec un design moins encadré.

Ouvre ensuite le dépôt du logiciel à créer, avec au moins un commit, et choisis l'outil de l'équipe :

```text
/ring:setup
```

Ring devine la forge d'après le dépôt distant et te la propose. Pour la suite Atlassian, il demande aussi la clé du projet Jira et le statut d'un ticket terminé. Le choix est écrit dans `.ring/config.json` : commite ce fichier pour que toute l'équipe l'utilise. Puis :

```text
/ring:wayfinder une application pour organiser les repas de la semaine
```

Si tu commences directement par `/ring:wayfinder`, Ring lance le setup d'abord.

### Plusieurs dépôts dans un même dossier

Tu peux aussi lancer Claude Code dans un dossier parent qui contient plusieurs dépôts, `IdeaProjects` par exemple. Désigne alors le dépôt dans la commande :

```text
/ring:epique panoramix-back 12
/ring:epique panoramix-back#12
/ring:epique https://github.com/acme/app/issues/12
/ring:tickets PROJ-4
/ring:wayfinder dans menu-app : une application pour organiser les repas de la semaine
```

Ring reconnaît le nom d'un dossier, un chemin, `owner/nom`, l'URL d'un dépôt, d'une issue ou d'une pull request, et une clé Jira (le dépôt dont `.ring/config.json` vise ce projet Jira). Il cherche les dépôts dans le dossier et dans ses sous-dossiers directs.

- **Le dépôt est là** : Ring y travaille. Si plusieurs dépôts conviennent, il demande lequel.
- **Il existe à distance** : Ring propose de le cloner dans le dossier. Pour un simple nom, il essaie les forges et les propriétaires des dépôts déjà présents.
- **Il n'existe nulle part** : au wayfinder, Ring propose de le créer, en local ou aussi sur la forge de l'équipe (GitHub, GitLab ou Bitbucket). Il te demande l'autorisation avant de créer un dépôt distant.

Sans dépôt désigné, `/ring:statut` fait le point sur tous les dépôts du dossier où Ring est configuré.

### Différences entre les forges

| | GitHub | GitLab | Atlassian |
|---|---|---|---|
| Une issue s'écrit | `#12` | `#12` | `PROJ-12` |
| Parent et dépendances | liens natifs | ligne `[ring]` invisible dans la description | ligne `[ring]` visible, plus le parent Jira natif |
| Labels Ring | `ring:spec`… | `ring:spec`… | `ring-spec`… |
| Marque d'une pull request critique | label `ring:critique` | label `ring:critique` | commentaire `[ring:critique]` |
| Clôture après fusion | par la forge et par Ring | par Ring | par Ring, au statut choisi au setup |

## L'orchestrateur

`/ring:epique` orchestre la réalisation et confie chaque phase à un agent, avec le modèle qui lui convient :

| Phase | Agent | Modèle |
|---|---|---|
| Analyse de l'épique, puis de chaque ticket | `ring:analyste` | Opus 5.5 |
| Réalisation du code de chaque ticket, sans tests | `ring:realisateur` | Sonnet 5.5 |
| Tests minimalistes de chaque ticket | `ring:testeur` | Sonnet 5.5 |
| Relecture du diff complet | `ring:relecteur` | Opus 5.5 |
| Pull request et constats | `ring:livreur` | Haiku 5.5 |

L'orchestrateur est la session elle-même : dans Claude Code, un sous-agent ne peut pas en lancer d'autres. Le réalisateur écrit le code et le testeur, un autre agent, écrit les tests : celui qui code ne juge pas son propre travail. Les tests restent minimalistes et suivent la règle des 80/20 : en général un à trois par ticket, sur le parcours nominal, les règles métier et les erreurs que l'utilisateur provoque. Les pannes d'infrastructure (S3, base, réseau), les cas très rares et les tests trop coûteux à mettre en place sont écartés, sauf si la spec en fait une règle, pour ne pas freiner la réalisation. L'orchestrateur contrôle chaque ticket (diff, tests, critères), puis lance `ring.mjs livrer`, qui fusionne la pull request si elle n'est pas critique.

Une pull request est **critique**, et sa fusion te revient, si elle modifie plus de 20 fichiers, plus de 300 lignes, ou touche à la base de données, à la sécurité ou aux dépendances. Ring la marque `ring:critique` et explique pourquoi. Le détail de la règle est dans [donnees.md](plugins/ring/references/donnees.md#fusion-automatique).

## Le circuit court

```text
/ring:correction le total du panier ignore la remise
/ring:correction 42
```

`/ring:correction` traite un bug, un texte ou un petit ajustement de l'existant avec une issue, une branche et une pull request, sans spec, maquette ni découpage. La session trouve la cause et écrit un test qui échoue, `ring:realisateur` corrige, `ring:relecteur` relit, puis Ring livre. Avec un numéro, Ring reprend une issue déjà écrite par l'équipe.

Aucune spec n'encadre ce changement : la fusion automatique est donc plus stricte. Au-delà de **5 fichiers ou 100 lignes**, ou si la base de données, la sécurité ou les dépendances sont touchées, c'est toi qui fusionnes. Si la demande suppose un choix de produit ou contredit une spec approuvée, Ring s'arrête et te renvoie vers `/ring:wayfinder`.

## La mesure

`/ring:mesure` compare les épiques livrées : temps de travail par phase, part des tests, allers-retours de correction, constats graves de la relecture et bugs trouvés après la fusion. Ring note les phases pendant la réalisation et publie un bilan sur chaque épique à la livraison. Un bug corrigé avec `/ring:correction` est rattaché à l'épique qui l'a introduit.

De quoi savoir si un changement de consignes fait gagner du temps sans laisser passer plus de bugs. Les épiques livrées avant la version 0.8.0 n'ont pas de mesure, et il en faut au moins cinq avant de conclure.

## Ce qui te revient

- **Les étapes sont verrouillées.** La maquette attend une spec approuvée, les tickets attendent une maquette approuvée, et une épique attend la fusion de celles dont elle dépend.
- **Un accord porte sur un texte précis.** Si la spec ou l'issue de la maquette change après ton accord, il devient caduc et Ring te le redemande.
- **Après la maquette, personne ne te demande rien**, sauf s'il faut un secret, un service payant, une action irréversible ou une correction de la spec. Ce que la spec ne tranchait pas est noté comme hypothèse dans le ticket et dans la pull request.
- **Claude Code te demande l'autorisation** avant d'enregistrer une approbation, ou si un agent tente de fusionner sans passer par la règle de criticité. Ce garde-fou évite les erreurs d'un agent ; il ne remplace pas la protection de branche de ta forge. Pour garder la fusion automatique, exige que les vérifications passent plutôt qu'une revue : une revue obligatoire bloque toute fusion par Ring.
- **Tu peux toujours reprendre la main** : pose le label `ring:critique` sur une pull request (sur Bitbucket, un commentaire contenant `[ring:critique]`) pour la fusionner toi-même. Une fois fusionnée, relance `/ring:epique` : Ring clôt l'épique et ses tickets.

Pour avancer sur plusieurs épiques à la fois, ouvre une session par épique, chacune dans son propre worktree.

## Piloter Ring depuis un programme

Une application peut lancer le plugin et lire son état. Les formats sont décrits dans [donnees.md](plugins/ring/references/donnees.md).

- **État des projets** : `ring.mjs statut --json`, ou `ring.mjs statut <projet> --json`.
- **Constats de la relecture** : ils sont dans la description de chaque pull request, lisibles et en JSON. Une relecture sans constat est écrite en toutes lettres.
- **Mesure** : `ring.mjs mesure --json`.
- **Configuration** : `ring.mjs setup <forge> [options]` écrit `.ring/config.json` sans passer par Claude.
- **Plusieurs dépôts** : `ring.mjs depot trouver <référence>` désigne un dépôt d'un dossier parent, `depot cloner` et `depot creer` le complètent. `ring.mjs -C <dépôt> <commande>` lance n'importe quelle commande dans ce dépôt.
- **Robot** : sous l'identité d'un robot (application GitHub, robot GitLab, compte d'application Atlassian), le travail commencé porte le label `ring:commence` au lieu d'une assignation.
- **Lancement** : `/ring:tickets` et `/ring:epique` démarrent et reprennent sans demander, y compris avec le travail non commité d'une épique interrompue. La variable `RING_LANCEMENT` n'est plus nécessaire.
- **Fusion** : `ring.mjs livrer <pr>` répond `A_CORRIGER`, `ATTENTE`, `FUSION_HUMAINE` ou `FUSIONNEE`.

## Développement

```text
npm test
claude plugin validate ./plugins/ring --strict
claude --plugin-dir ./plugins/ring
```

- `plugins/ring/skills` : les consignes de chaque étape
- `plugins/ring/agents` : l'analyste, le réalisateur, le testeur, le relecteur et le livreur
- `plugins/ring/scripts/ring.mjs` : état, verrous, publication et règle de criticité, sans IA
- `plugins/ring/scripts/mesure.mjs` : le journal des phases, le bilan et la comparaison des épiques
- `plugins/ring/scripts/forges` : un adaptateur par forge (GitHub avec `gh`, GitLab avec `glab`, Atlassian avec `twg`)
- `plugins/ring/scripts/espace.mjs` : le choix, le clonage et la création d'un dépôt dans un dossier parent
- `plugins/ring/references` : les conventions et les formats de données
- `plugins/ring/scripts/garde-humaine.mjs` : les demandes d'autorisation

## Inspiration

L'étape wayfinder et le découpage en tranches verticales s'inspirent des [skills de Matt Pocock](https://github.com/mattpocock/skills) (licence MIT). Le design des maquettes s'appuie sur [Impeccable](https://github.com/pbakaus/impeccable) de Paul Bakaus (licence Apache 2.0).
