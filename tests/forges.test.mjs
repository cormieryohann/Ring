// Les adaptateurs GitLab, Atlassian et GitHub REST, contre des faux glab, twg et gh api en mémoire.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { adfVersTexte, joindreMeta, jsonsALaSuite, separerMeta } from '../plugins/ring/scripts/forges/commun.mjs';
import { apiRestDemandee, forgeGithubRest } from '../plugins/ring/scripts/forges/github-rest.mjs';
import { creerForge } from '../plugins/ring/scripts/forges/index.mjs';
import { blocConstats, executer, verifierConstats } from '../plugins/ring/scripts/ring.mjs';

const CONFIG_ATLASSIAN = {
  version: 1,
  forge: 'atlassian',
  jira: { projet: 'PROJ', statutFait: 'Terminé', types: { projet: 'Epic', decision: 'Task', spec: 'Task', maquette: 'Task', epique: 'Epic', ticket: 'Story' } },
  bitbucket: { workspace: 'ws', depot: 'app', strategie: 'squash' },
};

// ---------- Faux GitLab ----------

function fauxGitlab() {
  const issues = new Map();
  const mrs = new Map();
  const labels = new Set();
  const appels = [];
  const moi = { id: 7, username: 'alice' };
  const membres = [{ id: 7, access_level: 40 }, { id: 9, access_level: 10 }];
  const projet = { path_with_namespace: 'g/app', issues_enabled: true, empty_repo: false, default_branch: 'main', squash_option: 'default_on', permissions: { project_access: { access_level: 40 } } };
  const vueIssue = (iid) => ({ iid, ...issues.get(iid), web_url: `https://gitlab.com/g/app/-/issues/${iid}` });
  // --paginate : chaque page est écrite à la suite, comme le fait glab.
  const pages = (liste) => (liste.length < 2 ? JSON.stringify(liste) : JSON.stringify(liste.slice(0, 1)) + '\n' + JSON.stringify(liste.slice(1)));
  const glab = async (args, entree) => {
    appels.push(args.join(' '));
    assert.equal(args[0], 'api');
    const methode = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET';
    const corps = args.includes('--input') ? JSON.parse(entree) : undefined;
    const [chemin] = args[1].replace(/^projects\/:fullpath\/?/, '').split('?');
    const r = (x) => JSON.stringify(x);
    if (args[1] === 'user') return r(moi);
    if (args[1] === 'projects/:fullpath') return r(projet);
    if (chemin === 'members/all') return pages(membres);
    if (chemin === 'labels') {
      if (methode === 'POST') return labels.add(corps.name), r({});
      return pages([...labels].map((name) => ({ name })));
    }
    if (chemin === 'issues') {
      if (methode === 'POST') {
        const iid = issues.size + 1;
        issues.set(iid, { title: corps.title, labels: [corps.labels], description: corps.description, state: 'opened', assignees: [], notes: [] });
        return r(vueIssue(iid));
      }
      return pages([...issues.keys()].map(vueIssue));
    }
    let m = /^issues\/(\d+)(\/notes)?$/.exec(chemin);
    if (m) {
      const i = issues.get(Number(m[1]));
      if (m[2] && methode === 'POST') return i.notes.push({ body: corps.body, author: { id: moi.id, username: moi.username } }), r({});
      if (m[2]) return pages(i.notes);
      if (methode === 'PUT') {
        if (corps.description !== undefined) i.description = corps.description;
        if (corps.add_labels) i.labels.push(corps.add_labels);
        if (corps.state_event === 'close') i.state = 'closed';
        if (corps.assignee_ids) i.assignees = corps.assignee_ids.map((id) => ({ id, username: id === moi.id ? moi.username : `u${id}` }));
      }
      return r(vueIssue(Number(m[1])));
    }
    if (chemin === 'merge_requests') {
      if (methode === 'POST') {
        const iid = mrs.size + 1;
        mrs.set(iid, { iid, source_branch: corps.source_branch, target_branch: corps.target_branch, title: corps.title, description: corps.description, state: 'opened', labels: [], notes: [], web_url: `https://gitlab.com/g/app/-/merge_requests/${iid}` });
        return r(mrs.get(iid));
      }
      const source = new URLSearchParams(args[1].split('?')[1]).get('source_branch');
      return r([...mrs.values()].filter((x) => x.state === 'opened' && x.source_branch === source));
    }
    m = /^merge_requests\/(\d+)(\/diffs|\/notes|\/merge)?$/.exec(chemin);
    if (m) {
      const mr = mrs.get(Number(m[1]));
      if (m[2] === '/diffs') return pages(mr.diffs ?? []);
      if (m[2] === '/notes') return mr.notes.push(corps.body), r({});
      if (m[2] === '/merge') return (mr.fusion = corps), (mr.state = 'merged'), r(mr);
      if (methode === 'PUT') {
        if (corps.description !== undefined) mr.description = corps.description;
        if (corps.add_labels) mr.labels.push(corps.add_labels);
      }
      return r(mr);
    }
    throw new Error(`Route inattendue : ${methode} ${args[1]}`);
  };
  return { glab, issues, mrs, labels, appels, membres };
}

// ---------- Faux twg (Jira et Bitbucket) ----------

