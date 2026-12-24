// @ts-check
/**
 * Builds the ValueLens web app (`app`) against the customer's semantic model and
 * deploys it to their workspace as a Fabric App item, using the app's own Rayfin tooling. The
 * installer download ships the app already built instead; that copy only needs deploying.
 */
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { a365UsageOn, editionAppName } from '../catalog.js';
import { PRODUCT_APP_NAME } from '../config.js';
import { HttpError } from '../http.js';
import { inCloudShell } from '../launch.js';
import { publicAccess } from './access.js';
import { a365CoreModelDeployed, agentEvaluatorModelDeployed, azureAiOn, clearPending, consumptionModelDeployed, createItem, noteRenamed } from './fabric.js';
import { BUSINESS_OUTCOMES_ALIAS, parseBusinessOutcomes } from '../business-outcomes.js';

/** @typedef {import('../install.js').Ctx} Ctx */

/** The model alias the app's ValueLens pages query. */
export const APP_ALIAS = 'vl';
/** The alias the app's credit consumption pages query (`consumptionConnection` in the app). */
export const CONSUMPTION_ALIAS = 'cc';
/** The alias the app's agent evaluation pages query (`evaluatorConnection` in the app). */
export const EVALUATOR_ALIAS = 'ae';
/** The alias the app's A365 pages query (`a365Connection` in the app): the A365 Core model, when A365 is the usage source. */
export const A365_ALIAS = 'dh';
export const RAYFIN_CLI = join('node_modules', '@microsoft', 'rayfin-cli', 'scripts', 'main');
export const DATA_CLI = join('node_modules', '@microsoft', 'fabric-app-data-cli', 'dist', 'cli.js');
export const GENERATED = 'src/fabric.generated.ts';
/** Rayfin's minimum. */
export const MIN_NODE = /** @type {const} */ ([22, 13]);
/** Names the app shipped under before, so a redeploy renames an item that still carries one. */
export const FORMER_APP_NAMES = ['AI in One 2.0', 'Analytics Hub'];
/** Marks an app folder the installer download ships already built. It deploys as it is. */
export const PREBUILT_MARKER = 'prebuilt.json';
/** A prebuilt app's static hosting folder, where `rayfin up` also writes `rayfin.config.json`. */
export const PREBUILT_STATIC = 'public';
/** The file a prebuilt app reads its semantic models from. */
export const FABRIC_CONFIG = 'fabric.config.json';

/** @param {string} dir */
export const isPrebuilt = (dir) => existsSync(join(dir, PREBUILT_MARKER));

/**
 * This installer's version. The install record keeps the version that deployed the app.
 * @returns {string}
 */
export const installerVersion = () => JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

/**
 * Whether installer version `a` came out after `b`. Both are x.y.z or x.y.z-rc.N, and a release comes after
 * its release candidates. Any other version is never later.
 * @param {string} a
 * @param {string} b
 */
export function laterVersion(a, b) {
  const order = (/** @type {string} */ v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(v);
    return m ? [...m.slice(1, 4).map(Number), m[4] === undefined ? Infinity : Number(m[4])] : null;
  };
  const pa = order(a);
  const pb = order(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
}

/**
 * @typedef {{ cwd: string, inherit?: boolean, shell?: boolean, env?: NodeJS.ProcessEnv }} RunOptions
 * @typedef {(command: string, args: string[], opts: RunOptions) => Promise<{ code: number, output: string }>} Runner
 */

/** @type {Runner} */
export function defaultRunner(command, args, opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: opts.cwd, shell: !!opts.shell, env: opts.env, stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout?.on('data', (d) => (output += d));
    child.stderr?.on('data', (d) => (output += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, output }));
  });
}

/** @param {string} workspaceId */
export const profileName = (workspaceId) => `valuelens-${workspaceId.slice(0, 8).toLowerCase()}`;

