import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyserReference, analyserUrl, espaceAvecRing, gitReseau, urlsCandidates, listerDepots } from '../plugins/ring/scripts/espace.mjs';
import { raison } from '../plugins/ring/scripts/garde-humaine.mjs';
import { executer } from '../plugins/ring/scripts/ring.mjs';

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

/** Un dépôt local, avec son origin et, s'il y a lieu, sa configuration Ring. */
async function depot(espace, chemin, { origine, config } = {}) {
  const dossier = join(espace, chemin);
  await mkdir(dossier, { recursive: true });
  assert.equal(git(dossier, 'init', '-q').status, 0);
  if (origine) git(dossier, 'remote', 'add', 'origin', origine);
  if (config) {
    await mkdir(join(dossier, '.ring'));
    await writeFile(join(dossier, '.ring', 'config.json'), JSON.stringify(config));
  }
  return dossier;
}

/** Un espace : un dossier parent hors de tout dépôt, avec plusieurs dépôts dont un dans un dossier de regroupement. */
async function espaceDeTest() {
  const espace = await mkdtemp(join(tmpdir(), 'ring-espace-'));
  const app = await depot(espace, 'app', { origine: 'git@github.com:acme/app.git', config: { version: 1, forge: 'github' } });
  const back = await depot(espace, join('clients', 'panoramix-back'), {
    origine: 'https://alice@bitbucket.org/ws/panoramix-back.git',
    config: { version: 1, forge: 'atlassian', jira: { projet: 'PANO' } },
  });
  const front = await depot(espace, 'panoramix-front', { origine: 'https://bob@bitbucket.org/ws/panoramix-front' });
  const local = await depot(espace, 'brouillon');
  await mkdir(join(espace, 'node_modules', 'cache', '.git'), { recursive: true }); // jamais parcouru
  return { espace, app, back, front, local };
}

/** Faux Git réseau : `existants` répondent à ls-remote, un clone crée un dépôt vide, le reste passe par le vrai Git avec une identité. */
function fauxGit(existants = []) {
  const appels = [];
  const fonction = async (args, options = {}) => {
    appels.push(args.join(' '));
    if (args[0] === 'ls-remote') {
      if (!existants.includes(args.at(-1))) throw new Error('introuvable');
      return '';
    }
    if (args[0] === 'clone') {
      await mkdir(args[2], { recursive: true });
      git(args[2], 'init', '-q');
      git(args[2], 'remote', 'add', 'origin', args[1]);
      return '';
    }
    if (args[0] === 'push') return '';
    return gitReseau(['-c', 'user.name=Ring', '-c', 'user.email=ring@example.com', ...args], options);
  };
  return { git: fonction, appels };
}

const depotCmd = (espace, lanceurs, ...args) => executer(['depot', ...args], lanceurs, {}, espace);

test('les URL de dépôt se lisent sous leurs trois formes', () => {
  assert.deepEqual(analyserUrl('git@github.com:acme/app.git'), { prefixe: 'git@github.com:', hote: 'github.com', chemin: 'acme/app', suffixe: '.git' });
  assert.deepEqual(analyserUrl('https://alice@bitbucket.org/ws/back'), { prefixe: 'https://alice@bitbucket.org/', hote: 'bitbucket.org', chemin: 'ws/back', suffixe: '' });
  assert.equal(analyserUrl('ssh://git@gitlab.example.com:2222/groupe/sous/app.git').chemin, 'groupe/sous/app');
  assert.equal(analyserUrl('C:/dev/app'), null);
});

test('une référence se lit comme un nom, owner/nom, une URL d\'issue ou une clé Jira', () => {
  const e = tmpdir();
  assert.deepEqual(analyserReference('panoramix-back', e), { type: 'nom', valeur: 'panoramix-back' });
  assert.deepEqual(analyserReference('app#12', e), { type: 'nom', valeur: 'app', issue: '12' });
  assert.deepEqual(analyserReference('acme/app', e), { type: 'distant', valeur: 'acme/app' });
  assert.deepEqual(analyserReference('PANO-7', e), { type: 'jira', valeur: 'PANO', issue: 'PANO-7' });
  assert.deepEqual(analyserReference('https://acme.atlassian.net/browse/PANO-7', e), { type: 'jira', valeur: 'PANO', issue: 'PANO-7' });
  const issue = analyserReference('https://github.com/acme/app/issues/12', e);
  assert.deepEqual([issue.type, issue.url.chemin, issue.issue], ['url', 'acme/app', '12']);
  assert.equal(analyserReference('https://gitlab.com/g/app/-/merge_requests/3', e).url.chemin, 'g/app');
  assert.equal(analyserReference('https://bitbucket.org/ws/back/pull-requests/3', e).issue, '3');
  assert.equal(analyserReference('https://bitbucket.org/ws/back/src/main/', e).url.chemin, 'ws/back');
  assert.throws(() => analyserReference('', e), /Dépôt attendu/);
});

