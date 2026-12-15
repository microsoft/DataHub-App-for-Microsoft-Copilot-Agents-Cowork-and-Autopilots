// @ts-check
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultModules, normaliseModules } from '../src/catalog.js';
import { emptyConfig } from '../src/config.js';
import { preview } from '../src/install.js';
import { sourceFiles } from '../packaging/payload.js';
import { agentMonitorModelWanted, validateAgentMonitorTarget } from '../src/steps/agent-monitor.js';
import { pipelineSettings, pipelineSignature } from '../src/steps/fabric.js';
import { reportsWanted } from '../src/steps/report.js';
import { AGENT_MONITOR_LIVE_FUNCTIONS, AGENT_MONITOR_MODEL, buildAgentMonitorModel, loadAgentMonitorModel, verifyAgentMonitorModel } from '../src/transform/model.js';
import { buildPipeline, AGENT_MONITOR_REFRESH_ACTIVITY, DATAHUB_REFRESH_ACTIVITY, findActivity, STATUS_ACTIVITY } from '../src/transform/pipeline.js';
import { loadTemplateReport, reportDefinition } from '../src/transform/report.js';
import { defaultDataSources, modulesFromSources } from '../src/uploads.js';
import { fakeCtx, fakeUi, realSources } from './fakes.js';

const ids = { auditIngester: 'nb-audit', processor: 'nb-processor', licensedUsers: 'nb-licences', orgData: 'nb-org', refreshModel: 'nb-refresh', loadStatus: 'nb-status', resourceGraph: 'nb-arg' };
const lake = { server: 'example.datawarehouse.fabric.microsoft.com', database: 'ExampleLake' };

function onConfig() {
  const config = emptyConfig();
  config.modules.m365Activity = false;
  config.modules.agentMonitor = true;
  config.dataSources.resourceGraph = 'api';
  config.dataSources.agentMonitor = 'api';
  Object.assign(config.fabric, { workspaceId: 'ws-1', lakehouseId: 'lh-1', lakehouseName: 'ExampleLake', notebooks: { ...ids } });
  Object.assign(config.semanticModel, { enabled: true, reports: true, id: 'model-main', bound: true, connectionId: 'connection-main' });
  Object.assign(config.dataHub.model, { id: 'model-datahub', bound: true });
  Object.assign(config.agentMonitor.model, { id: 'model-am', bound: true });
  return config;
}

/** @param {any} bim @param {string} name */
const query = (bim, name) => [bim.model.expressions.find((/** @type {any} */ e) => e.name === name)?.expression].flat().join('\n');

test('Agent Monitor is off by default and leaves the pipeline as it was', () => {
  assert.equal(defaultModules().agentMonitor, false);
  assert.equal(normaliseModules({}).agentMonitor, false);
  assert.equal(defaultDataSources().agentMonitor, 'skip');
  assert.equal(modulesFromSources(defaultDataSources()).agentMonitor, false);
  const config = onConfig();
  config.modules.agentMonitor = false;
  config.dataSources.agentMonitor = 'skip';
  const ctx = fakeCtx({ config, ui: fakeUi().ui }).ctx;
  assert.equal(agentMonitorModelWanted(ctx), false);
  assert.ok(!reportsWanted(ctx).some((w) => w.name === 'Agent Monitor'));
  assert.equal(pipelineSettings(config).agentMonitorModelId, undefined, 'not refreshed even with a model id left over');
  assert.doesNotMatch(pipelineSignature(config), /agentMonitor/);
});

test('Agent Monitor needs Resource Graph with agents, Fabric and no org-scoped access', () => {
  const config = onConfig();
  validateAgentMonitorTarget(config);
  config.dataSources.resourceGraph = 'skip';
  assert.throws(() => validateAgentMonitorTarget(config), /needs Agent configuration and Foundry/);
  config.dataSources.resourceGraph = 'api';
  config.resourceGraph.agents = false;
  assert.throws(() => validateAgentMonitorTarget(config), /needs Agent configuration and Foundry/);
  config.resourceGraph.agents = true;
  config.access = { rls: { enabled: true } };
  assert.throws(() => validateAgentMonitorTarget(config), /org-scoped access/);
  config.access = undefined;
  config.target = 'azure';
  assert.throws(() => validateAgentMonitorTarget(config), /Fabric only/);
});

test('the Agent Monitor model and report ship, and follow the reports', () => {
  const files = sourceFiles();
  assert.ok(files.includes(AGENT_MONITOR_MODEL));
  assert.ok(files.some((f) => f.endsWith('Agent Monitor.Report/definition/report.json')));
  const config = onConfig();
  const ctx = () => fakeCtx({ config, ui: fakeUi().ui }).ctx;
  assert.equal(agentMonitorModelWanted(ctx()), true);
  assert.ok(reportsWanted(ctx()).some((w) => w.name === 'Agent Monitor' && w.model === config.agentMonitor.model));
  config.semanticModel.reports = false;
  assert.equal(agentMonitorModelWanted(ctx()), false);
});

