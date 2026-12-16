// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { notebooksFor, permissionsFor } from '../src/catalog.js';
import { applyDataFlags, main, parseCli } from '../src/cli.js';
import { emptyConfig } from '../src/config.js';
import { install } from '../src/install.js';
import { startServer } from '../src/server.js';
import { checkStaged, clearStaged, inspectFile, sizeOk, stageUpload } from '../src/staging.js';
import { checkCsvFiles, ensureUploads, planDataSources, uploadCommand, uploadFiles } from '../src/steps/data-sources.js';
import { buildPipeline, UPLOAD_ROUTER_ACTIVITY } from '../src/transform/pipeline.js';
import {
  CREDIT_GROUP,
  DATA_SOURCES,
  decodeStart,
  defaultDataSources,
  describeSources,
  detectSource,
  MAX_UPLOAD_BYTES,
  modulesFromSources,
  normaliseDataSources,
  parseCsvHeader,
  parseDataFlags,
  parseModes,
  routedSources,
  routerSignaturesJson,
  routerWanted,
  skipNote,
  sourceCards,
  UPLOAD_DIR,
  UPLOAD_KINDS,
  uploadName,
} from '../src/uploads.js';
import { createWebUi } from '../src/web-ui.js';
import { describeRecord, WEB_COMMANDS } from '../src/web-session.js';
import { fakeCtx, fakeUi } from './fakes.js';

/** Header rows as each export has them (made-up values, never a real tenant's). */
const HEADERS = {
  productFeedback: 'Feedback Id,Date submitted (UTC),Feedback type,App,Feedback,Email',
  agent365: 'Agent name,Title ID,Publisher type,Availability,Created by',
  studioTenant: 'Billing plan id,Environment id,Capacity type,Prepaid consumed quantity,Usage date',
  studioAgent: 'Agent id,Agent name,Billed credit,Non billed credit,Channel',
  studioUser: 'User id,User email,Credits used,Billable credit used',
  studioAgentDaily: 'Usage date,Agent id,Agent name,Billed credit,Non billed credit,Channel,Environment id',
  studioUserDaily: 'Usage date,User id,Environment id,Agent id,Billed credit,Non billed credit,Unit',
  studioEntitlement: 'Snapshot date,Environment id,Environment allocated,Tenant prepaid consumed,Tenant PAYG consumed',
  vivaCredits: 'ServiceId,ServiceName,SpendingPolicyId,MetricDate,TotalCopilotCreditsUsed',
  vivaPolicy: 'SpendingPolicyId,Name,PlanLimit,UserLimit,IncludedServices',
  workday: 'Primary Work Email,Cost Center,Level',
};

const tmp = mkdtempSync(join(tmpdir(), 'ah-uploads-test-'));
after(() => {
  rmSync(tmp, { recursive: true, force: true });
  clearStaged();
});

/** @param {string} name @param {string} text */
function csvFile(name, text) {
  const p = join(tmp, name);
  writeFileSync(p, text);
  return p;
}

/** Every uploadable source set to Upload CSV. */
function allCsv() {
  const ds = defaultDataSources();
  for (const s of DATA_SOURCES) if (s.modes.includes('csv')) ds[s.id] = 'csv';
  return ds;
}

test('detectSource: each export is recognised by its headers', () => {
  for (const [kind, line] of Object.entries(HEADERS)) {
    const d = detectSource(parseCsvHeader(line));
    assert.ok(d.ok, `${kind}: ${!d.ok && d.reason}`);
    assert.equal(d.kind.kind, kind);
  }
  assert.equal(UPLOAD_KINDS.length, Object.keys(HEADERS).length, 'every kind has a sample here');
});

test('detectSource: no header, an unknown file, a tie and a skipped source are refused', () => {
  const none = detectSource([]);
  assert.ok(!none.ok && /no header/.test(none.reason));
  const other = detectSource(['Name', 'Colour']);
  assert.ok(!other.ok && /doesn't look like any export/.test(other.reason));
  const both = detectSource(parseCsvHeader(`${HEADERS.productFeedback},Primary Work Email`));
  assert.ok(both.ok, 'the kind matching more groups wins');
  assert.equal(both.source, 'productFeedback');
  const tie = detectSource(parseCsvHeader(`${HEADERS.vivaPolicy},ServiceId,ServiceName,MetricDate,TotalCopilotCreditsUsed`));
  assert.ok(!tie.ok && /more than one export/.test(tie.reason));
  const skipped = detectSource(parseCsvHeader(HEADERS.productFeedback), ['workday']);
  assert.ok(!skipped.ok && /Product feedback export, but that source is set to Skip/.test(skipped.reason));
});

test('parseCsvHeader: a BOM, quotes, embedded commas, semicolons and tabs', () => {
  assert.deepEqual(parseCsvHeader('\uFEFF"Feedback Id","Say ""hi"", then",X\r\n1,2,3'), ['Feedback Id', 'Say "hi", then', 'X']);
  assert.deepEqual(parseCsvHeader('a;b;c\n1;2;3'), ['a', 'b', 'c']);
  assert.deepEqual(parseCsvHeader('a\tb\n'), ['a', 'b']);
  assert.deepEqual(parseCsvHeader(''), []);
});

test('decodeStart: UTF-8 and UTF-16 saves from Excel', () => {
  const text = 'Primary Work Email,Level\n';
  assert.equal(decodeStart(new TextEncoder().encode(text)), text);
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  assert.equal(decodeStart(new Uint8Array(le)), text);
  const be = Buffer.from(text, 'utf16le').swap16();
  assert.equal(decodeStart(new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))), text);
});

