// @ts-check
/** Cowork credits from Viva Insights: the Dataflow, the questions, the pipeline step and the flags. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyDataFlags, parseCli } from '../src/cli.js';
import { emptyConfig } from '../src/config.js';
import { connectCowork, COWORK_DATAFLOW_NAME, ensureCoworkDataflow, parseGroupIds, planCowork, planCoworkGroups } from '../src/steps/consumption.js';
import { coworkDataflowOn, notebookSettings, pipelineSettings, pipelineSignature } from '../src/steps/fabric.js';
import { COWORK_DATAFLOW_TABLE, coworkDataflowDefinition, coworkMashup, coworkQueryMetadata, isVivaId } from '../src/transform/dataflow.js';
import { buildPipeline, COWORK_DATAFLOW_ACTIVITY, COWORK_WRAPPER_ACTIVITY, findActivity } from '../src/transform/pipeline.js';
import { UPLOAD_DIR } from '../src/uploads.js';
import { fakeCtx, fakeFabric, fakeUi, httpError, realSources } from './fakes.js';

const PARTITION = '11111111-2222-3333-4444-555555555555';
const QUERY = '66666666-7777-8888-9999-aaaaaaaaaaaa';
const OTHER_QUERY = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

/** @param {{ answers?: any[] }} [o] */
function setup(o = {}) {
  const fabric = fakeFabric();
  const ui = fakeUi({ answers: o.answers });
  const config = emptyConfig();
  config.modules.consumption = true;
  config.dataSources.coworkCredits = 'api';
  const made = fakeCtx({ ui: ui.ui, fabric: fabric.api, config });
  return { ...made, fabric, ui };
}

/** @param {any} def @param {string} path */
const part = (def, path) => Buffer.from(def.parts.find((/** @type {any} */ p) => p.path === path).payload, 'base64').toString('utf8');

test('A365 export ownership disables the overlapping Cowork refresh, without removing optional billing', () => {
  const { config } = setup();
  config.consumption.dataflowId = 'legacy-cowork';
  assert.equal(coworkDataflowOn(config), true);
  config.modules.a365Core = true;
  config.dataSources.a365Core = 'api';
  config.a365.dataflowId = 'a365-export';
  assert.equal(coworkDataflowOn(config), true, 'without Consumption Insights there is no duplicate export to remove');
  config.a365.queries.consumption = QUERY;
  assert.equal(coworkDataflowOn(config), false);
  assert.equal(pipelineSettings(config).coworkDataflowId, undefined);
  assert.equal(pipelineSettings(config).a365CoreDataflowId, 'a365-export');
  assert.doesNotMatch(pipelineSignature(config), /cowork=legacy-cowork/);
  assert.equal(config.modules.consumption, true);
  assert.equal(config.consumption.dataflowId, 'legacy-cowork', 'saved legacy configuration is retained');

  config.a365.dataflowId = '';
  assert.equal(coworkDataflowOn(config), false, 'a pending A365 connection must not silently restart legacy ingestion');
  config.dataSources.a365Core = 'skip';
  assert.equal(coworkDataflowOn(config), true, 'explicitly opting out restores the legacy lane');
  config.target = 'azure';
  assert.equal(coworkDataflowOn(config), false, 'Fabric Dataflows never run on the Azure host');
});

test('A365-owned credits do not create or sign in a duplicate Cowork Dataflow', async () => {
  const { config, ctx, ui } = setup();
  config.modules.a365Core = true;
  config.dataSources.a365Core = 'api';
  config.a365.queries.consumption = QUERY;
  ctx.api.fabric.listItems = async () => { throw new Error('Legacy Dataflow must not be accessed'); };
  await ensureCoworkDataflow(ctx);
  assert.equal(await connectCowork(ctx), 'off');
  assert.equal(config.dataSources.coworkCredits, 'api', 'legacy choice is retained, not converted to CSV');
  assert.equal(config.consumption.dataflowId, undefined);
  assert.deepEqual(ui.asked, []);
});

