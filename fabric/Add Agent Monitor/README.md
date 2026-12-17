# Agent Monitor for the DataHub App

Optional, Fabric only, off by default. A separate report covering agent inventory, risk,
connectors, flows, Foundry and Shadow AI. It reads the DataHub App's `arg_*` and `defender_*`
tables from the Lakehouse.

Use the installer: turn on **Agent configuration and Foundry** (Azure Resource Graph) and then
**Agent Monitor**. See [Agent Monitor](../../installer/README.md#agent-monitor-fabric-only) for prerequisites.

### What's here

| Item | Purpose |
|---|---|
| `model.bim` | The `pbip-cloud` semantic model. The installer fixes `SourceMode` to the Lakehouse, drops the Dataverse, Resource Graph and Defender live paths, and builds users from Resource Graph owners, with names from `copilot_org_data`. |
| `Agent Monitor.Report/` | The full report design from `template/Agent-Monitor.pbit`, without its four usage pages (Usage & popularity, Copilot interactions, Adoption & activity, Agent analytics). Five usage cards now show owners, agent flows and SharePoint sites, and the usage columns are dropped from three tables. |

### Blank on DataHub App data

- **Knowledge sources** (names) and **SharePoint agents**: these come from Dataverse sweeps the
  DataHub App doesn't run.
- **Shadow AI device drill-down**: the DataHub App lands per-day totals, not per-device rows.
- **Shadow AI** pages need the Defender source.
- **Last used**: Resource Graph's agent resources don't carry it, so no agent is judged unused.

Source: [Keithland89/Agent-Monitor](https://github.com/Keithland89/Agent-Monitor) at `4140ba3`, under
the MIT licence. See [NOTICE](NOTICE).
