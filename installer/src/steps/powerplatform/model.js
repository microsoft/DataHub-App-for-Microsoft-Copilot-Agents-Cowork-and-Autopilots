// @ts-check
/**
 * Dataverse Lite's semantic model. It imports the DataHub tables over Dataverse's SQL (TDS) endpoint, signing in
 * as the app registration, so it runs in a Pro workspace with no Fabric capacity. The app and reports query it.
 * Pages whose data Lite doesn't load show the "Unavailable on Lite" measure: "Needs Fabric or Azure".
 */
import { createHash } from 'node:crypto';
import { semanticModelDefinition } from '../../clients/fabric.js';
import { PBISM, mString } from '../../transform/model.js';
import { TABLES, tableSpec } from './schema.js';

export const LITE_WORKSPACE = 'DataHub App (Lite)';
export const LITE_MODEL = 'DataHub App (Lite)';
export const UNAVAILABLE = 'Needs Fabric or Azure';
/** The model refreshes daily at this UTC time, two hours after the flow starts. */
export const REFRESH_TIME = '05:00';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Each Dataverse table's name in the model. */
export const MODEL_TABLES = Object.freeze({
  dh_person: 'People',
  dh_copilotweek: 'Copilot Week',
  dh_agentweek: 'Agent Week',
  dh_coworkweek: 'Cowork Week',
  dh_creditweek: 'Credit Week',
  dh_agent: 'Agents',
  dh_spendingpolicy: 'Spending Policies',
  dh_loadstatus: 'Load Status',
});
const FACTS = ['dh_copilotweek', 'dh_agentweek', 'dh_coworkweek', 'dh_creditweek'];

/** @typedef {import('./schema.js').ColumnSpec} ColumnSpec */
const DATA_TYPE = { text: 'string', memo: 'string', date: 'dateTime', datetime: 'dateTime', int: 'int64', decimal: 'double' };
const M_TYPE = { text: 'type text', memo: 'type text', date: 'type date', datetime: 'type datetime', int: 'Int64.Type', decimal: 'type number' };
const FORMAT = { date: 'yyyy-mm-dd', datetime: 'yyyy-mm-dd hh:nn', int: '#,0', decimal: '#,0.00' };

/** @param {string} logical @param {string} column */
const label = (logical, column) => {
  const t = tableSpec(logical);
  const c = column === t.key.name ? t.key : t.columns.find((x) => x.name === column);
  if (!c) throw new Error(`No column ${column} on ${logical}.`);
  return c.label;
};
/** @param {string} logical @param {string} column */
const ref = (logical, column) => `'${MODEL_TABLES[/** @type {keyof typeof MODEL_TABLES} */ (logical)]}'[${label(logical, column)}]`;

/**
 * The M query that reads one table over TDS, keeps the DataHub columns and names them for people.
 * @param {string} host  The environment's host, e.g. contoso.crm.dynamics.com
 * @param {import('./schema.js').TableSpec} t
 */
export function tableQuery(host, t) {
  const cols = [t.key, ...t.columns];
  const steps = [
    `Source = CommonDataService.Database(${mString(host)})`,
    `Data = Source{[Schema="dbo",Item=${mString(t.logical)}]}[Data]`,
    `Picked = Table.SelectColumns(Data, {${cols.map((c) => mString(c.name)).join(', ')}}, MissingField.UseNull)`,
    `Typed = Table.TransformColumnTypes(Picked, {${cols.map((c) => `{${mString(c.name)}, ${M_TYPE[c.type]}}`).join(', ')}})`,
  ];
  let last = 'Typed';
  if (t.columns.some((c) => c.name === 'dh_personid')) {
    steps.push(`Lowered = Table.TransformColumns(${last}, {{"dh_personid", each if _ = null then null else Text.Lower(Text.Trim(_)), type text}})`);
    last = 'Lowered';
  }
  if (t.logical === 'dh_person') {
    // One row per person. A renamed person keeps their old row with the same Entra ID, so keep the latest.
    steps.push(
      `Keyed = Table.AddColumn(${last}, "Person Key", each Text.Lower(Text.Trim(if [dh_entraid] <> null and [dh_entraid] <> "" then [dh_entraid] else [dh_upn])), type text)`,
      'Latest = Table.Buffer(Table.Sort(Keyed, {{"dh_reportdate", Order.Descending}, {"dh_upn", Order.Ascending}}))',
      'Unique = Table.Distinct(Latest, {"Person Key"})',
    );
    last = 'Unique';
  }
  steps.push(`Named = Table.RenameColumns(${last}, {${cols.map((c) => `{${mString(c.name)}, ${mString(c.label)}}`).join(', ')}})`);
  return `let\n    ${steps.join(',\n    ')}\nin\n    Named`;
}

