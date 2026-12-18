// Configuration d'un dépôt Ring et choix de l'adaptateur de forge.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ErreurRing, lanceur } from './commun.mjs';
import { forgeAtlassian } from './atlassian.mjs';
import { forgeGithub } from './github.mjs';
import { apiRestDemandee, forgeGithubRest } from './github-rest.mjs';
import { forgeGitlab } from './gitlab.mjs';

export const FORGES = { github: 'GitHub', gitlab: 'GitLab', atlassian: 'Atlassian (Jira et Bitbucket, via twg)' };

export const SANS_CONFIG = "Ring n'est pas configuré dans ce dépôt : lance /ring:setup pour choisir entre GitHub, GitLab et Atlassian.";

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
};

/** La configuration vit à la racine du dépôt, partagée par toute l'équipe et par chaque worktree. */
export const dossierRing = (cwd) => join(git(cwd, 'rev-parse', '--show-toplevel') ?? cwd, '.ring');

export async function lireConfig(cwd) {
  const fichier = join(dossierRing(cwd), 'config.json');
  if (!existsSync(fichier)) return null;
  try {
    return JSON.parse((await readFile(fichier, 'utf8')).replace(/^﻿/, ''));
  } catch (e) {
    throw new ErreurRing(`Configuration Ring illisible (${fichier}) : ${e.message}. Relance /ring:setup.`);
  }
}

/** Écrit la configuration ; `.ring/` reste ignoré par Git, sauf elle. */
export async function ecrireConfig(cwd, config) {
  const dossier = dossierRing(cwd);
  await mkdir(dossier, { recursive: true });
  await writeFile(join(dossier, '.gitignore'), '*\n!config.json\n');
  await writeFile(join(dossier, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  return join(dossier, 'config.json');
}

/** `lanceurs` remplace gh, glab ou twg, pour les tests. `env` choisit l'API de GitHub. */
export function creerForge(config, lanceurs = {}, env = process.env) {
  const outil = (nom) => lanceurs[nom] ?? lanceur(nom);
  if (config?.forge === 'github') {
    // Un faux gh (tests) imite toujours le gh classique.
    const rest = !lanceurs.gh && apiRestDemandee(env);
    return rest ? forgeGithubRest(outil('gh')) : forgeGithub(outil('gh'));
  }
  if (config?.forge === 'gitlab') return forgeGitlab(outil('glab'));
  if (config?.forge === 'atlassian') return forgeAtlassian(outil('twg'), config);
  throw new ErreurRing(`Forge inconnue dans .ring/config.json : « ${config?.forge} ». Relance /ring:setup.`);
}

/** Devine la forge d'après le dépôt distant `origin` : une proposition, jamais une décision. */
export function detecterForge(cwd) {
  const url = git(cwd, 'remote', 'get-url', 'origin') ?? '';
  const hote = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)/i.exec(url)?.[1]?.toLowerCase() ?? '';
  const chemin = /^(?:[a-z+]+:\/\/[^/]+\/|[^@/]+@[^:]+:)(.+?)(?:\.git)?\/?$/i.exec(url)?.[1] ?? null;
  const forge = hote.includes('github') ? 'github' : hote.includes('gitlab') ? 'gitlab' : hote.includes('bitbucket') ? 'atlassian' : null;
  return { forge, url, chemin };
}
