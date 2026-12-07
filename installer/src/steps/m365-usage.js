// @ts-check
/** The Fabric-only, separately refreshed M365 Usage Analytics model. */
import { semanticModelDefinition } from '../clients/fabric.js';
import { rlsOn, rlsSettings } from '../transform/access.js';
import { buildM365UsageModel, loadTemplateModel, PBISM } from '../transform/model.js';
import { bindModel, deployModel, waitForSqlEndpoint } from './model.js';
import { activityRuns } from './run.js';
import { ACCESS_ACTIVITY, M365_USAGE_ACTIVITY, WORKDAY_ACTIVITY } from '../transform/pipeline.js';

/** @typedef {import('../install.js').Ctx} Ctx */

/** @param {Ctx} ctx */
export const m365UsageModelWanted = ({ config }) =>
  config.target !== 'azure' && !!config.modules.m365Usage && !!config.semanticModel.enabled;

/** @param {import('../config.js').InstallConfig} config */
export function validateM365UsageTarget(config) {
  if (config.target === 'azure' && (config.modules.m365Usage || config.dataSources?.m365Usage === 'api')) {
    throw new Error('M365 Usage Analytics is Fabric only. Set its data source to Skip before using the Azure target; its Fabric data and items are preserved.');
  }
}

/**
 * Standalone refresh/repair must not bypass the pipeline's successful-input gate. A missing
 * or running latest load is not evidence that its multi-table commit is safe to import.
 * @param {Ctx} ctx
 */
export async function m365UsageReady(ctx) {
  const { config } = ctx;
  if (!config.modules.m365Usage || config.target === 'azure') return false;
  const { workspaceId, pipelineId } = config.fabric;
  if (!workspaceId || !pipelineId) return false;
  const jobs = await ctx.api.fabric.listJobs(workspaceId, pipelineId);
  const latest = jobs.sort((a, b) => String(b.startTimeUtc ?? '').localeCompare(String(a.startTimeUtc ?? '')))[0];
  if (!latest || !['Completed', 'Failed'].includes(latest.status)) return false;
  const runs = await activityRuns(ctx, latest.id, latest);
  if (!runs) throw new Error('Cannot read the latest pipeline activity outcomes. M365 Usage Analytics was not refreshed.');
  const needed = [M365_USAGE_ACTIVITY, 'Run_Audit_Log_Ingester', 'Run_Licensed_Users_Ingester', 'Run_Org_Data_Ingester',
    ...(config.dataSources.workday === 'csv' ? [WORKDAY_ACTIVITY] : []), ...(rlsOn(config) ? [ACCESS_ACTIVITY] : [])];
  const repaired = config.m365Usage.repairedInputs;
  return needed.every((name) => runs.get(name)?.status === 'Succeeded' ||
    (repaired?.jobId === latest.id && !!repaired?.activities.includes(name)));
}

/** @param {Ctx} ctx @param {{ force?: boolean }} [opts] */
export async function ensureM365UsageModel(ctx, opts = {}) {
  validateM365UsageTarget(ctx.config);
  if (!m365UsageModelWanted(ctx)) return;
  const { config, sources } = ctx;
  const m = config.m365Usage.model;
  const file = sources.m365UsageModelFile;
  if (!file) throw new Error('This checkout has no "M365 Usage Analytics - Fabric.pbit". Use the complete DataHub App source package.');
  const { server, database } = await waitForSqlEndpoint(ctx);
  await deployModel(ctx, m, {
    signature: `${server.toLowerCase()};${database}`,
    definition: () => semanticModelDefinition(buildM365UsageModel(loadTemplateModel(file), { server, database, access: rlsSettings(config) }), PBISM),
    force: opts.force,
  });
  if (!m.bound && config.semanticModel.connectionId) await bindModel(ctx, m);
}

/** @param {Ctx} ctx */
export function m365UsageSummary({ config, ui }) {
  if (!config.modules.m365Usage || config.target === 'azure') return;
  ui.heading('M365 Usage Analytics');
  ui.info(`Separate audit source: Management Activity API; older Graph history ${config.m365Usage.graphHistory ? 'explicitly enabled for backfills' : 'off'}.`);
  ui.note('Purview auditing and ActivityFeed.Read are required. Licensing or pay-as-you-go may be required for AI logs. The installer never enables billing. Short or unavailable coverage is not zero usage.');
  ui.info('Coverage and source outcomes: dbo.m365_usage_source_status; pipeline failures: dbo.load_log. Disabling the module preserves its data and items.');
}
