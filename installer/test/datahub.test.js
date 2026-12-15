// @ts-check
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultModules } from '../src/catalog.js';
import { DATAHUB_MODEL_NAME, emptyConfig, FORMER_DATAHUB_MODEL_NAME } from '../src/config.js';
import { preview } from '../src/install.js';
import { sourceFiles } from '../packaging/payload.js';
import { dataHubModelWanted } from '../src/steps/datahub.js';
import { pipelineSettings, pipelineSignature, renameFormer } from '../src/steps/fabric.js';
import { buildDataHubModel, DATAHUB_TEMPLATE, loadTemplateModel } from '../src/transform/model.js';
import { buildPipeline, DATAHUB_REFRESH_ACTIVITY, findActivity, REFRESH_ACTIVITY } from '../src/transform/pipeline.js';
import { fakeCtx, fakeFabric, fakeUi, realSources } from './fakes.js';

const ids = { auditIngester: 'nb-audit', processor: 'nb-processor', licensedUsers: 'nb-licences', orgData: 'nb-org', refreshModel: 'nb-refresh', loadStatus: 'nb-status' };

function onConfig() {
  const config = emptyConfig();
  config.modules.m365Activity = false;
  Object.assign(config.fabric, { workspaceId: 'ws-1', lakehouseId: 'lh-1', lakehouseName: 'ExampleLake', notebooks: { ...ids } });
  Object.assign(config.semanticModel, { enabled: true, reports: true, id: 'model-main', bound: true, connectionId: 'connection-main' });
  Object.assign(config.dataHub.model, { id: 'model-datahub', bound: true });
  return config;
}

test('the DataHub PowerBI model ships, follows the reports, and is skipped with org-scoped access or on Azure', () => {
  assert.ok(sourceFiles().includes(DATAHUB_TEMPLATE));
  const config = onConfig();
  const ctx = () => fakeCtx({ config, ui: fakeUi().ui }).ctx;
  assert.equal(dataHubModelWanted(ctx()), true);
  config.semanticModel.reports = false;
  assert.equal(dataHubModelWanted(ctx()), false);
  config.semanticModel.reports = true;
  config.access = { rls: { enabled: true } };
  assert.equal(dataHubModelWanted(ctx()), false);
  assert.equal(pipelineSettings(config).dataHubModelId, undefined, 'not refreshed with org-scoped access');
  config.access = undefined;
  config.target = 'azure';
  assert.equal(dataHubModelWanted(ctx()), false);
});

test('offline preview writes the DataHub PowerBI model and its refresh', () => {
  const config = onConfig();
  delete config.dataHub.model.id;
  const dir = mkdtempSync(join(process.cwd(), '.datahub-test-'));
  try {
    preview({ config, sources: realSources(), ui: fakeUi().ui, outDir: dir });
    assert.ok(existsSync(join(dir, 'datahub-model.bim')));
    const doc = JSON.parse(readFileSync(join(dir, 'pipeline-content.json'), 'utf8'));
    assert.ok(findActivity(doc.properties.activities, DATAHUB_REFRESH_ACTIVITY));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDataHubModel points the model at the install and sets its switches and currency', () => {
  const template = loadTemplateModel(/** @type {string} */ (realSources().dataHubModelFile));
  const before = JSON.stringify(template);
  const bim = buildDataHubModel(template, { server: 'example.datawarehouse.fabric.microsoft.com', database: 'ExampleLake', modules: { ...defaultModules(), productFeedback: false }, currency: 'EUR' });
  assert.equal(JSON.stringify(template), before);
  const text = (/** @type {string} */ name) => [/** @type {any} */ (bim.model.expressions ?? []).find((/** @type {any} */ e) => e.name === name)?.expression].flat().join('\n');
  assert.match(text('Fabric SQL Endpoint'), /^"example\.datawarehouse\.fabric\.microsoft\.com"/);
  assert.match(text('Lakehouse Name'), /^"ExampleLake"/);
  if (bim.model.expressions?.some((e) => e.name === 'Enable_ProductFeedback')) assert.match(text('Enable_ProductFeedback'), /^"Exclude"/);
  assert.notEqual(JSON.stringify(bim), JSON.stringify(buildDataHubModel(template, { server: 'example.datawarehouse.fabric.microsoft.com', database: 'ExampleLake', modules: { ...defaultModules(), productFeedback: false } })), 'currency changes the definition');
});

test('the pipeline refreshes the DataHub PowerBI model after the ValueLens model, and only when it is deployed', () => {
  const config = onConfig();
  const settings = pipelineSettings(config);
  assert.equal(settings.dataHubModelId, 'model-datahub');
  assert.match(pipelineSignature(config), /dataHub=model-datahub/);
  const acts = buildPipeline(realSources().pipeline, settings).properties.activities;
  const step = findActivity(acts, DATAHUB_REFRESH_ACTIVITY);
  assert.ok(step);
  assert.deepEqual(step.dependsOn[0], { activity: REFRESH_ACTIVITY, dependencyConditions: ['Completed'] });

  config.dataHub.model.bound = false;
  assert.ok(!findActivity(buildPipeline(realSources().pipeline, pipelineSettings(config)).properties.activities, DATAHUB_REFRESH_ACTIVITY));
});

test('the DataHub App Model 0.7.6 deployed becomes DataHub PowerBI Model; a name the customer chose stays', async () => {
  const fabric = fakeFabric();
  const config = onConfig();
  const item = fabric.add('SemanticModel', FORMER_DATAHUB_MODEL_NAME, null);
  const m = Object.assign(config.dataHub.model, { id: item.id, name: FORMER_DATAHUB_MODEL_NAME });
  const { ctx } = fakeCtx({ config, fabric: fabric.api, ui: fakeUi().ui });
  await renameFormer(ctx, m, fabric.items, FORMER_DATAHUB_MODEL_NAME, DATAHUB_MODEL_NAME);
  assert.deepEqual(fabric.calls, ['renameItem DataHub App Model -> DataHub PowerBI Model']);
  assert.equal(m.name, 'DataHub PowerBI Model');

  item.displayName = 'Our model';
  m.name = FORMER_DATAHUB_MODEL_NAME;
  await renameFormer(ctx, m, fabric.items, FORMER_DATAHUB_MODEL_NAME, DATAHUB_MODEL_NAME);
  assert.equal(item.displayName, 'Our model');
  assert.equal(fabric.calls.length, 1);
});
