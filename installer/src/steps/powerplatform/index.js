// @ts-check
/**
 * The Power Platform target (Dataverse Lite): DataHub App's small sources in Dataverse tables, loaded by one
 * HTTP-only cloud flow that signs in as an app registration, and a semantic model over them in a Pro workspace.
 * No Fabric capacity or Azure resources.
 *
 * install: the environment, a solution, the tables and their keys, the app registration and its consent,
 *   the environment variables, an application user with a loader role, the daily flow, turned on, and the model.
 * run: runs the flow now, then refreshes the model. status: each load's last run, row counts and the model's
 *   last refresh. uninstall: removes what install made.
 */
import { CONSENT_ROLES, adminConsentUrl, apiPermissionsUrl, resolveAppRoles } from '../../clients/graph.js';
import { orgUrl } from '../../clients/dataverse.js';
import { commandLine } from '../../launch.js';
import { loadA365CoreModel } from '../../transform/model.js';
import { ensureOwner } from '../identity.js';
import { writeDataflowQueries } from './dataflow.js';
import { FLOW_DESCRIPTION, FLOW_NAME, TRIGGER, dailyLoadClientData } from './flows.js';
import { LITE_MODEL, LITE_WORKSPACE, REFRESH_TIME, liteDefinition, refreshSchedule, servicePrincipalCredentials } from './model.js';
import { ENV_VARS, PUBLISHER, ROLE_MARK, ROLE_NAME, SOLUTION, TABLES, attributeMetadata, entityMetadata, keyMetadata, keyName, loaderPrivileges } from './schema.js';

/** @typedef {import('../../install.js').Ctx} Ctx */
/** @typedef {import('../../clients/dataverse.js').DataverseApi} DataverseApi */

export const LITE_APP_NAME = 'DataHub App (Lite) loader';
/** The Microsoft Graph application permissions the flow needs. */
export const LITE_PERMISSIONS = Object.freeze(['Reports.Read.All', 'User.Read.All']);
/** A new client secret lasts this long. The installer makes a new one when less than ROTATE_DAYS are left. */
export const SECRET_MONTHS = 6;
export const ROTATE_DAYS = 30;
const KEY_WAIT_MS = 10 * 60_000;
const RUN_WAIT_MS = 60 * 60_000;

/** @param {Ctx} ctx */
const pp = (ctx) => (ctx.config.powerPlatform ??= {});

/**
 * Why an install record can't move to the Power Platform target: it already holds a Fabric or Azure install.
 * @param {import('../../config.js').InstallConfig} config
 * @returns {string | undefined}
 */
export function otherTargetInRecord(config) {
  const where = config.fabric?.workspaceId ? 'a Fabric install' : config.azure?.resourceGroup ? 'an Azure install' : config.app?.appId ? 'an app registration for another target' : undefined;
  return where && `This install record holds ${where}. Use a new one for the Power Platform target, e.g. --config datahub-powerplatform.json.`;
}

/**
 * Commands the Power Platform target doesn't have yet.
 * @param {string} command
 */
export const notOnPowerPlatform = (command) =>
  new Error(`"${command}" isn't on the Power Platform target yet. It has install, update, run, status, rotate-secret and uninstall.`);

/**
 * Runs one command on the Power Platform target.
 * @param {Ctx} ctx
 * @param {string} command
 * @param {{ wait: boolean }} opts
 * @returns {Promise<boolean>}
 */
export async function powerPlatformCommand(ctx, command, opts) {
  switch (command) {
    case 'install':
    case 'update':
      return installPowerPlatform(ctx, opts);
    case 'run':
      return runLoad(ctx, opts);
    case 'status':
      await powerPlatformStatus(ctx);
      return true;
    case 'rotate-secret':
      await installPowerPlatform(ctx, { wait: false, rotate: true });
      return true;
    case 'uninstall':
      return uninstallPowerPlatform(ctx);
    default:
      throw notOnPowerPlatform(command);
  }
}

/**
 * Picks the Dataverse environment: the one in the install record, the one --flow-environment names, or one the user chooses.
 * @param {Ctx} ctx
 * @returns {Promise<{ url: string, id: string, name?: string }>}
 */