test('uploadName: stamped, cleaned and kept a .csv', () => {
  const now = new Date('2026-06-01T12:34:56.789Z');
  assert.equal(uploadName('C:\\Users\\me\\Feedback export (1).csv', now), '20260601T123456Z_Feedback_export_1_.csv');
  assert.equal(uploadName('../.hidden', now), '20260601T123456Z_hidden.csv');
  assert.equal(uploadName('', now), '20260601T123456Z_upload.csv');
});

test('parseDataFlags: comma-separated or repeated; unknown sources and modes are errors', () => {
  assert.deepEqual(parseDataFlags(['productFeedback=csv,agent365=api', 'workday=CSV']), { productFeedback: 'csv', agent365: 'api', workday: 'csv' });
  assert.throws(() => parseDataFlags(['nope=csv']), /unknown source "nope"/);
  assert.deepEqual(parseDataFlags(['productFeedback=flow', 'studioCredits=FLOW']), { productFeedback: 'api', studioCredits: 'api' });
  assert.deepEqual(parseDataFlags(['studioCredits=reports']), { studioCredits: 'reports' });
  assert.deepEqual(parseDataFlags(['copilotCost=api']), { copilotCost: 'api' });
  assert.throws(() => parseDataFlags(['agent365=flow']), /agent365 can be api or csv or skip, not "flow"/);
  assert.throws(() => parseDataFlags(['productFeedback=email']), /productFeedback can be api or csv or skip or flow, not "email"/);
  assert.throws(() => parseDataFlags(['workday=api']), /workday can be csv or skip, not "api"/);
  assert.throws(() => parseDataFlags(['core=skip']), /core can be api/);
});

test('Copilot Cost Management requests application consent only when selected', () => {
  const config = emptyConfig();
  config.modules.consumption = true;
  const asks = (/** @type {string} */ p) => permissionsFor(config.modules, config.dataSources).includes(p);
  assert.ok(!asks('CopilotCostManagement.Read.All'));
  assert.ok(!asks('GroupMember.Read.All'));
  config.dataSources.copilotCost = 'api';
  assert.ok(asks('CopilotCostManagement.Read.All'));
  assert.ok(asks('GroupMember.Read.All'), 'policy groups are expanded to their members');
  config.modules.consumption = false;
  assert.ok(!asks('CopilotCostManagement.Read.All'));
  assert.ok(!asks('GroupMember.Read.All'));
});

test('normaliseDataSources: an old record is read from its modules; locked sources stay on', () => {
  const legacy = normaliseDataSources(undefined, { orgData: true, m365Activity: true, agent365: false, productFeedback: true, consumption: true, agentEvaluator: false }, {});
  assert.equal(legacy.m365Activity, 'api');
  assert.equal(legacy.agent365, 'skip');
  assert.equal(legacy.productFeedback, 'csv');
  assert.equal(legacy.studioCredits, 'csv');
  assert.equal(legacy.azureAi, 'skip', 'no subscription, so no Azure costs');
  const none = { orgData: true, m365Activity: false, agent365: false, productFeedback: false, consumption: false, agentEvaluator: false };
  assert.equal(normaliseDataSources(undefined, { ...none, consumption: true }, { azureSubscriptionId: 'sub' }).azureAi, 'api');

  const saved = normaliseDataSources({ core: 'skip', workday: 'api' }, none);
  assert.equal(saved.core, 'api');
  assert.equal(saved.workday, DATA_SOURCES.find((s) => s.id === 'workday')?.defaultMode, 'a mode the source lacks falls back to its default');
});

