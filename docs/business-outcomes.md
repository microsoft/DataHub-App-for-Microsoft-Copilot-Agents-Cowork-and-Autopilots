# Optional business outcome measurement

In Fabric setup, open **Business outcomes (optional)** to plan one reusable study in
the existing Business impact chapter. It is off by default; legacy installs need
no changes. Browser choices use the existing saved setup draft and deployment
approval. The terminal uses the same prompts and final plan review.

Choose **IT service, sales, customer service, finance, HR, or custom**. These are
discussion guides, not preapproved KPI definitions or connections to sample data.
Record the process, approved business source, accountable owner role, existing KPI
ID, contextual agent IDs, mapping readiness and study window. A blank KPI, missing
agent context, unmapped units, missing rollout date or unconnected model stays
visibly **pending**. No source connection is needed to save a plan.
When editing optional IDs or the rollout date, enter `-` to clear a saved value
back to pending; an empty prompt answer keeps the saved value.

Start with **observed** outcomes. **Comparison** plans require the source owner to
prepare suitable agent/peer cohorts and review comparability; selecting that
option does not establish causal impact. The source model's saved window and
cohorts are authoritative. Installer dates/months are planning choices, not query
filters or changes to model parameters. Agent IDs are context only: the current
outcome facts do not link to the agent dimension.

## Prepare the approved source

The source owner defines the KPI grain, unit, aggregation, direction, population,
exclusions and evidence period; monetary assumptions need separate approval.
Approved CSV exports transformed upstream into the shared schema are a valid
initial route. Setup does **not** create turnkey SaaS connectors, ingest business
facts, write existing source models, or grant viewer permissions.

Use the Agent ROI Toolkit shared schema:

- Tables: `dim_unit`, `dim_agent`, `dim_month`, `dim_kpi`, `fact_agent_use`,
  `fact_adoption`, `fact_kpi`, `kpi_unit`, `fact_use_case`,
  `fact_use_case_month`, `fact_cost`, `value_line`, `params`.
- `params`: `preset_name`, `outcome_system`, `data_kind`, `go_live`,
  `months_before`, `months_after`, `months_observed`, `add_use_case_value`.
- `dim_kpi`: `kpi_id`, `kpi_name`, `kpi_unit`, `direction`, `agg`,
  `value_per_unit`, `value_basis`, `scope` (`test` or `traced`).
- `dim_unit.test_group`: `agent`, `peer`, or blank.
- Measurement keys/window: `dim_unit.unit_id`, `dim_month.month_start`,
  `dim_month.period`, `kpi_unit.unit_id`, `kpi_unit.rate_before`,
  `kpi_unit.rate_after`, `fact_kpi.unit_id`.
- Cost context: `fact_cost.cost_kind`, `fact_cost.amount_usd`.
- Measures: `Uplift`, `Outcome Value`, `Monthly Rate`, `Rate (Agent)`,
  `Rate (Peers)`, `Agent Units`, `Peer Units`.

Only approved identity bridges may join source units; prefer aggregates where
possible. Never infer person links from pseudonymous A365 identifiers. The app
suppresses groups below `minGroupSize` contributing measurement units, with paired
before/after units required for comparison. Units may be teams, so this is not a
person-level anonymity guarantee. The source owner must still enforce person-level
privacy and security upstream and approve viewers' query access; app suppression
cannot replace source-side controls.

## Connect and approve

Supply both workspace and semantic-model GUIDs from the same tenant. The installer
checks the current Fabric/Power BI token tenants, reads item metadata, and runs a
read-only DAX contract probe through the existing Power BI client. It checks
references and the presence of business KPIs (and a specified KPI ID), not data
quality, measure semantics, cohort validity or other viewers' access. A failed
check can be left as a plan without a model; no persistent “validated” flag is
written. M365-only models without business KPIs are not business sources.

Runtime public configuration carries the same non-secret `businessOutcomes`
object. An enabled, configured Fabric study adds `semanticModels.bo` using the
source's workspace and item IDs; it never replaces the existing SAP `bi` alias.
Changing the plan or model offers an app redeployment. The external model is not
added to the installer's refresh, access-grant or deletion lists.

Version 1 fields: `enabled`, `preset`, `processName`, `sourceSystem`, `ownerRole`,
`kpiId`, `agentIds`, `unitMapping` (`not-mapped`, `aggregate`, `approved-person`),
`method` (`observed`, `comparison`), optional `rolloutDate` (`YYYY-MM-DD`),
`baselineMonths`, `followupMonths`, `minGroupSize`, optional
`model: { workspaceId, itemId }`, and `version: 1`.
Months are integers 1–36; group size is an integer 5–1000. Enabled plans require
process/source/owner text. Identifiers use letters, digits, dot, underscore,
colon or hyphen (up to 128 characters); raw identities and SQL/DAX/formulas are
not accepted as IDs. There are at most 100 distinct contextual agent IDs.

Keep **observed business outcomes**, **modeled use-case value** and
**comparison-adjusted value** visibly separate. A365 owns usage, modeled use-case
value and overlapping costs; never add them again from this source, infer ROI
from activity, or treat a business result as an agent-attributed financial return.
