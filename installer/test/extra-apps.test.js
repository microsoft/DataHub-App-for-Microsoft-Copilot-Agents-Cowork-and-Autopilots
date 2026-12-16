// @ts-check
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { emptyConfig, loadConfig } from '../src/config.js';
import { RAYFIN_CLI, shareTools } from '../src/steps/app.js';
import { warnConsumptionCentralSettings } from '../src/steps/plan.js';
import { consumptionCentralConfig, extraAppsSummary, extraAppsWanted, planExtraApps, tryAgentMonitor, whyNoAgentMonitor, whyNoConsumptionCentral } from '../src/steps/extra-apps.js';
import { createCli, parseJson } from '../src/steps/agent-monitor-app/cli.js';
import { explain, notReady } from '../src/steps/agent-monitor-app/errors.js';
import { APP_NAME, buildHash, deployTheApp } from '../src/steps/agent-monitor-app/flow.js';
import { DATA_SOURCES, initArgs } from '../src/steps/agent-monitor-app/steps.js';
import { fakeCtx, fakeUi, realSources } from './fakes.js';

const ENV_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const APP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GROUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** Sources with both extra apps shipped. */
const withApps = () => ({ ...realSources(), ccAppDir: 'cc-dir', amAppDir: 'am-dir' });

function ccConfig() {
  const config = emptyConfig();
  config.modules.consumption = true;
  config.consumption.model.id = 'model-cc';
  return config;
}

/**
 * A RunCli that answers from a table of command prefixes, and records the calls.
 * @param {Record<string, Partial<import('../src/steps/agent-monitor-app/cli.js').CliResult>>} answers
 */
function fakeRun(answers) {
  /** @type {{ args: string[], options: any }[]} */
  const calls = [];
  /** @type {import('../src/steps/agent-monitor-app/cli.js').RunCli} */
  const run = async (args, options = {}) => {
    calls.push({ args, options });
    const key = Object.keys(answers).find((k) => args.join(' ').startsWith(k));
    return { ok: true, exitCode: 0, data: {}, stdout: '', stderr: '', ...(key ? answers[key] : {}) };
  };
  return { run, calls };
}