/** @param {string} [version] */
export function nodeVersionOk(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/** @param {string} file */
const readText = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

/** @param {string} file */
function readJson(file) {
  const text = readText(file);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * A top-level `key: value` from a simple YAML file.
 * @param {string | null} text
 * @param {string} key
 */
export function yamlValue(text, key) {
  const m = text ? new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm').exec(text) : null;
  return m ? m[1].replace(/^(['"])(.*)\1$/, '$2') : undefined;
}

/**
 * The deployment rayfin recorded for a workspace: the active one when it is there, as rayfin
 * just wrote it.
 * @param {any} deployments  Parsed `rayfin/.deployments.json`.
 * @param {string} workspaceId
 */
export function findDeployment(deployments, workspaceId) {
  const all = Object.entries(deployments?.deployments ?? {});
  const inWorkspace = (/** @type {any} */ d) => String(d?.fabricWorkspaceId).toLowerCase() === workspaceId.toLowerCase();
  const hit = all.find(([key, d]) => key === deployments?.active && inWorkspace(d)) ?? all.find(([, d]) => inWorkspace(d));
  return hit ? { key: hit[0], ...(/** @type {any} */ (hit[1])) } : undefined;
}

/**
 * Rayfin's registry key for a workspace name (its `sanitizeWorkspaceName`).
 * @param {string} name
 */
export const deploymentKey = (name) =>
  name
    .slice(0, 200)
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');

/**
 * The app's project id (rayfin's default item name) and display name, from `rayfin.yml`.
 * @param {string | undefined} dir
 */
export function appIdentity(dir) {
  const rayfinYml = dir ? readText(join(dir, 'rayfin', 'rayfin.yml')) : null;
  return { id: yamlValue(rayfinYml, 'id') ?? 'valuelens', name: yamlValue(rayfinYml, 'name') ?? PRODUCT_APP_NAME };
}

/**
 * The main app item's name: the edition's (`DataHub - Viva`), unless the app's build carries a name of its own.
 * @param {import('../config.js').InstallConfig} config
 * @param {string | undefined} dir
 */
export function mainAppName(config, dir) {
  const { name } = appIdentity(dir);
  return name === PRODUCT_APP_NAME ? editionAppName(config) : name;
}

/**
 * An app in the workspace that rayfin would take over: one named like the project or the app.
 * @param {any[]} apps  AppBackend items.
 * @param {{ id: string, name: string }} identity
 */
export const clashingApp = (apps, identity) =>
  apps.find((a) => [identity.id, identity.name].some((n) => n.toLowerCase() === String(a.displayName).toLowerCase()));

/**
 * Which Fabric App a deploy is for: its install record and its pending-item key.
 * @typedef {{ app: { itemId?: string, rayfin?: { deployments: any, env?: string } }, key: string }} AppSlot
 */

/** @param {Ctx} ctx @returns {AppSlot} */
const mainSlot = (ctx) => ({ app: ctx.config.fabricApp, key: 'AppBackend' });

/**
 * Points rayfin at this install's app item before `rayfin up`. Rayfin reuses any app item named
 * like the project, so when nothing is recorded this creates the install's own item under a free
 * name and records it first. A deploy that fails part way then still leaves it recorded.
 * @param {Ctx} ctx
 * @param {string} dir
 * @param {string} ws
 * @param {AppSlot} [slot]
 */
async function claimAppItem(ctx, dir, ws, { app, key } = mainSlot(ctx)) {
  const { config, api } = ctx;
  const fa = app;
  const file = join(dir, 'rayfin', '.deployments.json');
  const registry = readJson(file) ?? {};
  registry.deployments ??= {};
  const save = () => {
    mkdirSync(join(dir, 'rayfin'), { recursive: true });
    writeFileSync(file, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  };
  /** @param {string} id */
  const exists = (id) => api.fabric.getItem(ws, id).then(
    () => true,
    (err) => (err instanceof HttpError && err.status === 404 ? false : Promise.reject(err)),
  );
  /** @param {string} id */
  const record = (id) => {
    const key = deploymentKey(config.fabric.workspaceName ?? '') || ws;
    registry.deployments[key] = { fabricItemId: id, fabricWorkspaceId: ws, fabricTenantId: ctx.user.tenantId };
    registry.active = key;
    save();
  };

  const recorded = findDeployment(registry, ws);
  // An app found by its ID is this install's, so a pending entry left by a run that stopped
  // between saving the deployment and the install record no longer applies.
  const settled = () => {
    if (!config.fabric.pendingItems?.[key]) return;
    clearPending(config.fabric, key);
    ctx.save();
  };
  if (fa.itemId && (await exists(fa.itemId))) {
    if (recorded?.fabricItemId !== fa.itemId) record(fa.itemId);
    settled();
    return;
  }
  if (recorded?.fabricItemId) {
    if (await exists(recorded.fabricItemId)) {
      settled();
      return;
    }
    delete registry.deployments[recorded.key];
    if (registry.active === recorded.key) delete registry.active;
    save();
  }

  const identity = appIdentity(dir);
  if (fa === config.fabricApp) identity.name = mainAppName(config, dir);
  const apps = await api.fabric.listItems(ws, 'AppBackend');
  const clash = clashingApp(apps, identity);
  const made = await createItem(ctx, key, 'AppBackend', identity.name, apps, (name, ref) => api.fabric.createItem(ws, 'AppBackend', name, ref));
  record(made.id);
  ctx.save();
  // createItem notes a clash with the app's own name; this covers one named like the project.
  if (clash && !made.resumed && clash.displayName.toLowerCase() !== identity.name.toLowerCase()) noteRenamed(ctx, clash.displayName, made.name);
}

/**
 * The model aliases the app is built with. Pages for a missing alias stay hidden.
 * @param {import('../config.js').InstallConfig} config
 */
export const appModels = (config) => [
  APP_ALIAS,
  ...(consumptionModelDeployed(config) ? [CONSUMPTION_ALIAS] : []),
  ...(agentEvaluatorModelDeployed(config) ? [EVALUATOR_ALIAS] : []),
  ...(a365UsageOn(config) && a365CoreModelDeployed(config) ? [A365_ALIAS] : []),
  ...(config.target !== 'azure' && config.businessOutcomes?.enabled && config.businessOutcomes.model ? [BUSINESS_OUTCOMES_ALIAS] : []),
];

/** Pages each optional alias adds to the app. */
const ALIAS_PAGES = { [CONSUMPTION_ALIAS]: 'credit consumption', [EVALUATOR_ALIAS]: 'agent evaluation', [A365_ALIAS]: 'A365 credits and agents', [BUSINESS_OUTCOMES_ALIAS]: 'business outcomes' };

/**
 * Gives the app item its name (see `mainAppName`) when it still has Rayfin's default (the app id), the name in
 * `rayfin.yml` or a name the app shipped under before. A name the customer chose is left alone.
 * @param {Ctx} ctx
 * @param {string} ws
 * @param {string} itemId
 * @param {string} current
 * @returns {Promise<string>} The item's name afterwards.
 */
async function nameApp(ctx, ws, itemId, current) {
  const dir = ctx.sources.appDir;
  const rayfinYml = dir ? readText(join(dir, 'rayfin', 'rayfin.yml')) : null;
  const built = yamlValue(rayfinYml, 'name');
  const wanted = built && mainAppName(ctx.config, dir);
  if (!wanted || current === wanted || ![yamlValue(rayfinYml, 'id'), built, ...FORMER_APP_NAMES].includes(current)) return current;
  try {
    await ctx.api.fabric.renameItem(ws, itemId, wanted);
  } catch (err) {
    ctx.ui.warn(`Couldn't rename the app "${current}" to "${wanted}": ${err instanceof Error ? err.message : err}`);
    return current;
  }
  if (current !== yamlValue(rayfinYml, 'id')) ctx.ui.ok(`Renamed the app "${current}" to "${wanted}"`);
  return wanted;
}

/**
 * Why the app needs rebuilding, e.g. "add the credit consumption pages".
 * @param {string[]} before
 * @param {string[]} after
 */
export function pagesChange(before, after) {
  const added = after.filter((a) => !before.includes(a)).map((a) => ALIAS_PAGES[/** @type {keyof typeof ALIAS_PAGES} */ (a)]).filter(Boolean);
  const removed = before.filter((a) => !after.includes(a)).map((a) => ALIAS_PAGES[/** @type {keyof typeof ALIAS_PAGES} */ (a)]).filter(Boolean);
  const pages = (/** @type {string[]} */ p) => `the ${p.join(' and ')} pages`;
  return [added.length ? `add ${pages(added)}` : '', removed.length ? `remove ${pages(removed)}` : ''].filter(Boolean).join(' and ') || 'match its models';
}

/**
 * Deploys the app unless it is already there, deployed by this installer version with the same models.
 * @param {Ctx} ctx
 */
export async function ensureFabricApp(ctx) {
  const { ui, config, api } = ctx;
  const fa = config.fabricApp;
  if (fa.itemId) {
    const ws = /** @type {string} */ (config.fabric.workspaceId);
    const item = await api.fabric.getItem(ws, fa.itemId).catch((err) => (err instanceof HttpError && err.status === 404 ? null : Promise.reject(err)));
    if (item) {
      // The model, notebooks and pipeline are this version's once this run has deployed them, so an app another
      // version deployed, older or newer, may not match them. Records from before 0.6.8 have no version.
      const version = installerVersion();
      const versionChanged = fa.installerVersion !== version;
      const pagesChanged = (fa.models ?? [APP_ALIAS]).join(',') !== appModels(config).join(',');
      // A prebuilt app reads its models and currency when it loads, so it only needs deploying.
      const prebuilt = !!ctx.sources.appDir && isPrebuilt(ctx.sources.appDir);
      const currencyChanged = prebuilt && !!config.reporting && reportingKey(fa.reporting) !== reportingKey(config.reporting);
      const accessChanged = accessKey(fa.access) !== accessKey(publicAccess(config));
      const outcomesChanged = JSON.stringify(fa.businessOutcomes) !== JSON.stringify(config.businessOutcomes);
      const changed = versionChanged || pagesChanged || currencyChanged || accessChanged || outcomesChanged;
      const again = prebuilt ? 'Deploy it again?' : 'Build and deploy it again?';
      const why = [
        versionChanged
          ? fa.installerVersion && laterVersion(fa.installerVersion, version)
            ? `take it back from ${fa.installerVersion} to this version`
            : 'update it to this version'
          : '',
        pagesChanged ? pagesChange(fa.models ?? [APP_ALIAS], appModels(config)) : '',
        currencyChanged ? `show the Value page in ${config.reporting?.currency}` : '',
        accessChanged ? 'show who can view it and how to share it' : '',
        outcomesChanged ? 'show the current business measurement plan and source model' : '',
      ].filter(Boolean).join(' and ');
      const question = changed
        ? `The app "${item.displayName}" needs ${prebuilt ? 'redeploying' : 'rebuilding'} to ${why}. ${again}`
        : `The app "${item.displayName}" is deployed. ${again}`;
      if (!(await ui.confirm(question, changed))) {
        const name = await keepAppName(ctx, ws, item);
        ui.ok(`App ${name} is in place`);
        return;
      }
    } else {
      ui.warn(`The app ${fa.name ?? fa.itemId} was deleted. Deploying it again.`);
      delete fa.itemId;
    }
  }
  await deployApp(ctx);
}

/** @param {import('../currency.js').ReportingConfig | undefined} r */
const reportingKey = (r) => (r ? `${r.currency}:${r.exchangeRate ?? ''}` : '');

/** @param {Record<string, string | boolean> | undefined} a */
const accessKey = (a) => (a ? JSON.stringify(Object.keys(a).sort().map((k) => [k, a[k]])) : '');

/**
 * Renames a deployed app that still has an old name, without rebuilding it.
 * @param {Ctx} ctx
 */
export async function ensureAppName(ctx) {
  const { config, api } = ctx;
  const ws = config.fabric.workspaceId;
  if (!config.fabricApp.itemId || !ws) return;
  const item = await api.fabric.getItem(ws, config.fabricApp.itemId).catch(() => null);
  if (item) await keepAppName(ctx, ws, item);
}

/**
 * @param {Ctx} ctx
 * @param {string} ws
 * @param {{ id: string, displayName: string }} item
 * @returns {Promise<string>}
 */
async function keepAppName(ctx, ws, item) {
  const fa = ctx.config.fabricApp;
  const name = await nameApp(ctx, ws, item.id, item.displayName);
  if (name !== fa.name) {
    fa.name = name;
    ctx.save();
  }
  return name;
}

/**
 * Deploys the app. Leaves a developer's checkout pointing where it pointed before when it
 * was already set up for another workspace.
 * @param {Ctx} ctx
 */
export async function deployApp(ctx) {
  const { ui, config, api, sources } = ctx;
  const fa = config.fabricApp;
  const dir = sources.appDir;
  const ws = /** @type {string} */ (config.fabric.workspaceId);
  const modelId = config.semanticModel.id;
  if (!dir) throw new Error('This checkout has no "app" folder to deploy.');
  if (!modelId) throw new Error('The app needs the semantic model. Deploy it first.');
  if (!nodeVersionOk()) throw new Error(`Building the app needs Node.js ${MIN_NODE.join('.')} or later; this is ${process.versions.node}.`);

  const models = appModels(config);
  const prebuilt = isPrebuilt(dir);
  const { record, profile } = prebuilt ? await deployPrebuilt(ctx, dir, ws, models) : await buildAndDeploy(ctx, dir, ws, models);

  const item = await api.fabric.getItem(ws, record.fabricItemId).catch(() => null);
  const name = item ? await nameApp(ctx, ws, record.fabricItemId, item.displayName) : mainAppName(config, dir);
  Object.assign(fa, {
    enabled: true,
    itemId: record.fabricItemId,
    name,
    url: record.fabricDeepLink ?? record.hostingUrl,
    profile,
    models,
    deployedAt: record.deployedAt ?? ctx.now().toISOString(),
    installerVersion: installerVersion(),
  });
  if (prebuilt && config.reporting) fa.reporting = { ...config.reporting };
  const access = publicAccess(config);
  if (access) fa.access = access;
  else delete fa.access;
  if (config.businessOutcomes) fa.businessOutcomes = parseBusinessOutcomes(config.businessOutcomes);
  else delete fa.businessOutcomes;
  ctx.save();
  ui.ok(`Deployed the app "${name}"`);
}

/**
 * After this run's app step failed: when the app has been deployed since, by deploy-app or Redeploy run while
 * this run waited on the first load. Saving merges their record in. Only a new deployment to the same workspace,
 * from after the step started, counts.
 * @param {import('../config.js').InstallConfig} config
 * @param {{ since: number, workspaceId?: string, deployedAt?: string }} step  When the step started, the workspace,
 *   and the app's deployedAt once it had failed.
 * @returns {string | undefined} When it was deployed.
 */
export function appDeployedSince(config, step) {
  const fa = config.fabricApp;
  if (!fa?.enabled || !fa.itemId || !fa.deployedAt || fa.deployedAt === step.deployedAt) return undefined;
  if (!step.workspaceId || config.fabric?.workspaceId !== step.workspaceId) return undefined;
  const at = Date.parse(fa.deployedAt);
  return Number.isFinite(at) && at >= step.since ? fa.deployedAt : undefined;
}

/**
 * Builds the app from source with the customer's models and deploys it.
 * @param {Ctx} ctx
 * @param {string} dir
 * @param {string} ws
 * @param {string[]} models
 */
async function buildAndDeploy(ctx, dir, ws, models) {
  const { ui, config } = ctx;
  const fa = config.fabricApp;
  const modelId = /** @type {string} */ (config.semanticModel.id);
  const run = ctx.runner ?? defaultRunner;

  if (!existsSync(join(dir, RAYFIN_CLI)) || !existsSync(join(dir, DATA_CLI))) {
    ui.info('Installing the app\'s build tools (npm ci). This takes a few minutes the first time.');
    const res = await run('npm ci --no-audit --no-fund', [], { cwd: dir, shell: true, inherit: true });
    if (res.code) throw new Error(`"npm ci" failed in ${dir}.`);
  }

  /** @param {string[]} args */
  const data = async (...args) => {
    const res = await run(process.execPath, [join(dir, DATA_CLI), ...args], { cwd: dir });
    if (res.code) throw new Error(`fabric-app-data ${args[0]} failed: ${res.output.trim().slice(-800)}`);
  };

  const yamlFile = join(dir, 'fabric.yaml');
  const deploymentsFile = join(dir, 'rayfin', '.deployments.json');
  const envFile = join(dir, 'rayfin', '.env');
  const before = { profile: yamlValue(readText(yamlFile), 'activeProfile'), deployments: readJson(deploymentsFile), env: readText(envFile) };
  const previous = before.deployments?.deployments?.[before.deployments?.active];
  const restore = !!previous && String(previous.fabricWorkspaceId).toLowerCase() !== ws.toLowerCase();

  const profile = profileName(ws);
  await data('add', 'semanticModel', APP_ALIAS, '--workspace', ws, '--item', modelId, '--profile', profile);
  for (const [alias, id] of /** @type {const} */ ([
    [CONSUMPTION_ALIAS, config.consumption.model.id],
    [EVALUATOR_ALIAS, config.agentEvaluator.model.id],
    [A365_ALIAS, config.a365?.model?.id],
  ])) {
    if (models.includes(alias)) {
      await data('add', 'semanticModel', alias, '--workspace', ws, '--item', /** @type {string} */ (id), '--profile', profile);
    } else if (fa.models?.includes(alias)) {
      await data('remove', alias, '--profile', profile).catch(() => {});
    }
  }

  // The app reads its modules and viewer access from fabric.config.json, as the prebuilt app does.
  // Vite copies public/ into the build; the file comes out again afterwards so the checkout stays clean.
  const publicDir = join(dir, PREBUILT_STATIC);
  const configFile = join(publicDir, FABRIC_CONFIG);
  const hadPublic = existsSync(publicDir);
  const hadConfig = readText(configFile);
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(configFile, `${JSON.stringify(fabricConfigFile(config, ws, models), null, 2)}\n`, 'utf8');

  try {
    await data('use', profile, '-o', GENERATED);
    ui.info(`Building and deploying the app. ${signInNote(ctx)}`);
    return { record: await rayfinUp(ctx, dir, ws), profile };
  } finally {
    if (hadConfig !== null) writeFileSync(configFile, hadConfig, 'utf8');
    else rmSync(configFile, { force: true });
    if (!hadPublic && existsSync(publicDir) && !readdirSync(publicDir).length) rmSync(publicDir, { recursive: true, force: true });
    if (restore) {
      if (before.profile && before.profile !== profile) await data('use', before.profile, '-o', GENERATED).catch(() => {});
      const now = readJson(deploymentsFile);
      if (now) writeFileSync(deploymentsFile, `${JSON.stringify({ ...now, active: before.deployments.active }, null, 2)}\n`, 'utf8');
      if (before.env !== null) writeFileSync(envFile, before.env, 'utf8');
      ui.note(`Put this checkout back on the "${before.deployments.active}" deployment and the "${before.profile}" profile.`);
    }
  }
}

/**
 * Deploys the app the installer download ships already built. It reads its models from a
 * `fabric.config.json` deployed next to it. Each installer version unpacks a fresh copy, so
 * what Rayfin records about the deployment lives in the install record between runs: without
 * it, Rayfin would create a second app rather than update the first.
 * @param {Ctx} ctx
 * @param {string} dir
 * @param {string} ws
 * @param {string[]} models
 */
async function deployPrebuilt(ctx, dir, ws, models) {
  ctx.ui.info(`Deploying the app. ${signInNote(ctx)}`);
  return { record: await deployPrebuiltApp(ctx, dir, ws, { ...mainSlot(ctx), body: fabricConfigFile(ctx.config, ws, models) }), profile: undefined };
}

/**
 * Gives a prebuilt app another one's deploy tools through a link, so the download carries them once.
 * Keep both apps in the same unpacked download: deleting it then can't reach past it through the link.
 * Returns the link it made, or undefined when `dir` already has its tools.
 * @param {string} dir
 * @param {string} from
 */
export function shareTools(dir, from) {
  if (existsSync(join(dir, RAYFIN_CLI))) return undefined;
  if (!existsSync(join(from, RAYFIN_CLI))) throw new Error(`The app in ${from} is missing its deploy tools. Download the installer again.`);
  const link = join(dir, 'node_modules');
  if (lstatSync(link, { throwIfNoEntry: false })) unlinkSync(link);
  symlinkSync(join(from, 'node_modules'), link, 'junction');
  return link;
}

/**
 * Deploys a prebuilt Fabric App folder with `body` as its `fabric.config.json`, keeping what Rayfin
 * records in `slot.app.rayfin` so the next run updates the same item.
 * @param {Ctx} ctx
 * @param {string} dir
 * @param {string} ws
 * @param {AppSlot & { body: object }} slot
 */
export async function deployPrebuiltApp(ctx, dir, ws, { app: fa, key, body }) {
  if (!existsSync(join(dir, RAYFIN_CLI))) throw new Error(`The app in ${dir} is missing its deploy tools. Download the installer again.`);

  writeFileSync(join(dir, PREBUILT_STATIC, FABRIC_CONFIG), `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  const deploymentsFile = join(dir, 'rayfin', '.deployments.json');
  const envFile = join(dir, 'rayfin', '.env');
  writeOrRemove(deploymentsFile, fa.rayfin?.deployments ? `${JSON.stringify(fa.rayfin.deployments, null, 2)}\n` : null);
  writeOrRemove(envFile, fa.rayfin?.env ?? null);

  try {
    return await rayfinUp(ctx, dir, ws, { app: fa, key });
  } finally {
    // Kept even when the deploy fails part way, so the next run updates any item it created.
    const deployments = readJson(deploymentsFile);
    if (deployments) {
      const env = readText(envFile);
      fa.rayfin = { deployments, ...(env ? { env } : {}) };
      ctx.save();
    }
  }
}

/**
 * The `fabric.config.json` a prebuilt app reads its semantic models from.
 * @param {import('../config.js').InstallConfig} config
 * @param {string} ws
 * @param {string[]} models
 */
export function fabricConfigFile(config, ws, models) {
  /** @type {Record<string, string | undefined>} */
  const ids = {
    [APP_ALIAS]: config.semanticModel.id,
    [CONSUMPTION_ALIAS]: config.consumption.model.id,
    [EVALUATOR_ALIAS]: config.agentEvaluator.model.id,
    [A365_ALIAS]: config.a365?.model?.id,
  };
  /** @type {{ semanticModels: Record<string, { workspaceId: string, itemId: string | undefined }>, modules?: Record<string, boolean>, reporting?: import('../currency.js').ReportingConfig, businessOutcomes?: import('../business-outcomes.js').BusinessOutcomesConfig, access?: Record<string, string | boolean>, ask?: { workspaceId: string, itemId: string } }} */
  const body = { semanticModels: Object.fromEntries(models.filter((alias) => alias !== BUSINESS_OUTCOMES_ALIAS).map((alias) => [alias, { workspaceId: ws, itemId: ids[alias] }])) };
  const outcomes = parseBusinessOutcomes(config.businessOutcomes);
  if (config.target !== 'azure' && outcomes) {
    body.businessOutcomes = outcomes;
    if (outcomes.enabled && outcomes.model) body.semanticModels[BUSINESS_OUTCOMES_ALIAS] = { ...outcomes.model };
  }
  if (config.modules) {
    body.modules = {
      ...Object.fromEntries(
        ['m365Activity', 'agent365', 'productFeedback', 'consumption', 'agentEvaluator', 'defender'].map((id) => [id, Boolean(config.modules[id])]),
      ),
      resourceGraph: config.dataSources?.resourceGraph === 'api',
      azureAi: azureAiOn(config),
      // The main model reads the A365 tables; the app words its pages for that.
      ...(a365UsageOn(config) ? { vivaUsage: true } : {}),
      // Opt-in lists of individual people in A365 breakdowns.
      ...(a365UsageOn(config) && config.a365?.personDetail ? { personDetail: true } : {}),
    };
  }
  if (config.reporting) body.reporting = { ...config.reporting };
  const access = publicAccess(config);
  if (access) body.access = access;
  const da = config.dataAgent;
  if (da?.id && da.enabled !== false && da.capacityOk !== false) body.ask = { workspaceId: ws, itemId: da.id };
  return body;
}

/**
 * The sign-in Rayfin saved last time it signed in on this PC, from its `auth.json`.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ identityType?: string, tenantId?: string, userPrincipalName?: string } | null}
 */
export function rayfinSignIn(env = process.env) {
  return readJson(join(env.RAYFIN_CONFIG_DIR || join(homedir(), '.rayfin'), 'auth.json'));
}

/**
 * Whether Rayfin's saved sign-in is someone other than the person running the installer. Rayfin
 * reuses it without asking, even with `--tenant`, so `up` would run as them and not find the workspace.
 * @param {ReturnType<typeof rayfinSignIn>} saved
 * @param {{ upn?: string, tenantId: string }} user
 */
export const rayfinSignedInAsOther = (saved, user) =>
  !!saved && (
    saved.identityType === 'service_principal' ||
    String(saved.tenantId ?? '').toLowerCase() !== String(user.tenantId).toLowerCase() ||
    (!!saved.userPrincipalName && !!user.upn && saved.userPrincipalName.toLowerCase() !== user.upn.toLowerCase())
  );

/**
 * Whether `rayfin up` gets the installer's Fabric token rather than signing in itself. Every call
 * `up` makes is to Fabric. In Azure Cloud Shell Rayfin's own sign-in would wait for a browser that
 * can't open; elsewhere it would deploy as whoever it last signed in as when that's someone else.
 * Otherwise Rayfin signs in itself and keeps that sign-in between runs.
 * @param {Ctx} ctx
 * @param {NodeJS.ProcessEnv} [env]
 * @param {ReturnType<typeof rayfinSignIn>} [saved]
 */
const usesInstallerToken = (ctx, env = process.env, saved = rayfinSignIn(env)) =>
  !env.RAYFIN_TOKEN && !!ctx.getToken && (inCloudShell(env) || rayfinSignedInAsOther(saved, ctx.user));

/**
 * The environment `rayfin up` runs in.
 * @param {Ctx} ctx
 * @param {NodeJS.ProcessEnv} [env]
 * @param {ReturnType<typeof rayfinSignIn>} [saved]  Rayfin's saved sign-in; read from disk when left out.
 * @returns {Promise<NodeJS.ProcessEnv | undefined>}  undefined to run with the installer's own environment.
 */
export async function rayfinEnv(ctx, env = process.env, saved = rayfinSignIn(env)) {
  if (!usesInstallerToken(ctx, env, saved) || !ctx.getToken) return undefined;
  return { ...env, RAYFIN_TOKEN: await ctx.getToken('fabric'), RAYFIN_TENANT_ID: ctx.user.tenantId };
}

/**
 * What `rayfin up` asks of the person running the installer.
 * @param {Ctx} ctx
 */
export const signInNote = (ctx) => (usesInstallerToken(ctx) ? 'It uses your installer sign-in.' : 'A browser window may open for sign-in.');

/**
 * Runs `rayfin up` in the app folder and returns the deployment it recorded for the workspace.
 * @param {Ctx} ctx
 * @param {string} dir
 * @param {string} ws
 * @param {AppSlot} [slot]
 */
async function rayfinUp(ctx, dir, ws, slot = mainSlot(ctx)) {
  const run = ctx.runner ?? defaultRunner;
  await claimAppItem(ctx, dir, ws, slot);
  const env = await rayfinEnv(ctx);
  const res = await run(process.execPath, [join(dir, RAYFIN_CLI), 'up', '--tenant', ctx.user.tenantId, '--workspace-id', ws, '--yes'], { cwd: dir, inherit: true, ...(env ? { env } : {}) });
  if (res.code) {
    throw new Error(env && inCloudShell()
      ? 'The app\'s deploy tool failed. Its output is above. It ran with your installer sign-in\'s Fabric token. If Fabric turned that down, the rest of the set-up is done: copy the install record to a Windows PC and run deploy-app there, with the exe or the PowerShell command.'
      : env
        ? 'The app\'s deploy tool failed. Its output is above. It ran with your installer sign-in\'s Fabric token, because the deploy tool was signed in as someone else.'
        : 'The app\'s deploy tool failed. Its output is above.');
  }
  const record = findDeployment(readJson(join(dir, 'rayfin', '.deployments.json')), ws);
  if (!record?.fabricItemId) throw new Error('The app deployed, but its deploy tool didn\'t record the item it created.');
  return record;
}

/**
 * @param {string} file
 * @param {string | null} text  `null` removes the file.
 */
function writeOrRemove(file, text) {
  if (text !== null) writeFileSync(file, text, 'utf8');
  else rmSync(file, { force: true });
}
