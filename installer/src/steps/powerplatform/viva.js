// @ts-check
/**
 * Dataverse Lite: the Power Query (M) that reads the Agent 365 Business Analytics exports from Viva Insights
 * straight into the Lite model's A365 tables. Power Apps dataflows can't use the Viva Insights connector, so this
 * data never lands in Dataverse: the model refreshes it with an Insights Analyst's sign-in, and holds only the
 * weeks Viva keeps.
 *
 * Each query sums the export to one row per key and date, with the A365 Core column names. Names and aliases
 * match core/valuelens_core/a365.py, after the same sanitising. No query mixes Viva Insights with Dataverse, so
 * privacy levels never block a refresh: the model's relationships join people to Org Data instead.
 */
import { A365_EXPORTS } from '../../transform/a365-dataflow.js';
import { isVivaId } from '../../transform/dataflow.js';

/** @typedef {import('../../transform/a365-dataflow.js').A365ExportId} A365ExportId */
/**
 * key: groups rows; date: the metric date, also a key; sum and max aggregate; first keeps the first non-null value.
 * @typedef {{ name: string, from: string[], how: 'key' | 'date' | 'sum' | 'max' | 'first' }} Field
 * @typedef {{ table: string, exportId: A365ExportId, connectorTable: string | null, fallback?: boolean, fields: Field[] }} VivaQuery
 * @typedef {{ partitionId?: string, queries?: Partial<Record<A365ExportId, string>> }} VivaIds
 */

/** @param {string} name @param {Field['how']} how @param {string[]} from */
const f = (name, how, ...from) => /** @type {Field} */ ({ name, from: from.length ? from : [name], how });
const PERSON = f('PersonId', 'key', 'PersonId', 'EntraId', 'EntraObjectId');
const DATE = f('MetricDate', 'date');
const HISTORICAL = f('PeopleHistoricalId', 'first');

/** The exports Lite reads. */
export const LITE_EXPORTS = /** @type {readonly A365ExportId[]} */ (Object.freeze(['m365', 'agent365', 'cowork', 'consumption']));

/** @type {readonly VivaQuery[]} */
export const VIVA_QUERIES = Object.freeze([
  {
    table: 'a365_m365_person_week', exportId: 'm365', connectorTable: null,
    fields: [PERSON, DATE, HISTORICAL, f('Organization', 'first'), f('FunctionType', 'first'),
      f('Copilot_assisted_hours', 'sum'), f('Total_Copilot_actions_taken', 'sum'), f('Total_Copilot_active_days', 'sum'),
      f('Total_Copilot_enabled_days', 'sum'), f('Copilot_Chat_prompts_submitted', 'sum'), f('Meeting_hours_recapped_by_Copilot', 'sum')],
  },
  {
    table: 'a365_agent_person_day', exportId: 'agent365', connectorTable: 'PersonAgentActivityMetrics',
    fields: [PERSON, f('AgentId', 'key'), DATE, HISTORICAL, f('Conversational_agent_sessions', 'sum')],
  },
  {
    table: 'a365_cowork_person_day', exportId: 'cowork', connectorTable: 'PersonCoworkActivityMetrics', fallback: true,
    fields: [PERSON, DATE, HISTORICAL,
      f('Cowork_AI_credits_consumed', 'sum', 'Cowork_AI_credits_consumed', 'Cowork_AI_credits_consumed_Cowork_value'),
      f('Cowork_tasks_completed', 'sum'), f('Cowork_tasks_with_output', 'sum'), f('Cowork_user_initiated_tasks', 'sum'),
      f('Cowork_scheduled_tasks', 'sum'), f('Cowork_total_cost', 'sum'), f('Is_active_in_Microsoft_365_Copilot_Cowork', 'max')],
  },
  {
    table: 'a365_consumption_person_day', exportId: 'consumption', connectorTable: 'PersonServiceCreditsMetrics',
    fields: [PERSON, f('ServiceId', 'key'), f('SpendingPolicyId', 'key'), DATE, HISTORICAL, f('ServiceName', 'first'),
      f('Session_count', 'sum'), f('Total_Copilot_Credits_used', 'sum'), f('Cost_in_USD', 'sum')],
  },
  {
    table: 'a365_spending_policy_dim', exportId: 'consumption', connectorTable: 'SpendingPolicyMetadata',
    fields: [f('SpendingPolicyId', 'key'), f('SpendingPolicyName', 'first', 'SpendingPolicyName', 'Name', 'PolicyName'),
      f('Status', 'first'), f('PlanLimit', 'max'), f('UserLimit', 'max')],
  },
  {
    table: 'a365_agent_dim', exportId: 'agent365', connectorTable: 'AgentMetadata',
    fields: [f('AgentId', 'key'), f('AgentName', 'first', 'AgentName', 'Name'), f('CreatorType', 'first'),
      f('PublishingSource', 'first'), f('Version', 'first'), f('Description', 'first')],
  },
]);

