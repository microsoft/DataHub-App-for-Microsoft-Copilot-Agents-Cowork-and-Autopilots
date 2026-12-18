// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { emptyConfig } from '../src/config.js';
import { parseCli } from '../src/cli.js';
import { dailyLoadClientData, dailyLoadDefinition, TRIGGER } from '../src/steps/powerplatform/flows.js';
import { chooseVivaIds, DATAVERSE_APP_ID, installPowerPlatform, KV_SECRET_NAME, otherTargetInRecord, powerPlatformCommand, powerPlatformStatus, uninstallPowerPlatform } from '../src/steps/powerplatform/index.js';
import { VIVA_QUERIES, VIVA_TABLES, vivaLoadStatus, vivaPersonMap, vivaQuery } from '../src/steps/powerplatform/viva.js';
import { LITE_MODEL, LITE_TABLES, LITE_WORKSPACE, liteModel, VIVA_STATUS_PARTITION } from '../src/steps/powerplatform/model.js';
import { ENV_VARS, entityMetadata, keyMetadata, KV_SECRET_VAR, loaderPrivileges, TABLES } from '../src/steps/powerplatform/schema.js';
import { loadA365CoreModel } from '../src/transform/model.js';
import { fakeUi, realSources } from './fakes.js';

const ORG = 'https://org.crm.dynamics.com';
const GRAPH_ROLES = [{ id: 'r-reports', value: 'Reports.Read.All' }, { id: 'r-users', value: 'User.Read.All' }];

