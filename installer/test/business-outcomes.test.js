// @ts-check
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  OUTCOME_PRESETS, businessOutcomesPending, defaultBusinessOutcomes, parseBusinessOutcomes,
} from '../src/business-outcomes.js';
import { emptyConfig, loadConfig, saveConfig } from '../src/config.js';
import { setupCategories, reviewSetup } from '../src/setup.js';
import { appModels, ensureFabricApp, fabricConfigFile, installerVersion } from '../src/steps/app.js';
import { checkBusinessOutcomeModel, outcomeContractQuery, OUTCOME_TABLES, planBusinessOutcomes } from '../src/steps/business-outcomes.js';
import { nextSteps } from '../src/steps/next-steps.js';
import { createWebUi } from '../src/web-ui.js';
import { fakeArm, fakeAzureGraph, fakeCtx, fakeFabric, fakePowerBi, fakeUi } from './fakes.js';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MODEL = '22222222-2222-4222-8222-222222222222';
/** @returns {import('../src/business-outcomes.js').BusinessOutcomesConfig} */
const measurement = () => ({
  ...defaultBusinessOutcomes(), enabled: true, preset: 'it-service',
  processName: 'Service intake', sourceSystem: 'Approved service export', ownerRole: 'Service process owner',
});
const connected = () => ({ ...measurement(), kpiId: 'approved-kpi', model: { workspaceId: WORKSPACE, itemId: MODEL } });
/** @param {string} tenant */
const token = (tenant) => `header.${Buffer.from(JSON.stringify({ tid: tenant })).toString('base64url')}.signature`;
/** @param {Record<string, unknown>} [overrides] */
const result = (overrides = {}) => ({ results: [{ tables: [{ rows: [{
  ...Object.fromEntries(OUTCOME_TABLES.map((table) => [`[${table}]`, null])),
  '[business_kpis]': 1, '[selected_kpi]': 1, ...overrides,
}] }] }] });

