import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { raison } from '../plugins/ring/scripts/garde-humaine.mjs';
import { calculer } from '../plugins/ring/scripts/mesure.mjs';
import { LABELS, blocConstats, criticite, empreinte, etatVerifications, executer, ordonner, poserConstats, verifierConstats, verifierDecoupage } from '../plugins/ring/scripts/ring.mjs';

/** Faux GitHub en mémoire, avec la même forme de JSON que gh. */
function fauxGitHub({ login = 'alice', labels = Object.keys(LABELS), droit = 'WRITE', fusions = { squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true } } = {}) {
  const issues = new Map();
  const prs = new Map();
  const appels = [];
  const robot = login.endsWith('[bot]');
  let dernier = 0;
  let panneApres = Infinity;
  const vue = (n) => {
    const i = issues.get(n);
    return { number: n, title: i.titre, state: i.etat, url: `https://github.com/o/r/issues/${n}` };
  };
  const creer = (titre, label, { parent, bloque = [], corps = '', assignes = [] } = {}) => {
    issues.set(++dernier, { titre, etat: 'OPEN', labels: [label], parent, bloque, corps, assignes, commentaires: [] });
    return dernier;
  };
  const gh = async (args, entree) => {
    appels.push(args.join(' '));
    const option = (nom) => (args.includes(nom) ? args[args.indexOf(nom) + 1] : undefined);
    const [objet, action, numero] = args;
    if (objet === 'auth') return '';
    if (objet === 'repo') return JSON.stringify({ nameWithOwner: 'o/r', hasIssuesEnabled: true, isEmpty: false, viewerPermission: droit, ...fusions });
    if (objet === 'label') {
      if (action === 'list') return JSON.stringify(labels.map((name) => ({ name })));
      assert.ok(!labels.includes(numero), 'label déjà présent');
      labels.push(numero);
      return '';
    }
    if (objet === 'api') {
      if (action === 'graphql') return login;
      const n = Number(/pulls\/(\d+)$/.exec(args[3])[1]);
      assert.deepEqual(args, ['api', '--method', 'PATCH', `repos/{owner}/{repo}/pulls/${n}`, '-F', 'body=@-', '--silent']);
      prs.get(n).body = entree;
      return '';
    }
    if (objet === 'pr') {
      const pr = prs.get(Number(numero));
      if (!pr) throw new Error('pull request introuvable');
      if (action === 'diff') {
        if (pr.diff === null) throw new Error('diff trop grand');
        return pr.diff ?? '';
      }
      if (action === 'edit') {
        assert.ok(labels.includes(option('--add-label')), 'label inexistant');
        pr.labels = [...(pr.labels ?? []), { name: option('--add-label') }];
      } else if (action === 'comment') (pr.commentaires ??= []).push(entree);
      else if (action === 'merge') {
        if (pr.refus) throw new Error(pr.refus);
        pr.fusion = args.slice(3);
        pr.state = 'MERGED';
      } else return JSON.stringify(pr);
      return '';
    }
    if (action === 'list') {
      // Le vrai filtre --label est en retard de plusieurs secondes : Ring ne doit pas s'y fier.
      assert.ok(!args.includes('--label') && !args.includes('--search'));
      return JSON.stringify(
        [...issues].map(([n, i]) => ({
          ...vue(n),
          labels: i.labels.map((name) => ({ name })),
          parent: i.parent ? vue(i.parent) : null,
          blockedBy: { nodes: i.bloque.map(vue), totalCount: i.bloque.length },
          assignees: i.assignes.map((login) => ({ login })),
          body: i.corps,
        })),
      );
    }
    if (action === 'create') {
      if (panneApres-- <= 0) throw new Error('réseau coupé');
      const n = creer(option('--title'), option('--label'), {
        parent: Number(option('--parent')),
        bloque: (option('--blocked-by') ?? '').split(',').filter(Boolean).map(Number),
        corps: entree,
      });
      return `https://github.com/o/r/issues/${n}`;
    }
    const issue = issues.get(Number(numero));
    if (action === 'view') return JSON.stringify({ ...vue(Number(numero)), labels: issue.labels.map((name) => ({ name })), body: issue.corps, comments: issue.commentaires });
    if (action === 'comment') issue.commentaires.push({ authorAssociation: robot ? 'NONE' : 'OWNER', body: entree });
    else if (action === 'close') issue.etat = 'CLOSED';
    else if (action === 'edit' && option('--add-assignee')) {
      if (robot) throw new Error(`'${login}' not found`);
      issue.assignes.push(login);
    } else if (action === 'edit') {
      assert.ok(labels.includes(option('--add-label')), 'label inexistant');
      issue.labels.push(option('--add-label'));
    } else throw new Error(`Commande inattendue : ${args.join(' ')}`);
    return '';
  };
  return { gh, issues, prs, appels, labels, creer, panne: (n) => (panneApres = n) };
}

const decoupage = (projet) => ({
  projet,
  epiques: [
    { cle: 'E2', titre: 'Partager', objectif: 'Partager une liste', bloque_par: ['E1'], tickets: [{ cle: 'T1', titre: 'Inviter', a_construire: 'x', criteres: ['ok'] }] },
    {
      cle: 'E1',
      titre: 'Gérer',
      objectif: 'Gérer ses tâches',
      tickets: [
        { cle: 'T2', titre: 'Modifier', a_construire: 'x', criteres: ['ok'], bloque_par: ['T1'] },
        { cle: 'T1', titre: 'Créer', a_construire: 'x', criteres: ['ok'] },
      ],
    },
  ],
});

async function avecFichier(contenu, action) {
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  try {
    const fichier = join(dossier, 'd.json');
    await writeFile(fichier, JSON.stringify(contenu));
    return await action(fichier);
  } finally {
    await rm(dossier, { recursive: true });
  }
}

async function projetApprouve(options) {
  const g = fauxGitHub(options);
  const projet = g.creer('Todo', 'ring:projet');
  const spec = g.creer('Spec', 'ring:spec', { parent: projet, corps: 'v1' });
  const maquette = g.creer('Maquette', 'ring:maquette', { parent: projet, corps: 'sha abc' });
  await executer(['approuver', String(spec)], g.gh);
  await executer(['approuver', String(maquette)], g.gh);
  return { ...g, projet, spec, maquette };
}

const numeroDe = (g, titre) => [...g.issues].find(([, i]) => i.titre === titre)[0];

