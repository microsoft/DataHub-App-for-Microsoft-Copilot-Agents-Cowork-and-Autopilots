// @ts-check
/**
 * Dataverse Lite's semantic model: the A365 Core model (fabric/Add A365 Core/model.bim), so the app's A365 page
 * and the A365 Core report bind to it unchanged. It runs in a Pro workspace with no Fabric capacity.
 *
 * Org data and the load status read Dataverse's SQL (TDS) endpoint as the app registration. The Agent 365 tables
 * read the Viva Insights exports directly, with an Insights Analyst's sign-in (viva.js). Tables Lite doesn't fill
 * stay empty; the app shows their pages as "Needs Fabric or Azure".
 */
import { createHash } from 'node:crypto';
import { semanticModelDefinition } from '../../clients/fabric.js';
import { PBISM, mString, setMParameter } from '../../transform/model.js';
import { VIVA_QUERIES, vivaLoadStatus, vivaPersonMap, vivaQuery } from './viva.js';

/** @typedef {import('./viva.js').VivaIds} VivaIds */

export const LITE_WORKSPACE = 'DataHub App (Lite)';
export const LITE_MODEL = 'DataHub App (Lite)';
/** The model refreshes daily at this UTC time, two hours after the flow starts. */
export const REFRESH_TIME = '05:00';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const GRAPH_USAGE = 'Graph Copilot Usage';

const LOWER = 'each if _ = null then null else Text.Lower(Text.Trim(_)), type nullable text';
/** @param {string} logical */
const dv = (logical) => `Source{[Schema="dbo",Item=${mString(logical)}]}[Data]`;
/** @param {Record<string, string>} map */
const renames = (map) => `{${Object.entries(map).map(([a, b]) => `{${mString(a)}, ${mString(b)}}`).join(', ')}}`;
/** @param {string[]} cols */
const list = (cols) => `{${cols.map(mString).join(', ')}}`;

/** Org data from Entra, which the flow loads into dh_person daily. */
const ORG_DATA = [
  'let',
  `        P = Table.TransformColumns(Table.SelectColumns(${dv('dh_person')}, {"dh_upn", "dh_displayname", "dh_department", "dh_jobtitle", "dh_companyname", "dh_officelocation", "dh_city", "dh_country"}), {{"dh_upn", ${LOWER}}})`,
  '    in',
  `        Table.RenameColumns(P, ${renames({ dh_upn: 'PersonId_Normalized', dh_displayname: 'displayName', dh_department: 'Organization', dh_jobtitle: 'JobTitle', dh_companyname: 'companyName', dh_officelocation: 'officeLocation', dh_city: 'city', dh_country: 'country' })})`,
].join('\n');

/** The flow's loads, from dh_loadstatus. The Viva Insights partition adds the Agent 365 tables. */
const LOAD_STATUS = [
  'let',
  '        At = (d) => if d = null then null else DateTime.ToText(DateTime.From(d), "yyyy-MM-dd HH:mm:ss"),',
  `        Flow = Table.SelectColumns(${dv('dh_loadstatus')}, {"dh_name", "dh_lastrun", "dh_rows", "dh_status", "dh_message"})`,
  '    in',
  '        Table.FromRecords(List.Transform(Table.ToRecords(Flow), (r) => [TableName = r[dh_name], Source = "Microsoft Graph (daily flow)", Status = r[dh_status], RowCount = r[dh_rows], MinDate = null, MaxDate = null, LoadedAt = At(r[dh_lastrun]), Detail = r[dh_message]]))',
].join('\n');

/** The Data step for each table Lite fills from Dataverse. */
const LITE_DATA = Object.freeze({
  a365_load_status: LOAD_STATUS,
  'Org Data': ORG_DATA,
});
/** The A365 Core tables Lite reads from Viva Insights, with its Data step: null when the ids don't cover it. */
const VIVA_DATA = Object.freeze({
  ...Object.fromEntries(VIVA_QUERIES.map((q) => [q.table, (/** @type {VivaIds} */ ids) => vivaQuery(q, ids)])),
  a365_person_map: vivaPersonMap,
});
/** The A365 Core tables Lite fills. */
export const LITE_TABLES = Object.freeze([...Object.keys(VIVA_DATA), ...Object.keys(LITE_DATA)]);
/** a365_load_status's second partition, with each Agent 365 table's rows from Viva Insights. */
export const VIVA_STATUS_PARTITION = 'a365_load_status (Viva Insights)';

