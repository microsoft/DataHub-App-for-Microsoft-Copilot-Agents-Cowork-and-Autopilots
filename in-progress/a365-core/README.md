# A365 Core (in progress)

> **In progress. Preview, not released.** DataHub (API version) is unchanged.

DataHub App comes in two editions. Neither replaces the other:

- **DataHub (API version):** Copilot and agent usage from the Purview audit log.
- **DataHub (Viva)** (preview, Fabric only): usage from the Agent 365 Business Analytics exports in
  Viva Insights, with people joined to org data.

Both can read optional APIs (org data, Microsoft 365 activity, Defender, consumption and the others).
You choose the edition once, on a new install; the app and main report take its title. The API
version can also add A365 Core alongside the audit log.

Scheduled loads use the Viva Insights data export. The Business Analytics MCP suits ad hoc questions,
not scheduled bulk pulls.

The Viva edition keeps the API version's sections, stage tabs and filter bar, limited to what
the exports hold. Use **Activity** in the filter bar to pick a product. **Explore data** charts a metric by
breakdown; switch to **Table** to search, sort or export aggregates. **Detailed reports** opens the related
original view. Use **Data health** to check reporting dates before comparing products. The app hides groups
below five people or the configured minimum, whichever is higher, in the new views. Power BI applies its own
disclosure rules and excludes hidden service-days from coverage cost. Totals can therefore differ.

**Value** uses exported Copilot assisted hours. The hourly-rate scenario stays local. Agent use-case
frequency and completed Cowork tasks alone cannot reproduce per-use-case assisted value. **Governance**
keeps optional Resource Graph snapshots separate from activity; names are not identity matches.

| In this folder | What it is |
|---|---|
| [`DataHub A365 Full Template.pbit`](DataHub%20A365%20Full%20Template.pbit) | The main DataHub template, with A365 data in place of the audit data. |
| [`DataHub A365 App Model.pbit`](DataHub%20A365%20App%20Model.pbit) | The DataHub App's model, with A365 data in place of the audit data. Built by `scripts/Build-A365-App-Model.py`. DataHub (Viva) deploys it as the main model. |

The installer deploys the Full template's report, with the rest of A365 Core, behind the **A365 Core (preview)** option. Your
only manual step is one Dataflow sign-in.

## Before you start

- Org data (Entra ID) must stay on: the A365 model joins people to `copilot_org_data`.
- Org-scoped access (RLS) must be off. A365 Core doesn't support it yet.
- An Insights Analyst in Viva Insights creates the export queries.

## 1. Create the Viva Insights queries

1. In Viva Insights, create a query for each export you want. Required: **Microsoft 365 Copilot** and
   **Agent 365**. Optional: **Copilot Cowork**, **Consumption Insights**, **Consumption Insights
   (session level)** and **GitHub Copilot**.
2. Set **Group by** to **Daily** and **Time period** to a rolling period (month or quarter to date).
3. Turn on **Auto-refresh** for each query. Without it, the data is a one-off snapshot.
4. Optional: turn on identifiable export (UPN). This gives the most direct match to org data.
5. From **Analysis results**, copy the partition ID and each query ID.

## 2. Run the installer

1. New installs: under **DataHub App edition**, choose **DataHub (Viva)**. To add A365 to the API
   version instead, keep **DataHub (API version)** and choose **A365 Core** on **Data sources**.
2. Enter the partition ID and the query IDs.
3. Say whether identifiable export is on.
4. Set the **minimum group size**. The Viva connector doesn't apply it. Setting 0 disables the
   configurable model threshold, but the new app dashboard still requires at least five people.
5. Optional: let app viewers **list individual people** in breakdowns (off by default). Lists read the
   export's columns, show only when they hold at least the minimum group size (5 or more), and stop at
   1,000 people. This gates the app only: anyone who can query the model can still read `PersonId`.
6. Set the **hourly rate** for time-saved value, or 0 to leave value out.

The installer creates:

- the `DataHub_A365_Exports` Dataflow Gen2, which reads the exports;
- the `DataHub_A365_Core_Processor` notebook;
- the `DataHub App A365 Core Model` and `DataHub App A365 Full Model` semantic models;
- the `DataHub App A365 Full Report` (with **Power BI reports** on): the DataHub PowerBI report on A365 data.
  In DataHub (Viva) it's the main report, titled `DataHub (Viva)`;
- a pipeline step that runs after org data: Dataflow, notebook, then each model in turn.

### DataHub (Viva)

- The audit log, licensed users, audit processor and data check notebooks aren't deployed. The app
  registration doesn't need `AuditLogsQuery.Read.All` or `ActivityFeed.Read`.
- The main model is built from `DataHub A365 App Model.pbit`. It refreshes after the A365 notebook, at
  the end of each run, then the Core and Full models refresh in turn.