test('les étapes s\'ouvrent une par une', async () => {
  const g = fauxGitHub();
  const p = String(g.creer('Todo', 'ring:projet'));
  const decision = g.creer('Quelle base ?', 'ring:decision', { parent: 1 });
  await assert.rejects(executer(['garde', 'maquette', p], g.gh), /n'existe pas encore/);
  const spec = String(g.creer('Spec', 'ring:spec', { parent: 1, corps: 'v1' }));
  await assert.rejects(executer(['garde', 'maquette', p], g.gh), /attend ta validation/);
  await assert.rejects(executer(['approuver', spec], g.gh), /Décisions encore ouvertes/);
  g.issues.get(decision).etat = 'CLOSED';
  const maquette = String(g.creer('Maquette', 'ring:maquette', { parent: 1, corps: 'm' }));
  await assert.rejects(executer(['approuver', maquette], g.gh), /verrouillée/);
  await executer(['approuver', spec], g.gh);
  await executer(['garde', 'maquette', p], g.gh);
  await assert.rejects(executer(['garde', 'tickets', p], g.gh), /Maquette/);
  await executer(['approuver', maquette], g.gh);
  await executer(['garde', 'tickets', p], g.gh);
  assert.match(await executer(['statut'], g.gh), /Prochaine action : \/ring:tickets 1/);
});

test('modifier une spec approuvée annule l\'accord, puis on peut la revalider', async () => {
  const g = await projetApprouve();
  g.issues.get(g.spec).corps = 'v2';
  await assert.rejects(executer(['garde', 'tickets', '1'], g.gh), /changé depuis ton accord/);
  await executer(['approuver', String(g.spec)], g.gh);
  await executer(['garde', 'tickets', '1'], g.gh);
});

test('le label seul, ou le commentaire d\'un inconnu, ne vaut pas accord', async () => {
  const g = fauxGitHub();
  g.creer('Todo', 'ring:projet');
  const s = g.issues.get(g.creer('Spec', 'ring:spec', { parent: 1, corps: 'v1' }));
  s.labels.push('ring:approuve');
  await assert.rejects(executer(['garde', 'maquette', '1'], g.gh), /attend ta validation/);
  s.commentaires.push({ authorAssociation: 'NONE', body: `<!-- ring:approbation sha256=${empreinte('v1')} -->` });
  await assert.rejects(executer(['garde', 'maquette', '1'], g.gh), /attend ta validation/);
});

test('l\'empreinte ignore les fins de ligne', () => assert.equal(empreinte('a\r\nb\r\n'), empreinte('a\nb')));

test('publier crée les bloqueurs d\'abord et relie tout', async () => {
  const g = await projetApprouve();
  assert.match(await avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh)), /5 issue\(s\) créée/);
  const [gerer, creer, modifier, partager] = ['Gérer', 'Créer', 'Modifier', 'Partager'].map((t) => numeroDe(g, t));
  assert.deepEqual(g.issues.get(partager).bloque, [gerer]);
  assert.deepEqual(g.issues.get(modifier).bloque, [creer]);
  assert.equal(g.issues.get(creer).parent, gerer);
});

test('publier reprend après une coupure sans doublon', async () => {
  const g = await projetApprouve();
  await avecFichier(decoupage(1), async (f) => {
    g.panne(2);
    await assert.rejects(executer(['publier', f], g.gh), /réseau coupé/);
    g.panne(Infinity);
    assert.match(await executer(['publier', f], g.gh), /3 issue\(s\) créée\(s\), 2 déjà/);
  });
  assert.equal(g.issues.size, 3 + 5);
});

test('publier refuse une clé déjà prise par un autre élément', async () => {
  const g = await projetApprouve();
  await avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh));
  const d = decoupage(1);
  d.epiques[1].titre = 'Autre chose';
  await assert.rejects(avecFichier(d, (f) => executer(['publier', f], g.gh)), /déjà prise/);
});

test('publier est verrouillé sans approbation', async () => {
  const g = fauxGitHub();
  g.creer('Todo', 'ring:projet');
  await assert.rejects(avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh)), /verrouillée/);
  assert.equal(g.issues.size, 1);
});

test('une épique avance ticket par ticket et débloque la suivante à la fusion', async () => {
  const g = await projetApprouve();
  await avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh));
  const [gerer, creer, modifier, partager] = ['Gérer', 'Créer', 'Modifier', 'Partager'].map((t) => numeroDe(g, t));
  const suivant = () => executer(['suivant', String(gerer)], g.gh);
  await assert.rejects(executer(['garde', 'epique', String(partager)], g.gh), /attend la fusion/);
  assert.match(await suivant(), new RegExp(`^TICKET ${creer} NOUVEAU 0/2`));
  g.issues.get(creer).assignes.push('moi');
  assert.match(await suivant(), new RegExp(`^TICKET ${creer} REPRISE`));
  g.issues.get(creer).labels.push('ring:a-relire');
  assert.match(await suivant(), new RegExp(`^TICKET ${modifier} NOUVEAU 1/2`));
  g.issues.get(modifier).labels.push('ring:a-relire');
  assert.match(await suivant(), /^EPIQUE_COMPLETE 2\/2/);
  assert.match(await executer(['statut'], g.gh), /relire et fusionner/);
  for (const n of [gerer, creer, modifier]) g.issues.get(n).etat = 'CLOSED';
  assert.match(await executer(['statut'], g.gh), new RegExp(`Prochaine action : /ring:epique ${partager}`));
});

test('un découpage invalide est refusé avec toutes ses erreurs', () => {
  assert.throws(
    () => verifierDecoupage({ projet: 1, epiques: [{ cle: 'E1', titre: 'A', objectif: 'o', bloque_par: ['E9'], tickets: [{ cle: 'T1', titre: 'B', a_construire: 'x', criteres: [] }] }] }),
    /E9[\s\S]*critère/,
  );
  assert.throws(() => verifierDecoupage({ projet: 1, epiques: [null] }), /Découpage invalide/);
  assert.throws(() => ordonner([{ cle: 'A', bloque_par: ['B'] }, { cle: 'B', bloque_par: ['A'] }]), /circulaires/);
});

