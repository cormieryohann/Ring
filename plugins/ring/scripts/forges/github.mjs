// Adaptateur GitHub : issues, sous-issues et dépendances natives, pull requests, via gh.
import { ErreurRing } from './commun.mjs';

const CHAMPS = 'number,title,state,labels,parent,blockedBy,assignees,body,url';
export const LIMITE = 5000;
export const ASSOCIATIONS_FIABLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
export const CLE = /<!-- ring:cle=(\S+) -->/;

/** Vérifications GitHub (checks et statuts) : celles qui ont échoué et celles qui tournent encore. */
export function etatVerifications(rollup) {
  const echecs = [];
  const enCours = [];
  for (const c of rollup ?? []) {
    const nom = c.name || c.context || '?';
    const etat = c.__typename === 'StatusContext' ? c.state : c.status === 'COMPLETED' ? c.conclusion : 'PENDING';
    if (!etat || ['PENDING', 'EXPECTED'].includes(etat)) enCours.push(nom);
    else if (!['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(etat)) echecs.push(nom);
  }
  return { echecs, enCours };
}

export function forgeGithub(gh) {
  const forge = {
    nom: 'github',
    libelle: 'GitHub',
    affiche: (n) => `#${n}`,
    /** GitHub masque les commentaires HTML : les marques de Ring restent invisibles. */
    marqueCachee: (texte) => `<!-- ${texte} -->`,
    lireId(valeur, nom) {
      const n = Number(String(valeur ?? '').replace(/^#/, ''));
      if (!Number.isInteger(n) || n < 1) throw new ErreurRing(`${nom} attendu (exemple : 12).`);
      return n;
    },

    async verifier() {
      await gh(['auth', 'status']);
      const depot = JSON.parse(await gh(['repo', 'view', '--json', 'nameWithOwner,hasIssuesEnabled,isEmpty,viewerPermission']));
      if (!depot.hasIssuesEnabled) throw new ErreurRing(`Les issues sont désactivées sur ${depot.nameWithOwner}. Active-les dans les réglages du dépôt.`);
      if (depot.isEmpty) throw new ErreurRing(`${depot.nameWithOwner} n'a aucun commit. Pousse un premier commit avant de continuer.`);
      // GitHub ne renseigne pas ce droit pour une application : ses permissions sont vérifiées à la première écriture.
      if (depot.viewerPermission && !['ADMIN', 'MAINTAIN', 'WRITE'].includes(depot.viewerPermission)) throw new ErreurRing(`Ton compte n'a pas le droit d'écriture sur ${depot.nameWithOwner}.`);
      return depot.nameWithOwner;
    },

    /**
     * Lit toutes les issues : `gh issue list --label` passe par l'index de recherche de GitHub,
     * en retard de plusieurs secondes, ce qui créerait des doublons.
     */
    async issues() {
      const toutes = JSON.parse((await gh(['issue', 'list', '--state', 'all', '--limit', String(LIMITE), '--json', CHAMPS])) || '[]');
      if (toutes.length >= LIMITE) throw new ErreurRing(`Ce dépôt dépasse ${LIMITE} issues, la limite de Ring.`);
      return toutes.map((i) => ({ ...i, cle: CLE.exec(i.body ?? '')?.[1] ?? null }));
    },

    async commentaires(n) {
      const { comments } = JSON.parse(await gh(['issue', 'view', String(n), '--json', 'comments']));
      return (comments ?? []).map((c) => ({ fiable: ASSOCIATIONS_FIABLES.has(c.authorAssociation), corps: c.body }));
    },

    async creerIssue({ titre, label, parent, bloquePar = [], corps, cle }) {
      const args = ['issue', 'create', '--title', titre, '--label', label, '--body-file', '-'];
      if (parent) args.push('--parent', String(parent));
      if (bloquePar.length) args.push('--blocked-by', bloquePar.join(','));
      const url = await gh(args, `${corps.trim()}\n${cle ? `\n<!-- ring:cle=${cle} -->\n` : ''}`);
      const n = Number(/\/issues\/(\d+)\s*$/.exec(url)?.[1]);
      if (!n) throw new ErreurRing(`Réponse inattendue de gh à la création de « ${titre} » : ${url}`);
      return n;
    },

    async modifierCorps(n, corps) {
      const { body } = JSON.parse(await gh(['issue', 'view', String(n), '--json', 'body']));
      const cle = CLE.exec(body ?? '')?.[1];
      await gh(['issue', 'edit', String(n), '--body-file', '-'], `${corps.trim()}\n${cle ? `\n<!-- ring:cle=${cle} -->\n` : ''}`);
    },
    commenter: (n, corps) => gh(['issue', 'comment', String(n), '--body-file', '-'], corps),
    fermer: (n) => gh(['issue', 'close', String(n)]),
    ajouterLabel: (n, label) => gh(['issue', 'edit', String(n), '--add-label', label]),
    assigner: (n) => gh(['issue', 'edit', String(n), '--add-assignee', '@me']),

    async creerLabels(definitions) {
      const existants = new Set(JSON.parse((await gh(['label', 'list', '--limit', '1000', '--json', 'name'])) || '[]').map((x) => x.name));
      const manquants = Object.keys(definitions).filter((nom) => !existants.has(nom));
      for (const nom of manquants) await gh(['label', 'create', nom, '--color', definitions[nom][0], '--description', definitions[nom][1]]);
      return manquants.length;
    },

    /** Un jeton d'application GitHub ne donne pas accès à `gh api user`, mais répond à `viewer`. */
    async identite() {
      const login = await gh(['api', 'graphql', '-f', 'query={viewer{login}}', '--jq', '.data.viewer.login']);
      if (!login) throw new ErreurRing('Identité GitHub introuvable : vérifie la connexion avec « gh auth status ».');
      return { login, robot: login.endsWith('[bot]') };
    },

    // ---------- Pull requests ----------

    async prDeBranche(branche) {
      const liste = JSON.parse((await gh(['pr', 'list', '--head', branche, '--state', 'open', '--json', 'number,url'])) || '[]');
      return liste[0] ? { numero: liste[0].number, url: liste[0].url } : null;
    },

    async creerPR({ branche, titre, corps }) {
      const url = await gh(['pr', 'create', '--head', branche, '--title', titre, '--body-file', '-'], corps);
      const numero = Number(/\/pull\/(\d+)\s*$/.exec(url)?.[1]);
      if (!numero) throw new ErreurRing(`Réponse inattendue de gh à la création de la pull request : ${url}`);
      return { numero, url };
    },

    async voirPR(n) {
      const champs = 'number,url,state,isDraft,headRefName,headRefOid,body,changedFiles,additions,deletions,files,mergeable,mergeStateStatus,statusCheckRollup,labels';
      const pr = JSON.parse(await gh(['pr', 'view', String(n), '--json', champs]));
      return {
        numero: pr.number ?? n,
        url: pr.url,
        ouverte: pr.state === 'OPEN',
        fusionnee: pr.state === 'MERGED',
        brouillon: Boolean(pr.isDraft),
        branche: pr.headRefName ?? '',
        sha: pr.headRefOid,
        corps: pr.body ?? '',
        nbFichiers: pr.changedFiles ?? 0,
        ajouts: pr.additions ?? 0,
        suppressions: pr.deletions ?? 0,
        fichiers: (pr.files ?? []).map((f) => f.path),
        fusion: { MERGEABLE: 'oui', CONFLICTING: 'conflit' }[pr.mergeable] ?? 'inconnu',
        // Vérifications terminées mais fusion bloquée : une revue ou une règle de protection l'exige.
        blocages: pr.mergeStateStatus === 'BLOCKED' ? ['la protection de la branche exige une revue ou une autre condition'] : [],
        verifications: etatVerifications(pr.statusCheckRollup),
        critiqueMarquee: (pr.labels ?? []).some((l) => l.name === 'ring:critique'),
      };
    },

    diffPR: (n) => gh(['pr', 'diff', String(n), '--color', 'never']),
    modifierCorpsPR: (n, corps) => gh(['api', '--method', 'PATCH', `repos/{owner}/{repo}/pulls/${n}`, '-F', 'body=@-', '--silent'], corps),
    commenterPR: (n, texte) => gh(['pr', 'comment', String(n), '--body-file', '-'], texte),

    async marquerPR(n, label, definition) {
      await forge.creerLabels({ [label]: definition });
      await gh(['pr', 'edit', String(n), '--add-label', label]);
    },

    async fusionnerPR(pr) {
      const depot = JSON.parse(await gh(['repo', 'view', '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed']));
      const methode = depot.squashMergeAllowed ? '--squash' : depot.mergeCommitAllowed ? '--merge' : depot.rebaseMergeAllowed ? '--rebase' : null;
      if (!methode) throw new ErreurRing('Aucune méthode de fusion n\'est autorisée sur ce dépôt.');
      // --match-head-commit : rien ne doit avoir été poussé depuis l'analyse.
      await gh(['pr', 'merge', String(pr.numero), methode, '--match-head-commit', pr.sha]);
    },
  };
  return forge;
}
