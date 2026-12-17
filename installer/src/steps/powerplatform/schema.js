// @ts-check
/**
 * Dataverse Lite: the solution, tables and environment variables the Power Platform target makes.
 * Every table has a text primary column that is also its alternate key, so flows and dataflows upsert by it.
 */

export const PUBLISHER = Object.freeze({ uniqueName: 'datahub', friendlyName: 'DataHub App', prefix: 'dh', optionValuePrefix: 47310 });
export const SOLUTION = Object.freeze({ uniqueName: 'DataHubLite', friendlyName: 'DataHub App (Lite)', description: 'DataHub App on Dataverse: Graph usage, licences, org data and weekly Agent 365 exports.' });
export const ROLE_NAME = 'DataHub App Lite loader';
export const ROLE_MARK = 'Created by the DataHub App installer for the Power Platform target.';

/** @typedef {'text' | 'memo' | 'date' | 'datetime' | 'int' | 'decimal'} ColumnType */
/** @typedef {{ name: string, label: string, type: ColumnType, max?: number }} ColumnSpec */
/**
 * @typedef {object} TableSpec
 * @property {string} logical  Logical name, which is also its schema name in lower case.
 * @property {string} set  Entity set name in the Web API.
 * @property {string} label
 * @property {string} plural
 * @property {string} description
 * @property {ColumnSpec} key  The primary name column, and the alternate key on it.
 * @property {ColumnSpec[]} columns
 * @property {'flow' | 'dataflow'} loadedBy
 */

