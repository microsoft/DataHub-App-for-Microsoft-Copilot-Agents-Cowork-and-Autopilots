# DataHub PowerBI

A concise Power BI version of the DataHub App for Microsoft Copilot, Agents,
Cowork and Autopilots: adoption, tasks and value, readiness, governance,
credits, cost and spending-policy recommendations.

**Manual setup for now.** This report connects to an existing curated DataHub
Fabric lakehouse; the installer does not deploy this version.

**Template:** download
[`DataHub PowerBI Template.pbit`](DataHub%20PowerBI%20Template.pbit) from this
folder. It contains no data or connection details; you supply your own lakehouse
when you open it. Do not commit a populated PBIX to this repository.

## Connect your lakehouse

1. Use a current Power BI Desktop release on Windows.
2. Open your DataHub lakehouse in Fabric. In **Settings > SQL analytics endpoint**,
   copy its SQL server hostname. Also note the database/lakehouse name.
3. Open `DataHub PowerBI Template.pbit` and enter:
   - **Fabric SQL Endpoint:** the server hostname, not a browser URL or full connection string.
   - **Lakehouse Name:** the database/lakehouse containing the curated `dbo` tables.
4. Review the rate assumptions, leave `RangeStart` and `RangeEnd` as they are,
   then choose **Load**. Each refresh loads full history; incremental refresh is
   off by default.
5. Sign in with an authorised organisational account that can read the SQL tables.
6. Check Overview, Adoption, Tasks & Value and Optimise Investment as well as
   Credits and Cost. With curated audit activity, the value pages should show
   results, not filter errors. Save the populated report locally as a **PBIX**,
   not back into this repository.

If you opened an earlier template and the value pages report filter errors,
check the Data pane for `Chat + Agent Interactions (Audit Logs)`. If the table
is missing, open the updated **PBIT** and enter your lakehouse details again.
Refreshing the old PBIX cannot recreate a missing query.

For source coverage, parameter values, page descriptions, org filtering,
refresh and sharing, see the **[Power BI instruction guide](../docs/POWER-BI-GUIDE.md)**.
Need to create the lakehouse first? Follow [Fabric setup](../fabric/README.md).

## A365 Core template (preview)

[`DataHub A365 Core Template.pbit`](DataHub%20A365%20Core%20Template.pbit) reports
on the A365 Core lakehouse tables (`a365_*`, `opt_*`, `Org Data`) across eleven
pages with a filter panel: Overview, Adoption, Tasks & Value, Agents, Cowork,
Credits & Cost, Spending policies, GitHub Copilot, Optional modules, Data quality
and Guide.

1. Install A365 Core first; see [A365 Core](../docs/A365-CORE.md).
2. Open the PBIT and enter the **Fabric SQL Endpoint** and **Lakehouse Name**.
3. Sign in and choose **Load**. Optional-module cards stay blank until those modules load.

Regenerate it after model changes with `python scripts\Build-A365-Core-Template.py`.

## A365 full template (preview)

[`DataHub A365 Full Template.pbit`](DataHub%20A365%20Full%20Template.pbit) is the main template with
A365 Core in place of the Purview audit data. Its pages are unchanged. Six tables (audit interactions, org
data, licensed users, weekly credits, spending policies and the agent registry) read the A365 Lakehouse;
the rest still read the main Lakehouse. Weekly measures use Viva Insights weeks (Sunday to Saturday) and
count complete weeks only; monthly visuals use the last full month. The agent registry comes from the A365
agent list, which has no owner, sharing or blocked data.

1. Install A365 Core and run its processor notebook; see [A365 Core](../docs/A365-CORE.md).
2. Keep the A365 Lakehouse in the same workspace as the main Lakehouse.
3. Open the PBIT and enter the main template's parameters, plus **A365 Lakehouse Name**.
4. Refresh. If it fails with "connection from the data source pool could not be granted", refresh again
   with lower parallelism (in the service: the REST refresh with `"maxParallelism": 2`).

Leave **A365 Lakehouse Name** blank to load the main Lakehouse as before. Regenerate the template after
the main template changes with `python scripts\Build-A365-Full-Template.py` (`--check` reports drift).

## Restore defaults after exporting

If a new PBIT export has blank parameter defaults, close its open template
dialogs and run the repair helper from the repository root:

```powershell
python -B scripts\Restore-DataHub-PowerBI-Defaults.py --template "C:\Reports\DataHub PowerBI Template.pbit" --check
python -B scripts\Restore-DataHub-PowerBI-Defaults.py --template "C:\Reports\DataHub PowerBI Template.pbit" --backup "C:\Reports\DataHub PowerBI Template.before-defaults.pbit"
```

Use your actual paths and a new backup filename outside the checkout. The helper
fills only blank non-connection defaults and keeps existing configured values.
It updates both applied and pending parameter definitions, preserves the report
and sensitivity labels by default, and refuses conflicting definitions. Reopen
the PBIT afterwards. Review the defaults against your data window and commercial
terms.

Only if you are authorised to remove the document label, add
`--remove-sensitivity-label` to the repair command. It removes the PBIT's
`MSIP_Label_*` custom properties; it does not change organisation policy or
certify the file for public release.

This helper **does not sanitise a template for distribution**. It preserves
connections and other metadata; privacy and release review remain required.
