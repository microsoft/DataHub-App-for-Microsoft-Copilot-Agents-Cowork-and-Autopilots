// @ts-check
/**
 * Dataverse Lite's daily cloud flow. It calls only HTTP actions, signing in as the app registration with the
 * environment variables, so it needs no connections and runs as soon as it's turned on.
 * With Key Vault, it first reads the client secret through Dataverse's RetrieveEnvironmentVariableSecretValue, on a
 * Dataverse connection that signs in as the same app, and hides every HTTP action's inputs in run history.
 * Each load pages through Microsoft Graph, maps a page and upserts it into Dataverse by alternate key.
 */
import { ENV_VARS, KV_SECRET_VAR, tableSpec } from './schema.js';

export const FLOW_NAME = 'DataHub App: daily load';
export const FLOW_DESCRIPTION = 'Loads people, licences and Microsoft 365 Copilot usage from Microsoft Graph into Dataverse. Made by the DataHub App installer.';
export const TRIGGER = 'Daily';
export const PAGE_SIZE = 500;
const GRAPH = 'https://graph.microsoft.com';

export const USERS_URL = `${GRAPH}/v1.0/users?$select=id,userPrincipalName,displayName,department,jobTitle,officeLocation,city,country,companyName&$filter=accountEnabled eq true&$top=${PAGE_SIZE}`;
export const USAGE_URL = `${GRAPH}/beta/reports/getMicrosoft365CopilotUsageUserDetail(period='D28')?$format=application/json&$top=${PAGE_SIZE}`;

/** A flow parameter that reads an environment variable. @param {string} schemaName */
export const envParam = (schemaName) => `${schemaName} (${schemaName})`;
/** @param {string} schemaName */
const param = (schemaName) => `@parameters('${envParam(schemaName)}')`;

export const DATAVERSE_API = 'shared_commondataserviceforapps';
const GET_SECRET = 'Get_secret';

/** @param {string} audience @param {boolean} kv */
const appAuth = (audience, kv) => ({
  type: 'ActiveDirectoryOAuth',
  authority: 'https://login.microsoftonline.com',
  tenant: param(ENV_VARS.tenantId.schemaName),
  audience,
  clientId: param(ENV_VARS.clientId.schemaName),
  secret: kv ? `@body('${GET_SECRET}')?['EnvironmentVariableSecretValue']` : param(ENV_VARS.clientSecret.schemaName),
});

/** With Key Vault, run history hides an HTTP action's inputs, as they hold the secret. @param {boolean} kv @param {string[]} [props] */
const secure = (kv, props = ['inputs']) => (kv ? { runtimeConfiguration: { secureData: { properties: props } } } : {});

/** Reads the client secret from Key Vault, as the app, through the secret environment variable. */
const getSecret = () => ({
  type: 'OpenApiConnection',
  runAfter: {},
  inputs: {
    host: { connectionName: DATAVERSE_API, operationId: 'PerformUnboundAction', apiId: `/providers/Microsoft.PowerApps/apis/${DATAVERSE_API}` },
    parameters: { actionName: 'RetrieveEnvironmentVariableSecretValue', 'item/EnvironmentVariableName': KV_SECRET_VAR.schemaName },
    authentication: "@parameters('$authentication')",
  },
  ...secure(true, ['inputs', 'outputs']),
});

/** The value, or null when it's missing or empty. Graph's reports give "" for a date never reached. @param {string} expr */
const orNull = (expr) => `@if(empty(${expr}), null, ${expr})`;
/** An OData key literal for a value, with quotes doubled and the rest URI-encoded. @param {string} expr */
const keyLiteral = (expr) => `encodeUriComponent(replace(${expr}, '''', ''''''))`;

/**
 * A Select that maps Graph rows to UpsertMultiple targets. Keys that start with an at sign are doubled
 * (two at signs), or the flow would read them as expressions.
 * @param {string} from
 * @param {string} logical
 * @param {string} keyExpr
 * @param {Record<string, string>} columns
 */
function mapRows(from, logical, keyExpr, columns) {
  const t = tableSpec(logical);
  return {
    type: 'Select',
    inputs: {
      from,
      select: {
        '@@odata.type': `Microsoft.Dynamics.CRM.${t.logical}`,
        '@@odata.id': `@{concat('${t.set}(${t.key.name}=''', ${keyLiteral(keyExpr)}, ''')')}`,
        ...columns,
      },
    },
  };
}

/** @param {string} org @param {string} logical @param {string} body @param {boolean} kv */
const upsertMultiple = (org, logical, body, kv) => ({
  type: 'Http',
  inputs: {
    method: 'POST',
    uri: `${org}/api/data/v9.2/${tableSpec(logical).set}/Microsoft.Dynamics.CRM.UpsertMultiple`,
    headers: { 'Content-Type': 'application/json', 'OData-Version': '4.0', 'OData-MaxVersion': '4.0' },
    body: { Targets: body },
    authentication: appAuth(org, kv),
  },
  ...secure(kv),
});

