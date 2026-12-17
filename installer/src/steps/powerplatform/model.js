// @ts-check
/**
 * Dataverse Lite's semantic model: the A365 Core model (fabric/Add A365 Core/model.bim), so the app's A365 page
 * and the A365 Core report bind to it unchanged, with each partition reading Dataverse's SQL (TDS) endpoint as
 * the app registration instead of the Lakehouse. It runs in a Pro workspace with no Fabric capacity.
 *
 * Lite loads Agent 365 data by week, so its daily tables hold one row per week, dated the week's Sunday. Tables
 * Lite doesn't load stay empty; the app shows their pages as "Needs Fabric or Azure".
 */
import { createHash } from 'node:crypto';
import { semanticModelDefinition } from '../../clients/fabric.js';
import { PBISM, mString, setMParameter } from '../../transform/model.js';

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

/**
 * Each person's lower-case UPN, and their Entra ID, as "Key", with their UPN and department: the export's
 * PersonId is either when the UPN export is on.
 */
const PEOPLE = [
  'let',
  `        P = Table.SelectColumns(${dv('dh_person')}, {"dh_upn", "dh_entraid", "dh_department"}),`,
  `        L = Table.TransformColumns(P, {{"dh_upn", ${LOWER}}, {"dh_entraid", ${LOWER}}}),`,
  '        ByUpn = Table.AddColumn(L, "Key", each [dh_upn], type nullable text),',
  '        ById = Table.AddColumn(L, "Key", each [dh_entraid], type nullable text),',
  '        Keys = Table.SelectRows(Table.Combine({ByUpn, ById}), each [Key] <> null and [Key] <> "")',
  '    in',
  '        Table.Buffer(Table.Distinct(Keys, {"Key"}))',
].join('\n');

/**
 * A weekly fact: its columns renamed to the A365 Core ones, PersonId lower-cased, and optionally the person's
 * department from Entra as Organization.
 * @param {string} logical @param {Record<string, string>} map @param {boolean} [org]
 */
const fact = (logical, map, org = false) => [
  'let',
  `        F = Table.TransformColumns(Table.SelectColumns(${dv(logical)}, ${list(Object.keys(map))}), {{"dh_personid", ${LOWER}}}),`,
  ...(org
    ? [`        People = ${PEOPLE.replace(/\n/g, '\n    ')},`,
      '        J = Table.ExpandTableColumn(Table.NestedJoin(F, {"dh_personid"}, People, {"Key"}, "P", JoinKind.LeftOuter), "P", {"dh_department"}, {"Organization"})']
    : ['        J = F']),
  '    in',
  `        Table.RenameColumns(J, ${renames(map)})`,
].join('\n');

/** The people in any weekly table, matched to Entra by UPN or Entra ID: what a365_person_map holds on Fabric. */
const PERSON_MAP = [
  'let',
  '        Pick = (t as text) => Table.SelectColumns(Source{[Schema="dbo",Item=t]}[Data], {"dh_personid", "dh_weekstart"}),',
  '        All = Table.Combine({Pick("dh_copilotweek"), Pick("dh_agentweek"), Pick("dh_coworkweek"), Pick("dh_creditweek")}),',
  `        Known = Table.SelectRows(Table.TransformColumns(All, {{"dh_personid", ${LOWER}}}), each [dh_personid] <> null and [dh_personid] <> ""),`,
  '        Grouped = Table.Group(Known, {"dh_personid"}, {{"FirstSeen", each List.Min([dh_weekstart])}, {"LastSeen", each List.Max([dh_weekstart])}}),',
  `        Enabled = Table.SelectRows(Table.TransformColumns(Table.SelectColumns(${dv('dh_copilotweek')}, {"dh_personid", "dh_enableddays"}), {{"dh_personid", ${LOWER}}}), each [dh_enableddays] <> null and [dh_enableddays] > 0),`,
  '        Licensed = Table.AddColumn(Table.Distinct(Table.SelectColumns(Enabled, {"dh_personid"})), "Lic", each "true", type text),',
  '        WithLic = Table.ExpandTableColumn(Table.NestedJoin(Grouped, {"dh_personid"}, Licensed, {"dh_personid"}, "L", JoinKind.LeftOuter), "L", {"Lic"}, {"IsCopilotLicensed"}),',
  `        People = ${PEOPLE.replace(/\n/g, '\n    ')},`,
  '        Matched = Table.ExpandTableColumn(Table.NestedJoin(WithLic, {"dh_personid"}, People, {"Key"}, "P", JoinKind.LeftOuter), "P", {"dh_upn", "dh_department"}, {"UPN_Normalized", "Organization"}),',
  '        Method = Table.AddColumn(Matched, "MatchMethod", each if [UPN_Normalized] <> null then "identified" else "export_attributes", type text)',
  '    in',
  '        Table.RenameColumns(Method, {{"dh_personid", "PersonId"}})',
].join('\n');