/** @param {ColumnSpec} c @param {boolean} hidden */
const column = (c, hidden) => ({
  name: c.label,
  dataType: DATA_TYPE[c.type],
  sourceColumn: c.label,
  ...(FORMAT[/** @type {keyof typeof FORMAT} */ (c.type)] ? { formatString: FORMAT[/** @type {keyof typeof FORMAT} */ (c.type)] } : {}),
  ...(c.type === 'int' || c.type === 'decimal' ? { summarizeBy: 'sum' } : { summarizeBy: 'none' }),
  ...(hidden ? { isHidden: true } : {}),
});

/** @param {string} name @param {string} expression @param {string} [formatString] */
const measure = (name, expression, formatString) => ({ name, expression, ...(formatString ? { formatString } : {}) });

/** @param {string} logical @param {string} col @param {string} name @param {string} [fmt] */
const sum = (logical, col, name, fmt = '#,0') => measure(name, `SUM(${ref(logical, col)})`, fmt);
/** @param {string} logical @param {string} filterCol @param {string} name */
const activePeople = (logical, filterCol, name) =>
  measure(name, `CALCULATE(DISTINCTCOUNT(${ref(logical, 'dh_personid')}), ${ref(logical, filterCol)} > 0)`, '#,0');

/** The measures on each table. */
const MEASURES = {
  dh_person: [
    measure('Headcount', 'COUNTROWS(People)', '#,0'),
    measure('Copilot users (28 days)', `CALCULATE(COUNTROWS(People), ${ref('dh_person', 'dh_activedays28')} > 0)`, '#,0'),
    sum('dh_person', 'dh_prompts28', 'Prompts in 28 days'),
  ],
  dh_copilotweek: [
    activePeople('dh_copilotweek', 'dh_activedays', 'Copilot active people'),
    sum('dh_copilotweek', 'dh_actions', 'Actions'),
    sum('dh_copilotweek', 'dh_chatprompts', 'Chat prompts'),
    sum('dh_copilotweek', 'dh_assistedhours', 'Assisted hours', '#,0.0'),
    sum('dh_copilotweek', 'dh_meetinghours', 'Meeting hours', '#,0.0'),
  ],
  dh_agentweek: [
    measure('Agent users', `DISTINCTCOUNT(${ref('dh_agentweek', 'dh_personid')})`, '#,0'),
    measure('Agents used', `DISTINCTCOUNT(${ref('dh_agentweek', 'dh_agentid')})`, '#,0'),
    sum('dh_agentweek', 'dh_sessions', 'Agent sessions'),
  ],
  dh_coworkweek: [
    activePeople('dh_coworkweek', 'dh_active', 'Cowork users'),
    sum('dh_coworkweek', 'dh_tasks', 'Cowork tasks'),
    sum('dh_coworkweek', 'dh_credits', 'Cowork credits used', '#,0.0'),
  ],
  dh_creditweek: [
    sum('dh_creditweek', 'dh_credits', 'Credits used', '#,0.0'),
    sum('dh_creditweek', 'dh_costusd', 'Credit cost (USD)', '$#,0.00'),
    sum('dh_creditweek', 'dh_sessions', 'Credit sessions'),
  ],
  dh_loadstatus: [
    measure('Last load', `MAX(${ref('dh_loadstatus', 'dh_lastrun')})`, 'yyyy-mm-dd hh:nn'),
    measure('Unavailable on Lite', mString(UNAVAILABLE)),
  ],
};

/** The weeks every weekly table shares, from the earliest loaded week (or a year ago) to today. */
const WEEKS_EXPRESSION = [
  `VAR FirstWeek = MINX({${FACTS.map((f) => `MIN(${ref(f, 'dh_weekstart')})`).join(', ')}}, [Value])`,
  'VAR FromDay = IF(ISBLANK(FirstWeek), TODAY() - 364, FirstWeek)',
  'VAR FirstSunday = FromDay - WEEKDAY(FromDay, 1) + 1',
  'RETURN SELECTCOLUMNS(FILTER(CALENDAR(FirstSunday, TODAY()), WEEKDAY([Date], 1) = 1), "Week start", [Date])',
].join('\n');

