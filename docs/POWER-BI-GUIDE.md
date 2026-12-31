# DataHub Power BI guide

Use one report to explore adoption and estimated value alongside source-specific
credits, cost and policy recommendations. It's not a replacement for every feature of the
DataHub App. On Fabric with **Power BI reports** on, installer 0.7.6 and later publish it as
**DataHub App** (not with org-scoped access); otherwise connect it by hand.

Start with the [Power BI setup instructions](../DataHub%20PowerBI/README.md), and
download the template from that folder.

## Before loading

You need Power BI Desktop on Windows, an existing curated DataHub Fabric lakehouse,
and an organisational account with SQL read access to its tables. A browser link to
the lakehouse is not the SQL endpoint.

In the PBIT prompt, set **Fabric SQL Endpoint** to the SQL server hostname and
**Lakehouse Name** to its database name (`Analytics_Hub` for an installer-built
lakehouse, unless renamed). The model uses `Sql.Database` and reads
physical tables in the `dbo` schema. A different lakehouse with differently named
tables is not a drop-in replacement.

Sign in when prompted, load the data, then save a local **PBIX**. To change the
source later, use **Transform data > Manage parameters**, apply changes and refresh.
Manage credentials in **Data source settings**, not in query text.

## Parameter defaults

These are starting assumptions, not current prices or a recommendation about
your commercial agreement. Replace rates with your agreed terms and keep units,
currency and billing period consistent.

| Parameter | Default | Meaning |
|---|---|---|
| Fabric SQL Endpoint | Blank | Your lakehouse SQL server hostname |
| Lakehouse Name | Blank | Your SQL database/lakehouse name |
| Enable_ProductFeedback | Include | Load the feedback feed; use Exclude if not configured |
| Enable_Agent365 | Include | Load the Agents 365 feed; use Exclude if not configured |
| BillingPeriodWeeks | 4 | Billing-window assumption |
| CreditRate | 0.01 | Default per-credit rate assumption |
| PrepaidCreditRate | 0.008 | Default prepaid per-credit rate assumption |
| PrepaidCreditBalance | 0 | Prepaid credit balance assumption |
| GitHubBusinessSeatPrice | 19 | GitHub Business seat-price assumption |
| GitHubEnterpriseSeatPrice | 39 | GitHub Enterprise seat-price assumption |
| GroupBy_MaxValues | 80 | Org-attribute distinct-value cap; 0 disables the cap |
| GroupBy_AlwaysKeep | See below | Org attributes retained regardless of the cap |
| RangeStart | 1 Jan 2000 | Advanced: incremental refresh start; leave as is |
| RangeEnd | 1 Jan 2100 | Advanced: incremental refresh end; leave as is |

`GroupBy_AlwaysKeep` is a semicolon-separated list:

```text
Cost Centre; Cost Center; Department; Organisation; Organization; Business Unit; Business Area; Division
```

