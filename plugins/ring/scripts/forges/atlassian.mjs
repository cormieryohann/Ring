// Adaptateur Atlassian : tickets dans Jira, code et pull requests dans Bitbucket, via twg.
// Les descriptions Jira sont en format riche (ADF) : Ring les écrit en Markdown et les relit en texte.
// Parent et bloqueurs sont écrits sur une ligne Ring visible ; le parent natif de Jira est aussi posé
// là où sa hiérarchie le permet (sous un Epic), pour que les tableaux Jira restent lisibles.
import { ErreurRing, adfVersTexte, avecFichierTemporaire, joindreMeta, lier, numeroDe, separerMeta } from './commun.mjs';

/** Types Jira par défaut ; /ring:setup peut les changer (--types ticket=Récit,decision=Tâche). */
export const TYPES_JIRA = { projet: 'Epic', decision: 'Task', spec: 'Task', maquette: 'Task', epique: 'Epic', ticket: 'Story', correction: 'Bug' };
/** Types qui reçoivent aussi le parent natif de Jira : leur parent (projet, épique) est un Epic. */
const PARENT_NATIF = new Set(['decision', 'spec', 'maquette', 'ticket']);
const TYPES_RING = Object.keys(TYPES_JIRA);

/** Jira refuse les espaces dans un label et les deux-points compliquent le JQL : ring:spec devient ring-spec. */
const versJira = (label) => label.replace(/^ring:/, 'ring-');
const versRing = (label) => label.replace(/^ring-/, 'ring:');
const MARQUE_CRITIQUE = '[ring:critique]';

