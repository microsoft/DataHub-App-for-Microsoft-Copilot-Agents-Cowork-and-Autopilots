// @ts-check
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultModules, needsManagementFeed, normaliseModules, notebooksFor, permissionsFor } from '../src/catalog.js';
import { emptyConfig } from '../src/config.js';
import { preview } from '../src/install.js';
import { a365CoreModelWanted, a365FullModelWanted, planA365Core, planVersion, settleVersion, validateA365CoreTarget } from '../src/steps/a365-core.js';
import { appModels, fabricConfigFile } from '../src/steps/app.js';
import { reportsWanted } from '../src/steps/report.js';
import { loadedBy } from '../src/steps/run.js';
import { sourceFiles } from '../packaging/payload.js';
import { a365CoreModelDeployed, a365DataflowOn, modelKey, pipelineSettings, pipelineSignature } from '../src/steps/fabric.js';
import { A365_APP_TEMPLATE, A365_CORE_MODEL, A365_FULL_PARALLELISM, A365_FULL_TEMPLATE, buildA365CoreModel, buildA365FullModel, loadA365CoreModel, loadTemplateModel } from '../src/transform/model.js';
import {
  A365_ACTIVITY,
  A365_DATAFLOW_ACTIVITY,
  A365_FULL_REFRESH_ACTIVITY,
  A365_REFRESH_ACTIVITY,
  A365_WRAPPER_ACTIVITY,
  AUDIT_ACTIVITIES,
  buildPipeline,
  findActivity,
  REFRESH_ACTIVITY,
  SKIP_A365_PARAMETER,
} from '../src/transform/pipeline.js';
import { defaultDataSources, modulesFromSources } from '../src/uploads.js';
import { fakeCtx, fakeUi, realSources } from './fakes.js';

