# Ring

Ring est une factory de création de logiciels : des agents préparent et réalisent, un humain décide. C'est un plugin Claude Code qui mène une idée jusqu'à des pull requests prêtes à relire, en quatre étapes. Tout le suivi vit dans les issues GitHub du projet.

| Étape | Commande | Ce que tu obtiens | Ce que tu valides |
|---|---|---|---|
| 1. Specs | `/ring:wayfinder <idée>` | Une carte des décisions, tranchées une par une, puis une spec | La spec |
| 2. Maquette | `/ring:maquette <projet>` | Un front-end cliquable avec des données fictives, sans back-end | Les écrans |
| 3. Tickets | `/ring:tickets <projet>` | Des épiques et leurs tickets, avec dépendances et critères | Le découpage, avant publication |
| 4. Réalisation | `/ring:epique <épique>` | Les tickets réalisés, testés et relus, dans une pull request | La pull request, que tu fusionnes |

`/ring:statut` indique à tout moment où tu en es et quelle commande lancer.

## Installation

Il faut [Node.js](https://nodejs.org) 20 ou plus, Git et [GitHub CLI](https://cli.github.com) connecté (`gh auth login`). Dans Claude Code :

```text
/plugin install ring --marketplace cormieryohann/Ring
```

Ouvre ensuite le dépôt du logiciel à créer. Il doit être sur GitHub, avec les issues activées et au moins un commit, puis :

```text
/ring:wayfinder une application pour organiser les repas de la semaine
```

## Ce qui te revient

- **Les étapes sont verrouillées.** La maquette attend une spec approuvée, les tickets attendent une maquette approuvée, et une épique attend la fusion de celles dont elle dépend.
- **Un accord porte sur un texte précis.** Si la spec ou l'issue de la maquette change après ton accord, il devient caduc et Ring te le redemande.
- **Claude Code te demande l'autorisation** avant d'enregistrer une approbation, de publier un découpage ou de fusionner une pull request. Ce garde-fou évite les erreurs d'un agent ; il ne remplace pas la protection de branche de GitHub, à activer sur tes projets.

Pour avancer sur plusieurs épiques à la fois, ouvre une session par épique, chacune dans son propre worktree.

## Piloter Ring depuis un programme

Une application peut lancer le plugin et lire son état. Les formats sont décrits dans [donnees.md](plugins/ring/references/donnees.md).

- **État des projets** : `ring.mjs statut --json`, ou `ring.mjs statut <projet> --json`.
- **Constats de la relecture** : ils sont dans la description de chaque pull request, lisibles et en JSON. Une relecture sans constat est écrite en toutes lettres.
- **Robot** : sous l'identité d'une application GitHub, le travail commencé porte le label `ring:commence` au lieu d'une assignation.
- **Lancement sans feu vert** : avec `RING_LANCEMENT=application` dans l'environnement, `/ring:epique` démarre et reprend sans demander, y compris avec le travail non commité d'une épique interrompue. Les autres questions, les validations et les demandes d'autorisation restent.

Dans un terminal, sans cette variable, Ring demande toujours ton feu vert.

## Développement

```text
npm test
claude plugin validate ./plugins/ring --strict
claude --plugin-dir ./plugins/ring
```

- `plugins/ring/skills` : les consignes de chaque étape
- `plugins/ring/agents` : le réalisateur et le relecteur
- `plugins/ring/scripts/ring.mjs` : état, verrous et publication, sans IA
- `plugins/ring/references` : les conventions et les formats de données
- `plugins/ring/scripts/garde-humaine.mjs` : les demandes d'autorisation

## Inspiration

L'étape wayfinder et le découpage en tranches verticales s'inspirent des [skills de Matt Pocock](https://github.com/mattpocock/skills) (licence MIT).
