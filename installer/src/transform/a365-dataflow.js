// @ts-check
/**
 * A365 Core (preview): the Dataflow Gen2 that lands the Agent 365 Business Analytics exports from
 * Viva Insights into `a365_raw_*` Lakehouse tables, as text with ISO dates. The A365 Core notebook
 * types and merges them. Table names mirror EXPORTS in core/valuelens_core/a365.py (tests check).
 */
import { createHash } from 'node:crypto';
import { isVivaId } from './dataflow.js';

/** @typedef {'m365' | 'agent365' | 'cowork' | 'consumption' | 'github' | 'sessions'} A365ExportId */

/** @type {Record<A365ExportId, { label: string, required: boolean, tables: [string, string | null][] }>} */
export const A365_EXPORTS = {
  m365: { label: 'Microsoft 365 Copilot', required: true, tables: [['a365_raw_m365_person', null]] },
  agent365: {
    label: 'Agent 365', required: true, tables: [
      ['a365_raw_agent_activity', 'PersonAgentActivityMetrics'],
      ['a365_raw_agent_billed', 'AgentUserBilledMetrics'],
      ['a365_raw_agent_resource_billed', 'AgentResourceBilledMetrics'],
      ['a365_raw_agent_usecase', 'AgentUseCaseMetrics'],
      ['a365_raw_agent_people', 'PeopleMetadata'],
      ['a365_raw_agent_meta', 'AgentMetadata'],
      ['a365_raw_usecase_meta', 'AgentUseCaseMetadata'],
    ],
  },
  cowork: {
    label: 'Copilot Cowork', required: false, tables: [
      ['a365_raw_cowork_activity', 'PersonCoworkActivityMetrics'],
      ['a365_raw_cowork_people', 'PeopleMetaData'],
    ],
  },
  consumption: {
    label: 'Consumption Insights', required: false, tables: [
      ['a365_raw_credits', 'PersonServiceCreditsMetrics'],
      ['a365_raw_credits_people', 'PeopleMetaData'],
      ['a365_raw_spending_policy', 'SpendingPolicyMetadata'],
    ],
  },
  github: {
    label: 'GitHub Copilot', required: false, tables: [
      ['a365_raw_github_activity', 'GitHubCopilotDailyExportData_GitHubCopilotActivity'],
      ['a365_raw_github_people', 'GitHubCopilotDailyExportData_HR'],
    ],
  },
  // One row per person, session and day; the notebook rolls it up.
  sessions: {
    label: 'Consumption Insights (session level)', required: false, tables: [
      ['a365_raw_sessions', 'PersonSessionCreditsMetrics'],
    ],
  },
};

/**
 * Raw tables every refresh must load. Any other table the export lacks or can't serve (exports differ by
 * tenant and version) lands empty instead of failing the refresh; the notebook then keeps its previous data.
 */
export const A365_STRICT_TABLES = new Set(['a365_raw_m365_person', 'a365_raw_agent_activity']);

/** Tables some exports serve as the export's only table, with no table name. */
export const A365_SINGLE_TABLE_FALLBACK = new Set(['a365_raw_cowork_activity']);

/** What a table that couldn't be read lands as. */
const UNAVAILABLE = '#table(type table [DataHub_export_unavailable = text], {})';

export const A365_EXPORT_IDS = /** @type {A365ExportId[]} */ (Object.keys(A365_EXPORTS));

/**
 * @typedef {{ partitionId: string, queries: Partial<Record<A365ExportId, string>>, workspaceId: string, lakehouseId: string }} A365DataflowOptions
 */

/** @param {string} s  An M text literal. */
const m = (s) => `"${s.replace(/"/g, '""')}"`;

