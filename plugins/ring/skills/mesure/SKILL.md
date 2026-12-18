---
name: mesure
description: "Compare les épiques Ring livrées : temps par phase, part des tests, allers-retours de correction, constats de la relecture et bugs trouvés après la fusion. À utiliser quand l'humain demande combien de temps prennent les épiques, ce qui les freine, ou si un changement de consignes a eu un effet."
argument-hint: "[dépôt] [numéro du projet]"
---

Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous.

- Si la session est dans un dépôt Git et que la demande n'en désigne pas un autre, lance `RING mesure <numéro du projet, s'il est donné>`.
- Si la demande désigne un dépôt, lance `RING depot trouver <référence>`, puis `RING -C "<chemin>" mesure <numéro>`. S'il y a plusieurs candidats, demande lequel.
- Pour le détail de chaque phase, ajoute `--json` : les durées y sont en secondes.

Réponds d'abord à la question posée, chiffres à l'appui, puis signale ce qui freine le plus. Reste honnête sur ce que les chiffres permettent de dire :

- En dessous de cinq épiques mesurées, donne les chiffres sans en tirer de conclusion.
- Pour juger un changement de consignes, compare les versions de Ring, et tiens compte de la taille des épiques.
- Une baisse du temps de test n'est un progrès que si les bugs après fusion n'augmentent pas. Ces bugs ne sont connus que s'ils ont été corrigés avec `/ring:correction` et rattachés à leur épique.
- Une épique sans mesure a été livrée avant la version 0.8.0, ou depuis une autre machine que celle qui l'a réalisée.

Ne modifie rien.