/** @type {readonly TableSpec[]} */
export const TABLES = Object.freeze([
  {
    logical: 'dh_person', set: 'dh_persons', label: 'DataHub person', plural: 'DataHub people', loadedBy: 'flow',
    description: 'One row per person: org data from Entra, and Microsoft 365 Copilot licence and last-28-day usage from the Graph usage report.',
    key: { name: 'dh_upn', label: 'User principal name', type: 'text', max: 320 },
    columns: [
      { name: 'dh_entraid', label: 'Entra object ID', type: 'text', max: 100 },
      { name: 'dh_displayname', label: 'Display name', type: 'text', max: 256 },
      { name: 'dh_department', label: 'Department', type: 'text', max: 256 },
      { name: 'dh_jobtitle', label: 'Job title', type: 'text', max: 256 },
      { name: 'dh_officelocation', label: 'Office location', type: 'text', max: 256 },
      { name: 'dh_city', label: 'City', type: 'text', max: 128 },
      { name: 'dh_country', label: 'Country', type: 'text', max: 128 },
      { name: 'dh_companyname', label: 'Company name', type: 'text', max: 256 },
      { name: 'dh_reportdate', label: 'Usage report date', type: 'date' },
      { name: 'dh_lastactivity', label: 'Last Copilot activity', type: 'date' },
      { name: 'dh_lastteams', label: 'Last activity in Teams', type: 'date' },
      { name: 'dh_lastword', label: 'Last activity in Word', type: 'date' },
      { name: 'dh_lastexcel', label: 'Last activity in Excel', type: 'date' },
      { name: 'dh_lastpowerpoint', label: 'Last activity in PowerPoint', type: 'date' },
      { name: 'dh_lastoutlook', label: 'Last activity in Outlook', type: 'date' },
      { name: 'dh_lastonenote', label: 'Last activity in OneNote', type: 'date' },
      { name: 'dh_lastloop', label: 'Last activity in Loop', type: 'date' },
      { name: 'dh_lastchat', label: 'Last activity in Copilot Chat (web)', type: 'date' },
      { name: 'dh_lastchatwork', label: 'Last activity in Copilot Chat (work)', type: 'date' },
      { name: 'dh_activedays28', label: 'Active days (28 days)', type: 'int' },
      { name: 'dh_prompts28', label: 'Prompts (28 days)', type: 'int' },
    ],
  },
  {
    logical: 'dh_loadstatus', set: 'dh_loadstatuses', label: 'DataHub load status', plural: 'DataHub load statuses', loadedBy: 'flow',
    description: 'The last run of each DataHub App load.',
    key: { name: 'dh_name', label: 'Load', type: 'text', max: 100 },
    columns: [
      { name: 'dh_lastrun', label: 'Last run', type: 'datetime' },
      { name: 'dh_rows', label: 'Rows', type: 'int' },
      { name: 'dh_status', label: 'Status', type: 'text', max: 40 },
      { name: 'dh_message', label: 'Message', type: 'memo', max: 4000 },
    ],
  },
  {
    logical: 'dh_copilotweek', set: 'dh_copilotweeks', label: 'DataHub Copilot week', plural: 'DataHub Copilot weeks', loadedBy: 'dataflow',
    description: 'Microsoft 365 Copilot use per person and week (Sunday start), from the Agent 365 Business Analytics export.',
    key: { name: 'dh_name', label: 'Row key', type: 'text', max: 200 },
    columns: [
      { name: 'dh_personid', label: 'Person ID', type: 'text', max: 320 },
      { name: 'dh_weekstart', label: 'Week start', type: 'date' },
      { name: 'dh_assistedhours', label: 'Copilot assisted hours', type: 'decimal' },
      { name: 'dh_actions', label: 'Copilot actions', type: 'int' },
      { name: 'dh_activedays', label: 'Copilot active days', type: 'int' },
      { name: 'dh_enableddays', label: 'Copilot enabled days', type: 'int' },
      { name: 'dh_chatprompts', label: 'Copilot Chat prompts', type: 'int' },
      { name: 'dh_meetinghours', label: 'Meeting hours recapped', type: 'decimal' },
    ],
  },
  {
    logical: 'dh_agentweek', set: 'dh_agentweeks', label: 'DataHub agent week', plural: 'DataHub agent weeks', loadedBy: 'dataflow',
    description: 'Agent sessions per person, agent and week (Sunday start), from the Agent 365 export.',
    key: { name: 'dh_name', label: 'Row key', type: 'text', max: 400 },
    columns: [
      { name: 'dh_personid', label: 'Person ID', type: 'text', max: 320 },
      { name: 'dh_agentid', label: 'Agent ID', type: 'text', max: 200 },
      { name: 'dh_weekstart', label: 'Week start', type: 'date' },
      { name: 'dh_sessions', label: 'Sessions', type: 'int' },
    ],
  },
  {
    logical: 'dh_coworkweek', set: 'dh_coworkweeks', label: 'DataHub Cowork week', plural: 'DataHub Cowork weeks', loadedBy: 'dataflow',
    description: 'Copilot Cowork use per person and week (Sunday start), from the Agent 365 Cowork export.',
    key: { name: 'dh_name', label: 'Row key', type: 'text', max: 200 },
    columns: [
      { name: 'dh_personid', label: 'Person ID', type: 'text', max: 320 },
      { name: 'dh_weekstart', label: 'Week start', type: 'date' },
      { name: 'dh_credits', label: 'Cowork credits', type: 'decimal' },
      { name: 'dh_tasks', label: 'Tasks completed', type: 'int' },
      { name: 'dh_taskswithoutput', label: 'Tasks with output', type: 'int' },
      { name: 'dh_usertasks', label: 'User-initiated tasks', type: 'int' },
      { name: 'dh_scheduledtasks', label: 'Scheduled tasks', type: 'int' },
      { name: 'dh_costusd', label: 'Cost (USD)', type: 'decimal' },
      { name: 'dh_active', label: 'Active', type: 'int' },
    ],
  },
  {
    logical: 'dh_creditweek', set: 'dh_creditweeks', label: 'DataHub credit week', plural: 'DataHub credit weeks', loadedBy: 'dataflow',
    description: 'Copilot credits per person, service, spending policy and week (Sunday start), from the Agent 365 Consumption Insights export.',
    key: { name: 'dh_name', label: 'Row key', type: 'text', max: 400 },
    columns: [
      { name: 'dh_personid', label: 'Person ID', type: 'text', max: 320 },
      { name: 'dh_peoplehistoricalid', label: 'People historical ID', type: 'text', max: 100 },
      { name: 'dh_serviceid', label: 'Service ID', type: 'text', max: 100 },
      { name: 'dh_servicename', label: 'Service name', type: 'text', max: 256 },
      { name: 'dh_spendingpolicyid', label: 'Spending policy ID', type: 'text', max: 100 },
      { name: 'dh_weekstart', label: 'Week start', type: 'date' },
      { name: 'dh_sessions', label: 'Sessions', type: 'int' },
      { name: 'dh_credits', label: 'Copilot credits', type: 'decimal' },
      { name: 'dh_costusd', label: 'Cost (USD)', type: 'decimal' },
    ],
  },
  {
    logical: 'dh_spendingpolicy', set: 'dh_spendingpolicies', label: 'DataHub spending policy', plural: 'DataHub spending policies', loadedBy: 'dataflow',
    description: 'Copilot credit spending policies, from the Agent 365 Consumption Insights export.',
    key: { name: 'dh_policyid', label: 'Spending policy ID', type: 'text', max: 100 },
    columns: [
      { name: 'dh_policyname', label: 'Name', type: 'text', max: 256 },
      { name: 'dh_status', label: 'Status', type: 'text', max: 40 },
      { name: 'dh_planlimit', label: 'Plan limit', type: 'decimal' },
      { name: 'dh_userlimit', label: 'User limit', type: 'decimal' },
      { name: 'dh_includedservices', label: 'Included services', type: 'memo', max: 4000 },
    ],
  },
  {
    logical: 'dh_agent', set: 'dh_agents', label: 'DataHub agent', plural: 'DataHub agents', loadedBy: 'dataflow',
    description: 'Agents, from the Agent 365 export.',
    key: { name: 'dh_agentkey', label: 'Agent ID', type: 'text', max: 200 },
    columns: [
      { name: 'dh_agentname', label: 'Agent name', type: 'text', max: 400 },
      { name: 'dh_creatortype', label: 'Creator type', type: 'text', max: 100 },
      { name: 'dh_publishingsource', label: 'Publishing source', type: 'text', max: 100 },
      { name: 'dh_version', label: 'Version', type: 'text', max: 100 },
      { name: 'dh_description', label: 'Description', type: 'memo', max: 4000 },
    ],
  },
]);

