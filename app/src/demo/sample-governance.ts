import { samples, type RecordRow, dateRange, groups, literals, nameOf, peopleById, project, selectedActivity, sum, unique } from "./sample-data";
import { nativeDate } from "./sample-consumption";

/**
 * Governance answers from the synthetic Resource Graph and Defender exports in
 * samples/governance, read against the same Agent 365 registry sample, so the
 * registry flags, the Resource Graph panel and Shadow AI agree with each other.
 */
type Row = Record<string, string>;
const source = samples.governance;
const yes = (value: string | undefined) => /^(true|yes|1)$/i.test(value ?? "");
const count = (value: string | undefined) => Number(value || 0);
const latest = (rows: readonly Row[], field: string) => rows.filter(row => row[field] === rows.map(r => r[field]).sort().at(-1));

const config = latest(source.arg_agent_config, "SnapshotDate");
const foundry = latest(source.arg_foundry_resources, "SnapshotDate");
const detailById = new Map(latest(source.arg_agent_detail, "SnapshotDate").map(row => [row.AgentResourceId, row]));
const titled = (test: (row: Row) => boolean) => new Set(config.filter(row => row.TitleId && test(row)).map(row => row.TitleId));
const noSignIn = titled(row => yes(row.NoSignIn) && !yes(row.IsQuarantined));
const webSearch = titled(row => yes(row.WebSearchEnabled));
/** Resource Graph's owner check per registry Title ID: Active, Disabled or Not found. */
const graphOwner = new Map(config.filter(row => row.TitleId)
    .map(row => [row.TitleId, detailById.get(row.AgentResourceId)?.OwnerAccount ?? ""]));

const PRIORITY: Record<string, number> = {
    "No sign-in required": 3, "Owner has left": 3, "No owner on record": 2, "Org-wide with org data": 2, "Shared, no recorded use": 1,
};
const SCOPE_ORDER: Record<string, number> = { "Whole organisation": 1, "Specific people or groups": 2, "Not shared": 3 };
const ACCESS_ORDER: Record<string, number> = { "Organisation content": 1, "Uploaded files only": 2, "None declared": 3 };
const OWNER_ORDER: Record<string, number> = { "Owner active": 1, "Owner disabled": 2, "Owner not found": 3, "No owner on record": 4 };
const GRAPH_OWNER: Record<string, string> = { Active: "Owner active", Disabled: "Owner disabled", "Not found": "Owner not found" };