/**
 * The Lite model.bim, built from the Dataverse table definitions.
 * @param {string} host  The environment's host, e.g. contoso.crm.dynamics.com
 * @returns {import('../../transform/model.js').ModelBim}
 */
export function liteModel(host) {
  /** @type {any[]} */
  const tables = TABLES.map((t) => {
    const name = MODEL_TABLES[/** @type {keyof typeof MODEL_TABLES} */ (t.logical)];
    if (!name) throw new Error(`The Lite model has no name for ${t.logical}.`);
    const columns = [t.key, ...t.columns].map((c) => column(c, c.label === 'Row key'));
    if (t.logical === 'dh_person') columns.push({ name: 'Person Key', dataType: 'string', sourceColumn: 'Person Key', summarizeBy: 'none', isHidden: true });
    return {
      name,
      columns,
      partitions: [{ name, mode: 'import', source: { type: 'm', expression: tableQuery(host, t) } }],
      ...(MEASURES[/** @type {keyof typeof MEASURES} */ (t.logical)] ? { measures: MEASURES[/** @type {keyof typeof MEASURES} */ (t.logical)] } : {}),
    };
  });
  tables.push({
    name: 'Weeks',
    columns: [{ name: 'Week start', dataType: 'dateTime', sourceColumn: '[Week start]', type: 'calculatedTableColumn', isNameInferred: true, formatString: 'yyyy-mm-dd', summarizeBy: 'none' }],
    partitions: [{ name: 'Weeks', mode: 'import', source: { type: 'calculated', expression: WEEKS_EXPRESSION } }],
  });
  /** @param {string} from @param {string} fromCol @param {string} to @param {string} toCol */
  const rel = (from, fromCol, to, toCol) => ({ name: `${from} ${fromCol} to ${to}`, fromTable: from, fromColumn: fromCol, toTable: to, toColumn: toCol });
  const relationships = [
    ...FACTS.map((f) => rel(MODEL_TABLES[/** @type {keyof typeof MODEL_TABLES} */ (f)], label(f, 'dh_personid'), 'People', 'Person Key')),
    ...FACTS.map((f) => rel(MODEL_TABLES[/** @type {keyof typeof MODEL_TABLES} */ (f)], label(f, 'dh_weekstart'), 'Weeks', 'Week start')),
    rel('Agent Week', label('dh_agentweek', 'dh_agentid'), 'Agents', label('dh_agent', 'dh_agentkey')),
    rel('Credit Week', label('dh_creditweek', 'dh_spendingpolicyid'), 'Spending Policies', label('dh_spendingpolicy', 'dh_policyid')),
  ];
  return {
    compatibilityLevel: 1567,
    model: {
      culture: 'en-US',
      defaultPowerBIDataSourceVersion: 'powerBI_V3',
      tables,
      relationships,
      annotations: [{ name: 'DataHubLite', value: 'Deployed by the DataHub App installer (Power Platform target).' }],
    },
  };
}

/**
 * The model's Fabric definition and a signature that changes when it does.
 * @param {string} host
 */
export function liteDefinition(host) {
  const bim = liteModel(host);
  return { definition: semanticModelDefinition(bim, PBISM), signature: createHash('sha256').update(JSON.stringify(bim)).digest('hex').slice(0, 16) };
}

/** A daily refresh at REFRESH_TIME UTC. */
export const refreshSchedule = () => ({ value: { enabled: true, localTimeZoneId: 'UTC', days: DAYS, times: [REFRESH_TIME], notifyOption: 'MailOnFailure' } });

/**
 * Service principal credentials for the model's Dataverse data source.
 * @param {{ tenantId: string, clientId: string, secret: string }} o
 */
export const servicePrincipalCredentials = (o) => ({
  credentialDetails: {
    credentialType: 'ServicePrincipal',
    credentials: JSON.stringify({ credentialData: [
      { name: 'tenantId', value: o.tenantId },
      { name: 'servicePrincipalClientId', value: o.clientId },
      { name: 'servicePrincipalSecret', value: o.secret },
    ] }),
    encryptedConnection: 'Encrypted',
    encryptionAlgorithm: 'None',
    privacyLevel: 'Organizational',
  },
});