/** The A365 tables Lite reads from Viva Insights. */
export const VIVA_TABLES = Object.freeze([...VIVA_QUERIES.map((q) => q.table), 'a365_person_map']);

/** @param {VivaIds} ids @param {A365ExportId} id */
export const vivaConfigured = (ids, id) => isVivaId(ids.partitionId ?? '') && isVivaId(ids.queries?.[id] ?? '');

/** The Lite exports the ids cover. @param {VivaIds} ids */
export const vivaExports = (ids) => LITE_EXPORTS.filter((id) => vivaConfigured(ids, id));

/** @param {string} s  An M text literal. */
const m = (s) => `"${s.replace(/"/g, '""')}"`;
const ALLOWED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_';
const EMPTY = '#table({}, {})';

/**
 * One table's query, or null when the ids don't cover its export.
 * @param {VivaQuery} q
 * @param {VivaIds} ids
 * @param {{ safe?: boolean }} [o]  safe: a read that fails gives no rows instead of failing the refresh.
 */
export function vivaQuery(q, ids, o = {}) {
  if (!vivaConfigured(ids, q.exportId)) return null;
  const partition = /** @type {string} */ (ids.partitionId).trim();
  const query = /** @type {string} */ (ids.queries?.[q.exportId]).trim();
  const read = (/** @type {string | null} */ t) => `VivaInsights.Data(${m(partition)}, null, ${m(query)}, ${t ? `[SchemaType = "Pivoted", TableName = ${m(t)}]` : '[SchemaType = "Pivoted"]'})`;
  // Some exports serve their only table without a name.
  const raw = q.connectorTable && q.fallback ? `try Table.Buffer(${read(q.connectorTable)}) otherwise ${read(null)}` : read(q.connectorTable);
  const source = o.safe === false ? raw : `try Table.Buffer(${raw}) otherwise ${EMPTY}`;
  const numeric = (/** @type {Field} */ x) => x.how === 'sum' || x.how === 'max';
  const value = (/** @type {Field} */ x) => {
    const pick = `Pick(r, {${x.from.map(m).join(', ')}})`;
    if (x.how === 'date') return `DateOf(${pick})`;
    if (numeric(x)) return `Num(${pick})`;
    return x === PERSON ? `Low(Txt(${pick}))` : `Txt(${pick})`;
  };
  const kind = (/** @type {Field} */ x) => (x.how === 'date' ? 'date' : numeric(x) ? 'number' : 'text');
  const keys = q.fields.filter((x) => x.how === 'key' || x.how === 'date');
  const required = [keys[0], ...keys.filter((k) => k.how === 'date')];
  const aggregate = (/** @type {Field} */ x) => {
    const list = `List.RemoveNulls([${x.name}])`;
    const agg = x.how === 'sum' ? `List.Sum(${list})` : x.how === 'max' ? `List.Max(${list})` : `List.First(${list}, null)`;
    return `{${m(x.name)}, each ${agg}, type nullable ${kind(x)}}`;
  };
  return `let
        Source = ${source},
        Clean = Table.TransformColumnNames(Source, (n) => Text.Combine(List.Select(Text.Split(Text.Combine(List.Transform(Text.ToList(n), (c) => if Text.Contains("${ALLOWED}", c) then c else " ")), " "), (p) => p <> ""), "_")),
        Pick = (r as record, names as list) => List.First(List.RemoveNulls(List.Transform(names, (n) => Record.FieldOrDefault(r, n, null))), null),
        Txt = (v) => if v = null then null else let t = Text.Trim(Text.From(v, "en-US")) in if t = "" then null else t,
        Low = (v) => if v = null then null else Text.Lower(v),
        Num = (v) => if v = null then null else if v is logical then (if v then 1 else 0) else if v is number then v else let t = Text.Lower(Text.Trim(Text.From(v, "en-US"))) in if t = "true" then 1 else if t = "false" then 0 else try Number.From(t, "en-US") otherwise null,
        DateOf = (v) => if v = null then null else try Date.From(v, "en-US") otherwise null,
        Rows = Table.FromRecords(List.Transform(Table.ToRecords(Clean), (r) => [${q.fields.map((x) => `${x.name} = ${value(x)}`).join(', ')}]), type table [${q.fields.map((x) => `${x.name} = nullable ${kind(x)}`).join(', ')}]),
        Kept = Table.SelectRows(Rows, each ${required.map((k) => `[${k.name}] <> null`).join(' and ')}),
        Grouped = Table.Group(Kept, {${keys.map((k) => m(k.name)).join(', ')}}, {${q.fields.filter((x) => !keys.includes(x)).map(aggregate).join(', ')}})
    in
        Grouped`;
}