export function sampleGovernanceRows(query: string, columns: readonly string[]): unknown[][] | undefined {
    const names = columns.map(nameOf);
    const has = (...keys: string[]) => keys.every(key => names.includes(key));
    const output = (...records: RecordRow[]) => project(columns, records);

    // Model requirement probes: the demo model has every Governance column.
    if (/^EVALUATE TOPN\(0, SELECTCOLUMNS\('Agents 365'/.test(query)) return [];
    if (has("Configured Agents", "Agent Status")) return resourceGraphSummary(query, output);
    if (has("Tools Watched", "Tools Found")) return output(shadowSummary());
    if (has("Tool", "Layer", "Posture")) return output(...shadowTools());
    if (has("Probe", "Run At")) return output(...latest(source.defender_status, "RunAt").sort((a, b) => a.Probe.localeCompare(b.Probe))
        .map(row => ({ Probe: row.Probe, Status: row.Status, Source: row.Source, Rows: count(row.Rows), Message: row.Message, "Run At": row.RunAt })));
    if (has("Resource", "Projects", "Network")) return output(...foundryInventory(query));

    const governed = has("Needs Review", "Tenant Agents") || has("Sharing Scope", "Data Access", "Unused Agents")
        || has("Owner Status", "Agents") || has("Flags", "Priority");
    if (!governed) return undefined;
    const registry = selectedRegistry(query);
    const tenant = registry.filter(agent => agent["Created in"] && agent["Created in"].toLowerCase() !== "not available");
    const live = tenant.filter(agent => !yes(agent["Is Blocked"]));
    const used = new Set(selectedActivity(query).filter(row => row.audience === "Agents").map(row => row.agent));
    const users = (agent: Row) => unique(selectedActivity(query).filter(row => row.audience === "Agents" && row.agent === agent["Agent name"]), row => row.user);
    const flags = (agent: Row) => live.includes(agent) ? [
        ...(noSignIn.has(agent["Title ID"]) ? ["No sign-in required"] : []),
        ...(["Owner disabled", "Owner not found"].includes(owner(agent)) ? ["Owner has left"] : []),
        ...(owner(agent) === "No owner on record" ? ["No owner on record"] : []),
        ...(scope(agent) === "Whole organisation" && access(agent) === "Organisation content" ? ["Org-wide with org data"] : []),
        ...(scope(agent) !== "Not shared" && !used.has(agent["Agent name"]) ? ["Shared, no recorded use"] : []),
    ] : [];

    if (has("Needs Review", "Tenant Agents")) {
        const flagged = (flag: string) => tenant.filter(agent => flags(agent).includes(flag)).length;
        return output({
            "Tenant Agents": tenant.length, "Needs Review": tenant.filter(agent => flags(agent).length).length,
            "No Sign In": flagged("No sign-in required"), "Owner Left": flagged("Owner has left"), "No Owner": flagged("No owner on record"),
            "Org Wide Org Data": flagged("Org-wide with org data"), "Shared Unused": flagged("Shared, no recorded use"),
            "Org Wide": tenant.filter(agent => scope(agent) === "Whole organisation").length,
            "Owners Checked": tenant.filter(agent => OWNER_ORDER[owner(agent)] <= 3).length,
            "Seen In Use": live.filter(agent => used.has(agent["Agent name"])).length,
        });
    }
    if (has("Sharing Scope", "Data Access", "Unused Agents")) {
        const unused = (values: Row[]) => values.filter(agent => !used.has(agent["Agent name"])).length;
        if (query.includes("WebSearchEnabled")) return output(...groups(live.filter(agent => webSearch.has(agent["Title ID"])), scope)
            .map(([scopeName, values]) => ({ "Scope Order": SCOPE_ORDER[scopeName] ?? 4, "Sharing Scope": scopeName, "Access Order": 5,
                "Data Access": "Public web", Agents: values.length, "Unused Agents": unused(values) })));
        return output(...groups(live, agent => `${scope(agent)}|${access(agent)}`).map(([key, values]) => {
            const [scopeName, accessName] = key.split("|");
            return { "Scope Order": SCOPE_ORDER[scopeName] ?? 4, "Sharing Scope": scopeName, "Access Order": ACCESS_ORDER[accessName] ?? 4,
                "Data Access": accessName, Agents: values.length, "Unused Agents": unused(values) };
        }).sort((a, b) => a["Scope Order"] - b["Scope Order"] || a["Access Order"] - b["Access Order"]));
    }
    if (has("Owner Status", "Agents")) return output(...groups(live, owner)
        .map(([status, values]) => ({ "Status Order": OWNER_ORDER[status] ?? 5, "Owner Status": status, Agents: values.length }))
        .sort((a, b) => a["Status Order"] - b["Status Order"]));
    const queue = tenant.filter(agent => flags(agent).length).map(agent => ({
        Agent: agent["Agent name"], "Registry Id": agent["Title ID"], Type: agent["Agent type (A365)"], Creator: agent["Agent creator"],
        "Sharing Scope": scope(agent), "Data Access": access(agent), Users: users(agent), "Owner Account": owner(agent),
        "Flag Count": flags(agent).length, Priority: sum(flags(agent), flag => PRIORITY[flag] ?? 0), Flags: flags(agent).join("; "),
    })).sort((a, b) => b.Priority - a.Priority || b["Flag Count"] - a["Flag Count"] || b.Users - a.Users
        || a.Agent.localeCompare(b.Agent) || a["Registry Id"].localeCompare(b["Registry Id"]));
    return output(...queue.map(row => ({ ...row, Total: queue.length })));
}

function selectedRegistry(query: string): Row[] {
    const selectedNames = literals(query, "Agents 365", "Agent name");
    const selectedTypes = literals(query, "Agents 365", "Agent Type Label");
    return samples.agents.filter(agent => (!selectedNames || selectedNames.includes(agent["Agent name"]))
        && (!selectedTypes || selectedTypes.includes(agent["Agent type (A365)"])));
}
function scope(agent: Row) {
    return agent.Availability === "Everyone" ? "Whole organisation" : /specific/i.test(agent.Availability) ? "Specific people or groups" : "Not shared";
}
function access(agent: Row) {
    return yes(agent["Can read OneDrive and Sharepoint items"]) || yes(agent["Can extend to Graph connector"]) ? "Organisation content"
        : yes(agent["Contains uploaded files"]) ? "Uploaded files only" : "None declared";
}
/** The registry's check against the people list, falling back to Resource Graph's where the registry has no account to check. */
function owner(agent: Row) {
    if (agent["Agent creator source"].toLowerCase() === "unattributed" || !agent["Agent creator"]) return "No owner on record";
    const upn = agent["Agent creator UPN"].toLowerCase();
    if (!upn) return GRAPH_OWNER[graphOwner.get(agent["Title ID"]) ?? ""] ?? "Not checked";
    const person = peopleById.get(upn);
    return !person ? "Owner not found" : person.active ? "Owner active" : "Owner disabled";
}

function resourceGraphSummary(query: string, output: (...records: RecordRow[]) => unknown[][]) {
    const live = selectedRegistry(query).filter(agent => agent["Created in"] && agent["Created in"].toLowerCase() !== "not available" && !yes(agent["Is Blocked"]));
    const open = (row: Row) => !yes(row.IsQuarantined);
    const status = (probe: string) => latest(source.arg_status.filter(row => row.Probe === probe), "SnapshotDate")[0]?.Status ?? null;
    const publicFoundry = foundry.filter(row => yes(row.PublicNetwork));
    return output({
        "Configured Agents": config.length, "Matched Agents": config.filter(row => row.TitleId).length,
        "No Sign In": live.filter(agent => noSignIn.has(agent["Title ID"])).length,
        "No Sign In Configured": config.filter(row => yes(row.NoSignIn) && open(row)).length,
        "Web Search": live.filter(agent => webSearch.has(agent["Title ID"])).length,
        "Web Search Configured": config.filter(row => yes(row.WebSearchEnabled) && open(row)).length,
        "Foundry Resources": foundry.length, "Foundry Public": publicFoundry.length,
        "Foundry Public Projects": publicFoundry.filter(row => yes(row.IsProject)).length,
        "Agent Status": status("arg_agent_config"), "Foundry Status": status("arg_foundry_resources"),
    });
}

const postures = new Map(source.defender_ai_watchlist.map(row => [row.Tool, row.Posture || "Not reviewed"]));
const posture = (tool: string) => postures.get(tool) ?? "Not reviewed";
const lastDay = (window: string) => latest(source.defender_shadow_ai_daily.filter(row => row.Window === window), "Day");
const installed = latest(source.defender_ai_installed, "SnapshotDate");
const cloud = latest(source.defender_cloud_discovery_ai, "SnapshotDate");

function shadowSummary(): RecordRow {
    const watched = source.defender_ai_watchlist.filter(row => row.Posture !== "Sanctioned");
    const present = (rows: Row[]) => rows.filter(row => count(row.Devices) > 0).map(row => row.Tool);
    const unsanctioned = (tools: string[]) => new Set(tools.filter(tool => tool && posture(tool) !== "Sanctioned")).size;
    const found = unsanctioned([...present(lastDay("30d")), ...present(installed), ...cloud.map(row => row.WatchlistTool)]);
    const totals = latest(source.defender_shadow_ai_totals_daily.filter(row => row.Window === "30d" && row.Layer === "Any"), "Day");
    const working = source.defender_status.some(row => ["ok", "empty"].includes(row.Status));
    return {
        "Tools Watched": watched.length, "Unsanctioned Tools": watched.filter(row => row.Posture === "Unsanctioned").length,
        "Tools Found": found, "Tools This Week": unsanctioned(present(lastDay("7d"))),
        Devices: sum(totals, row => count(row.Devices)), Users: sum(totals, row => count(row.Users)),
        "Cloud Users": Math.max(0, ...cloud.filter(row => row.Posture !== "Sanctioned").map(row => count(row.Users))),
        Status: !source.defender_status.length ? "Not connected" : !working ? "Connected, no access" : `${found} of ${watched.length} watched tools found`,
    };
}

function shadowTools(): RecordRow[] {
    const rows = [
        ...lastDay("30d").map(row => ({ Tool: row.Tool, Layer: row.Layer, Posture: posture(row.Tool), Devices: count(row.Devices), Users: count(row.Users) as number | null })),
        ...installed.map(row => ({ Tool: row.Tool, Layer: "Installed", Posture: posture(row.Tool), Devices: count(row.Devices), Users: null })),
        ...cloud.map(row => ({ Tool: row.WatchlistTool || row.AppName, Layer: "Cloud Discovery",
            Posture: ["Sanctioned", "Unsanctioned"].includes(row.Posture) ? row.Posture : "Not reviewed", Devices: count(row.Devices), Users: count(row.Users) })),
    ];
    return groups(rows, row => `${row.Tool}|${row.Layer}|${row.Posture}`)
        .map(([, values]) => ({ ...values[0], Devices: Math.max(...values.map(row => row.Devices)),
            Users: values.some(row => row.Users !== null) ? Math.max(...values.map(row => row.Users ?? 0)) : null }))
        .filter(row => row.Posture !== "Sanctioned")
        .sort((a, b) => a.Layer.localeCompare(b.Layer) || b.Devices - a.Devices || (b.Users ?? 0) - (a.Users ?? 0) || a.Tool.localeCompare(b.Tool));
}

function foundryInventory(query: string): RecordRow[] {
    const range = dateRange(query, "'Reporting Date'[Date]") ?? dateRange(query);
    const basis = /amortized/i.test(literals(query, "Azure Cost Basis", "Cost Basis")?.[0] ?? "") ? "AmortizedCost" : "ActualCost";
    const spend = samples.consumption.AzureSolutionSpend;
    const covered = new Set(spend.map(row => row.SubscriptionId));
    const inside = spend.filter(row => !range || nativeDate(row.UsageDate) >= range.from && nativeDate(row.UsageDate) <= range.to);
    return foundry.filter(row => !yes(row.IsProject)).map(account => {
        const id = account.ResourceId.toLowerCase();
        const rows = inside.filter(row => row.ResourceId.toLowerCase() === id || row.ResourceId.toLowerCase().startsWith(`${id}/`));
        return {
            Resource: account.ResourceName, Kind: account.Kind || account.ResourceType, "Resource Group": account.ResourceGroup,
            Subscription: account.SubscriptionId, Projects: foundry.filter(row => yes(row.IsProject) && row.AccountId.toLowerCase() === id).length,
            Network: yes(account.PublicNetwork) ? "Public" : "Private", "Cost Export": covered.has(account.SubscriptionId) ? "Covered" : "Not covered",
            Cost: rows.length ? sum(rows, row => Number(row[basis] || 0)) : null,
        };
    }).sort((a, b) => (b.Cost ?? -Infinity) - (a.Cost ?? -Infinity) || a.Resource.localeCompare(b.Resource));
}
