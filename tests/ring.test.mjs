import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { raison } from '../plugins/ring/scripts/garde-humaine.mjs';
import { empreinte, executer, ordonner, verifierDecoupage } from '../plugins/ring/scripts/ring.mjs';

/** Faux GitHub en mémoire, avec la même forme de JSON que gh. */
function fauxGitHub() {
  const issues = new Map();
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
    const option = (nom) => (args.includes(nom) ? args[args.indexOf(nom) + 1] : undefined);
    const [, action, numero] = args;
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
    if (action === 'view') return JSON.stringify({ body: issue.corps, comments: issue.commentaires });
    if (action === 'comment') issue.commentaires.push({ authorAssociation: 'OWNER', body: entree });
    else if (action === 'edit') issue.labels.push(option('--add-label'));
    else throw new Error(`Commande inattendue : ${args.join(' ')}`);
    return '';
  };
  return { gh, issues, creer, panne: (n) => (panneApres = n) };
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

async function projetApprouve() {
  const g = fauxGitHub();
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
    'node C:/p/scripts/ring.mjs publier .ring/d.json',
    'node ring.mjs verifier a.json && node ring.mjs publier a.json',
    'gh issue edit 3 --add-label "ring:approuve"',
    'gh pr merge 4 --squash',
  ]) assert.ok(raison(c, oui), c);
  for (const c of ['node "C:/p/ring.mjs" statut', 'node ring.mjs verifier a.json', 'gh issue list --label ring:approuve', 'gh pr view 4', 'npm test']) {
    assert.equal(raison(c, oui), null, c);
  }
  assert.equal(raison('gh pr merge 4', non), null);
});
