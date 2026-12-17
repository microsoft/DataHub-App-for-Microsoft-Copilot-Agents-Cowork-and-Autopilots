// @ts-check
/**
 * Adapted from Agent Monitor's installer (MIT, https://github.com/Keithland89/Agent-Monitor).
 * Putting the Agent Monitor app live in a Power Platform environment, from its built files: sign the
 * CLI in, copy dist into a work folder, make the folder an app (once), add its four data sources,
 * deploy, and share it. A re-run deploys only when the build changed. When an admin setting is off,
 * the step stops with who turns it on, and the rest of the install isn't affected.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { ADMIN_STEPS, deployAgain, notReady } from './errors.js';
import { addDataSource, authStatus, createApp, DATA_SOURCES, deployApp, isGuid, login, playUrl, readAppConfig, shareApp, switchAccount, verifyShare } from './steps.js';

export const APP_NAME = 'Agent-Monitor';

/** The admin settings that keep the app from going live, as people know them. */
export const NOT_READY_NAMES = {
  createApps: 'Allow app creation with the Copilot Managed Runtime CLI',
  externalArtifacts: 'External artifacts in managed apps',
};

/**
 * The app's work folder: %LOCALAPPDATA%\DataHub\agent-monitor-app.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function defaultWorkDir(env = process.env) {
  return join(env.LOCALAPPDATA || join(env.HOME || homedir(), '.local', 'share'), 'DataHub', 'agent-monitor-app');
}

/**
 * A hash of every file in the build, by path and content, so a re-run deploys only a changed build.
 * @param {string} dir
 */
