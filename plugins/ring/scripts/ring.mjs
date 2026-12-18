#!/usr/bin/env node
// Ring : partie déterministe de la factory (état, portes, publication, fusion).
// Tout l'état vit dans l'outil de suivi de l'équipe (GitHub, GitLab ou Jira) ;
// ce script ne garde en local que la configuration du dépôt, dans .ring/config.json, et le journal des phases en cours.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve as chemin } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ErreurRing } from './forges/commun.mjs';
import { commandeDepot, messageEspace } from './espace.mjs';
import { PHASES, aPublier, bilan, derniereMarque, lireBilan, lireJournal, noter, rapportMesure, texteBilan } from './mesure.mjs';
import { TYPES_JIRA } from './forges/atlassian.mjs';
import { forgeGithub } from './forges/github.mjs';
import { FORGES, SANS_CONFIG, creerForge, detecterForge, dossierRing, ecrireConfig, lireConfig } from './forges/index.mjs';

export { ErreurRing } from './forges/commun.mjs';
export { etatVerifications } from './forges/github.mjs';

export const LABELS = {
  'ring:projet': ['5319e7', 'Projet Ring : carte des décisions'],
  'ring:decision': ['c5def5', 'Décision à prendre avant la spec'],
  'ring:spec': ['1d76db', 'Spec du projet'],
  'ring:maquette': ['d4c5f9', 'Maquette front-end du projet'],
  'ring:epique': ['0e8a16', 'Épique à réaliser'],
  'ring:ticket': ['bfe5bf', 'Ticket appartenant à une épique'],
  'ring:correction': ['d93f0b', 'Correction courte, sans spec ni maquette'],
  'ring:approuve': ['fbca04', 'Validé par un humain'],
  'ring:a-relire': ['f9d0c4', 'Réalisé, en attente de fusion'],
  'ring:commence': ['ededed', 'Commencé par un robot, que la forge ne permet pas d\'assigner'],
  'ring:critique': ['b60205', 'Pull request critique : sa fusion revient à un humain'],
  'ring:fusion-auto': ['0e8a16', 'Pull request fusionnée automatiquement par Ring'],
};

/** Identifiant tel que la forge l'affiche (#12, PROJ-12). Fixé par executer() selon la forge. */
let affiche = (n) => `#${n}`;
/** Identifiant à taper dans une commande : 12 ou PROJ-12. */
const idTexte = (n) => affiche(n).replace(/^#/, '');
const brancheEpique = (n) => `ring/epique-${idTexte(n)}`;
const brancheCorrection = (n) => `ring/correction-${idTexte(n)}`;
/** Branche livrée par Ring : celle d'une épique ou celle d'une correction. */
const BRANCHE_RING = /^ring\/(epique|correction)-([A-Za-z0-9_-]+)$/;

// ---------- Lecture ----------

const ouverte = (i) => i.state === 'OPEN';
const aLabel = (i, nom) => i.labels.some((l) => l.name === nom);
const ref = (i) => `${i.title} (${affiche(i.number)})`;
const parNumero = (a, b) => a.number - b.number;
/** Une personne est assignée à l'issue ; un robot ne peut pas l'être et pose le label à la place. */
const commencee = (i) => i.assignees.length > 0 || aLabel(i, 'ring:commence');

/** Lit toutes les issues Ring, puis les trie par label ici. Les commentaires ne sont lus que là où ils servent : les approbations. */
async function charger(forge) {
  const toutes = (await forge.issues()).sort(parNumero);
  const avec = (label) => toutes.filter((i) => aLabel(i, label));
  const avecCommentaires = (label) => Promise.all(avec(label).filter(ouverte).map(async (i) => ({ ...i, comments: await forge.commentaires(i.number) })));
  const [specs, maquettes] = await Promise.all([avecCommentaires('ring:spec'), avecCommentaires('ring:maquette')]);
  return { projets: avec('ring:projet'), decisions: avec('ring:decision'), specs, maquettes, epiques: avec('ring:epique'), tickets: avec('ring:ticket'), corrections: avec('ring:correction') };
}

// ---------- Approbations ----------

export function empreinte(corps) {
  return createHash('sha256').update((corps ?? '').replace(/\r\n/g, '\n').trim()).digest('hex');
}

/** 'absente' | 'perimee' (texte modifié depuis l'accord) | 'valide' */
export function approbation(issue) {
  if (!issue || !aLabel(issue, 'ring:approuve')) return 'absente';
  const sceaux = (issue.comments ?? [])
    .filter((c) => c.fiable)
    .map((c) => /ring:approbation sha256=([0-9a-f]{64})/.exec(c.corps)?.[1])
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
  if (!p) throw new ErreurRing(`${affiche(numero)} n'est pas un projet Ring (label ring:projet).`);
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
  if (!epique) throw new ErreurRing(`${affiche(numero)} n'est pas une épique Ring (label ring:epique).`);
  if (!epique.parent) throw new ErreurRing(`L'épique ${ref(epique)} n'est rattachée à aucun projet.`);
  if (!ouverte(epique)) throw new ErreurRing(`L'épique ${ref(epique)} est déjà close.`);
  exigerAmont(etatProjet(donnees, trouverProjet(donnees, epique.parent.number)), 'epique');
  const attente = bloqueursOuverts(epique);
  if (attente.length) throw new ErreurRing(`L'épique ${ref(epique)} attend la fusion de : ${attente.map(ref).join(', ')}.`);
  return epique;
}

function exigerCorrection(donnees, numero) {
  const correction = donnees.corrections.find((i) => i.number === numero);
  if (!correction) throw new ErreurRing(`${affiche(numero)} n'est pas une correction Ring (label ring:correction). Pour reprendre une issue existante : ring.mjs adopter ${idTexte(numero)}.`);
  if (!ouverte(correction)) throw new ErreurRing(`La correction ${ref(correction)} est déjà close.`);
  return correction;
}

// ---------- Travail interrompu ----------

const OPERATIONS_GIT = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'BISECT_LOG'];

/**
 * Vrai si les modifications non commitées sont celles d'une réalisation interrompue de cette épique (ou de cette correction, avec sa branche).
 * Au moindre doute la réponse est non, et l'agent pose la question. Ne modifie rien.
 */