/** Markdown vers ADF, assez pour les textes de Ring : titres, listes, paragraphes. */
function versAdf(markdown) {
  const blocs = markdown.trim().split(/\n{2,}/);
  return {
    type: 'doc',
    version: 1,
    content: blocs.map((b) => {
      const titre = /^(#+) (.*)$/.exec(b);
      if (titre) return { type: 'heading', attrs: { level: titre[1].length }, content: [{ type: 'text', text: titre[2] }] };
      if (/^- /.test(b)) return { type: 'bulletList', content: b.split('\n').map((l) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: l.slice(2) }] }] })) };
      const morceaux = b.split('\n').flatMap((l, i) => [...(i ? [{ type: 'hardBreak' }] : []), { type: 'text', text: l }]);
      return { type: 'paragraph', content: morceaux };
    }),
  };
}

function fauxTwg({ accountType = 'atlassian' } = {}) {
  const issues = new Map();
  const prs = new Map();
  const appels = [];
  const option = (args, nom) => (args.includes(nom) ? args[args.indexOf(nom) + 1] : undefined);
  const lire = (args, nom) => readFileSync(option(args, nom), 'utf8');
  const vue = (n) => {
    const i = issues.get(n);
    return {
      key: `PROJ-${n}`,
      summary: i.summary,
      status: { name: i.statut, statusCategory: { key: i.statut === 'Terminé' ? 'done' : 'new' } },
      labels: i.labels,
      assignee: i.assignee ? { displayName: i.assignee, accountId: 'acc' } : null,
      description: versAdf(i.description),
      parent: i.parent ? { key: i.parent } : null,
      url: `https://site.atlassian.net/browse/PROJ-${n}`,
    };
  };
  const twg = async (brut) => {
    appels.push(brut.join(' '));
    assert.deepEqual(brut.slice(0, 2), ['--mode', 'user']);
    const args = brut.slice(2);
    const json = (x) => JSON.stringify(x);
    if (args[0] === 'whoami') return json({ data: { accountId: 'acc', name: 'Alice', accountType } });
    if (args[0] === 'jira') {
      const [, , action, sous] = args;
      if (action === 'query') {
        // Deux issues par page, pour suivre le curseur.
        const toutes = [...issues.keys()].filter((n) => issues.get(n).labels.some((l) => option(args, '--jql').includes(`"${l}"`)) || !option(args, '--jql').includes('labels in'));
        const debut = Number(option(args, '--after') ?? 0);
        const page = toutes.slice(debut, debut + 2);
        return json({ data: { issues: page.map(vue) }, pageInfo: { hasNextPage: debut + 2 < toutes.length, nextCursor: String(debut + 2) } });
      }
      if (action === 'create') {
        const n = issues.size + 1;
        assert.equal(option(args, '--description-format'), 'markdown');
        issues.set(n, { summary: option(args, '--summary'), type: option(args, '--type'), labels: option(args, '--labels').split(','), description: lire(args, '--description-file'), parent: option(args, '--parent'), statut: 'À faire', commentaires: [] });
        return json({ data: { key: `PROJ-${n}`, id: String(1000 + n) } });
      }
      if (action === 'get') return json({ data: vue(Number(args[3].split('-')[1])) });
      if (action === 'update') {
        const i = issues.get(Number(option(args, '--id').split('-')[1]));
        if (args.includes('--description-file')) i.description = lire(args, '--description-file');
        if (args.includes('--status')) i.statut = option(args, '--status');
        if (args.includes('--add-labels')) i.labels.push(option(args, '--add-labels'));
        if (args.includes('--assignee')) i.assignee = 'Alice';
        return json({ data: {} });
      }
      if (action === 'comment') {
        const i = issues.get(Number(option(args, '--issue-id').split('-')[1]));
        if (sous === 'create') return i.commentaires.push({ author: { accountType, displayName: 'Alice' }, body: versAdf(lire(args, '--body-file')) }), json({ data: {} });
        return json({ data: i.commentaires, pageInfo: { hasNextPage: false } });
      }
    }
    if (args[0] === 'bitbucket') {
      assert.deepEqual([option(args, '--workspace'), option(args, '--repo')], ['ws', 'app']);
      const [, , action, sous] = args;
      const id = Number(option(args, '--pull-request') ?? args[3]);
      if (action === 'query') {
        const source = option(args, '--source');
        return json([...prs.values()].filter((p) => p.state === 'OPEN' && (!source || p.source.branch.name === source)));
      }
      if (action === 'create') {
        const n = prs.size + 1;
        prs.set(n, { id: n, title: option(args, '--title'), description: lire(args, '--description-file'), state: 'OPEN', draft: false, source: { branch: { name: option(args, '--source') }, commit: { hash: 'abc123def456' } }, links: { html: { href: `https://bitbucket.org/ws/app/pull-requests/${n}` } }, _statuses: [], _comments: [], diffstat: [], checks: [], diff: '' });
        return json(prs.get(n));
      }
      const pr = prs.get(id);
      if (action === 'get') return json(pr);
      if (action === 'diffstat') return json(pr.diffstat);
      if (action === 'mergeability') return json(pr.checks);
      if (action === 'diff') return pr.diff;
      if (action === 'update') return (pr.description = lire(args, '--description-file')), json(pr);
      if (action === 'comment' && sous === 'create') return pr._comments.push({ content: { raw: lire(args, '--text-file') } }), json({});
      if (action === 'merge') return (pr.fusion = option(args, '--merge-strategy')), (pr.state = 'MERGED'), json(pr);
    }
    throw new Error(`Commande inattendue : ${args.join(' ')}`);
  };
  return { twg, issues, prs, appels };
}

// ---------- Faux GitHub, par l'API REST seule (gh api) ----------