test('le hook demande l\'accord pour les actes humains seulement', () => {
  const oui = () => true;
  const non = () => false;
  for (const c of [
    'node "C:/p/scripts/ring.mjs" approuver 3',
    'node ring.mjs verifier a.json && node ring.mjs approuver 3',
    'gh issue edit 3 --add-label "ring:approuve"',
    'gh pr merge 4 --squash',
    'glab mr merge 4',
    "glab api projects/:fullpath/merge_requests/4/merge --method PUT",
    'glab issue update 3 --label ring:approuve',
    'twg --mode user bitbucket pull-requests merge --pull-request 4 --workspace w --repo r',
    'twg bb pull-requests merge --pull-request 4',
    'twg jira workitem update --id PROJ-3 --add-labels ring-approuve',
  ]) assert.ok(raison(c, oui), c);
  for (const c of [
    'node "C:/p/ring.mjs" statut', 'node ring.mjs verifier a.json', 'node C:/p/scripts/ring.mjs publier .ring/d.json', 'node ring.mjs livrer 4',
    'gh issue list --label ring:approuve', 'gh pr view 4', 'npm test', 'glab mr view 4', 'glab api projects/:fullpath/merge_requests/4',
    'twg bb pull-requests mergeability 4', 'twg jira workitem query --jql "labels = ring-approuve"',
  ]) {
    assert.equal(raison(c, oui), null, c);
  }
  assert.equal(raison('gh pr merge 4', non), null);
});

// ---------- État en données ----------

const enDonnees = async (g, ...args) => JSON.parse(await executer(['statut', ...args, '--json'], g.gh));

test('statut --json suit un projet de la première décision à la clôture', async () => {
  const g = fauxGitHub();
  assert.deepEqual(await enDonnees(g), { version: 1, projets: [], illisibles: [], corrections: [] });
  g.creer('Todo', 'ring:projet');
  const base = g.creer('Quelle base ?', 'ring:decision', { parent: 1, assignes: ['alice'] });
  g.creer('Quel schéma ?', 'ring:decision', { parent: 1, bloque: [base] });
  let [p] = (await enDonnees(g)).projets;
  assert.deepEqual([p.numero, p.titre, p.etape], [1, 'Todo', 'wayfinder']);
  assert.deepEqual(p.decisions[0], { numero: 2, id: '#2', titre: 'Quelle base ?', url: 'https://github.com/o/r/issues/2', etat: 'ouverte', bloqueurs: [], assignes: ['alice'], commence: true });
  assert.deepEqual(p.decisions[1].bloqueurs, [{ numero: 2, id: '#2', titre: 'Quelle base ?', url: 'https://github.com/o/r/issues/2', ouvert: true }]);
  assert.deepEqual(p.spec, { approbation: 'absente', issue: null });
  assert.deepEqual(p.prochaineAction, { type: 'lancer', commandes: ['/ring:wayfinder 1'], texte: '/ring:wayfinder 1' });

  for (const n of [2, 3]) g.issues.get(n).etat = 'CLOSED';
  const spec = g.creer('Spec', 'ring:spec', { parent: 1, corps: 'v1' });
  [p] = (await enDonnees(g, '1')).projets;
  assert.equal(p.decisions[1].etat, 'prise');
  assert.equal(p.decisions[1].bloqueurs[0].ouvert, false);
  assert.deepEqual(p.spec, { approbation: 'en-attente', issue: { numero: spec, id: `#${spec}`, titre: 'Spec', url: `https://github.com/o/r/issues/${spec}` } });
  await executer(['approuver', String(spec)], g.gh);
  [p] = (await enDonnees(g)).projets;
  assert.deepEqual([p.etape, p.spec.approbation], ['maquette', 'valide']);
  g.issues.get(spec).corps = 'v2';
  [p] = (await enDonnees(g)).projets;
  assert.deepEqual([p.etape, p.spec.approbation], ['wayfinder', 'modifiee']);

  g.issues.get(1).etat = 'CLOSED';
  assert.deepEqual((await enDonnees(g)).projets, []);
  [p] = (await enDonnees(g, '1')).projets;
  assert.deepEqual([p.etape, p.prochaineAction.type], ['termine', 'aucune']);
});

test('statut --json décrit les épiques, leurs bloqueurs et leur avancement', async () => {
  const g = await projetApprouve();
  assert.equal((await enDonnees(g)).projets[0].etape, 'tickets');
  await avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh));
  const [gerer, creer, modifier, partager] = ['Gérer', 'Créer', 'Modifier', 'Partager'].map((x) => numeroDe(g, x));
  const lire = async () => {
    const [p] = (await enDonnees(g)).projets;
    return { p, situations: p.epiques.map((e) => [e.numero, e.situation, e.tickets.faits, e.tickets.total]) };
  };
  let { p, situations } = await lire();
  assert.deepEqual(situations, [[gerer, 'prete', 0, 2], [partager, 'bloquee', 0, 1]]);
  assert.equal(p.epiques[1].bloqueurs[0].numero, gerer);
  assert.deepEqual(p.prochaineAction.commandes, [`/ring:epique ${gerer}`]);
  g.issues.get(gerer).assignes.push('alice');
  g.issues.get(creer).labels.push('ring:a-relire');
  ({ situations } = await lire());
  assert.deepEqual(situations[0], [gerer, 'en-cours', 1, 2]);
  g.issues.get(modifier).labels.push('ring:a-relire');
  ({ p, situations } = await lire());
  assert.equal(situations[0][1], 'a-relire');
  assert.equal(p.prochaineAction.type, 'fusionner');
  for (const n of [gerer, partager]) g.issues.get(n).etat = 'CLOSED';
  ({ p, situations } = await lire());
  assert.deepEqual([p.etape, p.prochaineAction.type, situations[0][1]], ['a-cloturer', 'cloturer', 'terminee']);
});

test('un projet illisible ne cache pas les autres, et l\'erreur reste visible', async () => {
  const g = fauxGitHub();
  g.creer('Sain', 'ring:projet');
  g.creer('Abîmé', 'ring:projet');
  for (const titre of ['Spec A', 'Spec B']) g.creer(titre, 'ring:spec', { parent: 2 });
  await assert.rejects(executer(['statut', '--json'], g.gh), (e) => {
    const s = JSON.parse(e.sortie);
    assert.equal(e.code, 2);
    assert.deepEqual(s.projets.map((p) => p.numero), [1]);
    assert.deepEqual([s.illisibles[0].numero, /Plusieurs issues/.test(s.illisibles[0].erreur)], [2, true]);
    return true;
  });
  const sansSortie = (motif) => (e) => motif.test(e.message) && e.code === 1 && e.sortie === undefined;
  await assert.rejects(executer(['statut', '2', '--json'], g.gh), sansSortie(/Plusieurs issues/));
  await assert.rejects(executer(['statut', '--json', '9'], g.gh), sansSortie(/n'est pas un projet Ring/));
  await assert.rejects(executer(['statut', '--jsno'], g.gh), /Numéro de projet attendu/);
  await assert.rejects(executer(['statut'], g.gh), /Plusieurs issues/);
});

test('la sortie texte de statut est inchangée', async () => {
  const g = await projetApprouve();
  await avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh));
  g.issues.get(4).assignes.push('alice');
  assert.equal(
    await executer(['statut'], g.gh),
    [
      '# Todo (#1)',
      'https://github.com/o/r/issues/1',
      'Décisions : 0/0 prises',
      'Spec : approuvée (#2)',
      'Maquette : approuvée (#3)',
      'Épiques : 0/2 terminées',
      '  - Gérer (#4) : 0/2 tickets, en cours (alice)',
      '  - Partager (#7) : 0/1 tickets, attend Gérer (#4)',
      'Prochaine action : /ring:epique 4',
    ].join('\n'),
  );
});

