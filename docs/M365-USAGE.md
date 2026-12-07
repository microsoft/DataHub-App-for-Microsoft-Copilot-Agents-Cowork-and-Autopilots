# M365 Usage Analytics

An optional, **Fabric-only** report in the **DataHub App**, off by default. It is separate from
the main model and from **Microsoft 365 activity**, which reads Graph usage reports.

## Set up

1. Choose **M365 Usage Analytics** on the installer's Data sources screen.
2. Grant the collector app **Office 365 Management APIs > ActivityFeed.Read** application
   permission and admin consent. Enable unified audit logging.
3. Keep recent-feed collection, or explicitly enable this module's Graph history. History
   uses **Microsoft Graph > AuditLogsQuery.Read.All** and the configured 1-180-day range.
   The core collector's history choice does not enable this module's history.
4. Keep semantic-model and report deployment enabled to install the separate report. Run the
   pipeline and check **M365 usage** in load status before opening it.

New feed subscriptions can take 12 hours to publish content. Some non-Microsoft AI auditing
requires separate Purview licensing or pay-as-you-go. The installer never enables billing.
An empty response does **not** prove that optional AI logging is enabled.

The report retains eight pages: Overview, Copilot License Allocation, Copilot Benefit Signals,
Department Readiness, Copilot Enablement, M365 Usage Trends, M365 Usage Activity and Metric Glossary.
**Metric Glossary** shows collection coverage, freshness and the number of visible audit users
without an org match.
With org-scoped access, only all-data viewers see tenant coverage. Recommendations that require
that coverage stay blank for other viewers.

## What is collected

`M365_Usage_Audit_Ingester` reads `Audit.General`, `Audit.Exchange` and `Audit.SharePoint`.
It stores only allowlisted Teams, Exchange, Office-file and AI operation metadata. Subscriptions
are content-type-wide: filtering reduces stored data, not necessarily downloaded data.
Prompt bodies, email bodies, document contents and resource URLs are not stored.

| Table | Contents |
|---|---|
| `dbo.m365_usage_events` | Non-AI audit event ledger; stable hashed operation/record identity |
| `dbo.m365_usage_rollup` | User/day/operation/workload/file-extension/app/agent-context aggregates |
| `dbo.ai_app_interactions` | One normalized `AIAppInteraction` record per identity |
| `dbo.connected_ai_app_interactions` | One normalized `ConnectedAIAppInteraction` record per identity |
| `dbo.m365_usage_source_status` | Source, state, window, counts, diagnostics and coverage |

The report also needs the core parsed Copilot, org-data and licensed-user tables. Its five
native SQL queries are **derived results**, not five more physical tables.

## Counting and limitations

- **Events:** one audit record, not a prompt, file, meeting or minute of work. Resource fan-out
  never multiplies events. Mail item counts are separate from audit event counts.
- **Prompts:** distinct stable message keys from included core Copilot rows. The core source
  is prompt-only, so response counts stay unknown rather than copying prompt counts.
- **Sessions:** distinct nonempty thread IDs per user/day/app with an observed prompt.
  Cross-day conversations can count in more than one day. Cohort buckets count **active days**.
  User-stat windows use completed UTC days inside continuous source coverage; older retained
  events and the current partial day do not inflate those rates.
- **Other AI:** keeps its own operation type; it does not count as M365 Copilot licence usage.
- **Licences:** current snapshot, not historical entitlement. An audit user without an org match
  has unknown licence status in the active-days summary.
- **Recommendations:** exploratory signals, not measured productivity or automatic licence actions.
  They require fresh source status, at least 60 completed days for M365 and Copilot, and the
  selected inactivity or lookback interval if longer. The last completed UTC day is the cutoff,
  even when no events occurred recently. The core collector currently proves historical event
  coverage only through completed Graph query windows. Feed-only core coverage is conservatively
  unknown, so inactivity/reclaim/readiness recommendations remain blank.
- **Availability:** API success does not prove that every application is instrumented or licensed.
  Review optional logging and business context even when the coverage gate passes.

## Replay, failure and repair

The ingester uses its own `Files/_m365_usage` journal. It merges canonical events, then rebuilds
affected daily aggregates; it never adds overlapping aggregate batches together. Older published
data is retained. Checkpoints advance only after the ledger, report tables and source status
are written. A failure blocks this report's refresh without blocking the main report.

Rerun a failed load to reuse staged records, the original affected dates and saved Graph query IDs.
On first attachment, retained feed content is ingested, but coverage is counted from the first
poll unless verified history extends it. A feed gap beyond retained
content requires explicit Graph history covering the gap. Capped Graph queries split into smaller
windows; a still-capped minimum window fails rather than publishing partial history.

If a run crashed with `writer.lock` left behind, first verify that no M365 usage notebook run is
active, then remove **only** `Files/_m365_usage/writer.lock`. Do not clear the journal.
If Graph query creation was not confirmed, check the outstanding query before repairing that
pending journal entry; automatic retry does not create another uncertain query.
Expired saved Graph query IDs are cleared with an explicit error; rerun to recreate that window.

Disabling the module stops its scheduled work and leaves data/report items intact. Do not stop
its feed subscriptions: another collector may share them. Use the existing installer repair and
explicit uninstall flows for deployment changes.

## By hand

1. Import `fabric/notebooks/M365_Usage_Audit_Ingester.ipynb` and attach the schema-enabled DataHub
   App lakehouse as default. Configure its app registration and secret using your existing secure
   notebook/Key Vault pattern.
2. Run the core audit, licence and org loads, then this notebook. Default `MODE` is `incremental`.
   To request older data, explicitly set `GRAPH_FOR_HISTORY = True`, `MODE = 'backfill'` and
   `BACKFILL_DAYS`; restore incremental mode for the regular schedule.
3. Open [M365 Usage Analytics - Fabric.pbit](../fabric/Add%20M365%20Usage/M365%20Usage%20Analytics%20-%20Fabric.pbit).
   Enter **Fabric SQL Endpoint** and **Lakehouse Name**. Wait for SQL schema synchronization.
4. Publish the separate model/report and schedule its refresh only after all required loads
   succeed. Keep Import mode. Apply the DataHub App access scope before sharing person-level data;
   role membership remains an administrator action in Power BI Service.

## Maintainers

`fabric/Add M365 Usage/model.bim` is the source model. The template builder installs the adjacent
SQL, adapts licence/counting/coverage rules and preserves report parts. Do not open the source BIM
as a finished report: its generated accessor is deliberately a placeholder.

```text
python scripts/Update-M365-Usage-Notebook.py
python scripts/Update-M365-Usage-Template.py
python -B -m pytest tests/test_m365_usage.py tests/test_m365_usage_template.py -q
```

The source notebook module is `core/valuelens_core/m365_usage.py`. Its operation lists also drive
SQL and M classification. Tests use fabricated data and translate only T-SQL date syntax for
local DuckDB checks; they are not a Fabric SQL or Desktop certification.

**Release gates:** confirm template redistribution and the packaged custom visual's policy;
exercise a fresh install, history/replay, repair, SQL synchronization, model/RLS refresh and all
eight pages in an approved test workspace. No live Fabric deployment or Desktop rendering was
performed while importing this template.

Sources: [Management Activity API](https://learn.microsoft.com/en-us/office/office-365-management-api/office-365-management-activity-api-reference),
[Copilot and AI auditing](https://learn.microsoft.com/en-us/purview/audit-copilot),
[Graph audit queries](https://learn.microsoft.com/en-us/graph/api/resources/security-auditlogquery?view=graph-rest-1.0).
