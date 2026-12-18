#!/usr/bin/env node
// Hook PreToolUse : les actes qui reviennent à l'humain passent par une demande
// d'autorisation de Claude Code, même si l'agent croit avoir déjà son accord.
// L'humain valide la spec et la maquette ; une fusion automatique ne passe que par
// `ring.mjs livrer`, qui applique la règle de criticité : une fusion directe (gh, glab, twg) reste à l'humain.
// C'est un garde-fou contre l'erreur, pas une barrière contre un contournement volontaire.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { espaceAvecRing } from './espace.mjs';

const OUTIL = String.raw`\b(?:gh|glab|twg)(?:\.exe)?["']?\s`;
/** Fusions directes, sur chaque forge : gh pr merge, l'API de fusion de GitHub, glab mr merge, l'API de fusion de GitLab, twg bitbucket pull-requests merge. */
const FUSIONS = [
  /\bgh(\.exe)?["']?\s+pr\s+merge\b/,
  /\bgh(\.exe)?["']?\s+api\b.*pulls\/[^/\s]+\/merge\b/,
  /\bglab(\.exe)?["']?\s+mr\s+merge\b/,
  /\bglab(\.exe)?["']?\s+api\b.*merge_requests\/[^/\s]+\/merge\b/,
  /\btwg(\.exe)?["']?\s+(.*\s)?(bb|bitbucket)\s+pull-requests\s+merge\b/,
];

/** `ring.mjs`, suivi s'il y a lieu de `-C <dépôt>`, puis de la commande. */
const RING = (commande) => new RegExp(String.raw`ring\.mjs["']?\s+(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)\s+)?["']?${commande}`);

/** Renvoie la question à poser à l'humain, ou null si la commande ne le concerne pas. */
export function raison(commande, depotRing) {
  if (RING(String.raw`approuver\b`).test(commande)) return 'Ring : approuves-tu ce livrable ? Cela ouvre l\'étape suivante.';
  if (RING(String.raw`depot["']?\s+["']?creer\b`).test(commande) && /\s--distant\s/.test(`${commande} `)) {
    return 'Ring : cette commande crée un dépôt sur la forge de l\'équipe. L\'autoriser ?';
  }
  // Le label d'approbation s'écrit ring:approuve (GitHub, GitLab) ou ring-approuve (Jira).
  if (new RegExp(OUTIL).test(commande) && /ring[:-]approuve\b/.test(commande) && /\b(edit|create|update|api)\b/.test(commande)) {
    return 'Ring : cette commande touche au label d\'approbation, réservé à l\'humain. L\'autoriser ?';
  }
  if (FUSIONS.some((r) => r.test(commande)) && depotRing()) {
    return 'Ring : une fusion directe contourne la règle de criticité (ring.mjs livrer). L\'autoriser ?';
  }
  return null;
}

function depotAvecBranchesRing(cwd) {
  const r = spawnSync('git', ['for-each-ref', '--count=1', 'refs/heads/ring/', 'refs/remotes/origin/ring/'], { cwd, encoding: 'utf8', windowsHide: true });
  return r.status === 0 && r.stdout.trim() !== '';
}

async function principal() {
  let texte = '';
  for await (const morceau of process.stdin) texte += morceau;
  const evenement = JSON.parse(texte);
  // Lancée depuis un dossier parent, la session peut fusionner dans n'importe lequel de ses dépôts.
  const question = raison(evenement.tool_input?.command ?? '', () => depotAvecBranchesRing(evenement.cwd) || espaceAvecRing(evenement.cwd));
  if (question) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: question } }));
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await principal();
