// @ts-check
/**
 * Dataverse Lite: the Power Query (M) for the weekly Power Platform dataflow that loads the Agent 365 Business
 * Analytics exports from Viva Insights into the dh_*week, dh_spendingpolicy and dh_agent tables.
 *
 * The Viva Insights connector signs in interactively only, so the installer can't make the dataflow: it writes
 * one query per table, and docs/DATAVERSE-LITE.md says how to paste them. Each query sums the export to one row
 * per person and week (Sunday start) and outputs the table's logical column names, with the dh_name row key.
 * Column names and aliases match core/valuelens_core/a365.py, after the same sanitising.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isVivaId } from '../../transform/dataflow.js';
import { tableSpec } from './schema.js';

/** @typedef {import('../../transform/a365-dataflow.js').A365ExportId} A365ExportId */
/**
 * key: groups rows (a dim's key is its primary column); week: the Sunday the date falls in, also a key;
 * sum and max aggregate; first keeps the first non-null value.
 * @typedef {{ name: string, from: string[], how: 'key' | 'week' | 'sum' | 'max' | 'first' }} Field
 * @typedef {{ table: string, exportId: A365ExportId, connectorTable: string | null, strict: boolean, rowKey: string[] | null, fields: Field[] }} DataflowQuery
 */

export const DATAFLOW_FOLDER = 'datahub-lite-dataflow';
export const DATAFLOW_NAME = 'DataHub App (Lite): weekly Agent 365 load';

const PERSON = ['PersonId', 'EntraId', 'EntraObjectId'];
const WEEK = /** @type {Field} */ ({ name: 'dh_weekstart', from: ['MetricDate'], how: 'week' });
const person = /** @type {Field} */ ({ name: 'dh_personid', from: PERSON, how: 'key' });
const f = (/** @type {string} */ name, /** @type {Field['how']} */ how, /** @type {string[]} */ ...from) => /** @type {Field} */ ({ name, from, how });

/** @type {readonly DataflowQuery[]} */
export const DATAFLOW_QUERIES = Object.freeze([
  {
    table: 'dh_copilotweek', exportId: 'm365', connectorTable: null, strict: true, rowKey: ['dh_personid', 'dh_weekstart'],
    fields: [person, WEEK,
      f('dh_assistedhours', 'sum', 'Copilot_assisted_hours'), f('dh_actions', 'sum', 'Total_Copilot_actions_taken'),
      f('dh_activedays', 'sum', 'Total_Copilot_active_days'), f('dh_enableddays', 'sum', 'Total_Copilot_enabled_days'),
      f('dh_chatprompts', 'sum', 'Copilot_Chat_prompts_submitted'), f('dh_meetinghours', 'sum', 'Meeting_hours_recapped_by_Copilot')],
  },
  {
    table: 'dh_agentweek', exportId: 'agent365', connectorTable: 'PersonAgentActivityMetrics', strict: true, rowKey: ['dh_personid', 'dh_agentid', 'dh_weekstart'],
    fields: [person, f('dh_agentid', 'key', 'AgentId'), WEEK, f('dh_sessions', 'sum', 'Conversational_agent_sessions')],
  },
  {
    table: 'dh_coworkweek', exportId: 'cowork', connectorTable: 'PersonCoworkActivityMetrics', strict: false, rowKey: ['dh_personid', 'dh_weekstart'],
    fields: [person, WEEK,
      f('dh_credits', 'sum', 'Cowork_AI_credits_consumed', 'Cowork_AI_credits_consumed_Cowork_value'),
      f('dh_tasks', 'sum', 'Cowork_tasks_completed'), f('dh_taskswithoutput', 'sum', 'Cowork_tasks_with_output'),
      f('dh_usertasks', 'sum', 'Cowork_user_initiated_tasks'), f('dh_scheduledtasks', 'sum', 'Cowork_scheduled_tasks'),
      f('dh_costusd', 'sum', 'Cowork_total_cost'), f('dh_active', 'max', 'Is_active_in_Microsoft_365_Copilot_Cowork')],
  },
  {
    table: 'dh_creditweek', exportId: 'consumption', connectorTable: 'PersonServiceCreditsMetrics', strict: false, rowKey: ['dh_personid', 'dh_serviceid', 'dh_spendingpolicyid', 'dh_weekstart'],
    fields: [person, f('dh_serviceid', 'key', 'ServiceId'), f('dh_spendingpolicyid', 'key', 'SpendingPolicyId'), WEEK,
      f('dh_peoplehistoricalid', 'first', 'PeopleHistoricalId'), f('dh_servicename', 'first', 'ServiceName'),
      f('dh_sessions', 'sum', 'Session_count'), f('dh_credits', 'sum', 'Total_Copilot_Credits_used'), f('dh_costusd', 'sum', 'Cost_in_USD')],
  },
  {
    table: 'dh_spendingpolicy', exportId: 'consumption', connectorTable: 'SpendingPolicyMetadata', strict: false, rowKey: null,
    fields: [f('dh_policyid', 'key', 'SpendingPolicyId'), f('dh_policyname', 'first', 'SpendingPolicyName', 'Name', 'PolicyName'),
      f('dh_status', 'first', 'Status'), f('dh_planlimit', 'first', 'PlanLimit'), f('dh_userlimit', 'first', 'UserLimit'),
      f('dh_includedservices', 'first', 'IncludedServices')],
  },
  {
    table: 'dh_agent', exportId: 'agent365', connectorTable: 'AgentMetadata', strict: false, rowKey: null,
    fields: [f('dh_agentkey', 'key', 'AgentId'), f('dh_agentname', 'first', 'AgentName', 'Name'), f('dh_creatortype', 'first', 'CreatorType'),
      f('dh_publishingsource', 'first', 'PublishingSource'), f('dh_version', 'first', 'Version'), f('dh_description', 'first', 'Description')],
  },
]);

