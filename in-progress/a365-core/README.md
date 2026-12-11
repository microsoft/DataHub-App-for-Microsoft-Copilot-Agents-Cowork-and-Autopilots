# A365 Core (in progress)

> **In progress. Preview, not released.** Off by default; the current release is unchanged.

The next DataHub App version: it loads the Agent 365 Business Analytics exports from Viva Insights in
place of the Purview audit logs, and joins people to org data. Optional, Fabric only. It doesn't change
the main model, pipeline loads or the Azure route.

| In this folder | What it is |
|---|---|
| [`DataHub A365 Core Template.pbit`](DataHub%20A365%20Core%20Template.pbit) | Eleven-page report on the A365 Core model. |
| [`DataHub A365 Full Template.pbit`](DataHub%20A365%20Full%20Template.pbit) | The main DataHub template, with A365 data in place of the audit data. |
| [`DataHub A365 App Model.pbit`](DataHub%20A365%20App%20Model.pbit) | The DataHub App's model, with A365 data in place of the audit data. Built by `scripts/Build-A365-App-Model.py`. Deploy it by hand for now; the installer doesn't build it yet. |

The installer deploys both, with the rest of A365 Core, behind the **A365 Core (preview)** option. Your
only manual step is one Dataflow sign-in.

## Before you start

- Org data (Entra ID) must stay on: the A365 model joins people to `copilot_org_data`.
- Org-scoped access (RLS) must be off. A365 Core doesn't support it yet.
- An Insights Analyst in Viva Insights creates the export queries.

## 1. Create the Viva Insights queries

1. In Viva Insights, create a query for each export you want. Required: **Microsoft 365 Copilot** and
   **Agent 365**. Optional: **Copilot Cowork**, **Consumption Insights** and **GitHub Copilot**.
2. Turn on **Auto-refresh** for each query. Without it, the data is a one-off snapshot.
3. Optional: turn on identifiable export (UPN). This gives the most direct match to org data.
4. From **Analysis results**, copy the partition ID and each query ID.

## 2. Run the installer

1. On **Data sources**, choose **A365 Core (preview, Fabric only)**.
2. Enter the partition ID and the query IDs. Leave the partition blank to skip A365 Core.
3. Say whether identifiable export is on.
4. Set the **minimum group size**. People-level measures are blank for groups smaller than this; 0
   turns it off. The Viva connector doesn't apply it, so the model does.
5. Set the **hourly rate** for time-saved value, or 0 to leave value out.

The installer creates:

- the `DataHub_A365_Exports` Dataflow Gen2, which reads the exports;
- the `DataHub_A365_Core_Processor` notebook;
- the `DataHub App A365 Core Model` and `DataHub App A365 Full Model` semantic models;
- the `DataHub App A365 Core Report` and `DataHub App A365 Full Report` (with **Power BI reports** on);
- a pipeline step that runs after org data: Dataflow, notebook, then each model in turn.

## 3. Sign in to the Dataflow

The Viva Insights connector only takes an interactive sign-in; a service principal can't sign in.
When the installer asks:

1. Open the Dataflow from the link shown.
2. Choose **Configure connection** for Viva Insights and for the Lakehouse, and sign in to each.
   Use the Insights Analyst's account, or one the queries are shared with.
3. Choose **Save** and wait for it to finish publishing.
4. Choose **check again** in the installer.

The installer then finishes everything else and runs the first load. When it's done, open
**DataHub App A365 Full Report** in the workspace.

If you skip this step, the first load leaves A365 Core out and its reports stay empty. Sign in later
(steps 1–3), then run the pipeline or wait for the next scheduled run.

## What is loaded

