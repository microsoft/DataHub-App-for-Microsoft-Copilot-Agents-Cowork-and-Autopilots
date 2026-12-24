// @ts-check
import { decodeJwt } from '../auth.js';
import {
  OUTCOME_PRESETS, businessOutcomesReview, defaultBusinessOutcomes, outcomeDate, outcomeGuid, outcomeIdentifier, parseBusinessOutcomes,
} from '../business-outcomes.js';

/** @typedef {import('../install.js').Ctx} Ctx */
/** @typedef {import('../business-outcomes.js').BusinessOutcomesConfig} BusinessOutcomesConfig */

export const OUTCOME_TABLES = [
  'dim_unit', 'dim_agent', 'dim_month', 'dim_kpi', 'fact_agent_use', 'fact_adoption', 'fact_kpi',
  'kpi_unit', 'fact_use_case', 'fact_use_case_month', 'fact_cost', 'value_line', 'params',
];
const COLUMNS = {
  dim_unit: ['unit_id', 'test_group'],
  dim_month: ['month_start', 'period'],
  dim_kpi: ['kpi_id', 'kpi_name', 'kpi_unit', 'direction', 'agg', 'value_per_unit', 'value_basis', 'scope'],
  kpi_unit: ['unit_id', 'rate_before', 'rate_after'],
  fact_kpi: ['unit_id'],
  fact_cost: ['cost_kind', 'amount_usd'],
  params: ['preset_name', 'outcome_system', 'data_kind', 'go_live', 'months_before', 'months_after', 'months_observed', 'add_use_case_value'],
};
const MEASURES = ['Uplift', 'Outcome Value', 'Monthly Rate', 'Rate (Agent)', 'Rate (Peers)', 'Agent Units', 'Peer Units'];

/**
 * Resolve contract references without returning source facts or evaluating value measures.
 * The small dim_kpi count rejects M365-only models without business KPIs.
 * @param {string} kpiId Already validated; never a customer-supplied DAX expression.
 */
export function outcomeContractQuery(kpiId = '') {
  if (kpiId && !outcomeIdentifier(kpiId)) throw new Error('Use a KPI identifier, not a formula.');
  const fields = [
    ...OUTCOME_TABLES.map((table) => `"${table}", COUNTROWS(TOPN(0, '${table}'))`),
    ...Object.entries(COLUMNS).flatMap(([table, columns]) => columns.map((column) =>
      `"${table}.${column}", COUNTROWS(SELECTCOLUMNS(TOPN(0, '${table}'), "value", '${table}'[${column}]))`)),
    ...MEASURES.map((measure) => `"${measure}", IF(FALSE(), [${measure}], BLANK())`),
    '"business_kpis", COUNTROWS(FILTER(\'dim_kpi\', \'dim_kpi\'[scope] IN {"test", "traced"}))',
    ...(kpiId ? [`"selected_kpi", COUNTROWS(FILTER('dim_kpi', 'dim_kpi'[kpi_id] = "${kpiId}" && 'dim_kpi'[scope] IN {"test", "traced"}))`] : []),
  ];
  return `EVALUATE ROW(\n${fields.join(',\n')}\n)`;
}

/**
 * Check this sign-in only. Never persist a validated flag or grant access.
 * @param {Ctx} ctx
 * @param {BusinessOutcomesConfig} raw
 */
