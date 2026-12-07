# M365 Usage Analytics for the DataHub App

Optional Fabric-only ingestion and a separate eight-page Import report. Off by default.

Use the installer or follow [setup, source contracts and limits](../../docs/M365-USAGE.md).
Enter **Fabric SQL Endpoint** and **Lakehouse Name** when opening the PBIT manually.
Do not substitute the existing `m365_activity_daily` usage-report table for audit rollups.

`model.bim` and `sql/` are reviewable build inputs. Run
`python scripts/Update-M365-Usage-Template.py` from the repository root to rebuild the PBIT.
The supplied template was imported with SHA-256
`74a836c72e8487e18a549afd3cd10baa8d3f49b40e79db36b6260fe3b4ee0818`.
Its original external SQL generators were unavailable; the embedded SQL was extracted instead.
Maintainers must confirm redistribution rights and custom-visual policy before release.