test('normaliseDataSources: a record with the Studio flow on reads as the api mode; exports alone stay csv', () => {
  const none = { orgData: true, m365Activity: false, agent365: false, productFeedback: false, consumption: true, agentEvaluator: false };
  assert.equal(normaliseDataSources({ studioCredits: 'csv' }, none, {}, { studioFlow: true }).studioCredits, 'api');
  assert.equal(normaliseDataSources({ studioCredits: 'csv' }, none, {}, {}).studioCredits, 'csv');
  assert.equal(normaliseDataSources({ studioCredits: 'skip' }, none, {}, { studioFlow: true }).studioCredits, 'skip');
  const card = DATA_SOURCES.find((s) => s.id === 'studioCredits');
  assert.deepEqual(card?.modes, ['reports', 'api', 'csv', 'skip'], 'the new preview API is listed first');
});

test('product feedback: the Power Automate route is its own mode; a record with the email flow on reads as it', () => {
  const none = { orgData: true, m365Activity: false, agent365: false, productFeedback: true, consumption: false, agentEvaluator: false };
  assert.equal(normaliseDataSources({ productFeedback: 'csv' }, none, {}, { feedbackFlow: true }).productFeedback, 'api');
  assert.equal(normaliseDataSources({ productFeedback: 'csv' }, none, {}, {}).productFeedback, 'csv');
  assert.equal(normaliseDataSources({ productFeedback: 'skip' }, none, {}, { feedbackFlow: true }).productFeedback, 'skip');
  const card = sourceCards(defaultDataSources()).find((c) => c.id === 'productFeedback');
  assert.deepEqual(card?.modes.map((m) => m.label), ['Power Automate (emailed export)', 'Upload CSV', 'Skip']);
  assert.deepEqual(card?.exportModes, ['api', 'csv'], 'the flow saves the same export, so its location still shows');
  assert.match(card?.modes[0].hint ?? '', /Power Automate Premium/);
});

test('credit sources: grouped under Credit consumption, next to each other, with what each needs', () => {
  const cards = sourceCards(defaultDataSources());
  const grouped = cards.filter((c) => c.group === CREDIT_GROUP).map((c) => c.id);
  assert.equal(CREDIT_GROUP, 'Credit consumption');
  assert.deepEqual(grouped, ['studioCredits', 'copilotCost', 'azureAi']);
  const at = cards.findIndex((c) => c.id === 'studioCredits');
  assert.deepEqual(cards.slice(at, at + grouped.length).map((c) => c.id), grouped, 'one run of cards, so one heading');
  assert.equal(cards.find((c) => c.id === 'core')?.group, undefined);
  const hint = (/** @type {string} */ id) => cards.find((c) => c.id === id)?.modes.find((m) => m.value === 'api')?.hint ?? '';
  assert.match(hint('studioCredits'), /Power Automate Premium/);
  assert.match(hint('copilotCost'), /CopilotCostManagement.Read.All/);
  const studio = cards.find((c) => c.id === 'studioCredits');
  const cost = cards.find((c) => c.id === 'copilotCost');
  assert.equal(studio?.mode, 'skip');
  assert.equal(cost?.mode, 'skip');
  assert.equal(studio?.optInMode, 'reports');
  assert.equal(cost?.optInMode, 'api');
  assert.match(studio?.modes[0].label ?? '', /New API.*preview/);
  assert.match(studio?.modes[0].hint ?? '', /Power Automate Premium.*administrator/);
  assert.match(cost?.modes[0].label ?? '', /New API.*beta/);
  assert.match(cost?.modes[0].hint ?? '', /GroupMember.Read.All.*Cowork population.*estimated/);
});

test('Fabric data sources prompt keeps preview choices off until selected and preserves saved choices', async () => {
  for (const saved of [
    { studioCredits: 'skip', copilotCost: 'skip', coworkCredits: 'skip' },
    { studioCredits: 'api', copilotCost: 'skip', coworkCredits: 'csv' },
    { studioCredits: 'reports', copilotCost: 'api', coworkCredits: 'api' },
  ]) {
    const u = fakeUi();
    const { ctx, config } = fakeCtx({ ui: u.ui });
    Object.assign(config.dataSources, saved);
    /** @type {import('../src/uploads.js').SourceCard[]} */
    const presented = [];
    const sources = u.ui.sources;
    u.ui.sources = async (message, cards, options) => {
      presented.push(...cards);
      return sources(message, cards, options);
    };
    await planDataSources(ctx);
    const studio = presented.find((card) => card.id === 'studioCredits');
    const cost = presented.find((card) => card.id === 'copilotCost');
    assert.ok(studio);
    assert.ok(cost);
    assert.equal(studio.modes[0].value, 'reports');
    assert.equal(cost.modes[0].value, 'api');
    assert.equal(studio.mode, saved.studioCredits);
    assert.equal(cost.mode, saved.copilotCost);
    assert.deepEqual(
      [config.dataSources.studioCredits, config.dataSources.copilotCost, config.dataSources.coworkCredits],
      [saved.studioCredits, saved.copilotCost, saved.coworkCredits],
    );
  }
});

