// @ts-check
/**
 * A365 Core (preview, Fabric only): a Dataflow Gen2 reads the Agent 365 Business Analytics exports
 * from Viva Insights into the Lakehouse, the A365 Core notebook joins them to org data, and a separate
 * Import model reads the result. Off unless selected; nothing else changes.
 */
import { semanticModelDefinition } from '../clients/fabric.js';
import { a365UsageOn, API_EDITION_NAME, VIVA_EDITION_NAME } from '../catalog.js';
import { A365_DATAFLOW_NAME } from '../config.js';
import { rlsOn } from '../transform/access.js';
import { A365_EXPORT_IDS, A365_EXPORTS, a365DataflowDefinition, a365DataflowSignature, a365Exports } from '../transform/a365-dataflow.js';
import { isVivaId } from '../transform/dataflow.js';
import { buildA365CoreModel, buildA365FullModel, loadA365CoreModel, loadTemplateModel, PBISM } from '../transform/model.js';
import { DATAFLOW_GUIDE, STAGING_ITEMS_NOTE } from './consumption.js';
import { a365DataflowOn, createItem } from './fabric.js';
import { bindModel, deployModel, waitForSqlEndpoint } from './model.js';

/** @typedef {import('../install.js').Ctx} Ctx */
/** @typedef {import('../config.js').InstallConfig} InstallConfig */

/** @param {InstallConfig} config */
export const a365CoreOn = (config) => config.target !== 'azure' && !!config.modules.a365Core;

/** @param {Ctx} ctx */
export const a365CoreModelWanted = ({ config, sources }) => a365CoreOn(config) && !!config.semanticModel.enabled && !!sources.a365CoreModelFile;

/** The main DataHub App dashboard on the A365 Core tables. @param {Ctx} ctx */
export const a365FullModelWanted = ({ config, sources }) => a365CoreOn(config) && !!config.semanticModel.enabled && !!sources.a365FullModelFile;

/**
 * A365 Core is Fabric only, needs org data, and has no org-scoped access yet. With A365 as the usage
 * source there's no audit load, so M365 Usage Analytics, which reads the audit log, can't run.
 * @param {InstallConfig} config
 */
export function validateA365CoreTarget(config) {
  const on = config.modules.a365Core || config.dataSources?.a365Core === 'api';
  if (!on) return;
  if (config.target === 'azure') throw new Error('A365 Core is Fabric only. Set its data source to Skip before using the Azure target.');
  if (rlsOn(config)) throw new Error('A365 Core doesn\'t support org-scoped access yet. Turn org-scoped access off, or set A365 Core to Skip.');
  if (config.modules.orgData === false) throw new Error('A365 Core needs org data (Entra ID) to map people. Turn org data on, or set A365 Core to Skip.');
  if (a365UsageOn(config) && config.modules.m365Usage) throw new Error(`M365 Usage Analytics reads the audit log, which ${VIVA_EDITION_NAME} doesn't load. Set M365 Usage Analytics to Skip.`);
}

/** Nothing is deployed yet, so the version can still be chosen. @param {InstallConfig} config */
export const isNewInstall = (config) => !config.semanticModel.id && !config.fabric.pipelineId;

const VERSION_FIXED = `This install is ${VIVA_EDITION_NAME}, which needs A365 Core. The edition can't be changed on an existing install; install into a new workspace instead.`;

/**
 * The DataHub App edition: Copilot and agent usage from the audit log, or from the A365 exports. Both
 * read the same optional APIs. Chosen once, on a new Fabric install; an update never switches it.
 * @param {Ctx} ctx
 */
export async function planVersion(ctx) {
  const { ui, config } = ctx;
  if (config.target === 'azure' || !isNewInstall(config)) return;
  ui.heading('DataHub App edition');
  ui.note(`${API_EDITION_NAME}: Copilot and agent usage from the Purview audit log. Needs Purview auditing.`);
  ui.note(`${VIVA_EDITION_NAME} (preview, Fabric only): usage from the Agent 365 Business Analytics exports in Viva Insights. Needs an Insights Analyst to create the export queries, and one Dataflow sign-in.`);
  ui.note('Both read the same optional APIs, such as org data, Microsoft 365 activity, Defender and consumption. The edition can\'t be changed later.');
  const version = await ui.select('Which edition?', [
    { name: API_EDITION_NAME, value: 'audit' },
    { name: VIVA_EDITION_NAME, value: 'a365' },
  ], config.a365.replaceAudit === true ? 'a365' : 'audit');
  config.a365.replaceAudit = version === 'a365';
  if (config.a365.replaceAudit) {
    config.dataSources.a365Core = 'api';
    config.dataSources.m365Usage = 'skip';
  }
}