- `DataHub (Viva)` (the Full report) is the only main report. The ValueLens and DataHub PowerBI reports
  read the audit log, so they aren't deployed.
- The app, titled `DataHub (Viva)` (workspace item `DataHub - Viva`), reads the Core model for the dashboard. Open **Detailed reports** for
  the original views and the main model's scenarios. The API version's home is unchanged.
- Microsoft 365 activity, Defender, feedback, consumption and the other optional loads run as in the
  API version.

Limits:

- The edition is fixed once installed. To change it, install into a new workspace.
- M365 Usage Analytics reads the audit log, so it isn't available in this edition.

## 3. Sign in to the Dataflow

The Viva Insights connector only takes an interactive sign-in; a service principal can't sign in.
When the installer asks:

1. Open the Dataflow from the link shown.
2. Choose **Configure connection** for Viva Insights and for the Lakehouse, and sign in to each.
   Use the Insights Analyst's account, or one the queries are shared with.
3. Choose **Save** and wait for it to finish publishing.
4. Choose **check again** in the installer.

The installer then finishes everything else and runs the first load. When it's done, open
**DataHub (Viva)** (or **DataHub App A365 Full Report** on the API version) in the workspace.

If you skip this step, the first load leaves A365 Core out and its report stays empty. Sign in later
(steps 1–3), then run the pipeline or wait for the next scheduled run.

## What is loaded

| Table | Contents |
|---|---|
| `a365_raw_*` | The exports as the Dataflow loads them. Each refresh replaces them. |
| `a365_m365_person_week`, `a365_agent_person_day`, `a365_agent_billed_day`, `a365_agent_usecase_person_day`, `a365_cowork_person_day`, `a365_consumption_person_day`, `a365_github_person_day` | Typed history, merged on each load, so older weeks are kept after Viva drops them. |
| `a365_session_cost_day` | The session-level export rolled up per person, day, service, policy and agent: sessions, credits (billable, included, overage) and cost. |
| `a365_agent_dim`, `a365_usecase_dim`, `a365_spending_policy_dim` | Agent, use case and spending policy details. |
| `a365_person_map` | One row per export `PersonId`, with `PeopleHistoricalId`, `UPN_Normalized` and `MatchMethod` (`identified` or `export_attributes`). The model joins it to `copilot_org_data` by UPN. |
| `a365_copilot_interactions` | Audit-shaped rows modelled from the M365, agent and Cowork exports, for the full template. Counts match the exports; sessions, hosts and timings within a day are modelled, not observed. |
| `agent_job_types` | Each agent's job types (Answer, Self-service, Hand-over, Assist, Process, Insight), from use-case behaviours, then agent names, or the optional `agent_job_overrides` table (`key`, `Job_Type`). Same table as the audit-log route. Rebuilt on each load. |
| `agent_output_day` | Units of work per agent, day and job: use-case sessions, with task evaluations and completions where Viva has them; agent sessions when an agent-day has no use cases. Rebuilt on each load. |
| `a365_load_status` | Rows, date range and outcome for each table on each load. |

Only the M365 Copilot and Agent 365 activity tables can fail a refresh. Any other table an export
lacks or can't serve (it varies by tenant) lands empty, and the notebook keeps that table's previous
data. Single-table Cowork exports (UPN, EntraId) load without a table name and key people by EntraId.

De-identified exports keep their own organisation attributes but don't join to org data by UPN.
Person-level agent metrics exclude rows without a person key. Don't add product counts or infer
Cowork non-use when the exports use different identifiers.

The model also reads optional-module tables (Azure AI, Copilot Studio, Defender, Resource Graph,
agent evaluator and feedback) from the A365 Lakehouse. They stay empty unless those modules write
there, or you add OneLake shortcuts to them in the A365 Lakehouse. Their measures sit in the
`Optional` folders.

Installed modules add figures to existing app views; there are no extra pages. Each group shows only
when its module holds data, and only dates apply:

| Module | Adds | Shown on |
|---|---|---|
| Azure consumption | Azure AI build cost; pay-as-you-go and credits billed in Azure | Cost, Chargeback, Cost vs value |
| Microsoft 365 activity | M365 active people; Copilot share of them | Adoption, Licence readiness |
| Resource Graph | Agents configured but unused; used without sign-in or shared tenant-wide | Agents, Governance |
| Agent evaluator | Evaluated sessions, error rate, positive feedback | Agents, Governance |

Azure AI build cost excludes Copilot Studio, so it adds to the export cost. Pay-as-you-go billed in
Azure is the same money as the export's credit cost: use it to reconcile, never add it.

## Value method

**Value** uses the export's Copilot assisted hours, not measured time saved. For agents and Cowork,
the Business Analytics calculation needs each use case's frequency, completion rate, AI contribution,
human minutes and hourly rate. The standard exports don't supply all those inputs.