function fauxGithubRest({ login = 'alice' } = {}) {
  const issues = new Map();
  const prs = new Map();
  const labels = new Set();
  const appels = [];
  const robot = login.endsWith('[bot]');
  let dernier = 0;
  const depot = { full_name: 'o/r', has_issues: true, permissions: { push: true }, owner: { login: 'o' }, default_branch: 'main', allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true };
  const url = (n) => `https://github.com/o/r/issues/${n}`;
  const vue = (n) => {
    const i = issues.get(n);
    return { id: 1000 + n, number: n, title: i.title, state: i.state, html_url: url(n), body: i.body, labels: i.labels.map((name) => ({ name })), assignees: i.assignees.map((l) => ({ login: l })) };
  };
  const parId = (id) => id - 1000;
  const page = (liste, q) => {
    const taille = Number(q.get('per_page') ?? 30);
    const p = Number(q.get('page') ?? 1);
    return liste.slice((p - 1) * taille, p * taille);
  };
  const gh = async (args, entree) => {
    appels.push(args.join(' '));
    assert.equal(args[0], 'api');
    const option = (nom) => (args.includes(nom) ? args[args.indexOf(nom) + 1] : undefined);
    if (args[1] === 'graphql') throw new Error('GraphQL is not available');
    const methode = option('--method') ?? 'GET';
    const corps = args.includes('--input') ? JSON.parse(entree) : null;
    const [chemin, requete = ''] = args[1].split('?');
    const q = new URLSearchParams(requete);
    const json = (x) => JSON.stringify(x);
    if (chemin === 'user') return json({ login });
    assert.ok(chemin.startsWith('repos/{owner}/{repo}'), chemin);
    const r = chemin.slice('repos/{owner}/{repo}'.length).split('/').filter(Boolean);
    const route = `${methode} ${r.map((x) => (/^\d+$/.test(x) ? ':n' : x.length === 40 || x === 'abc' ? ':sha' : x)).join('/')}`;
    const n = Number(r[1]);
    const issue = issues.get(n);
    switch (route) {
      case 'GET ': return json(depot);
      case 'GET commits': return json([{ sha: 'abc' }]);
      case 'GET labels': return json(page([...labels].map((name) => ({ name })), q));
      case 'POST labels': assert.ok(!labels.has(corps.name)); labels.add(corps.name); return json(corps);
      case 'GET issues': {
        // L'API REST mêle les pull requests aux issues.
        const tout = [...[...issues.keys()].map(vue), ...[...prs.keys()].map((k) => ({ number: k, title: 'PR', state: 'open', labels: [], pull_request: {} }))];
        return json(page(tout, q));
      }
      case 'POST issues': {
        for (const l of corps.labels) assert.ok(labels.has(l), `label inexistant : ${l}`);
        issues.set(++dernier, { title: corps.title, body: corps.body, state: 'open', labels: [...corps.labels], assignees: [], comments: [], enfants: [], bloque: [] });
        return json(vue(dernier));
      }
      case 'GET issues/:n': return json(vue(n));
      case 'PATCH issues/:n': Object.assign(issue, corps.body !== undefined ? { body: corps.body } : {}, corps.state ? { state: corps.state } : {}); return json(vue(n));
      case 'GET issues/:n/comments': return json(page(issue.comments, q));
      case 'POST issues/:n/comments': (issue ?? prs.get(n)).comments.push({ author_association: robot ? 'NONE' : 'OWNER', body: corps.body }); return '{}';
      case 'POST issues/:n/labels': {
        for (const l of corps.labels) assert.ok(labels.has(l), `label inexistant : ${l}`);
        (issue ?? prs.get(n)).labels.push(...corps.labels);
        return '[]';
      }
      case 'POST issues/:n/assignees': if (robot) throw new Error('not found'); issue.assignees.push(...corps.assignees); return '{}';
      case 'GET issues/:n/sub_issues': return json(page(issue.enfants.map(vue), q));
      case 'POST issues/:n/sub_issues': issue.enfants.push(parId(corps.sub_issue_id)); return '{}';
      case 'GET issues/:n/dependencies/blocked_by': return json(page(issue.bloque.map(vue), q));
      case 'POST issues/:n/dependencies/blocked_by': issue.bloque.push(parId(corps.issue_id)); return '{}';
      case 'GET pulls': {
        assert.equal(q.get('state'), 'open');
        const tete = q.get('head');
        return json([...prs.entries()].filter(([, p]) => p.state === 'open' && `o:${p.head.ref}` === tete).map(([k, p]) => ({ number: k, html_url: p.html_url })));
      }
      case 'POST pulls': {
        const k = 100 + prs.size + 1;
        prs.set(k, { number: k, html_url: `https://github.com/o/r/pull/${k}`, state: 'open', merged: false, draft: false, title: corps.title, body: corps.body, base: corps.base, head: { ref: corps.head, sha: 'abc' }, labels: [], comments: [], fichiers: [], diff: '', checks: [], statuts: [], mergeable: null, mergeable_state: 'unknown' });
        return json(prs.get(k));
      }
      case 'GET pulls/:n': {
        const pr = prs.get(n);
        if (option('-H') === 'Accept: application/vnd.github.diff') return pr.diff;
        return json({ ...pr, labels: pr.labels.map((name) => ({ name })), changed_files: pr.fichiers.length, additions: 1, deletions: 0 });
      }
      case 'PATCH pulls/:n': prs.get(n).body = corps.body; return '{}';
      case 'GET pulls/:n/files': return json(page(prs.get(n).fichiers.map((filename) => ({ filename })), q));
      case 'PUT pulls/:n/merge': {
        const pr = prs.get(n);
        assert.equal(corps.sha, pr.head.sha);
        Object.assign(pr, { fusion: corps, merged: true, state: 'closed' });
        return '{}';
      }
      case 'GET commits/:sha/check-runs': return json({ total_count: 0, check_runs: [...prs.values()].find((p) => p.head.sha === r[1]).checks });
      case 'GET commits/:sha/status': {
        const pr = [...prs.values()].find((p) => p.head.sha === r[1]);
        if (pr.statutsInterdits) throw new Error('gh: Resource not accessible by integration (HTTP 403)');
        return json({ statuses: pr.statuts });
      }
      default: throw new Error(`Appel inattendu : ${methode} ${args[1]}`);
    }
  };
  return { gh, issues, prs, labels, appels };
}