export function forgeAtlassian(twg, config) {
  const { projet, site, statutFait } = config.jira;
  const types = { ...TYPES_JIRA, ...config.jira.types };
  const { workspace, depot, strategie = 'merge_commit' } = config.bitbucket;
  const cle = (n) => `${projet}-${n}`;

  /** `--mode user` : une sortie JSON brute, même quand l'hôte demande la sortie résumée pour agents. */
  const appeler = async (args, { json = true } = {}) => {
    const sortie = await twg(['--mode', 'user', ...args, ...(json ? ['-o', 'json'] : [])]);
    if (!json) return sortie;
    const valeur = sortie ? JSON.parse(sortie) : null;
    if (valeur?.ok === false) throw new ErreurRing(`twg ${args.slice(0, 3).join(' ')} : ${valeur.error?.message ?? 'erreur'}`);
    return valeur;
  };
  const donnees = (v) => (v && !Array.isArray(v) && 'data' in v ? v.data : v);
  const jira = (args, options) => appeler(['jira', ...args, ...(site ? ['--site', site] : [])], options);
  const bb = (args, options) => appeler(['bitbucket', ...args, '--workspace', workspace, '--repo', depot], options);
  const champs = (i) => i.fields ?? i;
  const texte = (description) => (typeof description === 'string' ? description : adfVersTexte(description));

  async function requete(jql, listeChamps) {
    const issues = [];
    let apres;
    do {
      const v = await jira(['workitem', 'query', '--jql', jql, '--fields', listeChamps, '--limit', '100', ...(apres ? ['--after', apres] : [])]);
      issues.push(...(donnees(v)?.issues ?? []));
      apres = v?.pageInfo?.hasNextPage ? v.pageInfo.nextCursor : undefined;
    } while (apres);
    return issues;
  }

  const forge = {
    nom: 'atlassian',
    libelle: 'Bitbucket',
    affiche: cle,
    /** Les commentaires HTML ne survivent pas au format riche de Jira : la marque reste visible. */
    marqueCachee: (t) => t,
    lireId(valeur, nom) {
      const m = /^(?:([A-Z][A-Z0-9_]*)-)?#?(\d+)$/i.exec(String(valeur ?? '').trim());
      if (!m || Number(m[2]) < 1) throw new ErreurRing(`${nom} attendu (exemple : ${projet}-12).`);
      if (m[1] && m[1].toUpperCase() !== projet) throw new ErreurRing(`${valeur} n'est pas dans le projet Jira ${projet} configuré pour Ring.`);
      return Number(m[2]);
    },

    async verifier() {
      await appeler(['whoami']);
      await requete(`project = "${projet}" ORDER BY key ASC`, 'summary').catch((e) => {
        throw new ErreurRing(`Projet Jira ${projet} inaccessible : ${e.message}`);
      });
      await bb(['pull-requests', 'query', '--limit', '1']).catch((e) => {
        throw new ErreurRing(`Dépôt Bitbucket ${workspace}/${depot} inaccessible : ${e.message}`);
      });
      return `${projet} (Jira) avec ${workspace}/${depot} (Bitbucket)`;
    },

    async issues() {
      const labels = TYPES_RING.map((t) => `"ring-${t}"`).join(', ');
      const brutes = await requete(`project = "${projet}" AND labels in (${labels}) ORDER BY key ASC`, 'summary,status,labels,assignee,description,parent');
      return lier(
        brutes
          .filter((i) => String(i.key).startsWith(`${projet}-`))
          .map((i) => {
            const f = champs(i);
            const { corps, meta } = separerMeta(texte(f.description));
            const parentNatif = f.parent?.key?.startsWith(`${projet}-`) ? numeroDe(f.parent.key) : null;
            return {
              number: numeroDe(i.key),
              title: f.summary ?? '',
              state: f.status?.statusCategory?.key === 'done' ? 'CLOSED' : 'OPEN',
              labels: (f.labels ?? []).map((l) => ({ name: versRing(l) })),
              parentId: numeroDe(meta.parent) ?? parentNatif,
              bloque: meta.bloquePar.map(numeroDe).filter(Boolean),
              assignees: f.assignee ? [{ login: f.assignee.displayName ?? f.assignee.accountId }] : [],
              body: corps,
              url: i.url ?? f.url ?? '',
              cle: meta.cle,
            };
          }),
      );
    },

    async commentaires(n) {
      const tous = [];
      let apres;
      do {
        const v = await jira(['workitem', 'comment', 'query', '--issue-id', cle(n), '--first', '100', ...(apres ? ['--after', apres] : [])]);
        tous.push(...(donnees(v) ?? []));
        apres = v?.pageInfo?.hasNextPage ? v.pageInfo.nextCursor : undefined;
      } while (apres);
      // Un compte d'application (accountType « app ») n'est pas un humain de l'équipe.
      return tous.map((c) => ({ fiable: c.author?.accountType === 'atlassian', auteur: c.author?.displayName, corps: texte(c.body) }));
    },

    async creerIssue({ titre, label, parent, bloquePar = [], corps, cle: cleDecoupage }) {
      const type = label.replace(/^ring:/, '');
      const description = joindreMeta(corps, { parent: parent ? cle(parent) : null, bloquePar: bloquePar.map(cle), cle: cleDecoupage }, { cachee: false });
      const v = await avecFichierTemporaire(description, (fichier) =>
        jira([
          'workitem', 'create', '--space', projet, '--type', types[type], '--summary', titre,
          '--description-file', fichier, '--description-format', 'markdown', '--labels', versJira(label),
          ...(parent && PARENT_NATIF.has(type) ? ['--parent', cle(parent)] : []),
        ]),
      );
      const n = numeroDe(donnees(v)?.key ?? /"key"\s*:\s*"([A-Z0-9_]+-\d+)"/.exec(JSON.stringify(v))?.[1]);
      if (!n) throw new ErreurRing(`Réponse inattendue de Jira à la création de « ${titre} ».`);
      return n;
    },

    async modifierCorps(n, corps) {
      const v = await jira(['workitem', 'get', cle(n), '--fields', 'description']);
      const { meta } = separerMeta(texte(champs(donnees(v) ?? {}).description));
      await avecFichierTemporaire(joindreMeta(corps, meta, { cachee: false }), (fichier) =>
        jira(['workitem', 'update', '--id', cle(n), '--description-file', fichier, '--description-format', 'markdown']),
      );
    },
    commenter: (n, corps) =>
      avecFichierTemporaire(corps, (fichier) => jira(['workitem', 'comment', 'create', '--issue-id', cle(n), '--body-file', fichier, '--body-format', 'markdown'])),
    /** Le statut « fait » vient de la configuration : les workflows Jira diffèrent, et un mauvais choix (« Annulé ») mentirait. */
    fermer: (n) => jira(['workitem', 'update', '--id', cle(n), '--status', statutFait]),
    ajouterLabel: (n, label) => jira(['workitem', 'update', '--id', cle(n), '--add-labels', versJira(label)]),
    assigner: (n) => jira(['workitem', 'update', '--id', cle(n), '--assignee', 'me']),
    /** Jira crée les labels à la volée. */
    creerLabels: async () => 0,

    async identite() {
      const moi = donnees(await appeler(['whoami']));
      if (!moi?.accountId) throw new ErreurRing('Identité Atlassian introuvable : vérifie la connexion avec « twg whoami ».');
      return { login: moi.name ?? moi.accountId, robot: moi.accountType === 'app' };
    },

    // ---------- Pull requests Bitbucket ----------

    async prDeBranche(branche) {
      const v = donnees(await bb(['pull-requests', 'query', '--source', branche, '--state', 'OPEN']));
      const pr = (Array.isArray(v) ? v : (v?.values ?? []))[0];
      return pr ? { numero: pr.id, url: pr.links?.html?.href } : null;
    },

    async creerPR({ branche, titre, corps }) {
      const pr = donnees(await avecFichierTemporaire(corps, (fichier) => bb(['pull-requests', 'create', '--title', titre, '--source', branche, '--description-file', fichier])));
      if (!pr?.id) throw new ErreurRing('Réponse inattendue de Bitbucket à la création de la pull request.');
      return { numero: pr.id, url: pr.links?.html?.href };
    },

    async voirPR(n) {
      const [brute, stats, controles] = await Promise.all([
        bb(['pull-requests', 'get', String(n), '--statuses', '--comments']),
        bb(['pull-requests', 'diffstat', String(n), '--limit', '1000']),
        bb(['pull-requests', 'mergeability', String(n)]),
      ]);
      const pr = donnees(brute);
      const fichiers = donnees(stats) ?? [];
      const checks = donnees(controles) ?? [];
      const statuts = pr._statuses ?? [];
      const nomStatut = (s) => s.name || s.key || '?';
      const enAttente = (c) => ['PENDING', 'IN_PROGRESS', 'INPROGRESS', 'UNKNOWN'].includes(c.status);
      return {
        numero: pr.id ?? n,
        url: pr.links?.html?.href ?? '',
        ouverte: pr.state === 'OPEN',
        fusionnee: pr.state === 'MERGED',
        brouillon: Boolean(pr.draft),
        branche: pr.source?.branch?.name ?? '',
        sha: pr.source?.commit?.hash,
        corps: pr.description ?? '',
        nbFichiers: fichiers.length,
        ajouts: fichiers.reduce((s, f) => s + (f.lines_added ?? 0), 0),
        suppressions: fichiers.reduce((s, f) => s + (f.lines_removed ?? 0), 0),
        fichiers: fichiers.map((f) => f.new?.path ?? f.old?.path).filter(Boolean),
        fusion: checks.some((c) => /conflict/i.test(c.type) && c.status === 'FAILED') ? 'conflit' : checks.some(enAttente) ? 'inconnu' : 'oui',
        // Contrôles de fusion de Bitbucket (approbations, tâches…) : seul un humain peut les satisfaire.
        blocages: checks.filter((c) => c.blocking && c.status === 'FAILED' && !/conflict|build|pullrequest_state/i.test(c.type)).map((c) => `contrôle de fusion « ${c.type} » non satisfait`),
        verifications: {
          echecs: statuts.filter((s) => ['FAILED', 'STOPPED'].includes(s.state)).map(nomStatut),
          enCours: statuts.filter((s) => s.state === 'INPROGRESS').map(nomStatut),
        },
        // Bitbucket n'a pas de labels : la marque est un commentaire, que l'humain peut aussi écrire.
        critiqueMarquee: (pr._comments ?? []).some((c) => (c.content?.raw ?? '').includes(MARQUE_CRITIQUE)),
      };
    },

    diffPR: (n) => bb(['pull-requests', 'diff', String(n)], { json: false }),
    modifierCorpsPR: (n, corps) => avecFichierTemporaire(corps, (fichier) => bb(['pull-requests', 'update', '--pull-request', String(n), '--description-file', fichier])),
    commenterPR: (n, texteCommentaire) => avecFichierTemporaire(texteCommentaire, (fichier) => bb(['pull-requests', 'comment', 'create', '--pull-request', String(n), '--text-file', fichier])),
    async marquerPR(n, label) {
      if (label === 'ring:critique') await forge.commenterPR(n, `${MARQUE_CRITIQUE} La fusion de cette pull request revient à un humain.\n`);
    },

    async fusionnerPR(pr) {
      // Bitbucket n'a pas d'équivalent à --match-head-commit : on relit le dernier commit juste avant.
      const actuel = donnees(await bb(['pull-requests', 'get', String(pr.numero)]));
      if (actuel?.source?.commit?.hash !== pr.sha) throw new ErreurRing('un commit a été poussé depuis l\'analyse, relance « ring.mjs livrer »');
      await bb(['pull-requests', 'merge', '--pull-request', String(pr.numero), '--merge-strategy', strategie, '--wait']);
    },
  };
  return forge;
}
