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
| Tables | `dh_person` and `dh_loadstatus`, loaded by the flow. |
| Flow **DataHub App: daily load** | Each day, it loads people, org data, licences and 28-day Copilot use from Graph into `dh_person`. |
| Workspace + model **DataHub App (Lite)** | The A365 Core model. It reads these tables with the app's sign-in, and the six Agent 365 tables straight from Viva Insights (see [Agent 365 data](#agent-365-data)). It refreshes daily. Tables Lite has no source for (use cases, outcomes, Azure, Defender) stay empty. It adds a **Graph Copilot Usage** table for the daily 28-day figures. |

## You need

- **System Administrator** in the environment.
- An admin to grant consent to the app's permissions. The installer prints the link.
- A **Power BI Pro** (or PPU) licence, to make the workspace.
- For the Agent 365 data: an **Insights Analyst** with the Agent 365 Business Analytics export queries. See [VIVA-QUERY.md](VIVA-QUERY.md).

## The secret in Key Vault

`install --target powerplatform --key-vault` keeps the client secret in an Azure Key Vault you pick instead of `dh_ClientSecret`. Pick the vault once without `--yes`; later runs remember it.

- The secret is **datahub-lite-client-secret**. The secret environment variable `dh_ClientSecretKv` points at it.
- The flow reads it with Dataverse's **Retrieve environment variable secret value**, on a Dataverse connection that signs in as the app.
- The installer registers **Microsoft.PowerPlatform** in the vault's subscription. It gives Dataverse and you **Key Vault Secrets User** (or a get access policy). If you can't, it says what the vault's owner must do.
- The vault needs public network access, unless the environment uses virtual network support.
- Running it on an existing install moves the secret to the vault and removes `dh_ClientSecret`.
- Uninstall leaves the vault secret. Delete it there.

Tested: the connection signs in as the app, and the flow calls the action. Not yet tested against a real vault.

## Agent 365 data

The model reads the Agent 365 exports (Microsoft 365 Copilot, Agent 365, Cowork, and credits) straight from Viva Insights. Power Apps dataflows can't use the Viva Insights connector, so nothing goes to Dataverse.

1. On `install` or `update`, give the Viva Insights partition ID and the four export query IDs. Leave one blank to skip it.
2. An **Insights Analyst** signs the model in once: in Power BI, open the workspace, then the model's **Settings** > **Data source credentials**. For the Viva Insights source, choose **Edit credentials**, then **OAuth2** and **Organizational**, and sign in. There's one source for all six tables.
3. Run `run --target powerplatform`. Until step 2, `install` and `update` say the model can't refresh yet.

- The refresh uses the analyst's sign-in. If it expires, or they lose access, the Agent 365 tables stop refreshing until someone signs in again.
- The Agent 365 data covers only the weeks Viva keeps. Lite keeps no older history.
- `a365_load_status` shows each Agent 365 table as **Loaded**, **No rows**, **Couldn't read** or **Not set up**.
- The person IDs in the exports must be UPNs to join to org data. De-identified exports load, but they don't join.

## The app on Lite

Point the app's `dh` model at the **DataHub App (Lite)** model, and set `"modules": { "lite": true }` in its config. Then:

- It shows only the **A365** page. The sidebar lists every other page as **Needs Fabric or Azure.**
- The A365 page's empty states say to sign the model in to Viva Insights, and its use-case stage says use cases need Fabric or Azure.

## Check and remove

- `status --target powerplatform` shows the last flow run and model refresh.
- `rotate-secret --target powerplatform` makes a new secret and updates the model's sign-in. With Key Vault, it also makes a new connection.
- `uninstall --target powerplatform` removes everything above that the installer made.

## Limits

- The daily flow uses the Graph beta Copilot usage report.
- Lite holds only daily and weekly data. Pages that need event-level audit say they need Fabric or Azure.
- Name concealment in the Microsoft 365 admin center reports must be off, or people won't match.
