// Espace : un dossier parent qui contient plusieurs dépôts. Ring y retrouve le dépôt
// désigné par l'humain (nom, chemin, URL, owner/nom, URL d'issue, clé Jira),
// le clone s'il existe à distance, ou le crée.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { ErreurRing, lanceur } from './forges/commun.mjs';

/** Profondeur de recherche sous l'espace : ses enfants, et les enfants d'un dossier de regroupement. */
const PROFONDEUR = 2;
const IGNORES = new Set(['node_modules', 'vendor', 'target', 'dist', 'build']);
/** Git ne doit jamais attendre une saisie : un dépôt inaccessible échoue, il ne bloque pas. */
const SANS_SAISIE = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: '' };

const gitSync = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...SANS_SAISIE } });
  return r.status === 0 ? r.stdout.trim() : null;
};

/** Git asynchrone, pour ce qui touche au réseau (ls-remote, clone, push). */
export const gitReseau = (args, { cwd, delai = 0 } = {}) =>
  new Promise((ok, ko) => {
    const p = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, ...SANS_SAISIE } });
    const err = [];
    const out = [];
    const minuterie = delai ? setTimeout(() => p.kill(), delai) : null;
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('error', (e) => ko(new ErreurRing(e.code === 'ENOENT' ? 'Git est introuvable : installe-le, puis rouvre ton terminal.' : e.message)));
    p.on('close', (code) => {
      if (minuterie) clearTimeout(minuterie);
      if (code === 0) ok(Buffer.concat(out).toString('utf8').trim());
      else ko(new ErreurRing(`git ${args[0]} : ${Buffer.concat(err).toString('utf8').trim() || 'échec'}`));
    });
  });

// ---------- URL des dépôts distants ----------

/**
 * Découpe une URL Git en { prefixe, hote, chemin, suffixe } pour pouvoir en changer le chemin.
 * Formes reconnues : https://[user@]hote[:port]/chemin[.git], ssh://git@hote[:port]/chemin[.git], git@hote:chemin[.git].
 */
