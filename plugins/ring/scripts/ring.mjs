#!/usr/bin/env node
// Ring : partie déterministe de la factory (état, portes, publication).
// Tout l'état vit dans GitHub Issues ; ce script ne garde rien en local.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve as chemin } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, realpathSync } from 'node:fs';

export const LABELS = {
  'ring:projet': ['5319e7', 'Projet Ring : carte des décisions'],
  'ring:decision': ['c5def5', 'Décision à prendre avant la spec'],
  'ring:spec': ['1d76db', 'Spec du projet'],
  'ring:maquette': ['d4c5f9', 'Maquette front-end du projet'],
  'ring:epique': ['0e8a16', 'Épique à réaliser'],
  'ring:ticket': ['bfe5bf', 'Ticket appartenant à une épique'],
  'ring:approuve': ['fbca04', 'Validé par un humain'],
  'ring:a-relire': ['f9d0c4', 'Réalisé, en attente de fusion'],
  'ring:commence': ['ededed', 'Commencé par un robot, que GitHub ne permet pas d\'assigner'],
};

const CHAMPS = 'number,title,state,labels,parent,blockedBy,assignees,body,url';
const LIMITE = 5000;
const ASSOCIATIONS_FIABLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export class ErreurRing extends Error {
  /** `sortie` : résultat partiel, quand une partie seulement a pu être lue. */
  constructor(message, { code = 1, sortie } = {}) {
    super(message);
    this.code = code;
    this.sortie = sortie;
  }
}

/** Exécute gh ; `entree` est envoyée sur stdin (limite de longueur des arguments sous Windows). */
export function ghReel(args, entree) {
  return new Promise((resolve, reject) => {
    const p = spawn('gh', args, { windowsHide: true });
    const out = [];
    const err = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.stdin.on('error', () => {});
    p.on('error', (e) =>
      reject(
        new ErreurRing(
          e.code === 'ENOENT'
            ? "L'outil gh est introuvable. Installe-le (https://cli.github.com), puis rouvre ton terminal ou l'application."
            : e.message,
        ),
      ),
    );
    p.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(out).toString('utf8').trim())
        : reject(new ErreurRing(`gh ${args.slice(0, 3).join(' ')} : ${Buffer.concat(err).toString('utf8').trim()}`)),
    );
    p.stdin.end(entree ?? '');
  });
}

// ---------- Lecture ----------

const ouverte = (i) => i.state === 'OPEN';
const aLabel = (i, nom) => i.labels.some((l) => l.name === nom);
const ref = (i) => `${i.title} (#${i.number})`;
const parNumero = (a, b) => a.number - b.number;
/** Une personne est assignée à l'issue ; un robot ne peut pas l'être et pose le label à la place. */
const commencee = (i) => i.assignees.length > 0 || aLabel(i, 'ring:commence');

/**
 * Lit toutes les issues puis trie par label ici : `gh issue list --label` passe par l'index
 * de recherche de GitHub, en retard de plusieurs secondes, ce qui créerait des doublons.
 */
async function charger(gh) {
  const toutes = JSON.parse((await gh(['issue', 'list', '--state', 'all', '--limit', String(LIMITE), '--json', CHAMPS])) || '[]').sort(parNumero);
  if (toutes.length >= LIMITE) throw new ErreurRing(`Ce dépôt dépasse ${LIMITE} issues, la limite de Ring.`);
  const avec = (label) => toutes.filter((i) => aLabel(i, label));
  const avecCommentaires = (label) =>
    Promise.all(avec(label).filter(ouverte).map(async (i) => ({ ...i, ...JSON.parse(await gh(['issue', 'view', String(i.number), '--json', 'body,comments'])) })));
  const [specs, maquettes] = await Promise.all([avecCommentaires('ring:spec'), avecCommentaires('ring:maquette')]);
  return { projets: avec('ring:projet'), decisions: avec('ring:decision'), specs, maquettes, epiques: avec('ring:epique'), tickets: avec('ring:ticket') };
}

// ---------- Approbations ----------

export function empreinte(corps) {
  return createHash('sha256').update((corps ?? '').replace(/\r\n/g, '\n').trim()).digest('hex');
}

/** 'absente' | 'perimee' (texte modifié depuis l'accord) | 'valide' */
export function approbation(issue) {
  if (!issue || !aLabel(issue, 'ring:approuve')) return 'absente';
  const sceaux = (issue.comments ?? [])
    .filter((c) => ASSOCIATIONS_FIABLES.has(c.authorAssociation))
    .map((c) => /<!-- ring:approbation sha256=([0-9a-f]{64}) -->/.exec(c.body)?.[1])
    .filter(Boolean);
  if (!sceaux.length) return 'absente';
  return sceaux.at(-1) === empreinte(issue.body) ? 'valide' : 'perimee';
}