test('Cowork credits from Viva are retired: hidden for new installs, kept for one that has them on', async () => {
  assert.equal(sourceCards(defaultDataSources()).some((c) => c.id === 'coworkCredits'), false);
  assert.ok(!describeSources(defaultDataSources()).some((l) => /Cowork credits/.test(l)));
  for (const mode of /** @type {const} */ (['api', 'csv'])) {
    const card = sourceCards({ ...defaultDataSources(), coworkCredits: mode }).find((c) => c.id === 'coworkCredits');
    assert.equal(card?.mode, mode);
    assert.ok(card?.modes.some((m) => m.value === 'skip'), 'it can still be turned off');
  }
  const { ctx, config } = fakeCtx({ ui: fakeUi().ui });
  config.dataSources.copilotCost = 'api';
  await planDataSources(ctx);
  assert.equal(config.dataSources.coworkCredits, 'skip', 'a hidden source keeps its mode');
  assert.equal(config.dataSources.copilotCost, 'api');
});

test('modulesFromSources, routedSources and routerWanted', () => {
  const ds = defaultDataSources();
  assert.equal(routerWanted(ds), false, 'nothing arrives as a CSV by default');
  assert.deepEqual(modulesFromSources(ds), { orgData: true, m365Activity: true, agent365: false, productFeedback: false, consumption: false, agentEvaluator: false, m365Usage: false, a365Core: false, defender: false, agentMonitor: false });
  ds.productFeedback = 'csv';
  ds.agent365 = 'api';
  assert.deepEqual(routedSources(ds), ['productFeedback', 'agent365'], 'Agent 365 on the API still takes its export');
  assert.equal(routerWanted(ds), true);
  ds.azureAi = 'api';
  assert.equal(modulesFromSources(ds).consumption, true);
  assert.deepEqual(JSON.parse(routerSignaturesJson(ds)).map((/** @type {any} */ k) => k.kind), ['productFeedback', 'agent365']);
  assert.equal(JSON.parse(routerSignaturesJson()).length, UPLOAD_KINDS.length);
});