/** An in-memory Dataverse, Graph and Flow API with just what the Power Platform target uses. @param {{ admin?: boolean, pro?: boolean }} [o] */
function fakeEnv(o = { admin: true, pro: true }) {
  /** @type {string[]} */
  const calls = [];
  const log = (/** @type {string} */ s) => calls.push(s);
  /** @type {Map<string, { columns: string[], keys: { SchemaName: string, EntityKeyIndexStatus: string }[] }>} */
  const tables = new Map();
  /** @type {Map<string, { definitionId: string, valueId?: string, value?: string }>} */
  const envVars = new Map();
  /** @type {Map<string, { workflowid: string, name: string, statecode: number, clientdata: string }>} */
  const flows = new Map();
  /** @type {Set<string>} */
  const held = new Set();
  /** @type {string[]} */
  const userRoles = [];
  /** @type {any[]} */
  const users = [];
  /** @type {{ roleid: string, description: string }[]} */
  const roles = [];
  const passwords = new Map();
  const grants = /** @type {{ resourceId: string, appRoleId: string }[]} */ ([]);
  const apps = /** @type {any[]} */ ([]);
  const made = { publisher: false, solution: false };
  let n = 0;
  const id = (/** @type {string} */ p) => `${p}-${++n}`;
  const dv = {
    url: ORG,
    findPublisher: async () => made.publisher && { publisherid: 'pub-1', customizationprefix: 'dh' },
    createPublisher: async () => (log('createPublisher'), (made.publisher = true), 'pub-1'),
    findSolution: async () => made.solution && { solutionid: 'sol-1' },
    createSolution: async () => (log('createSolution'), (made.solution = true), 'sol-1'),
    findTable: async (/** @type {string} */ name) => {
      const t = tables.get(name);
      if (!t) return undefined;
      // Keys build in the background: Pending the first time they're read, then Active.
      const keys = t.keys.map((k) => ({ ...k }));
      for (const k of t.keys) k.EntityKeyIndexStatus = 'Active';
      return { MetadataId: `m-${name}`, EntitySetName: `${name}s`, columns: [...t.columns], keys };
    },
    createTable: async (/** @type {any} */ e, /** @type {string} */ sol) => {
      log(`createTable ${e.SchemaName} in ${sol}`);
      tables.set(e.SchemaName, { columns: [e.Attributes[0].SchemaName], keys: [] });
    },
    addColumn: async (/** @type {string} */ t, /** @type {any} */ a) => /** @type {any} */ (tables.get(t)).columns.push(a.SchemaName),
    addKey: async (/** @type {string} */ t, /** @type {any} */ k) => {
      log(`addKey ${k.SchemaName}`);
      /** @type {any} */ (tables.get(t)).keys.push({ SchemaName: k.SchemaName, EntityKeyIndexStatus: 'Pending' });
    },
    deleteTable: async (/** @type {string} */ t) => (log(`deleteTable ${t}`), tables.delete(t)),
    envVarValue: async (/** @type {string} */ s) => envVars.get(s)?.value,
    findEnvVar: async (/** @type {string} */ s) => {
      const v = envVars.get(s);
      return v && { definitionId: v.definitionId, valueId: v.valueId, hasValue: v.value !== undefined };
    },
    createEnvVar: async (/** @type {any} */ v) => {
      const definitionId = id('def');
      envVars.set(v.schemaName, { definitionId });
      return definitionId;
    },
    setEnvVarValue: async (/** @type {any} */ v, /** @type {string} */ value) => {
      const e = /** @type {any} */ (envVars.get(v.schemaName));
      e.value = value;
      e.valueId ??= id('val');
    },
    deleteEnvVar: async (/** @type {string} */ d) => {
      for (const [k, v] of envVars) if (v.definitionId === d) envVars.delete(k);
    },
    rootBusinessUnit: async () => 'bu-root',
    findAppUser: async (/** @type {string} */ appId) => users.find((u) => u.appId === appId),
    createAppUser: async (/** @type {string} */ appId) => {
      const u = { systemuserid: id('user'), appId, _businessunitid_value: 'bu-root' };
      users.push(u);
      return u.systemuserid;
    },
    rolesByName: async () => roles,
    createRole: async (/** @type {any} */ r) => {
      const roleid = id('role');
      roles.push({ roleid, description: r.description });
      return roleid;
    },
    findPrivileges: async (/** @type {string[]} */ names) => names.map((name) => ({ name, privilegeid: `p-${name}` })),
    rolePrivileges: async () => [...held].map((p) => ({ id: p, depth: 'Global' })),
    addPrivileges: async (/** @type {string} */ _r, /** @type {string[]} */ ids) => ids.forEach((p) => held.add(p)),
    roleCopy: async () => undefined,
    userRoleIds: async () => [...userRoles],
    assignRole: async (/** @type {string} */ _u, /** @type {string} */ r) => userRoles.push(r),
    getFlow: async (/** @type {string} */ f) => flows.get(f),
    createFlow: async (/** @type {any} */ f, /** @type {string} */ sol) => {
      log(`createFlow in ${sol}`);
      const workflowid = id('flow');
      flows.set(workflowid, { workflowid, name: f.name, statecode: 0, clientdata: f.clientdata });
      return workflowid;
    },
    updateFlow: async (/** @type {string} */ f, /** @type {string} */ c) => (log('updateFlow'), (/** @type {any} */ (flows.get(f)).clientdata = c)),
    turnOnFlow: async (/** @type {string} */ f) => (log('turnOnFlow'), (/** @type {any} */ (flows.get(f)).statecode = 1)),
    turnOffFlow: async (/** @type {string} */ f) => (log('turnOffFlow'), (/** @type {any} */ (flows.get(f)).statecode = 0)),
    deleteFlow: async (/** @type {string} */ f) => (log('deleteFlow'), flows.delete(f)),
    disableUser: async () => log('disableUser'),
    deleteUser: async () => log('deleteUser'),
    deleteRole: async () => log('deleteRole'),
    deleteSolution: async () => log('deleteSolution'),
    rows: async () => [{ dh_name: 'people', dh_status: 'Succeeded', dh_lastrun: '2026-01-01T06:00:00Z', dh_rows: 3 }],
    rowCount: async () => 3,
  };
  const graph = {
    graphServicePrincipal: async () => ({ id: 'graph-sp', appRoles: GRAPH_ROLES.map((r) => ({ ...r, allowedMemberTypes: ['Application'], isEnabled: true })) }),
    findApplication: async (/** @type {string} */ appId) => apps.find((a) => a.appId === appId) ?? null,
    createApplication: async (/** @type {string} */ name, /** @type {any[]} */ r) => {
      log(`createApplication ${name} ${r.map((x) => x.value).join(',')}`);
      const a = { id: 'obj-lite', appId: 'app-lite', displayName: name };
      apps.push(a);
      return a;
    },
    ensureRequiredAccess: async () => false,
    addOwner: async () => {},
    findServicePrincipal: async (/** @type {string} */ appId) => (appId === DATAVERSE_APP_ID ? { id: 'sp-dataverse' } : null),
    createServicePrincipal: async () => ({ id: 'sp-lite' }),
    appRoleAssignments: async () => [...grants],
    myDirectoryRoles: async () => (o.admin ? [{ roleTemplateId: '62e90394-69f5-4237-9190-012177145e10' }] : []),
    grantAppRole: async (/** @type {string} */ resourceId, /** @type {string} */ _p, /** @type {string} */ appRoleId) => grants.push({ resourceId, appRoleId }),
    addPassword: async (/** @type {string} */ _o, /** @type {Date} */ end) => {
      const keyId = id('key');
      passwords.set(keyId, end);
      return { secretText: `secret-${keyId}`, keyId, endDateTime: end.toISOString() };
    },
    removePassword: async (/** @type {string} */ _o, /** @type {string} */ k) => (log(`removePassword ${k}`), passwords.delete(k)),
    deleteApplication: async () => log('deleteApplication'),
  };
  const runs = /** @type {any[]} */ ([]);
  const flow = {
    listRuns: async () => [...runs],
    runTrigger: async (/** @type {string} */ env, /** @type {string} */ f, /** @type {string} */ trig) => {
      log(`runTrigger ${env} ${f} ${trig}`);
      runs.unshift({ name: id('run'), properties: { status: 'Succeeded' } });
    },
  };
  /** @type {any[]} */
  const groups = [];
  /** @type {any[]} */
  const models = [];
  /** @type {any[]} */
  const bound = [];
  /** @type {any[]} */
  const refreshes = [];
  const fabric = {
    listItems: async (/** @type {string} */ ws) => models.filter((m) => m.ws === ws),
    createSemanticModel: async (/** @type {string} */ ws, /** @type {string} */ displayName, /** @type {any} */ definition) => {
      log(`createSemanticModel ${displayName}`);
      models.push({ id: id('model'), ws, displayName, definition });
      return undefined;
    },
    updateSemanticModel: async () => log('updateSemanticModel'),
    deleteItem: async () => log('deleteItem'),
  };
  const powerBi = {
    groups: async () => [...groups],
    createGroup: async (/** @type {string} */ name) => {
      if (o.pro === false) throw new Error('No Power BI Pro licence');
      log(`createGroup ${name}`);
      const g = { id: id('ws'), name };
      groups.push(g);
      return g;
    },
    deleteGroup: async () => log('deleteGroup'),
    datasources: async () => [{ gatewayId: 'gw-1', datasourceId: 'ds-1', datasourceType: 'Extension' }],
    updateDatasource: async (/** @type {string} */ _g, /** @type {string} */ _d, /** @type {any} */ body) => (log('~bind'), bound.push(body)),
    setRefreshSchedule: async (/** @type {string} */ _w, /** @type {string} */ _m, /** @type {any} */ body) => log(`~schedule ${body.value.times[0]}`),
    refresh: async () => (log('~refresh'), refreshes.push({ status: 'Completed', endTime: '2026-01-01T05:10:00Z' }), 'req-1'),
    getRefresh: async () => refreshes[refreshes.length - 1],
    refreshes: async () => refreshes.slice(-1),
  };
  const discovery = { instances: async () => [{ Url: `${ORG}/`, EnvironmentId: 'env-1', FriendlyName: 'Dev', UniqueName: 'org' }] };
  const VAULT_ID = '/subscriptions/sub-1/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv-1';
  /** @type {Map<string, string>} */
  const vaultSecrets = new Map();
  /** @type {string[]} */
  const vaultAccess = [];
  const arm = {
    listSubscriptions: async () => [{ subscriptionId: 'sub-1', displayName: 'Sub', state: 'Enabled' }],
    listVaults: async () => [{ id: VAULT_ID, name: 'kv-1', properties: { tenantId: 'tenant-1', vaultUri: 'https://kv-1.vault.azure.net/', enableRbacAuthorization: true } }],
    ensureProvider: async (/** @type {string} */ _s, /** @type {string} */ ns) => log(`ensureProvider ${ns}`),
    assignRole: async (/** @type {string} */ _scope, /** @type {string} */ _role, /** @type {string} */ principal) => vaultAccess.push(principal),
    addAccessPolicy: async () => {},
    setSecret: async (/** @type {string} */ _v, /** @type {string} */ name, /** @type {string} */ value) => (log(`setSecret ${name}`), vaultSecrets.set(name, value)),
  };
  /** @type {Map<string, any>} */
  const conns = new Map();
  const connections = {
    create: async (/** @type {string} */ _e, /** @type {string} */ _api, /** @type {any} */ o) => {
      const c = { name: id('conn'), properties: { statuses: [{ status: 'Connected' }] }, secret: o.parameterSet?.values['token:clientSecret'] };
      log(`createConnection ${c.name}`);
      conns.set(c.name, c);
      return c;
    },
    get: async (/** @type {string} */ _e, /** @type {string} */ _api, /** @type {string} */ name) => conns.get(name),
    remove: async (/** @type {string} */ _e, /** @type {string} */ _api, /** @type {string} */ name) => (log(`removeConnection ${name}`), conns.delete(name)),
  };
  const keyVault = { secretValue: async (/** @type {string} */ _u, /** @type {string} */ name) => vaultSecrets.get(name) };
  return { dv, graph, flow, discovery, fabric, powerBi, arm, connections, keyVault, calls, tables, envVars, flows, held, userRoles, passwords, grants, models, bound, vaultSecrets, vaultAccess, conns, VAULT_ID };
}