/** Org data from Entra, which the flow loads into dh_person daily. */
const ORG_DATA = [
  'let',
  `        P = Table.TransformColumns(Table.SelectColumns(${dv('dh_person')}, {"dh_upn", "dh_displayname", "dh_department", "dh_jobtitle", "dh_companyname", "dh_officelocation", "dh_city", "dh_country"}), {{"dh_upn", ${LOWER}}})`,
  '    in',
  `        Table.RenameColumns(P, ${renames({ dh_upn: 'PersonId_Normalized', dh_displayname: 'displayName', dh_department: 'Organization', dh_jobtitle: 'JobTitle', dh_companyname: 'companyName', dh_officelocation: 'officeLocation', dh_city: 'city', dh_country: 'country' })})`,
].join('\n');

/** The Agent 365 tables the weekly dataflow loads, and the a365 table each one fills. */
const WEEKLY = Object.freeze({
  dh_copilotweek: 'a365_m365_person_week',
  dh_agentweek: 'a365_agent_person_day',
  dh_coworkweek: 'a365_cowork_person_day',
  dh_creditweek: 'a365_consumption_person_day',
  dh_agent: 'a365_agent_dim',
  dh_spendingpolicy: 'a365_spending_policy_dim',
});

/** The flow's loads, from dh_loadstatus, then each weekly table's rows, weeks and last change. */
const LOAD_STATUS = [
  'let',
  '        At = (d) => if d = null then null else DateTime.ToText(DateTime.From(d), "yyyy-MM-dd HH:mm:ss"),',
  `        Flow = Table.SelectColumns(${dv('dh_loadstatus')}, {"dh_name", "dh_lastrun", "dh_rows", "dh_status", "dh_message"}),`,
  '        FlowRows = Table.FromRecords(List.Transform(Table.ToRecords(Flow), (r) => [TableName = r[dh_name], Source = "Microsoft Graph (daily flow)", Status = r[dh_status], RowCount = r[dh_rows], MinDate = null, MaxDate = null, LoadedAt = At(r[dh_lastrun]), Detail = r[dh_message]])),',
  '        Week = (t as text, name as text, dated as logical) => let',
  '                D = Table.Buffer(Table.SelectColumns(Source{[Schema="dbo",Item=t]}[Data], if dated then {"dh_weekstart", "modifiedon"} else {"modifiedon"})),',
  '                N = Table.RowCount(D)',
  '            in',
  '                [TableName = name, Source = "Agent 365 export (weekly dataflow)", Status = if N = 0 then "No rows yet" else "Loaded", RowCount = N,',
  '                 MinDate = if dated and N > 0 then List.Min(D[dh_weekstart]) else null, MaxDate = if dated and N > 0 then List.Max(D[dh_weekstart]) else null,',
  '                 LoadedAt = if N = 0 then null else At(List.Max(D[modifiedon])), Detail = null],',
  `        Weekly = Table.FromRecords({${Object.entries(WEEKLY).map(([t, a]) => `Week(${mString(t)}, ${mString(a)}, ${t.endsWith('week')})`).join(', ')}})`,
  '    in',
  '        Table.Combine({FlowRows, Weekly})',
].join('\n');

