// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compile } from "vega-lite";
import { parse, View, type Scene, type SceneItem } from "vega";
import type { TopLevelSpec } from "vega-lite";
import type { QueryTable } from "@microsoft/fabric-app-data";
import { toDataTable } from "@/lib/to-data-table";
import { outcomeCosts, outcomeKpis, outcomeScorecard, outcomeTrend } from "./index";
import scorecard from "./__fixtures__/scorecard.json";
import suppressed from "./__fixtures__/suppressed.json";
import trend from "./__fixtures__/trend.json";
import costs from "./__fixtures__/costs.json";

// Captured from the supplied source model's sample study via fabric-app-data.
describe("business outcome query contracts", () => {
    it("keeps comparison opt-in and protects parameter boundaries", () => {
        expect(outcomeScorecard(5).query).toContain("VAR Compare = FALSE()");
        expect(outcomeScorecard(7, true).query).toContain("VAR Minimum = 7");
        expect(outcomeScorecard(7, true).query).toContain("VAR Compare = TRUE()");
        expect(outcomeTrend('a"b', 5).query).toContain('TREATAS({"a""b"}');
        expect(() => outcomeTrend("", 5)).toThrow("Choose an outcome KPI");
        for (const minimum of [0, 4, 5.5, 1001, NaN]) expect(() => outcomeScorecard(minimum)).toThrow();
    });

    it("reads exact SDK columns and preserves negative and protected results", () => {
        const metadata = outcomeScorecard(5, true).columnMetadata;
        const rows = outcomeKpis(toDataTable(scorecard as QueryTable, metadata));
        expect(rows.find(row => row.id === "pipeline_value")?.uplift).toBeLessThan(0);
        expect(rows.find(row => row.id === "opps_created")?.value).toBe(773386.005);
        const protectedRows = outcomeKpis(toDataTable(suppressed as QueryTable, metadata));
        expect(protectedRows.length).toBe(rows.length);
        for (const row of protectedRows) {
            expect(row.protected).toBe(true);
            expect([row.agentRate, row.peerRate, row.uplift, row.value]).toEqual([null, null, null, null]);
        }
        expect(() => outcomeKpis(toDataTable({ ...scorecard, columns: scorecard.columns.slice(1) } as QueryTable, metadata))).toThrow("missing KPI Id");
    });
});

async function marks(factory: ReturnType<typeof outcomeTrend> | ReturnType<typeof outcomeCosts>, fixture: QueryTable, marktype: string) {
    const table = toDataTable(fixture, factory.columnMetadata);
    const values = table.rows.map(row => Object.fromEntries(table.columns.map((column, i) => [column.name, row[i]])));
    const spec = { ...factory.vegaLiteSpec, width: 720, height: 320, data: { values } } as TopLevelSpec;
    const view = new View(parse(compile(spec).spec), { renderer: "none" });
    await view.runAsync();
    const items: SceneItem[] = [];
    function walk(node: Scene | SceneItem) {
        const scene = node as Scene;
        if (scene.marktype === marktype && scene.role === "mark") items.push(...scene.items as SceneItem[]);
        for (const item of (scene.items ?? []) as (Scene | SceneItem)[]) if ((item as Scene).items) walk(item);
    }
    walk((view.scenegraph() as Scene & { root: Scene }).root);
    await view.finalize();
    return items;
}

describe("business outcome visual geometry", () => {
    it("plots each observed cohort-month at distinct dates with visible points", async () => {
        const points = await marks(outcomeTrend("opps_created", 5), trend as QueryTable, "symbol");
        expect(points).toHaveLength(trend.rows.length);
        expect(new Set(points.map(point => point.x)).size).toBe(18);
        for (const point of points) {
            expect(Number.isFinite(point.x)).toBe(true);
            expect(Number.isFinite(point.y)).toBe(true);
            expect(point.bounds.x2).toBeGreaterThan(point.bounds.x1);
            expect(point.bounds.y2).toBeGreaterThan(point.bounds.y1);
        }
    });
    it("draws recorded costs without inventing an actual-cost series", async () => {
        const bars = await marks(outcomeCosts(5), costs as QueryTable, "rect");
        expect(bars).toHaveLength(costs.rows.length);
        expect(costs.rows.map(row => row[0])).toEqual(["Assumed"]);
        for (const bar of bars) {
            expect(bar.bounds.x2).toBeGreaterThan(bar.bounds.x1);
            expect(bar.bounds.y2).toBeGreaterThan(bar.bounds.y1);
        }
    });
});