const LAKEHOUSE = /Source = Sql\.Database\(#"Fabric SQL Endpoint", #"Lakehouse Name"\),(\s*)Data = try Source\{\[Schema="dbo", Item="[^"]+"\]\}\[Data\] otherwise (#table\(type table \[[^\]]*\], \{\}\)),/;

/**
 * One partition's M: Viva Insights for the Agent 365 tables, Dataverse for the rest, and the empty typed table for
 * tables Lite doesn't fill. No partition reads both, so privacy levels never block a refresh.
 * @param {string} table @param {string} expression @param {string} host @param {VivaIds} [viva]
 */
export function litePartition(table, expression, host, viva = {}) {
  const m = LAKEHOUSE.exec(expression);
  if (!m) throw new Error(`The A365 Core model's "${table}" partition doesn't read the Lakehouse the usual way.`);
  const fromViva = /** @type {Record<string, (ids: VivaIds) => string | null>} */ (VIVA_DATA)[table];
  if (fromViva) return expression.replace(LAKEHOUSE, () => `Data = ${fromViva(viva) ?? m[2]},`);
  const data = /** @type {Record<string, string>} */ (LITE_DATA)[table];
  if (!data) return expression.replace(LAKEHOUSE, () => `Data = ${m[2]},`);
  return expression.replace(LAKEHOUSE, () => `Source = CommonDataService.Database(${mString(host)}),${m[1]}Data = ${data},`);
}

/** Microsoft 365 Copilot use in the last 28 days, per licensed person, from the Graph usage report. */
const graphUsageTable = (/** @type {string} */ host) => {
  const cols = /** @type {const} */ ([
    ['dh_upn', 'UPN', 'string', 'type text'],
    ['dh_reportdate', 'Report Date', 'dateTime', 'type date'],
    ['dh_lastactivity', 'Last Activity', 'dateTime', 'type date'],
    ['dh_activedays28', 'Active Days (28 days)', 'int64', 'Int64.Type'],
    ['dh_prompts28', 'Prompts (28 days)', 'int64', 'Int64.Type'],
  ]);
  const expression = [
    'let',
    `    Source = CommonDataService.Database(${mString(host)}),`,
    `    P = Table.SelectColumns(${dv('dh_person')}, ${list(cols.map((c) => c[0]))}),`,
    `    Licensed = Table.SelectRows(Table.TransformColumns(P, {{"dh_upn", ${LOWER}}}), each [dh_reportdate] <> null and [dh_upn] <> null),`,
    `    Unique = Table.Distinct(Licensed, {"dh_upn"}),`,
    `    Typed = Table.TransformColumnTypes(Unique, {${cols.map((c) => `{${mString(c[0])}, ${c[3]}}`).join(', ')}})`,
    'in',
    `    Table.RenameColumns(Typed, ${renames(Object.fromEntries(cols.map((c) => [c[0], c[1]])))})`,
  ].join('\n');
  return {
    name: GRAPH_USAGE,
    description: 'Microsoft 365 Copilot use in the last 28 days, per licensed person, from the Microsoft Graph usage report. Lite only.',
    columns: cols.map(([, name, dataType]) => ({ name, dataType, sourceColumn: name, summarizeBy: dataType === 'int64' ? 'sum' : 'none', ...(dataType === 'dateTime' ? { formatString: 'yyyy-mm-dd' } : {}) })),
    partitions: [{ name: GRAPH_USAGE, mode: 'import', source: { type: 'm', expression } }],
    measures: [
      { name: 'Copilot Licensed People', expression: `COUNTROWS('${GRAPH_USAGE}')`, formatString: '#,0' },
      { name: 'Copilot Users (28 days)', expression: `CALCULATE(COUNTROWS('${GRAPH_USAGE}'), '${GRAPH_USAGE}'[Active Days (28 days)] > 0)`, formatString: '#,0' },
      { name: 'Copilot Prompts (28 days)', expression: `SUM('${GRAPH_USAGE}'[Prompts (28 days)])`, formatString: '#,0' },
    ],
  };
};

/**
 * The Lite model.bim: the A365 Core model reading Viva Insights and Dataverse, plus the Graph usage table.
 * @param {import('../../transform/model.js').ModelBim} template  fabric/Add A365 Core/model.bim
 * @param {string} host  The environment's host, e.g. contoso.crm.dynamics.com
 * @param {{ minGroupSize?: number, hourlyRate?: number, viva?: VivaIds }} [settings]
 * @returns {import('../../transform/model.js').ModelBim}
 */
export function liteModel(template, host, settings = {}) {
  const model = structuredClone(template.model);
  for (const t of model.tables ?? []) {
    for (const p of [...(t.partitions ?? [])]) {
      if (p.source?.type !== 'm') continue;
      const text = Array.isArray(p.source.expression) ? p.source.expression.join('\n') : String(p.source.expression);
      if (!text.includes('#"Fabric SQL Endpoint"')) continue;
      p.source.expression = litePartition(t.name, text, host, settings.viva);
      if (t.name === 'a365_load_status') {
        const viva = LAKEHOUSE.exec(text);
        if (viva) t.partitions.push({ ...structuredClone(p), name: VIVA_STATUS_PARTITION, source: { ...p.source, expression: text.replace(LAKEHOUSE, () => `Data = ${vivaLoadStatus(settings.viva ?? {})},`) } });
      }
    }
  }
  const missing = LITE_TABLES.filter((n) => !model.tables?.some((t) => t.name === n));
  if (missing.length) throw new Error(`The A365 Core model has no ${missing.join(', ')} table.`);
  model.tables.push(graphUsageTable(host));
  model.relationships = [...(model.relationships ?? []), { name: `${GRAPH_USAGE} to Org Data`, fromTable: GRAPH_USAGE, fromColumn: 'UPN', toTable: 'Org Data', toColumn: 'PersonId_Normalized' }];
  setMParameter(model, 'Min Group Size', String(Math.max(0, Math.floor(settings.minGroupSize ?? 0))));
  setMParameter(model, 'Hourly Rate', String(Math.max(0, settings.hourlyRate ?? 0)));
  // Nothing reads the Lakehouse now.
  const lakehouse = ['Fabric SQL Endpoint', 'Lakehouse Name'];
  const left = JSON.stringify(model.tables).match(/#\\"(Fabric SQL Endpoint|Lakehouse Name)\\"/);
  if (left) throw new Error(`The Lite model still reads the "${left[1]}" parameter.`);
  model.expressions = (model.expressions ?? []).filter((e) => !lakehouse.includes(e.name));
  model.annotations = [...(model.annotations ?? []).filter((a) => a.name !== 'DataHubLite'), { name: 'DataHubLite', value: 'Deployed by the DataHub App installer (Power Platform target).' }];
  return { compatibilityLevel: template.compatibilityLevel, model };
}

/**
 * The model's Fabric definition and a signature that changes when it does.
 * @param {import('../../transform/model.js').ModelBim} template @param {string} host
 * @param {{ minGroupSize?: number, hourlyRate?: number, viva?: VivaIds }} [settings]
 */
export function liteDefinition(template, host, settings) {
  const bim = liteModel(template, host, settings);
  return { definition: semanticModelDefinition(bim, PBISM), signature: createHash('sha256').update(JSON.stringify(bim)).digest('hex').slice(0, 16) };
}

/** A daily refresh at REFRESH_TIME UTC. */
export const refreshSchedule = () => ({ value: { enabled: true, localTimeZoneId: 'UTC', days: DAYS, times: [REFRESH_TIME], notifyOption: 'MailOnFailure' } });

/**
 * Service principal credentials for the model's Dataverse data source. Viva Insights needs an analyst's sign-in.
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
