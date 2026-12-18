// Mesure d'une épique ou d'une correction : un journal local des phases (.ring/mesure-<issue>.jsonl),
// résumé à la livraison dans un bilan publié en commentaire de l'issue, que `ring.mjs mesure` relit.
// Rien ici ne touche à la forge.
import { existsSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dossierRing } from './forges/index.mjs';

export const PHASES = ['analyse', 'code', 'tests', 'controle', 'relecture', 'livraison'];
const LIBELLES = { analyse: 'analyse', code: 'code', tests: 'tests', controle: 'contrôle', relecture: 'relecture', livraison: 'livraison' };
const COMPTEURS = ['renvois', 'interruptions', 'bloquant', 'important', 'mineur', 'fichiers', 'lignes'];
/** Au-delà, la session attendait sans doute quelqu'un ou la machine dormait : l'intervalle n'est pas du travail. */
const INTERVALLE_MAX = 4 * 3600;
/** En dessous, une moyenne ne dit rien. */
const MINIMUM_POUR_CONCLURE = 5;

/** Version de Ring, pour comparer les épiques avant et après un changement de consignes. */
function versionRing() {
  try {
    return JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version;
  } catch {
    return 'inconnue';
  }
}

// ---------- Journal ----------

const fichierDe = (cwd, id) => join(dossierRing(cwd), `mesure-${id}.jsonl`);

export async function noter(cwd, id, evenement) {
  const dossier = dossierRing(cwd);
  await mkdir(dossier, { recursive: true });
  // Le journal reste local : un clone récent n'a pas encore ce fichier.
  if (!existsSync(join(dossier, '.gitignore'))) await writeFile(join(dossier, '.gitignore'), '*\n!config.json\n');
  await appendFile(fichierDe(cwd, id), `${JSON.stringify({ t: new Date().toISOString(), ...evenement })}\n`);
}

/** Les événements notés, ou [] sans journal. Une ligne coupée par un arrêt brutal est ignorée. */
export async function lireJournal(cwd, id) {
  const fichier = fichierDe(cwd, id);
  if (!existsSync(fichier)) return [];
  return (await readFile(fichier, 'utf8')).split('\n').flatMap((ligne) => {
    try {
      const e = JSON.parse(ligne);
      return Number.isFinite(Date.parse(e.t)) ? [e] : [];
    } catch {
      return [];
    }
  });
}

/** Vrai si du travail a été noté depuis le dernier bilan publié. */
export const aPublier = (journal) => journal.findLastIndex((e) => e.type === 'phase') > journal.findLastIndex((e) => e.type === 'publie');

/**
 * Durée de chaque phase en secondes : elle court jusqu'à l'événement suivant.
 * Un aller-retour est un retour au code ou aux tests après un contrôle, une relecture ou une livraison.
 */
export function calculer(journal) {
  const r = { ...Object.fromEntries(PHASES.map((p) => [p, 0])), renvois: 0, interruptions: 0 };
  let ouverte = null;
  let precedente = null;
  for (const e of journal) {
    if (e.type === 'publie') continue;
    if (ouverte) {
      const duree = Math.max(0, (Date.parse(e.t) - Date.parse(ouverte.t)) / 1000);
      if (e.type === 'reprise' || duree > INTERVALLE_MAX) r.interruptions++;
      else r[ouverte.phase] += duree;
      ouverte = null;
    }
    if (e.type === 'reprise') precedente = null;
    if (e.type !== 'phase') continue;
    const retour =
      ['code', 'tests'].includes(e.phase) &&
      (['relecture', 'livraison'].includes(precedente?.phase) || (precedente?.phase === 'controle' && precedente.ticket === e.ticket));
    if (retour) r.renvois++;
    ouverte = precedente = e;
  }
  for (const p of PHASES) r[p] = Math.round(r[p]);
  return r;
}

// ---------- Bilan publié ----------

export const total = (m) => PHASES.reduce((s, p) => s + m[p], 0);