/** @type {string[]} */
const tempDirs = [];
after(() => tempDirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** @param {ReturnType<typeof fakeEnv>} env @param {{ answers?: any[], yes?: boolean }} [o] */
function ctxFor(env, o = {}) {
  const config = emptyConfig();
  config.target = 'powerplatform';
  const ui = fakeUi({ answers: o.answers, yes: o.yes });
  const dir = mkdtempSync(join(tmpdir(), 'dh-pp-'));
  tempDirs.push(dir);
  const ctx = /** @type {import('../src/install.js').Ctx} */ (/** @type {unknown} */ ({
    ui: ui.ui,
    config,
    configFile: join(dir, 'install.json'),
    save: () => {},
    now: () => new Date('2026-01-01T00:00:00Z'),
    sleep: async () => {},
    user: { tenantId: 'tenant-1', id: 'me' },
    sources: { a365CoreModelFile: realSources().a365CoreModelFile },
    api: { dataverse: () => env.dv, graph: env.graph, flow: env.flow, discovery: env.discovery, fabric: env.fabric, powerBi: env.powerBi, arm: env.arm, connections: env.connections, keyVault: env.keyVault },
  }));
  return { ctx, ui, config };
}

test('the Power Platform install makes the tables, app, env vars, loader role and flow, and turns the flow on', async () => {
  const env = fakeEnv();
  const { ctx, config, ui } = ctxFor(env);
  assert.equal(await installPowerPlatform(ctx, { wait: true }), true);
  const pp = /** @type {any} */ (config.powerPlatform);
  assert.deepEqual(pp.environment, { url: ORG, id: 'env-1', name: 'Dev' });
  assert.deepEqual(pp.tables, TABLES.map((t) => t.logical));
  for (const t of TABLES) {
    assert.deepEqual(env.tables.get(t.logical)?.columns, [t.key.name, ...t.columns.map((c) => c.name)]);
    assert.ok(env.calls.includes(`createTable ${t.logical} in DataHubLite`));
  }
  assert.ok(env.calls.includes('createApplication DataHub App (Lite) loader Reports.Read.All,User.Read.All'));
  assert.deepEqual(env.grants.map((g) => g.appRoleId).sort(), ['r-reports', 'r-users']);
  assert.equal(env.envVars.get(ENV_VARS.tenantId.schemaName)?.value, 'tenant-1');
  assert.equal(env.envVars.get(ENV_VARS.clientId.schemaName)?.value, 'app-lite');
  assert.match(String(env.envVars.get(ENV_VARS.clientSecret.schemaName)?.value), /^secret-key-/);
  assert.equal(pp.app.secretExpires, '2026-07-01T00:00:00.000Z');
  assert.deepEqual([...env.held].sort(), loaderPrivileges().map((p) => `p-${p}`).sort());
  assert.deepEqual(env.userRoles, [pp.roleId]);
  assert.equal(env.flows.get(pp.flowId)?.statecode, 1);
  assert.ok(env.calls.includes('createFlow in DataHubLite'));
  assert.ok(env.calls.includes(`runTrigger env-1 ${pp.flowId} ${TRIGGER}`));
  // The model is deployed to a new Pro workspace, signs in as the app and refreshes after the load.
  assert.ok(env.calls.includes(`createGroup ${LITE_WORKSPACE}`));
  assert.ok(env.calls.includes(`createSemanticModel ${LITE_MODEL}`));
  assert.equal(pp.model.modelId, env.models[0].id);
  const creds = JSON.parse(env.bound[0].credentialDetails.credentials).credentialData;
  assert.deepEqual(creds.map((/** @type {any} */ c) => c.value), ['tenant-1', 'app-lite', env.envVars.get(ENV_VARS.clientSecret.schemaName)?.value]);
  assert.ok(env.calls.includes('~schedule 05:00'));
  assert.ok(env.calls.indexOf('~refresh') > env.calls.findIndex((c) => c.startsWith('runTrigger')), 'the model refreshes after the load');
  assert.doesNotMatch(ui.text(), /secret-key-/, 'the secret is never printed');
  assert.match(ui.text(), /Agent 365 pages stay empty until you give the Viva Insights export query IDs/);
  // The Fabric and Azure targets' app registration is untouched.
  assert.deepEqual(config.app, {});
});

test('a second install changes nothing, and rotate-secret swaps the secret and restarts the flow', async () => {
  const env = fakeEnv();
  const { ctx, config } = ctxFor(env);
  await installPowerPlatform(ctx, { wait: false });
  const pp = /** @type {any} */ (config.powerPlatform);
  const firstKey = pp.app.secretKeyId;
  env.calls.length = 0;
  await installPowerPlatform(ctx, { wait: false });
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('runTrigger') && !c.startsWith('~')), [], 'nothing is created or changed');
  env.calls.length = 0;
  env.bound.length = 0;
  await powerPlatformCommand(ctx, 'rotate-secret', { wait: false });
  assert.notEqual(pp.app.secretKeyId, firstKey);
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('~')), ['turnOffFlow', 'turnOnFlow', `removePassword ${firstKey}`]);
  assert.match(env.bound[0].credentialDetails.credentials, new RegExp(String(env.envVars.get(ENV_VARS.clientSecret.schemaName)?.value)), 'the model signs in with the new secret');
  assert.equal(env.passwords.size, 1);
});