// ---------- Constats ----------

const constat = (autres) => ({ gravite: 'mineur', fichier: 'src/a.js', ligne: 3, scenario: 'Cela échoue', etat: 'ouvert', ...autres });
const lireJson = (corps) => JSON.parse(/^<!-- ring:constats (\{.*\}) -->$/m.exec(corps)[1]);
const publierConstats = (g, constats) => avecFichier({ constats }, (f) => executer(['constats', '7', f], g.gh));

function avecPr(autres) {
  const g = fauxGitHub();
  g.prs.set(7, { body: 'Ce qui change.\n\nCloses #4', headRefOid: 'abc123', state: 'OPEN', url: 'https://github.com/o/r/pull/7', ...autres });
  return g;
}

test('les constats sont lisibles, analysables et triés par gravité', async () => {
  const g = avecPr();
  assert.match(await publierConstats(g, [constat(), constat({ gravite: 'bloquant', etat: 'corrige', fichier: null, ligne: null })]), /2, dont 1 encore ouvert/);
  const { body } = g.prs.get(7);
  assert.match(body, /^Ce qui change\.\n\nCloses #4\n\n<!-- ring:constats:debut -->/);
  assert.match(body, /- \*\*Bloquant, corrigé\*\* : Cela échoue\n- \*\*Mineur, encore ouvert\*\* `src\/a\.js:3` : Cela échoue/);
  assert.deepEqual(lireJson(body), { version: 1, commit: 'abc123', constats: [constat({ gravite: 'bloquant', etat: 'corrige', fichier: null, ligne: null }), constat()] });
});

test('une nouvelle relecture remplace les constats sans toucher au reste', async () => {
  const g = avecPr();
  await publierConstats(g, [constat()]);
  const pr = g.prs.get(7);
  pr.body += '\nAjout de l\'humain : $& et $1';
  pr.headRefOid = 'def456';
  await publierConstats(g, [constat({ etat: 'corrige', scenario: 'Prix en $& et $1' })]);
  assert.equal(pr.body.split('## Constats de la relecture').length, 2);
  assert.match(pr.body, /^Ce qui change[\s\S]*Ajout de l'humain : \$& et \$1$/);
  assert.deepEqual([lireJson(pr.body).commit, lireJson(pr.body).constats[0].scenario], ['def456', 'Prix en $& et $1']);
});

test('l\'absence de constat est écrite', async () => {
  const g = avecPr({ body: '' });
  await publierConstats(g, []);
  assert.match(g.prs.get(7).body, /^<!-- ring:constats:debut -->[\s\S]*Relecture faite : aucun constat\./);
  assert.deepEqual(lireJson(g.prs.get(7).body).constats, []);
});

test('le texte d\'un constat ne peut ni casser le bloc, ni mentionner, ni fermer une issue', () => {
  const scenario = 'fix #12, @bob --> <!-- ring:constats:fin -->\n## Titre `x` https://github.com/o/r/issues/3 GH-4';
  const bloc = blocConstats(verifierConstats({ constats: [constat({ scenario })] }), 'abc');
  assert.equal(lireJson(bloc).constats[0].scenario, scenario);
  assert.equal(bloc.split('<!-- ring:constats:fin -->').length, 2);
  assert.ok(!/#\d|@bob|\/issues\/3 -->|:\/\/|GH-\d|^## Titre/m.test(bloc.replace(/"scenario":"[^"]*"/, '')));
  assert.ok(!/#12|@bob/.test(bloc));
  assert.equal(poserConstats(poserConstats('x', bloc), bloc), poserConstats('x', bloc));
});

test('des constats invalides ou une pull request close sont refusés sans rien écrire', async () => {
  const g = avecPr();
  const refuse = (constats, motif) => assert.rejects(publierConstats(g, constats), motif);
  await refuse(undefined, /doit être une liste/);
  await refuse([null], /gravite[\s\S]*etat[\s\S]*scenario/);
  await refuse([constat({ gravite: 'grave' })], /Constat 1 : « gravite »/);
  await refuse([constat(), constat({ etat: 'toString' })], /Constat 2 : « etat »/);
  await refuse([constat({ ligne: 0 })], /ligne/);
  await refuse([constat({ fichier: null })], /ligne/);
  await refuse([constat({ fichier: 'a`b' })], /fichier/);
  await assert.rejects(executer(['constats', '7'], g.gh), /Chemin du fichier/);
  await assert.rejects(avecFichier({ constats: [] }, (f) => executer(['constats', '8', f], g.gh)), /introuvable/);
  g.prs.get(7).body = 'x <!-- ring:constats:debut --> tronqué';
  await refuse([], /abîmé/);
  g.prs.get(7).state = 'MERGED';
  await refuse([], /plus ouverte/);
  assert.ok(!g.appels.some((a) => a.includes('PATCH')));
});

// ---------- Robot et lancement par l'application ----------

const ROBOT = 'ring-agent[bot]';

test('une personne est assignée, un robot pose un label, et tous deux sont repris', async () => {
  for (const login of ['alice', ROBOT]) {
    const g = fauxGitHub({ login, labels: ['ring:approuve'] });
    g.creer('Todo', 'ring:projet');
    for (const [titre, label] of [['Spec', 'ring:spec'], ['Maquette', 'ring:maquette']]) {
      const i = g.issues.get(g.creer(titre, label, { parent: 1, corps: 'v1' }));
      i.labels.push('ring:approuve');
      i.commentaires.push({ authorAssociation: 'OWNER', body: `<!-- ring:approbation sha256=${empreinte('v1')} -->` });
    }
    const epique = g.creer('Gérer', 'ring:epique', { parent: 1 });
    g.creer('Créer', 'ring:ticket', { parent: epique });
    const second = g.creer('Modifier', 'ring:ticket', { parent: epique });
    for (const n of [epique, second]) assert.match(await executer(['prendre', String(n)], g.gh), login === ROBOT ? /ring:commence/ : /assignée à alice/);
    // Le ticket commencé passe avant le premier de la liste.
    assert.match(await executer(['suivant', String(epique)], g.gh), new RegExp(`^TICKET ${second} REPRISE`));
    const e = (await enDonnees(g)).projets[0].epiques[0];
    assert.deepEqual([e.situation, e.commence, e.assignes], ['en-cours', true, login === ROBOT ? [] : ['alice']]);
    assert.match(await executer(['statut'], g.gh), login === ROBOT ? /en cours \(robot\)/ : /en cours \(alice\)/);
    assert.equal(g.labels.includes('ring:commence'), login === ROBOT);
    assert.equal(g.appels.some((a) => a.includes('--add-assignee')), login !== ROBOT);
  }
});

test('prendre refuse une issue étrangère à Ring, close, ou une identité inconnue', async () => {
  const g = fauxGitHub();
  g.creer('Todo', 'ring:projet');
  const ticket = g.creer('Créer', 'ring:ticket');
  await assert.rejects(executer(['prendre', '1'], g.gh), /ni une décision, ni une épique, ni un ticket/);
  g.issues.get(ticket).etat = 'CLOSED';
  await assert.rejects(executer(['prendre', '2'], g.gh), /déjà close/);
  const inconnu = fauxGitHub({ login: '' });
  inconnu.creer('Créer', 'ring:ticket');
  await assert.rejects(executer(['prendre', '1'], inconnu.gh), /Identité GitHub introuvable/);
});

test('init accepte un robot, dont GitHub ne donne pas les droits, et refuse un lecteur', async () => {
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  const depart = process.cwd();
  process.chdir(dossier);
  try {
    const g = fauxGitHub({ login: ROBOT, droit: '', labels: [] });
    assert.match(await executer(['init'], g.gh), /12 label\(s\)/);
    await assert.rejects(executer(['init'], fauxGitHub({ droit: 'READ' }).gh), /droit d'écriture/);
  } finally {
    process.chdir(depart);
    await rm(dossier, { recursive: true });
  }
});

test('l\'approbation publiée par un robot ne vaut pas accord', async () => {
  const g = fauxGitHub({ login: ROBOT });
  g.creer('Todo', 'ring:projet');
  const spec = String(g.creer('Spec', 'ring:spec', { parent: 1, corps: 'v1' }));
  await executer(['approuver', spec], g.gh, { RING_LANCEMENT: 'application' });
  await assert.rejects(executer(['garde', 'maquette', '1'], g.gh), /attend ta validation/);
});

test('l\'épique s\'ouvre sans feu vert, mais les verrous tiennent', async () => {
  const g = await projetApprouve();
  await avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh));
  const [gerer, partager] = ['Gérer', 'Partager'].map((x) => String(numeroDe(g, x)));
  const garde = (n, env = {}) => executer(['garde', 'epique', n], g.gh, env, tmpdir());
  assert.equal(await garde(gerer), `Étape ouverte : Gérer (#${gerer})\nBRANCHE ring/epique-${gerer}`);
  assert.equal(await garde(gerer, { RING_LANCEMENT: 'oui' }), `Étape ouverte : Gérer (#${gerer})\nBRANCHE ring/epique-${gerer}`, 'variable sans effet');
  await assert.rejects(garde(partager), /attend la fusion/);
  g.issues.get(g.spec).corps = 'v2';
  await assert.rejects(garde(gerer), /changé depuis ton accord/);
});

test('le hook demande toujours l\'accord pour approuver et fusionner directement', () => {
  const hook = fileURLToPath(new URL('../plugins/ring/scripts/garde-humaine.mjs', import.meta.url));
  const reponse = (command) =>
    spawnSync(process.execPath, [hook], { input: JSON.stringify({ cwd: tmpdir(), tool_input: { command } }), encoding: 'utf8', env: { ...process.env, RING_LANCEMENT: 'application' } }).stdout;
  for (const c of ['node ring.mjs approuver 3', 'gh issue edit 3 --add-label ring:approuve']) {
    assert.equal(JSON.parse(reponse(c)).hookSpecificOutput.permissionDecision, 'ask', c);
  }
  for (const c of ['node ring.mjs constats 7 c.json', 'node ring.mjs prendre 3', 'node ring.mjs publier d.json', 'node ring.mjs livrer 7']) assert.equal(reponse(c), '', c);
});

/** Un dossier configuré pour une forge, où lancer le script comme en vrai. */
async function dossierConfigure(config = { version: 1, forge: 'github' }) {
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  await mkdir(join(dossier, '.ring'));
  await writeFile(join(dossier, '.ring', 'config.json'), JSON.stringify(config));
  return dossier;
}

test('en ligne de commande, une erreur sort sur stderr avec un code non nul', async () => {
  const script = fileURLToPath(new URL('../plugins/ring/scripts/ring.mjs', import.meta.url));
  const dossier = await dossierConfigure();
  try {
    const r = spawnSync(process.execPath, [script, 'constats', 'x'], { encoding: 'utf8', cwd: dossier });
    assert.deepEqual([r.status, r.stdout], [1, '']);
    assert.match(r.stderr, /Numéro de pull request attendu/);
    // Un dossier vide à lui : le dossier temporaire partagé peut contenir les dépôts d'autres tests.
    const vide = await mkdtemp(join(tmpdir(), 'ring-vide-'));
    const sansConfig = spawnSync(process.execPath, [script, 'statut'], { encoding: 'utf8', cwd: vide });
    await rm(vide, { recursive: true });
    assert.equal(sansConfig.status, 1);
    assert.match(sansConfig.stderr, /lance \/ring:setup/);
  } finally {
    await rm(dossier, { recursive: true });
  }
});

test('en ligne de commande, un état partiel sort sur stdout avec le code 2', async () => {
  const script = fileURLToPath(new URL('../plugins/ring/scripts/ring.mjs', import.meta.url));
  const g = fauxGitHub();
  g.creer('Sain', 'ring:projet');
  g.creer('Abîmé', 'ring:projet');
  for (const titre of ['Spec A', 'Spec B']) g.creer(titre, 'ring:spec', { parent: 2 });
  const liste = await g.gh(['issue', 'list']);
  // Remplace gh par un programme qui renvoie la liste, ou les commentaires d'une spec.
  const prealable = `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const vrai = cp.spawn;
    cp.spawn = (_gh, args) => vrai(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', args[1] === 'list' ? ${JSON.stringify(liste)} : '{"body":"","comments":[]}']);
    syncBuiltinESMExports();`;
  const dossier = await dossierConfigure();
  const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(prealable)}`, script, 'statut', '--json'], { encoding: 'utf8', cwd: dossier });
  await rm(dossier, { recursive: true });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(JSON.parse(r.stdout).illisibles[0].numero, 2);
  assert.match(r.stderr, /Plusieurs issues/);
});

test('un travail non commité est repris seulement si c\'est bien celui de l\'épique', async () => {
  const g = await projetApprouve();
  await avecFichier(decoupage(1), (f) => executer(['publier', f], g.gh));
  const n = numeroDe(g, 'Gérer');
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: dossier, encoding: 'utf8' });
    return r.status;
  };
  const ecrire = (texte) => writeFile(join(dossier, 'a.txt'), texte);
  const garde = (cwd = dossier) => executer(['garde', 'epique', String(n)], g.gh, {}, cwd);
  const repris = async () => /\nTRAVAIL_INTERROMPU : /.test(await garde());
  try {
    assert.equal(await repris(), false, 'hors d\'un dépôt Git');
    assert.equal(git('init', '-q'), 0);
    git('symbolic-ref', 'HEAD', 'refs/heads/main'); // « init -b » manque aux vieilles versions de Git
    await ecrire('base');
    git('add', '.');
    assert.equal(git('commit', '-qm', 'base'), 0);
    git('switch', '-qc', `ring/epique-${n}`);
    g.issues.get(n).assignes.push('alice');
    assert.equal(await repris(), false, 'dépôt propre');

    await ecrire('en cours');
    assert.equal(await repris(), true, 'fichier modifié');
    assert.equal(await readFile(join(dossier, 'a.txt'), 'utf8'), 'en cours');
    const sousDossier = join(dossier, 'src');
    await mkdir(sousDossier);
    assert.match(await garde(sousDossier), /TRAVAIL_INTERROMPU/);

    g.issues.get(n).assignes = [];
    assert.equal(await repris(), false, 'épique pas commencée');
    g.issues.get(n).labels.push('ring:commence');
    assert.equal(await repris(), true, 'épique commencée par un robot');

    git('switch', '-qc', `ring/epique-${n}0`);
    assert.equal(await repris(), false, 'autre branche');
    git('switch', '-q', '--detach');
    assert.equal(await repris(), false, 'aucune branche');
    git('switch', '-q', `ring/epique-${n}`);

    git('commit', '-qam', 'épique');
    await writeFile(join(dossier, 'nouveau.txt'), 'x');
    assert.equal(await repris(), true, 'fichier non suivi');

    git('switch', '-q', 'main');
    await ecrire('autre');
    git('commit', '-qam', 'main');
    git('switch', '-q', `ring/epique-${n}`);
    assert.equal(git('merge', 'main'), 1);
    assert.equal(await repris(), false, 'conflit de fusion');
    await ecrire('résolu');
    git('add', 'a.txt');
    assert.equal(await repris(), false, 'fusion résolue mais pas terminée');
    assert.equal(await garde(sousDossier), `Étape ouverte : Gérer (#${n})\nBRANCHE ring/epique-${n}`);
    git('merge', '--abort');
    assert.equal(git('rebase', 'main'), 1);
    assert.equal(await repris(), false, 'rebase en cours');
    git('rebase', '--abort');
    assert.equal(git('cherry-pick', 'main'), 1);
    assert.equal(await repris(), false, 'cherry-pick en cours');
    git('cherry-pick', '--abort');
    assert.equal(await repris(), true, 'opération annulée');

    // Le verrou passe avant la reprise.
    g.issues.get(g.spec).corps = 'v2';
    await assert.rejects(garde(), /changé depuis ton accord/);
  } finally {
    await rm(dossier, { recursive: true, force: true });
  }
});

// ---------- Criticité et fusion automatique ----------

const diffDe = (fichiers) =>
  Object.entries(fichiers)
    .map(([chemin, lignes]) => `diff --git a/${chemin} b/${chemin}\n--- a/${chemin}\n+++ b/${chemin}\n@@ -1 +1 @@\n${lignes.map((l) => `+${l}`).join('\n')}`)
    .join('\n');
const taille = (fichiers, lignes = 10) => ({ changedFiles: Object.keys(fichiers).length, additions: lignes, deletions: 0, files: Object.keys(fichiers).map((path) => ({ path })) });
const juge = (fichiers, lignes) => criticite(taille(fichiers, lignes), diffDe(fichiers));

test('la criticité suit les seuils de taille', () => {
  const petits = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`src/f${i}.js`, ['const x = 1;']]));
  assert.deepEqual(juge(petits, 300), { critique: false, raisons: [], fichiers: 20, lignes: 300 });
  assert.match(juge(petits, 301).raisons.join(), /301 lignes modifiées \(plus de 300\)/);
  assert.match(juge({ ...petits, 'src/f20.js': ['x'] }).raisons.join(), /21 fichiers modifiés \(plus de 20\)/);
});