test('dataflow: reads the Viva query into a text staging table in the Lakehouse', () => {
  const mashup = coworkMashup({ partitionId: ` ${PARTITION} `, queryId: QUERY, workspaceId: 'ws-1', lakehouseId: 'lh-1' });
  assert.match(mashup, new RegExp(`VivaInsights\\.Data\\("${PARTITION}", "", "${QUERY}"`));
  assert.match(mashup, /workspaceId = "ws-1"/);
  assert.match(mashup, /lakehouseId = "lh-1"/);
  assert.match(mashup, new RegExp(`Id = "${COWORK_DATAFLOW_TABLE}", ItemKind = "Table"`));
  assert.match(mashup, /type text/);
  assert.throws(() => coworkMashup({ partitionId: 'nope', queryId: QUERY, workspaceId: 'ws-1', lakehouseId: 'lh-1' }), /partition id should be a GUID/);

  const meta = coworkQueryMetadata('Cowork');
  assert.equal(meta.name, 'Cowork');
  for (const q of Object.values(meta.queriesMetadata)) assert.equal(q.loadEnabled, false, 'no staging');

  const def = coworkDataflowDefinition('Cowork', { partitionId: PARTITION, queryId: QUERY, workspaceId: 'ws-1', lakehouseId: 'lh-1' });
  assert.deepEqual(def.parts.map((p) => p.path), ['queryMetadata.json', 'mashup.pq', '.platform']);
  assert.match(part(def, 'mashup.pq'), /VivaInsights\.Data/);
  assert.equal(JSON.parse(part(def, '.platform')).metadata.type, 'Dataflow');
  const again = coworkDataflowDefinition('Cowork', { partitionId: PARTITION, queryId: QUERY, workspaceId: 'ws-1', lakehouseId: 'lh-1' });
  assert.deepEqual(again, def, 'the same query gives the same definition');

  assert.equal(isVivaId(PARTITION.toUpperCase()), true);
  assert.equal(isVivaId('1234'), false);
  assert.equal(isVivaId(undefined), false);
});

test('planCowork: asks for the partition and query; a blank partition falls back to the CSV export', async () => {
  const t = setup({ answers: ['now', PARTITION, QUERY] });
  await planCowork(t.ctx);
  assert.equal(t.config.consumption.vivaPartition, PARTITION);
  assert.equal(t.config.consumption.vivaQuery, QUERY);
  assert.equal(t.config.dataSources.coworkCredits, 'api');

  const blank = setup({ answers: ['now', ''] });
  await planCowork(blank.ctx);
  assert.equal(blank.config.dataSources.coworkCredits, 'csv');
  assert.match(blank.ui.text(), new RegExp(UPLOAD_DIR));

  const csv = setup();
  csv.config.dataSources.coworkCredits = 'csv';
  await planCowork(csv.ctx);
  assert.deepEqual(csv.ui.asked, [], 'nothing to ask when the export is uploaded');

  const typo = setup({ answers: ['now', 'not-a-guid'] });
  await assert.rejects(planCowork(typo.ctx), /looks like 00000000/);
});

test('planCowork: "not yet" sets up the rest with the CSV export, and the query can be added on a later run', async () => {
  const later = setup({ answers: ['later'] });
  await planCowork(later.ctx);
  assert.equal(later.config.dataSources.coworkCredits, 'csv');
  assert.deepEqual(later.ui.asked, ['Do you have the Viva Insights query IDs?'], 'no IDs asked for');
  assert.equal(later.config.consumption.vivaPartition, undefined);
  assert.match(later.ui.text(), new RegExp(UPLOAD_DIR));
  assert.match(later.ui.text(), /run the installer again and set Copilot Cowork credits to Connected \(Dataflow\)/);
  assert.match(later.ui.text(), /Viva Insights analyst/);

  later.config.dataSources.coworkCredits = 'api';
  const again = fakeUi({ answers: ['now', PARTITION, QUERY] });
  await planCowork({ ...later.ctx, ui: again.ui });
  assert.equal(later.config.dataSources.coworkCredits, 'api');
  assert.equal(later.config.consumption.vivaQuery, QUERY);
});