| Table | Contents |
|---|---|
| `a365_raw_*` | The exports as the Dataflow loads them. Each refresh replaces them. |
| `a365_m365_person_week`, `a365_agent_person_day`, `a365_agent_billed_day`, `a365_agent_usecase_person_day`, `a365_cowork_person_day`, `a365_consumption_person_day`, `a365_github_person_day` | Typed history, merged on each load, so older weeks are kept after Viva drops them. |
| `a365_agent_dim`, `a365_usecase_dim`, `a365_spending_policy_dim` | Agent, use case and spending policy details. |
| `a365_usecase_activity_day`, `a365_agent_impact_session`, `a365_cowork_usecase_day` | Agent and Cowork use cases: sessions, task completions, Cowork success rate, credits and cost. Optional; see [Use cases](#use-cases). |
| `a365_task_taxonomy_dim` | The use-case taxonomy: Segment > Domain > Category > Subcategory > use case, with wage, human minutes and AI max per use case. |
| `a365_person_map` | One row per export `PersonId`, with `PeopleHistoricalId`, `UPN_Normalized` and `MatchMethod` (`identified` or `export_attributes`). The model joins it to `copilot_org_data` by UPN. |
| `a365_copilot_interactions` | Audit-shaped rows modelled from the M365, agent and Cowork exports, for the full template. Counts match the exports; sessions, hosts and timings within a day are modelled, not observed. |
| `a365_load_status` | Rows, date range and outcome for each table on each load. |

Only the M365 Copilot and Agent 365 activity tables can fail a refresh. Any other table an export
lacks or can't serve (it varies by tenant, and the GitHub Copilot export currently fails in Fabric) lands
empty, and the notebook keeps that table's previous data. Single-table Cowork exports (UPN, EntraId) load
without a table name and key people by EntraId.

De-identified exports have no UPN. Their people keep the export's own organisation attributes, but
they don't join to org data.

The model also reads optional-module tables (Azure AI, Copilot Studio, Defender, Resource Graph,
agent evaluator and feedback) from the A365 Lakehouse. They stay empty unless those modules write
there, or you add OneLake shortcuts to them in the A365 Lakehouse. Their measures sit in the
`Optional` folders.

## Use cases

Agent 365 Business Analytics use-case data adds what agents and Cowork are used for. Load it either way:

- **Dataflow:** add the use-case exports to the A365 export query; they land in `a365_raw_*`.
- **CSV:** upload the `CoworkAndAgentUseCaseActivityView`, `A365CategoryImpact_sessions`,
  `CoworkUseCaseActivityView` and `A365TaskCategoryMetadata` CSVs to the A365 Lakehouse's
  `Files/a365_usecase/` folder, then run the notebook. Daily-total and per-day metric files are skipped.

Notes:

- Sessions count each use case in a session, not distinct sessions.
- Cowork modelled hours = success rate x human minutes / 60 x Cowork AI max; value = hours x hourly wage.
  Agent hours and value come from the export when present. Both are estimates, not realised savings.
- Use cases named Other carry no modelled value.
- Files without `PersonId` load as totals: they don't join to org data, and people counts stay blank.

## Reports

The installer publishes both reports. Use the templates below only to open them in Power BI Desktop.

### A365 Core template

1. Open [`DataHub A365 Core Template.pbit`](DataHub%20A365%20Core%20Template.pbit).
2. Enter the A365 Lakehouse's **Fabric SQL Endpoint** and **Lakehouse Name**.
3. Sign in and choose **Load**. Optional-module cards stay blank until those modules load.

Pages: Overview, Adoption (stages by active days), Tasks & Value, Use cases, Agents, Cowork, Credits & Cost,
Spending policies, GitHub Copilot, Optional modules, Data quality and Guide. Stages use the last full
month loaded, or the latest month if none is full. Use cases rank by sessions; hours saved and value stay
blank unless the export includes minutes per use case.

### A365 full template

The main template's pages and measures, with six tables (audit interactions, org data, licensed users,
weekly credits, spending policies and the agent registry) read from the A365 Lakehouse. The rest still
read the main Lakehouse.

1. Install A365 Core and run its processor notebook.
2. Keep the A365 Lakehouse in the same workspace as the main Lakehouse.
3. Open [`DataHub A365 Full Template.pbit`](DataHub%20A365%20Full%20Template.pbit) and enter the main
   template's parameters, plus **A365 Lakehouse Name**.
4. Refresh. If it fails with "connection from the data source pool could not be granted", refresh again
   with lower parallelism (in the service: the REST refresh with `"maxParallelism": 2`). The installer's
   model already refreshes two tables at a time.

Leave **A365 Lakehouse Name** blank to load the main Lakehouse as before. Known gaps:

- GitHub, Copilot Studio, Azure and feedback still read the main Lakehouse, so their people don't join
  to A365 org data.
- The agent registry comes from `a365_agent_dim`. It has no owner, sharing or blocked data, so those
  lifecycle states don't appear.
- A person counts as licensed when an M365 export row flags `Copilot_Enabled_User`, or the people
  metadata says so. People seen only in agent or Cowork exports count as unlicensed.
- Export date ranges can differ by export (for example, M365 one month and agents the next). Weekly
  measures count only Sunday-to-Saturday weeks that every feed covers in full. Weekly credits fall back to
  the latest week when no week is complete.

## App

The app places export overview and trends in **Overview**, product adoption in **Adoption**,
taxonomy sessions and modelled value in **Value**, and load status in **Governance**.
The source-specific deep links still work. Date, Organization and FunctionType filters use the
Core model; unsupported org attributes are explicitly left unapplied. Adoption stages keep the
source's last full month. Defender shadow AI and Microsoft 365 work patterns remain optional context.

**Cost & consumption** uses Consumption Insights credits and USD cost once. Service, trend and
org/function views use that same export; missing data is not substituted with another
source. Views require at least five consuming people, or the source's higher threshold;
suppressed breakdowns may not sum to the visible total. This does not replace source access controls.
People with limits are distinct people, not person-policy pairs. Daily exceedance is an
observation, not a compliance or headroom claim: reset cadence and historical limits are unknown.
Consumption Central remains optional for Studio tenant billing, Azure and commercial scenarios.
Its totals are not added to A365 credits. Legacy installs without A365 keep their original views.

The installer skips the overlapping Cowork refresh when A365 Core owns the Consumption Insights
export. It retains saved legacy configuration; opting out of A365 restores the legacy route.
Business KPI evidence is a separate, optional source: see [Business outcomes](../../docs/business-outcomes.md)
for the guided preset/custom setup. A saved plan is not a verified mapping or a realised ROI claim.

Audit-only insights (model choice, readiness, usage patterns, feedback) have no Viva export equivalent.

## Limits

- Preview. Column names follow the current Viva exports and may change.
- Each tenant needs one interactive Dataflow sign-in. Re-sign in if the sign-in lapses.
- There is no combined AI cost measure yet. Consumption and agent billing may overlap.

## Regenerate

Both templates are generated; don't edit them by hand. From the repository root:

```powershell
python scripts\Build-A365-Core-Template.py
python scripts\Build-A365-Full-Template.py    # --check reports drift from the main template
```
