import type { DataTable } from "@microsoft/fabric-visuals-core";
import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import { daxString } from "@/lib/dax-filters";
import { unfiltered } from "@/lib/filter-profiles";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import studyQuery from "./study.dax?raw";
import scorecardQuery from "./scorecard.dax?raw";
import trendQuery from "./trend.dax?raw";
import costsQuery from "./costs.dax?raw";
import trendSpec from "./trend.json";
import costsSpec from "./costs.json";

const connection = "bo";
const filters = unfiltered("business outcomes use the source model's saved study window and cohorts, not the AI activity filters.");
const columns = (names: readonly string[]): ColumnMetadataMap =>
    Object.fromEntries(names.map(name => [`[${name}]`, { name, displayName: name }]));
function threshold(query: string, minimum: number) {
    if (!Number.isInteger(minimum) || minimum < 5 || minimum > 1000) throw new Error("Business outcomes needs a minimum group size from 5 to 1000.");
    return query.replace("/*MINIMUM*/5", String(minimum));
}
export function outcomeStudy() {
    return { connection, filters, query: studyQuery, columnMetadata: columns(["Study", "Source", "Data Kind", "Go Live", "Baseline Months", "Followup Months", "Observed Months", "Studies", "KPIs"]) };
}
export function outcomeScorecard(minimum: number, comparison = false) {
    return {
        connection, filters,
        query: threshold(scorecardQuery, minimum).replace("/*COMPARE*/FALSE()", comparison ? "TRUE()" : "FALSE()"),
        columnMetadata: columns(["KPI Id", "KPI", "Unit", "Direction", "Scope", "Value Basis", "Agent Rate", "Peer Rate", "Uplift", "Estimated Value", "Protected"]),
    };
}
export function outcomeTrend(kpiId: string, minimum: number) {
    if (!kpiId || kpiId.length > 200) throw new Error("Choose an outcome KPI from the connected model.");
    return {
        connection, filters, query: threshold(trendQuery, minimum).replace('/*KPI*/""', daxString(kpiId)),
        columnMetadata: columns(["Month", "Period", "Cohort", "Rate"]), vegaLiteSpec: trendSpec as VisualizationSpec,
    };
}
export function outcomeCosts(minimum: number) {
    return {
        connection, filters, query: threshold(costsQuery, minimum),
        columnMetadata: columns(["Kind", "Cost"]), vegaLiteSpec: costsSpec as VisualizationSpec,
    };
}

export interface OutcomeKpi {
    id: string;
    name: string;
    unit: string;
    direction: string;
    scope: string;
    basis: string;
    agentRate: number | null;
    peerRate: number | null;
    uplift: number | null;
    value: number | null;
    protected: boolean;
}
export function outcomeKpis(table: DataTable): OutcomeKpi[] {
    const position = (name: string) => {
        const index = table.columns.findIndex(column => column.name === name);
        if (index < 0) throw new Error(`Business outcomes is missing ${name}. Check the outcome model contract.`);
        return index;
    };
    const fields = ["KPI Id", "KPI", "Unit", "Direction", "Scope", "Value Basis", "Agent Rate", "Peer Rate", "Uplift", "Estimated Value", "Protected"] as const;
    const at = fields.map(position);
    const seen = new Set<string>();
    return table.rows.map(row => {
        const text = (i: number) => {
            const value = row[at[i]];
            if (typeof value !== "string") throw new Error(`Business outcomes has an invalid ${fields[i]}.`);
            return value;
        };
        const numeric = (i: number) => {
            const value = row[at[i]];
            if (value === null) return null;
            if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Business outcomes has an invalid ${fields[i]}.`);
            return value;
        };
        const id = text(0);
        if (!id || seen.has(id)) throw new Error("Business outcomes has a missing or duplicate KPI ID.");
        seen.add(id);
        if (typeof row[at[10]] !== "boolean") throw new Error("Business outcomes has an invalid protection flag.");
        return { id, name: text(1), unit: text(2), direction: text(3), scope: text(4), basis: text(5),
            agentRate: numeric(6), peerRate: numeric(7), uplift: numeric(8), value: numeric(9), protected: row[at[10]] === true };
    });
}
