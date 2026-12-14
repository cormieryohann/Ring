#!/usr/bin/env node
// Ring : partie déterministe de la factory (état, portes, publication).
// Tout l'état vit dans GitHub Issues ; ce script ne garde rien en local.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

export const LABELS = {
  'ring:projet': ['5319e7', 'Projet Ring : carte des décisions'],
  'ring:decision': ['c5def5', 'Décision à prendre avant la spec'],
  'ring:spec': ['1d76db', 'Spec du projet'],
  'ring:maquette': ['d4c5f9', 'Maquette front-end du projet'],
  'ring:epique': ['0e8a16', 'Épique à réaliser'],
  'ring:ticket': ['bfe5bf', 'Ticket appartenant à une épique'],
  'ring:approuve': ['fbca04', 'Validé par un humain'],
  'ring:a-relire': ['f9d0c4', 'Réalisé, en attente de fusion'],
};

const CHAMPS = 'number,title,state,labels,parent,blockedBy,assignees,body,url';
const LIMITE = 5000;
const ASSOCIATIONS_FIABLES = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export class ErreurRing extends Error {}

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
    prochain: libres.find((t) => t.assignees.length) ?? libres[0],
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

async function lireDecoupage(fichier) {
  if (!fichier) throw new ErreurRing('Chemin du fichier de découpage attendu.');
  let texte;
  try {
    texte = await readFile(fichier, 'utf8');
  } catch {
    throw new ErreurRing(`Fichier introuvable : ${fichier}`);
  }
  try {
    return verifierDecoupage(JSON.parse(texte.replace(/^﻿/, '')));
  } catch (e) {
    if (e instanceof SyntaxError) throw new ErreurRing(`JSON illisible dans ${fichier} : ${e.message}`);
    throw e;
  }
}

const PROCHAINE = {
  wayfinder: (n) => `/ring:wayfinder ${n}`,
  maquette: (n) => `/ring:maquette ${n}`,
  tickets: (n) => `/ring:tickets ${n}`,
};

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
  const prenables = [];
  for (const e of epiques) {
    const s = prochainTicket(e, donnees.tickets);
    const b = bloqueursOuverts(e);
    let situation;
    if (!ouverte(e)) situation = 'terminée';
    else if (b.length) situation = `attend ${b.map(ref).join(', ')}`;
    else if (s.total && s.faits === s.total) situation = 'à relire et fusionner';
    else {
      situation = e.assignees.length ? `en cours (${e.assignees.map((a) => a.login).join(', ')})` : 'prête';
      prenables.push(e);
    }
    l.push(`  - ${ref(e)} : ${s.faits}/${s.total} tickets, ${situation}`);
  }
  let action;
  if (etape === 'epique') {
    action = prenables.length ? prenables.map((e) => `/ring:epique ${e.number}`).join(' ou ') : 'relire et fusionner les pull requests en attente';
  } else if (etape === 'a-cloturer') action = 'toutes les épiques sont terminées : vérifier le résultat, puis clore le projet';
  else if (etape === 'termine') action = 'aucune, le projet est clos';
  else action = PROCHAINE[etape](projet.number);
  l.push(`Prochaine action : ${action}`);
  return l.join('\n');
}

export const commandes = {
  async init(gh) {
    await gh(['auth', 'status']);
    const depot = JSON.parse(await gh(['repo', 'view', '--json', 'nameWithOwner,hasIssuesEnabled,isEmpty,viewerPermission']));
    if (!depot.hasIssuesEnabled) throw new ErreurRing(`Les issues sont désactivées sur ${depot.nameWithOwner}. Active-les dans les réglages du dépôt.`);
    if (depot.isEmpty) throw new ErreurRing(`${depot.nameWithOwner} n'a aucun commit. Pousse un premier commit avant de continuer.`);
    if (!['ADMIN', 'MAINTAIN', 'WRITE'].includes(depot.viewerPermission)) throw new ErreurRing(`Ton compte n'a pas le droit d'écriture sur ${depot.nameWithOwner}.`);
    const existants = new Set(JSON.parse((await gh(['label', 'list', '--limit', '1000', '--json', 'name'])) || '[]').map((x) => x.name));
    const manquants = Object.entries(LABELS).filter(([nom]) => !existants.has(nom));
    for (const [nom, [couleur, description]] of manquants) await gh(['label', 'create', nom, '--color', couleur, '--description', description]);
    await mkdir('.ring', { recursive: true });
    await writeFile('.ring/.gitignore', '*\n'); // brouillons locaux, jamais versionnés
    return `${depot.nameWithOwner} est prêt (${manquants.length} label(s) créé(s)).`;
  },

  async statut(gh, [numero]) {
    const donnees = await charger(gh);
    const projets = numero ? [trouverProjet(donnees, entier(numero, 'Numéro de projet'))] : donnees.projets.filter(ouverte);
    if (!projets.length) return 'Aucun projet Ring ouvert dans ce dépôt.\nProchaine action : /ring:wayfinder suivi de ton idée';
    return projets.map((p) => rapport(etatProjet(donnees, p), donnees)).join('\n\n');
  },

  async garde(gh, [etape, numero]) {
    if (!['maquette', 'tickets', 'epique'].includes(etape)) throw new ErreurRing('Étape attendue : maquette, tickets ou epique.');
    const donnees = await charger(gh);
    const n = entier(numero, 'Numéro');
    if (etape === 'epique') return `Étape ouverte : ${ref(exigerEpique(donnees, n))}`;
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

  async suivant(gh, [numero]) {
    const donnees = await charger(gh);
    const epique = exigerEpique(donnees, entier(numero, "Numéro d'épique"));
    const s = prochainTicket(epique, donnees.tickets);
    if (!s.total) throw new ErreurRing(`L'épique ${ref(epique)} n'a aucun ticket.`);
    if (!s.restants.length) return `EPIQUE_COMPLETE ${s.faits}/${s.total}`;
    if (!s.prochain) throw new ErreurRing(`Tickets bloqués : ${s.restants.map((t) => `${ref(t)} attend ${bloqueursOuverts(t).map(ref).join(', ')}`).join(' ; ')}`);
    return `TICKET ${s.prochain.number} ${s.prochain.assignees.length ? 'REPRISE' : 'NOUVEAU'} ${s.faits}/${s.total}\n${s.prochain.title}\n${s.prochain.url}`;
  },
};

const AIDE = `Usage : ring.mjs <commande>
  init                      prépare le dépôt (labels)
  statut [projet]           avancement et prochaine action
  garde <étape> <numéro>    vérifie qu'une étape est ouverte (maquette, tickets, epique)
  approuver <issue>         enregistre l'accord humain sur une spec ou une maquette
  verifier <fichier.json>   contrôle un découpage sans rien publier
  publier <fichier.json>    crée les épiques et les tickets
  suivant <épique>          prochain ticket à réaliser`;

export async function executer(argv, gh = ghReel) {
  const [nom, ...args] = argv;
  if (!Object.hasOwn(commandes, nom ?? '')) throw new ErreurRing(AIDE);
  return commandes[nom](gh, args);
}

const direct = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (direct) {
  executer(process.argv.slice(2)).then(
    (texte) => console.log(texte),
    (e) => {
      console.error(e instanceof ErreurRing ? e.message : e);
      process.exitCode = 1;
    },
  );
}
