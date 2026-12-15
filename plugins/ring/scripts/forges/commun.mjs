// Ce que partagent les adaptateurs de forge : exécution des outils, erreurs,
// métadonnées Ring écrites dans les descriptions, conversion du format riche de Jira.
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class ErreurRing extends Error {
  /** `sortie` : résultat partiel, quand une partie seulement a pu être lue. */
  constructor(message, { code = 1, sortie } = {}) {
    super(message);
    this.code = code;
    this.sortie = sortie;
  }
}

const INSTALLATION = {
  gh: 'Installe GitHub CLI (https://cli.github.com) et connecte-le avec « gh auth login »',
  glab: 'Installe GitLab CLI (https://gitlab.com/gitlab-org/cli) et connecte-le avec « glab auth login »',
  twg: 'Installe twg (https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/) et connecte-le avec « twg login »',
};

/** Lance un outil en ligne de commande ; `entree` part sur stdin (limite de longueur des arguments sous Windows). */
export const lanceur = (outil) => (args, entree) =>
  new Promise((resolve, reject) => {
    const p = spawn(outil, args, { windowsHide: true });
    const out = [];
    const err = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.stdin.on('error', () => {});
    p.on('error', (e) => reject(new ErreurRing(e.code === 'ENOENT' ? `L'outil ${outil} est introuvable. ${INSTALLATION[outil] ?? ''}, puis rouvre ton terminal ou l'application.` : e.message)));
    p.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(out).toString('utf8').trim())
        : reject(new ErreurRing(`${outil} ${args.slice(0, 3).join(' ')} : ${Buffer.concat(err).toString('utf8').trim()}`)),
    );
    p.stdin.end(entree ?? '');
  });

/** Écrit un texte dans un fichier temporaire, pour les outils qui ne lisent pas stdin. */
export async function avecFichierTemporaire(texte, action) {
  const dossier = await mkdtemp(join(tmpdir(), 'ring-'));
  try {
    const fichier = join(dossier, 'texte.md');
    await writeFile(fichier, texte);
    return await action(fichier);
  } finally {
    await rm(dossier, { recursive: true, force: true });
  }
}

// ---------- Métadonnées Ring dans une description ----------
// GitLab Free et Jira n'ont ni sous-issues génériques ni liens « bloqué par » portables :
// Ring écrit le parent, les bloqueurs et la clé du découpage sur une dernière ligne.

const LIGNE_RING = /(?:^|\n)[ \t]*(?:<!-- )?\[ring\]([^\n]*?)(?: -->)?\s*$/;

/** Sépare le texte d'une description de sa ligne Ring. Les identifiants restent tels qu'écrits (#12, PROJ-12). */
export function separerMeta(texte) {
  const brut = (texte ?? '').replace(/\r\n/g, '\n');
  const m = LIGNE_RING.exec(brut);
  if (!m) return { corps: brut.trim(), meta: { parent: null, bloquePar: [], cle: null } };
  const valeurs = Object.fromEntries(
    m[1]
      .trim()
      .split(/\s+/)
      .filter((x) => x.includes('='))
      .map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]),
  );
  return {
    corps: brut.slice(0, m.index).trim(),
    meta: { parent: valeurs.parent || null, bloquePar: valeurs.bloque_par ? valeurs.bloque_par.split(',').filter(Boolean) : [], cle: valeurs.cle || null },
  };
}

/** Ajoute la ligne Ring à un texte. `cachee` : en commentaire HTML, pour les forges qui le masquent. */
export function joindreMeta(corps, { parent, bloquePar = [], cle }, { cachee }) {
  const valeurs = [parent && `parent=${parent}`, bloquePar.length && `bloque_par=${bloquePar.join(',')}`, cle && `cle=${cle}`].filter(Boolean);
  const texte = (corps ?? '').trim();
  if (!valeurs.length) return `${texte}\n`;
  const ligne = `[ring] ${valeurs.join(' ')}`;
  return `${texte}\n\n${cachee ? `<!-- ${ligne} -->` : ligne}\n`;
}