/**
 * One paged load: Until there's no next page, get a page, map it, upsert it and count it.
 * @param {{ org: string, name: string, next: string, rows: string, logical: string, keyField: string, columns: Record<string, string>, kv: boolean }} o
 */
function pagedLoad(o) {
  const get = `Get_${o.name}_page`;
  const map = `Map_${o.name}_page`;
  return {
    type: 'Until',
    expression: `@equals(variables('${o.next}'), '')`,
    limit: { count: 1000, timeout: 'PT3H' },
    actions: {
      [get]: {
        type: 'Http',
        runAfter: {},
        inputs: { method: 'GET', uri: `@variables('${o.next}')`, authentication: appAuth(GRAPH, o.kv) },
        runtimeConfiguration: { secureData: { properties: ['inputs'] } },
      },
      [map]: { ...mapRows(`@body('${get}')?['value']`, o.logical, `item()?['${o.keyField}']`, o.columns), runAfter: { [get]: ['Succeeded'] } },
      [`If_${o.name}_rows`]: {
        type: 'If',
        runAfter: { [map]: ['Succeeded'] },
        expression: { greater: [`@length(body('${map}'))`, 0] },
        actions: {
          [`Upsert_${o.name}`]: { ...upsertMultiple(o.org, 'dh_person', `@body('${map}')`, o.kv), runAfter: {} },
          [`Count_${o.name}`]: {
            type: 'IncrementVariable',
            runAfter: { [`Upsert_${o.name}`]: ['Succeeded'] },
            inputs: { name: o.rows, value: `@length(body('${map}'))` },
          },
        },
        else: { actions: {} },
      },
      [`Next_${o.name}_page`]: {
        type: 'SetVariable',
        runAfter: { [`If_${o.name}_rows`]: ['Succeeded'] },
        inputs: { name: o.next, value: `@{coalesce(body('${get}')?['@odata.nextLink'], '')}` },
      },
    },
  };
}

/** @param {string} name @param {'String' | 'Integer'} type @param {string | number} value */
const initVar = (name, type, value) => ({ type: 'InitializeVariable', inputs: { variables: [{ name, type: type.toLowerCase(), value }] } });

/**
 * Writes a load's row in dh_loadstatus. PATCH by alternate key creates the row the first time.
 * @param {string} org @param {string} load @param {string} scope @param {string} rows @param {boolean} ok @param {boolean} kv
 */
function writeStatus(org, load, scope, rows, ok, kv) {
  const t = tableSpec('dh_loadstatus');
  return {
    type: 'Http',
    runAfter: { [scope]: ok ? ['Succeeded'] : ['Failed', 'TimedOut'] },
    inputs: {
      method: 'PATCH',
      uri: `${org}/api/data/v9.2/${t.set}(${t.key.name}='${load}')`,
      headers: { 'Content-Type': 'application/json', 'OData-Version': '4.0', 'OData-MaxVersion': '4.0' },
      body: {
        dh_lastrun: "@{utcNow()}",
        dh_rows: `@variables('${rows}')`,
        dh_status: ok ? 'Succeeded' : 'Failed',
        dh_message: ok ? '' : `@{concat('The ${load} load failed after ', string(variables('${rows}')), ' rows. Open the flow run history for the error.')}`,
      },
      authentication: appAuth(org, kv),
    },
    ...secure(kv),
  };
}

const PEOPLE_COLUMNS = {
  dh_entraid: "@item()?['id']",
  dh_displayname: "@item()?['displayName']",
  dh_department: "@item()?['department']",
  dh_jobtitle: "@item()?['jobTitle']",
  dh_officelocation: "@item()?['officeLocation']",
  dh_city: "@item()?['city']",
  dh_country: "@item()?['country']",
  dh_companyname: "@item()?['companyName']",
};

/** Usage report fields to dh_person columns. */
export const USAGE_DATES = Object.freeze({
  dh_reportdate: 'reportRefreshDate',
  dh_lastactivity: 'lastActivityDate',
  dh_lastteams: 'microsoftTeamsCopilotLastActivityDate',
  dh_lastword: 'wordCopilotLastActivityDate',
  dh_lastexcel: 'excelCopilotLastActivityDate',
  dh_lastpowerpoint: 'powerPointCopilotLastActivityDate',
  dh_lastoutlook: 'outlookCopilotLastActivityDate',
  dh_lastonenote: 'oneNoteCopilotLastActivityDate',
  dh_lastloop: 'loopCopilotLastActivityDate',
  dh_lastchat: 'copilotChatLastActivityDate',
  dh_lastchatwork: 'copilotChatWorkLastActivityDate',
});

