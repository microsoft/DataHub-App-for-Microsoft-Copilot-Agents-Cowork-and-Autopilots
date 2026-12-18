// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { useMemo, useState, type ReactNode } from "react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { QueryError, QueryLoading } from "@/components/query-states";
import { SegmentedControl } from "@/components/segmented-control";
import { useSummaryQuery, useTableQuery, type TableResult } from "@/hooks/use-table-query";
import { readNumber, type SummaryRow } from "@/lib/summary-row";
import { assetInventory, assetSummary, assetUseCases } from "@/queries/a365";
import { DisplayTable } from "./explorer";
import { format, prettyDate } from "./dashboard-format";
import { ExperienceTag, Metric } from "./dashboard-visuals";

type Row = DataTable["rows"][number];
type AssetView = "all" | "agents" | "autopilots" | "duplicates";

const views: readonly { id: AssetView; label: string }[] = [
    { id: "all", label: "All" }, { id: "agents", label: "Agents" },
    { id: "autopilots", label: "Autopilots" }, { id: "duplicates", label: "Possible duplicates" },
];
const ALL_CASES = "";

function columnIndex(table: DataTable, name: string) {
    return table.columns.findIndex(column => column.name === name);
}

/** Inventory rows for a view. A possible duplicate is an agent name with more than one copy; Autopilot copies are personal. */
function assetRows(table: DataTable, view: AssetView): Row[] {
    const type = columnIndex(table, "Type"), copies = columnIndex(table, "Copies");
    return table.rows.filter(row => view === "all"
        || (view === "autopilots" ? row[type] === "Autopilot" : row[type] === "Agent")
            && (view !== "duplicates" || Number(row[copies]) > 1));
}

/** Use cases by their shown attributed sessions, largest first. */
function caseNames(table: DataTable): string[] {
    const name = columnIndex(table, "Use case"), sessions = columnIndex(table, "Attributed sessions");
    const totals = new Map<string, number>();
    for (const row of table.rows) totals.set(String(row[name]), (totals.get(String(row[name])) ?? 0) + Number(row[sessions] ?? 0));
    return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key);
}

/** The agents behind one use case, without the use case column; every pair when no use case is picked. */
function caseAgents(table: DataTable, useCase: string): DataTable {
    if (useCase === ALL_CASES) return table;
    const name = columnIndex(table, "Use case");
    return {
        ...table,
        columns: table.columns.filter((_, index) => index !== name),
        rows: table.rows.filter(row => row[name] === useCase).map(row => row.filter((_, index) => index !== name)),
    };
}

function Figures({ row, inventory }: { row?: SummaryRow; inventory?: DataTable }) {
    const rows = inventory?.rows;
    const agents = inventory && assetRows(inventory, "agents").length;
    const duplicates = inventory && assetRows(inventory, "duplicates").length;
    const share = readNumber(row, "[Unlisted Share]");
    if (!row || !rows) return <QueryLoading className="min-h-[96px]" />;
    return <section className="dh-band" data-size={4} aria-label="Key figures">
        <Metric value={agents} title="Agents in use" experience="agents" detail="Named agents with enough people to show, not Autopilots" />
        <Metric value={duplicates} title="Possible duplicates" experience="agents" detail="Agent names with more than one copy" />
        <Metric value={readNumber(row, "[Autopilot People]")} title="Autopilot people" experience="autopilot"
            detail="Each person has their own Autopilot copy" />
        <Metric value={readNumber(row, "[Unlisted People]")} title="Not in the agent list" experience="agents"
            detail={share == null ? "People using agents the export can't name" : `${format(share, "percent")} of agent sessions`} />
    </section>;
}