test('without an admin, the install shows the consent links and doesn\'t run the flow', async () => {
  const env = fakeEnv({ admin: false });
  const { ctx, ui } = ctxFor(env);
  assert.equal(await installPowerPlatform(ctx, { wait: true }), false);
  assert.match(ui.text(), /needs to grant: Reports\.Read\.All, User\.Read\.All/);
  assert.match(ui.text(), /adminconsent/);
  assert.ok(!env.calls.some((c) => c.startsWith('runTrigger')));
});

test('a changed flow definition is turned off, updated and turned on', async () => {
  const env = fakeEnv();
  const { ctx, config } = ctxFor(env);
  await installPowerPlatform(ctx, { wait: false });
  const pp = /** @type {any} */ (config.powerPlatform);
  /** @type {any} */ (env.flows.get(pp.flowId)).clientdata = '{"properties":{"definition":{"old":true}}}';
  env.calls.length = 0;
  await installPowerPlatform(ctx, { wait: false });
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('runTrigger') && !c.startsWith('~')), ['turnOffFlow', 'updateFlow', 'turnOnFlow']);
});

test('uninstall removes what install made, flow first, and clears the record', async () => {
  const env = fakeEnv();
  // No Viva ids, then yes to the uninstall.
  const { ctx, config } = ctxFor(env, { answers: ['', true] });
  await installPowerPlatform(ctx, { wait: false });
  env.calls.length = 0;
  assert.equal(await uninstallPowerPlatform(ctx), true);
  assert.deepEqual(env.calls.slice(0, 3), ['deleteGroup', 'turnOffFlow', 'deleteFlow']);
  for (const t of TABLES) assert.ok(env.calls.includes(`deleteTable ${t.logical}`));
  assert.equal(env.envVars.size, 0);
  assert.ok(env.calls.indexOf('disableUser') < env.calls.indexOf('deleteRole'));
  assert.ok(env.calls.includes('deleteApplication'));
  assert.equal(config.powerPlatform, undefined);
});