export function analyserUrl(url) {
  const texte = String(url ?? '').trim();
  const web = /^((?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/)(.+?)(\.git)?\/?$/i.exec(texte);
  if (web) return { prefixe: web[1], hote: web[2].toLowerCase(), chemin: web[3], suffixe: web[4] ?? '' };
  const scp = /^((?:[^@/\s]+@)?([^/:\s]+):)(?!\/\/)(.+?)(\.git)?\/?$/.exec(texte);
  if (scp && !/^[a-z]:$/i.test(scp[1])) return { prefixe: scp[1], hote: scp[2].toLowerCase(), chemin: scp[3], suffixe: scp[4] ?? '' };
  return null;
}

const avecChemin = (u, chemin) => `${u.prefixe}${chemin}${u.suffixe}`;
const forgeDeHote = (hote) => (hote.includes('github') ? 'github' : hote.includes('gitlab') ? 'gitlab' : hote.includes('bitbucket') ? 'atlassian' : null);

// ---------- Dépôts présents dans l'espace ----------

const estDepot = (dossier) => existsSync(join(dossier, '.git'));

/** L'espace par défaut : le dossier de lancement, ou le parent du dépôt dans lequel on se trouve. */
export function espaceDe(cwd) {
  const racine = gitSync(cwd, 'rev-parse', '--show-toplevel');
  return racine ? dirname(resolve(racine)) : resolve(cwd);
}

/** Vrai si `cwd` n'est dans aucun dépôt Git. */
export const horsDepot = (cwd) => gitSync(cwd, 'rev-parse', '--show-toplevel') === null;

/** Chemins des dépôts sous `espace`, sans descendre dans un dépôt. Ne lance pas Git : assez rapide pour un hook. */
export function cheminsDepots(espace, profondeur = PROFONDEUR) {
  const trouves = [];
  const parcourir = (dossier, niveau) => {
    let entrees;
    try {
      entrees = readdirSync(dossier, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entrees) {
      if (!e.isDirectory() || e.name.startsWith('.') || IGNORES.has(e.name)) continue;
      const chemin = join(dossier, e.name);
      if (estDepot(chemin)) trouves.push(chemin);
      else if (niveau < profondeur) parcourir(chemin, niveau + 1);
    }
  };
  parcourir(espace, 1);
  return trouves.sort((a, b) => a.localeCompare(b));
}

function lireConfigRing(depot) {
  try {
    return JSON.parse(readFileSync(join(depot, '.ring', 'config.json'), 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

/** URL de `origin`, lue dans .git/config : lancer Git pour chaque dépôt d'un grand espace prend des secondes. */
function origineDe(depot) {
  const fichier = join(depot, '.git', 'config');
  // Un worktree ou un sous-module a un fichier .git, pas un dossier : Git sait où chercher.
  if (!existsSync(fichier)) return gitSync(depot, 'config', '--get', 'remote.origin.url');
  let section = null;
  for (const ligne of readFileSync(fichier, 'utf8').split(/\r?\n/)) {
    const entete = /^\s*\[(.+?)\]\s*$/.exec(ligne);
    if (entete) section = entete[1].replace(/\s+/g, ' ').toLowerCase();
    else if (section === 'remote "origin"') {
      const url = /^\s*url\s*=\s*(.+?)\s*$/i.exec(ligne)?.[1];
      if (url) return url.replace(/^"(.*)"$/, '$1');
    }
  }
  return null;
}

/** Les dépôts de l'espace, avec leur dépôt distant et leur configuration Ring. */
export function listerDepots(espace) {
  return cheminsDepots(espace).map((chemin) => {
    const origine = origineDe(chemin);
    const config = lireConfigRing(chemin);
    return {
      nom: basename(chemin),
      chemin,
      origine,
      distant: origine ? analyserUrl(origine) : null,
      forge: config?.forge ?? null,
      jira: config?.jira?.projet ?? null,
    };
  });
}

// ---------- Ce que l'humain a donné ----------

const SEGMENTS_ISSUE = /^(.*?)\/(?:-\/)?(?:issues|pull|pulls|merge_requests|pull-requests)\/(\d+)(?:[/?#].*)?$/i;

/**
 * Interprète une référence de dépôt. Rend { type, valeur, issue? } :
 * type 'jira' (clé PROJ-12), 'url' (URL de dépôt ou d'issue), 'chemin', 'distant' (owner/nom) ou 'nom'.
 */
export function analyserReference(reference, espace) {
  const ref = String(reference ?? '').trim();
  if (!ref) throw new ErreurRing('Dépôt attendu : un nom de dossier, un chemin, une URL, owner/nom ou une clé Jira.');
  const jira = /^(?:https?:\/\/[^/]+\/browse\/)?([A-Z][A-Z0-9_]+)-(\d+)\/?$/.exec(ref);
  if (jira) return { type: 'jira', valeur: jira[1], issue: `${jira[1]}-${jira[2]}` };
  if (/^(https?|ssh|git):\/\//i.test(ref) || /^[^@/\s]+@[^:/\s]+:/.test(ref)) {
    const issue = SEGMENTS_ISSUE.exec(ref);
    // Bitbucket et GitLab ajoutent des segments après le dépôt (/src/…, /-/tree/…) : on s'arrête avant.
    const base = (issue ? issue[1] : ref).replace(/\/(?:-|src|browse|tree|blob|commits?|branches)(?:\/.*)?$/i, '');
    const u = analyserUrl(base);
    if (!u) throw new ErreurRing(`URL de dépôt illisible : ${ref}`);
    return { type: 'url', valeur: avecChemin(u, u.chemin), url: u, ...(issue && { issue: issue[2] }) };
  }
  const diese = /^([^#\s]+)#(\d+)$/.exec(ref);
  const sansIssue = diese ? diese[1] : ref;
  const issue = diese ? { issue: diese[2] } : {};
  const commeChemin = isAbsolute(sansIssue) ? sansIssue : resolve(espace, sansIssue);
  if (/[\\/]/.test(sansIssue) && existsSync(commeChemin) && statSync(commeChemin).isDirectory()) return { type: 'chemin', valeur: commeChemin, ...issue };
  if (/^[\w.-]+(\/[\w.-]+)+$/.test(sansIssue)) return { type: 'distant', valeur: sansIssue.replace(/\.git$/, ''), ...issue };
  if (/^[\w.-]+$/.test(sansIssue)) return { type: 'nom', valeur: sansIssue.replace(/\.git$/, ''), ...issue };
  throw new ErreurRing(`Référence de dépôt illisible : ${ref}`);
}

const egal = (a, b) => a.toLowerCase() === b.toLowerCase();
const dernier = (chemin) => chemin.split('/').at(-1);

/** Les dépôts locaux qui correspondent : d'abord exactement, sinon par morceau de nom (à confirmer par l'humain). */
export function correspondances(ref, depots) {
  const exacts = depots.filter((d) => {
    if (ref.type === 'jira') return d.jira && egal(d.jira, ref.valeur);
    if (ref.type === 'url') return d.distant && egal(d.distant.hote, ref.url.hote) && egal(d.distant.chemin, ref.url.chemin);
    if (ref.type === 'chemin') return egal(resolve(d.chemin), resolve(ref.valeur));
    if (ref.type === 'distant') return d.distant && (egal(d.distant.chemin, ref.valeur) || d.distant.chemin.toLowerCase().endsWith(`/${ref.valeur.toLowerCase()}`));
    return egal(d.nom, ref.valeur) || (d.distant && egal(dernier(d.distant.chemin), ref.valeur));
  });
  if (exacts.length || ref.type !== 'nom') return { exacts, approches: [] };
  const morceau = ref.valeur.toLowerCase();
  const approches = depots.filter((d) => d.nom.toLowerCase().includes(morceau) || (d.distant && dernier(d.distant.chemin).toLowerCase().includes(morceau)));
  return { exacts, approches };
}

/**
 * Hôtes et propriétaires déjà utilisés dans l'espace, du plus fréquent au moins fréquent.
 * Ils servent à deviner l'URL d'un dépôt qu'on ne nomme que par son nom.
 */
export function modeles(depots) {
  const compte = new Map();
  for (const d of depots) {
    if (!d.distant) continue;
    const proprietaire = d.distant.chemin.split('/').slice(0, -1).join('/');
    // Compté par hôte et propriétaire ; la forme d'URL retenue est celle du premier dépôt rencontré.
    const cle = `${d.distant.hote}|${proprietaire.toLowerCase()}`;
    const m = compte.get(cle) ?? { ...d.distant, proprietaire, forge: forgeDeHote(d.distant.hote), nombre: 0 };
    m.nombre++;
    compte.set(cle, m);
  }
  return [...compte.values()].sort((a, b) => b.nombre - a.nombre);
}

/** URL où chercher un dépôt absent de l'espace, dans l'ordre où les essayer. */
export function urlsCandidates(ref, depots, max = 3) {
  if (ref.type === 'url') return [ref.valeur];
  const vus = new Set();
  const urls = [];
  for (const m of modeles(depots)) {
    const chemin = ref.type === 'distant' ? ref.valeur : m.proprietaire ? `${m.proprietaire}/${ref.valeur}` : null;
    if (!chemin) continue;
    // Un même dépôt peut s'écrire de plusieurs façons (utilisateur dans l'URL, .git ou non) : un seul essai par hôte et chemin.
    const cle = `${m.hote}|${chemin.toLowerCase()}`;
    if (vus.has(cle)) continue;
    vus.add(cle);
    urls.push(avecChemin(m, chemin));
    if (urls.length >= max) break;
  }
  return urls;
}

/** Nom du dossier d'un clone : le dernier segment de l'URL. */
const dossierDeUrl = (url) => dernier(analyserUrl(url)?.chemin ?? url.replace(/\.git$/, ''));

/** Forge et propriétaire à proposer pour un nouveau dépôt : ceux de la plupart des dépôts de l'espace. */
function proposition(depots) {
  const [m] = modeles(depots).filter((x) => x.forge);
  return m ? `PROPOSITION ${m.forge}${m.proprietaire ? ` ${m.proprietaire}` : ''}` : null;
}

// ---------- Commande `depot` ----------

const ligneDepot = (d) => `- ${d.nom} (${d.chemin}) : Ring ${d.forge ?? 'non configuré'}${d.jira ? ` (Jira ${d.jira})` : ''}, origin ${d.origine ?? 'aucun'}`;

function sortieDepot(chemin, ref) {
  const config = lireConfigRing(chemin);
  return [`DEPOT ${chemin}`, `FORGE ${config?.forge ?? 'absente'}`, ref?.issue && `ISSUE ${ref.issue}`].filter(Boolean).join('\n');
}

async function existeADistance(url, git) {
  try {
    await git(['ls-remote', '--heads', url], { delai: 20000 });
    return true;
  } catch {
    return false;
  }
}

async function trouver(espace, reference, { git }) {
  const ref = analyserReference(reference, espace);
  const depots = listerDepots(espace);
  if (ref.type === 'chemin') {
    const racine = gitSync(ref.valeur, 'rev-parse', '--show-toplevel');
    if (!racine) throw new ErreurRing(`${ref.valeur} n'est pas un dépôt Git. Pour en créer un : ring.mjs depot creer <nom>.`);
    return sortieDepot(resolve(racine), ref);
  }
  const { exacts, approches } = correspondances(ref, depots);
  if (exacts.length === 1) return sortieDepot(exacts[0].chemin, ref);
  const plusieurs = exacts.length > 1 ? exacts : approches;
  if (plusieurs.length) {
    return [`CANDIDATS ${plusieurs.length}`, ...plusieurs.map(ligneDepot), ref.issue && `ISSUE ${ref.issue}`].filter(Boolean).join('\n');
  }
  if (ref.type === 'jira') {
    return [`INTROUVABLE ${ref.valeur}`, `ESPACE ${espace}`, `Aucun dépôt de l'espace n'est configuré pour le projet Jira ${ref.valeur}. Donne le nom du dépôt.`].join('\n');
  }
  const essais = urlsCandidates(ref, depots);
  for (const url of essais) {
    if (await existeADistance(url, git)) {
      return [`CLONABLE ${url}`, `DOSSIER ${join(espace, dossierDeUrl(url))}`, ref.issue && `ISSUE ${ref.issue}`].filter(Boolean).join('\n');
    }
  }
  return [
    `INTROUVABLE ${dernier(ref.type === 'url' ? ref.url.chemin : ref.valeur)}`,
    `ESPACE ${espace}`,
    ...essais.map((u) => `ESSAYE ${u}`),
    essais.length ? null : 'Aucun dépôt distant connu dans l\'espace pour deviner l\'URL : donne-la en entier pour cloner.',
    proposition(depots),
  ]
    .filter(Boolean)
    .join('\n');
}

async function cloner(espace, reference, options, { git }) {
  const ref = analyserReference(reference, espace);
  if (!['url', 'distant', 'nom'].includes(ref.type)) throw new ErreurRing('À cloner : une URL, owner/nom ou un nom de dépôt.');
  const depots = listerDepots(espace);
  const essais = urlsCandidates(ref, depots);
  if (!essais.length) throw new ErreurRing('Impossible de deviner l\'URL du dépôt : donne-la en entier.');
  let url = null;
  for (const u of essais) {
    if (essais.length === 1 || (await existeADistance(u, git))) {
      url = u;
      break;
    }
  }
  if (!url) throw new ErreurRing(`Dépôt introuvable à distance. Essayé : ${essais.join(', ')}`);
  const nom = options.dossier ?? dossierDeUrl(url);
  if (!/^[\w.-]+$/.test(nom)) throw new ErreurRing(`Nom de dossier invalide : ${nom}`);
  const cible = join(espace, nom);
  if (existsSync(cible)) throw new ErreurRing(`Le dossier ${cible} existe déjà : choisis un autre nom avec --dossier.`);
  await git(['clone', url, cible], { cwd: espace });
  return sortieDepot(cible, ref);
}

/** Crée le dépôt distant vide et rend son URL. */
async function creerDistant(forgeNom, nom, proprietaire, publique, depots, lanceurs) {
  const outil = (n) => lanceurs[n] ?? lanceur(n);
  const visibilite = publique ? '--public' : '--private';
  if (forgeNom === 'github') {
    const sortie = await outil('gh')(['repo', 'create', proprietaire ? `${proprietaire}/${nom}` : nom, visibilite]);
    const url = /https:\/\/\S+/.exec(sortie)?.[0];
    if (!url) throw new ErreurRing(`Dépôt GitHub créé, mais son URL est illisible : ${sortie}`);
    return `${url.replace(/\.git$/, '')}.git`;
  }
  if (forgeNom === 'gitlab') {
    const corps = { name: nom, path: nom, visibility: publique ? 'public' : 'private' };
    if (proprietaire) {
      const espaceNoms = JSON.parse(await outil('glab')(['api', `namespaces/${encodeURIComponent(proprietaire)}`]));
      corps.namespace_id = espaceNoms.id;
    }
    const projet = JSON.parse(await outil('glab')(['api', 'projects', '--method', 'POST', '--header', 'Content-Type: application/json', '--input', '-'], JSON.stringify(corps)));
    return projet.http_url_to_repo;
  }
  if (forgeNom === 'atlassian') {
    const workspace = proprietaire ?? modeles(depots).find((m) => m.forge === 'atlassian')?.proprietaire;
    if (!workspace) throw new ErreurRing('Workspace Bitbucket inconnu : précise --proprietaire <workspace>.');
    await outil('twg')(['--mode', 'user', 'bitbucket', 'repo', 'create', `${workspace}/${nom}`, visibilite, '-o', 'json']);
    // Même forme d'URL que les autres dépôts Bitbucket de l'espace (SSH ou HTTPS).
    const modele = modeles(depots).find((m) => m.forge === 'atlassian' && m.proprietaire === workspace);
    return modele ? avecChemin(modele, `${workspace}/${nom}`) : `https://bitbucket.org/${workspace}/${nom}.git`;
  }
  throw new ErreurRing('--distant attendu : github, gitlab ou atlassian.');
}

async function creer(espace, nom, options, { git, lanceurs }) {
  if (!/^[\w.-]+$/.test(nom ?? '') || nom.startsWith('.')) throw new ErreurRing('Nom du dépôt attendu : lettres, chiffres, point, tiret et souligné.');
  const cible = join(espace, nom);
  if (existsSync(cible)) throw new ErreurRing(`Le dossier ${cible} existe déjà. Pour l'utiliser : ring.mjs depot trouver ${nom}.`);
  const depots = listerDepots(espace);
  // Le distant d'abord : s'il échoue, rien n'a été créé sur le disque.
  const url = options.distant ? await creerDistant(options.distant, nom, options.proprietaire, Boolean(options.publique), depots, lanceurs) : null;
  await mkdir(cible, { recursive: true });
  await git(['init', '-q'], { cwd: cible });
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: cible });
  await writeFile(join(cible, 'README.md'), `# ${nom}\n`);
  await git(['add', 'README.md'], { cwd: cible });
  try {
    await git(['commit', '-qm', 'Premier commit'], { cwd: cible });
  } catch (e) {
    throw new ErreurRing(`Dépôt créé dans ${cible}, mais le premier commit a échoué (identité Git configurée ?) : ${e.message}`);
  }
  const lignes = [sortieDepot(cible)];
  if (url) {
    await git(['remote', 'add', 'origin', url], { cwd: cible });
    try {
      await git(['push', '-u', 'origin', 'main'], { cwd: cible });
      lignes.push(`DISTANT ${url}`);
    } catch (e) {
      lignes.push(`DISTANT ${url}`, `ATTENTION : le dépôt distant existe, mais l'envoi du premier commit a échoué : ${e.message}`);
    }
  }
  return lignes.join('\n');
}

/**
 * `ring.mjs depot <action>` : liste, trouver, cloner, creer.
 * `lanceurs.git` remplace Git pour le réseau (tests) ; gh, glab et twg servent à créer un dépôt distant.
 */
export async function commandeDepot({ cwd, lanceurs = {} }, action, positionnels, options) {
  const espace = options.espace ? resolve(cwd, options.espace) : espaceDe(cwd);
  if (!existsSync(espace)) throw new ErreurRing(`Espace introuvable : ${espace}`);
  const outils = { git: lanceurs.git ?? gitReseau, lanceurs };
  if (action === 'liste') {
    const depots = listerDepots(espace);
    return [`ESPACE ${espace}`, depots.length ? depots.map(ligneDepot).join('\n') : 'Aucun dépôt Git dans cet espace.'].join('\n');
  }
  if (action === 'trouver') return trouver(espace, positionnels.join(' '), outils);
  if (action === 'cloner') return cloner(espace, positionnels[0], options, outils);
  if (action === 'creer') return creer(espace, positionnels[0], options, outils);
  throw new ErreurRing('Action attendue : liste, trouver <référence>, cloner <référence> ou creer <nom>.');
}

/** Un dossier sans dépôt qui en contient : le message qui remplace « Ring n'est pas configuré ». */
export function messageEspace(cwd) {
  if (!horsDepot(cwd) || !cheminsDepots(resolve(cwd)).length) return null;
  return 'Ce dossier contient plusieurs dépôts : choisis-en un avec « ring.mjs depot trouver <nom, URL ou clé Jira> », puis relance la commande avec -C <chemin du dépôt>.';
}

/** Pour le hook : un dépôt de l'espace utilise-t-il Ring ? Lecture du disque seulement. */
export const espaceAvecRing = (cwd) => horsDepot(cwd) && cheminsDepots(resolve(cwd)).some((d) => existsSync(join(d, '.ring', 'config.json')));