/**
 * Keeps the data sources in line with the version. On a new install, turning A365 Core off picks the
 * audit log version; on an existing A365 install it's refused, because the version is fixed.
 * @param {Pick<Ctx, 'ui' | 'config'>} ctx
 */
export function settleVersion({ ui, config }) {
  if (config.a365?.replaceAudit !== true || config.target === 'azure') return;
  if (config.dataSources.a365Core !== 'api') {
    if (!isNewInstall(config)) throw new Error(VERSION_FIXED);
    config.a365.replaceAudit = false;
    ui.note(`A365 Core is set to Skip, so this install is ${API_EDITION_NAME}.`);
    return;
  }
  if (config.dataSources.m365Usage && config.dataSources.m365Usage !== 'skip' && isNewInstall(config)) {
    config.dataSources.m365Usage = 'skip';
    ui.note(`M365 Usage Analytics reads the audit log, so ${VIVA_EDITION_NAME} leaves it out.`);
  }
}

/** The A365 Dataflow in Fabric, to open and sign in. @param {InstallConfig} config */
export function a365DataflowUrl(config) {
  const ws = config.fabric.workspaceId;
  const id = config.a365?.dataflowId;
  return ws && id ? `https://app.fabric.microsoft.com/groups/${ws}/dataflows-gen2/${id}` : undefined;
}

/** @param {InstallConfig} config @returns {string[]} One step each, to show numbered. */
export function a365SignInSteps(config) {
  const name = config.a365?.dataflowName ?? A365_DATAFLOW_NAME;
  const url = a365DataflowUrl(config);
  return [
    `Open ${name} in ${config.fabric.workspaceName ?? 'the workspace'}${url ? `: ${url}` : ''}.`,
    `Choose Configure connection for Viva Insights and for the Lakehouse (${config.fabric.lakehouseName ?? 'the Lakehouse'}); sign in to each, then Connect.`,
    'Choose Save and wait until it has finished publishing.',
  ];
}

/**
 * Whether the Dataflow was saved with its connections. Its definition lists none until someone signs in.
 * @param {Ctx} ctx
 * @returns {Promise<'bound' | 'unbound' | 'unknown'>}
 */
export async function a365Connections(ctx) {
  const ws = ctx.config.fabric.workspaceId;
  const id = ctx.config.a365?.dataflowId;
  if (!ws || !id) return 'unknown';
  try {
    const parts = await ctx.api.fabric.getDataflowDefinition(ws, id);
    const meta = JSON.parse(parts['queryMetadata.json'] ?? 'null');
    if (!meta || typeof meta !== 'object') return 'unknown';
    const list = Array.isArray(meta.connections) ? meta.connections.map((/** @type {any} */ c) => JSON.stringify(c)) : [];
    const viva = list.some((/** @type {string} */ c) => /viva/i.test(c));
    const lakehouse = list.some((/** @type {string} */ c) => /lakehouse/i.test(c));
    return (viva && lakehouse) || list.length >= 2 ? 'bound' : 'unbound';
  } catch {
    return 'unknown';
  }
}

/**
 * The connections the Dataflow was saved with, so an update keeps its sign-ins. None if it can't be read.
 * @param {Ctx} ctx @param {string} ws @param {string} id
 * @returns {Promise<any[]>}
 */
async function savedConnections(ctx, ws, id) {
  try {
    const meta = JSON.parse((await ctx.api.fabric.getDataflowDefinition(ws, id))['queryMetadata.json'] ?? 'null');
    return Array.isArray(meta?.connections) ? meta.connections : [];
  } catch {
    return [];
  }
}

/**
 * Asks for the Viva Insights partition and the export query IDs, plus the A365 options.
 * Without the two required queries, A365 Core is set to Skip.
 * @param {Ctx} ctx
 */