/** A stable query id per query name, so updateDefinition doesn't churn them. */
const queryId = (/** @type {string} */ name) => {
  const h = createHash('sha1').update(`datahub-a365:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/**
 * The exports to load, in order, after checking the ids. Required exports must be configured.
 * @param {A365DataflowOptions} o
 */
export function a365Exports(o) {
  if (!isVivaId(o.partitionId)) throw new Error(`The Viva partition id should be a GUID; got "${o.partitionId}".`);
  /** @type {A365ExportId[]} */
  const out = [];
  for (const id of A365_EXPORT_IDS) {
    const q = o.queries?.[id]?.trim();
    if (!q) {
      if (A365_EXPORTS[id].required) throw new Error(`The ${A365_EXPORTS[id].label} export query id is required.`);
      continue;
    }
    if (!isVivaId(q)) throw new Error(`The ${A365_EXPORTS[id].label} query id should be a GUID; got "${q}".`);
    out.push(id);
  }
  return out;
}

const ALLOWED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_';

/** @param {A365DataflowOptions} o */
export function a365Mashup(o) {
  const parts = ['section Section1;'];
  for (const id of a365Exports(o)) {
    for (const [table, connectorTable] of A365_EXPORTS[id].tables) {
      const options = connectorTable ? `[SchemaType = "Pivoted", TableName = ${m(connectorTable)}]` : '[SchemaType = "Pivoted"]';
      const read = (/** @type {string} */ opts) => `VivaInsights.Data(${m(o.partitionId.trim())}, null, ${m(/** @type {string} */ (o.queries[id]).trim())}, ${opts})`;
      // Buffer only the first row to test the read: a bad table name or service error surfaces inside the
      // try, and the full read still streams (buffering a multi-million-row export runs out of memory).
      const readable = (/** @type {string} */ r) => `not (try Table.Buffer(Table.FirstN(${r}, 1)))[HasError]`;
      const plain = read('[SchemaType = "Pivoted"]');
      const source = A365_STRICT_TABLES.has(table)
        ? read(options)
        : `if ${readable(read(options))} then ${read(options)} else ${A365_SINGLE_TABLE_FALLBACK.has(table)
          ? `if ${readable(plain)} then ${plain} else ${UNAVAILABLE}`
          : UNAVAILABLE}`;
      const destination = `${table}_DataDestination`;
      // Column names keep letters, digits and _ (runs of anything else become one _), as the
      // notebook's sanitise() does; values become text with ISO dates.
      parts.push(`[DataDestinations = {[Definition = [Kind = "Reference", QueryName = "${destination}", IsNewTarget = true], Settings = [Kind = "Automatic", TypeSettings = [Kind = "Table"]]]}]
shared ${table} = let
    Source = ${source},
    Renamed = Table.TransformColumnNames(Source, (n) => Text.Combine(List.Select(Text.Split(Text.Combine(List.Transform(Text.ToList(n), (c) => if Text.Contains("${ALLOWED}", c) then c else " ")), " "), (p) => p <> ""), "_")),
    AsText = Table.TransformColumns(Renamed, {}, each if _ is null then null else if _ is date then Date.ToText(_, "yyyy-MM-dd") else if _ is datetime then DateTime.ToText(_, "yyyy-MM-dd") else if _ is datetimezone then DateTimeZone.ToText(_, "yyyy-MM-dd") else Text.From(_, "en-US")),
    Typed = Table.TransformColumnTypes(AsText, List.Transform(Table.ColumnNames(AsText), each {_, type text}))
in
    Typed;
shared ${destination} = let
    Pattern = Lakehouse.Contents([HierarchicalNavigation = null, CreateNavigationProperties = false, EnableFolding = false]),
    Navigation_1 = Pattern{[workspaceId = ${m(o.workspaceId)}]}[Data],
    Navigation_2 = Navigation_1{[lakehouseId = ${m(o.lakehouseId)}]}[Data],
    TableNavigation = Navigation_2{[Id = ${m(table)}, ItemKind = "Table"]}?[Data]?
in
    TableNavigation;`);
    }
  }
  return `${parts.join('\n')}\n`;
}

/**
 * @param {string} displayName
 * @param {A365DataflowOptions} o
 * @param {any[]} [connections]  The connections the Dataflow was saved with, so an update keeps its sign-ins.
 */
export function a365QueryMetadata(displayName, o, connections = []) {
  /** @type {Record<string, any>} */
  const queriesMetadata = {};
  for (const id of a365Exports(o)) {
    for (const [table] of A365_EXPORTS[id].tables) {
      const destination = `${table}_DataDestination`;
      // loadEnabled is "Enable staging": not needed, and it would double the capacity used.
      queriesMetadata[table] = { queryId: queryId(table), queryName: table, loadEnabled: false };
      queriesMetadata[destination] = { queryId: queryId(destination), queryName: destination, isHidden: true, loadEnabled: false };
    }
  }
  return { formatVersion: '202502', computeEngineSettings: {}, name: displayName, queryGroups: [], documentLocale: 'en-US', queriesMetadata, connections };
}

/** @param {string} text */
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

/**
 * @param {string} displayName
 * @param {A365DataflowOptions} o
 * @param {any[]} [connections]  The connections the Dataflow was saved with, so an update keeps its sign-ins.
 */
export function a365DataflowDefinition(displayName, o, connections = []) {
  const platform = {
    $schema: 'https://developer.microsoft.com/json-schemas/fabric/gitIntegration/platformProperties/2.0.0/schema.json',
    metadata: { type: 'Dataflow', displayName },
    config: { version: '2.0', logicalId: '00000000-0000-0000-0000-000000000000' },
  };
  return {
    parts: [
      { path: 'queryMetadata.json', payload: b64(JSON.stringify(a365QueryMetadata(displayName, o, connections), null, 2)), payloadType: 'InlineBase64' },
      { path: 'mashup.pq', payload: b64(a365Mashup(o)), payloadType: 'InlineBase64' },
      { path: '.platform', payload: b64(JSON.stringify(platform, null, 2)), payloadType: 'InlineBase64' },
    ],
  };
}

/** A signature of everything the definition depends on; the installer updates the Dataflow when it changes. */
export const a365DataflowSignature = (/** @type {A365DataflowOptions} */ o) =>
  createHash('sha256').update(a365Mashup(o)).digest('hex').slice(0, 16);
