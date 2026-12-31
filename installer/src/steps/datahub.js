// @ts-check
/**
 * The DataHub PowerBI report's own model: ValueLens and Consumption Central in one report, reading the
 * same Lakehouse tables. It has no org-scoped access roles yet, so it isn't deployed when that's on.
 */
import { semanticModelDefinition } from '../clients/fabric.js';
import { a365UsageOn } from '../catalog.js';
import { DATAHUB_MODEL_NAME, FORMER_DATAHUB_MODEL_NAME } from '../config.js';
import { rlsOn } from '../transform/access.js';
import { buildDataHubModel, loadTemplateModel, PBISM } from '../transform/model.js';
import { renameFormer } from './fabric.js';
import { bindModel, deployModel, waitForSqlEndpoint } from './model.js';

/** @typedef {import('../install.js').Ctx} Ctx */

/**
 * The model is only for its report, so it follows the reports. The A365 exports version doesn't load the audit
 * log tables it reads; its A365 full report takes its place.
 * @param {import('../config.js').InstallConfig} config
 */
const dataHubTarget = (config) => config.target !== 'azure' && !!(config.semanticModel.enabled && config.semanticModel.reports) && !a365UsageOn(config);

/** @param {Pick<Ctx, 'config' | 'sources'>} ctx */
export const dataHubModelWanted = ({ config, sources }) => dataHubTarget(config) && !!sources.dataHubModelFile && !rlsOn(config);

/** @param {Ctx} ctx @param {{ force?: boolean }} [opts] */
export async function ensureDataHubModel(ctx, opts = {}) {
  const { config, sources, ui } = ctx;
  const m = config.dataHub.model;
  if (!dataHubModelWanted(ctx)) {
    if (dataHubTarget(config) && rlsOn(config)) {
      ui.note(m.id
        ? `${m.name} has no org-scoped access yet, so the installer no longer updates or refreshes it. Delete it, or limit who can open it, in the workspace.`
        : "The DataHub PowerBI report isn't deployed with org-scoped access yet.");
    }
    return;
  }
  const file = /** @type {string} */ (sources.dataHubModelFile);
  const { server, database } = await waitForSqlEndpoint(ctx);
  const currency = config.reporting?.currency;
  if (m.id && m.name === FORMER_DATAHUB_MODEL_NAME) await renameFormer(ctx, m, await ctx.api.fabric.listItems(/** @type {string} */ (config.fabric.workspaceId), 'SemanticModel'), FORMER_DATAHUB_MODEL_NAME, DATAHUB_MODEL_NAME);
  await deployModel(ctx, m, {
    signature: `datahub;${server.toLowerCase()};${database}`,
    definition: () => semanticModelDefinition(buildDataHubModel(loadTemplateModel(file), { server, database, modules: config.modules, currency }), PBISM),
    force: opts.force,
  });
  if (!m.bound && config.semanticModel.connectionId) await bindModel(ctx, m);
}
