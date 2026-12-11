// @ts-check
/** One optional, source-owned business measurement study. No source credentials or expressions. */

/**
 * @typedef {'it-service' | 'sales' | 'customer-service' | 'finance' | 'hr' | 'custom'} OutcomePreset
 * @typedef {object} BusinessOutcomesConfig
 * @property {1} version
 * @property {boolean} enabled
 * @property {OutcomePreset} preset
 * @property {string} processName
 * @property {string} sourceSystem
 * @property {string} ownerRole
 * @property {string} kpiId
 * @property {string[]} agentIds Context only; outcome facts do not link to the agent dimension.
 * @property {'not-mapped' | 'aggregate' | 'approved-person'} unitMapping
 * @property {'observed' | 'comparison'} method
 * @property {string} [rolloutDate]
 * @property {number} baselineMonths
 * @property {number} followupMonths
 * @property {number} minGroupSize
 * @property {{ workspaceId: string, itemId: string }} [model]
 */

export const BUSINESS_OUTCOMES_ALIAS = 'bo';
/** @type {{ id: OutcomePreset, name: string, guidance: string }[]} */
export const OUTCOME_PRESETS = [
  { id: 'it-service', name: 'IT service', guidance: 'Start with an approved service-management export and the service owner. Agree which service process, work unit and existing KPI definition to study.' },
  { id: 'sales', name: 'Sales', guidance: 'Start with an approved CRM export and the sales operations owner. Agree the business process, reporting grain and existing KPI definition; agent activity is not a sales outcome.' },
  { id: 'customer-service', name: 'Customer service', guidance: 'Start with an approved case-management export and the service operations owner. Agree the case population, exclusions and existing KPI definition.' },
  { id: 'finance', name: 'Finance', guidance: 'Start with an approved finance-process export and the finance process owner. Agree the reporting grain and existing KPI definition; keep monetary assumptions separately approved.' },
  { id: 'hr', name: 'HR', guidance: 'Start with an approved HR-process export and the HR data owner. Prefer privacy-reviewed aggregates; agree the process population and existing KPI definition before using person-level data.' },
  { id: 'custom', name: 'Custom process', guidance: 'Choose an approved business system and accountable process owner. Agree a measurable process, unit of analysis and existing KPI definition; setup does not invent these.' },
];

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** @param {unknown} value */
export const outcomeGuid = (value) => typeof value === 'string' && GUID.test(value);
/** @param {string} value */
export const outcomeIdentifier = (value) => IDENTIFIER.test(value);
/** @param {string} value */
export const outcomeDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** @returns {BusinessOutcomesConfig} */
export function defaultBusinessOutcomes() {
  return {
    version: 1, enabled: false, preset: 'custom', processName: '', sourceSystem: '', ownerRole: '', kpiId: '',
    agentIds: [], unitMapping: 'not-mapped', method: 'observed', baselineMonths: 3, followupMonths: 3, minGroupSize: 5,
  };
}

/**
 * Reject malformed records rather than silently making a plan appear ready.
 * A missing object is the legacy/off state. Return a new allowlisted public shape.
 * @param {unknown} raw
 * @returns {BusinessOutcomesConfig | undefined}
 */