test('planCowork: the partition ID starts as the tenant ID', async () => {
  const t = setup();
  t.config.tenantId = PARTITION;
  t.config.consumption.vivaQuery = QUERY;
  await planCowork(t.ctx);
  assert.equal(t.config.consumption.vivaPartition, PARTITION);
  assert.equal(t.config.dataSources.coworkCredits, 'api');

  const notGuid = setup({ answers: ['now', ''] });
  notGuid.config.tenantId = 'contoso.onmicrosoft.com';
  await planCowork(notGuid.ctx);
  assert.equal(notGuid.config.dataSources.coworkCredits, 'csv', 'no GUID to start from, so blank takes the export');
});

test('ensureCoworkDataflow: created once, left alone on re-run, redefined when the query changes, recreated when deleted', async () => {
  const t = setup();
  Object.assign(t.config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  await ensureCoworkDataflow(t.ctx);
  assert.deepEqual(t.fabric.calls, [`createDataflow ${COWORK_DATAFLOW_NAME}`, `updateDataflow ${COWORK_DATAFLOW_NAME}`]);
  assert.ok(t.config.consumption.dataflowId);
  assert.equal(t.config.consumption.dataflowName, COWORK_DATAFLOW_NAME);
  assert.ok(coworkDataflowOn(t.config));
  assert.doesNotMatch(t.ui.text(), /Configure connection/, 'the sign-in steps come from connectCowork');

  t.fabric.calls.length = 0;
  await ensureCoworkDataflow(t.ctx);
  assert.deepEqual(t.fabric.calls, [], 'a re-run keeps the sign-ins the user added');

  t.config.consumption.vivaQuery = OTHER_QUERY;
  await ensureCoworkDataflow(t.ctx);
  assert.deepEqual(t.fabric.calls, [`updateDataflow ${COWORK_DATAFLOW_NAME}`]);
  const content = t.fabric.items.find((i) => i.type === 'Dataflow')?.content;
  assert.match(part(content, 'mashup.pq'), new RegExp(OTHER_QUERY));

  t.fabric.items.splice(t.fabric.items.findIndex((i) => i.type === 'Dataflow'), 1);
  t.fabric.calls.length = 0;
  await ensureCoworkDataflow(t.ctx);
  assert.deepEqual(t.fabric.calls, [`createDataflow ${COWORK_DATAFLOW_NAME}`, `updateDataflow ${COWORK_DATAFLOW_NAME}`]);
  assert.match(t.ui.text(), /was deleted\. Creating it again/);

  const theirs = setup();
  Object.assign(theirs.config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  theirs.fabric.add('Dataflow', COWORK_DATAFLOW_NAME, 'theirs');
  await ensureCoworkDataflow(theirs.ctx);
  assert.equal(theirs.config.consumption.dataflowName, `${COWORK_DATAFLOW_NAME}_2`);
  assert.equal(theirs.fabric.items.find((i) => i.content === 'theirs')?.displayName, COWORK_DATAFLOW_NAME, 'one not ours is left alone');
});

test('ensureCoworkDataflow: without IDs, or when it cannot be made, Cowork credits come from the export', async () => {
  const none = setup();
  await ensureCoworkDataflow(none.ctx);
  assert.equal(none.config.dataSources.coworkCredits, 'csv');
  assert.deepEqual(none.fabric.calls, []);
  assert.match(none.ui.text(), /needs the Viva Insights partition and query IDs/);

  const denied = setup();
  Object.assign(denied.config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  denied.fabric.failures.createDataflow = [httpError(403, 'Dataflows are turned off')];
  await ensureCoworkDataflow(denied.ctx);
  assert.equal(denied.config.dataSources.coworkCredits, 'csv');
  assert.match(denied.ui.text(), /Couldn't set up the Cowork credits Dataflow/);
  assert.equal(coworkDataflowOn(denied.config), false);

  const later = setup();
  Object.assign(later.config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  await ensureCoworkDataflow(later.ctx);
  later.config.consumption.vivaQuery = OTHER_QUERY;
  later.fabric.failures.updateDataflow = [httpError(500, 'Busy')];
  await ensureCoworkDataflow(later.ctx);
  assert.equal(later.config.dataSources.coworkCredits, 'api', 'a working Dataflow is kept');
  assert.match(later.ui.text(), /still reads the last query it was given/);

  const skipped = setup();
  skipped.config.dataSources.coworkCredits = 'skip';
  await ensureCoworkDataflow(skipped.ctx);
  assert.deepEqual(skipped.fabric.calls, []);
});

test('pipeline: the Dataflow is refreshed between the Studio and Viva loads, only when there is one', () => {
  const ids = { auditIngester: 'a', licensedUsers: 'b', processor: 'c', orgData: 'd', refreshModel: 'e', studioConsumption: 'f', vivaConsumption: 'g' };
  const modules = { orgData: true, m365Activity: false, agent365: false, productFeedback: false, consumption: true, agentEvaluator: false };
  const doc = buildPipeline(realSources().pipeline, { workspaceId: 'ws-1', notebookIds: ids, modules, coworkDataflowId: 'df-1' });
  const step = findActivity(doc.properties.activities, COWORK_DATAFLOW_ACTIVITY);
  assert.equal(step.type, 'RefreshDataflow');
  assert.deepEqual(step.typeProperties, { workspaceId: 'ws-1', dataflowId: 'df-1', notifyOption: 'NoNotification', dataflowType: 'DataflowFabric' });
  assert.equal(step.policy.retry, 0);
  assert.deepEqual(step.dependsOn, []);
  const wrapper = doc.properties.activities.find((/** @type {any} */ a) => a.name === COWORK_WRAPPER_ACTIVITY);
  assert.equal(wrapper.type, 'IfCondition');
  assert.deepEqual(wrapper.typeProperties.ifTrueActivities.map((/** @type {any} */ a) => a.name), [COWORK_DATAFLOW_ACTIVITY]);
  assert.deepEqual(wrapper.dependsOn, [{ activity: 'Run_Consumption_Studio', dependencyConditions: ['Completed'] }]);
  assert.deepEqual(findActivity(doc.properties.activities, 'Run_Consumption_Viva').dependsOn, [{ activity: COWORK_WRAPPER_ACTIVITY, dependencyConditions: ['Completed'] }]);

  const without = buildPipeline(realSources().pipeline, { workspaceId: 'ws-1', notebookIds: ids, modules });
  assert.ok(!without.properties.activities.some((/** @type {any} */ a) => a.name === COWORK_DATAFLOW_ACTIVITY));
});

test('flags: --studio-flow, --flow-environment and the Viva IDs go with install and fill the record', () => {
  const args = parseCli(['--data', 'studioCredits=csv', '--studio-flow', '--flow-environment', 'https://contoso.crm.dynamics.com/', '--viva-partition', PARTITION, '--viva-query', ` ${QUERY} `]);
  assert.equal(args.studioFlow, true);
  assert.equal(args.flowEnvironment, 'https://contoso.crm.dynamics.com');
  assert.equal(args.vivaQuery, QUERY);
  assert.throws(() => parseCli(['--viva-query', 'abc']), /--viva-query should be a GUID/);
  assert.throws(() => parseCli(['--flow-environment', 'not a url']), /--flow-environment should be the environment URL/);
  assert.throws(() => parseCli(['run', '--studio-flow']), /--studio-flow go with install/);
  assert.throws(() => parseCli(['--ui', '--viva-partition', PARTITION]), /Data sources page/);

  const config = emptyConfig();
  applyDataFlags(config, args);
  assert.equal(config.dataSources.studioCredits, 'api', '--studio-flow is kept as another way to say studioCredits=api');
  assert.equal(config.uploads.flowIdentity, undefined);
  assert.deepEqual(config.uploads.flowEnvironment, { url: 'https://contoso.crm.dynamics.com' });
  assert.equal(config.consumption.vivaPartition, PARTITION);
  assert.equal(config.consumption.vivaQuery, QUERY);

  config.uploads.flowEnvironment = { url: 'https://contoso.crm.dynamics.com', id: 'env-1' };
  applyDataFlags(config, { dataSources: {}, flowEnvironment: 'https://contoso.crm.dynamics.com' });
  assert.equal(config.uploads.flowEnvironment.id, 'env-1', 'the same environment keeps what was found for it');
});

const GROUP_A = '0a0a0a0a-1111-2222-3333-444444444444';
const GROUP_B = '0b0b0b0b-1111-2222-3333-444444444444';

test('Cowork groups: --cowork-groups fills the record; none clears it; other text is refused', () => {
  const args = parseCli(['--data', 'copilotCost=api', '--cowork-groups', ` ${GROUP_A.toUpperCase()}, ${GROUP_B},${GROUP_A} `]);
  assert.deepEqual(args.coworkGroupIds, [GROUP_A, GROUP_B], 'trimmed, lower-cased and de-duplicated');
  assert.throws(() => parseCli(['--cowork-groups', `${GROUP_A},sales`]), /--cowork-groups: sales is not a group ID/);
  assert.throws(() => parseCli(['run', '--cowork-groups', GROUP_A]), /--cowork-groups go with install/);
  const config = emptyConfig();
  applyDataFlags(config, args);
  assert.deepEqual(config.consumption.coworkGroupIds, [GROUP_A, GROUP_B]);
  applyDataFlags(config, { dataSources: {} });
  assert.deepEqual(config.consumption.coworkGroupIds, [GROUP_A, GROUP_B], 'no flag keeps them');
  applyDataFlags(config, parseCli(['--cowork-groups', 'none']));
  assert.equal(config.consumption.coworkGroupIds, undefined);
  assert.deepEqual(parseGroupIds(''), { ids: [] });
});

test('Cowork groups: asked only with Cost Management; the answer reaches the notebook', async () => {
  const off = setup({ answers: [GROUP_A] });
  await planCoworkGroups(off.ctx);
  assert.deepEqual(off.ui.asked, [], 'Cost Management is off');

  const t = setup({ answers: [`${GROUP_A}, ${GROUP_B}`] });
  t.config.dataSources.copilotCost = 'api';
  await planCoworkGroups(t.ctx);
  assert.deepEqual(t.config.consumption.coworkGroupIds, [GROUP_A, GROUP_B]);
  const nb = { key: 'studioConsumption', file: 'Ingest_Studio.ipynb', parameters: [] };
  const values = (/** @type {any} */ c) => notebookSettings(c, /** @type {any} */ (nb)).values;
  assert.equal(values(t.ctx)?.COWORK_GROUP_IDS, `${GROUP_A},${GROUP_B}`);

  const keep = setup();
  keep.config.dataSources.copilotCost = 'api';
  keep.config.consumption.coworkGroupIds = [GROUP_A];
  await planCoworkGroups(keep.ctx);
  assert.deepEqual(keep.config.consumption.coworkGroupIds, [GROUP_A], 'the saved groups are the default');
  assert.match(keep.ui.text(), /Type none to clear them/);

  const clear = setup({ answers: ['none'] });
  clear.config.dataSources.copilotCost = 'api';
  clear.config.consumption.coworkGroupIds = [GROUP_A];
  await planCoworkGroups(clear.ctx);
  assert.equal(clear.config.consumption.coworkGroupIds, undefined);
  assert.equal(values(clear.ctx)?.COWORK_GROUP_IDS, '');

  const bad = setup({ answers: ['sales'] });
  bad.config.dataSources.copilotCost = 'api';
  await assert.rejects(planCoworkGroups(bad.ctx), /is not a group ID/);
});

const VIVA_CONN = { connectionId: 'c-viva', kind: 'VivaInsights' };
const LAKEHOUSE_CONN = { connectionId: 'c-lh', kind: 'Lakehouse' };

test('connectCowork: off unless Cowork credits come from the Dataflow', async () => {
  const csv = setup();
  csv.config.dataSources.coworkCredits = 'csv';
  assert.equal(await connectCowork(csv.ctx), 'off');
  assert.deepEqual(csv.fabric.calls, []);

  const noIds = setup();
  assert.equal(await connectCowork(noIds.ctx), 'off', 'no IDs falls back to the export');
  assert.equal(noIds.config.dataSources.coworkCredits, 'csv');
});

test('connectCowork: a Dataflow already signed in carries straight on', async () => {
  const t = setup();
  Object.assign(t.config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  t.fabric.dataflowConnections.push([VIVA_CONN, LAKEHOUSE_CONN]);
  assert.equal(await connectCowork(t.ctx), 'bound');
  assert.match(t.ui.text(), /✓ AnalyticsHub_Cowork_Credits is signed in to Viva Insights and the Lakehouse/);
  assert.deepEqual(t.ui.asked, []);
});

test('connectCowork: before the rest is deployed, it gives the sign-in steps and waits until the Dataflow is signed in', async () => {
  const t = setup({ answers: ['check', 'check'] });
  Object.assign(t.config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  t.fabric.dataflowConnections.push([], [], [VIVA_CONN, LAKEHOUSE_CONN]);
  assert.equal(await connectCowork(t.ctx), 'bound');
  const text = t.ui.text();
  assert.match(text, /Sign AnalyticsHub_Cowork_Credits in to Viva Insights now/);
  assert.match(text, /1\. Open AnalyticsHub_Cowork_Credits in [^\n]*: https:\/\/app\.fabric\.microsoft\.com\/groups\/ws-1\/dataflows-gen2\/\S+\.\n[\s\S]*2\. It shows "Configure connection" twice[^\n]*Viva Insights source[^\n]*Lakehouse destination \(ValueLens\)[\s\S]*3\. On each one, choose Configure connection, sign in, then Connect[\s\S]*4\. Choose Save, then wait until the Dataflow shows it has finished publishing/);
  assert.doesNotMatch(text, /Load Cowork now/, 'loading comes after the install');
  assert.match(text, /Insights Analyst/);
  assert.match(text, /Not signed in yet: Fabric lists no connections/);
  assert.equal(t.ui.asked.length, 2);
  assert.match(text, /✓ AnalyticsHub_Cowork_Credits is signed in/);
});

test('connectCowork: skip, or --yes, carries on and leaves Cowork for after the install', async () => {
  const skip = setup({ answers: ['skip'] });
  Object.assign(skip.config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  assert.equal(await connectCowork(skip.ctx), 'unbound');
  assert.match(skip.ui.text(), /The first load leaves Cowork credits out, and the summary shows how to finish it/);

  const fabric = fakeFabric();
  const ui = fakeUi({ yes: true });
  const config = emptyConfig();
  config.modules.consumption = true;
  config.dataSources.coworkCredits = 'api';
  Object.assign(config.consumption, { vivaPartition: PARTITION, vivaQuery: QUERY });
  const { ctx } = fakeCtx({ ui: ui.ui, fabric: fabric.api, config });
  fabric.failures.getDataflowDefinition = [httpError(500, 'busy')];
  assert.equal(await connectCowork(ctx), 'unknown');
  assert.match(ui.text(), /Couldn't tell whether AnalyticsHub_Cowork_Credits is signed in/);
  assert.match(ui.text(), /Carrying on without it/);
  assert.deepEqual(ui.asked, []);
});