function raisonNonApprouvee(nom, issue) {
  if (!issue) return `${nom} : elle n'existe pas encore.`;
  return approbation(issue) === 'perimee'
    ? `${nom} : son texte a changé depuis ton accord, il faut la revalider. ${issue.url}`
    : `${nom} : elle attend ta validation. ${issue.url}`;
}

// ---------- État d'un projet ----------

function livrable(liste, projet, nom) {
  const trouves = liste.filter((i) => ouverte(i) && i.parent?.number === projet.number);
  if (trouves.length > 1) {
    throw new ErreurRing(`Plusieurs issues « ${nom} » ouvertes pour ${ref(projet)} : ${trouves.map(ref).join(', ')}. Ferme celles qui sont remplacées.`);
  }
  return trouves[0];
}

const bloqueurs = (i) => i.blockedBy?.nodes ?? [];
const bloqueursOuverts = (i) => bloqueurs(i).filter(ouverte);

export function etatProjet(donnees, projet) {
  const enfants = (liste) => liste.filter((i) => i.parent?.number === projet.number);
  const decisions = enfants(donnees.decisions);
  const spec = livrable(donnees.specs, projet, 'spec');
  const maquette = livrable(donnees.maquettes, projet, 'maquette');
  const epiques = enfants(donnees.epiques);
  let etape;
  if (!ouverte(projet)) etape = 'termine';
  else if (approbation(spec) !== 'valide') etape = 'wayfinder';
  else if (approbation(maquette) !== 'valide') etape = 'maquette';
  else if (!epiques.length) etape = 'tickets';
  else etape = epiques.some(ouverte) ? 'epique' : 'a-cloturer';
  return { projet, decisions, spec, maquette, epiques, etape };
}

/** Choisit le prochain ticket d'une épique. Un ticket « à relire » compte comme fait : il est déjà sur la branche. */
export function prochainTicket(epique, tickets) {
  const siens = tickets.filter((t) => t.parent?.number === epique.number);
  const fait = (t) => !ouverte(t) || aLabel(t, 'ring:a-relire');
  const faits = new Set(siens.filter(fait).map((t) => t.number));
  const restants = siens.filter((t) => !fait(t));
  const libres = restants.filter((t) => bloqueurs(t).every((b) => !ouverte(b) || faits.has(b.number)));
  return {
    total: siens.length,
    faits: faits.size,
    // Un ticket déjà commencé passe d'abord : on reprend avant d'ouvrir un nouveau chantier.
    prochain: libres.find(commencee) ?? libres[0],
    restants,
  };
}

function trouverProjet(donnees, numero) {
  const p = donnees.projets.find((i) => i.number === numero);
  if (!p) throw new ErreurRing(`L'issue #${numero} n'est pas un projet Ring (label ring:projet).`);
  return p;
}

function exigerAmont(etat, etape) {
  if (!ouverte(etat.projet)) throw new ErreurRing(`Le projet ${ref(etat.projet)} est clos.`);
  const manques = [];
  if (approbation(etat.spec) !== 'valide') manques.push(raisonNonApprouvee('Spec', etat.spec));
  if (etape !== 'maquette' && approbation(etat.maquette) !== 'valide') manques.push(raisonNonApprouvee('Maquette', etat.maquette));
  if (manques.length) throw new ErreurRing(`Étape « ${etape} » verrouillée.\n- ${manques.join('\n- ')}`);
}

function exigerEpique(donnees, numero) {
  const epique = donnees.epiques.find((i) => i.number === numero);
  if (!epique) throw new ErreurRing(`L'issue #${numero} n'est pas une épique Ring (label ring:epique).`);
  if (!epique.parent) throw new ErreurRing(`L'épique ${ref(epique)} n'est rattachée à aucun projet.`);
  if (!ouverte(epique)) throw new ErreurRing(`L'épique ${ref(epique)} est déjà close.`);
  exigerAmont(etatProjet(donnees, trouverProjet(donnees, epique.parent.number)), 'epique');
  const attente = bloqueursOuverts(epique);
  if (attente.length) throw new ErreurRing(`L'épique ${ref(epique)} attend la fusion de : ${attente.map(ref).join(', ')}.`);
  return epique;
}

// ---------- Travail interrompu ----------

const OPERATIONS_GIT = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'BISECT_LOG'];

/**
 * Vrai si les modifications non commitées sont celles d'une réalisation interrompue de cette épique.
 * Au moindre doute la réponse est non, et l'agent pose la question. Ne modifie rien.
 */
