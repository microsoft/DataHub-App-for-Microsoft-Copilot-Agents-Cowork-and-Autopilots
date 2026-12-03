// @ts-check
/**
 * The Cowork population, as a ValueLens model table: who is in a spending policy with Cowork on, or,
 * without one, in the installer's Cowork groups. The app counts it as the Cowork view's Population,
 * Active and Inactive. Before the first load, or on a target without the table, it's there but empty.
 */
import { addTable, cols, stableGuid, valueLensExpression } from './resource-graph.js';

export const COWORK_MEMBERS_TABLE = 'Cowork Policy Members';
const ORG_TABLE = 'Chat + Agent Org Data';

/** Written by Ingest_Studio (Fabric) or the cost_management job (Azure). */
export const COWORK_MEMBERS = {
  name: COWORK_MEMBERS_TABLE,
  source: 'cowork_policy_members',
  description: 'One row per person per Cowork spending policy, or per Cowork group: the Cowork population. is_current marks the latest snapshot.',
  columns: cols('user_id user_principal_name spending_policy_id group_id source is_primary:flag first_seen_date:date last_seen_date:date is_current:flag'),
};

/**
 * Adds the table, related to the org table by UPN so org filters and org-scoped access reach it.
 * A template that already has the table is left alone.
 * @param {import('./model.js').ModelBim['model']} model
 */
export function addCoworkMembers(model) {
  if (model.tables.some((t) => t.name === COWORK_MEMBERS_TABLE)) return;
  if (!model.expressions?.some((e) => e.name === 'FabricTable')) throw new Error('The model template has no "FabricTable" function.');
  addTable(model, COWORK_MEMBERS, valueLensExpression(COWORK_MEMBERS, true), 'From the Lakehouse.');
  if (!model.tables.some((t) => t.name === ORG_TABLE)) return;
  model.relationships = model.relationships ?? [];
  model.relationships.push({
    name: stableGuid(`relationship:${COWORK_MEMBERS_TABLE}:user_principal_name:${ORG_TABLE}`),
    fromTable: COWORK_MEMBERS_TABLE,
    fromColumn: 'user_principal_name',
    toTable: ORG_TABLE,
    toColumn: 'PersonId',
  });
}