/** @param {import('node:test').TestContext} t */
function record(t) {
  const dir = mkdtempSync(join(process.cwd(), '.outcomes-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'record.json');
}

test('legacy records stay absent/off and enabled plans round-trip without a model', (t) => {
  const file = record(t);
  const config = emptyConfig();
  assert.equal(config.businessOutcomes, undefined);
  saveConfig(file, config);
  assert.equal('businessOutcomes' in loadConfig(file).config, false);
  config.businessOutcomes = measurement();
  saveConfig(file, config);
  assert.deepEqual(loadConfig(file).config.businessOutcomes, measurement());
  assert.equal(config.businessOutcomes.method, 'observed');
  assert.deepEqual(businessOutcomesPending(config.businessOutcomes), [
    'KPI definition / ID', 'contextual agent IDs', 'approved unit mapping', 'planned rollout date', 'prepared business semantic model',
  ]);
  for (const preset of OUTCOME_PRESETS) assert.equal(parseBusinessOutcomes({ ...measurement(), preset: preset.id })?.preset, preset.id);
});

test('validation rejects malformed plans, formulas, identities, dates, partial models and unsafe bounds', () => {
  const bad = [
    null, [], {}, { ...measurement(), version: 2 }, { ...measurement(), enabled: 'true' },
    { ...measurement(), preset: 'm365-only' }, { ...measurement(), processName: ' ' },
    { ...measurement(), sourceSystem: '' }, { ...measurement(), ownerRole: '' },
    { ...measurement(), kpiId: 'SUM(Table[Value])' }, { ...measurement(), kpiId: '=1+1' },
    { ...measurement(), kpiId: 'SELECT * FROM facts' }, { ...measurement(), sql: 'SELECT 1' },
    { ...measurement(), agentIds: ['someone@example.invalid'] }, { ...measurement(), agentIds: ['a', 'a'] },
    { ...measurement(), agentIds: 'agent-a' }, { ...measurement(), agentIds: Array.from({ length: 101 }, (_, i) => `agent-${i}`) },
    { ...measurement(), unitMapping: 'inferred' }, { ...measurement(), unitMapping: ['aggregate'] },
    { ...measurement(), method: ['observed'] }, { ...measurement(), method: 'roi' },
    ...['2025-02-29', '2026-04-31', '2026-2-01', '2026-12-01T00:00:00Z', ''].map((rolloutDate) => ({ ...measurement(), rolloutDate })),
    ...[0, 37, 1.5, '3', Infinity].map((baselineMonths) => ({ ...measurement(), baselineMonths })),
    ...[0, 37, 2.5].map((followupMonths) => ({ ...measurement(), followupMonths })),
    ...[0, 4, 1001, 5.1].map((minGroupSize) => ({ ...measurement(), minGroupSize })),
    { ...measurement(), model: { workspaceId: WORKSPACE } }, { ...measurement(), model: { itemId: MODEL } },
    { ...measurement(), model: { workspaceId: WORKSPACE, itemId: 'not-an-id' } },
    { ...measurement(), model: { workspaceId: WORKSPACE, itemId: MODEL, tenantId: 'other' } },
  ];
  for (const value of bad) assert.throws(() => parseBusinessOutcomes(value), /Business outcomes:/, JSON.stringify(value));
  assert.equal(parseBusinessOutcomes({ ...measurement(), rolloutDate: '2024-02-29', baselineMonths: 36, followupMonths: 1, minGroupSize: 1000 })?.rolloutDate, '2024-02-29');
  assert.equal(parseBusinessOutcomes({ ...measurement(), enabled: false, processName: '' })?.enabled, false);
});

test('invalid on-disk and programmatic plans fail rather than being silently normalized', (t) => {
  const file = record(t);
  const config = emptyConfig();
  config.businessOutcomes = measurement();
  config.businessOutcomes.minGroupSize = 4;
  assert.throws(() => saveConfig(file, config), /minGroupSize/);
  assert.equal(existsSync(file), false);
  writeFileSync(file, JSON.stringify(config));
  assert.throws(() => loadConfig(file), /minGroupSize/);
});

test('runtime config keeps the external bo workspace separate and removes stale bo when disabled', () => {
  const config = emptyConfig();
  const legacy = fabricConfigFile(config, 'install-workspace', appModels(config));
  assert.equal('businessOutcomes' in legacy, false);
  config.businessOutcomes = connected();
  const runtime = fabricConfigFile(config, 'install-workspace', appModels(config));
  assert.deepEqual(runtime.semanticModels.bo, { workspaceId: WORKSPACE, itemId: MODEL });
  assert.equal(runtime.semanticModels.vl.workspaceId, 'install-workspace');
  assert.equal('bi' in runtime.semanticModels, false);
  assert.deepEqual(runtime.businessOutcomes, config.businessOutcomes);
  assert.notEqual(runtime.businessOutcomes, config.businessOutcomes);
  config.businessOutcomes.enabled = false;
  assert.equal(appModels(config).includes('bo'), false);
  const disabled = fabricConfigFile(config, 'install-workspace', ['vl', 'bo']);
  assert.equal('bo' in disabled.semanticModels, false);
  assert.equal(disabled.businessOutcomes?.enabled, false);
  config.businessOutcomes = measurement();
  assert.equal('bo' in fabricConfigFile(config, 'install-workspace', ['vl', 'bo']).semanticModels, false);
  config.target = 'azure';
  config.businessOutcomes = connected();
  assert.equal(appModels(config).includes('bo'), false);
  assert.equal('businessOutcomes' in fabricConfigFile(config, 'install-workspace', ['vl', 'bo']), false);
});

test('off remains optional on Fabric and the category is not offered on Azure', () => {
  const config = emptyConfig();
  const category = () => setupCategories(config).find((c) => c.id === 'business-outcomes');
  assert.equal(category()?.complete, true);
  assert.match(category()?.summary ?? '', /Off/);
  config.businessOutcomes = measurement();
  assert.equal(category()?.complete, false);
  assert.match(category()?.summary ?? '', /pending/);
  config.setup = { completed: ['business-outcomes'] };
  assert.equal(category()?.complete, true, 'reviewing the category does not claim the source is ready');
  config.target = 'azure';
  assert.equal(category(), undefined);
});

test('disabled terminal setup leaves a legacy record unchanged and performs no API calls', async () => {
  const u = fakeUi();
  const { ctx, config } = fakeCtx({ ui: u.ui });
  const before = structuredClone(config);
  await planBusinessOutcomes(ctx);
  assert.deepEqual(config, before);
  assert.equal(u.asked.length, 1);
});

test('guided presets save an observed pending plan without any source connection', async () => {
  const u = fakeUi({ answers: [
    true, 'it-service', 'Service intake', 'Approved service export', 'Service process owner',
    '', '', 'not-mapped', 'observed', '', '3', '3', '5', false,
  ] });
  const { ctx, config } = fakeCtx({ ui: u.ui });
  await planBusinessOutcomes(ctx);
  assert.deepEqual(config.businessOutcomes, measurement());
  assert.match(u.text(), /not filter the rollout KPI/);
  assert.match(u.text(), /saved window and cohorts are authoritative/);
  assert.match(u.text(), /no source connection/i);
  assert.match(u.text(), /No viewer permissions are granted/);
  const handoff = nextSteps(config).find((s) => s.id === 'business-outcomes');
  assert.match(handoff?.why ?? '', /pending/);
  assert.equal(handoff?.who, 'Service process owner');
});

test('source checks verify both token tenants and only use metadata/read-query APIs', async () => {
  /** @type {string[]} */
  const calls = [];
  const { ctx } = fakeCtx({
    fabric: { getItem: async (ws, id) => { calls.push(`get ${ws} ${id}`); return { type: 'SemanticModel' }; } },
    powerBi: { executeQueries: async (ws, id, query) => {
      calls.push(`query ${ws} ${id}`);
      assert.match(query, /TOPN\(0, 'fact_kpi'\)/);
      assert.match(query, /IF\(FALSE\(\), \[Outcome Value\], BLANK\(\)\)/);
      assert.match(query, /'dim_kpi'\[kpi_id\] = "approved-kpi"/);
      return result();
    } },
  });
  ctx.getToken = async (resource) => { calls.push(`token ${resource}`); return token(ctx.user.tenantId); };
  const plan = connected();
  await checkBusinessOutcomeModel(ctx, plan);
  assert.deepEqual(calls, ['token fabric', 'token powerbi', `get ${WORKSPACE} ${MODEL}`, `query ${WORKSPACE} ${MODEL}`]);
  assert.deepEqual(plan, connected(), 'the check stores no validated flag');
  calls.length = 0;
  ctx.getToken = async () => token('different-tenant');
  await assert.rejects(checkBusinessOutcomeModel(ctx, plan), /same tenant/);
  assert.deepEqual(calls, [], 'tenant mismatch stops before reading an item');
  assert.throws(() => outcomeContractQuery('x" ) EVALUATE ROW("unsafe", 1)'), /identifier/);
});

test('contract checks reject missing tables, empty/M365-only results, invalid KPIs and embedded API errors', async () => {
  const { ctx } = fakeCtx({ fabric: { getItem: async () => ({ type: 'SemanticModel' }) }, powerBi: { executeQueries: async () => result() } });
  ctx.getToken = async () => token(ctx.user.tenantId);
  for (const response of [
    {}, { error: { code: 'Denied' } }, { results: [{ error: { code: 'QueryFailed' } }] },
    { results: [{ tables: [{ error: { code: 'Failed' } }] }] },
    result({ '[fact_kpi]': undefined }), result({ '[business_kpis]': 0 }),
    result({ '[business_kpis]': null }), result({ '[selected_kpi]': 0 }), result({ '[selected_kpi]': 2 }),
  ]) {
    ctx.api.powerBi.executeQueries = async () => response;
    await assert.rejects(checkBusinessOutcomeModel(ctx, connected()), /contract|business KPI|selected KPI/i);
  }
  ctx.api.fabric.getItem = async () => ({ type: 'Lakehouse' });
  await assert.rejects(checkBusinessOutcomeModel(ctx, connected()), /semantic model/);
});

test('the contract probe refuses sources missing measurement-unit, window or cost columns', async () => {
  const { ctx } = fakeCtx({ fabric: { getItem: async () => ({ type: 'SemanticModel' }) }, powerBi: {} });
  ctx.getToken = async () => token(ctx.user.tenantId);
  for (const [table, column] of [
    ['dim_unit', 'unit_id'], ['dim_month', 'month_start'], ['dim_month', 'period'],
    ['kpi_unit', 'unit_id'], ['kpi_unit', 'rate_before'], ['kpi_unit', 'rate_after'],
    ['fact_kpi', 'unit_id'], ['fact_cost', 'cost_kind'], ['fact_cost', 'amount_usd'],
  ]) {
    ctx.api.powerBi.executeQueries = async (_ws, _id, query) => {
      const probe = `COUNTROWS(SELECTCOLUMNS(TOPN(0, '${table}'), "value", '${table}'[${column}]))`;
      return query.includes(probe)
        ? { results: [{ error: { code: 'MissingColumn', message: `${table}.${column} does not exist` } }] }
        : result();
    };
    await assert.rejects(checkBusinessOutcomeModel(ctx, connected()), /shared business-outcomes contract/, `${table}.${column}`);
  }
});

test('a failed source read can explicitly save only the plan, without a false connected state', async () => {
  const u = fakeUi({ answers: [
    true, 'custom', 'Business process', 'Approved export', 'Process owner', '', '',
    'not-mapped', 'comparison', '', '3', '3', '5', true, WORKSPACE, MODEL, 'plan',
  ] });
  const { ctx, config } = fakeCtx({ ui: u.ui });
  await planBusinessOutcomes(ctx);
  assert.equal(config.businessOutcomes?.model, undefined);
  assert.equal(config.businessOutcomes?.method, 'comparison');
  assert.match(u.text(), /not connected/);
  assert.match(u.text(), /pending/);
});

test('cancelling the guided step does not mutate an existing measurement study', async () => {
  const u = fakeUi({ answers: [true, 'hr'] });
  u.ui.input = async () => { throw Object.assign(new Error('Cancelled'), { name: 'SettingsCancelled' }); };
  const { ctx, config } = fakeCtx({ ui: u.ui });
  config.businessOutcomes = connected();
  await assert.rejects(planBusinessOutcomes(ctx), { name: 'SettingsCancelled' });
  assert.deepEqual(config.businessOutcomes, connected());
});

test('a saved study can clear optional IDs and date back to pending through guided prompts', async () => {
  const u = fakeUi({ answers: [
    true, 'it-service', 'Service intake', 'Approved service export', 'Service process owner',
    '-', '-', 'not-mapped', 'observed', '-', '3', '3', '5', false,
  ] });
  const { ctx, config } = fakeCtx({ ui: u.ui });
  config.businessOutcomes = { ...connected(), agentIds: ['agent-context'], rolloutDate: '2026-01-01' };
  await planBusinessOutcomes(ctx);
  assert.deepEqual(config.businessOutcomes, measurement());
});

test('changed measurement settings offer a redeploy even when the alias list is unchanged', async () => {
  const u = fakeUi();
  let offered = false;
  u.ui.confirm = async (message, def) => {
    assert.match(message, /current business measurement plan/);
    assert.equal(def, true);
    offered = true;
    return false;
  };
  const { ctx, config } = fakeCtx({ ui: u.ui, fabric: { getItem: async () => ({ id: 'existing-app', displayName: 'Existing dashboard' }) } });
  config.fabricApp = { itemId: 'existing-app', name: 'Existing dashboard', installerVersion: installerVersion(), models: ['vl'] };
  config.businessOutcomes = measurement();
  await ensureFabricApp(ctx);
  assert.equal(offered, true);
});

test('browser measurement edits persist in a draft, resume, and only replace the record on approval', async (t) => {
  const fabric = fakeFabric();
  const graph = fakeAzureGraph();
  const { ctx, config } = fakeCtx({
    ui: createWebUi(), fabric: fabric.api, arm: fakeArm().api, powerBi: fakePowerBi().api,
    graph: { ...graph.api, myDirectoryRoles: async () => [], usersCanRegisterApps: async () => true },
  });
  ctx.file = record(t);
  ctx.save = () => saveConfig(ctx.file, config);
  config.fabric.capacityId = 'cap-f';
  config.firstRun = { status: 'Completed' };
  config.semanticModel.enabled = false;
  ctx.save();
  const original = readFileSync(ctx.file, 'utf8');
  let visits = 0;
  /** @param {import('../src/web-ui.js').WebUi} web @param {(e: import('../src/web-ui.js').UiEvent) => unknown} answer */
  function respond(web, answer) {
    web.subscribe((e) => {
      if (e.type !== 'prompt') return;
      setImmediate(() => assert.equal(web.answer(e.id, answer(e)).ok, true, e.message));
    });
  }
  respond(/** @type {ReturnType<typeof createWebUi>} */ (ctx.ui), (e) => {
    if (e.kind === 'settings') return visits++ ? 'close' : 'business-outcomes';
    if (e.kind === 'confirm') return e.message.startsWith('Plan business outcome');
    if (e.message === 'Process name') return 'Service intake';
    if (e.message.startsWith('Approved business source')) return 'Approved service export';
    if (e.message.startsWith('Accountable process')) return 'Service process owner';
    if (e.message === 'Which process would you like to study?') return 0;
    return e.default;
  });
  assert.equal(await reviewSetup(ctx), false);
  assert.equal(readFileSync(ctx.file, 'utf8'), original);
  assert.deepEqual(loadConfig(`${ctx.file}.draft.json`).config.businessOutcomes, measurement());
  delete config.businessOutcomes;
  const resumed = createWebUi();
  ctx.ui = resumed;
  respond(resumed, (e) => {
    if (e.kind === 'settings') {
      assert.match(e.categories.find((c) => c.id === 'business-outcomes').summary, /pending/);
      return 'deploy';
    }
    assert.equal(e.message, 'Go ahead?');
    return true;
  });
  assert.equal(await reviewSetup(ctx), true);
  assert.deepEqual(loadConfig(ctx.file).config.businessOutcomes, measurement());
  assert.equal(existsSync(`${ctx.file}.draft.json`), false);
  assert.ok(!fabric.calls.some((c) => /create|update|delete|grant/i.test(c)), 'setup approval has not written to any source');
});
