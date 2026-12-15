// Adaptateur GitLab : issues et merge requests, via l'API REST de glab.
// GitLab Free n'a ni sous-issues ni liens « bloqué par » : parent et bloqueurs sont
// écrits sur une ligne Ring, en commentaire HTML à la fin de la description.
import { ErreurRing, joindreMeta, jsonsALaSuite, lier, numeroDe, separerMeta } from './commun.mjs';

const PROJET = 'projects/:fullpath';
const DEVELOPPEUR = 30; // niveau d'accès GitLab à partir duquel un commentaire fait foi
const ROBOT = /^(project|group)_\d+_bot/;

/** Statuts de fusion de GitLab qui exigent un geste humain. */
const BLOCAGES = {
  not_approved: 'une approbation est exigée',
  requested_changes: 'des changements ont été demandés',
  discussions_not_resolved: 'des discussions ne sont pas résolues',
  blocked_status: 'une autre merge request la bloque',
  jira_association_missing: 'une association Jira est exigée',
  security_policy_violations: 'une règle de sécurité l\'empêche',
  merge_request_blocked: 'elle est bloquée',
  external_status_checks: 'des contrôles externes ne sont pas passés',
  merge_time: 'une heure de fusion est imposée',
  locked_paths: 'des chemins sont verrouillés',
  locked_lfs_files: 'des fichiers LFS sont verrouillés',
};

