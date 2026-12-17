# Copilot Managed App (preview)

> **Preview. Not released.** Nothing here ships to users until every
> [release gate](#release-gates) holds. Until then, use [Fabric or Azure](../README.md#getting-started).

The DataHub App can run as a
[Copilot Managed App](https://learn.microsoft.com/microsoft-365/managed-apps/): a Power Apps code app
that Microsoft hosts. It's the app host for the Dataverse Lite install path ([#305](https://github.com/microsoft/DataHub-App-for-Microsoft-Copilot-Agents-Cowork-and-Autopilots/pull/305)), so
an organisation without Fabric or Azure can still open the app.

## How it works

- **Same environment.** The app runs in the Power Platform environment that the Lite install uses.
- **It loads no data.** It reads the **DataHub App (Lite)** model that the installer publishes, with
  DAX, through the Power BI connector's **Run a query** action (`ExecuteDatasetQuery`).
- **Each viewer reads as themselves**, through their own Power BI connection, so row-level security
  should apply to them. That's still to prove: see [Release gates](#release-gates).
- **Lite shows the A365 page only.** The config sets `"modules": { "lite": true }`. Other pages say
  they need Fabric or Azure. This needs the Lite path's app changes in #305.
- **There's no installer step.** You build it from the `app` folder and deploy it with Microsoft's
  `ms` command line.

| Model | Alias | Pages |
|---|---|---|
| DataHub App (Lite) | `dh` | A365 |

## Release gates

Nothing ships to users until all of these hold:

- It's a valuable alternative to Fabric and Azure.
- Each admin setting is a deliberate, scoped approval. They're off by default.
- The Power BI connector's **Run a query** (`ExecuteDatasetQuery`) action is blocked by default for
  managed apps. Allowing it needs an admin's deliberate, scoped approval.
- Proof from an app the CLI actually generates: its `ExecuteDatasetQuery` call works, and runs as
  the viewer, so row-level security applies.
- Each viewer's licence or Copilot Credits agreed, with billing and a spending policy.
- A test environment, permissions and costs agreed before any live test.
- No workarounds.

## Before you start

| Who | What | Where |
|---|---|---|
| **You** | Install Dataverse Lite first (`installer --target powerplatform`). Note the environment and the **DataHub App (Lite)** model | |
| **Power Platform admin** | Turns on **Allow app creation with the Copilot Managed Runtime command line interface (CLI)** and **External artifacts in managed apps** for that environment. Both are off by default. With external artifacts on, your organisation is responsible for checking what it deploys | [Power Platform admin center](https://admin.powerplatform.microsoft.com) > **Copilot** > **Settings** > **Managed apps** ([how](https://learn.microsoft.com/microsoft-365/admin/manage/apps/governance#control-whether-apps-can-be-created-using-the-cli)) |
| **Power Platform admin** | Allows the Power BI connector's **Run a query** action, scoped to that environment. It's blocked by default in the environment group for managed apps. Editing the policy stops Microsoft curating it, so agree that first | Microsoft 365 admin center > **Apps** > **Settings** > **Environment groups** > your group > **Connectors and MCP servers** ([how](https://learn.microsoft.com/microsoft-365/admin/manage/apps/governance#customize-the-default-settings)) |
| **Fabric admin** | Turns on [**Semantic Model Execute Queries REST API**](https://learn.microsoft.com/fabric/admin/service-admin-portal-integration#semantic-model-execute-queries-rest-api) | Admin portal > **Tenant settings** |
| **Microsoft 365 admin** | Gives each viewer, including you, a **Power Apps Premium** licence or **Copilot Credits**. For credits, turn on usage-based billing and add viewers to a spending policy for managed apps. Without either, the app is blocked after 20 operations or five minutes | Microsoft 365 admin center > **Copilot** > **Cost management** ([how](https://learn.microsoft.com/microsoft-365/admin/manage/apps/licensing-faq#what-do-administrators-need-to-set-up-so-users-can-run-apps-with-copilot-credits)) |
| **Workspace admin** | Gives each viewer **Build** on the Lite model. The Lite workspace is Pro, so viewers also need Power BI Pro | The model's **Manage permissions** |
| **You** | [Node.js](https://nodejs.org/) 24.15 or later, Git, and the `ms` CLI: `npm install -g @microsoft/managed-apps-cli` | Your PC |

## Steps

From the `app` folder:

1. **Install.** Run `npm install`.
2. **Point it at the Lite model.** Copy
   [`managed-app.config.example.json`](../app/managed-app.config.example.json) to
   `managed-app.config.json` and replace the two IDs. They're in the model's URL:
   `app.powerbi.com/groups/<workspaceId>/datasets/<itemId>`. Keep all five core module flags: the
   app ignores a `modules` block without them. The file is built into the app, and gitignored.
3. **Sign in.** Run `ms auth login --account <email>`. `ms auth status` shows who you are.
4. **Make it a managed app** in the Lite environment.
   ```powershell
   ms app init --display-name "DataHub App" --repo none --build-command "npm run build:managed" --environment-id <environment-id>
   ```
   It writes `ms.config.json`, which is gitignored, and may add the CLI to `package.json`. Don't
   commit either.
5. **Add the Power BI connector.**
   ```powershell
   ms app add data-source --connector shared_powerbi --as action
   ```
   It skips actions the policy blocks, and says how many.
   `ms connector list-actions --connector shared_powerbi --search query` shows which are allowed.
6. **Deploy.** `ms app deploy` builds with `npm run build:managed` and uploads it.
7. **Open it.** Run `ms app play`.
8. **Share it.** Run `ms app share <email> --access play`. That opens the app, not the data: each
   viewer also needs **Build** on the model.

To update it, get the latest code and run `ms app deploy` again. `ms app info` shows its links. To
remove it, run
[`ms app delete`](https://learn.microsoft.com/microsoft-365/managed-apps/developer/ms-cli-command-reference#ms-app-delete)
from the folder you deployed from.

## What's different from Fabric and Azure

- **Settings and report packs stay in each viewer's browser.** There's no app database, so one
  person's settings don't reach anyone else.
- **Share** has no link to copy. Share with `ms app share` instead.
- **Ask** works only with a Fabric data agent, so not on Lite.
- **Every query is a Power BI connector call.** Without Power Apps Premium, each call costs 0.1
  Copilot Credits, and opening the app 0.1 more. With Premium, calls count toward the viewer's daily
  Power Platform request limit. A connection can make 100 calls a minute; the app paces below that.
  See the [licensing FAQ](https://learn.microsoft.com/microsoft-365/admin/manage/apps/licensing-faq).

## Check it worked

Open **Diagnostics** in the sidebar and use the app as a viewer would.

- **Power BI connector** names the operation that ran the queries, or what it tried and why each
  failed. **Re-check connector** tries again.
- **Row-level security:** **Check who the model sees** runs one query against the Lite model. Each
  viewer should see their own sign-in. If it shows the app's owner or a service account, row-level
  security isn't applying per viewer, and the [release gates](#release-gates) don't hold. Test as
  someone with only **Build** or the Viewer role.
- **Cost and throttling** counts connector calls, by page and in the busiest minute, and estimates
  the Copilot Credits. Set the rates in the config's `diagnostics` block.
- **Copy results** copies JSON to share in an issue. It leaves out names, sign-ins, IDs, URLs and
  error messages. Read it before you share it.

## If something goes wrong

| What you see | What to do |
|---|---|
| `ms app deploy` says external artifact deployment isn't enabled | Turn on **External artifacts in managed apps** for that environment |
| `ms app play` says the app can't be found | Open the link in an InPrivate window, and sign in with the account you deployed with |
| **Diagnostics** says no data source has the query operation | An admin allows **Run a query** (see [Before you start](#before-you-start)). Then run steps 5 and 6 again |
| **Diagnostics** says a data policy blocks the Power BI connector | An admin allows the connector in that environment's policy. Then select **Re-check connector** |
| Power BI refuses the queries | Check the viewer has **Build** on the model, and that **Semantic Model Execute Queries REST API** is on |
| Every page except A365 says **Needs Fabric or Azure** | Expected on Lite |
| The app is blocked after a few minutes | The viewer needs Power Apps Premium or Copilot Credits |

More from Microsoft:
[CLI quickstart](https://learn.microsoft.com/microsoft-365/managed-apps/developer/quickstart-managed-apps-cli) ·
[CLI reference](https://learn.microsoft.com/microsoft-365/managed-apps/developer/ms-cli-command-reference) ·
[Governance settings](https://learn.microsoft.com/microsoft-365/admin/manage/apps/governance) ·
[Licensing FAQ](https://learn.microsoft.com/microsoft-365/admin/manage/apps/licensing-faq).