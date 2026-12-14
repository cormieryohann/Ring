---
name: statut
description: "Montre où en sont les projets Ring du dépôt et quelle est la prochaine action. À utiliser quand l'humain demande l'avancement d'un projet Ring ou ce qu'il doit faire ensuite."
argument-hint: "[numéro du projet]"
---

Lance `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs" statut $ARGUMENTS`.

Résume le résultat : où en est chaque projet, ce qui attend l'humain, puis la commande à lancer ensuite. Ne démarre aucune étape toi-même et ne modifie rien.