export async function chooseEnvironment(ctx) {
  const { ui, config, api } = ctx;
  const saved = pp(ctx).environment;
  const wanted = config.uploads.flowEnvironment?.url;
  if (saved && (!wanted || orgUrl(wanted) === orgUrl(saved.url))) return saved;
  const instances = (await api.discovery.instances()).filter((i) => i.Url && i.EnvironmentId);
  if (!instances.length) throw new Error('You can\'t see any Power Platform environment with Dataverse. Create one, or ask for the System Administrator role in one, and run the installer again.');
  let pick = wanted ? instances.find((i) => orgUrl(i.Url) === orgUrl(wanted)) : undefined;
  if (wanted && !pick) throw new Error(`You can't see the environment ${wanted}, or it has no Dataverse.`);
  if (!pick) {
    if (ui.yes && instances.length > 1) throw new Error('Choose the environment with --flow-environment <url>.');
    const url = instances.length === 1
      ? instances[0].Url
      : await ui.select('Which Power Platform environment should DataHub App use?', instances.map((i) => ({ name: `${i.FriendlyName ?? i.UniqueName} (${orgUrl(i.Url)})`, value: i.Url })), instances[0].Url);
    pick = instances.find((i) => i.Url === url);
  }
  const env = { url: orgUrl(/** @type {any} */ (pick).Url), id: String(/** @type {any} */ (pick).EnvironmentId), name: /** @type {any} */ (pick).FriendlyName };
  pp(ctx).environment = env;
  ctx.save();
  return env;
}

/**
 * Creates or repairs everything, then turns the flow on.
 * @param {Ctx} ctx
 * @param {{ wait: boolean, rotate?: boolean }} opts
 */
export async function installPowerPlatform(ctx, opts) {
  const { ui } = ctx;
  const env = await chooseEnvironment(ctx);
  ui.ok(`Environment: ${env.name ?? env.url}`);
  const dv = ctx.api.dataverse(env.url);
  await ensureSolution(ctx, dv);
  await ensureTables(ctx, dv);
  await ensureLiteApp(ctx);
  const consented = await ensureLiteConsent(ctx);
  const secret = await ensureEnvVars(ctx, dv, !!opts.rotate);
  await ensureLoader(ctx, dv);
  await ensureFlow(ctx, dv, secret.changed);
  // The old secret goes only once the flow has the new one.
  if (secret.old) await removeOldSecret(ctx, secret.old);
  const modelled = await ensureModel(ctx, dv).then(() => true, (err) => {
    ui.warn(`The tables are ready, but the semantic model isn't: ${/** @type {Error} */ (err).message}`);
    ui.note(`Fix that, then run "${commandLine('update')}". The model needs a Power BI Pro (or Premium Per User) licence.`);
    return false;
  });
  ui.ok('DataHub App (Lite) is installed. The flow loads people, licences and Copilot usage every day.');
  const queries = writeDataflowQueries(ctx);
  ui.note(`Agent 365 usage, credits and agents load weekly from a Power Platform dataflow you make once${queries ? ` from the queries in ${queries}` : ''}: see docs/DATAVERSE-LITE.md.`);
  if (!consented) {
    ui.warn(`The flow can't read Microsoft Graph until an admin grants consent. Then run "${commandLine('run')}".`);
    return false;
  }
  if (!opts.wait) {
    if (modelled) await refreshModel(ctx, { wait: false }).catch(() => {});
    return modelled;
  }
  return (await runLoad(ctx, opts)) && modelled;
}

/** @param {Ctx} ctx @param {DataverseApi} dv */
async function ensureSolution(ctx, dv) {
  const state = pp(ctx);
  let pub = await dv.findPublisher(PUBLISHER.uniqueName);
  if (!pub) {
    state.publisherId = await dv.createPublisher(PUBLISHER);
    state.createdPublisher = true;
    ctx.save();
    ctx.ui.ok(`Created the publisher "${PUBLISHER.friendlyName}"`);
  } else state.publisherId = pub.publisherid;
  const sol = await dv.findSolution(SOLUTION.uniqueName);
  if (!sol) {
    state.solutionId = await dv.createSolution({ ...SOLUTION, publisherId: /** @type {string} */ (state.publisherId) });
    ctx.save();
    ctx.ui.ok(`Created the solution "${SOLUTION.friendlyName}"`);
  } else state.solutionId = sol.solutionid;
}