/** @param {(t: { dir: string }) => Promise<void> | void} fn */
const inTemp = (fn) => async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xa-'));
  try {
    await fn({ dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** @param {string} dir */
function makeDist(dir) {
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  return dir;
}

test('extra apps: off by default, and kept off for an install from before them', inTemp(({ dir }) => {
  const old = join(dir, 'valuelens-install.json');
  writeFileSync(old, JSON.stringify({ version: 1, fabric: { workspaceId: 'ws-1' } }));
  for (const config of [emptyConfig(), loadConfig(old).config]) {
    assert.equal(config.extraApps.consumptionCentral.enabled, undefined);
    assert.equal(config.extraApps.agentMonitor.enabled, undefined);
    assert.equal(extraAppsSummary(config), undefined);
  }
  const ctx = fakeCtx({ config: ccConfig(), sources: withApps() }).ctx;
  assert.deepEqual(extraAppsWanted(ctx), { consumptionCentral: false, agentMonitor: false });
}));

test('extra apps: not asked about when the installer ships neither', async () => {
  const { ui, asked } = fakeUi();
  await planExtraApps(fakeCtx({ ui, config: ccConfig(), sources: { ...realSources(), ccAppDir: undefined, amAppDir: undefined } }).ctx);
  assert.deepEqual(asked, []);
});

test('extra apps: Consumption Central needs Fabric, credit consumption and the semantic model', () => {
  const config = ccConfig();
  assert.equal(whyNoConsumptionCentral(config), undefined);
  config.semanticModel.enabled = false;
  assert.equal(whyNoConsumptionCentral(config), 'Needs the semantic model');
  config.modules.consumption = false;
  assert.equal(whyNoConsumptionCentral(config), 'Needs credit consumption');
  config.target = 'azure';
  assert.equal(whyNoConsumptionCentral(config), 'Fabric only');
  assert.equal(whyNoAgentMonitor('22.13.0'), 'Needs Node.js 24.11.0');
  assert.equal(whyNoAgentMonitor('24.11.0'), undefined);
});

test('extra apps: one optional step; a disabled pick stays unticked', async () => {
  const config = ccConfig();
  config.modules.consumption = false;
  config.extraApps.consumptionCentral.enabled = true;
  /** @type {any[]} */
  let choices = [];
  const { ui } = fakeUi();
  ui.checkbox = async (_m, c) => {
    choices = c;
    return [];
  };
  await planExtraApps(fakeCtx({ ui, config, sources: withApps() }).ctx);
  assert.deepEqual(choices.map((c) => [c.value, !!c.checked, c.disabled]), [['cc', false, 'Needs credit consumption'], ['am', false, undefined]]);
  assert.equal(config.extraApps.consumptionCentral.enabled, false);
  assert.equal(config.extraApps.agentMonitor.enabled, false);
});

test('extra apps: Agent Monitor keeps its environment when the list can\'t be read', async () => {
  const config = ccConfig();
  config.extraApps.agentMonitor = { enabled: true, environment: { id: ENV_ID, url: 'https://landing.example.test', name: 'Landing' } };
  const ctx = fakeCtx({ config, sources: withApps(), discovery: { instances: async () => { throw new Error('offline'); } } }).ctx;
  await planExtraApps(ctx);
  assert.equal(config.extraApps.agentMonitor.enabled, true);
  assert.equal(extraAppsSummary(config), 'Agent Monitor (in Landing)');
  assert.deepEqual(extraAppsWanted(ctx), { consumptionCentral: false, agentMonitor: true });
});

test('extra apps: Consumption Central reads the credit consumption model and the sources that feed it', () => {
  const config = ccConfig();
  config.dataSources.studioCredits = 'reports';
  config.dataSources.azureAi = 'api';
  const body = consumptionCentralConfig(config, 'ws-1');
  assert.deepEqual(body.app, { variant: 'cc', features: { studioReports: true, studioCredits: true, azure: true } });
  assert.deepEqual(body.semanticModels, { cc: { workspaceId: 'ws-1', itemId: 'model-cc' } });
  assert.equal(/** @type {any} */ (body).ask, undefined);
});

test('extra apps: Consumption Central warns when a Fabric App tenant setting is off, unless the DataHub App check already did', () => {
  const settings = { AppBackendTenant: { enabled: false }, DatasetExecuteQueries: { enabled: true }, ServicePrincipalAccessGlobalAPIs: { enabled: false } };
  const run = (/** @type {boolean} */ enabled, /** @type {boolean} */ checked, /** @type {any} */ s = settings) => {
    const config = ccConfig();
    config.extraApps.consumptionCentral.enabled = enabled;
    const { ui, text } = fakeUi();
    warnConsumptionCentralSettings(fakeCtx({ ui, config }).ctx, s, { checked });
    return text();
  };
  assert.match(run(true, false), /"Fabric App items" is off, so Consumption Central can't go live/);
  assert.doesNotMatch(run(true, false), /Service principals/, 'only the Fabric App settings');
  assert.equal(run(true, true), '');
  assert.equal(run(false, false), '');
  assert.equal(run(true, false, null), '', 'not an admin: nothing to say');
});

test('extra apps: a failed Agent Monitor doesn\'t stop the install', async () => {
  const config = ccConfig();
  config.extraApps.agentMonitor = { enabled: true };
  const { ui, text } = fakeUi();
  assert.equal(await tryAgentMonitor(fakeCtx({ ui, config, sources: withApps() }).ctx), false);
  assert.match(text(), /Agent Monitor wasn't deployed: Pick Agent Monitor's environment first/);
  assert.match(text(), /deploy-apps/);
});

test('managed apps CLI: runs as node Bin.js with the JSON flags, never through a shell', async () => {
  /** @type {any[]} */
  const calls = [];
  const spawn = /** @type {any} */ ((/** @type {string} */ command, /** @type {string[]} */ args, /** @type {any} */ options) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => {} });
    setImmediate(() => {
      child.stdout.end('noise\n{"success":false,"errorMessage":"Environment was not found"}');
      child.stderr.end();
      setImmediate(() => child.emit('close', 0));
    });
    return child;
  });
  const { run, bin } = createCli({ cliDir: 'cli', spawn, node: 'node-exe' });
  const r = await run(['app', 'init'], { cwd: 'work' });
  assert.equal(r.ok, false, 'success false is a failure even on exit 0');
  assert.match(r.error ?? '', /Environment was not found/);
  assert.equal(calls[0].command, 'node-exe');
  assert.deepEqual(calls[0].args, [bin, 'app', 'init', '--non-interactive', '--json', '--no-color']);
  assert.equal(calls[0].options.shell, undefined);
  assert.deepEqual(parseJson('progress\n{\n  "a": 1\n}\n'), { a: 1 });
});

test('managed apps CLI: an admin setting that is off is told apart, and says who fixes it', () => {
  const base = { ok: false, exitCode: 1, data: undefined, stdout: '', stderr: '' };
  assert.deepEqual(notReady({ ...base, error: 'x', errorData: { errorCode: 'CodeAppOperationNotAllowedInEnvironment' } }), ['externalArtifacts']);
  assert.deepEqual(notReady({ ...base, error: 'timeout' }), []);
  assert.equal(explain('init', { ...base, error: 'AADSTS53003: blocked' }).who, 'Entra admin');
});

test('Agent Monitor deploys once: init, four data sources, deploy, share; a re-run does nothing', inTemp(async ({ dir }) => {
  const dist = makeDist(join(dir, 'dist'));
  const work = join(dir, 'work');
  /** @type {any} */
  const app = { environment: { id: ENV_ID, name: 'Landing', url: 'https://landing.example.test' } };
  const { run, calls } = fakeRun({
    'auth status': { data: { signedIn: true, activeAccount: { username: 'admin@example.test' }, accounts: [{ username: 'admin@example.test' }] } },
    'app init': { data: { appId: APP_ID, environmentId: ENV_ID } },
    'app deploy': { data: { appPlayUri: 'https://example.test/play/app' } },
    'app share list': { data: { results: [{ value: [{ principalObjectId: GROUP }] }] } },
    'app share': { data: {} },
  });
  const ui = fakeUi().ui;
  const first = await deployTheApp({ ui, app, upn: 'admin@example.test', save: () => {}, run, dist, workDir: work, viewerGroup: GROUP });
  assert.deepEqual(first, { state: 'deployed', url: 'https://example.test/play/app' });
  assert.deepEqual(calls.map((c) => c.args.slice(0, 3).join(' ')), [
    'auth status', 'app init --repo', 'app add data-source', 'app add data-source', 'app add data-source', 'app add data-source', `app deploy`, `app share ${GROUP}`, 'app share list',
  ]);
  assert.deepEqual(calls[1].args, initArgs({ displayName: APP_NAME, environmentId: ENV_ID }));
  assert.deepEqual(app.dataSources, [...DATA_SOURCES]);
  assert.equal(app.buildHash, buildHash(dist));
  assert.equal(readFileSync(join(work, 'dist', 'index.html'), 'utf8'), '<!doctype html>');

  writeFileSync(join(work, 'ms.config.json'), JSON.stringify({ appId: APP_ID, environmentId: ENV_ID }));
  const again = fakeRun({});
  assert.equal((await deployTheApp({ ui, app, upn: 'admin@example.test', save: () => {}, run: again.run, dist, workDir: work, viewerGroup: GROUP })).state, 'current');
  assert.equal(again.calls.length, 0);
}));

test('Agent Monitor stops as not ready when an admin setting is off, and never signs in under --yes', inTemp(async ({ dir }) => {
  const dist = makeDist(join(dir, 'dist'));
  /** @type {any} */
  const app = { environment: { id: ENV_ID, url: 'https://landing.example.test' } };
  const { ui, text } = fakeUi();
  const off = fakeRun({ 'auth status': { data: { signedIn: true, activeAccount: { username: 'x@example.test' } } }, 'app init': { ok: false, exitCode: 1, error: 'ExternalArtifactDeploymentDisabled' } });
  assert.equal((await deployTheApp({ ui, app, save: () => {}, run: off.run, dist, workDir: join(dir, 'w1') })).state, 'not-ready');
  assert.deepEqual(app.missing, ['externalArtifacts']);
  assert.match(text(), /External artifacts in managed apps/);

  const signedOut = fakeRun({ 'auth status': { ok: false, exitCode: 3 } });
  const r = await deployTheApp({ ui: fakeUi({ yes: true }).ui, app: { environment: app.environment }, save: () => {}, run: signedOut.run, dist, workDir: join(dir, 'w2') });
  assert.equal(r.state, 'failed');
  assert.ok(!signedOut.calls.some((c) => c.args[1] === 'login'));
}));

test('Consumption Central borrows the DataHub App\'s deploy tools, and deleting the download stays inside it', inTemp(({ dir }) => {
  const root = join(dir, 'f');
  const app = join(root, 'app');
  const cc = join(root, 'x', 'cc');
  mkdirSync(join(app, RAYFIN_CLI, '..'), { recursive: true });
  writeFileSync(join(app, RAYFIN_CLI), '');
  mkdirSync(cc, { recursive: true });
  const link = shareTools(cc, app);
  assert.ok(link && existsSync(join(cc, RAYFIN_CLI)));
  assert.equal(shareTools(cc, app), undefined, 'already linked');
  assert.throws(() => shareTools(join(root, 'other'), join(root, 'empty')), /missing its deploy tools/);
  const elsewhere = join(dir, 'elsewhere');
  mkdirSync(join(elsewhere, RAYFIN_CLI, '..'), { recursive: true });
  writeFileSync(join(elsewhere, RAYFIN_CLI), '');
  rmSync(join(app, 'node_modules'), { recursive: true });
  assert.ok(shareTools(cc, elsewhere), 'a dangling link is replaced');
  rmSync(root, { recursive: true });
  assert.ok(existsSync(join(elsewhere, RAYFIN_CLI)));
}));
