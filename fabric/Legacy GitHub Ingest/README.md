# Legacy GitHub Ingest — Fabric

**Legacy. Not a default data source.** The installer doesn't set it up, and no other source needs
it. [A365 Core](../../in-progress/a365-core/README.md) reads GitHub Copilot from the Viva Insights
GitHub Copilot export instead, and ignores these tables.

Use it only without A365 Core, or for GitHub billing detail the export lacks: model, cost centre,
plan and allowance. The main DataHub report and Consumption Central read its tables; their GitHub
pages stay empty without it.

| Notebook | Reads | Writes |
|---|---|---|
| `Ingest_GitHub_API` | GitHub REST API *(preferred: runs unattended)* | `github_ai_usage`, `github_user_map` |
| `Ingest_GitHub` | The emailed AI usage report in `Files/landing/github/` | `github_ai_usage`, `github_user_map` |

## Set up

1. Import one notebook into the workspace with your Lakehouse.
2. Fill in its settings cell. The API notebook needs a classic GitHub token in Key Vault; its first
   cell explains.
3. Run it, then refresh the report. Schedule it monthly to keep it current.

Columns: [data dictionary](../Add%20Credit%20Consumption/DATA-DICTIONARY.md#github_ai_usage).