const G = (/** @type {number} */ n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const ids = { auditIngester: 'nb-audit', processor: 'nb-processor', licensedUsers: 'nb-licences', orgData: 'nb-org', a365Core: 'nb-a365', refreshModel: 'nb-refresh', loadStatus: 'nb-status' };
const modules = { ...defaultModules(), m365Activity: false, a365Core: true };

/** @param {any} [over] */
const pipeline = (over = {}) => buildPipeline(realSources().pipeline, {
  workspaceId: 'ws-1', notebookIds: ids, modules, semanticModelId: 'model-main', a365CoreDataflowId: 'df-a365', a365CoreModelId: 'model-a365', ...over,
});

/** A Fabric config with A365 Core on and its Dataflow and model in place. */
function onConfig() {
  const config = emptyConfig();
  Object.assign(config.modules, { m365Activity: false, a365Core: true });
  config.dataSources.a365Core = 'api';
  Object.assign(config.fabric, { workspaceId: G(1), lakehouseId: G(2), lakehouseName: 'ExampleLake', notebooks: { ...ids } });
  Object.assign(config.semanticModel, { enabled: true, id: 'model-main', bound: true, connectionId: 'connection-main' });
  Object.assign(config.a365, { partitionId: G(3), queries: { m365: G(4), agent365: G(5) }, dataflowId: 'df-a365' });
  Object.assign(config.a365.model, { id: 'model-a365', bound: true });
  return config;
}

test('A365 Core is off by default and only on when its source is selected', () => {
  assert.equal(emptyConfig().modules.a365Core, false);
  assert.equal(defaultDataSources().a365Core, 'skip');
  assert.equal(normaliseModules(undefined).a365Core, false);
  assert.equal(modulesFromSources({ ...defaultDataSources(), a365Core: 'api' }).a365Core, true);
  assert.ok(!notebooksFor(defaultModules()).some((n) => n.key === 'a365Core'));
  assert.ok(notebooksFor(modules).some((n) => n.key === 'a365Core'));
  const config = emptyConfig();
  assert.equal(config.a365.minGroupSize, 0);
  assert.equal(config.a365.identified, false);
  assert.equal(config.a365.personDetail, false);
});

test('A365 Core is Fabric only, needs org data and refuses org-scoped access', () => {
  const config = onConfig();
  validateA365CoreTarget(config);
  assert.throws(() => validateA365CoreTarget({ ...config, target: 'azure' }), /Fabric only/);
  assert.throws(() => validateA365CoreTarget({ ...config, modules: { ...config.modules, orgData: false } }), /needs org data/);
  const rls = structuredClone(config);
  rls.access = /** @type {any} */ ({ ...rls.access, rls: { enabled: true } });
  assert.throws(() => validateA365CoreTarget(rls), /org-scoped access/);
  const off = emptyConfig();
  off.target = 'azure';
  validateA365CoreTarget(off);
  assert.throws(() => buildPipeline(realSources().pipeline, { workspaceId: 'ws-1', notebookIds: ids, modules: { ...modules, orgData: false }, semanticModelId: 'm' }), /requires org data/);
});

test('pipeline settings and signature include the Dataflow and model only when they are ready', () => {
  const config = onConfig();
  assert.equal(a365DataflowOn(config), true);
  assert.equal(a365CoreModelDeployed(config), true);
  assert.equal(modelKey(config, config.a365.model), 'a365Core');
  const s = pipelineSettings(config);
  assert.equal(s.a365CoreDataflowId, 'df-a365');
  assert.equal(s.a365CoreModelId, 'model-a365');
  assert.match(pipelineSignature(config), /a365=df-a365/);
  assert.match(pipelineSignature(config), /a365Model=model-a365/);
  config.dataSources.a365Core = 'skip';
  assert.equal(a365DataflowOn(config), false);
  config.dataSources.a365Core = 'api';
  config.a365.model.bound = false;
  assert.equal(pipelineSettings(config).a365CoreModelId, undefined);
  const azure = { ...onConfig(), target: /** @type {const} */ ('azure') };
  assert.equal(a365DataflowOn(azure), false);
  assert.equal(a365CoreModelDeployed(azure), false);
});

test('the A365 lane refreshes the Dataflow, runs the processor, then refreshes its model, unless skipped', () => {
  const doc = pipeline();
  const wrapper = findActivity(doc.properties.activities, A365_WRAPPER_ACTIVITY);
  assert.ok(wrapper);
  assert.equal(doc.properties.parameters[SKIP_A365_PARAMETER].defaultValue, false);
  assert.match(wrapper.typeProperties.expression.value, new RegExp(`not\\(pipeline\\(\\)\\.parameters\\.${SKIP_A365_PARAMETER}\\)`));
  const inner = wrapper.typeProperties.ifTrueActivities;
  assert.deepEqual(inner.map((/** @type {any} */ a) => a.name), [A365_DATAFLOW_ACTIVITY, A365_ACTIVITY, A365_REFRESH_ACTIVITY]);
  assert.deepEqual(inner[1].dependsOn, [{ activity: A365_DATAFLOW_ACTIVITY, dependencyConditions: ['Completed'] }]);
  assert.deepEqual(inner[2].dependsOn, [{ activity: A365_ACTIVITY, dependencyConditions: ['Succeeded'] }]);
  assert.equal(inner[1].typeProperties.notebookId, 'nb-a365');
  assert.ok(wrapper.dependsOn.some((/** @type {any} */ d) => /Org_Data/.test(d.activity)), 'runs after org data');

  const bare = pipeline({ a365CoreDataflowId: undefined, a365CoreModelId: undefined });
  const only = findActivity(bare.properties.activities, A365_WRAPPER_ACTIVITY).typeProperties.ifTrueActivities;
  assert.deepEqual(only.map((/** @type {any} */ a) => a.name), [A365_ACTIVITY]);
  assert.deepEqual(only[0].dependsOn, []);

  const without = pipeline({ modules: { ...modules, a365Core: false } });
  assert.equal(findActivity(without.properties.activities, A365_WRAPPER_ACTIVITY), undefined);
  assert.equal(without.properties.parameters[SKIP_A365_PARAMETER], undefined);
});

test('the A365 model sets its parameters and leaves the template alone', () => {
  const template = loadA365CoreModel(/** @type {string} */ (realSources().a365CoreModelFile));
  const before = JSON.stringify(template);
  const bim = buildA365CoreModel(template, { server: 'example.datawarehouse.fabric.microsoft.com', database: 'ExampleLake', minGroupSize: 5.7, hourlyRate: -3 });
  assert.equal(JSON.stringify(template), before);
  const param = (/** @type {string} */ name) => /** @type {any} */ (bim.model.expressions ?? []).find((/** @type {any} */ e) => e.name === name);
  const text = (/** @type {string} */ name) => [param(name).expression].flat().join('\n');
  assert.match(text('Fabric SQL Endpoint'), /example\.datawarehouse\.fabric\.microsoft\.com/);
  assert.match(text('Lakehouse Name'), /ExampleLake/);
  assert.match(text('Min Group Size'), /^"5"/);
  assert.match(text('Hourly Rate'), /^"0"/);
});

test('planning asks for the IDs and options, and a blank partition skips A365 Core', async () => {
  const config = emptyConfig();
  config.dataSources.a365Core = 'api';
  config.modules.a365Core = true;
  const ui = fakeUi({ answers: [G(3), G(4), G(5), '', '', '', '', true, '10', true, '50'] });
  const { ctx } = fakeCtx({ config, ui: ui.ui });
  await planA365Core(ctx);
  assert.equal(config.a365.partitionId, G(3));
  assert.deepEqual(config.a365.queries, { m365: G(4), agent365: G(5) });
  assert.equal(config.a365.identified, true);
  assert.equal(config.a365.minGroupSize, 10);
  assert.equal(config.a365.personDetail, true);
  assert.equal(config.a365.hourlyRate, 50);

  const blank = emptyConfig();
  blank.dataSources.a365Core = 'api';
  blank.modules.a365Core = true;
  const skip = fakeCtx({ config: blank, ui: fakeUi({ answers: [''] }).ui });
  await planA365Core(skip.ctx);
  assert.equal(blank.dataSources.a365Core, 'skip');
  assert.equal(blank.modules.a365Core, false);
});

test('offline preview writes the A365 Dataflow, model and notebook', () => {
  const config = onConfig();
  delete config.a365.dataflowId;
  delete config.a365.model.id;
  const { ctx } = fakeCtx({ config, ui: fakeUi().ui });
  assert.equal(a365CoreModelWanted(ctx), true);
  const dir = mkdtempSync(join(process.cwd(), '.a365-test-'));
  try {
    preview({ config, sources: realSources(), ui: fakeUi().ui, outDir: dir });
    assert.ok(existsSync(join(dir, 'a365-core-model.bim')));
    assert.ok(existsSync(join(dir, 'notebooks', 'DataHub_A365_Core_Processor.ipynb')));
    const mashup = readdirSync(join(dir, 'a365-dataflow')).find((f) => f.endsWith('.pq'));
    assert.ok(mashup);
    assert.match(readFileSync(join(dir, 'a365-dataflow', mashup), 'utf8'), /VivaInsights\.Data/);
    const doc = JSON.parse(readFileSync(join(dir, 'pipeline-content.json'), 'utf8'));
    const inner = findActivity(doc.properties.activities, A365_WRAPPER_ACTIVITY).typeProperties.ifTrueActivities;
    assert.deepEqual(inner.map((/** @type {any} */ a) => a.name), [A365_DATAFLOW_ACTIVITY, A365_ACTIVITY, A365_REFRESH_ACTIVITY, A365_FULL_REFRESH_ACTIVITY]);
    assert.ok(existsSync(join(dir, 'a365-full-model.bim')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the A365 dashboard model points both Lakehouse parameters at the install and refreshes two tables at a time', () => {
  const template = loadTemplateModel(/** @type {string} */ (realSources().a365FullModelFile));
  const before = JSON.stringify(template);
  const bim = buildA365FullModel(template, { server: 'example.datawarehouse.fabric.microsoft.com', database: 'ExampleLake' });
  assert.equal(JSON.stringify(template), before);
  const text = (/** @type {string} */ name) => [/** @type {any} */ (bim.model.expressions ?? []).find((/** @type {any} */ e) => e.name === name).expression].flat().join('\n');
  assert.match(text('Fabric SQL Endpoint'), /^"example\.datawarehouse\.fabric\.microsoft\.com"/);
  assert.match(text('Lakehouse Name'), /^"ExampleLake"/);
  assert.match(text('A365 Lakehouse Name'), /^"ExampleLake"/);
  assert.equal(/** @type {any} */ (bim.model).maxParallelismPerRefresh, A365_FULL_PARALLELISM);
});

test('with A365 Core on, the installer ships and publishes only the A365 full report and refreshes the dashboard model after the Core one', () => {
  const files = sourceFiles();
  for (const f of [A365_CORE_MODEL, A365_FULL_TEMPLATE]) assert.ok(files.includes(f), f);
  assert.ok(!files.some((f) => /A365 Core Template/.test(f)));

  const config = onConfig();
  config.semanticModel.reports = true;
  const on = fakeCtx({ config, ui: fakeUi().ui }).ctx;
  assert.equal(a365FullModelWanted(on), true);
  const names = reportsWanted(on).map((r) => r.name).filter((n) => /A365/.test(n));
  assert.deepEqual(names, ['DataHub App A365 Full Report'], 'an add-on to the API version keeps its own name');
  const off = emptyConfig();
  off.semanticModel.enabled = true;
  off.semanticModel.reports = true;
  assert.ok(!reportsWanted(fakeCtx({ config: off, ui: fakeUi().ui }).ctx).some((r) => /A365/.test(r.name)));

  const inner = (/** @type {any} */ over) => findActivity(pipeline(over).properties.activities, A365_WRAPPER_ACTIVITY).typeProperties.ifTrueActivities;
  const both = inner({ a365FullModelId: 'model-full' });
  assert.deepEqual(both.map((/** @type {any} */ a) => a.name), [A365_DATAFLOW_ACTIVITY, A365_ACTIVITY, A365_REFRESH_ACTIVITY, A365_FULL_REFRESH_ACTIVITY]);
  assert.deepEqual(both[3].dependsOn, [{ activity: A365_REFRESH_ACTIVITY, dependencyConditions: ['Completed'] }]);
  const fullOnly = inner({ a365CoreModelId: undefined, a365FullModelId: 'model-full' });
  assert.deepEqual(fullOnly.at(-1).dependsOn, [{ activity: A365_ACTIVITY, dependencyConditions: ['Succeeded'] }]);
});

test('the edition is chosen once, on a new Fabric install; the API version is the default', async () => {
  const choose = async (/** @type {(c: any) => void} */ edit, /** @type {any[]} */ answers = []) => {
    const config = emptyConfig();
    edit(config);
    const ui = fakeUi({ answers });
    await planVersion(fakeCtx({ config, ui: ui.ui }).ctx);
    return { config, asked: ui.asked.includes('Which edition?') };
  };
  const fresh = await choose(() => {});
  assert.equal(fresh.asked, true);
  assert.equal(fresh.config.a365.replaceAudit, false);
  const a365 = await choose(() => {}, ['a365']);
  assert.equal(a365.config.a365.replaceAudit, true);
  assert.equal(a365.config.dataSources.a365Core, 'api');
  assert.equal(a365.config.dataSources.m365Usage, 'skip');
  const existing = await choose((c) => { c.semanticModel.id = 'model-main'; });
  assert.equal(existing.asked, false);
  assert.equal(existing.config.a365.replaceAudit, undefined, 'an update never switches the version');
  assert.equal((await choose((c) => { c.target = 'azure'; })).asked, false);

  const ui = fakeUi().ui;
  const version = (/** @type {(c: any) => void} */ edit) => {
    const config = emptyConfig();
    config.a365.replaceAudit = true;
    config.dataSources.a365Core = 'api';
    edit(config);
    return config;
  };
  const off = version((c) => { c.dataSources.a365Core = 'skip'; });
  settleVersion({ ui, config: off });
  assert.equal(off.a365.replaceAudit, false, 'a new install without A365 Core is the audit log version');
  assert.throws(() => settleVersion({ ui, config: version((c) => { c.dataSources.a365Core = 'skip'; c.semanticModel.id = 'model-main'; }) }), /can't be changed/);
  const usage = version((c) => { c.dataSources.m365Usage = 'api'; });
  settleVersion({ ui, config: usage });
  assert.equal(usage.dataSources.m365Usage, 'skip');

  const blank = version((c) => { c.modules.a365Core = true; });
  await planA365Core(fakeCtx({ config: blank, ui: fakeUi({ answers: [''] }).ui }).ctx);
  assert.equal(blank.a365.replaceAudit, false);
  const installed = version((c) => { c.modules.a365Core = true; c.fabric.pipelineId = 'pipe'; });
  await assert.rejects(planA365Core(fakeCtx({ config: installed, ui: fakeUi({ answers: [''] }).ui }).ctx), /can't be changed/);

  const config = onConfig();
  config.a365.replaceAudit = true;
  config.modules.m365Usage = true;
  assert.throws(() => validateA365CoreTarget(config), /M365 Usage Analytics reads the audit log/);
  assert.throws(() => pipeline({ a365Usage: true, modules: { ...modules, m365Usage: true } }), /audit log/);
});

test('with A365 as the usage source the pipeline has no audit loads and refreshes the main model in the A365 lane, last', () => {
  const on = pipeline({ a365Usage: true, a365FullModelId: 'model-full', modules: { ...modules, m365Activity: true }, notebookIds: { ...ids, m365Activity: 'nb-m365' } });
  const top = on.properties.activities;
  for (const name of AUDIT_ACTIVITIES) assert.equal(findActivity(top, name), undefined, name);
  assert.ok(!top.some((/** @type {any} */ a) => a.name === REFRESH_ACTIVITY), 'the main refresh moves into the A365 lane');
  const inner = findActivity(top, A365_WRAPPER_ACTIVITY).typeProperties.ifTrueActivities;
  assert.deepEqual(inner.map((/** @type {any} */ a) => a.name), [A365_DATAFLOW_ACTIVITY, A365_ACTIVITY, REFRESH_ACTIVITY, A365_REFRESH_ACTIVITY, A365_FULL_REFRESH_ACTIVITY]);
  assert.deepEqual(inner[2].dependsOn, [{ activity: A365_ACTIVITY, dependencyConditions: ['Succeeded'] }]);
  assert.equal(inner[2].typeProperties.parameters.CHECK_AUDIT_STATE.value, false);
  assert.deepEqual(inner[3].dependsOn, [{ activity: REFRESH_ACTIVITY, dependencyConditions: ['Completed'] }]);
  assert.deepEqual(findActivity(top, A365_WRAPPER_ACTIVITY).dependsOn, [{ activity: 'Conditionally_Run_M365_Activity', dependencyConditions: ['Completed'] }]);
  const withOutput = pipeline({ a365Usage: true, a365FullModelId: 'model-full', notebookIds: { ...ids, agentOutput: 'nb-agent-output' } });
  assert.equal(findActivity(withOutput.properties.activities, 'Conditionally_Run_Agent_Output'), undefined, 'the A365 processor writes the agent job tables');
  assert.equal(withOutput.properties.parameters.EnableAgentOutput, undefined);

  const audit = pipeline({ a365FullModelId: 'model-full' });
  assert.equal(findActivity(audit.properties.activities, REFRESH_ACTIVITY).typeProperties.parameters.CHECK_AUDIT_STATE.value, true);
  assert.ok(findActivity(audit.properties.activities, 'Run_Audit_Log_Ingester'));
  const config = onConfig();
  assert.ok(!pipelineSignature(config).includes('a365Usage'));
  config.a365.replaceAudit = true;
  assert.ok(pipelineSignature(config).includes('a365Usage'));
  assert.equal(pipelineSettings(config).a365Usage, true);
  assert.equal(loadedBy(config, new Map([[A365_ACTIVITY, { status: 'Succeeded' }], [REFRESH_ACTIVITY, { status: 'Succeeded' }]])), true);
});

test('with A365 as the usage source the main model, report, app and permissions read A365, not the audit log', () => {
  assert.ok(sourceFiles().includes(A365_APP_TEMPLATE));
  const keys = notebooksFor(modules, { semanticModel: true, a365Usage: true }).map((n) => n.key);
  for (const key of ['auditIngester', 'licensedUsers', 'processor', 'dataCheck']) assert.ok(!keys.includes(/** @type {any} */ (key)), key);
  assert.ok(keys.includes('a365Core') && keys.includes('orgData'));
  assert.ok(!permissionsFor(modules, undefined, 'auto', true).some((p) => p === 'AuditLogsQuery.Read.All' || p === 'ThreatHunting.Read.All'));
  assert.ok(permissionsFor(modules, undefined, 'auto').includes('AuditLogsQuery.Read.All'));

  const config = onConfig();
  config.semanticModel.reports = true;
  Object.assign(config.a365.fullModel, { id: 'model-full', bound: true });
  const addOn = fakeCtx({ config: structuredClone(config), ui: fakeUi().ui }).ctx;
  assert.ok(reportsWanted(addOn).some((r) => r.name === 'ValueLens'));
  assert.ok(reportsWanted(addOn).some((r) => r.name === 'DataHub (API version)'));
  assert.deepEqual(appModels(addOn.config), ['vl']);
  assert.equal(fabricConfigFile(addOn.config, G(1), ['vl']).modules?.vivaUsage, undefined);
  addOn.config.a365.personDetail = true;
  assert.equal(fabricConfigFile(addOn.config, G(1), ['vl']).modules?.personDetail, undefined);
  assert.equal(needsManagementFeed(addOn.config), true);

  config.a365.replaceAudit = true;
  const ctx = fakeCtx({ config, ui: fakeUi().ui }).ctx;
  assert.deepEqual(reportsWanted(ctx).map((r) => r.name), ['DataHub (Viva)']);
  assert.deepEqual(appModels(config), ['vl', 'dh']);
  const body = fabricConfigFile(config, G(1), appModels(config));
  assert.equal(body.modules?.vivaUsage, true);
  assert.equal(body.modules?.personDetail, undefined);
  config.a365.personDetail = true;
  assert.equal(fabricConfigFile(config, G(1), appModels(config)).modules?.personDetail, true);
  assert.equal(body.semanticModels.dh.itemId, 'model-a365');
  assert.equal(needsManagementFeed(config), false);

  const dir = mkdtempSync(join(process.cwd(), '.a365-test-'));
  try {
    preview({ config, sources: realSources(), ui: fakeUi().ui, outDir: dir });
    const bim = JSON.parse(readFileSync(join(dir, 'model.bim'), 'utf8'));
    const lakehouse = bim.model.expressions.find((/** @type {any} */ e) => e.name === 'A365 Lakehouse Name');
    assert.match([lakehouse.expression].flat().join('\n'), /^"ExampleLake"/);
    assert.ok(!existsSync(join(dir, 'notebooks', 'Copilot_Audit_Log_Direct_Ingester.ipynb')));
    assert.ok(!existsSync(join(dir, 'datahub-model.bim')), 'DataHub PowerBI reads the audit log tables, so the A365 exports version leaves it out');
    assert.doesNotMatch(readFileSync(join(dir, 'graph-permissions.txt'), 'utf8'), /AuditLogsQuery|ActivityFeed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