// ---------- Un même parcours pour chaque forge ----------

async function avecDossier(action) {
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  try {
    const ecrire = async (nom, contenu) => {
      const f = join(dossier, nom);
      await writeFile(f, typeof contenu === 'string' ? contenu : JSON.stringify(contenu));
      return f;
    };
    return await action(ecrire);
  } finally {
    await rm(dossier, { recursive: true });
  }
}

const decoupage = (projet) => ({
  projet,
  epiques: [
    {
      cle: 'E1',
      titre: 'Gérer',
      objectif: 'Gérer ses tâches',
      tickets: [
        { cle: 'T1', titre: 'Créer', a_construire: 'x', criteres: ['ok'] },
        { cle: 'T2', titre: 'Modifier', a_construire: 'x', criteres: ['ok'], bloque_par: ['T1'] },
      ],
    },
    { cle: 'E2', titre: 'Partager', objectif: 'Partager', bloque_par: ['E1'], tickets: [{ cle: 'T1', titre: 'Inviter', a_construire: 'x', criteres: ['ok'] }] },
  ],
});

/** Spec, maquette, découpage, réalisation : les mêmes commandes, quelle que soit la forge. */
async function parcours(forge, id) {
  const ring = (...argv) => executer(argv, forge);
  return avecDossier(async (ecrire) => {
    const sortie = (texte) => /^CREE (\S+)$/.exec(texte)?.[1];
    const projet = sortie(await ring('creer', 'projet', 'Todo', '--corps', await ecrire('p.md', '## Destination\n\nNe rien oublier.')));
    assert.equal(projet, id(1).replace(/^#/, ''), 'la sortie se tape telle quelle dans une commande');
    const spec = sortie(await ring('creer', 'spec', 'Spec', '--parent', projet, '--corps', await ecrire('s.md', '## Problème\n\nOn oublie.\n\n- P1 créer\n- P2 modifier')));
    await assert.rejects(ring('creer', 'spec', 'Autre', '--parent', projet), /déjà une spec ouverte/);
    await assert.rejects(ring('garde', 'maquette', projet), /attend ta validation/);
    await ring('approuver', spec);
    await ring('garde', 'maquette', projet);
    const maquette = sortie(await ring('creer', 'maquette', 'Maquette', '--parent', projet, '--corps', await ecrire('m.md', 'Branche ring/maquette-1')));
    await ring('approuver', maquette);
    await ring('garde', 'tickets', projet);

    // Modifier la spec annule l'accord ; la ligne Ring, elle, survit.
    await ring('modifier', spec, '--corps', await ecrire('s2.md', '## Problème\n\nOn oublie tout.'));
    await assert.rejects(ring('garde', 'tickets', projet), /changé depuis ton accord/);
    await ring('approuver', spec);
    assert.match(await ring('lire', spec), new RegExp(`Parent : Todo \\(${id(1)}\\)[\\s\\S]*On oublie tout\\.[\\s\\S]*ring:approbation`));

    assert.match(await ring('publier', await ecrire('d.json', decoupage(1))), /5 issue\(s\) créée/);
    assert.match(await ring('publier', await ecrire('d.json', decoupage(1))), /0 issue\(s\) créée\(s\), 5 déjà/);
    const statut = await ring('statut', projet);
    assert.match(statut, new RegExp(`Partager \\(${id(7)}\\) : 0/1 tickets, attend Gérer \\(${id(4)}\\)`));
    assert.match(statut, new RegExp(`Prochaine action : /ring:epique ${id(4).replace('#', '')}`));
    assert.match(await ring('garde', 'epique', id(4)), new RegExp(`BRANCHE ring/epique-${id(4).replace('#', '')}`));
    await assert.rejects(ring('garde', 'epique', id(7)), /attend la fusion/);

    await ring('prendre', id(4));
    assert.match(await ring('suivant', id(4)), new RegExp(`^TICKET ${id(5).replace('#', '')} NOUVEAU 0/2`));
    assert.match(await ring('prendre', id(5)), /assignée à/);
    assert.match(await ring('suivant', id(4)), /REPRISE/);
    await ring('etiqueter', id(5), 'ring:a-relire');
    await assert.rejects(ring('etiqueter', id(5), 'ring:approuve'), /Seul le label ring:a-relire/);
    assert.match(await ring('suivant', id(4)), new RegExp(`^TICKET ${id(6).replace('#', '')} NOUVEAU 1/2`));
    assert.match(await ring('lire', id(6)), new RegExp(`Bloquée par : Créer \\(${id(5)}\\), ouverte`));
    const etat = JSON.parse(await ring('statut', '--json')).projets[0];
    assert.deepEqual(etat.epiques.map((e) => [e.id, e.situation]), [[id(4), 'en-cours'], [id(7), 'bloquee']]);
    await ring('fermer', id(2), '--commentaire', await ecrire('c.md', 'Remplacée.'));
    assert.match(await ring('lire', id(2)), /État : close[\s\S]*Remplacée\./);
  });
}

test('GitLab : parcours complet, liens écrits dans la description', async () => {
  const g = fauxGitlab();
  await parcours(creerForge({ forge: 'gitlab' }, { glab: g.glab }), (n) => `#${n}`);
  assert.match(g.issues.get(6).description, /<!-- \[ring\] parent=#4 bloque_par=#5 cle=E1\/T2 -->\n$/);
  assert.ok(g.labels.has('ring:approuve') || g.issues.get(2).labels.includes('ring:approuve'));
  assert.ok(g.appels.some((a) => a.includes('--paginate')));
});

test('GitLab : un commentaire d\'un invité ou d\'un robot ne vaut pas accord', async () => {
  const g = fauxGitlab();
  const forge = creerForge({ forge: 'gitlab' }, { glab: g.glab });
  await executer(['creer', 'projet', 'Todo'], forge);
  await avecDossier(async (ecrire) => executer(['creer', 'spec', 'Spec', '--parent', '1', '--corps', await ecrire('s.md', 'v1')], forge));
  const spec = g.issues.get(2);
  spec.labels.push('ring:approuve');
  const { empreinte } = await import('../plugins/ring/scripts/ring.mjs');
  const sceau = `<!-- ring:approbation sha256=${empreinte('v1')} -->`;
  spec.notes.push({ body: sceau, author: { id: 9, username: 'invite' } });
  spec.notes.push({ body: sceau, author: { id: 7, username: 'project_12_bot_x' } });
  await assert.rejects(executer(['garde', 'maquette', '1'], forge), /attend ta validation/);
  spec.notes.push({ body: sceau, author: { id: 7, username: 'alice' } });
  await executer(['garde', 'maquette', '1'], forge);
});

test('Atlassian : parcours complet dans Jira, sur plusieurs pages', async () => {
  const t = fauxTwg();
  await parcours(creerForge(CONFIG_ATLASSIAN, { twg: t.twg }), (n) => `PROJ-${n}`);
  const ticket = t.issues.get(6);
  assert.deepEqual([ticket.type, ticket.parent, ticket.labels], ['Story', 'PROJ-4', ['ring-ticket']]);
  assert.match(ticket.description, /\[ring\] parent=PROJ-4 bloque_par=PROJ-5 cle=E1\/T2\n$/);
  assert.equal(t.issues.get(4).parent, undefined, 'un Epic n\'a pas de parent natif');
  assert.equal(t.issues.get(2).statut, 'Terminé');
  assert.ok(t.appels.some((a) => a.includes('--after 2')), 'pagination suivie');
  await assert.rejects(executer(['lire', 'ABC-3'], creerForge(CONFIG_ATLASSIAN, { twg: t.twg })), /pas dans le projet Jira PROJ/);
});

test('Atlassian : l\'approbation d\'un compte d\'application ne vaut pas accord', async () => {
  const t = fauxTwg({ accountType: 'app' });
  const forge = creerForge(CONFIG_ATLASSIAN, { twg: t.twg });
  await executer(['creer', 'projet', 'Todo'], forge);
  await avecDossier(async (ecrire) => executer(['creer', 'spec', 'Spec', '--parent', 'PROJ-1', '--corps', await ecrire('s.md', 'v1')], forge));
  await executer(['approuver', 'PROJ-2'], forge);
  await assert.rejects(executer(['garde', 'maquette', 'PROJ-1'], forge), /attend ta validation/);
  assert.match(await executer(['prendre', 'PROJ-2'], forge).catch((e) => e.message), /ni une décision/);
});

// ---------- Livraison ----------

const diffDe = (fichiers) => Object.entries(fichiers).map(([f, lignes]) => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -0,0 +1 @@\n${lignes.map((l) => `+${l}`).join('\n')}`).join('\n');

test('GitLab : la merge request est créée, relue, puis fusionnée ou laissée à l\'humain', async () => {
  for (const [fichiers, attendu] of [
    [{ 'src/taches.js': ['export const t = [];'] }, /^FUSIONNEE/],
    [{ 'db/migrations/002.sql': ['ALTER TABLE t ADD c int;'] }, /^FUSION_HUMAINE[\s\S]*Base de données/],
  ]) {
    const g = fauxGitlab();
    const forge = creerForge({ forge: 'gitlab' }, { glab: g.glab });
    await avecDossier(async (ecrire) => {
      assert.match(await executer(['pr', 'ring/epique-4', '--titre', 'Gérer', '--corps', await ecrire('pr.md', 'Closes #4')], forge), /^PR 1 https:\/\/gitlab\.com/);
      const mr = g.mrs.get(1);
      assert.equal(mr.target_branch, 'main');
      Object.assign(mr, { sha: 'abc', detailed_merge_status: 'ci_still_running', head_pipeline: { status: 'running' }, diffs: Object.entries(fichiers).map(([f, l]) => ({ old_path: f, new_path: f, diff: `@@ -0,0 +1 @@\n${l.map((x) => `+${x}`).join('\n')}` })) });
      assert.match(await executer(['livrer', '1'], forge), /^A_CORRIGER[\s\S]*ne sont pas publiés/);
      await executer(['constats', '1', await ecrire('c.json', { constats: [] })], forge);
      assert.match(await executer(['livrer', '1'], forge), /^ATTENTE[\s\S]*pipeline/);
      Object.assign(mr, { detailed_merge_status: 'mergeable', head_pipeline: { status: 'success' } });
      assert.match(await executer(['livrer', '1'], forge), attendu);
      assert.match(await executer(['pr', 'ring/epique-4', '--corps', await ecrire('pr.md', 'Nouveau')], forge).catch((e) => e.message), /PR 1|plus ouverte|Titre attendu/);
    });
    const mr = g.mrs.get(1);
    if (String(attendu).includes('FUSIONNEE')) assert.deepEqual([mr.fusion, mr.labels], [{ sha: 'abc', squash: true }, ['ring:fusion-auto']]);
    else assert.deepEqual([mr.fusion, mr.labels], [undefined, ['ring:critique']]);
  }
});

test('GitLab : une approbation exigée laisse la fusion à l\'humain', async () => {
  const g = fauxGitlab();
  const forge = creerForge({ forge: 'gitlab' }, { glab: g.glab });
  g.mrs.set(3, { iid: 3, source_branch: 'ring/epique-4', state: 'opened', labels: [], notes: [], sha: 'abc', detailed_merge_status: 'not_approved', head_pipeline: { status: 'success' }, description: blocConstats([], 'abc'), diffs: [], web_url: 'u' });
  assert.match(await executer(['livrer', '3'], forge), /^FUSION_HUMAINE[\s\S]*GitLab : une approbation est exigée/);
});

test('Atlassian : la pull request Bitbucket est fusionnée, puis l\'épique et ses tickets sont clos dans Jira', async () => {
  const t = fauxTwg();
  const forge = creerForge(CONFIG_ATLASSIAN, { twg: t.twg });
  await avecDossier(async (ecrire) => {
    await executer(['creer', 'projet', 'Todo'], forge);
    for (const [type, titre] of [['spec', 'Spec'], ['maquette', 'Maquette']]) {
      await executer(['creer', type, titre, '--parent', 'PROJ-1', '--corps', await ecrire('x.md', titre)], forge);
      await executer(['approuver', `PROJ-${type === 'spec' ? 2 : 3}`], forge);
    }
    await executer(['publier', await ecrire('d.json', decoupage(1))], forge);
    assert.match(await executer(['pr', 'ring/epique-PROJ-4', '--titre', 'Gérer', '--corps', await ecrire('pr.md', 'Closes PROJ-4')], forge), /^PR 1 https:\/\/bitbucket\.org/);
    const pr = t.prs.get(1);
    Object.assign(pr, { diffstat: [{ lines_added: 1, lines_removed: 0, new: { path: 'src/taches.js' } }], diff: diffDe({ 'src/taches.js': ['export const t = [];'] }), _statuses: [{ name: 'Pipeline', state: 'INPROGRESS' }] });
    await executer(['constats', '1', await ecrire('c.json', { constats: [] })], forge);
    assert.match(pr.description, /Closes PROJ-4[\s\S]*Relecture faite : aucun constat/);
    assert.match(await executer(['livrer', '1'], forge), /^ATTENTE[\s\S]*Pipeline/);
    pr._statuses = [{ name: 'Pipeline', state: 'SUCCESSFUL' }];
    pr.checks = [{ type: 'minimum_approvals', status: 'FAILED', blocking: true }];
    assert.match(await executer(['livrer', '1'], forge), /^FUSION_HUMAINE[\s\S]*minimum_approvals/);
    assert.match(pr._comments[0].content.raw, /^\[ring:critique\]/);
    assert.match(await executer(['livrer', '1'], forge), /^FUSION_HUMAINE/, 'la marque reste');

    // Fusionnée par l'humain : relancer livrer clôt l'épique et ses tickets dans Jira.
    pr.state = 'MERGED';
    assert.match(await executer(['livrer', '1'], forge), /^FUSIONNEE[\s\S]*Déjà fusionnée\.\nClos : Créer \(PROJ-5\), Modifier \(PROJ-6\), Gérer \(PROJ-4\)\./);
    assert.equal(t.issues.get(4).statut, 'Terminé');
    for (const n of [4, 5, 6]) t.issues.get(n).statut = 'À faire';
    pr.state = 'OPEN';

    // Sans marque ni contrôle bloquant, la fusion se fait, puis Jira est mis à jour.
    pr._comments = [];
    pr.checks = [{ type: 'git_merge_conflict', status: 'PASSED', blocking: true }];
    const reponse = await executer(['livrer', '1'], forge);
    assert.match(reponse, /^FUSIONNEE https:\/\/bitbucket\.org[\s\S]*Clos : Créer \(PROJ-5\), Modifier \(PROJ-6\), Gérer \(PROJ-4\)\./);
    assert.equal(pr.fusion, 'squash');
    assert.deepEqual([4, 5, 6, 7].map((n) => t.issues.get(n).statut), ['Terminé', 'Terminé', 'Terminé', 'À faire']);
    assert.match(await executer(['statut', 'PROJ-1'], forge), /Prochaine action : \/ring:epique PROJ-7/);
  });
});

test('Atlassian : un commit poussé après l\'analyse empêche la fusion', async () => {
  const t = fauxTwg();
  const forge = creerForge(CONFIG_ATLASSIAN, { twg: t.twg });
  t.prs.set(1, { id: 1, state: 'OPEN', source: { branch: { name: 'ring/epique-PROJ-4' }, commit: { hash: 'abc' } }, description: blocConstats(verifierConstats({ constats: [] }), 'abc'), links: { html: { href: 'u' } }, _statuses: [], _comments: [], diffstat: [], checks: [], diff: '' });
  const vrai = t.twg;
  let lectures = 0;
  const forgeMouvante = creerForge(CONFIG_ATLASSIAN, {
    twg: async (args, entree) => {
      if (args.includes('get') && args.includes('pull-requests') && ++lectures === 2) t.prs.get(1).source.commit.hash = 'def';
      return vrai(args, entree);
    },
  });
  await assert.rejects(executer(['livrer', '1'], forgeMouvante), /commit a été poussé/);
  assert.equal(t.prs.get(1).state, 'OPEN');
  assert.ok(forge);
});

// ---------- Outils communs ----------

test('la ligne Ring se lit et s\'écrit, cachée ou visible', () => {
  const cachee = joindreMeta('Texte', { parent: '#4', bloquePar: ['#5', '#6'], cle: 'E1/T2' }, { cachee: true });
  assert.equal(cachee, 'Texte\n\n<!-- [ring] parent=#4 bloque_par=#5,#6 cle=E1/T2 -->\n');
  assert.deepEqual(separerMeta(cachee), { corps: 'Texte', meta: { parent: '#4', bloquePar: ['#5', '#6'], cle: 'E1/T2' } });
  assert.deepEqual(separerMeta('Texte\n\n[ring] parent=PROJ-4\n').meta, { parent: 'PROJ-4', bloquePar: [], cle: null });
  assert.deepEqual(separerMeta('Le mot [ring] au milieu reste du texte.'), { corps: 'Le mot [ring] au milieu reste du texte.', meta: { parent: null, bloquePar: [], cle: null } });
  assert.equal(joindreMeta('Texte', {}, { cachee: true }), 'Texte\n');
});

test('le format riche de Jira redevient du Markdown lisible', () => {
  const adf = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Critères' }] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [{ type: 'text', text: 'fait' }] }, { type: 'taskItem', attrs: { state: 'TODO' }, content: [{ type: 'text', text: 'à faire' }] }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Voir ' }, { type: 'text', text: 'ici', marks: [{ type: 'link', attrs: { href: 'https://x' } }] }, { type: 'hardBreak' }, { type: 'text', text: 'code', marks: [{ type: 'code' }] }] },
      { type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'a()' }] },
    ],
  };
  assert.equal(adfVersTexte(adf), '## Critères\n\n- [x] fait\n- [ ] à faire\n\nVoir [ici](https://x)\n`code`\n\n```js\na()\n```');
  assert.equal(adfVersTexte(null), '');
});

test('des pages JSON à la suite sont relues comme une liste', () => {
  assert.deepEqual(jsonsALaSuite('[{"a":"]["}]\n[{"b":2}][]'), [[{ a: '][' }], [{ b: 2 }], []]);
});

// ---------- /ring:setup ----------

test('setup devine la forge, écrit la configuration et prépare la forge choisie', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdir, readFile } = await import('node:fs/promises');
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  const git = (...args) => spawnSync('git', args, { cwd: dossier, encoding: 'utf8' }).status;
  try {
    assert.equal(git('init', '-q'), 0);
    assert.equal(git('remote', 'add', 'origin', 'git@bitbucket.org:ws/app.git'), 0);
    const sousDossier = join(dossier, 'src');
    await mkdir(sousDossier);
    const t = fauxTwg();
    const setup = (...args) => executer(['setup', ...args], { twg: t.twg }, {}, sousDossier);
    assert.equal(await setup(), 'DETECTE atlassian git@bitbucket.org:ws/app.git\nCONFIG absente\nCHOIX github gitlab atlassian');
    await assert.rejects(executer(['statut'], { twg: t.twg }, {}, sousDossier), /lance \/ring:setup/);
    await assert.rejects(setup('atlassian', '--statut-fait', 'Terminé'), /Clé du projet Jira/);
    await assert.rejects(setup('atlassian', '--jira', 'proj'), /--statut-fait/);
    await assert.rejects(setup('atlassian', '--jira', 'PROJ', '--statut-fait', 'Terminé', '--types', 'ticket'), /--types/);
    await assert.rejects(setup('azure'), /Forge attendue/);

    assert.match(await setup('atlassian', '--jira', 'proj', '--statut-fait', 'Terminé', '--types', 'ticket=Récit'), /Configuration écrite[\s\S]*PROJ \(Jira\) avec ws\/app \(Bitbucket\) est prêt/);
    const config = JSON.parse(await readFile(join(dossier, '.ring', 'config.json'), 'utf8'));
    assert.deepEqual(config, { version: 1, forge: 'atlassian', jira: { projet: 'PROJ', statutFait: 'Terminé', types: { ...CONFIG_ATLASSIAN.jira.types, ticket: 'Récit' } }, bitbucket: { workspace: 'ws', depot: 'app', strategie: 'merge_commit' } });
    assert.equal(await readFile(join(dossier, '.ring', '.gitignore'), 'utf8'), '*\n!config.json\n');
    assert.match(await setup(), /CONFIG atlassian/);

    // Depuis un sous-dossier, les commandes trouvent la configuration et parlent à Jira.
    assert.match(await executer(['creer', 'projet', 'Todo'], { twg: t.twg }, {}, sousDossier), /^CREE PROJ-1$/);
    assert.equal(t.issues.get(1).type, 'Epic');

    const g = fauxGitlab();
    assert.match(await executer(['setup', 'gitlab'], { glab: g.glab }, {}, dossier), /g\/app est prêt \(11 label\(s\) créé\(s\)\)/);
    assert.deepEqual(JSON.parse(await readFile(join(dossier, '.ring', 'config.json'), 'utf8')), { version: 1, forge: 'gitlab' });
  } finally {
    await rm(dossier, { recursive: true });
  }
});

test('GitHub REST : parcours complet, sous-issues et dépendances natives', async () => {
  const g = fauxGithubRest();
  const forge = forgeGithubRest(g.gh);
  await forge.creerLabels(Object.fromEntries(['ring:projet', 'ring:decision', 'ring:spec', 'ring:maquette', 'ring:epique', 'ring:ticket', 'ring:a-relire', 'ring:approuve', 'ring:commence'].map((l) => [l, ['ffffff', l]])));
  await parcours(forge, (n) => `#${n}`);
  assert.deepEqual(g.issues.get(6).bloque, [5], 'le bloqueur est un lien natif');
  assert.deepEqual(g.issues.get(4).enfants, [5, 6]);
  assert.ok(!g.appels.some((a) => a.includes('graphql')), 'aucun appel GraphQL');
});

test('GitHub REST : toutes les pages d\'issues sont lues, sans les pull requests', async () => {
  const g = fauxGithubRest();
  const forge = forgeGithubRest(g.gh);
  await forge.creerLabels({ 'ring:projet': ['ffffff', 'projet'] });
  for (let i = 0; i < 150; i++) await forge.creerIssue({ titre: `P${i}`, label: 'ring:projet', corps: 'x' });
  g.prs.set(999, { head: { ref: 'b' }, state: 'open' });
  const lues = await forge.issues();
  assert.equal(lues.length, 150);
  assert.deepEqual(lues[149], { number: 150, title: 'P149', state: 'OPEN', labels: [{ name: 'ring:projet' }], parent: null, blockedBy: { nodes: [] }, assignees: [], body: 'x\n', url: 'https://github.com/o/r/issues/150', cle: null });
});

test('GitHub REST : la pull request est créée, relue, puis fusionnée ou laissée à l\'humain', async () => {
  for (const [fichiers, attendu] of [
    [['src/taches.js'], /^FUSIONNEE/],
    [['db/migrations/002.sql'], /^FUSION_HUMAINE[\s\S]*Base de données/],
  ]) {
    const g = fauxGithubRest();
    const forge = forgeGithubRest(g.gh);
    await avecDossier(async (ecrire) => {
      assert.match(await executer(['pr', 'ring/epique-4', '--titre', 'Gérer', '--corps', await ecrire('pr.md', 'Closes #4')], forge), /^PR 101 https:\/\/github\.com/);
      assert.match(await executer(['pr', 'ring/epique-4', '--corps', await ecrire('pr.md', 'Closes #4, revu')], forge), /^PR 101/);
      const pr = g.prs.get(101);
      assert.equal(pr.base, 'main');
      assert.match(pr.body, /revu/);
      Object.assign(pr, { fichiers, diff: fichiers.map((f) => `diff --git a/${f} b/${f}\n--- /dev/null\n+++ b/${f}\n@@ -0,0 +1 @@\n+x`).join('\n'), checks: [{ name: 'ci', status: 'in_progress', conclusion: null }] });
      assert.match(await executer(['livrer', '101'], forge), /^A_CORRIGER[\s\S]*ne sont pas publiés/);
      await executer(['constats', '101', await ecrire('c.json', { constats: [] })], forge);
      assert.match(await executer(['livrer', '101'], forge), /^ATTENTE[\s\S]*ci/);
      Object.assign(pr, { checks: [{ name: 'ci', status: 'completed', conclusion: 'success' }], statuts: [{ context: 'lint', state: 'success' }], mergeable: true, mergeable_state: 'clean' });
      assert.match(await executer(['livrer', '101'], forge), attendu);
    });
    const pr = g.prs.get(101);
    if (String(attendu).includes('FUSIONNEE')) assert.deepEqual(pr.fusion, { merge_method: 'squash', sha: 'abc' });
    else assert.deepEqual([pr.fusion, pr.labels], [undefined, ['ring:critique']]);
  }
});

test('GitHub REST : choisi d\'office dans une session cloud, ou à la demande', () => {
  assert.equal(apiRestDemandee({ CLAUDE_CODE_REMOTE: 'true' }), true);
  assert.equal(apiRestDemandee({ CLAUDE_CODE_REMOTE: 'true', RING_GITHUB_API: 'gh' }), false);
  assert.equal(apiRestDemandee({ RING_GITHUB_API: 'rest' }), true);
  assert.equal(apiRestDemandee({}), false);
});

test('GitHub REST : des statuts de commit illisibles (403) n\'empêchent pas de lire la pull request', async () => {
  const g = fauxGithubRest();
  const forge = forgeGithubRest(g.gh);
  const { numero } = await forge.creerPR({ branche: 'ring/epique-4', titre: 'Gérer', corps: 'Closes #4' });
  Object.assign(g.prs.get(numero), { statutsInterdits: true, checks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }] });
  const pr = await forge.voirPR(numero);
  assert.deepEqual(pr.verifications, { echecs: ['ci'], enCours: [] });
});
