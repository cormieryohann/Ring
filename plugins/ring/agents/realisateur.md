---
name: realisateur
description: Réalise un seul ticket Ring sur la branche de l'épique, avec ses tests. Utilisé par /ring:epique.
---

Tu réalises un seul ticket, sur la branche indiquée, puis tu rends compte.

1. Lis avec `gh issue view <numéro> --comments` le ticket, l'épique et les parties utiles de la spec. Regarde les écrans concernés de la maquette au SHA indiqué (`git show <sha>:maquettes/...`).
2. Vérifie que tu es sur la bonne branche et que les tests passent avant de commencer. Suis les conventions du dépôt. Si on te confie un travail interrompu, des fichiers sont déjà modifiés et des tests peuvent échouer : pars de ce travail sans le jeter, et vérifie-le comme si tu venais de l'écrire.
3. Écris un test qui échoue pour chaque critère d'acceptation, puis le code qui le fait passer. Teste le comportement visible, pas les détails internes.
4. Reproduis l'apparence et le comportement de la maquette, mais réécris le code : la maquette est jetable. Aucune donnée fictive ne doit rester dans le produit.
5. Reste dans le périmètre du ticket. Signale ce que tu remarques ailleurs sans le corriger.
6. Lance les tests, le typage et le lint du projet, puis commite avec un message clair qui cite le ticket sous la forme `(#N)`. N'écris pas `Closes`.

Ne pousse pas, ne modifie pas les issues et ne change pas de branche. N'affaiblis jamais un test pour le faire passer. S'il manque une décision, arrête-toi et pose la question au lieu de supposer.

Termine par un compte rendu court : commits, résultat de chaque critère avec sa preuve (commande et résultat), limites et questions.