test('la base de données, la sécurité et les dépendances rendent critique', () => {
  const cas = [
    [{ 'db/migrations/001_init.sql': ['select 1;'] }, /Base de données/],
    [{ 'src/main/resources/db/changelog/v2.yaml': ['x'] }, /Base de données/],
    [{ 'prisma/schema.prisma': ['model A {}'] }, /Base de données/],
    [{ 'src/repo.ts': ['await knex.raw("ALTER TABLE taches ADD COLUMN fait boolean")'] }, /Base de données : src\/repo\.ts/],
    [{ 'src/Tache.java': ['@Entity', 'public class Tache {}'] }, /Base de données/],
    [{ 'src/auth/login.ts': ['export const a = 1;'] }, /Sécurité : src\/auth\/login\.ts/],
    [{ 'src/config/SecurityConfig.java': ['class A {}'] }, /Sécurité/],
    [{ '.gitlab-ci.yml': ['stages: [test]'] }, /Sécurité/],
    [{ 'bitbucket-pipelines.yml': ['pipelines: {}'] }, /Sécurité/],
    [{ 'src/guards/authGuard.ts': ['export const g = 1;'] }, /Sécurité/],
    [{ '.env.example': ['PORT=3000'] }, /Sécurité/],
    [{ '.github/workflows/ci.yml': ['on: push'] }, /Sécurité/],
    [{ 'src/api.ts': ['const hash = await bcrypt.hash(motDePasse, 10);'] }, /Sécurité : src\/api\.ts/],
    [{ 'src/vue.tsx': ['<div dangerouslySetInnerHTML={{ __html: x }} />'] }, /Sécurité/],
    [{ 'src/Ctrl.java': ['@PreAuthorize("hasRole(ADMIN)")'] }, /Sécurité/],
    [{ 'package.json': ['"left-pad": "1.0.0"'] }, /Dépendances/],
    [{ 'pom.xml': ['<dependency/>'] }, /Dépendances/],
  ];
  for (const [fichiers, motif] of cas) {
    const r = juge(fichiers);
    assert.ok(r.critique, Object.keys(fichiers)[0]);
    assert.match(r.raisons.join('\n'), motif, Object.keys(fichiers)[0]);
  }
});

