import { describe, expect, it } from "vitest";
import { applyDaxFilters, dateBetween, treatAs } from "@/lib/dax-filters";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { m365ActivityFreshness } from "@/queries/freshness";
import { licenseCandidatesM365 } from "@/queries/licensing";
import {
    m365ByOrg, m365CopilotIndex, m365CopilotSummary, m365Status, m365SuiteDepth, m365Summary, m365WorkloadTrend, readM365Status,
} from "@/queries/work-patterns";
import { toSummaryRow } from "@/lib/summary-row";
import { syntheticQueryResult } from "./synthetic-model";
import { m365Activity } from "./sample-m365";

type Query = { query: string; columnMetadata?: ColumnMetadataMap };
function objects(source: Query, filters: string[] = []) {
    const result = syntheticQueryResult(applyDaxFilters(source.query, filters), source.columnMetadata);
    if (result.status !== "success") throw Error(result.error.message);
    return result.table.rows.map(row => Object.fromEntries(result.table.columns.map((column, i) => [column.name.replace(/^.*\[/, "").replace(/\]$/, ""), row[i]])));
}

describe("synthetic Microsoft 365 activity", () => {
    it("reads as loaded over the sample window", () => {
        const status = syntheticQueryResult(m365Status().query, m365Status().columnMetadata);
        if (status.status !== "success") throw Error(status.error.message);
        expect(readM365Status({ row: toSummaryRow(status.table), loaded: true })).toMatchObject({
            state: "ready", people: 170, firstDate: "2026-06-01", lastDate: "2026-08-31", concealed: false,
        });
        expect(objects(m365ActivityFreshness())[0]["Last Date"]).toBe("2026-08-31");
    });

    it("narrows to the filter bar's organization and dates", () => {
        const all = objects(m365Summary())[0];
        const org = treatAs("'Chat + Agent Org Data'[Organization]", ["Executive Office"]);
        const july = dateBetween("'Calendar'[Date]", "2026-07-01", "2026-07-31");
        const narrowed = objects(m365Summary(), [org, july])[0];
        expect(Number(narrowed["People Active"])).toBeLessThan(Number(all["People Active"]));
        expect(narrowed["Days Loaded"]).toBe(31);
        expect(Number(narrowed["Meetings Per Week"])).toBeGreaterThan(0);
        const weeks = objects(m365WorkloadTrend(), [july]).map(row => row["Week Start"]);
        expect(new Set(weeks)).toEqual(new Set(["2026-07-06", "2026-07-13", "2026-07-20"]));
    });

    it("sets Copilot users against everyone else and pools small groups", () => {
        const summary = objects(m365CopilotSummary())[0];
        expect(Number(summary["Copilot People"])).toBeGreaterThan(0);
        expect(Number(summary["Not Using"])).toBeGreaterThan(0);
        expect(objects(m365CopilotIndex()).length).toBeGreaterThan(0);
        const orgs = objects(m365ByOrg());
        expect(orgs.reduce((total, row) => total + Number(row["People Active"]), 0)).toBe(summary["M365 People"]);
        expect(orgs.every(row => row["Pooled Groups"] === 0 ? Number(row["People Active"]) >= 5 : row.Organization === "Smaller groups")).toBe(true);
        const depth = objects(m365SuiteDepth());
        expect(depth).toHaveLength(7);
        expect(depth.reduce((total, row) => total + Number(row.People), 0)).toBe(summary["M365 People"]);
    });

    it("gives license candidates their Microsoft 365 workloads per day", () => {
        const candidates = objects(licenseCandidatesM365());
        expect(candidates.length).toBeGreaterThan(0);
        const user = String(candidates[0].User);
        const days = m365Activity.filter(row => row.user === user);
        expect(candidates[0]["Workloads Per Day"]).toBeCloseTo(days.reduce((total, row) => total + row.workloads, 0) / days.length);
    });
});
