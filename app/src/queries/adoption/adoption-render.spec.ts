//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

// @vitest-environment node

import { describe, expect, it } from "vitest";
import { compile } from "vega-lite";
import { parse, View, type Scene, type SceneItem } from "vega";
import "@/test/vega-formats";
import type { TopLevelSpec } from "vega-lite";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { activationByOrg } from "./activation-by-org";
import { adoptionTrend, POLICY_MEMBERS, type AdoptionTrendMeasure } from "./adoption-trend";
import { applyTrendHeatmapTheme, trendHeatmap, trendHeatmapMinWidth } from "./trend-heatmap";
import heatmapRows from "./__fixtures__/trend-heatmap.rows.json";

type Row = Record<string, string | number | boolean | null>;

interface Rect {
    datum: Row;
    fill?: string;
    width: number;
    height: number;
    bounds: { x1: number; y1: number; x2: number; y2: number };
}

async function renderRects(
    spec: unknown,
    rows: Row[],
    columnMetadata: ColumnMetadataMap,
    valueField: string,
    marktype = "rect",
    role = "mark",
    width = 600,
) {
    const rename = new Map(Object.entries(columnMetadata).map(([daxName, column]) => [daxName, column.name]));
    const values = rows.map((row) =>
        Object.fromEntries(Object.entries(row).map(([key, value]) => [rename.get(key) ?? key, value])),
    );

    const sized = { ...(spec as object), width, height: 320, data: { values } } as TopLevelSpec;
    const view = new View(parse(compile(sized).spec), { renderer: "none" });
    await view.runAsync();

    const rects: SceneItem[] = [];
    const walk = (node: Scene | SceneItem) => {
        const scene = node as Scene;
        if (scene.marktype === marktype && scene.role === role) rects.push(...(scene.items as SceneItem[]));
        for (const item of (scene.items ?? []) as (Scene | SceneItem)[]) {
            if ((item as Scene).marktype || (item as { items?: unknown }).items) walk(item);
        }
    };
    walk((view.scenegraph() as unknown as { root: Scene }).root);
    await view.finalize();

    return (rects as unknown as Rect[]).filter((rect) => rect.datum && valueField in rect.datum);
}

function expectDrawable(rects: Rect[], expectedCount: number) {
    expect(rects).toHaveLength(expectedCount);
    for (const { bounds, width, height } of rects) {
        for (const edge of [bounds.x1, bounds.y1, bounds.x2, bounds.y2]) {
            expect(Number.isFinite(edge)).toBe(true);
        }
        expect(bounds.x2).toBeGreaterThan(bounds.x1);
        expect(bounds.y2).toBeGreaterThan(bounds.y1);
        expect(width).toBeGreaterThan(0);
        expect(height).toBeGreaterThan(0);
    }
}

describe("adoption trend heatmap renders", () => {
    const rows = heatmapRows as Row[];

    it("draws one cell per organization and week", async () => {
        const { vegaLiteSpec, columnMetadata } = trendHeatmap();
        const rects = await renderRects(vegaLiteSpec, rows, columnMetadata, "Active Users");

        expectDrawable(rects, rows.length);
    });

    it("orders organizations by the selected metric total", async () => {
        const { vegaLiteSpec, columnMetadata } = trendHeatmap({ metric: "activeUsers" });
        const rects = await renderRects(vegaLiteSpec, rows, columnMetadata, "Active Users");

        const tops = new Map<string, number>();
        for (const rect of rects) {
            const organization = String(rect.datum["Chat + Agent Org DataOrganization"]);
            tops.set(organization, Math.min(tops.get(organization) ?? Infinity, rect.bounds.y1));
        }

        const byPosition = [...tops.entries()].sort((a, b) => a[1] - b[1]).map(([organization]) => organization);
        expect(byPosition).toEqual(["Finance", "Sales", "HR"]);
    });

    it("maps different metric values to different cell colours", async () => {
        const { vegaLiteSpec, columnMetadata } = trendHeatmap({ metric: "sessions" });
        const rects = await renderRects(vegaLiteSpec, rows, columnMetadata, "Sessions Per User");

        const min = rects.reduce((lowest, rect) =>
            (rect.datum["Sessions Per User"] as number) < (lowest.datum["Sessions Per User"] as number)
                ? rect
                : lowest,
        );
        const max = rects.reduce((highest, rect) =>
            (rect.datum["Sessions Per User"] as number) > (highest.datum["Sessions Per User"] as number)
                ? rect
                : highest,
        );

        expect(max.fill).toBeDefined();
        expect(min.fill).toBeDefined();
        expect(max.fill).not.toBe(min.fill);
    });

    it.each([
        { theme: "light", quiet: "#f5f5f5", strong: "#0f6cbd", text: "#242424", page: "#fafafa" },
        { theme: "dark", quiet: "#333333", strong: "#479ef5", text: "#ffffff", page: "#1f1f1f" },
    ])("labels the fullest and emptiest cells in the text colour that reads best in the $theme theme", async (colors) => {
        const { vegaLiteSpec, columnMetadata } = trendHeatmap({ metric: "activeUsers" });
        const spec = applyTrendHeatmapTheme(vegaLiteSpec, {
            quiet: colors.quiet,
            strong: colors.strong,
            quietText: colors.text,
            strongText: colors.page,
        });
        const labels = await renderRects(spec, rows, columnMetadata, "Active Users", "text");
        const values = labels.map((label) => label.datum["Active Users"] as number);

        expect(labels.find((label) => label.datum["Active Users"] === Math.max(...values))?.fill).toBe(colors.page);
        expect(labels.find((label) => label.datum["Active Users"] === Math.min(...values))?.fill).toBe(colors.text);
    });
});