export function travailInterrompu(issue, cwd, branche = brancheEpique(issue.number)) {
  if (!commencee(issue)) return false;
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
  };
  const etat = git('status', '--porcelain=v2', '--branch');
  const reperes = git('rev-parse', ...OPERATIONS_GIT.flatMap((nom) => ['--git-path', nom]));
  if (!etat || !reperes) return false;
  const fichiers = etat.filter((l) => !l.startsWith('# '));
  return (
    etat.includes(`# branch.head ${branche}`) &&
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

const corpsEpique = (e) => `## Objectif\n\n${e.objectif.trim()}`;
const corpsTicket = (e, t) =>
  [
    `## À construire\n\n${t.a_construire.trim()}`,
    t.ecrans?.length ? `## Écrans de la maquette\n\n${t.ecrans.map((x) => `- ${x}`).join('\n')}` : '',
    `## Critères d'acceptation\n\n${t.criteres.map((c) => `- [ ] ${c}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');

// ---------- Commandes ----------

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
  wayfinder: (n) => `/ring:wayfinder ${idTexte(n)}`,
  maquette: (n) => `/ring:maquette ${idTexte(n)}`,
  tickets: (n) => `/ring:tickets ${idTexte(n)}`,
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
      .map((e) => `/ring:epique ${idTexte(e.number)}`);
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
/** Situation d'une correction ouverte : 'a-relire' (sa pull request attend) | 'en-cours' | 'prete' */
const situationCorrection = (c) => (aLabel(c, 'ring:a-relire') ? 'a-relire' : commencee(c) ? 'en-cours' : 'prete');

function rapportCorrections(corrections) {
  const libelle = { 'a-relire': 'pull request à relire et fusionner', 'en-cours': 'en cours', prete: 'prête' };
  return ['# Corrections', ...corrections.map((c) => `  - ${ref(c)} : ${libelle[situationCorrection(c)]}, /ring:correction ${idTexte(c.number)}`)].join('\n');
}

const VERSION_ETAT = 1;

/** Le même état que `rapport`, pour un programme. */
function etatEnDonnees(etat, donnees) {
  const { projet, decisions, spec, maquette, epiques, etape } = etat;
  const lien = (i) => ({ numero: i.number, id: affiche(i.number), titre: i.title, url: i.url });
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
  if (!unSeul) {
    resultat.corrections = donnees.corrections.filter(ouverte).map((c) => ({
      numero: c.number, id: affiche(c.number), titre: c.title, url: c.url,
      situation: situationCorrection(c), assignes: c.assignees.map((a) => a.login), commence: commencee(c),
    }));
  }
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

/** Les constats publiés dans une description, ou null s'ils sont absents ou illisibles (résultat inconnu). */
export function constatsPublies(corps) {
  const m = /^<!-- ring:constats (\{.*\}) -->$/m.exec(corps ?? '');
  if (!m) return null;
  try {
    const d = JSON.parse(m[1]);
    return Array.isArray(d?.constats) && typeof d.commit === 'string' ? d : null;
  } catch {
    return null;
  }
}

// ---------- Criticité d'une pull request ----------

/** Au-delà de ces seuils, ou au moindre changement de base de données, de sécurité ou de dépendances, un humain fusionne. */
export const SEUILS = { fichiers: 20, lignes: 300 };
/** Plus bas pour une correction : aucun humain n'a approuvé de spec avant elle. */
export const SEUILS_CORRECTION = { fichiers: 5, lignes: 100 };

const DEPENDANCES =
  /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pom\.xml|(build|settings)\.gradle(\.kts)?|gradle\.lockfile|requirements[^/]*\.txt|Pipfile(\.lock)?|poetry\.lock|pyproject\.toml|uv\.lock|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|composer\.(json|lock)|[^/]+\.csproj|packages\.lock\.json)$/i;
/** Fichiers dont le texte n'est pas du code : leur contenu n'est pas analysé, seulement leur chemin. */
const SANS_CODE = /\.(md|mdx|markdown|txt|rst|adoc|svg|png|jpe?g|gif|webp|ico|pdf|lock)$/i;

const REGLES = [
  {
    nom: 'Base de données',
    chemins: [
      /(^|\/)(migrations?|migrate|db|database|liquibase|flyway|alembic|prisma|drizzle|seeds?)\//i,
      /\.(sql|prisma)$/i,
      /(^|\/)(knexfile|ormconfig|drizzle\.config|typeorm\.config|schema)\.[cm]?[jt]s$/i,
      /(^|\/)schema\.rb$/i,
    ],
    contenus: [
      /\b(create|alter|drop|truncate|rename)\s+(table|index|schema|database|view|sequence|column|type)\b/i,
      /@(Entity|Table|Column|JoinColumn|ManyToOne|OneToMany|ManyToMany|OneToOne)\b/,
      /\b(createTable|dropTable|alterTable|addColumn|dropColumn|renameColumn|createIndex)\s*\(/,
    ],
  },
  {
    nom: 'Sécurité',
    chemins: [
      /(^|[/._-])(auth|authn|authz|authentication|authorization|authentification|autorisation|security|securite|permissions?|acl|rbac|crypto|oauth2?|oidc|saml|sso|jwt|sessions?|passwords?|secrets?|credentials?|csrf|cors|csp|login|logout|signin|signup)([/._-]|$)/i,
      // Noms en PascalCase ou camelCase : SecurityConfig.java, authGuard.ts…
      /(^|\/)(Security|Securite|Auth|auth|Authentication|Authorization|Permission|Session|Password|Secret|Credential|Crypto|Jwt|OAuth|Login|login)[A-Z]\w*\.\w+$/,
      /(^|\/)\.env(\.|$)/i,
      /(^|\/)\.github\/workflows\//i,
      /(^|\/)(\.gitlab-ci\.ya?ml|bitbucket-pipelines\.ya?ml|Jenkinsfile|azure-pipelines\.ya?ml)$/i,
    ],
    contenus: [
      /(authenticat|authoriz|passw(or)?d|secret|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|bcrypt|argon2|scrypt|pbkdf2|jwt|oauth|csrf|permitAll|hasRole|hasAuthority)/i,
      /@(PreAuthorize|PostAuthorize|Secured|RolesAllowed)\b/,
      /BEGIN [A-Z ]*PRIVATE KEY/,
      /dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(|\bnew Function\s*\(|child_process/,
    ],
  },
  { nom: 'Dépendances (sécurité de la chaîne logicielle)', chemins: [DEPENDANCES], contenus: [] },
];

/** Lignes ajoutées ou retirées, par fichier, d'un diff unifié. */
function lignesDuDiff(diff) {
  const parFichier = new Map();
  let courant = null;
  for (const l of diff.split(/\r?\n/)) {
    const entete = /^diff --git a\/.+? b\/(.+)$/.exec(l);
    if (entete) {
      courant = entete[1];
      parFichier.set(courant, []);
    } else if (courant && /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)) parFichier.get(courant).push(l.slice(1));
  }
  return parFichier;
}

/**
 * Décide si une pull request est critique. `diff` vaut null s'il n'a pas pu être lu :
 * on ne peut alors rien écarter, et la pull request est critique.
 */
export function criticite({ changedFiles = 0, additions = 0, deletions = 0, files = [] }, diff, seuils = SEUILS) {
  const raisons = [];
  const lignes = additions + deletions;
  if (changedFiles > seuils.fichiers) raisons.push(`${changedFiles} fichiers modifiés (plus de ${seuils.fichiers})`);
  if (lignes > seuils.lignes) raisons.push(`${lignes} lignes modifiées (plus de ${seuils.lignes})`);
  const contenus = diff === null ? new Map() : lignesDuDiff(diff);
  const chemins = [...new Set([...files.map((f) => f.path), ...contenus.keys()])];
  for (const regle of REGLES) {
    const touches = chemins.filter(
      (p) =>
        regle.chemins.some((r) => r.test(p)) ||
        (!SANS_CODE.test(p) && !DEPENDANCES.test(p) && (contenus.get(p) ?? []).some((l) => regle.contenus.some((r) => r.test(l)))),
    );
    if (touches.length) raisons.push(`${regle.nom} : ${touches.slice(0, 5).join(', ')}${touches.length > 5 ? ` et ${touches.length - 5} autre(s)` : ''}`);
  }
  if (diff === null) raisons.push('diff illisible : impossible d\'écarter un changement de base de données ou de sécurité');
  return { critique: raisons.length > 0, raisons, fichiers: changedFiles, lignes };
}

// ---------- Arguments ----------

/** Sépare les arguments positionnels des options `--nom valeur`. */
function lireOptions(args, noms) {
  const positionnels = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const nom = /^--(.+)$/.exec(args[i])?.[1];
    if (!nom) positionnels.push(args[i]);
    else if (!noms.includes(nom)) throw new ErreurRing(`Option inconnue : --${nom}. Options possibles : ${noms.map((n) => `--${n}`).join(', ') || 'aucune'}.`);
    else if (i + 1 >= args.length) throw new ErreurRing(`Valeur attendue après --${nom}.`);
    else options[nom] = args[++i];
  }
  return { positionnels, options };
}

async function lireTexte(fichier, objet) {
  if (!fichier) throw new ErreurRing(`Fichier ${objet} attendu.`);
  try {
    return (await readFile(fichier, 'utf8')).replace(/^﻿/, '');
  } catch {
    throw new ErreurRing(`Fichier introuvable : ${fichier}`);
  }
}

const TYPES_ISSUE = ['projet', 'decision', 'spec', 'maquette', 'epique', 'ticket', 'correction'];
const SANS_PARENT = ['projet', 'correction'];

async function issueRing(forge, numero) {
  const issue = (await forge.issues()).find((i) => i.number === numero);
  if (!issue) throw new ErreurRing(`${affiche(numero)} n'est pas une issue Ring.`);
  return issue;
}

// ---------- Commandes ----------

/** Commandes qui n'ont pas besoin de la forge, ou qui la construisent elles-mêmes. */
const SANS_FORGE = new Set(['setup', 'verifier', 'depot']);

export const commandes = {
  /**
   * Sans argument : la forge devinée et la configuration actuelle, pour que l'agent pose la question.
   * Avec une forge : écrit la configuration, puis prépare le dépôt comme `init`.
   */
  async setup({ lanceurs, cwd }, args) {
    const { positionnels, options } = lireOptions(args, ['jira', 'site', 'statut-fait', 'types', 'workspace', 'depot', 'strategie']);
    const [nom] = positionnels;
    const detection = detecterForge(cwd);
    if (!nom) {
      const actuelle = await lireConfig(cwd);
      return [`DETECTE ${detection.forge ?? 'inconnue'}${detection.url ? ` ${detection.url}` : ''}`, `CONFIG ${actuelle?.forge ?? 'absente'}`, `CHOIX ${Object.keys(FORGES).join(' ')}`].join('\n');
    }
    if (!Object.hasOwn(FORGES, nom)) throw new ErreurRing(`Forge attendue parmi : ${Object.keys(FORGES).join(', ')}.`);
    const config = { version: 1, forge: nom };
    if (nom === 'atlassian') {
      if (!/^[A-Z][A-Z0-9_]+$/i.test(options.jira ?? '')) throw new ErreurRing('Clé du projet Jira attendue : --jira PROJ.');
      if (!options['statut-fait']?.trim()) throw new ErreurRing('Statut Jira d\'un ticket terminé attendu : --statut-fait "Terminé".');
      const types = { ...TYPES_JIRA };
      for (const paire of (options.types ?? '').split(',').filter(Boolean)) {
        const [cle, valeur] = paire.split('=').map((x) => x.trim());
        if (!Object.hasOwn(types, cle) || !valeur) throw new ErreurRing(`--types : « ${paire} » invalide. Attendu par exemple : ticket=Story,decision=Tâche.`);
        types[cle] = valeur;
      }
      const [workspace, depot] = detection.forge === 'atlassian' ? (detection.chemin ?? '').split('/') : [];
      config.jira = { projet: options.jira.toUpperCase(), ...(options.site && { site: options.site }), statutFait: options['statut-fait'].trim(), types };
      config.bitbucket = { workspace: options.workspace ?? workspace, depot: options.depot ?? depot, strategie: options.strategie ?? 'merge_commit' };
      if (!config.bitbucket.workspace || !config.bitbucket.depot) throw new ErreurRing('Dépôt Bitbucket introuvable dans origin : précise --workspace et --depot.');
      if (!['merge_commit', 'squash', 'fast_forward'].includes(config.bitbucket.strategie)) throw new ErreurRing('--strategie attendue : merge_commit, squash ou fast_forward.');
    }
    const forge = creerForge(config, lanceurs);
    affiche = forge.affiche;
    const pret = await preparer(forge, cwd);
    const fichier = await ecrireConfig(cwd, config);
    return `Configuration écrite : ${fichier} (${FORGES[nom]}). Commite ce fichier pour que toute l'équipe l'utilise.\n${pret}`;
  },

  /** Choisit, clone ou crée un dépôt dans un dossier qui en contient plusieurs (l'espace). */
  async depot({ lanceurs, cwd }, args) {
    const { positionnels: [action, ...reste], options } = lireOptions(args, ['espace', 'dossier', 'distant', 'proprietaire', 'visibilite']);
    if (options.visibilite && !['privee', 'publique'].includes(options.visibilite)) throw new ErreurRing('--visibilite attendue : privee ou publique.');
    return commandeDepot({ cwd, lanceurs }, action, reste, { ...options, publique: options.visibilite === 'publique' });
  },

  async init(forge, _args, _env, cwd) {
    return preparer(forge, cwd);
  },

  async statut(forge, args) {
    const json = args.includes('--json');
    const [numero] = args.filter((a) => a !== '--json');
    const donnees = await charger(forge);
    const projets = numero ? [trouverProjet(donnees, forge.lireId(numero, 'Numéro de projet'))] : donnees.projets.filter(ouverte);
    if (json) return statutEnDonnees(donnees, projets, Boolean(numero));
    const corrections = numero ? [] : donnees.corrections.filter(ouverte);
    const parties = projets.map((p) => rapport(etatProjet(donnees, p), donnees));
    if (!projets.length) parties.push('Aucun projet Ring ouvert dans ce dépôt.\nProchaine action : /ring:wayfinder suivi de ton idée');
    if (corrections.length) parties.push(rapportCorrections(corrections));
    return parties.join('\n\n');
  },

  async garde(forge, [etape, numero], _env, cwd) {
    if (!['maquette', 'tickets', 'epique', 'correction'].includes(etape)) throw new ErreurRing('Étape attendue : maquette, tickets, epique ou correction.');
    const donnees = await charger(forge);
    const n = forge.lireId(numero, 'Numéro');
    if (etape === 'epique') {
      const epique = exigerEpique(donnees, n);
      await noterReprise(cwd, n);
      const lignes = [`Étape ouverte : ${ref(epique)}`, `BRANCHE ${brancheEpique(n)}`];
      if (travailInterrompu(epique, cwd)) lignes.push('TRAVAIL_INTERROMPU : les modifications non commitées viennent de cette épique. Garde-les, examine-les et continue sans demander.');
      return lignes.join('\n');
    }
    if (etape === 'correction') {
      const correction = exigerCorrection(donnees, n);
      await noterReprise(cwd, n);
      const branche = brancheCorrection(n);
      const lignes = [`Étape ouverte : ${ref(correction)}`, `BRANCHE ${branche}`];
      if (travailInterrompu(correction, cwd, branche)) lignes.push('TRAVAIL_INTERROMPU : les modifications non commitées viennent de cette correction. Garde-les, examine-les et continue sans demander.');
      return lignes.join('\n');
    }
    const etat = etatProjet(donnees, trouverProjet(donnees, n));
    exigerAmont(etat, etape);
    return `Étape ouverte : ${etape} pour ${ref(etat.projet)}`;
  },

  // ---------- Lire et écrire les issues, quelle que soit la forge ----------

  async lire(forge, [numero]) {
    const n = forge.lireId(numero, "Numéro d'issue");
    const toutes = await forge.issues();
    const issue = toutes.find((i) => i.number === n);
    if (!issue) throw new ErreurRing(`${affiche(n)} n'est pas une issue Ring.`);
    const commentaires = await forge.commentaires(n);
    const etatDe = (x) => (ouverte(x) ? 'ouverte' : 'close');
    const lignes = [
      `# ${ref(issue)}`,
      issue.url,
      `État : ${etatDe(issue)} · Labels : ${issue.labels.map((l) => l.name).join(', ') || 'aucun'}`,
      issue.parent && `Parent : ${ref(issue.parent)}`,
      bloqueurs(issue).length && `Bloquée par : ${bloqueurs(issue).map((b) => `${ref(b)}, ${etatDe(b)}`).join(' ; ')}`,
      issue.assignees.length && `Assignée à : ${issue.assignees.map((a) => a.login).join(', ')}`,
      '',
      issue.body?.trim() || '(description vide)',
    ];
    if (commentaires.length) {
      lignes.push('', '## Commentaires');
      commentaires.forEach((c, i) => lignes.push('', `### ${i + 1}. ${c.auteur ?? 'inconnu'}${c.fiable ? '' : ' (hors équipe)'}`, c.corps.trim()));
    }
    return lignes.filter((l) => l !== false && l !== null && l !== undefined && l !== 0).join('\n');
  },

  async creer(forge, args) {
    const { positionnels, options } = lireOptions(args, ['parent', 'bloque-par', 'corps']);
    const [type, ...mots] = positionnels;
    if (!TYPES_ISSUE.includes(type)) throw new ErreurRing(`Type attendu parmi : ${TYPES_ISSUE.join(', ')}.`);
    const titre = mots.join(' ').trim();
    if (!titre) throw new ErreurRing('Titre attendu.');
    const corps = options.corps ? await lireTexte(options.corps, 'de description') : '';
    const parent = options.parent ? forge.lireId(options.parent, 'Parent') : null;
    if (!SANS_PARENT.includes(type) && !parent) throw new ErreurRing(`Une issue « ${type} » a un parent : --parent <numéro>.`);
    const bloquePar = (options['bloque-par'] ?? '').split(',').filter(Boolean).map((x) => forge.lireId(x, 'Bloqueur'));
    if (['spec', 'maquette'].includes(type)) {
      const deja = (await forge.issues()).find((i) => ouverte(i) && aLabel(i, `ring:${type}`) && i.parent?.number === parent);
      if (deja) throw new ErreurRing(`Le projet a déjà une ${type} ouverte : ${ref(deja)}. Modifie-la avec « ring.mjs modifier ».`);
    }
    // Un dépôt préparé par une version plus ancienne de Ring n'a pas encore ce label.
    if (type === 'correction') await forge.creerLabels({ 'ring:correction': LABELS['ring:correction'] });
    const n = await forge.creerIssue({ titre, label: `ring:${type}`, parent, bloquePar, corps });
    return `CREE ${idTexte(n)}`;
  },

  /** Fait d'une issue ordinaire, déjà écrite par l'équipe, une correction Ring. */
  async adopter(forge, [numero]) {
    const n = forge.lireId(numero, "Numéro d'issue");
    const issue = (await forge.issues()).find((i) => i.number === n);
    if (issue && aLabel(issue, 'ring:correction')) return `${ref(issue)} est déjà une correction Ring.`;
    const type = issue && TYPES_ISSUE.find((t) => aLabel(issue, `ring:${t}`));
    if (type) throw new ErreurRing(`${ref(issue)} est déjà une issue Ring de type « ${type} » : elle suit son propre circuit.`);
    if (issue && !ouverte(issue)) throw new ErreurRing(`${ref(issue)} est déjà close.`);
    await forge.creerLabels({ 'ring:correction': LABELS['ring:correction'] });
    await forge.ajouterLabel(n, 'ring:correction');
    return `${affiche(n)} est une correction Ring.`;
  },

  async modifier(forge, args) {
    const { positionnels: [numero], options } = lireOptions(args, ['corps']);
    const n = forge.lireId(numero, "Numéro d'issue");
    await forge.modifierCorps(n, await lireTexte(options.corps, 'de description'));
    return `${affiche(n)} : description remplacée.`;
  },

  async commenter(forge, args) {
    const { positionnels: [numero], options } = lireOptions(args, ['corps']);
    const n = forge.lireId(numero, "Numéro d'issue");
    await forge.commenter(n, await lireTexte(options.corps, 'du commentaire'));
    return `${affiche(n)} : commentaire ajouté.`;
  },

  async fermer(forge, args) {
    const { positionnels: [numero], options } = lireOptions(args, ['commentaire']);
    const n = forge.lireId(numero, "Numéro d'issue");
    if (options.commentaire) await forge.commenter(n, await lireTexte(options.commentaire, 'du commentaire'));
    await forge.fermer(n);
    return `${affiche(n)} est close.`;
  },

  async etiqueter(forge, [numero, label]) {
    const n = forge.lireId(numero, "Numéro d'issue");
    if (label !== 'ring:a-relire') throw new ErreurRing('Seul le label ring:a-relire se pose ainsi : les autres sont posés par les commandes de Ring.');
    await forge.ajouterLabel(n, label);
    return `${affiche(n)} porte le label ${label}.`;
  },

  // ---------- Approbation, découpage, réalisation ----------

  async approuver(forge, [numero]) {
    const donnees = await charger(forge);
    const n = forge.lireId(numero, 'Numéro de spec ou de maquette');
    const issue = [...donnees.specs, ...donnees.maquettes].find((i) => i.number === n);
    if (!issue || !ouverte(issue)) throw new ErreurRing(`${affiche(n)} n'est pas une spec ou une maquette ouverte.`);
    if (!issue.parent) throw new ErreurRing(`${ref(issue)} n'est rattachée à aucun projet.`);
    if (approbation(issue) === 'valide') return `${ref(issue)} est déjà approuvée.`;
    const etat = etatProjet(donnees, trouverProjet(donnees, issue.parent.number));
    if (aLabel(issue, 'ring:maquette')) exigerAmont(etat, 'maquette');
    else {
      const restantes = etat.decisions.filter(ouverte);
      if (restantes.length) throw new ErreurRing(`Décisions encore ouvertes : ${restantes.map(ref).join(', ')}.`);
    }
    await forge.commenter(n, `Approuvé par un humain via Ring.\n\n${forge.marqueCachee(`ring:approbation sha256=${empreinte(issue.body)}`)}\n`);
    await forge.ajouterLabel(n, 'ring:approuve');
    return `${ref(issue)} est approuvée.`;
  },

  async verifier(_contexte, [fichier]) {
    return decrireDecoupage(await lireDecoupage(fichier));
  },

  async publier(forge, [fichier]) {
    const decoupage = await lireDecoupage(fichier);
    const donnees = await charger(forge);
    const etat = etatProjet(donnees, trouverProjet(donnees, decoupage.projet));
    exigerAmont(etat, 'tickets');

    const numerosEpiques = new Set(etat.epiques.map((e) => e.number));
    const dejaLa = new Map([...etat.epiques, ...donnees.tickets.filter((t) => numerosEpiques.has(t.parent?.number))].map((i) => [i.cle, i]));
    const bilan = { crees: 0, repris: 0 };

    const poser = async ({ cle, titre, label, parent, bloquePar, corps }) => {
      const existante = dejaLa.get(cle);
      if (existante) {
        // Reprise après une coupure : on réutilise, sauf si la clé désigne autre chose.
        if (existante.title !== titre) throw new ErreurRing(`La clé ${cle} est déjà prise par ${ref(existante)}. Choisis une autre clé pour « ${titre} ».`);
        bilan.repris++;
        return existante.number;
      }
      const n = await forge.creerIssue({ titre, label, parent, bloquePar, corps, cle });
      bilan.crees++;
      return n;
    };

    const numeros = new Map();
    for (const e of decoupage.epiques) {
      const n = await poser({ cle: e.cle, titre: e.titre, label: 'ring:epique', parent: decoupage.projet, bloquePar: (e.bloque_par ?? []).map((b) => numeros.get(b)), corps: corpsEpique(e) });
      numeros.set(e.cle, n);
      for (const t of e.tickets) {
        const cle = `${e.cle}/${t.cle}`;
        numeros.set(cle, await poser({ cle, titre: t.titre, label: 'ring:ticket', parent: n, bloquePar: (t.bloque_par ?? []).map((b) => numeros.get(`${e.cle}/${b}`)), corps: corpsTicket(e, t) }));
      }
    }
    return `Découpage publié : ${bilan.crees} issue(s) créée(s), ${bilan.repris} déjà présente(s).`;
  },

  async prendre(forge, [numero]) {
    const n = forge.lireId(numero, "Numéro d'issue");
    const issue = (await forge.issues()).find((i) => i.number === n);
    if (!issue || !['ring:decision', 'ring:epique', 'ring:ticket', 'ring:correction'].some((l) => aLabel(issue, l))) throw new ErreurRing(`${issue ? ref(issue) : affiche(n)} n'est ni une décision, ni une épique, ni un ticket, ni une correction Ring.`);
    if (!ouverte(issue)) throw new ErreurRing(`${ref(issue)} est déjà close.`);
    const { login, robot } = await forge.identite();
    if (!robot) {
      await forge.assigner(n);
      return `${ref(issue)} est assignée à ${login}.`;
    }
    await forge.creerLabels({ 'ring:commence': LABELS['ring:commence'] });
    await forge.ajouterLabel(n, 'ring:commence');
    return `${ref(issue)} est commencée par ${login} (label ring:commence).`;
  },

  async suivant(forge, [numero]) {
    const donnees = await charger(forge);
    const epique = exigerEpique(donnees, forge.lireId(numero, "Numéro d'épique"));
    const s = prochainTicket(epique, donnees.tickets);
    if (!s.total) throw new ErreurRing(`L'épique ${ref(epique)} n'a aucun ticket.`);
    if (!s.restants.length) return `EPIQUE_COMPLETE ${s.faits}/${s.total}`;
    if (!s.prochain) throw new ErreurRing(`Tickets bloqués : ${s.restants.map((t) => `${ref(t)} attend ${bloqueursOuverts(t).map(ref).join(', ')}`).join(' ; ')}`);
    return `TICKET ${idTexte(s.prochain.number)} ${commencee(s.prochain) ? 'REPRISE' : 'NOUVEAU'} ${s.faits}/${s.total}\n${s.prochain.title}\n${s.prochain.url}`;
  },

  // ---------- Mesure ----------

  /** Note le début d'une phase ; la précédente s'arrête là. Le bilan est publié par `livrer`. */
  async phase(forge, args, _env, cwd) {
    const { positionnels: [numero, phase], options } = lireOptions(args, ['ticket']);
    const n = forge.lireId(numero, "Numéro d'épique ou de correction");
    if (!PHASES.includes(phase)) throw new ErreurRing(`Phase attendue parmi : ${PHASES.join(', ')}.`);
    const ticket = options.ticket ? idTexte(forge.lireId(options.ticket, 'Numéro de ticket')) : undefined;
    await noter(cwd, idTexte(n), { type: 'phase', phase, ticket });
    return `Phase ${phase} commencée.`;
  },

  /** Rattache une correction à l'épique qui a introduit le défaut. */
  async origine(forge, [numero, numeroEpique]) {
    const donnees = await charger(forge);
    const correction = exigerCorrection(donnees, forge.lireId(numero, 'Numéro de correction'));
    const n = forge.lireId(numeroEpique, "Numéro d'épique");
    if (!donnees.epiques.some((e) => e.number === n)) throw new ErreurRing(`${affiche(n)} n'est pas une épique Ring (label ring:epique).`);
    await forge.commenter(correction.number, `Défaut introduit par l'épique ${affiche(n)}.\n\n${forge.marqueCachee(`ring:origine epique=${idTexte(n)}`)}\n`);
    return `${ref(correction)} est rattachée à l'épique ${affiche(n)}.`;
  },

  async mesure(forge, args) {
    const json = args.includes('--json');
    const [numero] = args.filter((a) => a !== '--json');
    const donnees = await charger(forge);
    const projet = numero ? trouverProjet(donnees, forge.lireId(numero, 'Numéro de projet')) : null;
    const commencees = donnees.epiques.filter((e) => (commencee(e) || !ouverte(e)) && (!projet || e.parent?.number === projet.number));
    const epiques = commencees.slice(-MESURE_MAX.epiques);
    const retenues = donnees.corrections.slice(-MESURE_MAX.corrections);
    const commentaires = new Map();
    for (let i = 0, toutes = [...epiques, ...retenues]; i < toutes.length; i += 8) {
      await Promise.all(toutes.slice(i, i + 8).map(async (x) => commentaires.set(x.number, await forge.commentaires(x.number))));
    }
    const lien = (i) => ({ numero: i.number, id: affiche(i.number), titre: i.title, url: i.url, terminee: !ouverte(i), mesure: lireBilan(commentaires.get(i.number)) });
    let corrections = retenues.map((c) => {
      const origine = derniereMarque(commentaires.get(c.number), /ring:origine epique=([A-Za-z0-9_-]+)/);
      return { ...lien(c), origine: donnees.epiques.find((e) => idTexte(e.number) === origine)?.number ?? null };
    });
    if (projet) corrections = corrections.filter((c) => epiques.some((e) => e.number === c.origine));
    const bugs = (e) => corrections.filter((c) => c.origine === e.number).map((c) => c.id);
    const lignes = epiques.map((e) => ({ ...lien(e), bugs: bugs(e) }));
    if (json) return JSON.stringify({ version: 1, epiques: lignes, corrections: corrections.map((c) => ({ ...c, origine: c.origine && affiche(c.origine) })) }, null, 2);
    const texte = rapportMesure(lignes.map((e) => ({ ...e, nom: `${e.titre} (${e.id})` })), corrections);
    const coupe = [
      commencees.length > epiques.length && `les ${epiques.length} dernières épiques sur ${commencees.length}`,
      donnees.corrections.length > retenues.length && `les ${retenues.length} dernières corrections sur ${donnees.corrections.length}`,
    ].filter(Boolean);
    return coupe.length ? `${texte}\nLu seulement : ${coupe.join(' ; ')}.` : texte;
  },

  // ---------- Pull requests ----------

  /** Crée la pull request de la branche, ou remplace la description de celle qui existe. */
  async pr(forge, args) {
    const { positionnels: [branche], options } = lireOptions(args, ['titre', 'corps']);
    if (!BRANCHE_RING.test(branche ?? '')) throw new ErreurRing('Branche d\'épique ou de correction attendue : ring/epique-<numéro> ou ring/correction-<numéro>.');
    const corps = await lireTexte(options.corps, 'de description');
    const existante = await forge.prDeBranche(branche);
    if (existante) {
      await forge.modifierCorpsPR(existante.numero, corps);
      return `PR ${existante.numero} ${existante.url}\nDescription remplacée : republie les constats.`;
    }
    if (!options.titre?.trim()) throw new ErreurRing('Titre attendu pour une nouvelle pull request : --titre.');
    const { numero, url } = await forge.creerPR({ branche, titre: options.titre.trim(), corps });
    return `PR ${numero} ${url}`;
  },

  async constats(forge, [numero, fichier]) {
    const n = forge.lireId(numero, 'Numéro de pull request');
    const constats = verifierConstats(await lireJson(fichier, 'des constats'));
    const pr = await forge.voirPR(n);
    if (!pr.ouverte) throw new ErreurRing(`Cette pull request n'est plus ouverte : ${pr.url}`);
    await forge.modifierCorpsPR(n, poserConstats(pr.corps, blocConstats(constats, pr.sha)));
    return `Constats publiés : ${constats.length}, dont ${constats.filter((c) => c.etat === 'ouvert').length} encore ouvert(s). ${pr.url}`;
  },

  /**
   * Fusionne la pull request d'une épique ou d'une correction si elle n'est pas critique et que tout est au vert.
   * Première ligne de la réponse : A_CORRIGER, ATTENTE, FUSION_HUMAINE ou FUSIONNEE.
   */
  async livrer(forge, [numero], _env, cwd) {
    const n = forge.lireId(numero, 'Numéro de pull request');
    const pr = await forge.voirPR(n);
    const [, genre, id] = BRANCHE_RING.exec(pr.branche) ?? [];
    if (!id) throw new ErreurRing(`${pr.url} ne vient pas d'une branche Ring (ring/epique-<numéro> ou ring/correction-<numéro>).`);
    const seuils = genre === 'correction' ? SEUILS_CORRECTION : SEUILS;
    // Fusionnée par un humain : il reste à clore les issues, là où la forge ne le fait pas seule.
    if (pr.fusionnee) return [`FUSIONNEE ${pr.url}`, 'Déjà fusionnée.', ...(await cloturer(forge, id)), ...(await publierBilan(forge, cwd, { id, genre, pr, fusion: 'humaine' }))].join('\n');
    if (!pr.ouverte) throw new ErreurRing(`Cette pull request n'est plus ouverte : ${pr.url}`);

    const aCorriger = [];
    const publies = constatsPublies(pr.corps);
    if (!publies) aCorriger.push('les constats de la relecture ne sont pas publiés (ring.mjs constats)');
    else if (publies.commit !== pr.sha) aCorriger.push('les constats publiés ne couvrent pas le dernier commit : fais relire ce qui a changé, puis republie-les');
    else {
      const graves = publies.constats.filter((c) => c.etat === 'ouvert' && c.gravite !== 'mineur');
      if (graves.length) aCorriger.push(`${graves.length} constat(s) bloquant(s) ou important(s) encore ouvert(s)`);
    }
    if (pr.brouillon) aCorriger.push('la pull request est un brouillon');
    if (pr.fusion === 'conflit') aCorriger.push('conflit avec la branche de destination');
    if (pr.verifications.echecs.length) aCorriger.push(`vérifications en échec : ${pr.verifications.echecs.join(', ')}`);
    if (aCorriger.length) return `A_CORRIGER ${pr.url}\n- ${aCorriger.join('\n- ')}`;
    if (pr.verifications.enCours.length) return `ATTENTE ${pr.url}\n- vérifications en cours : ${pr.verifications.enCours.join(', ')}`;
    if (pr.fusion !== 'oui' && !pr.blocages.length) return `ATTENTE ${pr.url}\n- ${forge.libelle} calcule encore si la fusion est possible`;

    let diff = null;
    try {
      diff = await forge.diffPR(n);
    } catch {
      // Diff trop grand ou indisponible : criticite() le traite comme critique.
    }
    const c = criticite({ changedFiles: pr.nbFichiers, additions: pr.ajouts, deletions: pr.suppressions, files: pr.fichiers.map((path) => ({ path })) }, diff, seuils);
    const taille = `${c.fichiers} fichier(s), ${c.lignes} ligne(s)`;
    const raisons = [...c.raisons, ...pr.blocages.map((b) => `${forge.libelle} : ${b}`)];
    // Le marquage est aussi un moyen pour l'humain d'exiger de fusionner lui-même.
    if (raisons.length || pr.critiqueMarquee) {
      if (!raisons.length) raisons.push('la pull request est marquée ring:critique');
      if (!pr.critiqueMarquee) {
        await forge.marquerPR(n, 'ring:critique', LABELS['ring:critique']);
        const texte = [
          '**Ring : cette pull request est critique, sa fusion revient à un humain.**',
          '',
          ...raisons.map((r) => `- ${texteBrut(r)}`),
          '',
          `Seuils${genre === 'correction' ? ' d\'une correction' : ''} : plus de ${seuils.fichiers} fichiers, plus de ${seuils.lignes} lignes, ou un changement de base de données, de sécurité ou de dépendances.`,
        ].join('\n');
        await forge.commenterPR(n, `${texte}\n`);
      }
      return [`FUSION_HUMAINE ${pr.url}`, ...raisons.map((r) => `- ${r}`), ...(await publierBilan(forge, cwd, { id, genre, pr, fusion: 'humaine' }))].join('\n');
    }

    try {
      await forge.fusionnerPR(pr);
    } catch (e) {
      throw new ErreurRing(`La fusion automatique a échoué (protection de branche, nouveau commit…) : ${e.message}\nLa pull request attend un humain : ${pr.url}`);
    }
    await forge.marquerPR(n, 'ring:fusion-auto', LABELS['ring:fusion-auto']);
    await forge.commenterPR(n, `Ring : fusion automatique. ${taille} ; ni base de données, ni sécurité, ni dépendances ; relecture sans constat grave ouvert ; vérifications au vert.\n`);
    return [`FUSIONNEE ${pr.url}`, `${taille}.`, ...(await cloturer(forge, id)), ...(await publierBilan(forge, cwd, { id, genre, pr, fusion: 'auto' }))].join('\n');
  },
};

/** Après la fusion : l'épique et ses tickets, ou la correction, sont clos, même là où la forge ne le fait pas seule (Jira). */
async function cloturer(forge, id) {
  try {
    const donnees = await charger(forge);
    const n = forge.lireId(id, "Numéro d'issue");
    const livree = [...donnees.epiques, ...donnees.corrections].find((i) => i.number === n);
    if (!livree) return [];
    const aFermer = [...donnees.tickets.filter((t) => t.parent?.number === n && ouverte(t)), ...(ouverte(livree) ? [livree] : [])];
    for (const i of aFermer) await forge.fermer(i.number);
    return aFermer.length ? [`Clos : ${aFermer.map(ref).join(', ')}.`] : [];
  } catch (e) {
    return [`ATTENTION : fusionnée, mais la clôture des issues a échoué : ${e.message}`];
  }
}

/** Combien d'issues `mesure` relit au plus : une requête par issue. */
const MESURE_MAX = { epiques: 20, corrections: 50 };

/** Une nouvelle session commence : le temps passé depuis la dernière phase n'est pas du travail. Sans journal, rien à noter. */
async function noterReprise(cwd, n) {
  try {
    if ((await lireJournal(cwd, idTexte(n))).length) await noter(cwd, idTexte(n), { type: 'reprise' });
  } catch {
    // La mesure ne bloque jamais le travail.
  }
}

/** Publie la mesure sur l'issue quand du travail a été noté depuis le dernier bilan. N'échoue jamais : la livraison est déjà faite. */
async function publierBilan(forge, cwd, { id, genre, pr, fusion }) {
  try {
    const journal = await lireJournal(cwd, id);
    if (!aPublier(journal)) return [];
    await noter(cwd, id, { type: 'fin' });
    const m = bilan(await lireJournal(cwd, id), { genre, fusion, constats: constatsPublies(pr.corps)?.constats ?? null, fichiers: pr.nbFichiers, lignes: pr.ajouts + pr.suppressions });
    await forge.commenter(forge.lireId(id, "Numéro d'issue"), texteBilan(m, forge.marqueCachee));
    await noter(cwd, id, { type: 'publie' });
    return ['Mesure publiée sur l\'issue.'];
  } catch (e) {
    return [`ATTENTION : la mesure n'a pas pu être publiée : ${e.message}`];
  }
}

/** Vérifie l'accès à la forge, crée les labels et le dossier local. */
async function preparer(forge, cwd) {
  const nom = await forge.verifier();
  const crees = await forge.creerLabels(LABELS);
  const dossier = dossierRing(cwd);
  await mkdir(dossier, { recursive: true });
  await writeFile(chemin(dossier, '.gitignore'), '*\n!config.json\n'); // brouillons locaux, jamais versionnés ; seule la configuration est partagée
  return `${nom} est prêt (${crees} label(s) créé(s)).`;
}

const AIDE = `Usage : ring.mjs [-C <dépôt>] <commande>
  -C <dépôt>                lance la commande dans ce dépôt, comme git -C
  depot liste               dépôts de l'espace (le dossier parent) et leur configuration Ring
  depot trouver <réf>       dépôt désigné par un nom, un chemin, une URL, owner/nom, nom#12 ou PROJ-12
  depot cloner <réf> [--dossier nom]       clone dans l'espace un dépôt distant
  depot creer <nom> [--distant github|gitlab|atlassian] [--proprietaire p] [--visibilite privee|publique]
                            crée un dépôt dans l'espace, et son dépôt distant s'il est demandé
  setup [forge] [options]   choisit la forge : github, gitlab ou atlassian (sans argument : ce qui est détecté)
  init                      prépare le dépôt (accès, labels)
  statut [projet] [--json]  avancement et prochaine action (en données avec --json)
  garde <étape> <numéro>    vérifie qu'une étape est ouverte (maquette, tickets, epique, correction)
  lire <issue>              affiche une issue, ses liens et ses commentaires
  creer <type> <titre> [--parent N] [--bloque-par A,B] [--corps fichier]
                            crée une issue Ring (projet, decision, spec, maquette, epique, ticket, correction)
  adopter <issue>           fait d'une issue existante une correction Ring
  modifier <issue> --corps <fichier>       remplace la description
  commenter <issue> --corps <fichier>      ajoute un commentaire
  fermer <issue> [--commentaire <fichier>] clôt une issue
  etiqueter <issue> ring:a-relire          marque un ticket ou une correction réalisé
  approuver <issue>         enregistre l'accord humain sur une spec ou une maquette
  verifier <fichier.json>   contrôle un découpage sans rien publier
  publier <fichier.json>    crée les épiques et les tickets
  suivant <épique>          prochain ticket à réaliser
  prendre <issue>           marque une décision, une épique, un ticket ou une correction comme commencé
  phase <issue> <phase> [--ticket N]       note le début d'une phase (analyse, code, tests, controle, relecture, livraison)
  origine <correction> <épique>            rattache un défaut à l'épique qui l'a introduit
  mesure [projet] [--json]  compare les épiques : temps, part des tests, allers-retours, bugs après fusion
  pr <branche> --titre T --corps <fichier> crée ou met à jour la pull request d'une épique ou d'une correction
  constats <pr> <f.json>    publie les constats de la relecture sur la pull request
  livrer <pr>               fusionne la pull request d'une épique ou d'une correction si elle n'est pas critique`;

/**
 * `source` : une forge déjà construite, une fonction gh (GitHub), ou des lanceurs { gh, glab, twg } ;
 * sans elle, la forge vient de .ring/config.json.
 */
export async function executer(argv, source, env = process.env, cwd = process.cwd()) {
  if (argv[0] === '-C') {
    if (!argv[1]) throw new ErreurRing('Chemin du dépôt attendu après -C.');
    cwd = chemin(cwd, argv[1]);
    if (!existsSync(cwd)) throw new ErreurRing(`Dossier introuvable : ${cwd}`);
    argv = argv.slice(2);
  }
  const [nom, ...args] = argv;
  if (!Object.hasOwn(commandes, nom ?? '')) throw new ErreurRing(AIDE);
  const lanceurs = typeof source === 'function' ? { gh: source } : source?.issues ? {} : (source ?? {});
  if (SANS_FORGE.has(nom)) return commandes[nom]({ lanceurs, cwd, env }, args, env, cwd);
  let forge;
  if (typeof source === 'function') forge = forgeGithub(source);
  else if (source?.issues) forge = source;
  else {
    const config = await lireConfig(cwd);
    if (!config) throw new ErreurRing(messageEspace(cwd) ?? SANS_CONFIG);
    forge = creerForge(config, lanceurs);
  }
  affiche = forge.affiche;
  return commandes[nom](forge, args, env, cwd);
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