/** Where an id the install record lacks goes; the user replaces it after pasting. */
export const placeholder = (/** @type {string} */ what) => `<${what}>`;
const EXPORT_LABELS = /** @type {Record<A365ExportId, string>} */ ({ m365: 'Microsoft 365 Copilot', agent365: 'Agent 365', cowork: 'Copilot Cowork', consumption: 'Consumption Insights', github: 'GitHub Copilot', usecases: 'Agent 365 use cases' });

/** @param {string} s  An M text literal. */
const m = (s) => `"${s.replace(/"/g, '""')}"`;
const ALLOWED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_';

/** @param {import('./schema.js').ColumnSpec} c */
const mType = (c) => (c.type === 'int' ? 'Int64.Type' : c.type === 'decimal' ? 'type number' : c.type === 'date' ? 'type date' : 'type text');

/**
 * One self-contained query for a Lite table.
 * @param {DataflowQuery} q
 * @param {{ partitionId?: string, queries?: Partial<Record<A365ExportId, string>> }} [ids]
 */
export function dataflowQuery(q, ids = {}) {
  const spec = tableSpec(q.table);
  const column = (/** @type {string} */ n) => /** @type {import('./schema.js').ColumnSpec} */ ([spec.key, ...spec.columns].find((c) => c.name === n));
  const partition = isVivaId(ids.partitionId ?? '') ? /** @type {string} */ (ids.partitionId).trim() : placeholder('Viva Insights partition id');
  const qid = ids.queries?.[q.exportId]?.trim();
  const query = qid && isVivaId(qid) ? qid : placeholder(`${EXPORT_LABELS[q.exportId]} export query id`);
  const read = (/** @type {string | null} */ t) => `VivaInsights.Data(${m(partition)}, null, ${m(query)}, ${t ? `[SchemaType = "Pivoted", TableName = ${m(t)}]` : '[SchemaType = "Pivoted"]'})`;
  const empty = '#table({}, {})';
  // Some exports serve their only table without a name.
  const source = q.strict ? read(q.connectorTable) : `try Table.Buffer(${read(q.connectorTable)}) otherwise try Table.Buffer(${read(null)}) otherwise ${empty}`;
  const value = (/** @type {Field} */ x) => {
    const pick = `Pick(r, {${x.from.map(m).join(', ')}})`;
    if (x.how === 'week') return `WeekOf(${pick})`;
    if (x.how === 'sum' || x.how === 'max' || column(x.name).type === 'decimal') return `Num(${pick})`;
    return x.name === 'dh_personid' ? `Low(Txt(${pick}))` : `Txt(${pick})`;
  };
  const rowType = `type table [${q.fields.map((x) => `${x.name} = nullable ${x.how === 'week' ? 'date' : x.how === 'sum' || x.how === 'max' || column(x.name).type === 'decimal' ? 'number' : 'text'}`).join(', ')}]`;
  const keys = q.fields.filter((x) => x.how === 'key' || x.how === 'week');
  const aggregate = (/** @type {Field} */ x) => {
    const c = column(x.name);
    const list = `List.RemoveNulls([${x.name}])`;
    const agg = x.how === 'sum' ? `List.Sum(${list})` : x.how === 'max' ? `List.Max(${list})` : `List.First(${list}, null)`;
    const out = c.type === 'int' ? `let v = ${agg} in if v = null then null else Number.Round(v)` : agg;
    const text = c.max && c.type !== 'int' && c.type !== 'decimal' ? `let v = ${agg} in if v = null then null else Text.Start(v, ${c.max})` : out;
    return `{"${x.name}", each ${c.type === 'text' || c.type === 'memo' ? text : out}, ${c.type === 'int' ? 'Int64.Type' : `type nullable ${mType(c).replace('type ', '')}`}}`;
  };
  const rowKey = q.rowKey
    ? `Table.AddColumn(Grouped, "dh_name", each Text.Combine({${q.rowKey.map((k) => (k === 'dh_weekstart' ? `Date.ToText([${k}], "yyyy-MM-dd")` : `[${k}] ?? ""`)).join(', ')}}, "|"), type text)`
    : 'Grouped';
  return `// ${q.table}: ${spec.description}
// Written by the DataHub App installer. Load to the existing table ${q.table}, matched on its key; don't delete rows that aren't in the query.
let
    Source = ${source},
    Clean = Table.TransformColumnNames(Source, (n) => Text.Combine(List.Select(Text.Split(Text.Combine(List.Transform(Text.ToList(n), (c) => if Text.Contains("${ALLOWED}", c) then c else " ")), " "), (p) => p <> ""), "_")),
    Pick = (r as record, names as list) => List.First(List.RemoveNulls(List.Transform(names, (n) => Record.FieldOrDefault(r, n, null))), null),
    Txt = (v) => if v = null then null else let t = Text.Trim(Text.From(v, "en-US")) in if t = "" then null else t,
    Low = (v) => if v = null then null else Text.Lower(v),
    Num = (v) => if v = null then null else if v is logical then (if v then 1 else 0) else if v is number then v else let t = Text.Lower(Text.Trim(Text.From(v, "en-US"))) in if t = "true" then 1 else if t = "false" then 0 else try Number.From(t, "en-US") otherwise null,
    WeekOf = (v) => if v = null then null else let d = try Date.From(v, "en-US") otherwise null in if d = null then null else Date.StartOfWeek(d, Day.Sunday),
    Rows = Table.FromRecords(List.Transform(Table.ToRecords(Clean), (r) => [
${q.fields.map((x) => `        ${x.name} = ${value(x)}`).join(',\n')}
    ]), ${rowType}),
    Kept = Table.SelectRows(Rows, each ${keys.map((k) => `[${k.name}] <> null`).filter((_, i) => i === 0 || keys[i].how === 'week').join(' and ')}),
    Grouped = Table.Group(Kept, {${keys.map((k) => m(k.name)).join(', ')}}, {${q.fields.filter((x) => !keys.includes(x)).map(aggregate).join(', ')}}),
    Keyed = ${rowKey}
in
    Keyed
`;
}

/**
 * Writes one .pq file per table into a folder next to the install record.
 * @param {import('../../install.js').Ctx} ctx
 * @returns {string | undefined}  The folder, or undefined if it couldn't be written.
 */
export function writeDataflowQueries(ctx) {
  const dir = join(ctx.configFile ? dirname(ctx.configFile) : process.cwd(), DATAFLOW_FOLDER);
  const ids = { partitionId: ctx.config.a365?.partitionId, queries: ctx.config.a365?.queries };
  try {
    mkdirSync(dir, { recursive: true });
    for (const q of DATAFLOW_QUERIES) writeFileSync(join(dir, `${q.table}.pq`), dataflowQuery(q, ids));
    return dir;
  } catch (err) {
    ctx.ui.warn(`Couldn't write the dataflow queries (${/** @type {Error} */ (err).message}).`);
    return undefined;
  }
}