/** @param {string} table */
const queryFor = (table) => /** @type {VivaQuery} */ (VIVA_QUERIES.find((q) => q.table === table));

/**
 * The people in any Agent 365 fact, with the export's own organisation attributes: what a365_person_map holds on
 * Fabric. Identified (UPN) exports join Org Data on UPN_Normalized. Null when no export is set up.
 * @param {VivaIds} ids
 */
export function vivaPersonMap(ids) {
  if (!vivaExports(ids).length) return null;
  const read = (/** @type {string} */ t) => vivaQuery(queryFor(t), ids) ?? EMPTY;
  const indent = (/** @type {string} */ s) => s.replace(/\n/g, '\n    ');
  return `let
        M365 = ${indent(read('a365_m365_person_week'))},
        Agent = ${indent(read('a365_agent_person_day'))},
        Cowork = ${indent(read('a365_cowork_person_day'))},
        Credits = ${indent(read('a365_consumption_person_day'))},
        Seen = Table.Combine(List.Transform({M365, Agent, Cowork, Credits}, each Table.SelectColumns(_, {"PersonId", "PeopleHistoricalId", "MetricDate"}, MissingField.UseNull))),
        People = Table.Group(Table.SelectRows(Seen, each [PersonId] <> null), {"PersonId"}, {{"PeopleHistoricalId", each List.First(List.RemoveNulls([PeopleHistoricalId]), null), type nullable text}, {"FirstSeen", each List.Min(List.RemoveNulls([MetricDate])), type nullable date}, {"LastSeen", each List.Max(List.RemoveNulls([MetricDate])), type nullable date}}),
        Attributes = Table.Group(Table.SelectColumns(M365, {"PersonId", "Organization", "FunctionType", "Total_Copilot_enabled_days"}, MissingField.UseNull), {"PersonId"}, {{"Organization", each List.First(List.RemoveNulls([Organization]), null), type nullable text}, {"FunctionType", each List.First(List.RemoveNulls([FunctionType]), null), type nullable text}, {"IsCopilotLicensed", each let v = List.Max(List.RemoveNulls([Total_Copilot_enabled_days])) in if v <> null and v > 0 then "true" else null, type nullable text}}),
        Joined = Table.ExpandTableColumn(Table.NestedJoin(People, {"PersonId"}, Attributes, {"PersonId"}, "A", JoinKind.LeftOuter), "A", {"Organization", "FunctionType", "IsCopilotLicensed"}),
        Upn = Table.AddColumn(Joined, "UPN_Normalized", each if Text.Contains([PersonId], "@") then [PersonId] else null, type nullable text),
        Method = Table.AddColumn(Upn, "MatchMethod", each if [UPN_Normalized] <> null then "identified" else "export_attributes", type text)
    in
        Method`;
}

export const VIVA_SOURCE = 'Agent 365 export (Viva Insights)';
export const NOT_SET_UP = "Add the Viva Insights partition and export query IDs with the installer's update.";

/**
 * a365_load_status's Viva Insights rows: each table's rows and dates at the last refresh, or why it has none.
 * @param {VivaIds} ids
 */
export function vivaLoadStatus(ids) {
  const rows = VIVA_QUERIES.map((q) => {
    const raw = vivaQuery(q, ids, { safe: false });
    if (!raw) return `Unset(${m(q.table)}, ${m(A365_EXPORTS[q.exportId].label)})`;
    return `Row(${m(q.table)}, try Table.Buffer(${raw.replace(/\n/g, '\n    ')}))`;
  });
  return `let
        At = DateTime.ToText(DateTime.FixedLocalNow(), "yyyy-MM-dd HH:mm:ss"),
        Row = (name as text, r as record) => let
                N = if r[HasError] then null else Table.RowCount(r[Value]),
                D = if N = null or N = 0 or not Table.HasColumns(r[Value], "MetricDate") then {} else List.RemoveNulls(Table.Column(r[Value], "MetricDate"))
            in
                [TableName = name, Source = ${m(VIVA_SOURCE)}, Status = if r[HasError] then "Couldn't read" else if N = 0 then "No rows" else "Loaded", RowCount = N,
                 MinDate = List.Min(D), MaxDate = List.Max(D), LoadedAt = At, Detail = if r[HasError] then r[Error][Message] else null],
        Unset = (name as text, export as text) => [TableName = name, Source = ${m(VIVA_SOURCE)}, Status = "Not set up", RowCount = null, MinDate = null, MaxDate = null, LoadedAt = null,
                 Detail = "No " & export & " export query. " & ${m(NOT_SET_UP)}],
        Rows = Table.FromRecords({
            ${rows.join(',\n            ')}
        })
    in
        Rows`;
}
