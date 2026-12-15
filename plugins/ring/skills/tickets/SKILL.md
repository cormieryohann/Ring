---
name: tickets
description: "Ring, étape 3 : découpe la spec et la maquette approuvées en épiques et en tickets, puis les publie dans l'outil de l'équipe sans validation humaine."
argument-hint: "[dépôt] <numéro du projet>"
disable-model-invocation: true
---

# Tickets : découper le travail

Projet : $ARGUMENTS

Lis d'abord `${CLAUDE_PLUGIN_ROOT}/references/conventions.md`, puis applique sa section « Choisir le dépôt ». Le script de la factory est `node "${CLAUDE_PLUGIN_ROOT}/scripts/ring.mjs"`, noté `RING` ci-dessous. Une fois le dépôt choisi, `RING` porte aussi `-C "<chemin du dépôt>"`.

1. **Porte.** Lance `RING garde tickets <projet>`. Si l'étape est verrouillée, donne la raison et arrête-toi. Sans numéro de projet, passe par `RING statut`.
2. **Contexte.** Lis la spec, la maquette (issue et fichiers, au SHA indiqué) et le code existant.
3. **Découpage.**

   **Épique** : un résultat utile à l'utilisateur, livré par une seule pull request qu'un humain peut relire. Elle ne dépend d'une autre que si elle a besoin de son code fusionné ; les épiques indépendantes pourront avancer en parallèle.

   **Ticket** : une tranche verticale, de l'interface aux données, vérifiable seule et réalisable par un agent dans un contexte neuf. Évite « faire la base » puis « faire l'API » puis « faire l'écran ». Deux exceptions : le socle du projet (outillage, tests, intégration continue), à placer en tout premier s'il n'existe pas, et un remaniement préparatoire.

   **Critères d'acceptation** : observables et testables, cas d'erreur compris.
4. **Brouillon.** Écris `.ring/decoupage-<projet>.json` :

   ```json
   {
     "projet": 12,
     "epiques": [
       {
         "cle": "E1",
         "titre": "Gérer ses tâches",
         "objectif": "Ce que l'utilisateur peut faire une fois l'épique livrée.",
         "bloque_par": [],
         "tickets": [
           {
             "cle": "T1",
             "titre": "Créer une tâche",
             "a_construire": "Le comportement de bout en bout, avec les références P1 et R2 de la spec.",
             "ecrans": ["E1 Liste des tâches"],
             "criteres": ["Une tâche sans titre est refusée avec un message"],
             "bloque_par": []
           }
         ]
       }
     ]
   }
   ```

   `bloque_par` cite des clés du même niveau : des épiques pour une épique, des tickets de la même épique pour un ticket. Si un ticket dépend d'une autre épique, déclare la dépendance entre les épiques.
5. **Contrôle.** Lance `RING verifier <fichier>` et corrige les erreurs. Vérifie aussi que chaque parcours, règle et écran de la spec est couvert par au moins un ticket, et qu'aucun ticket ne sort du périmètre. Vise des épiques qui restent sous 20 fichiers et 300 lignes, sans mêler base de données ou sécurité au reste : elles pourront être fusionnées sans attendre l'humain.
6. **Publication.** Personne ne valide le découpage : lance `RING publier <fichier>` dès que le contrôle est bon. En cas de coupure, relance la même commande : les issues déjà créées sont réutilisées. Si la spec ne permet pas de découper sans trancher une question de produit, arrête-toi et demande : la spec devra être corrigée et réapprouvée.
7. Lance `RING statut <projet>`. Résume le découpage publié (épiques, dépendances, ce qui peut avancer en parallèle) et indique les épiques prêtes : `/ring:epique <numéro>`.