export async function planA365Core(ctx) {
  const { ui, config } = ctx;
  if (config.dataSources.a365Core !== 'api') return;
  validateA365CoreTarget(config);
  const a = config.a365;
  ui.note('A365 Core reads the Agent 365 Business Analytics exports from Viva Insights. An Insights Analyst creates each export query in Viva Insights with Group by Daily, a rolling Time period (MTD or QTD) and Auto-refresh on, then copies its partition and query IDs from Connect data.');
  ui.note(`Guide: ${DATAFLOW_GUIDE}`);
  const skip = () => {
    config.dataSources.a365Core = 'skip';
    config.modules.a365Core = false;
    ui.note('A365 Core is set to Skip. Run the installer again to add it later.');
    settleVersion(ctx);
  };
  const guid = 'It looks like 00000000-0000-0000-0000-000000000000.';
  const tenant = config.tenantId ?? ctx.user?.tenantId;
  const partition = (await ui.input('Viva Insights partition ID (usually your tenant ID). Leave blank to skip A365 Core.', {
    default: a.partitionId ?? (isVivaId(tenant) ? tenant : ''),
    validate: (v) => !v.trim() || isVivaId(v) || guid,
  })).trim();
  if (!partition) return skip();
  /** @type {typeof a.queries} */
  const queries = {};
  for (const id of A365_EXPORT_IDS) {
    const e = A365_EXPORTS[id];
    const q = (await ui.input(`${e.label} export query ID${e.required ? '' : ' (optional: leave blank to leave it out)'}`, {
      default: a.queries?.[id] ?? '',
      validate: (v) => (!v.trim() && !e.required) || isVivaId(v) || guid,
    })).trim();
    if (q) queries[id] = q;
  }
  a.partitionId = partition;
  a.queries = queries;
  a.identified = await ui.confirm('Is identifiable export (UPN) on for these queries? Leave No for de-identified exports.', a.identified === true);
  const size = Number(await ui.input('Minimum group size for people-level pages (0 shows every group)', {
    default: String(a.minGroupSize ?? 0),
    validate: (v) => (/^\d+$/.test(v.trim()) ? true : 'Enter a whole number, 0 or more.'),
  }));
  a.minGroupSize = Number.isFinite(size) && size > 0 ? Math.floor(size) : 0;
  a.personDetail = await ui.confirm('Let app viewers list individual people in breakdowns? Lists show only when they hold at least the minimum group size (5 or more).', a.personDetail === true);
  const rate = Number(await ui.input('Hourly rate for time-saved value (0 to leave value out)', {
    default: String(a.hourlyRate ?? 0),
    validate: (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? true : 'Enter a number, 0 or more.'),
  }));
  a.hourlyRate = Number.isFinite(rate) && rate > 0 ? rate : 0;
}

/** @param {InstallConfig} config @returns {import('../transform/a365-dataflow.js').A365DataflowOptions} */
const dataflowOptions = (config) => ({
  partitionId: config.a365.partitionId ?? '',
  queries: config.a365.queries ?? {},
  workspaceId: /** @type {string} */ (config.fabric.workspaceId),
  lakehouseId: /** @type {string} */ (config.fabric.lakehouseId),
});

/**
 * Creates the A365 exports Dataflow, or points it at new queries. Its definition is only replaced when
 * the queries change, so the sign-ins saved with it are kept.
 * @param {Ctx} ctx
 */
export async function ensureA365Dataflow(ctx) {
  const { ui, config, api } = ctx;
  if (!a365CoreOn(config) || config.dataSources.a365Core !== 'api') return;
  const a = config.a365;
  const ws = /** @type {string} */ (config.fabric.workspaceId);
  const options = dataflowOptions(config);
  try {
    a365Exports(options);
  } catch (err) {
    ui.warn(`A365 Core needs its Viva Insights IDs: ${/** @type {Error} */ (err).message} Run the installer again to add them.`);
    return;
  }
  const signature = a365DataflowSignature(options);
  let name = a.dataflowName ?? A365_DATAFLOW_NAME;
  try {
    const items = await api.fabric.listItems(ws, 'Dataflow');
    if (a.dataflowId && !items.some((i) => i.id === a.dataflowId)) {
      ui.warn(`${name} was deleted. Creating it again.`);
      delete a.dataflowId;
      delete a.dataflowSignature;
    }
    if (!a.dataflowId) {
      const made = await createItem(ctx, 'Dataflow:a365Core', 'Dataflow', name, items, (n, ref) =>
        api.fabric.createDataflow(ws, n, 'Agent 365 Business Analytics exports from Viva Insights, for DataHub App. The pipeline refreshes it before the A365 Core notebook.', ref));
      name = made.name;
      a.dataflowId = made.id;
      a.dataflowName = name;
      ctx.save();
      ui.ok(`${made.resumed ? 'Found' : 'Created'} Dataflow ${name}`);
    }
    if (a.dataflowSignature === signature) {
      ui.ok(`Dataflow ${name} reads the A365 exports`);
      return;
    }
    await api.fabric.updateDataflow(ws, a.dataflowId, a365DataflowDefinition(name, options, await savedConnections(ctx, ws, a.dataflowId)));
    a.dataflowSignature = signature;
    ctx.save();
    ui.ok(`Dataflow ${name} reads ${a365Exports(options).map((id) => A365_EXPORTS[id].label).join(', ')}`);
  } catch (err) {
    if (!a.dataflowSignature) ui.warn(`Couldn't set up the A365 exports Dataflow (${/** @type {Error} */ (err).message}). Run the installer again to retry.`);
    else ui.warn(`Couldn't update Dataflow ${name} (${/** @type {Error} */ (err).message}). It still reads the last queries it was given.`);
  }
}

/**
 * Makes the Dataflow, then asks the user to sign it in to Viva Insights and the Lakehouse, before the
 * long steps. Fabric's API can't make the Viva Insights sign-in itself.
 * @param {Ctx} ctx
 * @returns {Promise<'bound' | 'unbound' | 'unknown' | 'off'>}
 */