/**
 * Adds each table, column and key that's missing, then waits for Dataverse to finish building the keys.
 * @param {Ctx} ctx @param {DataverseApi} dv
 */
export async function ensureTables(ctx, dv) {
  const state = pp(ctx);
  const made = new Set(state.tables ?? []);
  for (const t of TABLES) {
    let found = await dv.findTable(t.logical);
    if (!found) {
      const p = ctx.ui.progress(`Creating the ${t.label} table`);
      await dv.createTable(entityMetadata(t), SOLUTION.uniqueName);
      p.done();
      made.add(t.logical);
      state.tables = [...made];
      ctx.save();
      found = await dv.findTable(t.logical);
      if (!found) throw new Error(`Dataverse created the ${t.logical} table but doesn't show it yet. Run the installer again.`);
    }
    const missing = t.columns.filter((c) => !found.columns.includes(c.name));
    for (const c of missing) await dv.addColumn(t.logical, attributeMetadata(c), SOLUTION.uniqueName);
    if (!found.keys.some((k) => k.SchemaName.toLowerCase() === keyName(t).toLowerCase())) await dv.addKey(t.logical, keyMetadata(t), SOLUTION.uniqueName);
    ctx.ui.ok(`Table ${t.logical}${missing.length && !made.has(t.logical) ? ` (added ${missing.length} columns)` : ''}`);
  }
  await waitForKeys(ctx, dv);
}

/** @param {Ctx} ctx @param {DataverseApi} dv */
async function waitForKeys(ctx, dv) {
  const until = Date.now() + KEY_WAIT_MS;
  for (;;) {
    const waiting = [];
    for (const t of TABLES) {
      const key = (await dv.findTable(t.logical))?.keys.find((k) => k.SchemaName.toLowerCase() === keyName(t).toLowerCase());
      if (key?.EntityKeyIndexStatus === 'Failed') throw new Error(`Dataverse couldn't build the ${keyName(t)} key. Check the table for rows with the same ${t.key.name}, then run the installer again.`);
      if (key?.EntityKeyIndexStatus !== 'Active') waiting.push(t.logical);
    }
    if (!waiting.length) return;
    if (Date.now() > until) throw new Error(`Dataverse is still building the keys on ${waiting.join(', ')}. Run the installer again in a few minutes.`);
    await ctx.sleep(10_000);
  }
}

/**
 * The app registration the flow signs in as, with its service principal.
 * @param {Ctx} ctx
 */
async function ensureLiteApp(ctx) {
  const { api, ui } = ctx;
  const app = (pp(ctx).app ??= {});
  const { roles } = resolveAppRoles(await api.graph.graphServicePrincipal(), [...LITE_PERMISSIONS]);
  if (app.appId) {
    const found = await api.graph.findApplication(app.appId);
    if (!found) throw new Error(`The app registration ${app.appId} in the install record no longer exists. Delete powerPlatform.app from the install record to create a new one.`);
    app.objectId = found.id;
    await api.graph.ensureRequiredAccess(found, roles).catch(() => ui.warn(`Couldn't check ${found.displayName}'s API permissions. It needs ${LITE_PERMISSIONS.join(' and ')}.`));
  } else {
    const created = await api.graph.createApplication(LITE_APP_NAME, roles);
    Object.assign(app, { appId: created.appId, objectId: created.id });
    ctx.save();
    ui.ok(`Created the app registration "${LITE_APP_NAME}"`);
    if (created.id) await ensureOwner(ctx, created.id, LITE_APP_NAME);
  }
  if (!app.servicePrincipalId) {
    const appId = /** @type {string} */ (app.appId);
    const sp = (await api.graph.findServicePrincipal(appId)) ?? (await api.graph.createServicePrincipal(appId));
    app.servicePrincipalId = sp.id;
    ctx.save();
  }
}

/**
 * Grants the Graph permissions when the signed-in user can, or shows the links for an admin.
 * @param {Ctx} ctx
 * @returns {Promise<boolean>}  Whether every permission is granted.
 */
