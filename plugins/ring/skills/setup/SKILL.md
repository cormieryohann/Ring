---
name: setup
description: "Ring, étape 0 : choisit l'outil de l'équipe (GitHub, GitLab, ou la suite Atlassian avec Jira et Bitbucket via twg) et prépare le dépôt. À lancer une fois par dépôt, ou quand une commande Ring répond que Ring n'est pas configuré."
argument-hint: "[dépôt] [github | gitlab | atlassian]"
---

# Setup : choisir l'outil de l'équipe

Demande : $ARGUMENTS

Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous. Cette étape ne touche ni au code ni aux issues existantes.

Si la session n'est pas dans un dépôt Git, ou si la demande en désigne un autre, applique d'abord la section « Choisir le dépôt » de `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`. `RING` porte alors `-C "<chemin du dépôt>"`. Si le setup a été lancé par une autre étape, reprends le dépôt qu'elle a choisi.

1. Lance `RING setup`. La réponse donne la forge devinée d'après le dépôt distant (`DETECTE`) et la configuration actuelle (`CONFIG`).
2. Si une configuration existe déjà et que l'humain n'a pas demandé à en changer, dis laquelle, puis arrête-toi.
3. **Choix de l'outil.** Si la demande ne le nomme pas, demande à l'humain où son équipe suit son travail, avec `AskUserQuestion` si l'outil est disponible :

   | Option | Issues | Pull requests | Outil en ligne de commande |
   |---|---|---|---|
   | GitHub | GitHub Issues | GitHub | `gh` |
   | GitLab | issues GitLab | merge requests | `glab` |
   | Suite Atlassian | Jira | Bitbucket | `twg` |

   Mets en premier, comme recommandée, la forge détectée. La forge devinée n'est qu'une proposition : une équipe peut héberger son code sur GitHub et suivre son travail ailleurs. Ring ne gère pas encore ce mélange ; dans ce cas, dis-le et arrête-toi.
4. **Accès.** Vérifie que l'outil est installé et connecté :

   - GitHub : `gh auth status`. Sinon, l'humain installe [gh](https://cli.github.com) puis lance `gh auth login`. Dans une session cloud de Claude Code, `gh auth status` peut déclarer invalide un jeton qui marche : vérifie plutôt avec `gh api user --jq .login`.
   - GitLab : `glab auth status`. Sinon, l'humain installe [glab](https://gitlab.com/gitlab-org/cli) puis lance `glab auth login`.
   - Atlassian : `twg --mode user whoami -o json`. Sinon, l'humain installe twg et s'y connecte lui-même.

   Ne lance jamais une commande qui attend une saisie (connexion, installation, mise à jour) : donne la commande à l'humain et attends qu'il l'ait lancée.
5. **Atlassian seulement.** Il faut trois réponses de l'humain. Cherche d'abord toi-même, en lecture seule, de quoi lui proposer des choix :

   - **Projet Jira** où Ring écrit ses issues, par sa clé (`PROJ` par exemple). Un projet seulement : les épiques et tickets de Ring y vivent tous.
   - **Statut d'un ticket terminé**, tel qu'il s'écrit dans le workflow du projet (« Terminé », « Done »…). Pour un ticket existant, `twg --mode user jira workitem transition --id <CLÉ-1> -o json`, sans `--transition-id`, liste les transitions sans rien changer. Ne propose pas un statut d'abandon (« Annulé ») : Jira le classe aussi comme terminé.
   - **Types de tickets**, seulement s'ils diffèrent des valeurs par défaut : `projet=Epic, epique=Epic, ticket=Story, decision=Task, spec=Task, maquette=Task`. Un projet en français dit souvent `Récit` et `Tâche` : vérifie avec `twg --mode user jira space issue-types --id-or-key <CLÉ> -o json`.

   Le dépôt Bitbucket et son workspace viennent du dépôt distant `origin`. S'il n'est pas sur Bitbucket, demande-les.
6. **Configuration.** Lance la commande correspondante :

   ```bash
   RING setup github
   RING setup gitlab
   RING setup atlassian --jira <CLÉ> --statut-fait "<statut>" [--types ticket=Récit,decision=Tâche] [--workspace <w> --depot <d>] [--strategie merge_commit|squash|fast_forward]
   ```

   Elle vérifie l'accès, crée les labels Ring (sauf dans Jira, qui les crée à la volée), puis écrit `.ring/config.json`. En cas d'échec, explique la correction à faire et arrête-toi.
7. Propose de commiter `.ring/config.json` : toute l'équipe, et chaque agent, utilisera alors le même outil. Le reste du dossier `.ring/` est ignoré par Git.
8. Indique la suite : `/ring:wayfinder <idée>`, ou l'étape que l'humain avait lancée avant d'arriver ici.

Pour la suite Atlassian, rappelle deux différences avec GitHub : la marque d'une pull request critique est un commentaire `[ring:critique]` (Bitbucket n'a pas de labels), et c'est Ring qui clôt l'épique et ses tickets dans Jira. Après une fusion automatique, c'est immédiat ; après une fusion faite par l'humain, c'est au prochain `/ring:epique` sur cette épique.