export function forgeGitlab(glab) {
  const api = async (chemin, { methode = 'GET', corps, pages = false } = {}) => {
    const args = ['api', chemin];
    if (methode !== 'GET') args.push('--method', methode);
    if (pages) args.push('--paginate');
    if (corps !== undefined) args.push('--header', 'Content-Type: application/json', '--input', '-');
    const sortie = await glab(args, corps === undefined ? undefined : JSON.stringify(corps));
    if (!pages) return sortie ? JSON.parse(sortie) : null;
    return jsonsALaSuite(sortie).flat(); // --paginate écrit les pages à la suite
  };
  const meta = (parent, bloquePar, cle) => ({ parent: parent ? `#${parent}` : null, bloquePar: bloquePar.map((b) => `#${b}`), cle });
  let membres;
  const niveaux = async () => (membres ??= new Map((await api(`${PROJET}/members/all?per_page=100`, { pages: true })).map((m) => [m.id, m.access_level])));
  let projet;
  const lireProjet = async () => (projet ??= await api(PROJET));
  const diffs = new Map();

  const forge = {
    nom: 'gitlab',
    libelle: 'GitLab',
    affiche: (n) => `#${n}`,
    marqueCachee: (texte) => `<!-- ${texte} -->`,
    lireId(valeur, nom) {
      const n = Number(String(valeur ?? '').replace(/^[#!]/, ''));
      if (!Number.isInteger(n) || n < 1) throw new ErreurRing(`${nom} attendu (exemple : 12).`);
      return n;
    },

    async verifier() {
      const p = await lireProjet();
      if (!p.issues_enabled) throw new ErreurRing(`Les issues sont désactivées sur ${p.path_with_namespace}. Active-les dans les réglages du projet.`);
      if (p.empty_repo) throw new ErreurRing(`${p.path_with_namespace} n'a aucun commit. Pousse un premier commit avant de continuer.`);
      const acces = Math.max(p.permissions?.project_access?.access_level ?? 0, p.permissions?.group_access?.access_level ?? 0);
      if (acces && acces < DEVELOPPEUR) throw new ErreurRing(`Ton compte n'a pas le droit d'écriture sur ${p.path_with_namespace}.`);
      return p.path_with_namespace;
    },

    async issues() {
      const toutes = await api(`${PROJET}/issues?scope=all&state=all&per_page=100`, { pages: true });
      return lier(
        toutes
          .filter((i) => (i.labels ?? []).some((l) => l.startsWith('ring:')))
          .map((i) => {
            const { corps, meta: m } = separerMeta(i.description);
            return {
              number: i.iid,
              title: i.title,
              state: i.state === 'closed' ? 'CLOSED' : 'OPEN',
              labels: i.labels.map((name) => ({ name })),
              parentId: numeroDe(m.parent),
              bloque: m.bloquePar.map(numeroDe).filter(Boolean),
              assignees: (i.assignees ?? []).map((a) => ({ login: a.username })),
              body: corps,
              url: i.web_url,
              cle: m.cle,
            };
          }),
      );
    },

    async commentaires(n) {
      const [notes, acces] = await Promise.all([api(`${PROJET}/issues/${n}/notes?sort=asc&per_page=100`, { pages: true }), niveaux()]);
      return notes
        .filter((x) => !x.system)
        .map((x) => ({ fiable: (acces.get(x.author?.id) ?? 0) >= DEVELOPPEUR && !ROBOT.test(x.author?.username ?? ''), auteur: x.author?.username, corps: x.body ?? '' }));
    },

    async creerIssue({ titre, label, parent, bloquePar = [], corps, cle }) {
      const i = await api(`${PROJET}/issues`, { methode: 'POST', corps: { title: titre, labels: label, description: joindreMeta(corps, meta(parent, bloquePar, cle), { cachee: true }) } });
      if (!i?.iid) throw new ErreurRing(`Réponse inattendue de GitLab à la création de « ${titre} ».`);
      return i.iid;
    },

    async modifierCorps(n, corps) {
      const actuelle = await api(`${PROJET}/issues/${n}`);
      await api(`${PROJET}/issues/${n}`, { methode: 'PUT', corps: { description: joindreMeta(corps, separerMeta(actuelle.description).meta, { cachee: true }) } });
    },
    commenter: (n, corps) => api(`${PROJET}/issues/${n}/notes`, { methode: 'POST', corps: { body: corps } }),
    fermer: (n) => api(`${PROJET}/issues/${n}`, { methode: 'PUT', corps: { state_event: 'close' } }),
    ajouterLabel: (n, label) => api(`${PROJET}/issues/${n}`, { methode: 'PUT', corps: { add_labels: label } }),
    async assigner(n) {
      const [moi, issue] = await Promise.all([api('user'), api(`${PROJET}/issues/${n}`)]);
      const ids = new Set([...(issue.assignees ?? []).map((a) => a.id), moi.id]);
      await api(`${PROJET}/issues/${n}`, { methode: 'PUT', corps: { assignee_ids: [...ids] } });
    },

    async creerLabels(definitions) {
      const existants = new Set((await api(`${PROJET}/labels?per_page=100`, { pages: true })).map((l) => l.name));
      const manquants = Object.keys(definitions).filter((nom) => !existants.has(nom));
      for (const nom of manquants) await api(`${PROJET}/labels`, { methode: 'POST', corps: { name: nom, color: `#${definitions[nom][0]}`, description: definitions[nom][1] } });
      return manquants.length;
    },

    async identite() {
      const moi = await api('user');
      if (!moi?.username) throw new ErreurRing('Identité GitLab introuvable : vérifie la connexion avec « glab auth status ».');
      return { login: moi.username, robot: Boolean(moi.bot) || ROBOT.test(moi.username) };
    },

    // ---------- Merge requests ----------

    async prDeBranche(branche) {
      const liste = await api(`${PROJET}/merge_requests?state=opened&source_branch=${encodeURIComponent(branche)}`);
      return liste?.[0] ? { numero: liste[0].iid, url: liste[0].web_url } : null;
    },

    async creerPR({ branche, titre, corps }) {
      const { default_branch: cible } = await lireProjet();
      const mr = await api(`${PROJET}/merge_requests`, { methode: 'POST', corps: { source_branch: branche, target_branch: cible, title: titre, description: corps } });
      if (!mr?.iid) throw new ErreurRing('Réponse inattendue de GitLab à la création de la merge request.');
      return { numero: mr.iid, url: mr.web_url };
    },

    async voirPR(n) {
      const [mr, morceaux] = await Promise.all([api(`${PROJET}/merge_requests/${n}`), api(`${PROJET}/merge_requests/${n}/diffs?per_page=100`, { pages: true })]);
      // GitLab ne donne que les hunks : on reconstitue un diff unifié, et on compte les lignes nous-mêmes.
      const texte = morceaux.map((d) => `diff --git a/${d.old_path} b/${d.new_path}\n${d.diff ?? ''}`).join('\n');
      diffs.set(n, texte);
      const lignes = texte.split('\n').filter((l) => !/^(diff --git|@@|\+\+\+ |--- )/.test(l));
      const statut = mr.detailed_merge_status;
      const pipeline = mr.head_pipeline?.status;
      return {
        numero: mr.iid ?? n,
        url: mr.web_url,
        ouverte: mr.state === 'opened',
        fusionnee: mr.state === 'merged',
        brouillon: Boolean(mr.draft ?? mr.work_in_progress),
        branche: mr.source_branch ?? '',
        sha: mr.sha,
        corps: mr.description ?? '',
        nbFichiers: morceaux.length,
        ajouts: lignes.filter((l) => l.startsWith('+')).length,
        suppressions: lignes.filter((l) => l.startsWith('-')).length,
        fichiers: morceaux.map((d) => d.new_path ?? d.old_path),
        fusion: statut === 'mergeable' ? 'oui' : ['conflict', 'need_rebase'].includes(statut) ? 'conflit' : 'inconnu',
        blocages: Object.hasOwn(BLOCAGES, statut) ? [BLOCAGES[statut]] : [],
        verifications: {
          echecs: ['failed', 'canceled'].includes(pipeline) ? ['pipeline'] : [],
          enCours: pipeline && !['success', 'skipped', 'manual', 'failed', 'canceled'].includes(pipeline) ? ['pipeline'] : [],
        },
        critiqueMarquee: (mr.labels ?? []).includes('ring:critique'),
      };
    },

    async diffPR(n) {
      if (!diffs.has(n)) await forge.voirPR(n);
      return diffs.get(n);
    },
    modifierCorpsPR: (n, corps) => api(`${PROJET}/merge_requests/${n}`, { methode: 'PUT', corps: { description: corps } }),
    commenterPR: (n, texte) => api(`${PROJET}/merge_requests/${n}/notes`, { methode: 'POST', corps: { body: texte } }),
    async marquerPR(n, label, definition) {
      await forge.creerLabels({ [label]: definition });
      await api(`${PROJET}/merge_requests/${n}`, { methode: 'PUT', corps: { add_labels: label } });
    },

    async fusionnerPR(pr) {
      const { squash_option: squash } = await lireProjet();
      // `sha` : GitLab refuse la fusion si un commit a été poussé depuis l'analyse.
      await api(`${PROJET}/merge_requests/${pr.numero}/merge`, { methode: 'PUT', corps: { sha: pr.sha, squash: ['always', 'default_on'].includes(squash) } });
    },
  };
  return forge;
}