/** @param {string} logical */
export const tableSpec = (logical) => {
  const t = TABLES.find((x) => x.logical === logical);
  if (!t) throw new Error(`No Dataverse Lite table ${logical}.`);
  return t;
};

/** The alternate key's schema name on a table. @param {TableSpec} t */
export const keyName = (t) => `${t.logical}_key`;

/** The privileges the loader role grants on each table, at organisation depth. */
export const PRIVILEGE_VERBS = Object.freeze(['Create', 'Read', 'Write']);

/** @param {readonly TableSpec[]} [tables] @param {{ keyVault?: boolean }} [o]  With Key Vault, the flow also reads its secret environment variable. */
export const loaderPrivileges = (tables = TABLES, o = {}) => [
  ...tables.flatMap((t) => PRIVILEGE_VERBS.map((v) => `prv${v}${t.logical}`)),
  ...(o.keyVault ? ['prvReadEnvironmentVariableDefinition'] : []),
];

/** The environment variables the flow reads its sign-in from. */
export const ENV_VARS = Object.freeze({
  tenantId: { schemaName: 'dh_TenantId', displayName: 'DataHub App: tenant ID' },
  clientId: { schemaName: 'dh_ClientId', displayName: 'DataHub App: app registration client ID' },
  clientSecret: { schemaName: 'dh_ClientSecret', displayName: 'DataHub App: client secret', description: 'The app registration\'s client secret. Environment admins and system customisers can read it.' },
});

/**
 * With --key-vault, the secret environment variable that points at the client secret in Azure Key Vault, in place of
 * dh_ClientSecret. A variable's type can't change, so it has its own name.
 */
export const KV_SECRET_VAR = Object.freeze({
  schemaName: 'dh_ClientSecretKv',
  displayName: 'DataHub App: client secret (Key Vault)',
  description: 'Points at the app registration\'s client secret in Azure Key Vault. Only the flow reads the secret.',
  secret: true,
});

/** @param {string} text */
const label = (text) => ({
  '@odata.type': 'Microsoft.Dynamics.CRM.Label',
  LocalizedLabels: [{ '@odata.type': 'Microsoft.Dynamics.CRM.LocalizedLabel', Label: text, LanguageCode: 1033 }],
});

const NONE = { Value: 'None', CanBeChanged: true, ManagedPropertyLogicalName: 'canmodifyrequirementlevelsettings' };

/**
 * An AttributeMetadata for a column.
 * @param {ColumnSpec} c
 * @param {{ primary?: boolean }} [o]
 */
export function attributeMetadata(c, o = {}) {
  const base = { SchemaName: c.name, DisplayName: label(c.label), RequiredLevel: o.primary ? { ...NONE, Value: 'ApplicationRequired' } : NONE };
  switch (c.type) {
    case 'text':
      return { '@odata.type': 'Microsoft.Dynamics.CRM.StringAttributeMetadata', ...base, MaxLength: c.max ?? 100, FormatName: { Value: 'Text' }, ...(o.primary ? { IsPrimaryName: true } : {}) };
    case 'memo':
      return { '@odata.type': 'Microsoft.Dynamics.CRM.MemoAttributeMetadata', ...base, MaxLength: c.max ?? 4000, Format: 'TextArea' };
    case 'date':
      return { '@odata.type': 'Microsoft.Dynamics.CRM.DateTimeAttributeMetadata', ...base, Format: 'DateOnly', DateTimeBehavior: { Value: 'DateOnly' } };
    case 'datetime':
      return { '@odata.type': 'Microsoft.Dynamics.CRM.DateTimeAttributeMetadata', ...base, Format: 'DateAndTime', DateTimeBehavior: { Value: 'UserLocal' } };
    case 'int':
      return { '@odata.type': 'Microsoft.Dynamics.CRM.IntegerAttributeMetadata', ...base, Format: 'None', MinValue: -2147483648, MaxValue: 2147483647 };
    case 'decimal':
      return { '@odata.type': 'Microsoft.Dynamics.CRM.DecimalAttributeMetadata', ...base, Precision: 4, MinValue: -100000000000, MaxValue: 100000000000 };
    default:
      throw new Error(`Unknown column type ${/** @type {any} */ (c).type}.`);
  }
}

/**
 * An EntityMetadata for a table, with only its primary name column. The other columns are added after.
 * @param {TableSpec} t
 */
export const entityMetadata = (t) => ({
  '@odata.type': 'Microsoft.Dynamics.CRM.EntityMetadata',
  SchemaName: t.logical,
  DisplayName: label(t.label),
  DisplayCollectionName: label(t.plural),
  Description: label(t.description),
  OwnershipType: 'OrganizationOwned',
  HasActivities: false,
  HasNotes: false,
  IsActivity: false,
  Attributes: [attributeMetadata(t.key, { primary: true })],
});

/** @param {TableSpec} t */
export const keyMetadata = (t) => ({ SchemaName: keyName(t), DisplayName: label(`${t.label} key`), KeyAttributes: [t.key.name] });