export async function checkBusinessOutcomeModel(ctx, raw) {
  const plan = parseBusinessOutcomes(raw);
  if (!plan?.enabled || !plan.model) return;
  if (ctx.config.target === 'azure') throw new Error('Business outcomes setup is available on the Fabric target only.');
  if (!ctx.getToken) throw new Error('The current sign-in cannot verify the source model tenant. Save a plan without connecting a model.');
  for (const resource of /** @type {const} */ (['fabric', 'powerbi'])) {
    const tenant = decodeJwt(await ctx.getToken(resource)).tid;
    if (typeof tenant !== 'string' || tenant.toLowerCase() !== ctx.user.tenantId.toLowerCase() ||
        (ctx.config.tenantId && tenant.toLowerCase() !== ctx.config.tenantId.toLowerCase())) {
      throw new Error('The business model must be queried in the same tenant as this install.');
    }
  }
  const api = ctx.liveApi ?? ctx.api;
  const { workspaceId, itemId } = plan.model;
  const item = await api.fabric.getItem(workspaceId, itemId);
  if (item?.type !== 'SemanticModel') throw new Error('Choose an existing semantic model, not another Fabric item type.');
  const result = await api.powerBi.executeQueries(workspaceId, itemId, outcomeContractQuery(plan.kpiId));
  if (result?.error || result?.results?.some((r) => r.error || r.tables?.some((table) => table.error))) {
    throw new Error('Power BI could not resolve the shared business-outcomes contract. Ask the source owner to review the schema and query access.');
  }
  const row = result?.results?.[0]?.tables?.[0]?.rows?.[0];
  if (!row || !OUTCOME_TABLES.every((table) => row[`[${table}]`] === 0 || row[`[${table}]`] === null) ||
      !Number.isInteger(row['[business_kpis]']) || row['[business_kpis]'] < 1) {
    throw new Error('The model did not return the expected shared contract with business KPIs. M365-only usage models are not a business-outcome source.');
  }
  if (plan.kpiId && row['[selected_kpi]'] !== 1) throw new Error('The selected KPI ID must identify exactly one business KPI in the source model. Leave it blank while planning, or ask the owner for its ID.');
  ctx.ui.ok('This sign-in can read the required shared-schema references and business KPI metadata.');
  ctx.ui.note('This check does not certify the business definitions, data completeness, cohorts, privacy controls or viewer access. It is not saved as a validated flag.');
}

/** @param {string} value */
const requiredText = (value) => value.trim() && value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value) ? true : 'Enter plain text, at most 200 characters.';
/** @param {number} min @param {number} max */
const integer = (min, max) => (/** @type {string} */ value) =>
  /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max ? true : `Use a whole number from ${min} to ${max}.`;
/** @param {string} value */
const optional = (value) => value.trim() === '-' ? '' : value.trim();
/** @param {string} value */
const agents = (value) => optional(value) ? value.split(',').map((id) => id.trim()) : [];
/** @param {string} value */
const validateAgents = (value) => {
  const ids = agents(value);
  return ids.length <= 100 && ids.every(outcomeIdentifier) && new Set(ids).size === ids.length ? true : 'Use up to 100 distinct agent identifiers separated by commas; no people, email addresses or formulas.';
};
const cancelled = () => Object.assign(new Error('Business outcomes changes cancelled.'), { name: 'SettingsCancelled' });

