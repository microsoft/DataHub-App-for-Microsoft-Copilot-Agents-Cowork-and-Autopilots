// @ts-check
/**
 * The optional Agent Monitor report and its model, reading the Resource Graph (and Defender)
 * tables the pipeline already lands. Fabric only, and without org-scoped access.
 */
import { semanticModelDefinition } from '../clients/fabric.js';
import { rlsOn } from '../transform/access.js';
import { buildAgentMonitorModel, loadAgentMonitorModel, PBISM } from '../transform/model.js';
import { bindModel, deployModel, waitForSqlEndpoint } from './model.js';
import { resourceGraphOn } from './resource-graph.js';

/** @typedef {import('../install.js').Ctx} Ctx */
/** @typedef {import('../config.js').InstallConfig} InstallConfig */

/** @param {InstallConfig} config */
const agentMonitorOn = (config) => config.modules.agentMonitor === true || config.dataSources?.agentMonitor === 'api';

/**
 * Turning Agent Monitor on needs its source tables, so it's refused rather than left empty.
 * @param {InstallConfig} config
 */
export function validateAgentMonitorTarget(config) {
  if (!agentMonitorOn(config)) return;
  if (config.target === 'azure') throw new Error('Agent Monitor is Fabric only. Set it to Skip before using the Azure target.');
  if (rlsOn(config)) throw new Error('Agent Monitor doesn\'t support org-scoped access yet. Turn org-scoped access off, or set Agent Monitor to Skip.');
  if (!resourceGraphOn(config) || config.resourceGraph?.agents === false) {
    throw new Error('Agent Monitor needs Agent configuration and Foundry (Azure Resource Graph), with agents on. Turn it on, or set Agent Monitor to Skip.');
  }
}

/** @param {InstallConfig} config */
const agentMonitorTarget = (config) => config.target !== 'azure' && config.modules.agentMonitor === true && !!(config.semanticModel.enabled && config.semanticModel.reports);

/** @param {Pick<Ctx, 'config' | 'sources'>} ctx */
export const agentMonitorModelWanted = ({ config, sources }) =>
  agentMonitorTarget(config) && !!sources.agentMonitorModelFile && !!sources.agentMonitorReportDir && !rlsOn(config);

/** @param {Ctx} ctx @param {{ force?: boolean }} [opts] */
export async function ensureAgentMonitorModel(ctx, opts = {}) {
  const { config, sources } = ctx;
  if (!agentMonitorModelWanted(ctx)) return;
  const m = config.agentMonitor.model;
  const file = /** @type {string} */ (sources.agentMonitorModelFile);
  const { server, database } = await waitForSqlEndpoint(ctx);
  await deployModel(ctx, m, {
    signature: `agentmonitor;${server.toLowerCase()};${database}`,
    definition: () => semanticModelDefinition(buildAgentMonitorModel(loadAgentMonitorModel(file), { server, database }), PBISM),
    force: opts.force,
  });
  if (!m.bound && config.semanticModel.connectionId) await bindModel(ctx, m);
}