test('with --key-vault the secret goes in the vault, and the flow reads it on a Dataverse connection that signs in as the app', async () => {
  const env = fakeEnv();
  const { ctx, config, ui } = ctxFor(env);
  ctx.useKeyVault = true;
  assert.equal(await installPowerPlatform(ctx, { wait: false }), true);
  const pp = /** @type {any} */ (config.powerPlatform);
  assert.equal(pp.keyVault.name, 'kv-1');
  assert.equal(pp.app.secretStore, 'keyVault');
  const secret = String(env.vaultSecrets.get(KV_SECRET_NAME));
  assert.match(secret, /^secret-key-/);
  assert.equal(env.envVars.get(KV_SECRET_VAR.schemaName)?.value, `${env.VAULT_ID}/secrets/${KV_SECRET_NAME}`);
  assert.equal(env.envVars.has(ENV_VARS.clientSecret.schemaName), false, 'no text copy of the secret');
  assert.deepEqual(env.vaultAccess, ['sp-dataverse', 'me']);
  assert.ok(env.calls.includes('ensureProvider Microsoft.PowerPlatform'));
  assert.equal(env.conns.get(pp.connectionId)?.secret, secret);
  assert.deepEqual([...env.held].sort(), loaderPrivileges(undefined, { keyVault: true }).map((p) => `p-${p}`).sort());
  const props = JSON.parse(/** @type {any} */ (env.flows.get(pp.flowId)).clientdata).properties;
  assert.ok(props.definition.actions.Get_secret);
  assert.equal(props.connectionReferences.shared_commondataserviceforapps.connection.name, pp.connectionId);
  assert.match(env.bound[0].credentialDetails.credentials, new RegExp(secret), 'the model signs in with the secret');
  assert.doesNotMatch(ui.text(), /secret-key-/);

  // Again: nothing changes. Then rotate: a new secret and connection, and the old ones go once the flow has them.
  env.calls.length = 0;
  await installPowerPlatform(ctx, { wait: false });
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('runTrigger') && !c.startsWith('~')), []);
  const old = { key: pp.app.secretKeyId, conn: pp.connectionId };
  env.calls.length = 0;
  await powerPlatformCommand(ctx, 'rotate-secret', { wait: false });
  assert.notEqual(pp.connectionId, old.conn);
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('~')), [
    `setSecret ${KV_SECRET_NAME}`, `createConnection ${pp.connectionId}`, 'turnOffFlow', 'updateFlow', 'turnOnFlow', `removePassword ${old.key}`, `removeConnection ${old.conn}`,
  ]);

  env.calls.length = 0;
  ctx.ui = { ...ctx.ui, confirm: async () => true };
  assert.equal(await uninstallPowerPlatform(ctx), true);
  assert.ok(env.calls.includes(`removeConnection ${pp.connectionId}`));
  assert.equal(env.envVars.size, 0);
  assert.match(ui.text(), /stays in the Key Vault kv-1/);
});