describe("adoption trend heatmap at scale", () => {
    const rows = heatmapRows as Row[];
    const colors = { quiet: "#f5f5f5", strong: "#0f6cbd", quietText: "#242424", strongText: "#fafafa" };

    it("keeps a whole number in every cell of a half-year range at its minimum width", async () => {
        const { vegaLiteSpec, columnMetadata } = trendHeatmap();
        const spec = applyTrendHeatmapTheme(vegaLiteSpec, colors);
        const weeks = 28;
        const start = Date.UTC(2026, 3, 6);
        const long = Array.from({ length: weeks }, (_, week) =>
            ["Finance", "Sales"].map((organization, index) => ({
                ...rows[0],
                "Chat + Agent Org Data[Organization]": organization,
                "Chat + Agent Interactions (Audit Logs)[WeekStart]": new Date(start + week * 7 * 86_400_000)
                    .toISOString()
                    .slice(0, 19),
                "[Active Users]": index === 0 ? 12_345 : 950 + week,
            })),
        ).flat();
        const width = trendHeatmapMinWidth(weeks) - 176;
        const labels = (await renderRects(spec, long, columnMetadata, "Active Users", "text", "mark", width)) as unknown as {
            text: string;
        }[];
        const cells = await renderRects(spec, long, columnMetadata, "Active Users", "rect", "mark", width);

        expect(labels).toHaveLength(long.length);
        expect(labels.map((label) => label.text)).toContain("12.3K");
        for (const label of labels) expect(label.text).toMatch(/^\d[\d.,]*K?$/);
        for (const cell of cells) expect(cell.width).toBeGreaterThanOrEqual(30);
    });

    it("writes large counts compactly so they fit a cell", async () => {
        const { vegaLiteSpec, columnMetadata } = trendHeatmap();
        const spec = applyTrendHeatmapTheme(vegaLiteSpec, colors);
        const large = rows.map((row, index) => ({ ...row, "[Active Users]": index === 0 ? 12345 : 950 }));
        const labels = (await renderRects(spec, large, columnMetadata, "Active Users", "text")) as unknown as { text: string }[];

        expect(labels.map((label) => label.text)).toContain("12.3K");
        expect(labels.map((label) => label.text)).toContain("950");
    });

    it.each([
        { metric: "activeUsers" as const, field: "[Active Users]", values: [2, 3, 4] },
        { metric: "sessions" as const, field: "[Sessions Per User]", values: [1, 1.1, 1.2] },
    ])("labels each $metric legend tick once, never a rounded repeat", async ({ metric, field, values }) => {
        const { vegaLiteSpec, columnMetadata } = trendHeatmap({ metric });
        const spec = applyTrendHeatmapTheme(vegaLiteSpec, colors);
        const small = rows.map((row, index) => ({ ...row, [field]: values[index % values.length] }));
        const ticks = (await renderRects(spec, small, columnMetadata, "value", "text", "legend-label")) as unknown as {
            text: string;
        }[];
        const texts = ticks.map((tick) => tick.text);

        expect(texts.length).toBeGreaterThan(1);
        expect(new Set(texts).size).toBe(texts.length);
    });
});