export function buildHash(dir) {
  const hash = createHash('sha256');
  /** @param {string} d @returns {string[]} */
  const walk = (d) => readdirSync(d).flatMap((name) => {
    const p = join(d, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  for (const file of walk(dir).sort()) {
    hash.update(relative(dir, file).split(sep).join('/'));
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * @typedef {object} ManagedAppRecord
 * @property {{ url: string, id: string, name?: string }} [environment]
 * @property {string} [appId]
 * @property {string} [environmentId]
 * @property {string[]} [dataSources]
 * @property {string} [buildHash]
 * @property {string} [url]
 * @property {string} [deployedAt]
 * @property {string[]} [sharedWith]
 * @property {('createApps' | 'externalArtifacts')[]} [missing]  Admin settings that were off last time.
 *
 * @typedef {object} DeployInput
 * @property {import('../../ui.js').Ui} ui
 * @property {ManagedAppRecord} app
 * @property {string} [upn]  Who the installer is signed in as, so the CLI signs in as them too.
 * @property {() => void} save
 * @property {import('./cli.js').RunCli} run
 * @property {string} dist  The built app.
 * @property {string} workDir
 * @property {string} [viewerGroup]  A group's object ID.
 *
 * @typedef {{ state: 'current' | 'deployed' | 'not-ready' | 'failed', url?: string, problem?: import('./errors.js').Problem }} DeployOutcome
 */

/**
 * @param {DeployInput} o
 * @returns {Promise<DeployOutcome>}
 */
export async function deployTheApp(o) {
  const { ui, app, save, run, workDir, upn } = o;
  const env = app.environment;
  if (!env) throw new Error('Pick the Power Platform environment first.');
  const hash = buildHash(o.dist);
  const added = new Set(app.dataSources ?? []);
  const sharedOk = !o.viewerGroup || (app.sharedWith ?? []).includes(o.viewerGroup);
  if (app.appId && app.environmentId === env.id && app.buildHash === hash && DATA_SOURCES.every((d) => added.has(d)) && sharedOk && existsSync(join(workDir, 'ms.config.json'))) {
    ui.ok(`Agent Monitor is up to date${app.url ? `: ${app.url}` : '.'}`);
    return { state: 'current', ...(app.url ? { url: app.url } : {}) };
  }

  /** @param {{ problem: import('./errors.js').Problem, result?: import('./cli.js').CliResult }} f @returns {DeployOutcome} */
  const stop = (f) => {
    const off = f.result ? notReady(f.result) : [];
    if (off.length) {
      app.missing = off;
      save();
      for (const k of off) ui.warn(`"${NOT_READY_NAMES[k]}" is off. ${ADMIN_STEPS[k].who}: ${ADMIN_STEPS[k].what}`);
      ui.note(`Then run "${deployAgain()}".`);
      return { state: 'not-ready', problem: f.problem };
    }
    ui.fail(f.problem.message ? `${f.problem.message}` : 'The Agent Monitor step failed.');
    ui.info(`${f.problem.who === 'you' ? '' : `${f.problem.who}: `}${f.problem.what}`);
    if (f.problem.link) ui.note(f.problem.link);
    return { state: 'failed', problem: f.problem };
  };

  const auth = await authStatus(run);
  if (!auth.ok) return stop(auth);
  const same = (/** @type {string | undefined} */ a) => !!a && !!upn && a.toLowerCase() === upn.toLowerCase();
  if (!auth.signedIn || (upn && !same(auth.account))) {
    const known = auth.accounts.find(same);
    if (known) {
      const r = await switchAccount(run, known);
      if (!r.ok) return stop(r);
    } else if (ui.yes) {
      return stop({ problem: { who: 'you', what: `The managed apps CLI isn't signed in as ${upn ?? 'you'}. Run "${deployAgain()}" without --yes once, to sign it in.` } });
    } else {
      ui.info('Agent Monitor signs in separately. A browser opens: sign in with the same account.');
      const r = await login(run, { ...(upn ? { account: upn } : {}) });
      if (!r.ok) return stop(r);
    }
  }

  mkdirSync(workDir, { recursive: true });
  const target = join(workDir, 'dist');
  rmSync(target, { recursive: true, force: true });
  cpSync(o.dist, target, { recursive: true });

  const config = readAppConfig(workDir);
  if (config && config.environmentId !== env.id) {
    return stop({ problem: { who: 'you', what: `Agent Monitor's work folder (${workDir}) is for another environment. Delete the folder, then run "${deployAgain()}".` } });
  }
  if (!config) {
    const made = await createApp(run, { appDir: workDir, displayName: APP_NAME, environmentId: env.id });
    if (!made.ok) return stop(made);
    app.appId = made.appId;
    app.environmentId = made.environmentId;
    app.dataSources = [];
    delete app.url;
    delete app.buildHash;
    app.sharedWith = [];
    added.clear();
    save();
    ui.ok(`Created Agent Monitor in ${env.name ?? env.id}`);
  } else {
    app.appId = config.appId;
    app.environmentId = config.environmentId;
  }

  for (const connector of DATA_SOURCES) {
    if (added.has(connector)) continue;
    const r = await addDataSource(run, { appDir: workDir, connector });
    if (!r.ok) return stop(r);
    added.add(connector);
    app.dataSources = [...added];
    save();
  }

  if (app.buildHash !== hash || !app.url) {
    const progress = ui.progress('Deploying Agent Monitor');
    progress.update('uploading');
    const d = await deployApp(run, { appDir: workDir });
    progress.done();
    if (!d.ok) return stop(d);
    for (const w of d.warnings) ui.warn(w);
    let url = d.playUrl;
    if (!url) {
      const p = await playUrl(run, { appDir: workDir });
      if (p.ok) url = p.url;
    }
    app.buildHash = hash;
    app.deployedAt = new Date().toISOString();
    if (url) app.url = url;
    delete app.missing;
    save();
    ui.ok(`Deployed Agent Monitor${url ? `: ${url}` : ''}`);
  }

  if (o.viewerGroup && !(app.sharedWith ?? []).includes(o.viewerGroup)) {
    const s = await shareTheApp({ ui, app, save, run, workDir, principals: [o.viewerGroup] });
    if (!s.ok) return stop(s);
  }
  return { state: 'deployed', ...(app.url ? { url: app.url } : {}) };
}

/**
 * Shares the app with groups, and checks the ones given by object ID took.
 * @param {{ ui: import('../../ui.js').Ui, app: ManagedAppRecord, save: () => void, run: import('./cli.js').RunCli, workDir: string, principals: string[] }} o
 * @returns {Promise<{ ok: true } | { ok: false, problem: import('./errors.js').Problem, result?: import('./cli.js').CliResult }>}
 */
export async function shareTheApp({ ui, app, save, run, workDir, principals }) {
  const s = await shareApp(run, { appDir: workDir, principals });
  if (!s.ok) return s;
  for (const w of s.warnings) ui.warn(w);
  const v = await verifyShare(run, { appDir: workDir, ids: principals.filter(isGuid) });
  const missing = v.ok ? v.missing : [];
  const took = principals.filter((p) => !s.rejected.includes(p) && !missing.includes(p));
  app.sharedWith = [...new Set([...(app.sharedWith ?? []), ...took])];
  save();
  if (took.length) ui.ok('Shared Agent Monitor with the viewer group.');
  for (const p of principals.filter((x) => !took.includes(x))) ui.warn(`Couldn't confirm Agent Monitor is shared with ${p}.`);
  return { ok: true };
}
