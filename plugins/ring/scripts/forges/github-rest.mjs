// Adaptateur GitHub par l'API REST seule (`gh api`), pour les environnements où GraphQL est fermé,
// comme les sessions cloud de Claude Code. Même interface que l'adaptateur `gh` classique.
import { ErreurRing } from './commun.mjs';
import { ASSOCIATIONS_FIABLES, CLE, LIMITE, etatVerifications } from './github.mjs';

const DEPOT = 'repos/{owner}/{repo}';
const PAR_PAGE = 100;
const EN_PARALLELE = 8;

/** Appelle `action` sur chaque élément, quelques-uns à la fois. */
async function enLots(elements, action) {
  const resultats = new Array(elements.length);
  let suivant = 0;
  const travailleur = async () => {
    while (suivant < elements.length) {
      const i = suivant++;
      resultats[i] = await action(elements[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(EN_PARALLELE, elements.length) }, travailleur));
  return resultats;
}

const etat = (i) => (i.state === 'open' ? 'OPEN' : 'CLOSED');
const vue = (i) => ({ number: i.number, title: i.title, state: etat(i), url: i.html_url });
const majuscules = (x) => (x ? String(x).toUpperCase() : x);

export function forgeGithubRest(gh) {
  /** `gh api` ; un corps part en JSON sur stdin. */
  const api = async (chemin, { methode, corps, entetes = [] } = {}) => {
    const args = ['api', chemin];
    if (methode) args.push('--method', methode);
    for (const e of entetes) args.push('-H', e);
    if (corps !== undefined) args.push('--input', '-');
    const sortie = await gh(args, corps === undefined ? undefined : JSON.stringify(corps));
    return sortie;
  };
  const json = async (chemin, options) => {
    const sortie = await api(chemin, options);
    return sortie ? JSON.parse(sortie) : null;
  };
  /** Lit toutes les pages : `--paginate` peut s'arrêter sans erreur après la première. */
  const pages = async (chemin, extraire = (x) => x, limite = Infinity) => {
    const tout = [];
    for (let page = 1; ; page++) {
      const lot = extraire(await json(`${chemin}${chemin.includes('?') ? '&' : '?'}per_page=${PAR_PAGE}&page=${page}`)) ?? [];
      tout.push(...lot);
      if (lot.length < PAR_PAGE || tout.length >= limite) return tout;
    }
  };
  let depotEnCache;
  const depot = async () => (depotEnCache ??= await json(DEPOT));
  const idDe = async (n) => (await json(`${DEPOT}/issues/${n}`)).id;
  const corpsAvecCle = (corps, cle) => `${corps.trim()}\n${cle ? `\n<!-- ring:cle=${cle} -->\n` : ''}`;

  const forge = {
    nom: 'github',
    libelle: 'GitHub',
    affiche: (n) => `#${n}`,
    marqueCachee: (texte) => `<!-- ${texte} -->`,
    lireId(valeur, nom) {
      const n = Number(String(valeur ?? '').replace(/^#/, ''));
      if (!Number.isInteger(n) || n < 1) throw new ErreurRing(`${nom} attendu (exemple : 12).`);
      return n;
    },

    async verifier() {
      const d = await depot();
      if (!d.has_issues) throw new ErreurRing(`Les issues sont désactivées sur ${d.full_name}. Active-les dans les réglages du dépôt.`);
      try {
        await json(`${DEPOT}/commits?per_page=1`);
      } catch (e) {
        if (/empty/i.test(e.message)) throw new ErreurRing(`${d.full_name} n'a aucun commit. Pousse un premier commit avant de continuer.`);
        throw e;
      }
      const droits = d.permissions;
      if (droits && !droits.push && !droits.maintain && !droits.admin) throw new ErreurRing(`Ton compte n'a pas le droit d'écriture sur ${d.full_name}.`);
      return d.full_name;
    },

    /**
     * L'API REST ne donne ni le parent ni les bloqueurs dans la liste des issues.
     * Dans Ring, seuls les projets et les épiques ont des enfants, et seules les épiques
     * et les tickets ouverts ont des bloqueurs qui comptent : on ne lit que ceux-là.
     */
    async issues() {
      const brutes = (await pages(`${DEPOT}/issues?state=all`, (x) => x, LIMITE + 1)).filter((i) => !i.pull_request);
      if (brutes.length >= LIMITE) throw new ErreurRing(`Ce dépôt dépasse ${LIMITE} issues, la limite de Ring.`);
      const a = (i, ...noms) => i.labels.some((l) => noms.includes(l.name));
      const parent = new Map();
      const parents = brutes.filter((i) => a(i, 'ring:projet', 'ring:epique'));
      await enLots(parents, async (p) => {
        for (const enfant of await pages(`${DEPOT}/issues/${p.number}/sub_issues`)) parent.set(enfant.number, vue(p));
      });
      const bloques = new Map();
      const aLire = brutes.filter((i) => i.state === 'open' && a(i, 'ring:epique', 'ring:ticket'));
      await enLots(aLire, async (i) => bloques.set(i.number, (await pages(`${DEPOT}/issues/${i.number}/dependencies/blocked_by`)).map(vue)));
      return brutes.map((i) => ({
        number: i.number,
        title: i.title,
        state: etat(i),
        labels: i.labels.map((l) => ({ name: l.name })),
        parent: parent.get(i.number) ?? null,
        blockedBy: { nodes: bloques.get(i.number) ?? [] },
        assignees: (i.assignees ?? []).map((u) => ({ login: u.login })),
        body: i.body ?? '',
        url: i.html_url,
        cle: CLE.exec(i.body ?? '')?.[1] ?? null,
      }));
    },

    async commentaires(n) {
      return (await pages(`${DEPOT}/issues/${n}/comments`)).map((c) => ({ fiable: ASSOCIATIONS_FIABLES.has(c.author_association), corps: c.body }));
    },

    async creerIssue({ titre, label, parent, bloquePar = [], corps, cle }) {
      const issue = await json(`${DEPOT}/issues`, { methode: 'POST', corps: { title: titre, body: corpsAvecCle(corps, cle), labels: [label] } });
      const n = issue?.number;
      if (!n) throw new ErreurRing(`Réponse inattendue de GitHub à la création de « ${titre} ».`);
      try {
        if (parent) await api(`${DEPOT}/issues/${parent}/sub_issues`, { methode: 'POST', corps: { sub_issue_id: issue.id } });
        for (const b of bloquePar) await api(`${DEPOT}/issues/${n}/dependencies/blocked_by`, { methode: 'POST', corps: { issue_id: await idDe(b) } });
      } catch (e) {
        throw new ErreurRing(`#${n} « ${titre} » est créée, mais ses liens (parent, bloqueurs) n'ont pas pu être posés : ${e.message}`);
      }
      return n;
    },

    async modifierCorps(n, corps) {
      const { body } = await json(`${DEPOT}/issues/${n}`);
      await api(`${DEPOT}/issues/${n}`, { methode: 'PATCH', corps: { body: corpsAvecCle(corps, CLE.exec(body ?? '')?.[1]) } });
    },
    commenter: (n, corps) => api(`${DEPOT}/issues/${n}/comments`, { methode: 'POST', corps: { body: corps } }),
    fermer: (n) => api(`${DEPOT}/issues/${n}`, { methode: 'PATCH', corps: { state: 'closed', state_reason: 'completed' } }),
    ajouterLabel: (n, label) => api(`${DEPOT}/issues/${n}/labels`, { methode: 'POST', corps: { labels: [label] } }),
    async assigner(n) {
      const { login } = await forge.identite();
      await api(`${DEPOT}/issues/${n}/assignees`, { methode: 'POST', corps: { assignees: [login] } });
    },

    async creerLabels(definitions) {
      const existants = new Set((await pages(`${DEPOT}/labels`)).map((x) => x.name));
      const manquants = Object.keys(definitions).filter((nom) => !existants.has(nom));
      for (const nom of manquants) {
        await api(`${DEPOT}/labels`, { methode: 'POST', corps: { name: nom, color: definitions[nom][0], description: definitions[nom][1] } });
      }
      return manquants.length;
    },

    async identite() {
      let login;
      try {
        login = (await json('user'))?.login;
      } catch {
        // Un jeton d'application GitHub n'a pas accès à `user` : seul GraphQL connaît son nom.
        login = await gh(['api', 'graphql', '-f', 'query={viewer{login}}', '--jq', '.data.viewer.login']).catch(() => null);
      }
      if (!login) throw new ErreurRing('Identité GitHub introuvable : vérifie la connexion avec « gh api user ».');
      return { login, robot: login.endsWith('[bot]') };
    },

    // ---------- Pull requests ----------

    async prDeBranche(branche) {
      const proprietaire = (await depot()).owner.login;
      const [pr] = await json(`${DEPOT}/pulls?state=open&head=${encodeURIComponent(`${proprietaire}:${branche}`)}`);
      return pr ? { numero: pr.number, url: pr.html_url } : null;
    },

    async creerPR({ branche, titre, corps }) {
      const pr = await json(`${DEPOT}/pulls`, { methode: 'POST', corps: { title: titre, head: branche, base: (await depot()).default_branch, body: corps } });
      if (!pr?.number) throw new ErreurRing('Réponse inattendue de GitHub à la création de la pull request.');
      return { numero: pr.number, url: pr.html_url };
    },

    async voirPR(n) {
      const pr = await json(`${DEPOT}/pulls/${n}`);
      const sha = pr.head?.sha;
      const [fichiers, checks, statuts] = await Promise.all([
        pages(`${DEPOT}/pulls/${n}/files`),
        sha ? pages(`${DEPOT}/commits/${sha}/check-runs`, (x) => x?.check_runs) : [],
        // Un jeton d'application sans le droit « Commit statuses » ne lit pas les anciens statuts (403) : on s'en tient
        // aux checks. La protection de branche de GitHub exige toujours les statuts obligatoires au moment de fusionner.
        sha ? json(`${DEPOT}/commits/${sha}/status`).catch((e) => (/HTTP 403|not accessible/i.test(e.message) ? null : Promise.reject(e))) : null,
      ]);
      const rollup = [
        ...checks.map((c) => ({ name: c.name, status: majuscules(c.status), conclusion: majuscules(c.conclusion) })),
        ...(statuts?.statuses ?? []).map((s) => ({ __typename: 'StatusContext', context: s.context, state: majuscules(s.state) })),
      ];
      return {
        numero: pr.number ?? n,
        url: pr.html_url,
        ouverte: pr.state === 'open',
        fusionnee: Boolean(pr.merged),
        brouillon: Boolean(pr.draft),
        branche: pr.head?.ref ?? '',
        sha,
        corps: pr.body ?? '',
        nbFichiers: pr.changed_files ?? 0,
        ajouts: pr.additions ?? 0,
        suppressions: pr.deletions ?? 0,
        fichiers: fichiers.map((f) => f.filename),
        fusion: pr.mergeable === true ? 'oui' : pr.mergeable_state === 'dirty' ? 'conflit' : 'inconnu',
        blocages: pr.mergeable_state === 'blocked' ? ['la protection de la branche exige une revue ou une autre condition'] : [],
        verifications: etatVerifications(rollup),
        critiqueMarquee: (pr.labels ?? []).some((l) => l.name === 'ring:critique'),
      };
    },

    diffPR: (n) => api(`${DEPOT}/pulls/${n}`, { entetes: ['Accept: application/vnd.github.diff'] }),
    modifierCorpsPR: (n, corps) => api(`${DEPOT}/pulls/${n}`, { methode: 'PATCH', corps: { body: corps } }),
    commenterPR: (n, texte) => api(`${DEPOT}/issues/${n}/comments`, { methode: 'POST', corps: { body: texte } }),

    async marquerPR(n, label, definition) {
      await forge.creerLabels({ [label]: definition });
      await forge.ajouterLabel(n, label);
    },

    async fusionnerPR(pr) {
      const d = await depot();
      const methode = d.allow_squash_merge ? 'squash' : d.allow_merge_commit ? 'merge' : d.allow_rebase_merge ? 'rebase' : null;
      if (!methode) throw new ErreurRing('Aucune méthode de fusion n\'est autorisée sur ce dépôt.');
      // sha : rien ne doit avoir été poussé depuis l'analyse.
      await api(`${DEPOT}/pulls/${pr.numero}/merge`, { methode: 'PUT', corps: { merge_method: methode, sha: pr.sha } });
    },
  };
  return forge;
}

/** L'API REST seule : demandée par RING_GITHUB_API=rest, ou d'office dans une session cloud de Claude Code. */
export const apiRestDemandee = (env = process.env) =>
  env.RING_GITHUB_API === 'rest' || (env.RING_GITHUB_API !== 'gh' && env.CLAUDE_CODE_REMOTE === 'true');
