# A365 Core (preview)

Optional, Fabric only, off by default. It loads the Agent 365 Business Analytics exports from Viva
Insights and joins people to org data. It does not change the main model, pipeline loads or the Azure
route.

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
- the `DataHub App A365 Core Model` semantic model;
- a pipeline step that runs after org data.

## 3. Sign in to the Dataflow

The Viva Insights connector only takes an interactive sign-in; a service principal can't sign in.
When the installer asks:

1. Open the Dataflow from the link shown.
2. Choose **Configure connection** for Viva Insights and for the Lakehouse, and sign in to each.
   Use the Insights Analyst's account, or one the queries are shared with.
3. Choose **Save** and wait for it to finish publishing.
4. Choose **check again** in the installer.

If you skip this step, the first load leaves A365 Core out. Later runs include it once the Dataflow is
signed in.

## What is loaded

| Table | Contents |
|---|---|
| `a365_raw_*` | The exports as the Dataflow loads them. Each refresh replaces them. |
| `a365_m365_person_week`, `a365_agent_person_day`, `a365_agent_billed_day`, `a365_agent_usecase_person_day`, `a365_cowork_person_day`, `a365_consumption_person_day`, `a365_github_person_day` | Typed history, merged on each load, so older weeks are kept after Viva drops them. |
| `a365_agent_dim`, `a365_usecase_dim`, `a365_spending_policy_dim` | Agent, use case and spending policy details. |
| `a365_person_map` | One row per export `PersonId`, with `PeopleHistoricalId`, `UPN_Normalized` and `MatchMethod` (`identified` or `export_attributes`). The model joins it to `copilot_org_data` by UPN. |
| `a365_copilot_interactions` | Audit-shaped rows modelled from the M365, agent and Cowork exports, for the full template. Counts match the exports; sessions, hosts and timings within a day are modelled, not observed. |
| `a365_load_status` | Rows, date range and outcome for each table on each load. |

De-identified exports have no UPN. Their people keep the export's own organisation attributes, but
they don't join to org data.

The model also reads optional-module tables (Azure AI, Copilot Studio, Defender, Resource Graph,
agent evaluator and feedback) from the A365 Lakehouse. They stay empty unless those modules write
there, or you add OneLake shortcuts to them in the A365 Lakehouse. Their measures sit in the
`Optional` folders.

## Report

Open [`DataHub A365 Core Template.pbit`](../DataHub%20PowerBI/DataHub%20A365%20Core%20Template.pbit)
and enter the A365 Lakehouse's SQL endpoint and name. Its eleven pages follow the main template where
the exports allow: Overview, Adoption (stages by active days), Tasks & Value, Agents, Cowork, Credits &
Cost, Spending policies, GitHub Copilot, Optional modules, Data quality and Guide.

Stages use the last full month loaded, or the latest month if none is full. Use cases rank by sessions;
hours saved and value stay blank unless the export includes minutes per use case.

For the main template's pages, use
[`DataHub A365 Full Template.pbit`](../DataHub%20PowerBI/DataHub%20A365%20Full%20Template.pbit); see
[its steps](../DataHub%20PowerBI/README.md#a365-full-template-preview). Known gaps:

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

The app's **A365 Core** page reads only this model. Its **Data sources** stage lists each table's latest
load from the Viva exports. The other app pages still read the audit-log models.

Audit-only insights (model choice, readiness, usage patterns, feedback) have no Viva export equivalent.

## Limits

- Preview. Column names follow the current Viva exports and may change.
- Each tenant needs one interactive Dataflow sign-in. Re-sign in if the sign-in lapses.
- There is no combined AI cost measure yet. Consumption and agent billing may overlap.