test('the Agent Monitor report folder loads as a PBIR definition', () => {
  const parts = loadTemplateReport(/** @type {string} */ (realSources().agentMonitorReportDir));
  const paths = parts.map((p) => p.path);
  assert.ok(paths.includes('definition/report.json'));
  assert.ok(paths.some((p) => p.startsWith('definition/pages/')));
  assert.ok(paths.includes('StaticResources/SharedResources/BaseThemes/Fluent2-CY26SU03.json'), 'the base theme the report names');
  assert.ok(paths.every((p) => !p.includes('\\')));
  const def = reportDefinition(parts, 'model-am');
  assert.ok(def.parts.some((p) => p.path === 'definition.pbir'));
});

test('buildAgentMonitorModel reads only the Lakehouse, with no Sql.Database the service cannot bind', () => {
  const template = loadAgentMonitorModel(/** @type {string} */ (realSources().agentMonitorModelFile));
  assert.throws(() => verifyAgentMonitorModel(template.model), /source other than the Lakehouse|can't bind/);
  const before = JSON.stringify(template);
  const bim = buildAgentMonitorModel(template, lake);
  assert.equal(JSON.stringify(template), before);
  const all = JSON.stringify(bim);
  assert.doesNotMatch(all, /if SourceMode|DataverseUrl|OData\.Feed|AzureResourceGraph\.|Web\.Contents/);
  assert.match(query(bim, 'SqlServer'), /^"example\.datawarehouse\.fabric\.microsoft\.com"/);
  assert.match(query(bim, 'SqlDatabase'), /^"ExampleLake"/);
  assert.match(query(bim, 'SourceMode'), /^"AnalyticsHub" meta \[.*List = \{"AnalyticsHub"\}/);
  for (const name of AGENT_MONITOR_LIVE_FUNCTIONS) assert.match(query(bim, name), /=> error "Not used/, name);
  assert.match(query(bim, 'arg_agent_config'), /FnLakehouseTable\("arg_agent_config"/);
  assert.match(query(bim, 'SrcKnowledgeSource'), /#table\(/);
  const user = bim.model.tables.find((t) => t.name === 'User');
  assert.match(user.partitions[0].source.expression, /FnLakehouseTable\("copilot_org_data", \{"PersonId", "displayName"\}\)/);
  // copilot_org_data has no Entra object id: owners are keyed on the Resource Graph OwnerId.
  assert.match(user.partitions[0].source.expression, /FnLakehouseTable\("arg_agent_config", \{"AgentResourceId", "OwnerId"\}\)/);
  assert.match(user.partitions[0].source.expression, /FnLakehouseTable\("arg_agent_detail", \{"AgentResourceId", "OwnerUpn"\}\)/);
  assert.doesNotMatch(user.partitions[0].source.expression, /"id"/);
  assert.doesNotMatch(user.partitions[0].source.expression, /FnDataverse/);
});

test('the pipeline refreshes the Agent Monitor model last, after DataHub PowerBI', () => {
  const config = onConfig();
  const settings = pipelineSettings(config);
  assert.equal(settings.agentMonitorModelId, 'model-am');
  assert.match(pipelineSignature(config), /agentMonitor=model-am/);
  const acts = buildPipeline(realSources().pipeline, settings).properties.activities;
  const step = findActivity(acts, AGENT_MONITOR_REFRESH_ACTIVITY);
  assert.deepEqual(step.dependsOn, [{ activity: DATAHUB_REFRESH_ACTIVITY, dependencyConditions: ['Completed'] }]);
  assert.ok(findActivity(acts, STATUS_ACTIVITY).dependsOn.some((/** @type {any} */ d) => d.activity === AGENT_MONITOR_REFRESH_ACTIVITY));

  config.dataHub.model.bound = false;
  const alone = findActivity(buildPipeline(realSources().pipeline, pipelineSettings(config)).properties.activities, AGENT_MONITOR_REFRESH_ACTIVITY);
  assert.ok(alone.dependsOn.length >= 1);
  assert.ok(!alone.dependsOn.some((/** @type {any} */ d) => d.activity === DATAHUB_REFRESH_ACTIVITY));
});

test('offline preview writes the Agent Monitor model and its refresh', () => {
  const config = onConfig();
  delete config.agentMonitor.model.id;
  const dir = mkdtempSync(join(process.cwd(), '.agent-monitor-test-'));
  try {
    preview({ config, sources: realSources(), ui: fakeUi().ui, outDir: dir });
    const bim = JSON.parse(readFileSync(join(dir, 'agent-monitor-model.bim'), 'utf8'));
    verifyAgentMonitorModel(bim.model);
    const doc = JSON.parse(readFileSync(join(dir, 'pipeline-content.json'), 'utf8'));
    assert.ok(findActivity(doc.properties.activities, AGENT_MONITOR_REFRESH_ACTIVITY));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  config.dataSources.resourceGraph = 'skip';
  assert.throws(() => preview({ config, sources: realSources(), ui: fakeUi().ui, outDir: dir }), /needs Agent configuration and Foundry/);
  assert.ok(!existsSync(dir));
});