test('sourceCards and parseModes: locked sources fixed, modes checked', () => {
  const ds = defaultDataSources();
  const cards = sourceCards(ds);
  assert.equal(cards.length, DATA_SOURCES.filter((s) => !s.retired).length);
  const fb = cards.find((card) => card.id === 'productFeedback');
  assert.ok(fb?.uploadable && fb.export && /Health > Product feedback/.test(fb.export.where));
  assert.equal(cards.find((card) => card.id === 'core')?.locked, true);
  assert.equal(cards.find((card) => card.id === 'm365Activity')?.uploadable, false);

  const ok = parseModes({ productFeedback: 'csv', core: 'api' }, ds);
  assert.ok('modes' in ok && ok.modes.productFeedback === 'csv');
  assert.match(String(/** @type {any} */ (parseModes({ core: 'skip' }, ds)).error), /can't be changed/);
  assert.match(String(/** @type {any} */ (parseModes({ workday: 'api' }, ds)).error), /Upload CSV or Skip/);
  assert.ok('modes' in parseModes({ productFeedback: 'api' }, ds), 'the emailed export flow is a mode of its own');
  assert.match(String(/** @type {any} */ (parseModes(null, ds)).error), /Choose how/);
});

test('staging: a file on disk or from the page is recognised against the chosen sources', () => {
  const modes = allCsv();
  const good = inspectFile(csvFile('feedback.csv', `${HEADERS.productFeedback}\n1,2,3,4,5,6\n`), modes);
  assert.ok(good.ok && good.file.source === 'productFeedback' && good.file.kind === 'productFeedback');
  assert.ok(inspectFile(`"${join(tmp, 'feedback.csv')}"`, modes).ok, 'quotes from a pasted path are dropped');
  assert.match(String(/** @type {any} */ (inspectFile(join(tmp, 'missing.csv'), modes)).error), /no file/);
  assert.match(String(/** @type {any} */ (inspectFile(tmp, modes)).error), /is a folder/);
  assert.match(String(/** @type {any} */ (inspectFile(csvFile('x.txt', HEADERS.workday), modes)).error), /isn't a .csv/);
  assert.match(String(/** @type {any} */ (inspectFile(csvFile('empty.csv', ''), modes)).error), /empty/);
  const skip = defaultDataSources();
  assert.match(String(/** @type {any} */ (inspectFile(join(tmp, 'feedback.csv'), skip)).error), /set to Skip/);
  assert.throws(() => checkCsvFiles([join(tmp, 'feedback.csv')], skip), /^Error: --csv: feedback.csv: /);

  assert.equal(sizeOk(1), true);
  assert.match(String(sizeOk(MAX_UPLOAD_BYTES + 1)), /OneLake File Explorer/);

  const staged = stageUpload('..\\dir\\Agents.csv', new TextEncoder().encode(`${HEADERS.agent365}\nA,1,x,y,z\n`));
  assert.equal(staged.name, 'Agents.csv');
  assert.equal(staged.source, 'agent365');
  const back = checkStaged(staged.token, modes);
  assert.ok(back.ok && back.file.token === staged.token);
  assert.equal(readFileSync(back.file.path, 'utf8').split('\n')[0], HEADERS.agent365);
  assert.match(String(/** @type {any} */ (checkStaged('nope', modes)).error), /no longer here/);
  const odd = stageUpload('odd.csv', new TextEncoder().encode('Name,Colour\n'));
  assert.match(String(odd.error), /doesn't look like any export/);
});

/** A Lakehouse whose files are kept in memory. */
function fakeOneLake(fail = /** @type {RegExp | undefined} */ (undefined)) {
  /** @type {Map<string, Uint8Array>} */
  const files = new Map();
  /** @type {string[]} */
  const dirs = [];
  return {
    files,
    dirs,
    async createDirectory(/** @type {string} */ _ws, /** @type {string} */ _lh, /** @type {string} */ path) {
      dirs.push(path);
      return true;
    },
    async writeFile(/** @type {string} */ _ws, /** @type {string} */ _lh, /** @type {string} */ path, /** @type {Uint8Array} */ data) {
      if (fail?.test(path)) throw new Error('403 Forbidden');
      files.set(path, data);
    },
  };
}

test('uploadFiles: each export goes to the drop folder; one that fails is reported and the rest still go', async () => {
  const oneLake = fakeOneLake(/broken/);
  const { ui, text } = fakeUi();
  const { ctx } = fakeCtx({ ui, oneLake });
  const modes = allCsv();
  const files = checkCsvFiles([csvFile('broken.csv', HEADERS.workday), csvFile('feedback.csv', HEADERS.productFeedback)], modes);
  assert.equal(await uploadFiles(ctx, files), 1);
  assert.deepEqual([...oneLake.files.keys()], [`${UPLOAD_DIR}/20260601T120000Z_feedback.csv`]);
  assert.match(text(), /Couldn't upload broken.csv: 403 Forbidden/);
  assert.match(text(), /Uploaded feedback.csv \(Product feedback\)/);
});

test('planDataSources sets the modules and keeps the exports; ensureUploads makes the folders and uploads them', async () => {
  const oneLake = fakeOneLake();
  const modes = { ...defaultDataSources(), productFeedback: 'csv', agentEvaluator: 'api' };
  const { ui, asked } = fakeUi({ answers: [{ modes, files: [] }] });
  const { ctx, config } = fakeCtx({ ui, oneLake });
  ctx.csvFiles = [csvFile('fb.csv', HEADERS.productFeedback)];
  await planDataSources(ctx);
  assert.equal(config.dataSources.productFeedback, 'csv');
  assert.equal(config.modules.productFeedback, true);
  assert.equal(config.modules.agentEvaluator, true);
  assert.equal(config.modules.agent365, false);
  assert.ok(!asked.some((q) => /Power Automate/.test(q)), 'no follow-up about the email flow: it is its own mode');
  assert.equal(ctx.pendingUploads?.length, 1);

  assert.equal(await ensureUploads(ctx), true);
  assert.ok(oneLake.dirs.includes(UPLOAD_DIR));
  assert.equal(oneLake.files.size, 1);
  assert.deepEqual(ctx.pendingUploads, []);
});

test('ensureUploads: an export that fails is a failure that says how to put it there; the rest still go', async () => {
  const oneLake = fakeOneLake(/broken/);
  const { ui, text } = fakeUi();
  const { ctx } = fakeCtx({ ui, oneLake });
  ctx.pendingUploads = checkCsvFiles([csvFile('broken.csv', HEADERS.workday), csvFile('feedback.csv', HEADERS.productFeedback)], allCsv());
  assert.equal(await ensureUploads(ctx), false);
  assert.deepEqual([...oneLake.files.keys()], [`${UPLOAD_DIR}/20260601T120000Z_feedback.csv`]);
  assert.match(text(), /✗ Couldn't upload broken.csv: 403 Forbidden/);
  assert.match(text(), /Put it in .+ > .+ yourself, or run ".*upload <file>" again\./);
  assert.deepEqual(ctx.pendingUploads, []);

  // Nothing picked is nothing failed.
  const none = fakeCtx({ ui: fakeUi().ui, oneLake: fakeOneLake() });
  assert.equal(await ensureUploads(none.ctx), true);
});

test('planDataSources: with every source skipped there is no router; an export for a skipped source is an error', async () => {
  const { ui } = fakeUi();
  const { ctx, config } = fakeCtx({ ui });
  await planDataSources(ctx);
  assert.equal(routerWanted(config.dataSources), false);

  const { ctx: ctx2 } = fakeCtx({ ui: fakeUi().ui });
  ctx2.csvFiles = [csvFile('wd.csv', HEADERS.workday)];
  await assert.rejects(planDataSources(ctx2), /--csv: wd.csv: .*set to Skip/);
});

test('uploadCommand: needs an install that loads exports; uploads, then runs when asked', async () => {
  const oneLake = fakeOneLake();
  const { ui } = fakeUi();
  const { ctx, config } = fakeCtx({ ui, oneLake });
  const runs = [];
  const runNow = async (/** @type {any} */ _c, /** @type {{ wait: boolean }} */ o) => {
    runs.push(o);
    return { ok: true };
  };
  await assert.rejects(uploadCommand(ctx, { files: [] }, runNow), /doesn't load exports/);
  config.dataSources.workday = 'csv';
  config.fabric.notebooks.uploadRouter = 'nb-router';
  await assert.rejects(uploadCommand(ctx, { files: [csvFile('fb2.csv', HEADERS.productFeedback)] }, runNow), /^Error: upload: fb2.csv: .*set to Skip/);
  assert.equal(await uploadCommand(ctx, { files: [csvFile('wd2.csv', HEADERS.workday)], run: true }, runNow), true);
  assert.equal(oneLake.files.size, 1);
  assert.deepEqual(runs, [{ wait: true }]);

  const bare = fakeCtx();
  bare.config.fabric.workspaceId = undefined;
  await assert.rejects(uploadCommand(bare.ctx, { files: [] }, runNow), /Nothing is installed/);

  // On Azure, exports go in the landing folders by hand: say where, not "Nothing is installed".
  bare.config.target = 'azure';
  bare.config.azure = /** @type {any} */ ({ outputs: { storageAccountName: 'stah' } });
  await assert.rejects(uploadCommand(bare.ctx, { files: [] }, runNow), /^Error: The upload command is for the Fabric target only.*stah > landing\/studio.*stah > landing\/viva/);
  bare.config.azure = /** @type {any} */ ({ drop: { siteId: 's1', folderUrl: 'https://contoso.sharepoint.com/sites/ah/Shared Documents/AnalyticsHub/' } });
  await assert.rejects(uploadCommand(bare.ctx, { files: [] }, runNow), /AnalyticsHub\/studio and Cowork credit exports in https:\/\/contoso\.sharepoint\.com\/.*AnalyticsHub\/viva;/);
});

test('cli: upload takes files; --run, --data and --csv go where they belong', () => {
  const up = parseCli(['upload', 'a.csv', 'b.csv', '--run']);
  assert.deepEqual([up.command, up.files, up.run], ['upload', ['a.csv', 'b.csv'], true]);
  const install = parseCli(['--data', 'productFeedback=csv', '--csv', 'fb.csv', '--feedback-flow']);
  assert.deepEqual([install.dataSources, install.csvFiles, install.feedbackFlow], [{ productFeedback: 'csv' }, ['fb.csv'], true]);
  assert.throws(() => parseCli(['run', '--run']), /--run goes with upload/);
  assert.throws(() => parseCli(['upload', '--csv', 'x.csv']), /go with install/);
  assert.throws(() => parseCli(['--ui', '--data', 'workday=csv']), /Data sources page/);
  assert.throws(() => parseCli(['status', 'extra']), /Unexpected argument/);

  const config = emptyConfig();
  applyDataFlags(config, { dataSources: { productFeedback: 'csv', agent365: 'csv' }, feedbackFlow: true });
  assert.equal(config.dataSources.productFeedback, 'api', '--feedback-flow with csv, as the old docs had it, is the flow mode');
  assert.equal(config.modules.agent365, true);
  assert.equal(config.modules.productFeedback, true);
  assert.equal(/** @type {any} */ (config.uploads).feedbackFlow, undefined);
  const skipped = emptyConfig();
  applyDataFlags(skipped, { dataSources: { productFeedback: 'skip' }, feedbackFlow: true });
  assert.equal(skipped.dataSources.productFeedback, 'skip');
});

test('cli: install --csv on an Azure install stops before signing in and says where exports go', async () => {
  const file = join(tmp, 'azure-record.json');
  writeFileSync(file, JSON.stringify({ version: 1, target: 'azure', azure: { outputs: { storageAccountName: 'stah' } } }));
  const write = process.stderr.write;
  let err = '';
  process.stderr.write = /** @type {any} */ ((/** @type {string} */ s) => {
    err += s;
    return true;
  });
  try {
    assert.equal(await main(['install', '--config', file, '--csv', 'credits.csv']), 1);
  } finally {
    process.stderr.write = write;
  }
  assert.match(err, /--csv is for the Fabric target only.*stah > landing\/studio.*stah > landing\/viva/);
});

test('install: --csv on a new install stops as soon as Azure is chosen, before the tenant checks', async () => {
  /** @type {string[]} */
  const calls = [];
  const graph = new Proxy({}, { get: (_target, name) => async () => (calls.push(String(name)), []) });
  const t = fakeUi({ answers: ['azure'] });
  const { ctx, config } = fakeCtx({ ui: t.ui, graph });
  delete config.fabric.workspaceId;
  ctx.csvFiles = ['credits.csv'];
  await assert.rejects(
    install(ctx, { wait: false }),
    /--csv is for the Fabric target only.*run it again and choose Microsoft Fabric.*without --csv, then put Copilot Studio credit exports in the storage account > landing\/studio and Cowork credit exports in the storage account > landing\/viva, or with private networking in the studio and viva folders of the SharePoint drop folder/,
  );
  assert.equal(config.target, 'azure');
  assert.deepEqual(t.asked, ['Where should DataHub App run?']);
  assert.deepEqual(calls, [], 'preflight never ran');
  assert.doesNotMatch(t.text(), /Checking your tenant/);

  // A record already on Azure (the CLI stops it before signing in): its landing folders, and no new choice to offer.
  const known = fakeUi();
  const azure = fakeCtx({ ui: known.ui, graph });
  Object.assign(azure.config, { target: 'azure', azure: { outputs: { storageAccountName: 'stah' } } });
  azure.ctx.csvFiles = ['credits.csv'];
  await assert.rejects(install(azure.ctx, { wait: false }), (/** @type {Error} */ e) =>
    /On Azure, put Copilot Studio credit exports in stah > landing\/studio and Cowork credit exports in stah > landing\/viva/.test(e.message) && !/choose Microsoft Fabric/.test(e.message));
  assert.deepEqual(known.asked, []);
  assert.deepEqual(calls, []);
});

test('web ui: the Data sources answer checks its modes and staged files', async () => {
  const ui = createWebUi();
  const cards = sourceCards(defaultDataSources());
  const asked = ui.sources('Choose', cards);
  const prompt = ui.history().find((e) => e.type === 'prompt');
  assert.equal(prompt?.kind, 'sources');
  assert.equal(prompt?.cards.length, cards.length);
  assert.match(String(ui.answer(prompt?.id, { modes: { core: 'skip' } }).error), /can't be changed/);
  assert.match(String(ui.answer(prompt?.id, { modes: {}, uploads: 'x' }).error), /uploads list/);
  assert.match(String(ui.answer(prompt?.id, { modes: {}, uploads: ['gone'] }).error), /no longer here/);
  const fb = stageUpload('fb.csv', new TextEncoder().encode(HEADERS.productFeedback));
  assert.match(String(ui.answer(prompt?.id, { modes: {}, uploads: [fb.token] }).error), /set to Skip/);
  assert.deepEqual(ui.answer(prompt?.id, { modes: { productFeedback: 'csv' }, uploads: [fb.token] }), { ok: true });
  const r = await asked;
  assert.equal(r.modes.productFeedback, 'csv');
  assert.equal(r.files[0].token, fb.token);
  assert.equal(ui.history().at(-1)?.display, '1 changed, 1 file to upload');

  const locked = ui.sources('Upload', cards.filter((card) => card.id === 'productFeedback').map((card) => ({ ...card, mode: /** @type {const} */ ('csv') })), { lockModes: true });
  const p2 = ui.history().filter((e) => e.type === 'prompt').at(-1);
  assert.match(String(ui.answer(p2?.id, { uploads: [] }).error), /at least one/);
  assert.deepEqual(ui.answer(p2?.id, { modes: { productFeedback: 'skip' }, uploads: [fb.token] }), { ok: true }, 'modes are ignored when locked');
  assert.equal((await locked).modes.productFeedback, 'csv');
});

test('skipNote: a skipped source says what stays empty only when nothing else fills it', () => {
  const page = 'Consumption Central';
  const onPage = DATA_SOURCES.filter((s) => s.page === page).map((s) => s.id);
  const cover = /** @type {import('../src/uploads.js').DataSourceId} */ (DATA_SOURCES.find((s) => s.id === 'coworkCredits')?.coveredBy);
  assert.ok(cover && onPage.length > 2);
  const label = DATA_SOURCES.find((s) => s.id === cover)?.label;
  const ds = { ...defaultDataSources(), ...Object.fromEntries(onPage.map((id) => [id, 'skip'])) };

  assert.equal(skipNote('coworkCredits', { ...ds, [cover]: 'api' }), `${label} supplies it instead.`);
  const other = /** @type {string} */ (onPage.find((id) => id !== 'coworkCredits' && id !== cover));
  assert.equal(skipNote('coworkCredits', { ...ds, [other]: 'api' }), `Its ${page} visuals stay empty.`);
  assert.equal(skipNote('coworkCredits', ds), `The ${page} page stays empty.`);
  assert.equal(sourceCards({ ...ds, coworkCredits: 'csv' }).find((c) => c.id === 'coworkCredits')?.coveredBy, cover);
});

test('web session: Upload exports is offered once an install loads exports', () => {
  assert.ok(WEB_COMMANDS.includes('upload'));
  const config = emptyConfig();
  config.fabric.workspaceId = 'ws-1';
  config.fabric.lakehouseId = 'lh-1';
  assert.equal(describeRecord(config).can.upload, false);
  config.dataSources.productFeedback = 'csv';
  assert.equal(describeRecord(config).can.upload, false, 'not until the router is deployed');
  config.fabric.notebooks.uploadRouter = 'nb-router';
  assert.equal(describeRecord(config).can.upload, true);
  config.dataSources.productFeedback = 'skip';
  assert.equal(describeRecord(config).can.upload, false);
});

test('catalog and pipeline: the router is deployed and runs first in lane 2 only when a source takes a CSV', async () => {
  const modules = { orgData: true, m365Activity: false, agent365: false, productFeedback: false, consumption: false, agentEvaluator: false };
  const ds = defaultDataSources();
  assert.ok(!notebooksFor(modules, { dataSources: ds }).some((nb) => nb.key === 'uploadRouter'));
  ds.workday = 'csv';
  assert.ok(notebooksFor(modules, { dataSources: ds }).some((nb) => nb.key === 'uploadRouter'));

  const { PIPELINE_TEMPLATE } = await import('../src/sources.js');
  const template = JSON.parse(readFileSync(new URL(`../../${PIPELINE_TEMPLATE}`, import.meta.url), 'utf8'));
  const notebookIds = { auditIngester: 'a', licensedUsers: 'b', processor: 'c', dataCheck: 'd', orgData: 'e', uploadRouter: 'r' };
  const base = { workspaceId: 'ws', modules, notebookIds };
  const without = buildPipeline(template, base);
  assert.ok(!JSON.stringify(without).includes(UPLOAD_ROUTER_ACTIVITY));
  const withRouter = buildPipeline(template, { ...base, uploadRouter: true });
  const router = withRouter.properties.activities.find((/** @type {any} */ a) => a.name === UPLOAD_ROUTER_ACTIVITY);
  assert.ok(router, 'the router step is there');
  assert.equal(router.typeProperties.notebookId, 'r');
  assert.match(withRouter.properties.description, /analytics_hub_uploads/);
});

/**
 * @param {number} port
 * @param {{ path: string, headers?: Record<string, string>, body?: Uint8Array | string }} o
 * @returns {Promise<{ status: number, body: any }>}
 */
function post(port, o) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: 'POST', path: o.path, headers: { Host: `127.0.0.1:${port}`, ...o.headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: body ? JSON.parse(body) : null }));
    });
    req.on('error', reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}

test('server: /api/upload stages a CSV for a signed-in page from the same origin', async () => {
  const ui = createWebUi();
  const server = await startServer({ ui, session: /** @type {any} */ ({ running: null, state: () => ({ installed: false }), start: () => ({ ok: true }) }), token: 'tok' });
  try {
    const port = server.port;
    const auth = { Cookie: `valuelens_${port}=tok`, Origin: `http://127.0.0.1:${port}` };
    const body = new TextEncoder().encode(`${HEADERS.productFeedback}\n1,2,3,4,5,6\n`);
    const file = { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('My feedback.csv') };

    assert.equal((await post(port, { path: '/api/upload', headers: { ...file, Origin: auth.Origin }, body })).status, 401);
    assert.equal((await post(port, { path: '/api/upload', headers: { ...file, Cookie: auth.Cookie, Origin: 'http://evil.example' }, body })).status, 403);
    assert.equal((await post(port, { path: '/api/upload', headers: { ...auth, 'Content-Type': 'text/csv', 'x-file-name': 'a.csv' }, body })).status, 415);
    assert.equal((await post(port, { path: '/api/upload', headers: { ...auth, ...file, 'x-file-name': 'a.xlsx' }, body })).status, 422);
    assert.equal((await post(port, { path: '/api/upload', headers: { ...auth, ...file }, body: '' })).status, 422);

    const ok = await post(port, { path: '/api/upload', headers: { ...auth, ...file }, body });
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.body.name, ok.body.source, ok.body.label], ['My feedback.csv', 'productFeedback', 'Product feedback']);
    assert.match(ok.body.token, /^[0-9a-f]{24}$/);
  } finally {
    await server.close();
  }
});