async function ensureLiteConsent(ctx) {
  const { api, ui, user } = ctx;
  const app = pp(ctx).app ?? {};
  const graphSp = await api.graph.graphServicePrincipal();
  const { roles } = resolveAppRoles(graphSp, [...LITE_PERMISSIONS]);
  const spId = /** @type {string} */ (app.servicePrincipalId);
  const have = new Set((await api.graph.appRoleAssignments(spId)).map((a) => `${a.resourceId}/${a.appRoleId}`));
  const todo = roles.filter((r) => !have.has(`${graphSp.id}/${r.id}`));
  if (!todo.length) return true;
  const admin = (await api.graph.myDirectoryRoles().catch(() => [])).some((r) => Object.hasOwn(CONSENT_ROLES, r.roleTemplateId));
  if (admin) {
    for (const r of todo) await api.graph.grantAppRole(graphSp.id, spId, r.id);
    ui.ok(`Granted admin consent: ${todo.map((r) => r.value).join(', ')}`);
    return true;
  }
  ui.warn(`A Global Administrator or Privileged Role Administrator needs to grant: ${todo.map((r) => r.value).join(', ')}`);
  ui.info(apiPermissionsUrl(/** @type {string} */ (app.appId)));
  ui.note(`Or the direct consent link: ${adminConsentUrl(user.tenantId, /** @type {string} */ (app.appId))}`);
  return false;
}

/**
 * The flow's environment variables. A client secret is made when there's none, it's close to expiring, or `rotate`.
 * It goes straight into the environment variable and is never printed or saved elsewhere.
 * @param {Ctx} ctx @param {DataverseApi} dv @param {boolean} rotate
 * @returns {Promise<{ changed: boolean, old?: string }>}  Whether the secret changed, so the flow must be turned off and on to read it, and the key it replaced.
 */
async function ensureEnvVars(ctx, dv, rotate) {
  const { api, ui, user } = ctx;
  const app = pp(ctx).app ?? {};
  /** @param {{ schemaName: string, displayName: string, description?: string }} v */
  const find = async (v) => (await dv.findEnvVar(v.schemaName)) ?? { definitionId: await dv.createEnvVar(v, SOLUTION.uniqueName), valueId: undefined, hasValue: false };
  const tenant = await find(ENV_VARS.tenantId);
  await dv.setEnvVarValue({ ...tenant, schemaName: ENV_VARS.tenantId.schemaName }, user.tenantId, SOLUTION.uniqueName);
  const client = await find(ENV_VARS.clientId);
  await dv.setEnvVarValue({ ...client, schemaName: ENV_VARS.clientId.schemaName }, /** @type {string} */ (app.appId), SOLUTION.uniqueName);
  const secret = await find(ENV_VARS.clientSecret);
  const expires = app.secretExpires ? Date.parse(app.secretExpires) : 0;
  const due = !secret.hasValue || !app.secretKeyId || expires - ctx.now().getTime() < ROTATE_DAYS * 86_400_000;
  if (!rotate && !due) return { changed: false };
  const end = new Date(ctx.now());
  end.setUTCMonth(end.getUTCMonth() + SECRET_MONTHS);
  const credential = await api.graph.addPassword(/** @type {string} */ (app.objectId), end, 'DataHub App (Lite) flow');
  try {
    await dv.setEnvVarValue({ ...secret, schemaName: ENV_VARS.clientSecret.schemaName }, credential.secretText, SOLUTION.uniqueName);
  } catch (err) {
    await api.graph.removePassword(/** @type {string} */ (app.objectId), credential.keyId).catch(() => {});
    throw err;
  }
  const old = app.secretKeyId;
  app.secretKeyId = credential.keyId;
  app.secretExpires = credential.endDateTime;
  ctx.save();
  ui.ok(`Saved a new client secret in the ${ENV_VARS.clientSecret.schemaName} environment variable (expires ${credential.endDateTime.slice(0, 10)})`);
  return { changed: true, old };
}

/** @param {Ctx} ctx @param {string} keyId */
async function removeOldSecret(ctx, keyId) {
  const objectId = /** @type {string} */ (pp(ctx).app?.objectId);
  await ctx.api.graph.removePassword(objectId, keyId).catch(() => ctx.ui.warn(`Couldn't remove the old client secret (key ${keyId}). Delete it from the app's Certificates & secrets page.`));
}

