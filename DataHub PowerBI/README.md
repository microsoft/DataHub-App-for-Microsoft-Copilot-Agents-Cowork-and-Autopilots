# DataHub PowerBI

A concise Power BI version of the DataHub App for Microsoft Copilot, Agents,
Cowork and Autopilots: adoption, tasks and value, readiness, governance,
credits, cost and spending-policy recommendations.

**Installed for you from installer 0.7.6.** On Fabric with **Power BI reports** on, the installer
publishes this report as **DataHub PowerBI**, on its own model **DataHub PowerBI Model**, and refreshes it
after each load. It isn't deployed while org-scoped access is on, as the model has no access
roles yet. To connect it by hand to an existing curated lakehouse instead, follow the steps below.

**Template:** download
[`DataHub PowerBI Template.pbit`](DataHub%20PowerBI%20Template.pbit) from this
folder. It contains no data or connection details; you supply your own lakehouse
when you open it. Do not commit a populated PBIX to this repository.

It reads Cowork credits from the Cost Management API tables, Viva Insights or
both. The previous template, which needs Viva for Cowork credits, is in
[`archive/`](archive/) for reference.

## Connect your lakehouse

1. Use a current Power BI Desktop release on Windows.
2. Open your DataHub lakehouse in Fabric. In **Settings > SQL analytics endpoint**,
   copy its SQL server hostname. Also note the database/lakehouse name.
3. Open `DataHub PowerBI Template.pbit` and enter:
   - **Fabric SQL Endpoint:** the server hostname, not a browser URL or full connection string.
   - **Lakehouse Name:** the database/lakehouse containing the curated `dbo` tables.
     The installer names it `Analytics_Hub` unless you changed it.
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

## A365 template (in progress)

The A365 full template, this design on A365 data, is a preview in
[in-progress/a365-core](../in-progress/a365-core/README.md). It isn't part of this release.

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