/** Numéro d'un identifiant écrit dans une ligne Ring : #12, 12 ou PROJ-12. */
export const numeroDe = (id) => Number(/(\d+)\s*$/.exec(String(id))?.[1]) || null;

// ---------- Format riche de Jira (ADF) ----------

/** Convertit un document ADF en Markdown simple : assez fidèle pour relire, réécrire et calculer une empreinte stable. */
export function adfVersTexte(noeud) {
  if (noeud == null) return '';
  if (typeof noeud === 'string') return noeud;
  const enfants = (n, sep = '') => (n.content ?? []).map((x) => adfVersTexte(x)).join(sep);
  const liste = (n, puce) =>
    (n.content ?? [])
      .map((item, i) => {
        const marque = typeof puce === 'function' ? puce(item, i) : puce;
        return marque + adfVersTexte(item).replace(/\n(?=.)/g, '\n  ');
      })
      .join('\n');
  switch (noeud.type) {
    case 'doc':
      return enfants(noeud, '\n\n').trim();
    case 'paragraph':
      return enfants(noeud);
    case 'heading':
      return `${'#'.repeat(noeud.attrs?.level ?? 1)} ${enfants(noeud)}`;
    case 'text': {
      const marques = (noeud.marks ?? []).map((m) => m.type);
      const lien = noeud.marks?.find((m) => m.type === 'link')?.attrs?.href;
      let t = noeud.text ?? '';
      if (marques.includes('code')) t = `\`${t}\``;
      if (marques.includes('strong')) t = `**${t}**`;
      if (marques.includes('em')) t = `*${t}*`;
      return lien && lien !== noeud.text ? `[${t}](${lien})` : t;
    }
    case 'hardBreak':
      return '\n';
    case 'bulletList':
      return liste(noeud, '- ');
    case 'orderedList':
      return liste(noeud, (_x, i) => `${(noeud.attrs?.order ?? 1) + i}. `);
    case 'taskList':
      return liste(noeud, (item) => (item.attrs?.state === 'DONE' ? '- [x] ' : '- [ ] '));
    case 'listItem':
    case 'taskItem':
    case 'blockquote':
      return noeud.type === 'blockquote' ? enfants(noeud, '\n').replace(/^/gm, '> ') : enfants(noeud, '\n');
    case 'codeBlock':
      return `\`\`\`${noeud.attrs?.language ?? ''}\n${enfants(noeud)}\n\`\`\``;
    case 'rule':
      return '---';
    case 'mention':
      return noeud.attrs?.text ?? '';
    case 'inlineCard':
    case 'blockCard':
      return noeud.attrs?.url ?? '';
    default:
      return enfants(noeud, noeud.content?.some((x) => x.type !== 'text') ? '\n' : '');
  }
}

/** Relie les issues lues dans une forge sans liens natifs : parent et bloqueurs deviennent des objets, comme sur GitHub. */
export function lier(issues) {
  const parNumero = new Map(issues.map((i) => [i.number, i]));
  // Une issue inconnue (supprimée, hors de Ring) compte comme ouverte : on ne débloque rien au hasard.
  const vue = (n) => {
    const i = parNumero.get(n);
    return i ? { number: n, title: i.title, state: i.state, url: i.url } : { number: n, title: 'issue introuvable', state: 'OPEN', url: '' };
  };
  return issues.map(({ parentId, bloque, ...i }) => ({ ...i, parent: parentId ? vue(parentId) : null, blockedBy: { nodes: (bloque ?? []).map(vue) } }));
}

/** Plusieurs valeurs JSON à la suite (pages concaténées par certains outils) : renvoie la liste des valeurs. */
export function jsonsALaSuite(texte) {
  const valeurs = [];
  let profondeur = 0;
  let debut = -1;
  let chaine = false;
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i];
    if (chaine) {
      if (c === '\\') i++;
      else if (c === '"') chaine = false;
    } else if (c === '"') chaine = true;
    else if (c === '[' || c === '{') {
      if (profondeur++ === 0) debut = i;
    } else if ((c === ']' || c === '}') && --profondeur === 0) valeurs.push(JSON.parse(texte.slice(debut, i + 1)));
  }
  return valeurs;
}