test('trouver désigne le dépôt de l\'espace, ou demande de choisir', async () => {
  const { espace, app, back, front } = await espaceDeTest();
  const { git: g } = fauxGit();
  try {
    const trouver = (ref) => depotCmd(espace, { git: g }, 'trouver', ref);
    assert.equal(await trouver('app'), `DEPOT ${app}\nFORGE github`);
    assert.equal(await trouver('APP#12'), `DEPOT ${app}\nFORGE github\nISSUE 12`);
    assert.equal(await trouver('acme/app'), `DEPOT ${app}\nFORGE github`);
    assert.equal(await trouver('https://github.com/acme/app/issues/4'), `DEPOT ${app}\nFORGE github\nISSUE 4`);
    // Le dépôt rangé dans un dossier de regroupement est trouvé, par son nom ou par sa clé Jira.
    assert.equal(await trouver('panoramix-back'), `DEPOT ${back}\nFORGE atlassian`);
    assert.equal(await trouver('PANO-3'), `DEPOT ${back}\nFORGE atlassian\nISSUE PANO-3`);
    assert.equal(await trouver('ws/panoramix-front'), `DEPOT ${front}\nFORGE absente`);
    assert.equal(await trouver(join('clients', 'panoramix-back')), `DEPOT ${back}\nFORGE atlassian`);
    const candidats = await trouver('panoramix');
    assert.match(candidats, /^CANDIDATS 2\n- panoramix-back .*Ring atlassian \(Jira PANO\)/);
    assert.match(candidats, /- panoramix-front .*Ring non configuré, origin https:\/\/bob@bitbucket\.org\/ws\/panoramix-front$/m);
    assert.match(await trouver('AUTRE-1'), /^INTROUVABLE AUTRE\n.*\nAucun dépôt de l'espace n'est configuré pour le projet Jira AUTRE/);
    const liste = await depotCmd(espace, {}, 'liste');
    assert.equal(liste.split('\n').length, 5); // ESPACE + 4 dépôts, node_modules ignoré
  } finally {
    await rm(espace, { recursive: true, force: true });
  }
});

test('un dépôt absent est cherché chez les forges de l\'espace, puis cloné', async () => {
  const { espace } = await espaceDeTest();
  // Deux URL Bitbucket pour le même workspace : un seul essai.
  assert.deepEqual(urlsCandidates({ type: 'nom', valeur: 'pivot' }, listerDepots(espace)), [
    'https://alice@bitbucket.org/ws/pivot.git',
    'git@github.com:acme/pivot.git',
  ]);
  const { git: g, appels } = fauxGit(['git@github.com:acme/pivot.git']);
  try {
    const absent = await depotCmd(espace, { git: g }, 'trouver', 'menu-app');
    assert.equal(
      absent,
      [`INTROUVABLE menu-app`, `ESPACE ${espace}`, 'ESSAYE https://alice@bitbucket.org/ws/menu-app.git', 'ESSAYE git@github.com:acme/menu-app.git', 'PROPOSITION atlassian ws'].join('\n'),
    );
    await assert.rejects(depotCmd(espace, { git: g }, 'cloner', 'menu-app'), /introuvable à distance/);
    appels.length = 0;

    assert.equal(await depotCmd(espace, { git: g }, 'trouver', 'pivot#2'), `CLONABLE git@github.com:acme/pivot.git\nDOSSIER ${join(espace, 'pivot')}\nISSUE 2`);
    assert.equal(appels.filter((a) => a.startsWith('ls-remote')).length, 2);
    assert.equal(await depotCmd(espace, { git: g }, 'cloner', 'pivot'), `DEPOT ${join(espace, 'pivot')}\nFORGE absente`);
    assert.ok(appels.includes(`clone git@github.com:acme/pivot.git ${join(espace, 'pivot')}`));
    await assert.rejects(depotCmd(espace, { git: g }, 'cloner', 'pivot'), /existe déjà/);
    assert.equal(await depotCmd(espace, { git: g }, 'trouver', 'pivot'), `DEPOT ${join(espace, 'pivot')}\nFORGE absente`);
  } finally {
    await rm(espace, { recursive: true, force: true });
  }
});