export function travailInterrompu(epique, cwd) {
  if (!commencee(epique)) return false;
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
  };
  const etat = git('status', '--porcelain=v2', '--branch');
  const reperes = git('rev-parse', ...OPERATIONS_GIT.flatMap((nom) => ['--git-path', nom]));
  if (!etat || !reperes) return false;
  const fichiers = etat.filter((l) => !l.startsWith('# '));
  return (
    etat.includes(`# branch.head ring/epique-${epique.number}`) &&
    fichiers.length > 0 &&
    !fichiers.some((l) => l.startsWith('u ')) && // conflit
    !reperes.some((r) => existsSync(chemin(cwd, r)))
  );
}

// ---------- Découpage ----------

function verifierCles(elements, lieu, erreurs) {
  const cles = new Set();
  for (const e of elements) {
    if (typeof e?.cle !== 'string' || !/^[A-Za-z0-9_-]+$/.test(e.cle)) erreurs.push(`${lieu} : « cle » manquante ou invalide (lettres, chiffres, - et _).`);
    else if (cles.has(e.cle)) erreurs.push(`${lieu} : clé ${e.cle} en double.`);
    else cles.add(e.cle);
    if (typeof e?.titre !== 'string' || !e.titre.trim()) erreurs.push(`${lieu} ${e?.cle ?? '?'} : titre manquant.`);
  }
  for (const e of elements) {
    for (const b of e?.bloque_par ?? []) if (!cles.has(b)) erreurs.push(`${lieu} ${e.cle} : bloqué par « ${b} », qui n'existe pas à ce niveau.`);
  }
}

/** Range les éléments après leurs bloqueurs ; lève une erreur en cas de cycle. */
export function ordonner(elements) {
  const restants = [...elements];
  const places = new Set();
  const ordre = [];
  while (restants.length) {
    const i = restants.findIndex((e) => (e.bloque_par ?? []).every((b) => places.has(b)));
    if (i < 0) throw new ErreurRing(`Dépendances circulaires entre : ${restants.map((e) => e.cle).join(', ')}.`);
    const [e] = restants.splice(i, 1);
    places.add(e.cle);
    ordre.push(e);
  }
  return ordre;
}

export function verifierDecoupage(d) {
  const erreurs = [];
  if (!Number.isInteger(d?.projet)) erreurs.push('« projet » doit être le numéro de l\'issue du projet.');
  const epiques = Array.isArray(d?.epiques) ? d.epiques : [];
  if (!epiques.length) erreurs.push('Aucune épique.');
  verifierCles(epiques, 'Épique', erreurs);
  for (const e of epiques) {
    const lieu = `Épique ${e?.cle}, ticket`;
    if (!e?.objectif?.trim?.()) erreurs.push(`Épique ${e?.cle} : objectif manquant.`);
    const tickets = Array.isArray(e?.tickets) ? e.tickets : [];
    if (!tickets.length) erreurs.push(`Épique ${e?.cle} : aucun ticket.`);
    verifierCles(tickets, lieu, erreurs);
    for (const t of tickets) {
      if (!t?.a_construire?.trim?.()) erreurs.push(`${lieu} ${t?.cle} : « a_construire » manquant.`);
      if (!Array.isArray(t?.criteres) || !t.criteres.length) erreurs.push(`${lieu} ${t?.cle} : au moins un critère d'acceptation est requis.`);
    }
  }
  if (erreurs.length) throw new ErreurRing(`Découpage invalide :\n- ${erreurs.join('\n- ')}`);
  return {
    projet: d.projet,
    epiques: ordonner(epiques).map((e) => ({ ...e, tickets: ordonner(e.tickets) })),
  };
}

function decrireDecoupage(d) {
  const suite = (x) => (x.bloque_par?.length ? `  [après ${x.bloque_par.join(', ')}]` : '');
  return d.epiques
    .flatMap((e) => [`${e.cle}. ${e.titre}${suite(e)}`, ...e.tickets.map((t) => `   ${t.cle}. ${t.titre}${suite(t)} (${t.criteres.length} critère(s))`)])
    .join('\n');
}

const marque = (cle) => `<!-- ring:cle=${cle} -->`;
const corpsEpique = (e) => `## Objectif\n\n${e.objectif.trim()}\n\n${marque(e.cle)}\n`;
const corpsTicket = (e, t) =>
  [
    `## À construire\n\n${t.a_construire.trim()}`,
    t.ecrans?.length ? `## Écrans de la maquette\n\n${t.ecrans.map((x) => `- ${x}`).join('\n')}` : '',
    `## Critères d'acceptation\n\n${t.criteres.map((c) => `- [ ] ${c}`).join('\n')}`,
    marque(`${e.cle}/${t.cle}`),
  ]
    .filter(Boolean)
    .join('\n\n') + '\n';