describe("activation by organization renders", () => {
    it("draws organizations in the order given, so Other stays last", async () => {
        const { vegaLiteSpec, organization } = activationByOrg();
        const rows: Row[] = [
            { [organization]: "Sales", "All Active": 50, "All Inactive": 5 },
            { [organization]: "Finance", "All Active": 40, "All Inactive": 2 },
            { [organization]: "Other (3)", "All Active": 90, "All Inactive": 9 },
        ];
        const bars = await renderRects(vegaLiteSpec, rows, {}, "Signed");

        const tops = new Map<string, number>();
        for (const bar of bars) {
            const name = String(bar.datum[organization]);
            tops.set(name, Math.min(tops.get(name) ?? Infinity, bar.bounds.y1));
        }
        expect([...tops.entries()].sort((a, b) => a[1] - b[1]).map(([name]) => name)).toEqual(["Sales", "Finance", "Other (3)"]);
    });
});

describe("Cowork adoption trend renders", () => {
    interface Point {
        datum: Row;
        x: number;
        y: number;
    }
    const week = "Chat + Agent Interactions (Audit Logs)[WeekStart]";
    // As the stage passes them on: each week's policy members merged in, none before the first snapshot.
    const rows: Row[] = [
        { [week]: "2026-04-06T00:00:00", "[Used Cowork]": 12, "[Cowork]": 2.5, "[All Sessions]": 30, "[Hours]": 6.5, [POLICY_MEMBERS]: null },
        { [week]: "2026-04-13T00:00:00", "[Used Cowork]": 18, "[Cowork]": 2.2, "[All Sessions]": 40, "[Hours]": 8.1, [POLICY_MEMBERS]: 60 },
        { [week]: "2026-04-20T00:00:00", "[Used Cowork]": 21, "[Cowork]": 2.4, "[All Sessions]": 50, "[Hours]": 9.9, [POLICY_MEMBERS]: 64 },
    ];
    const points = async (measure: AdoptionTrendMeasure, population = false) => {
        const { vegaLiteSpec, columnMetadata } = adoptionTrend({ measure, cowork: true, population });
        const drawn = (await renderRects(vegaLiteSpec, rows, columnMetadata, "Sessions per user", "symbol")) as unknown as Point[];
        for (const point of drawn) {
            expect(Number.isFinite(point.x)).toBe(true);
            expect(Number.isFinite(point.y)).toBe(true);
        }
        return drawn;
    };

    it("draws the people using Cowork each week, and policy members from the first snapshot", async () => {
        const drawn = await points("users", true);
        const users = drawn.filter((point) => point.datum.Surface === "Used Cowork");
        const members = drawn.filter((point) => point.datum.Surface === POLICY_MEMBERS);

        expect(users).toHaveLength(3);
        expect(members).toHaveLength(2);
        expect(Math.min(...members.map((point) => point.x))).toBeGreaterThan(Math.min(...users.map((point) => point.x)));
        // More people hold the policy than use it, so their line sits above.
        expect(Math.max(...members.map((point) => point.y))).toBeLessThan(Math.min(...users.map((point) => point.y)));
    });

    it("labels each week on its Monday, where its point sits", async () => {
        const { vegaLiteSpec, columnMetadata } = adoptionTrend({ measure: "users", cowork: true });
        // Only the week axis has dates for tick values.
        const labels = (await renderRects(vegaLiteSpec, rows, columnMetadata, "value", "text", "axis-label")).filter(
            (label) => (label.datum.value as unknown) instanceof Date,
        ) as unknown as { text: string }[];

        expect(labels.map((label) => label.text)).toEqual(["6 Apr", "13 Apr", "20 Apr"]);
    });

    it.each<AdoptionTrendMeasure>(["users", "sessionsPerUser", "sessions", "hours"])(
        "draws one point a week for %s",
        async (measure) => {
            const drawn = await points(measure);
            expect(drawn).toHaveLength(rows.length);
            expect(new Set(drawn.map((point) => point.x)).size).toBe(rows.length);
        },
    );
});
