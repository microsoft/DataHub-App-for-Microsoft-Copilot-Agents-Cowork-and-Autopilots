// @ts-check
/**
 * The optional extra apps: Consumption Central, a Fabric App on the credit consumption model, and
 * Agent Monitor, a managed app in a Power Platform environment. Both are off unless picked, and
 * neither stops the rest of the install when it can't go live.
 */
import { HttpError } from '../http.js';
import { commandLine } from '../launch.js';
import { appIdentity, deployPrebuiltApp, fabricConfigFile, installerVersion, shareTools, signInNote } from './app.js';
import { chooseEnvironment } from './flows.js';
import { cliBin, createCli, MIN_NODE, nodeOk } from './agent-monitor-app/cli.js';
import { defaultWorkDir, deployTheApp } from './agent-monitor-app/flow.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** @typedef {import('../install.js').Ctx} Ctx */

/** The alias Consumption Central reads the credit consumption model under. */
const CC_ALIAS = 'cc';

/**
 * Why Consumption Central can't be picked, or undefined.
 * @param {import('../config.js').InstallConfig} config
 */
export const whyNoConsumptionCentral = (config) =>
  config.target === 'azure' ? 'Fabric only'
    : !config.modules.consumption ? 'Needs credit consumption'
      : config.semanticModel.enabled === false ? 'Needs the semantic model'
        : undefined;

/** Why Agent Monitor can't be picked, or undefined. */
export const whyNoAgentMonitor = (version = process.versions.node) => (nodeOk(version) ? undefined : `Needs Node.js ${MIN_NODE}`);

/**
 * Asks which extra apps to add. Off by default; an answer from before is kept.
 * @param {Ctx} ctx
 */
export async function planExtraApps(ctx) {
  const { ui, config, sources } = ctx;
  const xa = config.extraApps;
  if (!sources.ccAppDir && !sources.amAppDir) return;
  const ccWhy = whyNoConsumptionCentral(config);
  const amWhy = whyNoAgentMonitor();
  ui.heading('Extra apps (optional)');
  const picked = await ui.checkbox('Add any extra apps? Leave both unticked to skip.', [
    ...(sources.ccAppDir
      ? [{ name: 'Consumption Central', value: 'cc', description: 'Copilot credit spend by agent, team and person.', checked: !ccWhy && !!xa.consumptionCentral.enabled, ...(ccWhy ? { disabled: ccWhy } : {}) }]
      : []),
    ...(sources.amAppDir
      ? [{ name: 'Agent Monitor', value: 'am', description: 'Every agent in the tenant, with its risk. Goes in a Power Platform environment.', checked: !amWhy && !!xa.agentMonitor.enabled, ...(amWhy ? { disabled: amWhy } : {}) }]
      : []),
  ]);
  if (sources.ccAppDir) xa.consumptionCentral.enabled = picked.includes('cc');
  if (sources.amAppDir) xa.agentMonitor.enabled = picked.includes('am');
  if (xa.agentMonitor.enabled) await pickAgentMonitorEnvironment(ctx);
}

/**
 * The Power Platform environment Agent Monitor goes in: the flows' one, or the default.
 * @param {Ctx} ctx
 */
async function pickAgentMonitorEnvironment(ctx) {
  const { ui, config } = ctx;
  const am = config.extraApps.agentMonitor;
  const env = await chooseEnvironment(ctx, 'Which Power Platform environment should Agent Monitor go in?', am.environment, config.uploads.flowEnvironment);
  if (env?.id) {
    am.environment = { url: env.url, id: env.id, ...(env.name ? { name: env.name } : {}) };
    return;
  }
  if (!am.environment) {
    am.enabled = false;
    ui.warn('Couldn\'t find a Power Platform environment for Agent Monitor, so it\'s left out.');
  }
}

/**
 * The extra apps' line in the plan, or undefined when none is picked.
 * @param {import('../config.js').InstallConfig} config
 */
export function extraAppsSummary(config) {
  const xa = config.extraApps;
  const names = [
    xa.consumptionCentral.enabled ? 'Consumption Central' : '',
    xa.agentMonitor.enabled ? `Agent Monitor${xa.agentMonitor.environment?.name ? ` (in ${xa.agentMonitor.environment.name})` : ''}` : '',
  ].filter(Boolean);
  return names.length ? names.join(', ') : undefined;
}

/**
 * The `fabric.config.json` Consumption Central reads: the credit consumption model, and which
 * Studio and Azure sources feed it.
 * @param {import('../config.js').InstallConfig} config
 * @param {string} ws
 */
export function consumptionCentralConfig(config, ws) {
  const { semanticModels: _models, ask: _ask, ...rest } = fabricConfigFile(config, ws, []);
  const ds = config.dataSources;
  return {
    app: {
      variant: CC_ALIAS,
      features: {
        studioReports: ds.studioCredits === 'reports',
        studioCredits: ds.studioCredits === 'api' || ds.studioCredits === 'reports',
        azure: ds.azureAi === 'api',
      },
    },
    semanticModels: { [CC_ALIAS]: { workspaceId: ws, itemId: config.consumption.model.id } },
    ...rest,
  };
}