/**
 * The app's application user, with a role that can create, read and write only the DataHub tables.
 * @param {Ctx} ctx @param {DataverseApi} dv
 */
async function ensureLoader(ctx, dv) {
  const state = pp(ctx);
  const appId = /** @type {string} */ (state.app?.appId);
  const root = await dv.rootBusinessUnit();
  if (!root) throw new Error('Dataverse returned no root business unit.');
  let user = await dv.findAppUser(appId);
  if (!user) {
    user = { systemuserid: await dv.createAppUser(appId, root), _businessunitid_value: root };
    ctx.ui.ok('Added the app as an application user');
  }
  if (user.isdisabled) throw new Error('The app\'s application user is disabled. Turn it on in the Power Platform admin center, then run the installer again.');
  state.userId = user.systemuserid;
  const mine = (await dv.rolesByName(ROLE_NAME, root)).find((r) => r.description === ROLE_MARK);
  const roleId = mine?.roleid ?? (await dv.createRole({ name: ROLE_NAME, businessUnitId: root, description: ROLE_MARK }));
  state.roleId = roleId;
  ctx.save();
  const names = loaderPrivileges();
  const found = await dv.findPrivileges(names);
  const lost = names.filter((n) => !found.some((f) => f.name.toLowerCase() === n.toLowerCase()));
  if (lost.length) throw new Error(`Dataverse has no ${lost.join(', ')} privilege yet. Run the installer again in a few minutes.`);
  const held = new Set((await dv.rolePrivileges(roleId)).filter((p) => p.depth === 'Global').map((p) => p.id.toLowerCase()));
  const add = found.filter((f) => !held.has(f.privilegeid.toLowerCase())).map((f) => f.privilegeid);
  if (add.length) await dv.addPrivileges(roleId, add, root);
  const bu = user._businessunitid_value ?? root;
  const copy = bu.toLowerCase() === root.toLowerCase() ? roleId : await dv.roleCopy(roleId, bu);
  if (!copy) throw new Error('Dataverse has no copy of the loader role in the app user\'s business unit yet. Run the installer again in a few minutes.');
  if (!(await dv.userRoleIds(user.systemuserid)).some((r) => r.toLowerCase() === copy.toLowerCase())) await dv.assignRole(user.systemuserid, copy);
  ctx.ui.ok(`The app can load the DataHub tables (role "${ROLE_NAME}")`);
}

/**
 * Creates the flow, or brings its definition up to date. A flow reads its environment variables when it's turned on,
 * so it's turned off and on after a change to either.
 * @param {Ctx} ctx @param {DataverseApi} dv @param {boolean} secretChanged
 */
async function ensureFlow(ctx, dv, secretChanged) {
  const state = pp(ctx);
  const clientdata = dailyLoadClientData(dv.url);
  const found = state.flowId ? await dv.getFlow(state.flowId) : undefined;
  if (!found) {
    state.flowId = await dv.createFlow({ name: FLOW_NAME, description: FLOW_DESCRIPTION, clientdata }, SOLUTION.uniqueName);
    ctx.save();
    await dv.turnOnFlow(state.flowId);
    ctx.ui.ok(`Created the flow "${FLOW_NAME}" and turned it on`);
    return;
  }
  const changed = !sameDefinition(found.clientdata, clientdata);
  if (!changed && !secretChanged && found.statecode === 1) {
    ctx.ui.ok(`The flow "${FLOW_NAME}" is up to date`);
    return;
  }
  if (found.statecode === 1) await dv.turnOffFlow(found.workflowid);
  if (changed) await dv.updateFlow(found.workflowid, clientdata);
  await dv.turnOnFlow(found.workflowid);
  ctx.ui.ok(`${changed ? 'Updated' : 'Restarted'} the flow "${FLOW_NAME}"`);
}

/** @param {string | undefined} a @param {string} b */
const sameDefinition = (a, b) => {
  try {
    return JSON.stringify(JSON.parse(a ?? '{}').properties?.definition) === JSON.stringify(JSON.parse(b).properties.definition);
  } catch {
    return false;
  }
};