export async function connectA365(ctx) {
  const { ui, config } = ctx;
  if (!a365CoreOn(config) || config.dataSources.a365Core !== 'api') return 'off';
  await ensureA365Dataflow(ctx);
  if (!a365DataflowOn(config)) return 'off';
  const name = config.a365.dataflowName ?? A365_DATAFLOW_NAME;
  let state = await a365Connections(ctx);
  if (state === 'bound') {
    ui.ok(`${name} is signed in to Viva Insights and the Lakehouse`);
    return state;
  }
  ui.warn(`Sign ${name} in to Viva Insights now, so the first load includes A365 Core:`);
  a365SignInSteps(config).forEach((s, i) => ui.info(`${i + 1}. ${s}`));
  ui.note('Use an account that can read the export queries: the Insights Analyst who made them, or someone they shared them with.');
  ui.note(STAGING_ITEMS_NOTE);
  if (ui.yes) return state;
  for (;;) {
    const next = await ui.select(
      'Once you have signed in to both and saved the Dataflow:',
      [
        { name: 'I\'ve signed in to both: check again', value: 'check' },
        { name: 'Skip for now: finish it after the install', value: 'skip' },
      ],
      'check',
    );
    if (next === 'skip') return state;
    state = await a365Connections(ctx);
    if (state === 'bound') {
      ui.ok(`${name} is signed in to Viva Insights and the Lakehouse`);
      return state;
    }
    ui.warn('Not signed in yet. Make sure you signed in to both, chose Save, and it finished publishing.');
  }
}

/** @param {Ctx} ctx @param {{ force?: boolean }} [opts] */
export async function ensureA365CoreModel(ctx, opts = {}) {
  validateA365CoreTarget(ctx.config);
  if (!a365CoreModelWanted(ctx)) return;
  const { config, sources } = ctx;
  const a = config.a365;
  const m = a.model;
  const { server, database } = await waitForSqlEndpoint(ctx);
  await deployModel(ctx, m, {
    signature: `${server.toLowerCase()};${database};${a.minGroupSize};${a.hourlyRate}`,
    definition: () => semanticModelDefinition(buildA365CoreModel(loadA365CoreModel(/** @type {string} */ (sources.a365CoreModelFile)), {
      server, database, minGroupSize: a.minGroupSize, hourlyRate: a.hourlyRate,
    }), PBISM),
    force: opts.force,
  });
  if (!m.bound && config.semanticModel.connectionId) await bindModel(ctx, m);
}

/**
 * Deploys the main DataHub App dashboard's model, reading the A365 Core tables in place of the audit log.
 * @param {Ctx} ctx @param {{ force?: boolean }} [opts]
 */
export async function ensureA365FullModel(ctx, opts = {}) {
  validateA365CoreTarget(ctx.config);
  if (!a365FullModelWanted(ctx)) return;
  const { config, sources } = ctx;
  const m = config.a365.fullModel;
  const { server, database } = await waitForSqlEndpoint(ctx);
  await deployModel(ctx, m, {
    signature: `full;${server.toLowerCase()};${database}`,
    definition: () => semanticModelDefinition(buildA365FullModel(loadTemplateModel(/** @type {string} */ (sources.a365FullModelFile)), { server, database }), PBISM),
    force: opts.force,
  });
  if (!m.bound && config.semanticModel.connectionId) await bindModel(ctx, m);
}

/** @param {Ctx} ctx */
export function a365CoreSummary({ config, ui }) {
  if (!a365CoreOn(config)) return;
  ui.heading('A365 Core (preview)');
  const exports = Object.keys(config.a365.queries ?? {}).map((id) => A365_EXPORTS[/** @type {import('../transform/a365-dataflow.js').A365ExportId} */ (id)]?.label).filter(Boolean);
  ui.info(`Exports: ${exports.length ? exports.join(', ') : 'none yet'}. People are ${config.a365.identified ? 'identified (UPN)' : 'de-identified'}; minimum group size ${config.a365.minGroupSize || 'off'}; people lists ${config.a365.personDetail ? 'on' : 'off'}.`);
  ui.info('Tables: a365_* in the Lakehouse; person mapping: a365_person_map; load outcome: a365_load_status.');
  if (a365UsageOn(config)) ui.info(`Edition: ${VIVA_EDITION_NAME}. The main model and the app read the A365 tables; the audit log isn't loaded.`);
  const report = config.a365.fullModel?.report?.name;
  if (report) ui.info(`Report: ${report}.`);
  if (a365DataflowOn(config)) ui.note(`If the A365 exports load fails with a sign-in error: ${a365SignInSteps(config).join(' ')}`);
}