test('an install with the secret in an environment variable moves it to Key Vault with --key-vault', async () => {
  const env = fakeEnv();
  const { ctx, config } = ctxFor(env);
  await installPowerPlatform(ctx, { wait: false });
  ctx.useKeyVault = true;
  await installPowerPlatform(ctx, { wait: false });
  const pp = /** @type {any} */ (config.powerPlatform);
  assert.equal(pp.app.secretStore, 'keyVault');
  assert.ok(env.vaultSecrets.get(KV_SECRET_NAME));
  assert.equal(env.envVars.has(ENV_VARS.clientSecret.schemaName), false);
  assert.equal(env.passwords.size, 1, 'the old secret is removed');
});

test('--key-vault with --yes needs the vault chosen once first', async () => {
  const { ctx } = ctxFor(fakeEnv(), { yes: true });
  ctx.useKeyVault = true;
  await assert.rejects(installPowerPlatform(ctx, { wait: false }), /Choose the Key Vault once without --yes/);
});

test('a model that can\'t deploy leaves the tables and flow working, and install says so', async () => {
  const env = fakeEnv({ admin: true, pro: false });
  const { ctx, config, ui } = ctxFor(env);
  assert.equal(await installPowerPlatform(ctx, { wait: true }), false);
  assert.equal(env.flows.get(/** @type {any} */ (config.powerPlatform).flowId)?.statecode, 1);
  assert.match(ui.text(), /the semantic model isn't: No Power BI Pro licence/);
  await powerPlatformStatus(ctx);
  assert.match(ui.text(), /Semantic model: not deployed/);
});

test('a changed model definition is updated in place', async () => {
  const env = fakeEnv();
  const { ctx, config } = ctxFor(env);
  await installPowerPlatform(ctx, { wait: false });
  /** @type {any} */ (config.powerPlatform).model.signature = 'old';
  env.calls.length = 0;
  await installPowerPlatform(ctx, { wait: false });
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('~')), ['updateSemanticModel']);
  assert.equal(env.models.length, 1);
});

