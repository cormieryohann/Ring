---
name: statut
description: "Montre où en sont les projets et les corrections Ring du dépôt et quelle est la prochaine action. À utiliser quand l'humain demande l'avancement d'un projet Ring ou ce qu'il doit faire ensuite."
argument-hint: "[dépôt] [numéro du projet]"
---

Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous.

- Si la session est dans un dépôt Git et que la demande n'en désigne pas un autre, lance `RING statut <numéro du projet, s'il est donné>`.
- Si la demande désigne un dépôt (nom, URL, `nom#12`, clé Jira), lance `RING depot trouver <référence>`, puis `RING -C "<chemin>" statut <numéro>` sur le dépôt trouvé. S'il y a plusieurs candidats, demande lequel.
- Si la session est dans un dossier qui contient plusieurs dépôts et que rien n'est désigné, lance `RING depot liste`, puis `RING -C "<chemin>" statut` pour chaque dépôt où Ring est configuré.

Résume le résultat : où en est chaque projet (en nommant son dépôt s'il y en a plusieurs), les corrections ouvertes, ce qui attend l'humain, puis la commande à lancer ensuite. Ne démarre aucune étape toi-même et ne modifie rien.