// ---------- Commandes ----------

function entier(valeur, nom) {
  const n = Number(String(valeur ?? '').replace(/^#/, ''));
  if (!Number.isInteger(n) || n < 1) throw new ErreurRing(`${nom} attendu (exemple : 12).`);
  return n;
}

async function lireJson(fichier, objet) {
  if (!fichier) throw new ErreurRing(`Chemin du fichier ${objet} attendu.`);
  let texte;
  try {
    texte = await readFile(fichier, 'utf8');
  } catch {
    throw new ErreurRing(`Fichier introuvable : ${fichier}`);
  }
  try {
    return JSON.parse(texte.replace(/^﻿/, ''));
  } catch (e) {
    if (e instanceof SyntaxError) throw new ErreurRing(`JSON illisible dans ${fichier} : ${e.message}`);
    throw e;
  }
}

const lireDecoupage = async (fichier) => verifierDecoupage(await lireJson(fichier, 'de découpage'));

const PROCHAINE = {
  wayfinder: (n) => `/ring:wayfinder ${n}`,
  maquette: (n) => `/ring:maquette ${n}`,
  tickets: (n) => `/ring:tickets ${n}`,
};

/** Situation d'une épique : 'terminee' | 'bloquee' | 'a-relire' | 'en-cours' | 'prete' */
function situationEpique(epique, avancement) {
  if (!ouverte(epique)) return 'terminee';
  if (bloqueursOuverts(epique).length) return 'bloquee';
  if (avancement.total && avancement.faits === avancement.total) return 'a-relire';
  return commencee(epique) ? 'en-cours' : 'prete';
}

function prochaineAction({ projet, epiques, etape }, donnees) {
  if (etape === 'epique') {
    const commandes = epiques
      .filter((e) => ['en-cours', 'prete'].includes(situationEpique(e, prochainTicket(e, donnees.tickets))))
      .map((e) => `/ring:epique ${e.number}`);
    return commandes.length
      ? { type: 'lancer', commandes, texte: commandes.join(' ou ') }
      : { type: 'fusionner', commandes, texte: 'relire et fusionner les pull requests en attente' };
  }
  if (etape === 'a-cloturer') return { type: 'cloturer', commandes: [], texte: 'toutes les épiques sont terminées : vérifier le résultat, puis clore le projet' };
  if (etape === 'termine') return { type: 'aucune', commandes: [], texte: 'aucune, le projet est clos' };
  const commande = PROCHAINE[etape](projet.number);
  return { type: 'lancer', commandes: [commande], texte: commande };
}

function rapport(etat, donnees) {
  const { projet, decisions, spec, maquette, epiques, etape } = etat;
  const l = [`# ${ref(projet)}`, projet.url];
  const libelle = { valide: 'approuvée', perimee: 'modifiée depuis ton accord, à revalider', absente: 'en attente de validation' };
  const prises = decisions.filter((d) => !ouverte(d)).length;
  l.push(`Décisions : ${prises}/${decisions.length} prises`);
  if (etape === 'wayfinder') {
    for (const d of decisions.filter(ouverte)) {
      const b = bloqueursOuverts(d);
      l.push(`  - ${ref(d)}${b.length ? ` : attend ${b.map(ref).join(', ')}` : ' : prête'}`);
    }
  }
  l.push(`Spec : ${spec ? `${libelle[approbation(spec)]} (#${spec.number})` : 'à écrire'}`);
  l.push(`Maquette : ${maquette ? `${libelle[approbation(maquette)]} (#${maquette.number})` : 'à faire'}`);
  l.push(`Épiques : ${epiques.length ? `${epiques.filter((e) => !ouverte(e)).length}/${epiques.length} terminées` : 'pas encore découpées'}`);
  for (const e of epiques) {
    const s = prochainTicket(e, donnees.tickets);
    const situation = {
      terminee: () => 'terminée',
      bloquee: () => `attend ${bloqueursOuverts(e).map(ref).join(', ')}`,
      'a-relire': () => 'à relire et fusionner',
      'en-cours': () => `en cours (${e.assignees.map((a) => a.login).join(', ') || 'robot'})`,
      prete: () => 'prête',
    }[situationEpique(e, s)]();
    l.push(`  - ${ref(e)} : ${s.faits}/${s.total} tickets, ${situation}`);
  }
  l.push(`Prochaine action : ${prochaineAction(etat, donnees).texte}`);
  return l.join('\n');
}

// Format décrit dans references/donnees.md : tout changement incompatible augmente ce numéro.
const VERSION_ETAT = 1;

/** Le même état que `rapport`, pour un programme. */
function etatEnDonnees(etat, donnees) {
  const { projet, decisions, spec, maquette, epiques, etape } = etat;
  const lien = (i) => ({ numero: i.number, titre: i.title, url: i.url });
  const suivi = (i) => ({
    bloqueurs: bloqueurs(i).map((b) => ({ ...lien(b), ouvert: ouverte(b) })),
    assignes: i.assignees.map((a) => a.login),
    commence: commencee(i),
  });
  const livre = (i) => ({ approbation: i ? { absente: 'en-attente', perimee: 'modifiee', valide: 'valide' }[approbation(i)] : 'absente', issue: i ? lien(i) : null });
  return {
    ...lien(projet),
    etape,
    decisions: decisions.map((d) => ({ ...lien(d), etat: ouverte(d) ? 'ouverte' : 'prise', ...suivi(d) })),
    spec: livre(spec),
    maquette: livre(maquette),
    epiques: epiques.map((e) => {
      const s = prochainTicket(e, donnees.tickets);
      return { ...lien(e), situation: situationEpique(e, s), ...suivi(e), tickets: { total: s.total, faits: s.faits } };
    }),
    prochaineAction: prochaineAction(etat, donnees),
  };
}

/** Un projet illisible ne cache pas les autres : il est listé à part et le code de sortie vaut 2. */
function statutEnDonnees(donnees, projets, unSeul) {
  const resultat = { version: VERSION_ETAT, projets: [], illisibles: [] };
  for (const p of projets) {
    try {
      resultat.projets.push(etatEnDonnees(etatProjet(donnees, p), donnees));
    } catch (e) {
      if (unSeul || !(e instanceof ErreurRing)) throw e;
      resultat.illisibles.push({ numero: p.number, titre: p.title, url: p.url, erreur: e.message });
    }
  }
  const sortie = JSON.stringify(resultat, null, 2);
  if (resultat.illisibles.length) throw new ErreurRing(resultat.illisibles.map((i) => i.erreur).join('\n'), { code: 2, sortie });
  return sortie;
}

// ---------- Constats de relecture ----------

const VERSION_CONSTATS = 1;
const GRAVITES = { bloquant: 'Bloquant', important: 'Important', mineur: 'Mineur' };
const ETATS_CONSTAT = { ouvert: 'encore ouvert', corrige: 'corrigé' };
const BLOC_DEBUT = '<!-- ring:constats:debut -->';
const BLOC_FIN = '<!-- ring:constats:fin -->';

export function verifierConstats(d) {
  if (!Array.isArray(d?.constats)) throw new ErreurRing('Constats invalides : « constats » doit être une liste, vide si la relecture n\'a rien trouvé.');
  const erreurs = [];
  const constats = d.constats.map((c, i) => {
    const lieu = `Constat ${i + 1}`;
    const { gravite, fichier = null, ligne = null, scenario, etat } = c ?? {};
    if (!Object.hasOwn(GRAVITES, gravite ?? '')) erreurs.push(`${lieu} : « gravite » attendue parmi ${Object.keys(GRAVITES).join(', ')}.`);
    if (!Object.hasOwn(ETATS_CONSTAT, etat ?? '')) erreurs.push(`${lieu} : « etat » attendu parmi ${Object.keys(ETATS_CONSTAT).join(', ')}.`);
    if (typeof scenario !== 'string' || !scenario.trim()) erreurs.push(`${lieu} : « scenario » manquant.`);
    if (fichier !== null && (typeof fichier !== 'string' || !/^(?=.*\S)[^\r\n`<>]+$/.test(fichier))) erreurs.push(`${lieu} : « fichier » doit être un chemin, ou null si rien ne s'y rapporte.`);
    if (ligne !== null && (!Number.isInteger(ligne) || ligne < 1 || fichier === null)) erreurs.push(`${lieu} : « ligne » doit être un entier positif et accompagner un fichier, ou valoir null.`);
    return { gravite, fichier, ligne, scenario, etat };
  });
  if (erreurs.length) throw new ErreurRing(`Constats invalides :\n- ${erreurs.join('\n- ')}`);
  const rang = Object.keys(GRAVITES);
  return constats.sort((a, b) => rang.indexOf(a.gravite) - rang.indexOf(b.gravite));
}

/** Texte libre affiché tel quel : ni mise en forme, ni mention, ni lien qui fermerait une issue à la fusion. */
const texteBrut = (t) =>
  t
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/[\\`*_[\]~|]/g, '\\$&')
    .replace(/@|#|:(?=\/\/)|\bGH(?=-\d)/gi, '$&<!-- -->');

/** Bloc publié dans la description de la pull request : une partie lisible, puis les mêmes constats en JSON. */
export function blocConstats(constats, commit) {
  const ouverts = constats.filter((c) => c.etat === 'ouvert').length;
  const lignes = constats.map((c) => {
    const lieu = c.fichier === null ? '' : ` \`${c.fichier}${c.ligne === null ? '' : `:${c.ligne}`}\``;
    return `- **${GRAVITES[c.gravite]}, ${ETATS_CONSTAT[c.etat]}**${lieu} : ${texteBrut(c.scenario)}`;
  });
  // Ces caractères sont codés pour que le texte ne puisse ni fermer le commentaire ni citer une issue.
  const json = JSON.stringify({ version: VERSION_CONSTATS, commit, constats }).replace(/[<>@#]/g, (x) => `\\u00${x.charCodeAt(0).toString(16)}`);
  return [
    BLOC_DEBUT,
    '## Constats de la relecture',
    '',
    constats.length ? `${constats.length} constat(s), dont ${ouverts} encore ouvert(s).\n\n${lignes.join('\n')}` : 'Relecture faite : aucun constat.',
    '',
    `Commit ${commit}.`,
    '',
    `<!-- ring:constats ${json} -->`,
    BLOC_FIN,
  ].join('\n');
}

/** Remplace le bloc existant, ou l'ajoute à la fin. Le reste de la description n'est pas touché. */
export function poserConstats(corps, bloc) {
  const debuts = corps.split(BLOC_DEBUT).length - 1;
  if (!debuts && !corps.includes(BLOC_FIN)) return `${corps.trimEnd()}\n\n${bloc}\n`.trimStart();
  const debut = corps.indexOf(BLOC_DEBUT);
  const fin = corps.indexOf(BLOC_FIN);
  if (debuts !== 1 || corps.split(BLOC_FIN).length !== 2 || fin < debut) {
    throw new ErreurRing('Le bloc des constats est abîmé dans la description de la pull request. Supprime ce qu\'il en reste (marques ring:constats), puis relance.');
  }
  return corps.slice(0, debut) + bloc + corps.slice(fin + BLOC_FIN.length);
}

// ---------- Identité et lancement ----------

/** Un jeton d'application GitHub ne donne pas accès à `gh api user`, mais répond à `viewer`. */
async function identite(gh) {
  const login = await gh(['api', 'graphql', '-f', 'query={viewer{login}}', '--jq', '.data.viewer.login']);
  if (!login) throw new ErreurRing('Identité GitHub introuvable : vérifie la connexion avec « gh auth status ».');
  return { login, robot: login.endsWith('[bot]') };
}

async function creerLabels(gh, noms) {
  const existants = new Set(JSON.parse((await gh(['label', 'list', '--limit', '1000', '--json', 'name'])) || '[]').map((x) => x.name));
  const manquants = noms.filter((nom) => !existants.has(nom));
  for (const nom of manquants) await gh(['label', 'create', nom, '--color', LABELS[nom][0], '--description', LABELS[nom][1]]);
  return manquants.length;
}

/** Seule l'application pose cette variable, dans l'environnement de l'agent qu'elle lance. */
function lanceParApplication(env) {
  const valeur = env.RING_LANCEMENT;
  if (!valeur) return false;
  if (valeur !== 'application') throw new ErreurRing(`RING_LANCEMENT vaut « ${valeur} » : seule la valeur « application » est reconnue.`);
  return true;
}

export const commandes = {
  async init(gh) {
    await gh(['auth', 'status']);
    const depot = JSON.parse(await gh(['repo', 'view', '--json', 'nameWithOwner,hasIssuesEnabled,isEmpty,viewerPermission']));
    if (!depot.hasIssuesEnabled) throw new ErreurRing(`Les issues sont désactivées sur ${depot.nameWithOwner}. Active-les dans les réglages du dépôt.`);
    if (depot.isEmpty) throw new ErreurRing(`${depot.nameWithOwner} n'a aucun commit. Pousse un premier commit avant de continuer.`);
    // GitHub ne renseigne pas ce droit pour une application : ses permissions sont vérifiées à la première écriture.
    if (depot.viewerPermission && !['ADMIN', 'MAINTAIN', 'WRITE'].includes(depot.viewerPermission)) throw new ErreurRing(`Ton compte n'a pas le droit d'écriture sur ${depot.nameWithOwner}.`);
    const crees = await creerLabels(gh, Object.keys(LABELS));
    await mkdir('.ring', { recursive: true });
    await writeFile('.ring/.gitignore', '*\n'); // brouillons locaux, jamais versionnés
    return `${depot.nameWithOwner} est prêt (${crees} label(s) créé(s)).`;
  },

  async statut(gh, args) {
    const json = args.includes('--json');
    const [numero] = args.filter((a) => a !== '--json');
    const donnees = await charger(gh);
    const projets = numero ? [trouverProjet(donnees, entier(numero, 'Numéro de projet'))] : donnees.projets.filter(ouverte);
    if (json) return statutEnDonnees(donnees, projets, Boolean(numero));
    if (!projets.length) return 'Aucun projet Ring ouvert dans ce dépôt.\nProchaine action : /ring:wayfinder suivi de ton idée';
    return projets.map((p) => rapport(etatProjet(donnees, p), donnees)).join('\n\n');
  },

  async garde(gh, [etape, numero], env, cwd) {
    if (!['maquette', 'tickets', 'epique'].includes(etape)) throw new ErreurRing('Étape attendue : maquette, tickets ou epique.');
    const donnees = await charger(gh);
    const n = entier(numero, 'Numéro');
    if (etape === 'epique') {
      const application = lanceParApplication(env);
      const epique = exigerEpique(donnees, n);
      const lignes = [`Étape ouverte : ${ref(epique)}`];
      if (application) {
        lignes.push("LANCEMENT_APPLICATION : ni feu vert ni confirmation de reprise. Toutes les autres questions et validations restent à l'humain.");
        if (travailInterrompu(epique, cwd)) lignes.push('TRAVAIL_INTERROMPU : les modifications non commitées viennent de cette épique. Garde-les, examine-les et continue sans demander.');
      }
      return lignes.join('\n');
    }
    const etat = etatProjet(donnees, trouverProjet(donnees, n));
    exigerAmont(etat, etape);
    return `Étape ouverte : ${etape} pour ${ref(etat.projet)}`;
  },

  async approuver(gh, [numero]) {
    const donnees = await charger(gh);
    const n = entier(numero, 'Numéro de spec ou de maquette');
    const issue = [...donnees.specs, ...donnees.maquettes].find((i) => i.number === n);
    if (!issue || !ouverte(issue)) throw new ErreurRing(`#${n} n'est pas une spec ou une maquette ouverte.`);
    if (!issue.parent) throw new ErreurRing(`${ref(issue)} n'est rattachée à aucun projet.`);
    if (approbation(issue) === 'valide') return `${ref(issue)} est déjà approuvée.`;
    const etat = etatProjet(donnees, trouverProjet(donnees, issue.parent.number));
    if (aLabel(issue, 'ring:maquette')) exigerAmont(etat, 'maquette');
    else {
      const restantes = etat.decisions.filter(ouverte);
      if (restantes.length) throw new ErreurRing(`Décisions encore ouvertes : ${restantes.map(ref).join(', ')}.`);
    }
    await gh(['issue', 'comment', String(n), '--body-file', '-'], `Approuvé par un humain via Ring.\n\n<!-- ring:approbation sha256=${empreinte(issue.body)} -->\n`);
    await gh(['issue', 'edit', String(n), '--add-label', 'ring:approuve']);
    return `${ref(issue)} est approuvée.`;
  },

  async verifier(_gh, [fichier]) {
    return decrireDecoupage(await lireDecoupage(fichier));
  },

  async publier(gh, [fichier]) {
    const decoupage = await lireDecoupage(fichier);
    const donnees = await charger(gh);
    const etat = etatProjet(donnees, trouverProjet(donnees, decoupage.projet));
    exigerAmont(etat, 'tickets');

    const cleDe = (i) => /<!-- ring:cle=(\S+) -->/.exec(i.body)?.[1];
    const numerosEpiques = new Set(etat.epiques.map((e) => e.number));
    const dejaLa = new Map([...etat.epiques, ...donnees.tickets.filter((t) => numerosEpiques.has(t.parent?.number))].map((i) => [cleDe(i), i]));
    const bilan = { crees: 0, repris: 0 };

    const poser = async ({ cle, titre, label, parent, bloque, corps }) => {
      const existante = dejaLa.get(cle);
      if (existante) {
        // Reprise après une coupure : on réutilise, sauf si la clé désigne autre chose.
        if (existante.title !== titre) throw new ErreurRing(`La clé ${cle} est déjà prise par ${ref(existante)}. Choisis une autre clé pour « ${titre} ».`);
        bilan.repris++;
        return existante.number;
      }
      const args = ['issue', 'create', '--title', titre, '--label', label, '--parent', String(parent), '--body-file', '-'];
      if (bloque.length) args.push('--blocked-by', bloque.join(','));
      const url = await gh(args, corps);
      const n = Number(/\/issues\/(\d+)\s*$/.exec(url)?.[1]);
      if (!n) throw new ErreurRing(`Réponse inattendue de gh à la création de « ${titre} » : ${url}`);
      bilan.crees++;
      return n;
    };

    const numeros = new Map();
    for (const e of decoupage.epiques) {
      const n = await poser({ cle: e.cle, titre: e.titre, label: 'ring:epique', parent: decoupage.projet, bloque: (e.bloque_par ?? []).map((b) => numeros.get(b)), corps: corpsEpique(e) });
      numeros.set(e.cle, n);
      for (const t of e.tickets) {
        const cle = `${e.cle}/${t.cle}`;
        numeros.set(cle, await poser({ cle, titre: t.titre, label: 'ring:ticket', parent: n, bloque: (t.bloque_par ?? []).map((b) => numeros.get(`${e.cle}/${b}`)), corps: corpsTicket(e, t) }));
      }
    }
    return `Découpage publié : ${bilan.crees} issue(s) créée(s), ${bilan.repris} déjà présente(s).`;
  },

  async prendre(gh, [numero]) {
    const n = entier(numero, "Numéro d'issue");
    const issue = JSON.parse(await gh(['issue', 'view', String(n), '--json', 'number,title,state,labels']));
    if (!['ring:decision', 'ring:epique', 'ring:ticket'].some((l) => aLabel(issue, l))) throw new ErreurRing(`${ref(issue)} n'est ni une décision, ni une épique, ni un ticket Ring.`);
    if (!ouverte(issue)) throw new ErreurRing(`${ref(issue)} est déjà close.`);
    const { login, robot } = await identite(gh);
    if (!robot) {
      await gh(['issue', 'edit', String(n), '--add-assignee', '@me']);
      return `${ref(issue)} est assignée à ${login}.`;
    }
    await creerLabels(gh, ['ring:commence']);
    await gh(['issue', 'edit', String(n), '--add-label', 'ring:commence']);
    return `${ref(issue)} est commencée par ${login} (label ring:commence).`;
  },

  async constats(gh, [numero, fichier]) {
    const n = entier(numero, 'Numéro de pull request');
    const constats = verifierConstats(await lireJson(fichier, 'des constats'));
    const pr = JSON.parse(await gh(['pr', 'view', String(n), '--json', 'body,headRefOid,state,url']));
    if (pr.state !== 'OPEN') throw new ErreurRing(`Cette pull request n'est plus ouverte : ${pr.url}`);
    const corps = poserConstats(pr.body ?? '', blocConstats(constats, pr.headRefOid));
    await gh(['api', '--method', 'PATCH', `repos/{owner}/{repo}/pulls/${n}`, '-F', 'body=@-', '--silent'], corps);
    return `Constats publiés : ${constats.length}, dont ${constats.filter((c) => c.etat === 'ouvert').length} encore ouvert(s). ${pr.url}`;
  },

  async suivant(gh, [numero]) {
    const donnees = await charger(gh);
    const epique = exigerEpique(donnees, entier(numero, "Numéro d'épique"));
    const s = prochainTicket(epique, donnees.tickets);
    if (!s.total) throw new ErreurRing(`L'épique ${ref(epique)} n'a aucun ticket.`);
    if (!s.restants.length) return `EPIQUE_COMPLETE ${s.faits}/${s.total}`;
    if (!s.prochain) throw new ErreurRing(`Tickets bloqués : ${s.restants.map((t) => `${ref(t)} attend ${bloqueursOuverts(t).map(ref).join(', ')}`).join(' ; ')}`);
    return `TICKET ${s.prochain.number} ${commencee(s.prochain) ? 'REPRISE' : 'NOUVEAU'} ${s.faits}/${s.total}\n${s.prochain.title}\n${s.prochain.url}`;
  },
};

const AIDE = `Usage : ring.mjs <commande>
  init                      prépare le dépôt (labels)
  statut [projet] [--json]  avancement et prochaine action (en données avec --json)
  garde <étape> <numéro>    vérifie qu'une étape est ouverte (maquette, tickets, epique)
  approuver <issue>         enregistre l'accord humain sur une spec ou une maquette
  verifier <fichier.json>   contrôle un découpage sans rien publier
  publier <fichier.json>    crée les épiques et les tickets
  suivant <épique>          prochain ticket à réaliser
  prendre <issue>           marque une décision, une épique ou un ticket comme commencé
  constats <pr> <f.json>    publie les constats de la relecture sur la pull request`;

export async function executer(argv, gh = ghReel, env = process.env, cwd = process.cwd()) {
  const [nom, ...args] = argv;
  if (!Object.hasOwn(commandes, nom ?? '')) throw new ErreurRing(AIDE);
  return commandes[nom](gh, args, env, cwd);
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (direct) {
  executer(process.argv.slice(2)).then(
    (texte) => console.log(texte),
    (e) => {
      if (e.sortie) console.log(e.sortie);
      console.error(e instanceof ErreurRing ? e.message : e);
      process.exitCode = e.code === 2 ? 2 : 1;
    },
  );
}