/**
 * The Lite semantic model in a Pro workspace: deployed when it's missing or changed, signed in as the app
 * registration, and refreshed daily after the flow.
 * @param {Ctx} ctx @param {DataverseApi} dv
 */
export async function ensureModel(ctx, dv) {
  const { api, ui, user } = ctx;
  const state = pp(ctx);
  const m = (state.model ??= {});
  const groups = await api.powerBi.groups();
  let ws = groups.find((g) => g.id === m.workspaceId) ?? (m.workspaceId ? undefined : groups.find((g) => g.name === LITE_WORKSPACE));
  if (!ws) {
    ws = await api.powerBi.createGroup(LITE_WORKSPACE);
    m.createdWorkspace = true;
    ui.ok(`Created the workspace "${LITE_WORKSPACE}"`);
  }
  m.workspaceId = ws.id;
  ctx.save();
  const wsId = /** @type {string} */ (m.workspaceId);
  const file = ctx.sources?.a365CoreModelFile;
  if (!file) throw new Error('No A365 Core model (fabric/Add A365 Core/model.bim) to build the Lite model from. Point --source at the root of the repo.');
  const { definition, signature } = liteDefinition(loadA365CoreModel(file), new URL(dv.url).host, { minGroupSize: ctx.config.a365?.minGroupSize, hourlyRate: ctx.config.a365?.hourlyRate });
  /** @returns {Promise<any>} */
  const find = async () => {
    const items = await api.fabric.listItems(wsId, 'SemanticModel');
    return items.find((i) => i.id === m.modelId) ?? items.find((i) => i.displayName === LITE_MODEL);
  };
  let model = await find();
  if (!model) {
    const p = ui.progress(`Deploying the semantic model "${LITE_MODEL}"`);
    const made = await api.fabric.createSemanticModel(wsId, LITE_MODEL, definition);
    model = made?.id ? made : await find();
    p.done();
    if (!model?.id) throw new Error('Fabric created the semantic model but doesn\'t list it yet. Run the installer again.');
    ui.ok(`Deployed the semantic model "${LITE_MODEL}"`);
  } else if (m.signature !== signature) {
    // Its data all comes from Dataverse, and the refresh below reloads it.
    await api.fabric.updateSemanticModel(wsId, model.id, definition, { allowPurgeData: true });
    ui.ok(`Updated the semantic model "${LITE_MODEL}"`);
  } else ui.ok(`The semantic model "${LITE_MODEL}" is up to date`);
  m.modelId = model.id;
  m.signature = signature;
  ctx.save();
  const secret = await dv.envVarValue(ENV_VARS.clientSecret.schemaName);
  if (!secret) throw new Error(`The ${ENV_VARS.clientSecret.schemaName} environment variable has no value. Run "${commandLine('rotate-secret')}".`);
  const sources = await api.powerBi.datasources(wsId, model.id);
  if (!sources.length) throw new Error('The semantic model has no data source to sign in.');
  const body = servicePrincipalCredentials({ tenantId: user.tenantId, clientId: /** @type {string} */ (state.app?.appId), secret });
  for (const s of sources) {
    // A new secret can take a minute to work everywhere.
    for (let attempt = 1; ; attempt++) {
      try {
        await api.powerBi.updateDatasource(s.gatewayId, s.datasourceId, body);
        break;
      } catch (err) {
        if (attempt >= 4) throw err;
        await ctx.sleep(20_000);
      }
    }
  }
  ui.ok('The semantic model signs in to Dataverse as the app');
  await api.powerBi.setRefreshSchedule(wsId, model.id, refreshSchedule());
  ui.ok(`The semantic model refreshes daily at ${REFRESH_TIME} UTC`);
}

/**
 * Refreshes the semantic model now and, with wait, waits for it.
 * @param {Ctx} ctx
 * @param {{ wait: boolean }} opts
 */
