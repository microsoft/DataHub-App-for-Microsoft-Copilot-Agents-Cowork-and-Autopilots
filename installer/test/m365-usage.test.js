// @ts-check
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultModules, MANAGEMENT_API_ROLE, needsManagementFeed, normaliseModules, NOTEBOOKS, notebooksFor } from '../src/catalog.js';
import { emptyConfig, loadConfig } from '../src/config.js';
import { fabricViewerModels, preview, refresh, run } from '../src/install.js';
import { LOAD_LABELS, STATUS_TABLES } from '../src/loads.js';
import { adminPack, managementRoles } from '../src/steps/identity.js';
import { ensureM365UsageModel, m365UsageModelWanted, m365UsageReady, validateM365UsageTarget } from '../src/steps/m365-usage.js';
import { m365UsageModelDeployed, modelKey, notebookSettings, pipelineSettings, pipelineSignature } from '../src/steps/fabric.js';
import { pendingReloads, refreshModel } from '../src/steps/model.js';
import { deployReport, reportsWanted } from '../src/steps/report.js';
import { runParameters, rerunSteps } from '../src/steps/rerun.js';
import { loadedBy, printDataCheck, runPipeline } from '../src/steps/run.js';
import { ACCESS_INVENTORY, allOnlyFilter, SCOPED_ROLE } from '../src/transform/access.js';
import { buildM365UsageModel, buildModel, loadTemplateModel, mParameter } from '../src/transform/model.js';
import { cellText, prepareNotebook } from '../src/transform/notebook.js';
import { ACCESS_ACTIVITY, buildPipeline, findActivity, M365_USAGE_ACTIVITY, M365_USAGE_REFRESH_ACTIVITY, M365_USAGE_WRAPPER, REFRESH_ACTIVITY, STATUS_ACTIVITY, WORKDAY_ACTIVITY } from '../src/transform/pipeline.js';
import { loadTemplateReport } from '../src/transform/report.js';
import { defaultDataSources, modulesFromSources, normaliseDataSources } from '../src/uploads.js';
import { fakeCtx, fakeFabric, fakeGraph, fakePowerBi, fakeUi, realSources } from './fakes.js';

const modules = { ...defaultModules(), m365Activity: false, m365Usage: true };
const ids = { auditIngester: 'nb-audit', processor: 'nb-processor', licensedUsers: 'nb-licences', orgData: 'nb-org', m365Usage: 'nb-usage', refreshModel: 'nb-refresh', workdayLander: 'nb-workday', accessScope: 'nb-access', loadStatus: 'nb-status' };
const lake = { server: 'example.datawarehouse.fabric.microsoft.com', database: 'ExampleLake' };

function setup() {
  const fabric = fakeFabric();
  const graph = fakeGraph();
  const powerBi = fakePowerBi();
  const ui = fakeUi();
  const config = emptyConfig();
  Object.assign(config.modules, modules);
  config.dataSources.m365Usage = 'api';
  config.audit.source = 'graph';
  Object.assign(config.semanticModel, { enabled: true, reports: true, id: 'model-main', bound: true, connectionId: 'connection-main' });
  const made = fakeCtx({ config, fabric: fabric.api, graph: graph.api, powerBi: powerBi.api, ui: ui.ui });
  config.fabric.notebooks = { ...ids };
  config.fabric.pipelineId = 'pipeline-1';
  return { ...made, fabric, graph, powerBi, ui };
}