export function parseBusinessOutcomes(raw) {
  if (raw === undefined) return undefined;
  const fail = (/** @type {string} */ reason) => { throw new Error(`Business outcomes: ${reason}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('expected a measurement plan object.');
  const value = /** @type {Record<string, unknown>} */ (raw);
  const keys = ['version', 'enabled', 'preset', 'processName', 'sourceSystem', 'ownerRole', 'kpiId', 'agentIds', 'unitMapping', 'method', 'rolloutDate', 'baselineMonths', 'followupMonths', 'minGroupSize', 'model'];
  if (Object.keys(value).some((key) => !keys.includes(key))) return fail('only measurement-plan fields are allowed; do not supply SQL, DAX or formulas.');
  if (value.version !== 1 || typeof value.enabled !== 'boolean') return fail('version must be 1 and enabled must be a boolean.');
  if (!OUTCOME_PRESETS.some((p) => p.id === value.preset)) return fail('choose a supported preset.');
  for (const key of ['processName', 'sourceSystem', 'ownerRole']) {
    const text = value[key];
    if (typeof text !== 'string' || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text) || (value.enabled && !text.trim())) {
      return fail(`${key} must be plain text, at most 200 characters, and is required when enabled.`);
    }
  }
  if (typeof value.kpiId !== 'string' || (value.kpiId !== '' && !outcomeIdentifier(value.kpiId))) return fail('kpiId must be blank or an identifier (letters, digits, dot, underscore, colon or hyphen), not a formula.');
  if (!Array.isArray(value.agentIds) || value.agentIds.length > 100 || value.agentIds.some((id) => typeof id !== 'string' || !outcomeIdentifier(id)) ||
      new Set(value.agentIds).size !== value.agentIds.length) return fail('agentIds must contain at most 100 distinct identifiers, not people or email addresses.');
  if (value.unitMapping !== 'not-mapped' && value.unitMapping !== 'aggregate' && value.unitMapping !== 'approved-person') return fail('choose a supported unitMapping.');
  if (value.method !== 'observed' && value.method !== 'comparison') return fail('method must be observed or comparison.');
  if (value.rolloutDate !== undefined && (typeof value.rolloutDate !== 'string' || !outcomeDate(value.rolloutDate))) return fail('rolloutDate must be a real YYYY-MM-DD date, or omitted.');
  for (const [key, min, max] of /** @type {const} */ ([['baselineMonths', 1, 36], ['followupMonths', 1, 36], ['minGroupSize', 5, 1000]])) {
    if (typeof value[key] !== 'number' || !Number.isInteger(value[key]) || value[key] < min || value[key] > max) return fail(`${key} must be an integer from ${min} to ${max}.`);
  }
  const model = value.model;
  if (model !== undefined) {
    if (!model || typeof model !== 'object' || Array.isArray(model)) return fail('model must contain a workspaceId and itemId.');
    const ids = /** @type {Record<string, unknown>} */ (model);
    if (Object.keys(ids).some((key) => !['workspaceId', 'itemId'].includes(key)) || !outcomeGuid(ids.workspaceId) || !outcomeGuid(ids.itemId)) {
      return fail('model needs both workspaceId and itemId as GUIDs, with no other fields.');
    }
  }
  return structuredClone(/** @type {BusinessOutcomesConfig} */ (raw));
}

/** @param {BusinessOutcomesConfig | undefined} plan */
export function businessOutcomesPending(plan) {
  if (!plan?.enabled) return [];
  return [
    ...(!plan.kpiId ? ['KPI definition / ID'] : []),
    ...(!plan.agentIds.length ? ['contextual agent IDs'] : []),
    ...(plan.unitMapping === 'not-mapped' ? ['approved unit mapping'] : []),
    ...(!plan.rolloutDate ? ['planned rollout date'] : []),
    ...(!plan.model ? ['prepared business semantic model'] : []),
  ];
}

/** @param {BusinessOutcomesConfig | undefined} plan */
export function businessOutcomesSummary(plan) {
  if (!plan?.enabled) return 'Off (optional)';
  const pending = businessOutcomesPending(plan);
  return `${plan.processName}; ${plan.method} plan; ${pending.length ? `pending: ${pending.join(', ')}` : 'source window, cohorts and viewer access still require review'}`;
}

/** @param {BusinessOutcomesConfig} plan */
export function businessOutcomesReview(plan) {
  return [
    businessOutcomesSummary(plan),
    `Preset: ${plan.preset}. Source: ${plan.sourceSystem}. Owner role: ${plan.ownerRole}. KPI ID: ${plan.kpiId || 'pending'}.`,
    `Contextual agents: ${plan.agentIds.join(', ') || 'pending'} (not an outcome filter). Mapping: ${plan.unitMapping}.`,
    `Planned rollout: ${plan.rolloutDate ?? 'pending'}; baseline ${plan.baselineMonths} months; follow-up ${plan.followupMonths} months; minimum group ${plan.minGroupSize}.`,
    plan.model ? `Read-only model: ${plan.model.workspaceId} / ${plan.model.itemId}.` : 'No model connected; the measurement plan can be saved on its own.',
    'The source model’s saved window and cohorts are authoritative. These settings are a plan until the source is prepared; no source writes, connectors or viewer permissions are created.',
    'Keep observed outcomes, modeled use-case value and comparison-adjusted value separate. A365 owns usage, modeled use-case value and overlapping costs.',
  ].join(' ');
}