export async function refreshModel(ctx, opts) {
  const { api, ui } = ctx;
  const m = pp(ctx).model;
  if (!m?.workspaceId || !m.modelId) return true;
  const id = await api.powerBi.refresh(m.workspaceId, m.modelId, { type: 'full' });
  ui.ok('Started a refresh of the semantic model');
  if (!opts.wait) return true;
  const p = ui.progress('Refreshing the semantic model');
  const until = Date.now() + RUN_WAIT_MS;
  for (;;) {
    await ctx.sleep(10_000);
    const r = await api.powerBi.getRefresh(m.workspaceId, m.modelId, id);
    if (r?.status && !['Unknown', 'NotStarted', 'InProgress'].includes(r.status)) {
      p.done();
      if (r.status === 'Completed') {
        ui.ok('The semantic model refreshed');
        return true;
      }
      ui.warn(`The semantic model refresh ${String(r.status).toLowerCase()}: ${refreshError(r)}`);
      return false;
    }
    if (Date.now() > until) {
      p.done();
      ui.warn(`The semantic model is still refreshing. Check it later with "${commandLine('status')}".`);
      return false;
    }
  }
}

/** @param {any} r */
const refreshError = (r) => {
  const msg = r?.messages?.find((/** @type {any} */ x) => x.type === 'Error')?.message ?? r?.serviceExceptionJson ?? r?.error;
  return String(typeof msg === 'string' ? msg : JSON.stringify(msg ?? 'open the model\'s refresh history for the error.')).slice(0, 500);
};

/**
 * Runs the flow now and, with wait, waits for it.
 * @param {Ctx} ctx
 * @param {{ wait: boolean }} opts
 */
export async function runLoad(ctx, opts) {
  const { ui, api } = ctx;
  const state = pp(ctx);
  if (!state.flowId || !state.environment) throw new Error(`Nothing to run yet. Run "${commandLine('install')}" first.`);
  const env = state.environment.id;
  const before = new Set((await api.flow.listRuns(env, state.flowId)).map((r) => r.name));
  await api.flow.runTrigger(env, state.flowId, TRIGGER);
  ui.ok('Started the load');
  if (!opts.wait) return true;
  const p = ui.progress('Loading');
  const until = Date.now() + RUN_WAIT_MS;
  for (;;) {
    await ctx.sleep(15_000);
    const latest = (await api.flow.listRuns(env, state.flowId)).find((r) => !before.has(r.name));
    const status = latest?.properties?.status;
    if (status && status !== 'Running' && status !== 'Waiting') {
      p.done();
      if (status === 'Succeeded') {
        ui.ok('The load succeeded');
        const refreshed = state.model?.modelId ? await refreshModel(ctx, opts) : true;
        await powerPlatformStatus(ctx);
        return refreshed;
      }
      ui.warn(`The load ${status.toLowerCase()}: ${latest?.properties?.error?.message ?? 'open the flow\'s run history for the error.'}`);
      await powerPlatformStatus(ctx);
      return false;
    }
    if (Date.now() > until) {
      p.done();
      ui.warn(`The load is still running. Check it later with "${commandLine('status')}".`);
      return false;
    }
    p.update(status ?? 'Starting');
  }
}

/**
 * Each load's last run, and the row counts.
 * @param {Ctx} ctx
 */
export async function powerPlatformStatus(ctx) {
  const { ui } = ctx;
  const state = pp(ctx);
  if (!state.environment) {
    ui.warn(`Not installed yet. Run "${commandLine('install')}".`);
    return;
  }
  const dv = ctx.api.dataverse(state.environment.url);
  ui.info(`Environment: ${state.environment.name ?? state.environment.url}`);
  const flow = state.flowId ? await dv.getFlow(state.flowId) : undefined;
  ui.info(`Flow: ${flow ? (flow.statecode === 1 ? 'on' : 'off') : 'missing'}`);
  const loads = await dv.rows('dh_loadstatuses', 'dh_name,dh_lastrun,dh_rows,dh_status,dh_message').catch(() => []);
  for (const l of loads) {
    const line = `${l.dh_name}: ${l.dh_status} at ${String(l.dh_lastrun ?? '').slice(0, 16).replace('T', ' ')}, ${l.dh_rows ?? 0} rows`;
    if (l.dh_status === 'Succeeded') ui.ok(line);
    else ui.warn(`${line}. ${l.dh_message ?? ''}`.trim());
  }
  if (!loads.length) ui.note('No load has run yet.');
  for (const t of TABLES) {
    const n = await dv.rowCount(t.set).catch(() => undefined);
    ui.info(`${t.logical.padEnd(18)} ${n === undefined ? '?' : n.toLocaleString('en-GB')} rows${t.loadedBy === 'dataflow' ? ' (weekly dataflow)' : ''}`);
  }
  const m = state.model;
  if (!m?.modelId || !m.workspaceId) {
    ui.warn(`Semantic model: not deployed. Run "${commandLine('update')}".`);
    return;
  }
  const last = (await ctx.api.powerBi.refreshes(m.workspaceId, m.modelId, 1).catch(() => []))[0];
  if (!last) ui.note('Semantic model: not refreshed yet.');
  else if (last.status === 'Completed') ui.ok(`Semantic model: refreshed ${String(last.endTime ?? '').slice(0, 16).replace('T', ' ')}`);
  else if (last.status === 'Unknown') ui.info('Semantic model: refreshing now');
  else ui.warn(`Semantic model: last refresh ${String(last.status).toLowerCase()}. ${refreshError(last)}`);
}