/**
 * Deploys Consumption Central, unless this installer version already did with the same settings.
 * @param {Ctx} ctx
 */
export async function ensureConsumptionCentralApp(ctx) {
  const { ui, config, api, sources } = ctx;
  const cc = config.extraApps.consumptionCentral;
  const dir = sources.ccAppDir;
  const ws = config.fabric.workspaceId;
  if (!dir) throw new Error('This installer has no Consumption Central app. Download the installer again.');
  if (!ws || !config.consumption.model.id) throw new Error('Consumption Central needs the credit consumption model. Turn on credit consumption first.');
  const body = consumptionCentralConfig(config, ws);
  const signature = JSON.stringify(body);
  if (cc.itemId && cc.installerVersion === installerVersion() && cc.signature === signature) {
    const item = await api.fabric.getItem(ws, cc.itemId).catch((err) => (err instanceof HttpError && err.status === 404 ? null : Promise.reject(err)));
    if (item) {
      ui.ok(`Consumption Central is up to date${cc.url ? `: ${cc.url}` : ''}`);
      return;
    }
  }
  ui.info(`Deploying Consumption Central. ${signInNote(ctx)}`);
  // It ships without its own copy of the DataHub App's deploy tools.
  if (sources.appDir) shareTools(dir, sources.appDir);
  const record = await deployPrebuiltApp(ctx, dir, ws, { app: cc, key: 'ConsumptionCentralApp', body });
  Object.assign(cc, {
    enabled: true,
    itemId: record.fabricItemId,
    name: appIdentity(dir).name,
    url: record.fabricDeepLink ?? record.hostingUrl,
    deployedAt: record.deployedAt ?? ctx.now().toISOString(),
    installerVersion: installerVersion(),
    signature,
  });
  ctx.save();
  ui.ok(`Deployed Consumption Central${cc.url ? `: ${cc.url}` : ''}`);
}

/**
 * Deploys Agent Monitor and shares it with the viewer group. An admin setting that's off stops
 * only this step, with who turns it on.
 * @param {Ctx} ctx
 * @param {{ run?: import('./agent-monitor-app/cli.js').RunCli, workDir?: string }} [o]  For tests.
 * @returns {Promise<import('./agent-monitor-app/flow.js').DeployOutcome>}
 */
export async function ensureAgentMonitorApp(ctx, o = {}) {
  const { ui, config, sources } = ctx;
  const am = config.extraApps.agentMonitor;
  const dir = sources.amAppDir;
  if (!dir) throw new Error('This installer has no Agent Monitor app. Download the installer again.');
  const why = whyNoAgentMonitor();
  if (why) throw new Error(`Agent Monitor needs Node.js ${MIN_NODE} or later; this is ${process.versions.node}.`);
  if (!am.environment?.id) throw new Error(`Pick Agent Monitor's environment first: run "${commandLine('deploy-apps')}".`);
  const cliDir = join(dir, 'cli');
  if (!o.run && !existsSync(cliBin(cliDir))) throw new Error('The installer is missing the managed apps CLI. Download the installer again.');
  const run = o.run ?? createCli({ cliDir }).run;
  return deployTheApp({
    ui,
    app: am,
    upn: ctx.user.upn,
    save: ctx.save,
    run,
    dist: join(dir, 'dist'),
    workDir: o.workDir ?? defaultWorkDir(),
    ...(config.access?.groupId ? { viewerGroup: config.access.groupId } : {}),
  });
}

/**
 * Which extra apps this run deploys: picked, and shipped with this installer.
 * @param {Ctx} ctx
 */
export function extraAppsWanted(ctx) {
  const { config, sources } = ctx;
  const xa = config.extraApps;
  return {
    consumptionCentral: !!xa.consumptionCentral.enabled && !!sources.ccAppDir && !whyNoConsumptionCentral(config),
    agentMonitor: !!xa.agentMonitor.enabled && !!sources.amAppDir,
  };
}

/**
 * Consumption Central, without stopping the install when it fails.
 * @param {Ctx} ctx
 * @returns {Promise<boolean>}  Whether it's live.
 */
export async function tryConsumptionCentral(ctx) {
  try {
    await ensureConsumptionCentralApp(ctx);
    return true;
  } catch (err) {
    ctx.ui.fail(`Consumption Central wasn't deployed: ${/** @type {Error} */ (err).message}`);
    ctx.ui.info(`Fix the problem, then run "${commandLine('deploy-apps')}".`);
    return false;
  }
}

/**
 * Agent Monitor, without stopping the install when it can't go live.
 * @param {Ctx} ctx
 * @returns {Promise<boolean>}  Whether it's live.
 */
export async function tryAgentMonitor(ctx) {
  try {
    const out = await ensureAgentMonitorApp(ctx);
    return out.state === 'current' || out.state === 'deployed';
  } catch (err) {
    ctx.ui.fail(`Agent Monitor wasn't deployed: ${/** @type {Error} */ (err).message}`);
    ctx.ui.info(`Fix the problem, then run "${commandLine('deploy-apps')}".`);
    return false;
  }
}
