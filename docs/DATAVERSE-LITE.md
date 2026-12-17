# DataHub App (Lite) on Dataverse

> **Preview.** This install loads the data and deploys the Lite model. The app can show it (see [The app on Lite](#the-app-on-lite)), but no Lite app host ships yet.

Lite is for organisations without Fabric or Azure. Everything runs in one Power Platform environment plus a Power BI Pro workspace.

```
node bin/valuelens-install.js install --target powerplatform --flow-environment https://<org>.crm.dynamics.com
```

## What it makes

| Item | What it does |
|---|---|
| App registration | Signs in the flow and the model. It needs **Reports.Read.All** and **User.Read.All** (application), with admin consent. |
| Environment variables | `dh_TenantId`, `dh_ClientId` and `dh_ClientSecret`. Environment admins and system customisers can read the secret. With `--key-vault`, see [The secret in Key Vault](#the-secret-in-key-vault). |
| Solution **DataHub App (Lite)** | Holds the tables, variables and flow. |
| Application user + role **DataHub App Lite loader** | Lets the app write only the DataHub tables. |
| Tables | `dh_person` and `dh_loadstatus` (loaded by the flow). `dh_copilotweek`, `dh_agentweek`, `dh_coworkweek`, `dh_creditweek`, `dh_spendingpolicy` and `dh_agent` (loaded by your dataflow). |
| Flow **DataHub App: daily load** | Each day, it loads people, org data, licences and 28-day Copilot use from Graph into `dh_person`. |
| Workspace + model **DataHub App (Lite)** | The A365 Core model, reading these tables instead of a Lakehouse. It refreshes daily with the app's sign-in. Tables Lite has no source for (use cases, outcomes, Azure, Defender) stay empty. It adds a **Graph Copilot Usage** table for the daily 28-day figures. |
| Dataflow queries | One `.pq` file per Agent 365 table, in `datahub-lite-dataflow` next to the install record. |

## You need

- **System Administrator** in the environment.
- An admin to grant consent to the app's permissions. The installer prints the link.
- A **Power BI Pro** (or PPU) licence, to make the workspace.
- For the weekly Agent 365 data: an **Insights Analyst** with the Agent 365 Business Analytics export queries. See [VIVA-QUERY.md](VIVA-QUERY.md).

## The secret in Key Vault

`install --target powerplatform --key-vault` keeps the client secret in an Azure Key Vault you pick instead of `dh_ClientSecret`. Pick the vault once without `--yes`; later runs remember it.

- The secret is **datahub-lite-client-secret**. The secret environment variable `dh_ClientSecretKv` points at it.
- The flow reads it with Dataverse's **Retrieve environment variable secret value**, on a Dataverse connection that signs in as the app.
- The installer registers **Microsoft.PowerPlatform** in the vault's subscription. It gives Dataverse and you **Key Vault Secrets User** (or a get access policy). If you can't, it says what the vault's owner must do.
- The vault needs public network access, unless the environment uses virtual network support.
- Running it on an existing install moves the secret to the vault and removes `dh_ClientSecret`.
- Uninstall leaves the vault secret. Delete it there.

Tested: the connection signs in as the app, and the flow calls the action. Not yet tested against a real vault.

## The weekly Agent 365 dataflow (once, by hand)

The Viva Insights connector only signs in as a person, so the installer can't make this dataflow. Do it once:

1. In [Power Apps](https://make.powerapps.com), open the environment. Go to **Dataflows** > **New dataflow**, and name it **DataHub App (Lite): weekly Agent 365 load**.
2. For each `.pq` file, add **Blank query** and paste the file's text.
3. Replace each `<…>` placeholder with the Viva Insights partition id or export query id. If the install record's `a365` settings already have them, the files have them too.
4. When asked, sign in to **Viva Insights** as the Insights Analyst.
5. In **Map tables**, load each query to the **existing table** of the same name. Map the columns by name, and set the key. Leave **Delete rows that no longer exist in the query output** off, because Viva keeps only recent weeks.
6. Publish, then set the refresh to **weekly**.

The person IDs in the exports must be UPNs or Entra object IDs to join to `dh_person` (for org data). De-identified exports load, but they don't join.

## The app on Lite

Point the app's `dh` model at the **DataHub App (Lite)** model, and set `"modules": { "lite": true }` in its config. Then:

- It shows only the **A365** page. The sidebar lists every other page as **Needs Fabric or Azure.**
- The A365 page's empty states say to run the weekly dataflow, and its use-case stage says use cases need Fabric or Azure.

## Check and remove

- `status --target powerplatform` shows the last flow run and model refresh.
- `rotate-secret --target powerplatform` makes a new secret and updates the model's sign-in. With Key Vault, it also makes a new connection.
- `uninstall --target powerplatform` removes everything above that the installer made. Delete your dataflow by hand.

## Limits

- The daily flow uses the Graph beta Copilot usage report.
- Dataverse pages hold only weekly data. Pages that need event-level audit say they need Fabric or Azure.
- Name concealment in the Microsoft 365 admin center reports must be off, or people won't match.