/**
 * Removes what install made: the flow, tables (and their rows), environment variables, role, application user,
 * solution, and the app registration when the installer created it.
 * @param {Ctx} ctx
 */
export async function uninstallPowerPlatform(ctx) {
  const { ui, config, api } = ctx;
  const state = pp(ctx);
  if (!state.environment) {
    ui.ok('Nothing to remove.');
    return true;
  }
  const made = state.tables ?? [];
  if (!(await ui.confirm(`Remove DataHub App (Lite) from ${state.environment.name ?? state.environment.url}? This deletes ${made.length ? `the ${made.join(', ')} tables and their rows` : 'the flow and settings'}.`, true))) {
    ui.note('Left DataHub App (Lite) in place.');
    return false;
  }
  const dv = api.dataverse(state.environment.url);
  /** @param {string} what @param {() => Promise<unknown>} fn */
  const step = async (what, fn) => {
    try {
      await fn();
      ui.ok(`Removed ${what}`);
      return true;
    } catch (err) {
      if (/** @type {any} */ (err)?.status === 404) return true;
      ui.warn(`Couldn't remove ${what}: ${/** @type {Error} */ (err).message}`);
      return false;
    }
  };
  let ok = true;
  const m = state.model;
  if (m?.workspaceId && m.createdWorkspace) {
    const id = m.workspaceId;
    ok = (await step(`the workspace "${LITE_WORKSPACE}" and its semantic model`, () => api.powerBi.deleteGroup(id))) && ok;
  } else if (m?.workspaceId && m.modelId) {
    const ws = m.workspaceId;
    const id = m.modelId;
    ok = (await step('the semantic model', () => api.fabric.deleteItem(ws, id))) && ok;
  }
  if (state.flowId) {
    const id = state.flowId;
    ok = (await step('the flow', async () => {
      if ((await dv.getFlow(id))?.statecode === 1) await dv.turnOffFlow(id);
      await dv.deleteFlow(id);
    })) && ok;
  }
  for (const t of made) ok = (await step(`the ${t} table`, () => dv.deleteTable(t))) && ok;
  for (const v of Object.values(ENV_VARS)) {
    const found = await dv.findEnvVar(v.schemaName);
    if (found) ok = (await step(v.schemaName, () => dv.deleteEnvVar(found.definitionId))) && ok;
  }
  if (state.userId) {
    const id = state.userId;
    ok = (await step('the application user', async () => {
      await dv.disableUser(id);
      await dv.deleteUser(id);
    })) && ok;
  }
  if (state.roleId) {
    const id = state.roleId;
    ok = (await step(`the "${ROLE_NAME}" role`, () => dv.deleteRole(id))) && ok;
  }
  if (state.solutionId) {
    const id = state.solutionId;
    ok = (await step('the solution', () => dv.deleteSolution(id))) && ok;
  }
  if (state.app?.objectId) {
    const id = state.app.objectId;
    ok = (await step('the app registration', () => api.graph.deleteApplication(id))) && ok;
  }
  if (ok) delete config.powerPlatform;
  ctx.save();
  return ok;
}