function Inventory({ result, row }: { result: TableResult; row?: SummaryRow }) {
    const [view, setView] = useState<AssetView>("all");
    const table = result.table;
    const shown = useMemo<TableResult>(() => table ? { ...result, table: { ...table, rows: assetRows(table, view) } } : result,
        [result, table, view]);
    const people = table ? Math.max(0, columnIndex(table, "People")) : 0;
    const halves = row?.["[Later From]"] ? `People trend compares ${prettyDate(row["[Later From]"])} – ${prettyDate(row["[Last]"])} with ${
        prettyDate(row["[First]"])} – ${prettyDate(row["[Earlier To]"])}.` : "People trend needs more than one data day.";
    return <section id="assets">
        <div className="dh-line"><h2>Agent and Autopilot inventory</h2><ExperienceTag experience="agents" /><ExperienceTag experience="autopilot" /></div>
        <p>One row per agent name. Copies are agent IDs with the same name. Open a row for all its figures.</p>
        <div className="dh-line">
            <SegmentedControl label="Show" options={views} value={view} onChange={setView} className="dh-toggle" />
        </div>
        {table && !shown.table?.rows.length ? <p role="status">No {views.find(item => item.id === view)?.label.toLowerCase()} for this selection.</p>
            : <DisplayTable key={table ? view : "loading"} result={shown} title="Agent and Autopilot inventory" initialSort={people} />}
        <small className="dh-guidance">{halves} Autopilot copies are personal, so they aren't duplicates. Version is blank in the export,
            so copies match by name only.</small>
    </section>;
}

function UseCases() {
    const result = useTableQuery(assetUseCases);
    const [useCase, setUseCase] = useState(ALL_CASES);
    const table = result.table;
    const names = useMemo(() => table ? caseNames(table) : [], [table]);
    const picked = names.includes(useCase) ? useCase : ALL_CASES;
    const shown = useMemo<TableResult>(() => table ? { ...result, table: caseAgents(table, picked) } : result, [result, table, picked]);
    const shareIndex = shown.table ? columnIndex(shown.table, "Share of use case") : -1;
    const covered = picked && shown.table ? shown.table.rows.reduce((sum, row) => sum + Number(row[shareIndex] ?? 0), 0) : undefined;
    const sessions = shown.table ? Math.max(0, columnIndex(shown.table, "Attributed sessions")) : 0;
    return <section id="asset-use-cases">
        <div className="dh-line"><h2>Agents behind each use case</h2><ExperienceTag experience="agents" /></div>
        <p>Pick a use case to see which agents account for its attributed sessions.</p>
        <div className="dh-line">
            <label>Use case<select aria-label="Use case" value={picked} onChange={e => setUseCase(e.target.value)}>
                <option value={ALL_CASES}>All use cases</option>
                {names.map(name => <option key={name}>{name}</option>)}
            </select></label>
        </div>
        <DisplayTable key={table ? `case:${picked}` : "loading"} result={shown} title={picked ? `Agents behind ${picked}` : "Agents behind each use case"} initialSort={sessions} />
        {covered != null && <small className="dh-guidance" role="status">The agents shown account for {format(covered, "percent")} of this use case's
            attributed sessions. The rest are in groups below the minimum size.</small>}
    </section>;
}

/** Agent assets: an inventory with copies, reach and trend, the agents behind each use case and what the exports can't show yet. */
export function AgentAssets({ cowork }: { cowork: ReactNode }) {
    const summary = useSummaryQuery(assetSummary);
    const inventory = useTableQuery(assetInventory);
    if (summary.error) return <QueryError message={summary.error} onRetry={summary.refetch} />;
    return <>
        <Figures row={summary.row} inventory={inventory.table} />
        <Inventory result={inventory} row={summary.row} />
        <UseCases />
        <section id="asset-cowork">
            <div className="dh-line"><h2>Skills and plugins in Cowork</h2><ExperienceTag experience="cowork" /></div>
            <p>The Cowork export shows the share of tasks that used a skill or plugin, not which one.</p>
            {cowork}
        </section>
        <section id="asset-gaps">
            <h2>Not in the exports yet</h2>
            <ul className="dh-list">
                <li>Skill and plugin names, and use per skill or plugin. These need the Business Analytics MCP Cowork skill and plugin views.</li>
                <li>Personal and unpublished skills.</li>
                <li>Which agent called another agent.</li>
                <li>Agent versions. Copies match by name, so same-name copies can still differ.</li>
                <li>History before the export's first date{summary.row?.["[First]"] ? ` (${prettyDate(summary.row["[First]"])})` : ""}.</li>
            </ul>
        </section>
    </>;
}
