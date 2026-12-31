//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compile, type TopLevelSpec } from "vega-lite";
import { parse, View, type Scene, type SceneItem } from "vega";
import "@/test/vega-formats";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { creditsWeekly } from "./credits-weekly";
import { creditsServices } from "./credits-services";
import { creditsByGroup } from "./credits-by-group";
import type { CreditLens } from "./credits-shared";
import weeklyRows from "./credits-weekly.rows.json";
import serviceRows from "./credits-services.rows.json";
import groupRows from "./credits-by-group.rows.json";
import { dashboardScatter, dashboardTrend, observations } from "./dashboard-charts";
import activityRows from "../consumption/__fixtures__/cowork-weekly.rows.json";

type Row = Record<string, unknown>;

function marks(view: View, kind: "rect" | "symbol" | "area" | "line") {
    const result: SceneItem[] = [];
    const walk = (node: Scene | SceneItem) => {
        const scene = node as Scene;
        if (scene.marktype === kind && scene.role === "mark") result.push(...scene.items as SceneItem[]);
        for (const child of (scene.items ?? []) as (Scene | SceneItem)[]) walk(child);
    };
    walk((view.scenegraph() as unknown as { root: Scene }).root);
    return result;
}

/** The text drawn on each labelled axis: across, then up. */
function axisLabels(view: View) {
    const result: string[][] = [];
    const walk = (node: Scene | SceneItem) => {
        const scene = node as Scene;
        if (scene.role === "axis-label") result.push((scene.items as unknown as { text: string }[]).map(item => item.text));
        for (const child of (scene.items ?? []) as (Scene | SceneItem)[]) walk(child);
    };
    walk((view.scenegraph() as unknown as { root: Scene }).root);
    return result;
}

async function drawScatter(chart: ReturnType<typeof dashboardScatter>, width: number, height: number) {
    const values = chart.data.rows.map(row => Object.fromEntries(chart.data.columns.map((col, i) => [col.name, row[i]])));
    const view = new View(parse(compile({ ...chart.spec, width, height, data: { values } } as TopLevelSpec).spec), { renderer: "none" });
    return view.runAsync();
}

async function renderBars(spec: unknown, rows: Row[], columns: ColumnMetadataMap) {
    const values = rows.map((row) => Object.fromEntries(
        Object.entries(row).map(([name, value]) => [columns[name]?.name ?? name, value]),
    ));
    const sized = { ...(spec as object), width: 720, height: 420, data: { values } } as TopLevelSpec;
    const view = new View(parse(compile(sized).spec), { renderer: "none" });
    await view.runAsync();
    const bars = marks(view, "rect");
    await view.finalize();
    return bars as Array<SceneItem & { datum: Row; width: number; height: number }>;
}