**Detailed reports** uses these scenario assumptions, not exact Business Analytics values:

- **Copilot:** 6 minutes per Copilot Chat prompt and named feature action, plus meeting hours recapped.
  Compare the estimate with the export's `Copilot_assisted_hours`.
- **Agents:** attributed sessions x time per use case x AI contribution
  x completion rate. Defaults: 195 minutes, 46% and 85% (the white paper's figures). Sessions with no use
  case, or filed under Other, carry no value. Every attributed session counts; other sessions are capped
  at 50 per person, agent and day.
- **Cowork:** each completed task x time per use case x AI contribution. The Cowork export has no use cases.

Change the times in the app (**Assumptions**). AI contribution and completion rate are measures in the
app model's `Assumptions` table. All figures are estimates, not realised savings.

## Report

The installer publishes one Full report: the main template's pages, names and design on A365 data.
**Credit scenarios** follows Credits, **Data coverage** comes before Guide, and **Feedback** is hidden (no
export holds feedback). Use the template below to open it in Power BI Desktop. The Core model has no report
of its own; the app reads it.

### A365 full template

The main template's pages and measures, with audit interactions, org data, licensed users, weekly
credits, spending policies, the agent registry, GitHub Copilot and Copilot Studio credits read from the
A365 Lakehouse. The rest still read the main Lakehouse.

1. Install A365 Core and run its processor notebook.
2. Keep the A365 Lakehouse in the same workspace as the main Lakehouse.
3. Open [`DataHub A365 Full Template.pbit`](DataHub%20A365%20Full%20Template.pbit) and enter the main
   template's parameters, plus **A365 Lakehouse Name**.
4. Refresh. If it fails with "connection from the data source pool could not be granted", refresh again
   with lower parallelism (in the service: the REST refresh with `"maxParallelism": 2`). The installer's
   model already refreshes two tables at a time.

Leave **A365 Lakehouse Name** blank to load the main Lakehouse as before.

**Credit scenarios** shows daily credit cost, run rate and month projection, the
7-day change, session cost by service and agent, a monthly spending-cap what-if and the top people's share
of cost. Its tables (`A365 Session Cost`, `A365 Credits Daily`) stay empty without A365 data, and the
session-level ones need the session-level export. **Data coverage** shows which days, services, products
and organisations the exports cover; groups below the minimum size are withheld, and blank is not zero.

The **Experience** slicer lists Copilot Chat, Agents, Cowork, Code and Autopilots, in the app's order and
colours, and stays in sync across pages. Autopilots shows no data until an export holds it.

Known gaps:

- Azure and feedback still read the main Lakehouse, so their people don't join to A365 org data.
- GitHub Copilot comes only from the GitHub Copilot export; the
  [legacy GitHub ingest](../../fabric/Legacy%20GitHub%20Ingest/README.md) isn't read. The export
  has no model, cost centre, plan, included credits or allowance, so those show blank or Not available,
  and seats are costed at the Business rate. Cost is the export's `Cost`.
- Copilot Studio credits come from Consumption Insights (people and days) and Agent 365 billing (agents).
  They're pay-as-you-go only: no environments, prepaid capacity or entitlement. The optional Copilot
  Studio ingest (off by default) adds those and, where it has data, replaces A365 for these pages. Its
  people don't join to de-identified org data.
- The agent registry comes from `a365_agent_dim`. It has no owner, sharing or blocked data, so those
  lifecycle states don't appear.
- A person counts as licensed when an M365 export row flags `Copilot_Enabled_User`, or the people
  metadata says so. Legacy scenarios treat people seen only in agent or Cowork exports as unlicensed.
  **Readiness** does not treat that assumption as evidence of licence status.
- Export date ranges can differ by export (for example, M365 one month and agents the next). Weekly
  measures count only Sunday-to-Saturday weeks that every feed covers in full. Weekly credits fall back to
  the latest week when no week is complete.

## App

Sections run in order: **Overview**, **Adoption** (who uses AI), **Use cases** (for what), **Cost &
consumption**, **Value**, **Opportunities** (idle licences, model fit, licence and Cowork readiness) and
**Governance**. Each page ends with a link to the next. **Explore data**, **Data health**,
**Assumptions** and **Help** sit below. Old page links redirect.

Pick a product with **Activity** or choose **Explore data**. Set the dataset and breakdown,
then select a row to see details. Check **Data health** for missing loads and **Governance** for
agent activity and optional configuration. Use **Detailed reports** for the views below.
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
Its totals are not added to A365 credits. On the API version, Consumption Central keeps its
original views; A365 credits show as a separate **A365 credits** stage.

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

The template is generated; don't edit it by hand. From the repository root:

```powershell
python scripts\Build-A365-Full-Template.py    # --check reports drift from the main template
```
