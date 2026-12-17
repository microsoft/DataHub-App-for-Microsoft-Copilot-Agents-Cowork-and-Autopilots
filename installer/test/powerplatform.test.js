// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyConfig } from '../src/config.js';
import { parseCli } from '../src/cli.js';
import { dailyLoadClientData, dailyLoadDefinition, TRIGGER } from '../src/steps/powerplatform/flows.js';
import { installPowerPlatform, otherTargetInRecord, powerPlatformCommand, uninstallPowerPlatform } from '../src/steps/powerplatform/index.js';
import { ENV_VARS, entityMetadata, keyMetadata, loaderPrivileges, TABLES } from '../src/steps/powerplatform/schema.js';
import { fakeUi } from './fakes.js';

const ORG = 'https://org.crm.dynamics.com';
const GRAPH_ROLES = [{ id: 'r-reports', value: 'Reports.Read.All' }, { id: 'r-users', value: 'User.Read.All' }];

/** An in-memory Dataverse, Graph and Flow API with just what the Power Platform target uses. */
function fakeEnv(o = { admin: true }) {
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
    findServicePrincipal: async () => null,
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
  const discovery = { instances: async () => [{ Url: `${ORG}/`, EnvironmentId: 'env-1', FriendlyName: 'Dev', UniqueName: 'org' }] };
  return { dv, graph, flow, discovery, calls, tables, envVars, flows, held, userRoles, passwords, grants };
}

/** @param {ReturnType<typeof fakeEnv>} env @param {{ answers?: any[] }} [o] */
function ctxFor(env, o = {}) {
  const config = emptyConfig();
  config.target = 'powerplatform';
  const ui = fakeUi({ answers: o.answers });
  const ctx = /** @type {import('../src/install.js').Ctx} */ (/** @type {unknown} */ ({
    ui: ui.ui,
    config,
    save: () => {},
    now: () => new Date('2026-01-01T00:00:00Z'),
    sleep: async () => {},
    user: { tenantId: 'tenant-1', id: 'me' },
    api: { dataverse: () => env.dv, graph: env.graph, flow: env.flow, discovery: env.discovery },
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
  assert.doesNotMatch(ui.text(), /secret-key-/, 'the secret is never printed');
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
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('runTrigger')), [], 'nothing is created or changed');
  await powerPlatformCommand(ctx, 'rotate-secret', { wait: false });
  assert.notEqual(pp.app.secretKeyId, firstKey);
  assert.deepEqual(env.calls, ['turnOffFlow', 'turnOnFlow', `removePassword ${firstKey}`]);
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
  assert.deepEqual(env.calls.filter((c) => !c.startsWith('runTrigger')), ['turnOffFlow', 'updateFlow', 'turnOnFlow']);
});

test('uninstall removes what install made, flow first, and clears the record', async () => {
  const env = fakeEnv();
  const { ctx, config } = ctxFor(env, { answers: [true] });
  await installPowerPlatform(ctx, { wait: false });
  env.calls.length = 0;
  assert.equal(await uninstallPowerPlatform(ctx), true);
  assert.equal(env.calls[0], 'turnOffFlow');
  assert.equal(env.calls[1], 'deleteFlow');
  for (const t of TABLES) assert.ok(env.calls.includes(`deleteTable ${t.logical}`));
  assert.equal(env.envVars.size, 0);
  assert.ok(env.calls.indexOf('disableUser') < env.calls.indexOf('deleteRole'));
  assert.ok(env.calls.includes('deleteApplication'));
  assert.equal(config.powerPlatform, undefined);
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
  assert.throws(() => parseCli(['install', '--target', 'powerplatform', '--key-vault']), /--key-vault isn't for the Power Platform target/);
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