describe("A365 credit geometry from captured results", () => {
    it("colours a trend in its experience hue, but money stays teal", () => {
        const points = observations([["2026-09-07T00:00:00", 3], ["2026-09-14T00:00:00", 4]], 1);
        const colour = (style: "area" | "spend") =>
            (dashboardTrend(points, "People", String, false, style, undefined, "#c4501a").spec as { encoding: { color: { value: string } } }).encoding.color.value;
        expect(colour("area")).toBe("#c4501a");
        expect(colour("spend")).toBe("#0b6f79");
    });

    it.each(["area", "columns", "spend"] as const)("keeps %s in date order across months and preserves gaps", async style => {
        const rows = activityRows.map(row => [row["[Week Start]"], row["[Active Users]"]]);
        rows.splice(4, 1);
        const series = observations(rows.reverse(), 1);
        expect(series.at(-1)?.segment).toBeGreaterThan(0);
        const chart = dashboardTrend(series, "People", String, false, style);
        const values = chart.data.rows.map(row => Object.fromEntries(chart.data.columns.map((col, i) => [col.name, row[i]])));
        const spec = { ...chart.spec, width: 500, height: 136, data: { values } } as TopLevelSpec;
        const view = new View(parse(compile(spec).spec), { renderer: "none" });
        await view.runAsync();
        const points = marks(view, style === "area" ? "symbol" : "rect");
        expect(points.length).toBeGreaterThan(1);
        expect(points).toHaveLength(values.length);
        if (style === "area") {
            expect(marks(view, "area").length).toBe(values.length);
            expect(new Set(marks(view, "line").map(point => point.mark)).size).toBeGreaterThan(1);
        }
        const positions = new Map(points.map(p => [p.datum && "Timestamp" in p.datum ? p.datum.Timestamp : undefined, p.bounds.x1]));
        const peak = Math.max(...series.map(p => p.value));
        const tallest = Math.max(...points.map(point => point.bounds.height()));
        for (const [index, point] of points.entries()) {
            expect(point.bounds.width()).toBeGreaterThan(0);
            expect(point.bounds.height()).toBeGreaterThan(0);
            if (index) expect(positions.get(series[index].time)).toBeGreaterThan(positions.get(series[index - 1].time)!);
            if (style !== "area") expect(point.bounds.height() / tallest).toBeCloseTo(series[index].value / peak, 6);
        }
        view.finalize();
    });

    it("keeps each service's volume and spend paired when drawing a scatter plot", async () => {
        const metadata = creditsServices().columnMetadata;
        const table = { columns: Object.keys(serviceRows[0]).map(key => metadata[key]), rows: serviceRows.map(row => Object.values(row)) };
        const chart = dashboardScatter(table, 1, 2, true);
        const values = chart.data.rows.map(row => Object.fromEntries(chart.data.columns.map((col, i) => [col.name, row[i]])));
        const spec = { ...chart.spec, width: 400, height: 160, data: { values } } as TopLevelSpec;
        const view = new View(parse(compile(spec).spec), { renderer: "none" });
        await view.runAsync();
        const points = marks(view, "symbol");
        expect(points).toHaveLength(serviceRows.length);
        for (const point of points) {
            expect(point.bounds.height()).toBeGreaterThan(0);
            const datum = point.datum;
            if (!datum || !("Label" in datum)) throw new Error("Expected a labelled service");
            const row = serviceRows.find(r => r["[Service]"] === datum.Label);
            expect(datum).toMatchObject({ Vertical: row?.["[Cost]"], Horizontal: row?.["[Credits]"] });
        }
        view.finalize();
    });

    it("splits dots into named quarters at the medians, sized and labelled, and falls back below four dots", async () => {
        const table = {
            columns: [{ name: "Agent" }, { name: "People" }, { name: "Sessions" }, { name: "Per person" }],
            rows: [["A", 40, 400, 10], ["B", 5, 150, 30], ["C", 60, 120, 2], ["D", 8, 16, 2], ["E", 30, 600, 20], ["F", 12, 36, 3]],
        };
        const corners = ["Scale it", "Deepen use", "Promote", "Experiments"] as const;
        const colors = ["#7f215d", "#09b39d", "#f1963a", "#8793a3"];
        const chart = dashboardScatter(table, 1, 3, false, { corners, colors, size: 2 });
        expect(chart.quadrants?.counts).toEqual([2, 1, 1, 2]);
        const values = chart.data.rows.map(row => Object.fromEntries(chart.data.columns.map((col, i) => [col.name, row[i]])));
        const spec = { ...chart.spec, width: 560, height: 300, data: { values } } as TopLevelSpec;
        const view = new View(parse(compile(spec).spec), { renderer: "none" });
        await view.runAsync();
        const dots = marks(view, "symbol");
        expect(dots).toHaveLength(table.rows.length);
        const quarter = Object.fromEntries(dots.map(dot => [(dot.datum as Row).Label, (dot.datum as Row).Quadrant]));
        expect(quarter).toEqual({ A: "Scale it", B: "Promote", C: "Deepen use", D: "Experiments", E: "Scale it", F: "Experiments" });
        const area = (label: string) => dots.find(dot => (dot.datum as Row).Label === label)!.bounds.width();
        expect(area("E")).toBeGreaterThan(area("D"));
        expect(values.filter(row => row.Labelled).length).toBeGreaterThan(0);
        view.finalize();

        const few = dashboardScatter({ ...table, rows: table.rows.slice(0, 3) }, 1, 3, false, { corners, colors, size: 2 });
        expect(few.quadrants).toBeUndefined();
        expect(few.data.columns.map(col => col.name)).toEqual(["Label", "Horizontal", "Vertical"]);
    });

    it("labels a log axis and keeps dots clear of the quarter names", async () => {
        const table = {
            columns: [{ name: "Agent" }, { name: "People" }, { name: "Sessions" }],
            rows: [["A", 6, 9], ["B", 40, 120], ["C", 300, 900], ["D", 2500, 48000], ["E", 90, 30]],
        };
        const corners = ["Scale it", "Deepen use", "Promote", "Experiments"] as const;
        const height = 300;
        const chart = dashboardScatter(table, 1, 2, false,
            { corners, colors: ["#7f215d", "#09b39d", "#f1963a", "#8793a3"], size: 2, plot: { width: 560, height } });
        const values = chart.data.rows.map(row => Object.fromEntries(chart.data.columns.map((col, i) => [col.name, row[i]])));
        const spec = { ...chart.spec, width: 560, height, data: { values } } as TopLevelSpec;
        const view = new View(parse(compile(spec).spec), { renderer: "none" });
        await view.runAsync();
        for (const { bounds } of marks(view, "symbol")) {
            expect(bounds.y1).toBeGreaterThanOrEqual(18);
            expect(bounds.y2).toBeLessThanOrEqual(height - 18);
        }
        view.finalize();
        const layers = (chart.spec as unknown as { layer: { encoding: { x: { field?: string; axis: object }; y: { axis: object } } }[] }).layer;
        const { x, y } = layers.find(layer => layer.encoding.x?.field === "Horizontal")!.encoding;
        expect(x.axis).toMatchObject({ values: [10, 100, 1000] });
        expect(y.axis).toMatchObject({ values: [10, 100, 1000, 10000, 100000] });
    });

    it("leaves leftover groups out of the quarters and labels money on a log axis", async () => {
        const table = {
            columns: [{ name: "Agent" }, { name: "People" }, { name: "Cost USD" }],
            rows: [["A", 6, 9], ["B", 40, 120], ["C", 90, 150], ["D", 120, 200], ["Other", 9000, 90000], [null, 8000, 70000]],
        };
        const corners = ["Scale it", "Deepen use", "Promote", "Experiments"] as const;
        const chart = dashboardScatter(table, 1, 2, false, { corners, colors: ["#7f215d", "#09b39d", "#f1963a", "#8793a3"], size: 2 });
        const label = chart.data.columns.findIndex(col => col.name === "Label");
        expect(chart.data.rows.map(row => row[label])).toEqual(["A", "B", "C", "D"]);
        expect(chart.omitted).toEqual(["Other", "Not mapped"]);
        const view = await drawScatter(chart, 560, 300);
        expect(axisLabels(view)).toEqual([["5", "10", "20", "50", "100"], ["$10", "$20", "$50", "$100", "$200"]]);
        view.finalize();
    });

    it("spreads dots over a log axis when some of them cost nothing", async () => {
        const table = {
            columns: [{ name: "Service" }, { name: "Sessions" }, { name: "Cost USD" }],
            rows: [["A", 400, 0], ["B", 5000, 60000], ["C", 900, 12], ["D", 1200, 90], ["E", 300, 3], ["F", 2500, 700]],
        };
        const corners = ["Scale it", "Deepen use", "Promote", "Experiments"] as const;
        const height = 300;
        const chart = dashboardScatter(table, 1, 2, false,
            { corners, colors: ["#7f215d", "#09b39d", "#f1963a", "#8793a3"], size: 1, plot: { width: 560, height } });
        const view = await drawScatter(chart, 560, height);
        const centres = Object.fromEntries(marks(view, "symbol").map(({ bounds, datum }) => [(datum as Row).Label, (bounds.y1 + bounds.y2) / 2]));
        for (const [upper, lower] of [["B", "F"], ["F", "D"], ["D", "C"], ["C", "E"], ["E", "A"]])
            expect(centres[lower] - centres[upper]).toBeGreaterThan(10);
        expect(axisLabels(view)[1]).toEqual(["$0", "$10", "$100", "$1K", "$10K", "$100K"]);
        view.finalize();
    });

    it("labels thousands and money the same way on an even axis", async () => {
        const table = {
            columns: [{ name: "Agent" }, { name: "People" }, { name: "Cost USD" }],
            rows: [["A", 400, 9000], ["B", 900, 12000], ["C", 1200, 15000]],
        };
        const view = await drawScatter(dashboardScatter(table, 1, 2, false), 400, 160);
        const [across, up] = axisLabels(view);
        expect(across).toEqual(expect.arrayContaining(["0", "200", "1K"]));
        expect(up).toEqual(expect.arrayContaining(["$0", "$5K", "$10K"]));
        view.finalize();
    });

    it("keeps a single date and a flat run visible without drawing blank readings", async () => {
        const rows = activityRows.map(row => [row["[Week Start]"], row["[Active Users]"], row["[Prepaid Cost]"]]);
        expect(observations(rows.slice(0, 1), 2)).toEqual([]);
        const flat = rows.filter(row => row[1] === rows[7][1]);
        expect(flat.length).toBeGreaterThan(1);
        for (const dates of [rows.slice(0, 1), flat]) {
            const chart = dashboardTrend(observations(dates, 1), "People", String, false, "area");
            const values = chart.data.rows.map(row => Object.fromEntries(chart.data.columns.map((col, i) => [col.name, row[i]])));
            const spec = { ...chart.spec, width: 290, height: 136, data: { values } } as TopLevelSpec;
            const view = new View(parse(compile(spec).spec), { renderer: "none" });
            await view.runAsync();
            const points = marks(view, "symbol");
            expect(points).toHaveLength(dates.length);
            for (const { bounds } of points) {
                expect(bounds.x1).toBeGreaterThanOrEqual(0);
                expect(bounds.x2).toBeLessThanOrEqual(290);
                expect(bounds.height()).toBeGreaterThan(0);
            }
            view.finalize();
        }
    });

    it.each(["credits", "cost"] as CreditLens[])("plots real dates and proportional %s bars", async (lens) => {
        const source = creditsWeekly({ lens });
        const bars = await renderBars(source.vegaLiteSpec, weeklyRows, source.columnMetadata);
        const field = lens === "cost" ? "Cost" : "Credits";
        expect(bars).toHaveLength(weeklyRows.length);
        const largest = Math.max(...bars.map((bar) => Number(bar.datum[field])));
        const tallest = Math.max(...bars.map((bar) => bar.height));
        for (const bar of bars) {
            expect(Number.isFinite(Number(bar.datum.WeekDate))).toBe(true);
            expect(bar.bounds.width()).toBeGreaterThan(0);
            expect(bar.bounds.height()).toBeGreaterThan(0);
            expect(bar.height / tallest).toBeCloseTo(Number(bar.datum[field]) / largest, 7);
        }
    });

    it.each([
        { factory: creditsServices, rows: serviceRows, creditField: "Credits", costField: "Cost" },
        { factory: creditsByGroup, rows: groupRows, creditField: "Credits", costField: "Total Cost" },
    ])("draws correctly sized positive bars and retains true zeros: $factory.name", async ({ factory, rows, creditField, costField }) => {
        for (const lens of ["credits", "cost"] as const) {
            const source = factory({ lens });
            const field = lens === "cost" ? costField : creditField;
            const bars = await renderBars(source.vegaLiteSpec, rows, source.columnMetadata);
            expect(bars).toHaveLength(rows.length);
            const largest = Math.max(...bars.map((bar) => Number(bar.datum[field])));
            const widest = Math.max(...bars.map((bar) => bar.width));
            for (const bar of bars) {
                expect(Number.isFinite(bar.width)).toBe(true);
                expect(bar.bounds.height()).toBeGreaterThan(0);
                expect(bar.width / widest).toBeCloseTo(Number(bar.datum[field]) / largest, 7);
                if (Number(bar.datum[field]) > 0) expect(bar.bounds.width()).toBeGreaterThan(0);
                else expect(bar.width).toBe(0);
            }
        }
    });
});