/** Uses the same prompt interface in the browser and terminal. @param {Ctx} ctx */
export async function planBusinessOutcomes(ctx) {
  if (ctx.config.target === 'azure') return;
  const { ui, config } = ctx;
  const old = parseBusinessOutcomes(config.businessOutcomes);
  ui.heading('Business outcomes (optional)');
  if (!(await ui.confirm('Plan business outcome measurement in the existing Business impact chapter?', old?.enabled ?? false))) {
    if (old) config.businessOutcomes = { ...old, enabled: false };
    return;
  }
  ui.note('One reusable measurement study per install. Saving a plan needs no source connection. Presets guide the discussion; they do not supply approved business definitions or connect sample data.');
  ui.note('Business facts come from a separate approved source. A365 remains responsible for usage, modeled use-case value and overlapping costs; activity is not ROI.');
  const plan = { ...(old ?? defaultBusinessOutcomes()), enabled: true };
  plan.preset = await ui.select('Which process would you like to study?', OUTCOME_PRESETS.map((p) => ({ name: p.name, value: p.id })), plan.preset);
  ui.note(OUTCOME_PRESETS.find((p) => p.id === plan.preset)?.guidance ?? '');
  plan.processName = (await ui.input('Process name', { default: plan.processName, validate: requiredText })).trim();
  plan.sourceSystem = (await ui.input('Approved business source system (a plan, not a new connector)', { default: plan.sourceSystem, validate: requiredText })).trim();
  plan.ownerRole = (await ui.input('Accountable process / data-owner role (not a person’s identity)', { default: plan.ownerRole, validate: requiredText })).trim();
  ui.note('With the owner, agree the KPI name, unit, aggregation, direction, population/exclusions and evidence period; approve any value-per-unit assumption separately. Save its existing dim_kpi ID here, not SQL, DAX or a formula.');
  ui.note('For optional IDs and the rollout date, a blank answer keeps the saved value. Enter - to clear a saved value and mark it pending.');
  plan.kpiId = optional(await ui.input('KPI ID (optional; - marks the definition pending)', {
    default: plan.kpiId, validate: (v) => !optional(v) || outcomeIdentifier(optional(v)) ? true : 'Use only a KPI identifier, not a formula.',
  }));
  ui.note('Agent IDs are context only. Outcome facts do not link to the agent dimension, so these IDs do not filter the rollout KPI or establish attribution.');
  plan.agentIds = agents(await ui.input('Contextual agent IDs, comma-separated (optional; - clears)', { default: plan.agentIds.join(', '), validate: validateAgents }));
  ui.note('Use only approved bridges to the source unit grain. Never infer a person mapping from pseudonymous A365 people. Do not enter raw identities here.');
  plan.unitMapping = await ui.select('What approved unit mapping is available?', [
    { name: 'Not mapped yet (pending)', value: 'not-mapped' },
    { name: 'Approved aggregate / business-unit mapping', value: 'aggregate' },
    { name: 'Approved person-level bridge exists upstream', value: 'approved-person' },
  ], plan.unitMapping);
  plan.method = await ui.select('How should this study start?', [
    { name: 'Observed outcomes (not causal attribution)', value: 'observed' },
    { name: 'Plan an agent / peer comparison (requires prepared cohorts)', value: 'comparison' },
  ], plan.method);
  ui.note('Keep observed outcomes, modeled value and comparison-adjusted value separate. A comparison plan is not evidence that a valid comparison exists.');
  const date = optional(await ui.input('Planned rollout date YYYY-MM-DD (optional; - marks it pending)', {
    default: plan.rolloutDate ?? '', validate: (v) => !optional(v) || outcomeDate(optional(v)) ? true : 'Use a real date in YYYY-MM-DD format, or enter - for pending.',
  }));
  if (date) plan.rolloutDate = date;
  else delete plan.rolloutDate;
  plan.baselineMonths = Number(await ui.input('Planned baseline months (1–36)', { default: String(plan.baselineMonths), validate: integer(1, 36) }));
  plan.followupMonths = Number(await ui.input('Planned follow-up months (1–36)', { default: String(plan.followupMonths), validate: integer(1, 36) }));
  plan.minGroupSize = Number(await ui.input('Minimum group size (5–1000; source owner must enforce privacy upstream)', { default: String(plan.minGroupSize), validate: integer(5, 1000) }));
  ui.note('The model’s saved window and cohorts are authoritative. Setup choices are only a plan until the source owner prepares them; setup never rewrites model parameters or cohorts.');
  ui.note('An approved CSV-to-shared-schema preparation route is a valid starting point. This installer does not provide turnkey SaaS connectors or upload business facts.');
  if (await ui.confirm('Connect an existing same-tenant Agent ROI Toolkit shared-schema semantic model now?', !!plan.model)) {
    for (;;) {
      const workspaceId = (await ui.input('Existing business model workspace ID', { default: plan.model?.workspaceId ?? '', validate: (v) => outcomeGuid(v.trim()) ? true : 'Enter a workspace GUID.' })).trim();
      const itemId = (await ui.input('Existing business semantic model item ID', { default: plan.model?.itemId ?? '', validate: (v) => outcomeGuid(v.trim()) ? true : 'Enter a semantic model GUID.' })).trim();
      plan.model = { workspaceId, itemId };
      try {
        await checkBusinessOutcomeModel(ctx, plan);
        break;
      } catch (error) {
        ui.warn(`The business model was not connected: ${error instanceof Error ? error.message : error}`);
        const action = await ui.select('How would you like to continue?', [
          { name: 'Save the measurement plan without a model (pending)', value: 'plan' },
          { name: 'Check the model IDs again', value: 'retry' },
          { name: 'Cancel these changes', value: 'cancel' },
        ], 'cancel');
        if (action === 'cancel') throw cancelled();
        if (action === 'plan') { delete plan.model; break; }
      }
    }
  } else delete plan.model;
  ui.note('No viewer permissions are granted. The source owner must approve viewer query access and privacy controls separately.');
  config.businessOutcomes = parseBusinessOutcomes(plan);
  ui.info(businessOutcomesReview(plan));
}