If a PBIT export clears its defaults, use the [default-repair helper](../DataHub%20PowerBI/README.md#restore-defaults-after-exporting).
The helper preserves the sensitivity label by default. Its optional label-removal
flag is for authorised cases only and does not by itself clear a file for public release.

## Source coverage

The report uses Import mode: loaded data is held in the Power BI model. Viewing
an imported snapshot does not query the lakehouse on every interaction.

| Area | Curated lakehouse tables |
|---|---|
| Copilot adoption and tasks | `copilot_interactions_curated`, `copilot_licensed_users` |
| Organisation | `copilot_org_data`; the org query can fall back to `org_attributes` |
| Cowork / Work IQ credits and policies | `viva_credits_weekly`, `viva_spending_policy`; Cost Management API: `cowork_credits_api_weekly`, `copilot_cost_policy` |
| Studio consumption | `studio_tenant_daily`, `studio_agent`, `studio_user` |
| Azure consumption | `azure_ai_spend`, `azure_ai_tokens`, `azure_solution_spend` |
| Agent inventory and governance | `agents_365`, `defender_ai_agents`, `arg_agent_config` |
| Feedback | `user_feedback` |
| GitHub Copilot ([legacy ingest](../fabric/Legacy%20GitHub%20Ingest/README.md), not a default source) | `github_ai_usage`, `github_user_map` |
| Commercial assumptions | `commercial_terms` |

Coverage depends on which feeds you have onboarded. Every source is optional: a
missing table or column loads empty with the expected columns instead of failing
refresh. Refresh still fails if the lakehouse has no `dbo` tables at all, which
usually means a wrong lakehouse name or no access. A blank visual is not proof
of zero usage. The Group By slicers open on **All users** and the Cowork Period
slicer on **Current period (4 weeks)**, so pages show data even without org
attributes. Weekly trends show whole weeks only. As in the app, the latest day
loaded is treated as a part day, so a week appears once the next day has loaded.

**Cowork credits without Viva.** Viva Insights is optional. The Cost Management
API tables fill every week Viva doesn't have, and API policies fill any Viva
lacks. Viva's weeks always win, so nothing is counted twice. A disabled API
policy keeps its name but adds no allowance. The week still in
progress waits for a later run, so totals can trail the Consumption Central
report, which shows that part week. Where a person used several services in a day,
the API splits their credits across services: those rows are flagged estimates,
and the Credits chart subtitle says so. Each person's total is exact. The API's
per-user and per-service reports can give slightly different daily totals (about
3.5% in one test); per-user figures are kept as reported, not scaled. API rows
carry no org attributes, so org slicing needs Viva or the org tables. If Viva's
export is de-identified, the same person can appear under two keys, in different
weeks.

Use the [data dictionary](DATA-DICTIONARY.md), [Fabric ingestion guide](../fabric/notebooks/README.md)
and [Viva query guide](VIVA-QUERY.md) for collection and schema requirements.

## Refresh

Incremental refresh is **off**. Every refresh reloads the full history, so data
added by the installer or the manual notebooks, including backfills of older
days, always appears.

### Turn on incremental refresh

Optional, for large tenants once the report works. The template already has the
`RangeStart` and `RangeEnd` parameters and the audit-table filter they drive. The
defaults load all history, so no query edits are needed.

1. Optional: to load less in Desktop, set `RangeStart` to a recent date in
   **Transform data > Edit parameters**. After you publish, the service loads the
   full archive window.
2. Right-click **Chat + Agent Interactions (Audit Logs)** and choose
   **Incremental refresh**. Turn it on, archive the history you want to keep
   (for example 12 months), refresh the last 7 days, select
   **Only refresh complete days**, then **Apply**.
3. Publish, then refresh in the service. The first refresh loads the archive.
   Republishing from Desktop removes the partitions; the next refresh reloads
   everything.
4. Scheduled refreshes reload only the last 7 days. After a backfill of older
   days, import a copy of
   [`ValueLens_Refresh_Model.ipynb`](../fabric/notebooks/ValueLens_Refresh_Model.ipynb),
   set `WORKSPACE_ID`, `SEMANTIC_MODEL_ID` and `WRITE_MODE = 'overwrite'`, then
   run it. This needs a Premium, Premium Per User or Fabric capacity workspace;
   on Pro, republish instead.

Without a policy, keep the defaults: a narrower range loads only that range.
With a policy, the model keeps only the archive window.

## Read the report

| Page | Use it for |
|---|---|
| Overview | A concise adoption, activity and value summary |
| Adoption | Usage, agent usage and habit cohorts; use the page's view buttons |
| Tasks & Value | Task categories, capability signals and estimated assisted hours/value |
| Optimise Investment | Model usage and model-fit signals |
| Readiness | Candidate use cases and readiness signals |
| Registry | Agent inventory and governance review |
| Credits | Source-specific credit use, with applicable service and model views |
| Cost | Source-specific cost trends and detail |
| Policies | Review usage relative to limits and prioritise spending-policy changes |
| Feedback | Product feedback, separate from Adoption |
| Guide | In-report explanations |
| Appendix: GitHub Copilot | GitHub-specific usage and commercial context |

Studio and Azure detail pages can be hidden from the normal page tabs. Use the
service buttons on Credits, Cost and Policies where applicable. Not every service
has every metric; do not treat absent views as zero.

**Interpretation:** assisted hours and value are modelled estimates, not measured
time savings or realised financial benefit. Readiness, task categories and model
fit are signals for review, not proof of quality or suitability. Credits and costs
retain their source-specific units and assumptions; do not add overlapping feeds
or mix currencies. Policy suggestions do not change or enforce tenant policies.
See the [methodology](METHODOLOGY.md).

## Test organisation filtering

Use a source with several known departments and matching identities across
`copilot_org_data` and the relevant consumption feeds. Normalisation or hashing
must be consistent; matching department names alone does not join users.

1. Refresh the source data and confirm the new rows are visible through the
   lakehouse's **SQL analytics endpoint**, not only in the lakehouse explorer.
2. Run **Home > Refresh** in Desktop. Refreshing a Fabric browser page does not
   refresh an imported Power BI model.
3. Compare unfiltered Credits/Cost totals with two known org selections.
   Check user-level detail as well as the headline totals.
4. Review unmatched users and blank org values. Azure spend may use resource
   tags or department attribution rather than person-level identities.

If totals do not change, check source coverage, identities, attribution and the
last successful model refresh before changing relationships. Org slicers are
analysis controls, **not access controls**.

## Share safely

- **PBIT:** no imported rows, but it can still contain sensitive metadata,
  parameter values, saved filters, labels or bindings. Review before distributing.
- **PBIX:** includes imported data. Trusted colleagues can open it in Desktop
  without lakehouse access if they do not refresh, but can inspect the whole model.
  Hidden fields and Desktop role testing do not secure a distributed file.
- **Power BI service:** report viewers generally need report/model access and
  suitable licensing, not direct lakehouse access for this Import model. The
  refreshing identity still needs source access. Configure refresh separately.

This template has **no preconfigured RLS roles**. Follow your organisation's
privacy and classification rules, restrict distribution, and configure and test
service security before broader sharing. Never remove a sensitivity label merely
to make a template portable.

## Common setup problems

| Symptom | Check |
|---|---|
| Parameter defaults are blank in the PBIT prompt | Close the prompt, restore defaults, then reopen the template |
| Server/database connection error | Use the SQL hostname and database name, not a Fabric URL; check sign-in and SQL read permission |
| SQL handshake or connection timeout | The network blocks the SQL endpoint: allow outbound TCP 1433 to it, or try another network |
| Visuals blank after refresh | A table or column is missing and loaded empty; confirm the `dbo` table names and ingestion schema |
| No credits, cost or feedback | Confirm the relevant feed, toggle and date coverage |
| No Cowork credits without Viva | Confirm the Cost Management collection ran; its app needs `CopilotCostManagement-Reports.Read.All` or `CopilotCostManagement.Read.All` |
| New org data is not reflected | Confirm SQL endpoint visibility, then run a full Desktop refresh |
| A colleague cannot refresh a PBIX | Viewing the imported snapshot does not grant source permissions |

For broader ingestion issues, see [Troubleshooting](TROUBLESHOOTING.md).