/** @param {(dir: string) => void | Promise<void>} fn */
async function inDir(fn) {
  const dir = mkdtempSync(join(process.cwd(), '.m365-usage-test-'));
  try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** @param {any} [over] */
const pipeline = (over = {}) => buildPipeline(realSources().pipeline, {
  workspaceId: 'ws-1', notebookIds: ids, modules, semanticModelId: 'model-main', m365UsageModelId: 'model-usage', ...over,
});

/** @param {any[]} activities */
function successfulRuns(activities) {
  /** @type {Map<string, any>} */
  const out = new Map();
  const visit = (/** @type {any[]} */ list) => {
    for (const a of list) {
      out.set(a.name, { activityName: a.name, status: 'Succeeded' });
      visit(a.typeProperties?.ifTrueActivities ?? []);
    }
  };
  visit(activities);
  return out;
}

test('M365 Usage is off in defaults, old records and incomplete source submissions', async () => {
  assert.equal(emptyConfig().modules.m365Usage, false);
  assert.equal(defaultDataSources().m365Usage, 'skip');
  assert.equal(normaliseModules(undefined).m365Usage, false);
  assert.equal(normaliseDataSources({}, defaultModules()).m365Usage, 'skip');
  const old = /** @type {any} */ (defaultDataSources());
  delete old.m365Usage;
  assert.equal(modulesFromSources(old).m365Usage, false);
  assert.equal(modulesFromSources({ ...defaultDataSources(), m365Usage: 'api' }).m365Usage, true);
  await inDir((dir) => {
    const saved = /** @type {any} */ (emptyConfig());
    delete saved.m365Usage;
    delete saved.modules.m365Usage;
    delete saved.dataSources.m365Usage;
    const file = join(dir, 'record.json');
    writeFileSync(file, JSON.stringify(saved));
    const loaded = loadConfig(file).config;
    assert.equal(loaded.modules.m365Usage, false);
    assert.equal(loaded.m365Usage.graphHistory, false);
    assert.equal(loaded.dataSources.m365Usage, 'skip');
    saved.m365Usage = { graphHistory: 'true', model: { id: 'preserved', report: { id: 'report-1' } } };
    writeFileSync(file, JSON.stringify(saved));
    const resumed = loadConfig(file).config;
    assert.equal(resumed.m365Usage.graphHistory, false, 'only a boolean true is explicit opt-in');
    assert.equal(resumed.m365Usage.model.id, 'preserved');
    assert.equal(resumed.m365Usage.model.report?.id, 'report-1');
  });
});

test('Fabric-only selection rejects Azure before model deployment or preview', async () => {
  const { ctx, config, fabric } = setup();
  config.target = 'azure';
  assert.equal(m365UsageModelWanted(ctx), false);
  assert.equal(m365UsageModelDeployed(config), false);
  assert.throws(() => validateM365UsageTarget(config), /Fabric only/);
  await assert.rejects(ensureM365UsageModel(ctx), /Fabric only/);
  await assert.rejects(run(ctx, { wait: false }), /Fabric only/);
  await assert.rejects(refresh(ctx, { wait: false }), /Fabric only/);
  assert.equal(fabric.calls.length, 0);
  assert.throws(() => preview({ config, sources: realSources(), ui: ctx.ui, outDir: '.unused-preview' }), /Fabric only/);
});

test('feed permission and admin instructions include the add-on even with core Graph', async () => {
  const { ctx, config } = setup();
  ctx.api.graph.findServicePrincipal = async () => ({ id: 'management-sp', appRoles: [{ id: 'feed-role', value: MANAGEMENT_API_ROLE }] });
  assert.equal(needsManagementFeed(config), true);
  const pack = adminPack(ctx);
  assert.match(pack.script.join('\n'), /ActivityFeed.Read/);
  assert.match(pack.checklist.join('\n'), /pay-as-you-go/);
  const role = await managementRoles(ctx);
  assert.equal(role?.roles[0].value, MANAGEMENT_API_ROLE);
  config.modules.m365Usage = false;
  assert.equal(needsManagementFeed(config), false);
  assert.doesNotMatch(adminPack(ctx).script.join('\n'), /ActivityFeed.Read/);
});

test('notebook selection and credentials are independent of core audit settings', () => {
  const { ctx, config } = setup();
  const nb = /** @type {import('../src/catalog.js').NotebookInfo} */ (NOTEBOOKS.find((n) => n.key === 'm365Usage'));
  assert.ok(notebooksFor(config.modules).some((n) => n.key === 'm365Usage'));
  config.m365Usage.graphHistory = true;
  const prepared = prepareNotebook(realSources().notebooks.m365Usage, notebookSettings(ctx, nb));
  const text = prepared.cells.map(cellText).join('\n');
  assert.match(text, /TENANT_ID\s*=\s*['"]tenant-1['"]/);
  assert.match(text, /CLIENT_ID\s*=\s*['"]app-1['"]/);
  assert.match(text, /credentials.getSecret/);
  assert.match(text, /GRAPH_FOR_HISTORY\s*=\s*False/);
  assert.doesNotMatch(text, /AUDIT_SOURCE\s*=/);
  assert.ok(prepared.cells.some((c) => c.metadata?.tags?.includes('parameters')));
  config.keyVault.mode = 'notebook';
  ctx.pendingSecret = 'fabricated-test-secret';
  const inline = prepareNotebook(realSources().notebooks.m365Usage, notebookSettings(ctx, nb)).cells.map(cellText).join('\n');
  assert.match(inline, /CLIENT_SECRET\s*=\s*['"]fabricated-test-secret['"]/);
  config.modules.m365Usage = false;
  assert.ok(!notebooksFor(config.modules).some((n) => n.key === 'm365Usage'));
});

test('add-on pipeline preserves the main refresh and gates every required input', () => {
  const withAddon = pipeline({ workday: true, access: true });
  const off = pipeline({ modules: { ...modules, m365Usage: false }, workday: true, access: true });
  const activities = withAddon.properties.activities;
  assert.deepEqual(findActivity(activities, REFRESH_ACTIVITY), findActivity(off.properties.activities, REFRESH_ACTIVITY));
  assert.equal(findActivity(off.properties.activities, M365_USAGE_ACTIVITY), undefined);
  assert.equal(off.properties.parameters.M365UsageGraphHistory, undefined);
  const branch = findActivity(activities, M365_USAGE_WRAPPER);
  for (const name of ['Run_Audit_Log_Ingester', 'Run_Licensed_Users_Ingester', 'Conditionally_Run_Org_Data', WORKDAY_ACTIVITY, ACCESS_ACTIVITY]) {
    assert.deepEqual(branch.dependsOn.find((/** @type {any} */ d) => d.activity === name)?.dependencyConditions, ['Succeeded'], name);
  }
  assert.ok(branch.dependsOn.some((/** @type {any} */ d) => d.activity === REFRESH_ACTIVITY));
  const refresh = findActivity(activities, M365_USAGE_REFRESH_ACTIVITY);
  assert.deepEqual(refresh.dependsOn, [{ activity: M365_USAGE_ACTIVITY, dependencyConditions: ['Succeeded'] }]);
  assert.equal(refresh.typeProperties.parameters.CHECK_AUDIT_STATE.value, false);
  assert.equal(refresh.typeProperties.parameters.SEMANTIC_MODEL_ID.value, 'model-usage');
  assert.ok(findActivity(activities, STATUS_ACTIVITY).dependsOn.some((/** @type {any} */ d) => d.activity === M365_USAGE_WRAPPER));
  assert.equal(withAddon.properties.parameters.M365UsageGraphHistory.defaultValue, false);
  assert.throws(() => pipeline({ modules: { ...modules, orgData: false } }), /requires org data/);
  const dataOnly = pipeline({ semanticModelId: undefined, m365UsageModelId: undefined });
  assert.ok(findActivity(dataOnly.properties.activities, M365_USAGE_ACTIVITY));
  assert.equal(findActivity(dataOnly.properties.activities, M365_USAGE_REFRESH_ACTIVITY), undefined);
  const noStatus = pipeline({ notebookIds: { ...ids, loadStatus: undefined } });
  assert.deepEqual(findActivity(noStatus.properties.activities, M365_USAGE_WRAPPER).dependsOn[0].dependencyConditions, ['Succeeded'], 'without Record_Load_Status a completion edge would swallow a failed main refresh');
});

test('reruns preserve prior model data after ingestion failure and propagate repaired core inputs', async () => {
  const doc = pipeline();
  const activities = doc.properties.activities;
  const params = runParameters(doc, emptyConfig(), 'job-1');
  const runs = successfulRuns(activities);
  runs.set(M365_USAGE_WRAPPER, { status: 'Failed' });
  runs.set(M365_USAGE_ACTIVITY, { status: 'Failed' });
  runs.set(M365_USAGE_REFRESH_ACTIVITY, { status: 'Skipped' });
  /** @type {string[]} */
  const called = [];
  const result = await rerunSteps(activities, runs, params, async (a) => {
    called.push(a.name);
    return { status: a.name === M365_USAGE_ACTIVITY ? 'Failed' : 'Succeeded' };
  });
  assert.deepEqual(called, [M365_USAGE_ACTIVITY]);
  assert.equal(result.runs.get(M365_USAGE_REFRESH_ACTIVITY)?.status, 'Skipped');
  assert.equal(result.runs.get(REFRESH_ACTIVITY)?.status, 'Succeeded');
  const repaired = await rerunSteps(activities, runs, params, async () => ({ status: 'Succeeded' }));
  assert.ok(repaired.reran.includes(M365_USAGE_REFRESH_ACTIVITY));
  const stale = successfulRuns(activities);
  stale.set('Run_Audit_Log_Ingester', { status: 'Failed' });
  const fresh = await rerunSteps(activities, stale, params, async () => ({ status: 'Succeeded' }));
  assert.ok(fresh.reran.includes(M365_USAGE_ACTIVITY), 'a repaired core audit reload refreshes the add-on from fresh inputs');
  const disabled = await rerunSteps(activities, runs, { ...params, EnableM365Usage: false }, async (a) => {
    assert.notEqual(a.name, M365_USAGE_ACTIVITY);
    assert.notEqual(a.name, M365_USAGE_REFRESH_ACTIVITY);
    return { status: 'Succeeded' };
  });
  assert.ok(!disabled.reran.includes(M365_USAGE_REFRESH_ACTIVITY));
});

test('backfills, rerun parameters and schedules never infer add-on Graph opt-in from core', async () => {
  const { ctx, config, fabric } = setup();
  config.audit = { source: 'feed', graphHistory: true };
  await runPipeline(ctx, { backfillDays: 60, wait: false });
  let call = fabric.calls.filter((c) => c.startsWith('runJob Pipeline')).at(-1);
  assert.match(call ?? '', /"AuditGraphHistory":true/);
  assert.match(call ?? '', /"M365UsageGraphHistory":false/);
  assert.match(call ?? '', /"M365UsageMode":"incremental"/);
  assert.equal(config.m365Usage.lastRun?.mode, 'incremental');
  config.audit.graphHistory = false;
  config.m365Usage.graphHistory = true;
  await runPipeline(ctx, { backfillDays: 90, wait: false });
  call = fabric.calls.filter((c) => c.startsWith('runJob Pipeline')).at(-1);
  assert.doesNotMatch(call ?? '', /"AuditGraphHistory":true/);
  assert.match(call ?? '', /"M365UsageGraphHistory":true/);
  assert.match(call ?? '', /"M365UsageMode":"backfill"/);
  const last = /** @type {NonNullable<typeof config.m365Usage.lastRun>} */ (config.m365Usage.lastRun);
  config.m365Usage.graphHistory = false;
  const params = runParameters(pipeline(), config, last.jobId);
  assert.equal(params.M365UsageGraphHistory, true, 'retry uses the original explicit choice');
  assert.equal(params.M365UsageBackfillDays, 90);
  await runPipeline(ctx, { wait: false });
  assert.equal(config.m365Usage.lastRun?.graphHistory, false);
  assert.equal(pipeline(pipelineSettings(config)).properties.parameters.M365UsageGraphHistory.defaultValue, false);
});

test('separate model/report deployment is idempotent and participates in access and reload tracking', async () => {
  const { ctx, config, fabric } = setup();
  await ensureM365UsageModel(ctx);
  const m = config.m365Usage.model;
  assert.ok(m.id);
  assert.equal(m.bound, true);
  assert.equal(modelKey(config, m), 'm365Usage');
  assert.ok(m365UsageModelDeployed(config));
  assert.ok(fabricViewerModels(config).some((x) => x.datasetId === m.id));
  const first = pipelineSignature(config);
  await ensureM365UsageModel(ctx);
  assert.equal(fabric.calls.filter((x) => x.startsWith('createSemanticModel')).length, 1);
  assert.equal(fabric.calls.filter((x) => x.startsWith('updateSemanticModel')).length, 0);
  await ensureM365UsageModel(ctx, { force: true });
  assert.ok(pendingReloads(config).includes(m));
  const wanted = reportsWanted(ctx).find((r) => r.model === m);
  assert.ok(wanted);
  await deployReport(ctx, wanted);
  assert.ok(m.report?.id);
  config.semanticModel.reports = false;
  assert.deepEqual(reportsWanted(ctx), []);
  config.modules.m365Usage = false;
  assert.notEqual(pipelineSignature(config), first);
  assert.equal(m365UsageModelDeployed(config), false);
  assert.ok(!pendingReloads(config).includes(m));
  assert.ok(m.id && m.report?.id, 'disable preserves deployed identities');
  config.modules.m365Usage = true;
  config.semanticModel.enabled = false;
  assert.equal(m365UsageModelWanted(ctx), false);
});

test('standalone refresh fails closed until the latest required input activities succeeded', async () => {
  const { ctx, config, fabric, powerBi } = setup();
  Object.assign(config.m365Usage.model, { id: 'model-usage', bound: true });
  const job = { id: 'job-1', status: 'Failed', startTimeUtc: '2026-06-01T09:00:00Z', endTimeUtc: '2026-06-01T10:00:00Z' };
  fabric.jobList.push(job);
  const rows = ['Run_Audit_Log_Ingester', 'Run_Licensed_Users_Ingester', 'Run_Org_Data_Ingester', M365_USAGE_ACTIVITY]
    .map((activityName) => ({ activityName, status: 'Succeeded' }));
  fabric.activityRuns[job.id] = rows;
  assert.equal(await m365UsageReady(ctx), true, 'unrelated failures do not block a valid add-on');
  rows[3].status = 'Failed';
  assert.equal((await refreshModel(ctx, { model: config.m365Usage.model })).ok, false);
  assert.equal(powerBi.calls.length, 0);
  assert.equal((await refreshModel(ctx)).ok, true, 'main model remains refreshable');
  rows[3].status = 'Succeeded';
  config.dataSources.workday = 'csv';
  assert.equal(await m365UsageReady(ctx), false);
  rows.push({ activityName: WORKDAY_ACTIVITY, status: 'Succeeded' });
  assert.equal((await refreshModel(ctx, { model: config.m365Usage.model })).ok, true);
  rows[3].status = 'Failed';
  config.m365Usage.repairedInputs = { jobId: 'old-job', activities: [M365_USAGE_ACTIVITY] };
  assert.equal(await m365UsageReady(ctx), false, 'repair evidence must belong to the latest run');
  config.m365Usage.repairedInputs.jobId = job.id;
  assert.equal(await m365UsageReady(ctx), true);
  job.status = 'InProgress';
  assert.equal(await m365UsageReady(ctx), false);
});

test('unreadable load history surfaces the error without requesting a model refresh', async () => {
  const { ctx, config, fabric, powerBi } = setup();
  Object.assign(config.m365Usage.model, { id: 'model-usage', bound: true });
  fabric.jobList.push({ id: 'job-1', status: 'Completed' });
  ctx.api.fabric.queryActivityRuns = async () => { throw new Error('unavailable'); };
  await assert.rejects(refreshModel(ctx, { model: config.m365Usage.model }), /Cannot read the latest pipeline activity outcomes/);
  ctx.api.fabric.listJobs = async () => { throw new Error('Cannot list jobs'); };
  await assert.rejects(refreshModel(ctx, { model: config.m365Usage.model }), /Cannot list jobs/);
  assert.equal(powerBi.calls.length, 0);
});

test('first-run verdict and load status include the optional ingestion and refresh', () => {
  const { ctx, config, ui } = setup();
  Object.assign(config.m365Usage.model, { id: 'model-usage', bound: true });
  const runs = successfulRuns(pipeline().properties.activities);
  assert.equal(loadedBy(config, runs), true);
  runs.set(M365_USAGE_ACTIVITY, { status: 'Failed' });
  assert.equal(loadedBy(config, runs), false);
  runs.set(M365_USAGE_ACTIVITY, { status: 'Succeeded' });
  runs.set(M365_USAGE_REFRESH_ACTIVITY, { status: 'Skipped' });
  assert.equal(loadedBy(config, runs), false);
  assert.ok(LOAD_LABELS[M365_USAGE_ACTIVITY]);
  assert.ok(STATUS_TABLES.some((s) => s.activity === M365_USAGE_ACTIVITY && s.table === 'm365_usage_source_status'));
  printDataCheck(ctx, { tables: {}, m365UsageSources: [{ Source: 'Audit.General', Status: 'unavailable', CoverageDays: 0, Detail: 'Auditing unavailable' }] });
  assert.match(ui.text(), /M365 Usage Analytics Audit.General: unavailable/);
});

test('template transform preserves Import/native SQL and core model contents', () => {
  const sources = realSources();
  const template = loadTemplateModel(/** @type {string} */ (sources.m365UsageModelFile));
  const snapshot = structuredClone(template);
  const result = buildM365UsageModel(template, lake);
  assert.deepEqual(template, snapshot);
  assert.equal(mParameter(result.model, 'Fabric SQL Endpoint'), lake.server);
  assert.equal(mParameter(result.model, 'Lakehouse Name'), lake.database);
  assert.deepEqual(result.model.tables, template.model.tables);
  assert.ok(result.model.tables.every((t) => t.partitions.every((/** @type {any} */ p) => p.mode === 'import')));
  const parts = loadTemplateReport(/** @type {string} */ (sources.m365UsageModelFile));
  assert.equal(parts.filter((p) => /pages\/[^/]+\/page.json$/.test(p.path)).length, 8);
  const core = loadTemplateModel(/** @type {string} */ (sources.modelFile));
  assert.deepEqual(buildModel(core, { ...lake, modules }), buildModel(core, { ...lake, modules: { ...modules, m365Usage: false } }));
});

test('M365 RLS uses typed access tables, covers disconnected imports and rejects broken security links', () => {
  const template = loadTemplateModel(/** @type {string} */ (realSources().m365UsageModelFile));
  const result = buildM365UsageModel(template, { ...lake, access: { orgAttribute: 'country' } });
  const role = result.model.roles.find((/** @type {any} */ r) => r.name === SCOPED_ROLE);
  assert.ok(role.tablePermissions.some((/** @type {any} */ p) => p.name === 'M365 ActiveDaysSummary'));
  assert.equal(role.tablePermissions.find((/** @type {any} */ p) => p.name === 'Coverage')?.filterExpression, allOnlyFilter());
  assert.ok(result.model.roles.every((/** @type {any} */ r) => r.members === undefined));
  const access = result.model.tables.find((t) => t.name === 'Access Scope').partitions[0].source.expression.join('\n');
  assert.match(access, /FabricTable\("access_scope"\)/);
  assert.doesNotMatch(access, /M365Table/);
  const broken = structuredClone(template);
  broken.model.relationships = broken.model.relationships.filter((/** @type {any} */ r) => r.fromTable !== ACCESS_INVENTORY.m365Usage.viaOrg[0]);
  assert.throws(() => buildM365UsageModel(broken, { ...lake, access: {} }), /secured.*relationship/);
  const unknown = structuredClone(template);
  unknown.model.tables.push({ name: 'Future person import', columns: [], partitions: [{ mode: 'import', source: { type: 'm', expression: '#table({}, {})' } }] });
  const guarded = buildM365UsageModel(unknown, { ...lake, access: {} });
  assert.equal(guarded.model.roles.find((/** @type {any} */ r) => r.name === SCOPED_ROLE).tablePermissions.find((/** @type {any} */ p) => p.name === 'Future person import').filterExpression, allOnlyFilter());
});

test('offline preview contains the separate model and notebook but never opts into history', async () => {
  const { config, ui } = setup();
  config.m365Usage.graphHistory = true;
  await inDir((dir) => {
    preview({ config, sources: realSources(), ui: ui.ui, outDir: dir });
    assert.ok(existsSync(join(dir, 'm365-usage-model.bim')));
    assert.ok(existsSync(join(dir, 'notebooks', 'M365_Usage_Audit_Ingester.ipynb')));
    const doc = JSON.parse(readFileSync(join(dir, 'pipeline-content.json'), 'utf8'));
    assert.equal(doc.properties.parameters.M365UsageGraphHistory.defaultValue, false);
    assert.match(readFileSync(join(dir, 'graph-permissions.txt'), 'utf8'), /ActivityFeed.Read/);
  });
  config.semanticModel.enabled = false;
  await inDir((dir) => {
    preview({ config, sources: realSources(), ui: ui.ui, outDir: dir });
    assert.ok(!existsSync(join(dir, 'm365-usage-model.bim')));
    const doc = JSON.parse(readFileSync(join(dir, 'pipeline-content.json'), 'utf8'));
    assert.ok(findActivity(doc.properties.activities, M365_USAGE_ACTIVITY));
    assert.equal(findActivity(doc.properties.activities, M365_USAGE_REFRESH_ACTIVITY), undefined);
  });
});