test('un changement ordinaire, ou une doc qui parle de mot de passe, reste fusionnable', () => {
  for (const fichiers of [
    { 'src/taches/Liste.tsx': ['export function Liste() { return null; }'], 'src/taches/Liste.test.tsx': ['it("affiche", () => {});'] },
    { 'README.md': ['Le mot de passe (password) se change dans le profil.'] },
    { 'src/author/Profil.tsx': ['const auteur = 1;'] },
    { 'src/styles/tokens.css': [':root { --accent: #333; }'] },
  ]) assert.equal(juge(fichiers).critique, false, Object.keys(fichiers)[0]);
});

test('un diff illisible rend critique', () => {
  assert.match(criticite(taille({ 'src/a.js': [] }), null).raisons.join(), /diff illisible/);
});

test('les vérifications GitHub sont classées', () => {
  assert.deepEqual(
    etatVerifications([
      { __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
      { __typename: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS', conclusion: '' },
      { __typename: 'StatusContext', context: 'deploy', state: 'PENDING' },
      { __typename: 'StatusContext', context: 'sonar', state: 'ERROR' },
      { __typename: 'CheckRun', name: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
    ]),
    { echecs: ['lint', 'sonar'], enCours: ['e2e', 'deploy'] },
  );
  assert.deepEqual(etatVerifications(null), { echecs: [], enCours: [] });
});

/** Une pull request d'épique relue, au vert et petite : fusionnable. */
function prEpique(autres = {}, options) {
  const g = fauxGitHub(options);
  const fichiers = autres.fichiers ?? { 'src/taches.js': ['export const t = [];'] };
  const constats = autres.constats ?? [];
  g.prs.set(7, {
    number: 7,
    url: 'https://github.com/o/r/pull/7',
    state: 'OPEN',
    isDraft: false,
    headRefName: 'ring/epique-4',
    headRefOid: 'abc123',
    body: `Closes #4\n\n${blocConstats(verifierConstats({ constats }), autres.commitConstats ?? 'abc123')}`,
    ...taille(fichiers, autres.lignes),
    mergeable: 'MERGEABLE',
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    labels: [],
    diff: diffDe(fichiers),
    ...autres.pr,
  });
  return g;
}
const livrer = (g) => executer(['livrer', '7'], g.gh);

test('une pull request petite, relue et au vert est fusionnée', async () => {
  const g = prEpique();
  assert.match(await livrer(g), /^FUSIONNEE https:\/\/github\.com\/o\/r\/pull\/7\n1 fichier\(s\), 10 ligne\(s\)\./);
  const pr = g.prs.get(7);
  assert.deepEqual(pr.fusion, ['--squash', '--match-head-commit', 'abc123']);
  assert.deepEqual(pr.labels, [{ name: 'ring:fusion-auto' }]);
  assert.match(pr.commentaires[0], /fusion automatique/);
  const sansSquash = prEpique({}, { fusions: { squashMergeAllowed: false, mergeCommitAllowed: true } });
  await livrer(sansSquash);
  assert.equal(sansSquash.prs.get(7).fusion[0], '--merge');
});

test('une pull request critique attend l\'humain, et le reste', async () => {
  const g = prEpique({ fichiers: { 'db/migrations/002.sql': ['ALTER TABLE t ADD c int;'] }, lignes: 400 });
  const reponse = await livrer(g);
  assert.match(reponse, /^FUSION_HUMAINE https:\/\/github\.com\/o\/r\/pull\/7\n- 400 lignes[\s\S]*- Base de données : db\/migrations\/002\.sql/);
  const pr = g.prs.get(7);
  assert.equal(pr.fusion, undefined);
  assert.deepEqual(pr.labels, [{ name: 'ring:critique' }]);
  assert.equal(pr.commentaires.length, 1);
  assert.match(pr.commentaires[0], /sa fusion revient à un humain/);
  await livrer(g);
  assert.equal(pr.commentaires.length, 1, 'pas de second commentaire');
  // Le label suffit : l'humain peut exiger de fusionner lui-même.
  const marquee = prEpique({ pr: { labels: [{ name: 'ring:critique' }] } });
  assert.match(await livrer(marquee), /^FUSION_HUMAINE[\s\S]*marquée ring:critique/);
  assert.equal(marquee.prs.get(7).fusion, undefined);
});

test('rien n\'est fusionné tant qu\'il reste à corriger ou à attendre', async () => {
  const cas = [
    [{ pr: { body: 'Closes #4' } }, /^A_CORRIGER[\s\S]*ne sont pas publiés/],
    [{ commitConstats: 'vieux' }, /^A_CORRIGER[\s\S]*ne couvrent pas le dernier commit/],
    [{ constats: [constat({ gravite: 'important' })] }, /^A_CORRIGER[\s\S]*1 constat\(s\) bloquant\(s\) ou important\(s\)/],
    [{ pr: { mergeable: 'CONFLICTING' } }, /^A_CORRIGER[\s\S]*conflit/],
    [{ pr: { isDraft: true } }, /^A_CORRIGER[\s\S]*brouillon/],
    [{ pr: { statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE' }] } }, /^A_CORRIGER[\s\S]*échec : tests/],
    [{ pr: { statusCheckRollup: [{ __typename: 'CheckRun', name: 'tests', status: 'QUEUED' }] } }, /^ATTENTE[\s\S]*en cours : tests/],
    [{ pr: { mergeable: 'UNKNOWN' } }, /^ATTENTE[\s\S]*calcule encore/],
    [{ pr: { diff: null } }, /^FUSION_HUMAINE[\s\S]*diff illisible/],
  ];
  for (const [autres, motif] of cas) {
    const g = prEpique(autres);
    assert.match(await livrer(g), motif);
    assert.equal(g.prs.get(7).fusion, undefined, String(motif));
  }
  // Un constat mineur encore ouvert ne bloque pas.
  assert.match(await livrer(prEpique({ constats: [constat()] })), /^FUSIONNEE/);
});

test('livrer refuse ce qui n\'est pas une pull request d\'épique ouverte, et signale un refus de GitHub', async () => {
  await assert.rejects(livrer(prEpique({ pr: { headRefName: 'feature/x' } })), /ne vient pas d'une branche Ring/);
  await assert.rejects(livrer(prEpique({ pr: { state: 'CLOSED' } })), /plus ouverte/);
  assert.match(await livrer(prEpique({ pr: { state: 'MERGED' } })), /^FUSIONNEE[\s\S]*Déjà fusionnée/, 'fusionnée par un humain');
  await assert.rejects(livrer(prEpique({}, { fusions: {} })), /Aucune méthode de fusion/);
  const protegee = prEpique({ pr: { refus: 'review required' } });
  await assert.rejects(livrer(protegee), /fusion automatique a échoué[\s\S]*review required[\s\S]*attend un humain/);
  assert.deepEqual(protegee.prs.get(7).labels, [], 'aucun label de fusion après un refus');
});

// ---------- Corrections ----------

test('une correction avance sans projet, puis sa fusion clôt l\'issue', async () => {
  const g = prEpique({ pr: { headRefName: 'ring/correction-1' }, lignes: 100 }, { labels: Object.keys(LABELS).filter((l) => l !== 'ring:correction') });
  assert.equal(await executer(['creer', 'correction', 'Total faux'], g.gh), 'CREE 1', 'le label manquant est créé');
  await executer(['prendre', '1'], g.gh);
  assert.match(await executer(['garde', 'correction', '1'], g.gh), /\nBRANCHE ring\/correction-1$/);
  assert.match(await executer(['statut'], g.gh), /Aucun projet[\s\S]*# Corrections\n  - Total faux \(#1\) : en cours, \/ring:correction 1$/);
  assert.deepEqual((await enDonnees(g)).corrections.map((c) => [c.id, c.situation]), [['#1', 'en-cours']]);
  assert.match(await livrer(g), /^FUSIONNEE[\s\S]*Clos : Total faux \(#1\)\./);
  assert.equal(g.issues.get(1).etat, 'CLOSED');
  await assert.rejects(executer(['garde', 'correction', '1'], g.gh), /déjà close/);
});

test('une correction de plus de 5 fichiers ou 100 lignes attend l\'humain', async () => {
  const pr = { headRefName: 'ring/correction-1' };
  const six = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/f${i}.js`, ['x']]));
  for (const [autres, motif] of [[{ lignes: 101 }, /101 lignes modifiées \(plus de 100\)/], [{ fichiers: six }, /6 fichiers modifiés \(plus de 5\)/]]) {
    const g = prEpique({ ...autres, pr });
    const reponse = await livrer(g);
    assert.match(reponse, /^FUSION_HUMAINE/);
    assert.match(reponse, motif);
    assert.equal(g.prs.get(7).fusion, undefined);
  }
});

test('adopter reprend une issue ordinaire, jamais une issue d\'un autre circuit', async () => {
  const g = fauxGitHub();
  g.creer('Bug signalé', 'bug');
  g.creer('Créer', 'ring:ticket');
  await assert.rejects(executer(['garde', 'correction', '1'], g.gh), /ring\.mjs adopter 1/);
  await executer(['adopter', '1'], g.gh);
  assert.match(await executer(['garde', 'correction', '1'], g.gh), /BRANCHE ring\/correction-1/);
  await assert.rejects(executer(['adopter', '2'], g.gh), /type « ticket »/);
});

// ---------- Mesure ----------

test('la durée des phases, les allers-retours et les interruptions se lisent dans le journal', () => {
  const journal = (...etapes) => etapes.map(([minute, type, phase, ticket]) => ({ t: new Date(minute * 60_000).toISOString(), type, phase, ticket }));
  const r = calculer(
    journal(
      [0, 'phase', 'analyse'], [5, 'phase', 'code', '5'], [25, 'phase', 'tests', '5'], [30, 'phase', 'controle', '5'],
      [32, 'phase', 'code', '5'], [40, 'phase', 'controle', '5'], // un aller-retour
      [42, 'phase', 'code', '6'], // ticket suivant : pas un aller-retour
      [50, 'reprise'], [900, 'phase', 'relecture'], [910, 'phase', 'code'], // second aller-retour, après une interruption
      [915, 'phase', 'livraison'], [2000, 'fin'], // plus de 4 heures : une attente, pas du travail
    ),
  );
  assert.deepEqual(r, { analyse: 300, code: 33 * 60, tests: 300, controle: 240, relecture: 600, livraison: 0, renvois: 2, interruptions: 2 });
});

test('livrer publie la mesure une seule fois, et mesure la compare aux bugs trouvés ensuite', async () => {
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  try {
    const g = prEpique({ pr: { headRefName: 'ring/epique-2' }, constats: [constat({ gravite: 'important', etat: 'corrige' })] });
    const ring = (...args) => executer(args, g.gh, {}, dossier);
    g.creer('Todo', 'ring:projet');
    g.creer('Gérer', 'ring:epique', { parent: 1, assignes: ['alice'] });
    g.creer('Total faux', 'ring:correction');
    assert.match(await ring('mesure'), /Gérer \(#2\) : pas de mesure, pas encore livrée/);
    await ring('phase', '2', 'code', '--ticket', '9');
    assert.match(await ring('livrer', '7'), /^FUSIONNEE[\s\S]*Mesure publiée/);
    assert.doesNotMatch(await ring('livrer', '7'), /Mesure publiée/);
    assert.equal(g.issues.get(2).commentaires.length, 1);
    await ring('origine', '3', '2');
    const { epiques: [e], corrections: [c] } = JSON.parse(await ring('mesure', '--json'));
    assert.deepEqual([e.bugs, e.mesure.important, e.mesure.fusion, e.mesure.lignes, c.origine], [['#3'], 1, 'auto', 10, '#2']);
    assert.match(await ring('mesure', '1'), /Gérer \(#2\), Ring [\d.]+ : .*1 constat\(s\) grave\(s\), fusion automatique, 1 bug\(s\) après fusion \(#3\)[\s\S]*Trop peu/);
  } finally {
    await rm(dossier, { recursive: true });
  }
});