test('the Lite model is the A365 Core model reading Dataverse, with Lite\'s tables mapped and the rest empty', () => {
  const template = loadA365CoreModel(/** @type {string} */ (realSources().a365CoreModelFile));
  const bim = liteModel(template, 'org.crm.dynamics.com', { minGroupSize: 5 });
  const tables = /** @type {any[]} */ (bim.model.tables);
  for (const t of template.model.tables) assert.ok(tables.some((x) => x.name === t.name), `keeps ${t.name}`);
  /** @param {any} t */
  const mText = (t) => t.partitions.filter((/** @type {any} */ p) => p.source.type === 'm').map((/** @type {any} */ p) => String(p.source.expression)).join('\n');
  const all = tables.map(mText).join('\n');
  assert.doesNotMatch(all, /Sql\.Database|Fabric SQL Endpoint|Lakehouse Name/);
  assert.deepEqual(bim.model.expressions?.map((e) => e.name), ['Min Group Size', 'Hourly Rate']);
  assert.match(String(bim.model.expressions?.[0].expression), /^"5" meta/);
  for (const t of tables.filter((x) => /CommonDataService/.test(mText(x)))) {
    assert.match(mText(t), /CommonDataService\.Database\("org\.crm\.dynamics\.com"\)/, t.name);
    assert.equal(/Item="dh_/.test(mText(t)), LITE_TABLES.includes(t.name) || t.name === 'Graph Copilot Usage', `${t.name} reads Dataverse only if Lite fills it`);
  }
  // Every dh_ name the queries use is a Lite table or column.
  const known = new Set(TABLES.flatMap((t) => [t.logical, t.key.name, ...t.columns.map((c) => c.name)]));
  for (const [, name] of all.matchAll(/"(dh_[a-z0-9]+)"/g)) assert.ok(known.has(name), `${name} is in the Dataverse schema`);
  /** @param {string} t @param {string} c */
  const has = (t, c) => tables.find((x) => x.name === t)?.columns.some((/** @type {any} */ x) => x.name === c);
  for (const r of /** @type {any[]} */ (bim.model.relationships)) {
    assert.ok(has(r.fromTable, r.fromColumn), `${r.fromTable}[${r.fromColumn}]`);
    assert.ok(has(r.toTable, r.toColumn), `${r.toTable}[${r.toColumn}]`);
  }
  const measures = tables.flatMap((t) => (t.measures ?? []).map((/** @type {any} */ m) => m.name));
  assert.equal(new Set(measures).size, measures.length, 'measure names are unique');
  assert.equal(bim.model.relationships?.length, (template.model.relationships?.length ?? 0) + 1);
});
const VIVA = { partitionId: '11111111-2222-3333-4444-555555555555', queries: { m365: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', agent365: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee' } };

test('with Viva ids, the A365 tables read Viva Insights, never with Dataverse, and the rest stay empty', () => {
  const template = loadA365CoreModel(/** @type {string} */ (realSources().a365CoreModelFile));
  const tables = /** @type {any[]} */ (liteModel(template, 'org.crm.dynamics.com', { viva: VIVA }).model.tables);
  /** @param {any} p */
  const text = (p) => String(p.source.expression);
  for (const t of tables) {
    for (const p of t.partitions.filter((/** @type {any} */ x) => x.source.type === 'm')) {
      assert.ok(!(/VivaInsights/.test(text(p)) && /CommonDataService/.test(text(p))), `${p.name} reads one source`);
    }
  }
  /** @param {string} n */
  const one = (n) => text(tables.find((x) => x.name === n).partitions[0]);
  assert.match(one('a365_m365_person_week'), /VivaInsights\.Data\("11111111-2222-3333-4444-555555555555", null, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", \[SchemaType = "Pivoted"\]\)/);
  assert.match(one('a365_agent_dim'), /TableName = "AgentMetadata"/);
  assert.match(one('a365_person_map'), /VivaInsights/);
  for (const n of ['a365_cowork_person_day', 'a365_consumption_person_day', 'a365_spending_policy_dim']) {
    assert.match(one(n), /Data = #table\(type table/, `${n} is empty without its export`);
    assert.doesNotMatch(one(n), /VivaInsights|CommonDataService/);
  }
  const status = tables.find((x) => x.name === 'a365_load_status').partitions;
  assert.deepEqual(status.map((/** @type {any} */ p) => p.name), ['a365_load_status', VIVA_STATUS_PARTITION]);
  assert.match(text(status[0]), /dh_loadstatus/);
  assert.match(text(status[1]), /Row\("a365_m365_person_week", try Table\.Buffer\(/);
  assert.match(text(status[1]), /Unset\("a365_cowork_person_day", "Copilot Cowork"\)/);
  // Without ids, nothing reads Viva Insights.
  const none = JSON.stringify(liteModel(template, 'org.crm.dynamics.com').model.tables);
  assert.doesNotMatch(none, /VivaInsights\.Data/);
});

test('each Viva query outputs its A365 Core columns, by person and date, and a failed read gives no rows', () => {
  const template = loadA365CoreModel(/** @type {string} */ (realSources().a365CoreModelFile));
  for (const q of VIVA_QUERIES) {
    const t = /** @type {any} */ (template.model.tables.find((x) => x.name === q.table));
    const cols = t.columns.filter((/** @type {any} */ c) => c.type !== 'calculated').map((/** @type {any} */ c) => c.name);
    for (const f of q.fields) assert.ok(cols.includes(f.name), `${q.table}[${f.name}]`);
  }
  const all = { partitionId: VIVA.partitionId, queries: { m365: VIVA.queries.m365, agent365: VIVA.queries.m365, cowork: VIVA.queries.m365, consumption: VIVA.queries.m365 } };
  const cowork = /** @type {string} */ (vivaQuery(VIVA_QUERIES[2], all));
  assert.match(cowork, /^let\n\s+Source = try Table\.Buffer\(try Table\.Buffer\(VivaInsights\.Data\([^)]*TableName = "PersonCoworkActivityMetrics"\]\)\) otherwise VivaInsights\.Data\([^)]*\[SchemaType = "Pivoted"\]\)\) otherwise #table\(\{\}, \{\}\)/);
  assert.match(cowork, /Table\.Group\(Kept, \{"PersonId", "MetricDate"\}/);
  assert.doesNotMatch(cowork, /StartOfWeek/, 'dates keep their own grain');
  assert.equal(vivaQuery(VIVA_QUERIES[2], VIVA), null, 'no query without its export id');
  assert.equal(vivaQuery(VIVA_QUERIES[0], { queries: VIVA.queries }), null, 'or without a partition');
  assert.equal(vivaPersonMap({}), null);
  assert.match(String(vivaPersonMap(VIVA)), /"identified" else "export_attributes"/);
  assert.doesNotMatch(vivaLoadStatus(VIVA), /otherwise #table\(\{\}, \{\}\)\)\)/, 'the load status sees read errors');
  assert.deepEqual(VIVA_TABLES.filter((n) => !LITE_TABLES.includes(n)), []);
});

test('the install asks for the Viva ids once, and binds the app only to Dataverse', async () => {
  const env = fakeEnv();
  const { ctx, config, ui } = ctxFor(env, { answers: [VIVA.partitionId, VIVA.queries.m365, '', '', ''] });
  await chooseVivaIds(ctx);
  assert.deepEqual({ partitionId: config.a365.partitionId, queries: config.a365.queries }, { partitionId: VIVA.partitionId, queries: { m365: VIVA.queries.m365 } });
  env.powerBi.datasources = async () => [
    { gatewayId: 'gw-1', datasourceId: 'ds-1', datasourceType: 'Extension', connectionDetails: { extensionDataSourceKind: 'CommonDataService' } },
    { gatewayId: 'gw-1', datasourceId: 'ds-2', datasourceType: 'Extension', connectionDetails: { extensionDataSourceKind: 'VivaInsights', extensionDataSourcePath: 'VivaInsights' } },
  ];
  await installPowerPlatform(ctx, { wait: false });
  assert.equal(env.bound.length, 1, 'Viva Insights keeps the analyst\'s sign-in');
  assert.match(ui.text(), /reads Microsoft 365 Copilot from Viva Insights\. Its refresh fails until an Insights Analyst signs in/);
});

test('a refresh that fails only for the missing Viva Insights sign-in is a note, not a failure', async () => {
  const noCredential = { status: 'Failed', serviceExceptionJson: '{"errorCode":"DMTS_DatasourceHasNoCredentialError"}' };
  const env = fakeEnv();
  env.powerBi.refresh = async () => 'req-1';
  env.powerBi.getRefresh = async () => noCredential;
  const { ctx, ui } = ctxFor(env, { answers: [VIVA.partitionId, VIVA.queries.m365, '', '', ''] });
  assert.equal(await installPowerPlatform(ctx, { wait: true }), true);
  assert.match(ui.text(), /didn't refresh because it has no Viva Insights sign-in yet/);
  const without = fakeEnv();
  without.powerBi.getRefresh = async () => noCredential;
  const bare = ctxFor(without, { answers: [''] });
  assert.equal(await installPowerPlatform(bare.ctx, { wait: true }), false, 'without Viva ids it\'s a real failure');
});

test('commands the Power Platform target lacks say so', async () => {
  const { ctx } = ctxFor(fakeEnv());
  await assert.rejects(powerPlatformCommand(ctx, 'refresh', { wait: false }), /isn't on the Power Platform target yet/);
});

test('an install record with a Fabric or Azure install can\'t switch to the Power Platform target', () => {
  const config = emptyConfig();
  assert.equal(otherTargetInRecord(config), undefined);
  config.fabric.workspaceId = 'ws';
  assert.match(String(otherTargetInRecord(config)), /a Fabric install/);
});

test('--target powerplatform takes only its commands and options', () => {
  assert.equal(parseCli(['install', '--target', 'powerplatform']).target, 'powerplatform');
  assert.throws(() => parseCli(['refresh', '--target', 'powerplatform']), /isn't on the Power Platform target yet/);
  assert.throws(() => parseCli(['--ui', '--target', 'powerplatform']), /no browser page/);
  assert.equal(parseCli(['install', '--target', 'powerplatform', '--key-vault']).useKeyVault, true);
  assert.throws(() => parseCli(['install', '--target', 'powerplatform', '--no-key-vault']), /--no-key-vault isn't for the Power Platform target/);
  assert.throws(() => parseCli(['install', '--target', 'nowhere']), /"fabric", "azure" or "powerplatform"/);
});

test('table metadata has its key column as the primary name, and the key on it', () => {
  for (const t of TABLES) {
    // Dataverse makes <table>id itself, as the row's GUID.
    assert.ok(![t.key, ...t.columns].some((c) => c.name === `${t.logical}id`), `${t.logical} has a ${t.logical}id column`);
    const e = entityMetadata(t);
    assert.equal(e.Attributes.length, 1);
    assert.equal(e.Attributes[0].SchemaName, t.key.name);
    assert.equal(/** @type {any} */ (e.Attributes[0]).IsPrimaryName, true);
    assert.deepEqual(keyMetadata(t).KeyAttributes, [t.key.name]);
  }
});

test('the daily flow reads its sign-in from the env vars and escapes OData keys in Select', () => {
  const def = dailyLoadDefinition(ORG);
  for (const v of Object.values(ENV_VARS)) assert.ok(Object.keys(def.parameters).some((k) => k.startsWith(v.schemaName)), v.schemaName);
  const text = JSON.stringify(def);
  assert.match(text, /"@@odata\.type"/);
  assert.match(text, /"@@odata\.id"/);
  assert.doesNotMatch(text, /"@odata\.(type|id)":/, 'an unescaped @ key would be read as an expression');
  assert.match(text, /ActiveDirectoryOAuth/);
  assert.match(text, /UpsertMultiple/);
  assert.ok(def.triggers[TRIGGER]);
  assert.equal(JSON.parse(dailyLoadClientData(ORG)).properties.definition.triggers[TRIGGER].type, 'Recurrence');
});
