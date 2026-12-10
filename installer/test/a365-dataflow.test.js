import { test } from 'node:test';
import assert from 'node:assert/strict';
import { a365Mashup, a365QueryMetadata, a365DataflowDefinition, a365Exports, a365DataflowSignature, A365_EXPORTS } from '../src/transform/a365-dataflow.js';

const G = (n) => `${String(n).repeat(8)}-1111-2222-3333-444444444444`;
const base = { partitionId: G(1), queries: { m365: G(2), agent365: G(3) }, workspaceId: G(4), lakehouseId: G(5) };

test('A365 mashup uses the proven connector form, one destination per raw table', () => {
  const pq = a365Mashup(base);
  assert.match(pq, /^section Section1;/);
  assert.match(pq, new RegExp(`VivaInsights\\.Data\\("${G(1)}", null, "${G(2)}", \\[SchemaType = "Pivoted"\\]\\)`));
  assert.match(pq, /TableName = "PersonAgentActivityMetrics"\]/);
  assert.doesNotMatch(pq, /APIType/);
  for (const [table] of [...A365_EXPORTS.m365.tables, ...A365_EXPORTS.agent365.tables]) {
    assert.match(pq, new RegExp(`shared ${table} = `));
    assert.match(pq, new RegExp(`QueryName = "${table}_DataDestination"`));
    assert.match(pq, new RegExp(`\\{\\[Id = "${table}", ItemKind = "Table"\\]\\}`));
  }
  assert.doesNotMatch(pq, /a365_raw_cowork|a365_raw_credits|a365_raw_github/);
});

test('A365 only the core activity tables can fail the refresh; the rest land empty', () => {
  const pq = a365Mashup({ ...base, queries: { ...base.queries, cowork: G(6), github: G(7) } });
  const source = (table) => pq.split(`shared ${table} = let`)[1].split('\n')[1];
  assert.doesNotMatch(source('a365_raw_m365_person'), /try/);
  assert.doesNotMatch(source('a365_raw_agent_activity'), /try/);
  assert.match(source('a365_raw_agent_resource_billed'), /try Table\.Buffer\(.*TableName = "AgentResourceBilledMetrics"\]\)\) otherwise #table/);
  assert.match(source('a365_raw_github_activity'), /otherwise #table\(type table \[DataHub_export_unavailable = text\], \{\}\)/);
  // Single-table Cowork exports have no table name: try that next.
  assert.match(source('a365_raw_cowork_activity'), new RegExp(`otherwise try Table\\.Buffer\\(VivaInsights\\.Data\\("${G(1)}", null, "${G(6)}", \\[SchemaType = "Pivoted"\\]\\)\\) otherwise #table`));
});

test('A365 definition keeps the connections it was saved with', () => {
  const saved = [{ path: 'Lakehouse', kind: 'Lakehouse', connectionId: 'x' }];
  const meta = JSON.parse(Buffer.from(a365DataflowDefinition('DataHub A365', base, saved).parts[0].payload, 'base64').toString('utf8'));
  assert.deepEqual(meta.connections, saved);
  assert.deepEqual(a365QueryMetadata('DataHub A365', base).connections, []);
});

test('A365 optional exports are added only when configured', () => {
  const pq = a365Mashup({ ...base, queries: { ...base.queries, cowork: G(6), github: G(7) } });
  assert.match(pq, /shared a365_raw_cowork_activity = /);
  assert.match(pq, /shared a365_raw_github_people = /);
  assert.doesNotMatch(pq, /a365_raw_credits/);
  assert.deepEqual(a365Exports({ ...base, queries: { ...base.queries, cowork: ' ' } }), ['m365', 'agent365']);
});

test('A365 use-case export lands its four tables by connector table name', () => {
  const pq = a365Mashup({ ...base, queries: { ...base.queries, usecases: G(8) } });
  for (const [table, connector] of A365_EXPORTS.usecases.tables) {
    assert.match(pq, new RegExp(`shared ${table} = `));
    assert.match(pq, new RegExp(`TableName = "${connector}"\\]`));
  }
  assert.equal(A365_EXPORTS.usecases.required, false);
});

test('A365 exports reject missing required queries and bad ids', () => {
  assert.throws(() => a365Exports({ ...base, queries: { m365: G(2) } }), /Agent 365 export query id is required/);
  assert.throws(() => a365Exports({ ...base, partitionId: 'nope' }), /partition id should be a GUID/);
  assert.throws(() => a365Exports({ ...base, queries: { ...base.queries, cowork: 'x' } }), /Copilot Cowork query id should be a GUID/);
});

test('A365 query metadata is stable and hides destinations', () => {
  const a = a365QueryMetadata('DataHub A365', base);
  const b = a365QueryMetadata('DataHub A365', base);
  assert.deepEqual(a, b);
  assert.equal(a.formatVersion, '202502');
  const raw = a.queriesMetadata.a365_raw_m365_person;
  assert.equal(raw.loadEnabled, false);
  assert.match(raw.queryId, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(a.queriesMetadata.a365_raw_m365_person_DataDestination.isHidden, true);
  assert.equal(Object.keys(a.queriesMetadata).length, 16);
});

test('A365 definition has the three parts and a signature that tracks the queries', () => {
  const d = a365DataflowDefinition('DataHub A365', base);
  assert.deepEqual(d.parts.map((p) => p.path), ['queryMetadata.json', 'mashup.pq', '.platform']);
  assert.equal(Buffer.from(d.parts[1].payload, 'base64').toString('utf8'), a365Mashup(base));
  assert.notEqual(a365DataflowSignature(base), a365DataflowSignature({ ...base, queries: { ...base.queries, cowork: G(6) } }));
});