export function duree(secondes) {
  const minutes = Math.round(secondes / 60);
  if (minutes < 1) return 'moins d\'1 min';
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** `constats` vaut null quand la relecture n'est pas lisible : ce n'est pas « aucun constat ». */
export function bilan(journal, { genre, fusion, constats, fichiers, lignes }) {
  const parGravite = (g) => constats.filter((c) => c.gravite === g).length;
  return {
    ring: versionRing(), genre, fusion, ...calculer(journal), fichiers, lignes,
    ...(constats && { bloquant: parGravite('bloquant'), important: parGravite('important'), mineur: parGravite('mineur') }),
  };
}

/** Texte du commentaire. La marque est en clé=valeur : elle survit au format riche de Jira, où elle reste visible. */
export function texteBilan(m, marqueCachee) {
  const phases = PHASES.filter((p) => m[p] > 0).map((p) => `${LIBELLES[p]} ${duree(m[p])}`);
  const valeurs = ['ring', 'genre', 'fusion', ...PHASES, ...COMPTEURS].filter((c) => m[c] !== undefined).map((c) => `${c}=${m[c]}`);
  return [
    '## Mesure Ring',
    '',
    `- Temps de travail : ${duree(total(m))}${phases.length ? ` (${phases.join(', ')})` : ''}`,
    `- Allers-retours de correction : ${m.renvois}${m.interruptions ? ` ; interruptions, non comptées dans le temps : ${m.interruptions}` : ''}`,
    `- Constats de la relecture : ${m.bloquant === undefined ? 'inconnus' : `${m.bloquant} bloquant(s), ${m.important} important(s), ${m.mineur} mineur(s)`}`,
    `- Taille : ${m.fichiers} fichier(s), ${m.lignes} ligne(s) ; fusion ${m.fusion === 'auto' ? 'automatique' : 'par un humain'}`,
    '',
    marqueCachee(`ring:bilan v=1 ${valeurs.join(' ')}`),
    '',
  ].join('\n');
}

/** Dernière marque du motif, en préférant les commentaires de l'équipe à ceux d'inconnus. */
export function derniereMarque(commentaires, motif) {
  const marques = (liste) => liste.map((c) => motif.exec(c.corps ?? '')?.[1]).filter(Boolean);
  return marques(commentaires.filter((c) => c.fiable)).at(-1) ?? marques(commentaires).at(-1) ?? null;
}

/** Le bilan d'une issue, ou null s'il manque ou s'il est abîmé. */
export function lireBilan(commentaires) {
  const marque = derniereMarque(commentaires, /ring:bilan v=1 ((?:[a-z]+=[\w.-]+ ?)+)/);
  if (!marque) return null;
  const brut = Object.fromEntries(marque.trim().split(' ').map((x) => x.split('=')));
  const m = { ring: brut.ring, genre: brut.genre, fusion: brut.fusion };
  for (const c of [...PHASES, ...COMPTEURS]) if (/^\d{1,9}$/.test(brut[c] ?? '')) m[c] = Number(brut[c]);
  return [...PHASES, 'renvois'].every((c) => m[c] !== undefined) ? m : null;
}

// ---------- Comparaison ----------

const mediane = (valeurs) => {
  const t = [...valeurs].sort((a, b) => a - b);
  return t.length % 2 ? t[(t.length - 1) / 2] : (t[t.length / 2 - 1] + t[t.length / 2]) / 2;
};
const part = (partie, tout) => `${tout ? Math.round((100 * partie) / tout) : 0} %`;
const decimal = (x) => x.toFixed(1).replace('.', ',');

/** `epiques` : [{ nom, terminee, bugs, mesure }] ; `corrections` : [{ mesure }]. */
export function rapportMesure(epiques, corrections) {
  if (!epiques.length && !corrections.length) return 'Aucune épique commencée : rien à mesurer.';
  const l = ['# Mesure des épiques'];
  for (const { nom, terminee, bugs, mesure: m } of epiques) {
    const apres = `${bugs.length} bug(s) après fusion${bugs.length ? ` (${bugs.join(', ')})` : ''}`;
    if (!m) l.push(`- ${nom} : pas de mesure${terminee ? `, ${apres}` : ', pas encore livrée'}`);
    else {
      const graves = m.bloquant === undefined ? 'constats inconnus' : `${m.bloquant + m.important} constat(s) grave(s)`;
      l.push(`- ${nom}, Ring ${m.ring} : ${duree(total(m))}, tests ${part(m.tests, total(m))}, ${m.renvois} aller(s)-retour(s), ${graves}, fusion ${m.fusion === 'auto' ? 'automatique' : 'humaine'}, ${apres}`);
    }
  }
  const mesurees = epiques.filter((e) => e.mesure).map((e) => e.mesure);
  const livrees = epiques.filter((e) => e.terminee);
  l.push('');
  if (mesurees.length) {
    const somme = (f) => mesurees.reduce((s, m) => s + f(m), 0);
    l.push(`Épiques mesurées : ${mesurees.length}. Temps médian ${duree(mediane(mesurees.map(total)))}, part des tests ${part(somme((m) => m.tests), somme(total))}, ${decimal(somme((m) => m.renvois) / mesurees.length)} aller(s)-retour(s) en moyenne.`);
  }
  if (livrees.length) l.push(`Bugs après fusion : ${livrees.reduce((s, e) => s + e.bugs.length, 0)} pour ${livrees.length} épique(s) fusionnée(s).`);
  const courtes = corrections.filter((c) => c.mesure).map((c) => c.mesure);
  if (courtes.length) l.push(`Corrections mesurées : ${courtes.length}, temps médian ${duree(mediane(courtes.map(total)))} (hors recherche de la cause).`);
  if (mesurees.length < MINIMUM_POUR_CONCLURE) l.push(`Trop peu d'épiques mesurées pour conclure : ${mesurees.length}, il en faut au moins ${MINIMUM_POUR_CONCLURE}.`);
  return l.join('\n');
}
