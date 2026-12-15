# Agent Monitor for the DataHub App

Optional, Fabric only, off by default. A separate report covering agent inventory, risk,
connectors, flows, Foundry and Shadow AI. It reads the DataHub App's `arg_*` and `defender_*`
tables from the Lakehouse.

Use the installer: turn on **Agent configuration and Foundry** (Azure Resource Graph) and then
**Agent Monitor**. See [Agent Monitor](../../installer/README.md#agent-monitor-fabric-only) for prerequisites.

### What's here

| Item | Purpose |
|---|---|
| `model.bim` | The `pbip-cloud` semantic model. The installer fixes `SourceMode` to the Lakehouse, drops the Dataverse, Resource Graph and Defender live paths, and reads users from `copilot_org_data`. |
| `Agent Monitor.Report/` | The PBIR report, unchanged. The `CY24SU10` base theme is copied from the M365 Usage template. |

### Blank on DataHub App data

- **Knowledge sources** (names) and **SharePoint agents**: these come from Dataverse sweeps the
  DataHub App doesn't run.
- **Shadow AI device drill-down**: the DataHub App lands per-day totals, not per-device rows.
- **Shadow AI** pages need the Defender source.
- **Last used**: Resource Graph's agent resources don't carry it, so no agent is judged unused.

Source: [ai-datalab/Agent-Monitor](https://github.com/ai-datalab/Agent-Monitor) at `e0871ce`, under
the MIT licence. See [NOTICE](NOTICE).