const period = "first(item()?['copilotActivityUserDetailsByPeriod'])";
const USAGE_COLUMNS = {
  ...Object.fromEntries(Object.entries(USAGE_DATES).map(([col, field]) => [col, orNull(`item()?['${field}']`)])),
  dh_activedays28: `@if(empty(item()?['copilotActivityUserDetailsByPeriod']), null, ${period}?['activeUsageDaysAllApps'])`,
  dh_prompts28: `@if(empty(item()?['copilotActivityUserDetailsByPeriod']), null, ${period}?['promptsSubmittedAllApps'])`,
};

/**
 * The flow's definition: people from Entra, then Copilot usage, each with its load status.
 * @param {string} org  The environment's Dataverse URL, e.g. https://contoso.crm.dynamics.com
 * @param {{ keyVault?: boolean }} [o]  Read the client secret from Key Vault, not dh_ClientSecret.
 */
export function dailyLoadDefinition(org, o = {}) {
  const base = org.replace(/\/+$/, '');
  const kv = !!o.keyVault;
  // A secret environment variable can't be a flow parameter: Get_secret reads it.
  const vars = Object.values(ENV_VARS).filter((v) => !kv || v !== ENV_VARS.clientSecret);
  const parameters = Object.fromEntries(
    vars.map((v) => [envParam(v.schemaName), { defaultValue: '', type: 'String', metadata: { schemaName: v.schemaName } }]),
  );
  return {
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
    contentVersion: '1.0.0.0',
    parameters: { $connections: { defaultValue: {}, type: 'Object' }, $authentication: { defaultValue: {}, type: 'SecureObject' }, ...parameters },
    triggers: { [TRIGGER]: { type: 'Recurrence', recurrence: { frequency: 'Day', interval: 1, startTime: '2026-01-01T03:00:00Z' } } },
    actions: {
      ...(kv ? { [GET_SECRET]: getSecret() } : {}),
      Init_people_next: { ...initVar('peopleNext', 'String', USERS_URL), runAfter: kv ? { [GET_SECRET]: ['Succeeded'] } : {} },
      Init_people_rows: { ...initVar('peopleRows', 'Integer', 0), runAfter: { Init_people_next: ['Succeeded'] } },
      Init_usage_next: { ...initVar('usageNext', 'String', USAGE_URL), runAfter: { Init_people_rows: ['Succeeded'] } },
      Init_usage_rows: { ...initVar('usageRows', 'Integer', 0), runAfter: { Init_usage_next: ['Succeeded'] } },
      Load_people: {
        type: 'Scope',
        runAfter: { Init_usage_rows: ['Succeeded'] },
        actions: {
          Until_people_done: { ...pagedLoad({ org: base, name: 'people', next: 'peopleNext', rows: 'peopleRows', logical: 'dh_person', keyField: 'userPrincipalName', columns: PEOPLE_COLUMNS, kv }), runAfter: {} },
        },
      },
      People_ok: writeStatus(base, 'people', 'Load_people', 'peopleRows', true, kv),
      People_failed: writeStatus(base, 'people', 'Load_people', 'peopleRows', false, kv),
      Load_usage: {
        type: 'Scope',
        runAfter: { Load_people: ['Succeeded', 'Failed', 'TimedOut'] },
        actions: {
          Until_usage_done: { ...pagedLoad({ org: base, name: 'usage', next: 'usageNext', rows: 'usageRows', logical: 'dh_person', keyField: 'userPrincipalName', columns: USAGE_COLUMNS, kv }), runAfter: {} },
        },
      },
      Usage_ok: writeStatus(base, 'copilot-usage', 'Load_usage', 'usageRows', true, kv),
      Usage_failed: writeStatus(base, 'copilot-usage', 'Load_usage', 'usageRows', false, kv),
      If_a_load_failed: {
        type: 'If',
        runAfter: { People_ok: ['Succeeded', 'Skipped', 'Failed'], People_failed: ['Succeeded', 'Skipped', 'Failed'], Usage_ok: ['Succeeded', 'Skipped', 'Failed'], Usage_failed: ['Succeeded', 'Skipped', 'Failed'] },
        expression: { or: [{ not: { equals: ["@actions('Load_people')?['status']", 'Succeeded'] } }, { not: { equals: ["@actions('Load_usage')?['status']", 'Succeeded'] } }] },
        actions: { Fail_the_run: { type: 'Terminate', runAfter: {}, inputs: { runStatus: 'Failed', runError: { code: 'LoadFailed', message: 'A DataHub App load failed. dh_loadstatus has which one.' } } } },
        else: { actions: {} },
      },
    },
  };
}

/**
 * The workflow's clientdata. With a Dataverse connection (Key Vault), the flow reads its secret on it.
 * @param {string} org @param {{ connectionId?: string }} [o]
 */
export const dailyLoadClientData = (org, o = {}) => JSON.stringify({
  properties: {
    connectionReferences: o.connectionId
      ? { [DATAVERSE_API]: { runtimeSource: 'embedded', connection: { name: o.connectionId }, api: { name: DATAVERSE_API } } }
      : {},
    definition: dailyLoadDefinition(org, { keyVault: !!o.connectionId }),
  },
  schemaVersion: '1.0.0.0',
});

