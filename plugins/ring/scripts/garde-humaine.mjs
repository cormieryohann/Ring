#!/usr/bin/env node
// Hook PreToolUse : les actes qui reviennent à l'humain passent par une demande
// d'autorisation de Claude Code, même si l'agent croit avoir déjà son accord.
// C'est un garde-fou contre l'erreur, pas une barrière contre un contournement volontaire.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

/** Renvoie la question à poser à l'humain, ou null si la commande ne le concerne pas. */
export function raison(commande, depotRing) {
  const acte = /ring\.mjs["']?\s+["']?(approuver|publier)\b/.exec(commande)?.[1];
  if (acte === 'approuver') return 'Ring : approuves-tu ce livrable ? Cela ouvre l\'étape suivante.';
  if (acte === 'publier') return 'Ring : publier ce découpage en issues GitHub ?';
  if (/\bgh(\.exe)?["']?\s/.test(commande) && /ring:approuve\b/.test(commande) && /\b(edit|create|api)\b/.test(commande)) {
    return 'Ring : cette commande touche au label d\'approbation, réservé à l\'humain. L\'autoriser ?';
  }
  if (/\bgh(\.exe)?["']?\s+pr\s+merge\b/.test(commande) && depotRing()) {
    return 'Ring : la fusion d\'une pull request te revient. L\'autoriser ?';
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
  const question = raison(evenement.tool_input?.command ?? '', () => depotAvecBranchesRing(evenement.cwd));
  if (question) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: question } }));
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await principal();