/** The Data step for each A365 Core table Lite fills. Every other table keeps its empty typed table. */
const LITE_DATA = Object.freeze({
  a365_m365_person_week: fact('dh_copilotweek', { dh_personid: 'PersonId', dh_weekstart: 'MetricDate', dh_assistedhours: 'Copilot_assisted_hours', dh_actions: 'Total_Copilot_actions_taken', dh_activedays: 'Total_Copilot_active_days', dh_enableddays: 'Total_Copilot_enabled_days', dh_chatprompts: 'Copilot_Chat_prompts_submitted', dh_meetinghours: 'Meeting_hours_recapped_by_Copilot' }, true),
  a365_agent_person_day: fact('dh_agentweek', { dh_personid: 'PersonId', dh_agentid: 'AgentId', dh_weekstart: 'MetricDate', dh_sessions: 'Conversational_agent_sessions' }),
  a365_cowork_person_day: fact('dh_coworkweek', { dh_personid: 'PersonId', dh_weekstart: 'MetricDate', dh_credits: 'Cowork_AI_credits_consumed', dh_tasks: 'Cowork_tasks_completed', dh_taskswithoutput: 'Cowork_tasks_with_output', dh_usertasks: 'Cowork_user_initiated_tasks', dh_scheduledtasks: 'Cowork_scheduled_tasks', dh_costusd: 'Cowork_total_cost', dh_active: 'Is_active_in_Microsoft_365_Copilot_Cowork' }),
  a365_consumption_person_day: fact('dh_creditweek', { dh_personid: 'PersonId', dh_peoplehistoricalid: 'PeopleHistoricalId', dh_serviceid: 'ServiceId', dh_servicename: 'ServiceName', dh_spendingpolicyid: 'SpendingPolicyId', dh_weekstart: 'MetricDate', dh_costusd: 'Cost_in_USD', dh_sessions: 'Session_count', dh_credits: 'Total_Copilot_Credits_used' }),
  a365_agent_dim: `Table.RenameColumns(Table.SelectColumns(${dv('dh_agent')}, {"dh_agentkey", "dh_agentname", "dh_creatortype", "dh_publishingsource", "dh_version", "dh_description"}), ${renames({ dh_agentkey: 'AgentId', dh_agentname: 'AgentName', dh_creatortype: 'CreatorType', dh_publishingsource: 'PublishingSource', dh_version: 'Version', dh_description: 'Description' })})`,
  a365_spending_policy_dim: `Table.RenameColumns(Table.SelectColumns(${dv('dh_spendingpolicy')}, {"dh_policyid", "dh_policyname", "dh_status", "dh_planlimit", "dh_userlimit"}), ${renames({ dh_policyid: 'SpendingPolicyId', dh_policyname: 'SpendingPolicyName', dh_status: 'Status', dh_planlimit: 'PlanLimit', dh_userlimit: 'UserLimit' })})`,
  a365_person_map: PERSON_MAP,
  a365_load_status: LOAD_STATUS,
  'Org Data': ORG_DATA,
});
/** The A365 Core tables Lite fills. */
export const LITE_TABLES = Object.freeze(Object.keys(LITE_DATA));

const LAKEHOUSE = /Source = Sql\.Database\(#"Fabric SQL Endpoint", #"Lakehouse Name"\),(\s*)Data = try Source\{\[Schema="dbo", Item="[^"]+"\]\}\[Data\] otherwise (#table\(type table \[[^\]]*\], \{\}\)),/;

/**
 * One partition's M, reading Dataverse: Lite's query for the tables it fills, the empty typed table for the rest.
 * @param {string} table @param {string} expression @param {string} host
 */
export function litePartition(table, expression, host) {
  const m = LAKEHOUSE.exec(expression);
  if (!m) throw new Error(`The A365 Core model's "${table}" partition doesn't read the Lakehouse the usual way.`);
  const data = /** @type {Record<string, string>} */ (LITE_DATA)[table] ?? m[2];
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
 * The Lite model.bim: the A365 Core model reading Dataverse, plus the Graph usage table.
 * @param {import('../../transform/model.js').ModelBim} template  fabric/Add A365 Core/model.bim
 * @param {string} host  The environment's host, e.g. contoso.crm.dynamics.com
 * @param {{ minGroupSize?: number, hourlyRate?: number }} [settings]
 * @returns {import('../../transform/model.js').ModelBim}
 */
export function liteModel(template, host, settings = {}) {
  const model = structuredClone(template.model);
  for (const t of model.tables ?? []) {
    for (const p of t.partitions ?? []) {
      if (p.source?.type !== 'm') continue;
      const text = Array.isArray(p.source.expression) ? p.source.expression.join('\n') : String(p.source.expression);
      if (!text.includes('#"Fabric SQL Endpoint"')) continue;
      p.source.expression = litePartition(t.name, text, host);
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
 * @param {{ minGroupSize?: number, hourlyRate?: number }} [settings]
 */
export function liteDefinition(template, host, settings) {
  const bim = liteModel(template, host, settings);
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
