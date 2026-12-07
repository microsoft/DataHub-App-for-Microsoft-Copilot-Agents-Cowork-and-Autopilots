import { describe, expect, it } from "vitest";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { TENANT_DEFAULT_RANGE } from "@/lib/filters";
import { POLICY_MEMBERS, TREND_WEEK } from "@/queries/adoption";
import { rangeEnd, trendCompleteTo, trendWeeks, wholeWeekRows, withPopulation } from "./use-trend-weeks";

// 1 June 2026 is a Monday.
const trend: DataTable = {
    columns: [{ name: TREND_WEEK }, { name: "Used Cowork" }],
    rows: [
        ["2026-06-01T00:00:00", 5],
        ["2026-06-08T00:00:00", 9],
        ["2026-06-15T00:00:00", 12],
        ["2026-06-22T00:00:00", 3],
    ],
};

describe("rangeEnd", () => {
    it("is the date filter's fixed last day, and nothing when it runs to the last day loaded", () => {
        expect(rangeEnd({ preset: "custom", from: "2026-06-01", to: "2026-06-30" })).toBe("2026-06-30");
        expect(rangeEnd(TENANT_DEFAULT_RANGE)).toBeUndefined();
        expect(rangeEnd(undefined)).toBeUndefined();
    });
});

describe("trendCompleteTo", () => {
    it("stops the day before the last day loaded, which is never complete", () => {
        expect(trendCompleteTo(undefined, "2026-06-24")).toBe("2026-06-23");
        expect(trendCompleteTo("2026-06-30", "2026-06-24")).toBe("2026-06-23");
        expect(trendCompleteTo("2026-06-24", "2026-06-24")).toBe("2026-06-23");
    });

    it("stops at the date filter's end when that comes first", () => {
        expect(trendCompleteTo("2026-06-14", "2026-06-24")).toBe("2026-06-14");
    });

    it("knows nothing until the last day loaded is known", () => {
        expect(trendCompleteTo("2026-06-14", undefined)).toBeUndefined();
    });
});

describe("trendWeeks", () => {
    it("runs Monday to Sunday, dropping a part week at either end", () => {
        expect(trendWeeks("2026-06-03", "2026-06-23")).toEqual({ from: "2026-06-08", to: "2026-06-21" });
        expect(trendWeeks("2026-06-01", "2026-06-21")).toEqual({ from: "2026-06-01", to: "2026-06-21" });
    });

    it("is undefined when no whole week fits or either end is unknown", () => {
        expect(trendWeeks("2026-06-03", "2026-06-10")).toBeUndefined();
        expect(trendWeeks(undefined, "2026-06-21")).toBeUndefined();
        expect(trendWeeks("2026-06-01", undefined)).toBeUndefined();
    });
});

describe("wholeWeekRows", () => {
    it("keeps only the weeks wholly inside the span", () => {
        const kept = wholeWeekRows(trend, { from: "2026-06-08", to: "2026-06-21" });
        expect(kept.columns).toBe(trend.columns);
        expect(kept.rows).toEqual([trend.rows[1], trend.rows[2]]);
    });

    it("keeps nothing without a span, a week column or a dated week", () => {
        expect(wholeWeekRows(trend, undefined).rows).toEqual([]);
        expect(wholeWeekRows({ ...trend, columns: [{ name: "Week" }, { name: "Used Cowork" }] }, { from: "2026-06-01", to: "2026-06-28" }).rows).toEqual([]);
        expect(wholeWeekRows({ ...trend, rows: [[null, 4]] }, { from: "2026-06-01", to: "2026-06-28" }).rows).toEqual([]);
    });
});

describe("withPopulation", () => {
    const population: DataTable = {
        columns: [{ name: TREND_WEEK }, { name: POLICY_MEMBERS, displayName: "Policy members" }],
        rows: [
            ["2026-06-15", 44],
            ["2026-06-22", 46],
            ["2026-06-29", 50],
        ],
    };

    it("adds each week's policy members, blank before the first snapshot", () => {
        const merged = withPopulation(trend, population);
        expect(merged.columns.map((column) => column.name)).toEqual([TREND_WEEK, "Used Cowork", POLICY_MEMBERS]);
        expect(merged.columns[2]).toBe(population.columns[1]);
        expect(merged.rows.map((row) => row[2])).toEqual([null, null, 44, 46]);
    });

    it("leaves the trend alone without a readable population", () => {
        expect(withPopulation(trend, undefined)).toBe(trend);
        expect(withPopulation(trend, { ...population, columns: [{ name: TREND_WEEK }, { name: "Members" }] })).toBe(trend);
        expect(withPopulation({ ...trend, columns: [{ name: "Week" }, { name: "Used Cowork" }] }, population).rows[0]).toHaveLength(2);
    });
});