test('creer fait un dépôt avec un premier commit, et son dépôt distant sur demande', async () => {
  const { espace } = await espaceDeTest();
  const { git: g, appels } = fauxGit();
  try {
    const local = await depotCmd(espace, { git: g }, 'creer', 'menu-app');
    const dossier = join(espace, 'menu-app');
    assert.equal(local, `DEPOT ${dossier}\nFORGE absente`);
    assert.equal(git(dossier, 'log', '--format=%s').stdout.trim(), 'Premier commit');
    assert.equal(git(dossier, 'branch', '--show-current').stdout.trim(), 'main');
    assert.equal(await readFile(join(dossier, 'README.md'), 'utf8'), '# menu-app\n');
    await assert.rejects(depotCmd(espace, { git: g }, 'creer', 'menu-app'), /existe déjà/);
    await assert.rejects(depotCmd(espace, { git: g }, 'creer', '../dehors'), /Nom du dépôt attendu/);

    const appelsGh = [];
    const gh = async (args) => {
      appelsGh.push(args.join(' '));
      return 'https://github.com/acme/courses\n';
    };
    assert.equal(
      await depotCmd(espace, { git: g, gh }, 'creer', 'courses', '--distant', 'github', '--proprietaire', 'acme'),
      `DEPOT ${join(espace, 'courses')}\nFORGE absente\nDISTANT https://github.com/acme/courses.git`,
    );
    assert.deepEqual(appelsGh, ['repo create acme/courses --private']);
    assert.ok(appels.includes('push -u origin main'));
    assert.equal(git(join(espace, 'courses'), 'remote', 'get-url', 'origin').stdout.trim(), 'https://github.com/acme/courses.git');

    // Bitbucket : le workspace et la forme d'URL viennent des dépôts de l'espace.
    const appelsTwg = [];
    const twg = async (args) => {
      appelsTwg.push(args.join(' '));
      return '{}';
    };
    assert.match(await depotCmd(espace, { git: g, twg }, 'creer', 'stock', '--distant', 'atlassian', '--visibilite', 'publique'), /DISTANT https:\/\/alice@bitbucket\.org\/ws\/stock\.git$/);
    assert.deepEqual(appelsTwg, ['--mode user bitbucket repo create ws/stock --public -o json']);

    // Si la forge refuse, rien n'est créé sur le disque.
    const refus = async () => {
      throw new Error('nom déjà pris');
    };
    await assert.rejects(depotCmd(espace, { git: g, gh: refus }, 'creer', 'pris', '--distant', 'github'), /nom déjà pris/);
    assert.ok(!existsSync(join(espace, 'pris')));
    await assert.rejects(depotCmd(espace, { git: g }, 'creer', 'x', '--visibilite', 'secrete'), /--visibilite/);
  } finally {
    await rm(espace, { recursive: true, force: true });
  }
});

test('-C lance une commande dans un dépôt de l\'espace ; sans lui, Ring demande de choisir', async () => {
  const { espace, app } = await espaceDeTest();
  try {
    await assert.rejects(executer(['statut'], undefined, {}, espace), /Ce dossier contient plusieurs dépôts.*depot trouver/s);
    await assert.rejects(executer(['-C', 'inexistant', 'statut'], undefined, {}, espace), /Dossier introuvable/);
    await assert.rejects(executer(['-C'], undefined, {}, espace), /Chemin du dépôt attendu/);
    // Dans le dépôt, la configuration est lue : c'est la forge GitHub qui est appelée.
    const appels = [];
    const gh = async (args) => {
      appels.push(args.join(' '));
      throw new Error('hors ligne');
    };
    await assert.rejects(executer(['-C', app, 'statut'], { gh }, {}, espace), /hors ligne/);
    assert.ok(appels.length > 0);
    // Depuis un dépôt, l'espace est le dossier qui le contient.
    assert.match(await executer(['-C', app, 'depot', 'trouver', 'brouillon'], {}, {}, espace), /^DEPOT .*brouillon\nFORGE absente$/);
  } finally {
    await rm(espace, { recursive: true, force: true });
  }
});

test('le hook voit approuver derrière -C, la création d\'un dépôt distant, et les fusions depuis l\'espace', async () => {
  const jamais = () => false;
  assert.match(raison('node "/p/ring.mjs" -C "C:/dev/app" approuver 12', jamais), /approuves-tu/);
  assert.match(raison("node /p/ring.mjs -C '/dev/mon app' approuver 12", jamais), /approuves-tu/);
  assert.match(raison('node /p/ring.mjs -C /dev/app approuver PROJ-3', jamais), /approuves-tu/);
  assert.match(raison('node /p/ring.mjs depot creer menu --distant github', jamais), /crée un dépôt sur la forge/);
  assert.equal(raison('node /p/ring.mjs depot creer menu', jamais), null);
  assert.equal(raison('node /p/ring.mjs depot trouver menu', jamais), null);

  const { espace, app } = await espaceDeTest();
  try {
    assert.equal(espaceAvecRing(espace), true);
    assert.equal(espaceAvecRing(app), false); // un dépôt n'est pas un espace
    const vide = await mkdtemp(join(tmpdir(), 'ring-vide-'));
    assert.equal(espaceAvecRing(vide), false);
    await rm(vide, { recursive: true });
  } finally {
    await rm(espace, { recursive: true, force: true });
  }
});
