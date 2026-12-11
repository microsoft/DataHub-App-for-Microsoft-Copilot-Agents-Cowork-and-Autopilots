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

type Row = Record<string, unknown>;

async function renderBars(spec: unknown, rows: Row[], columns: ColumnMetadataMap) {
    const values = rows.map((row) => Object.fromEntries(
        Object.entries(row).map(([name, value]) => [columns[name]?.name ?? name, value]),
    ));
    const sized = { ...(spec as object), width: 720, height: 420, data: { values } } as TopLevelSpec;
    const view = new View(parse(compile(sized).spec), { renderer: "none" });
    await view.runAsync();
    const bars: SceneItem[] = [];
    const walk = (node: Scene | SceneItem) => {
        const scene = node as Scene;
        if (scene.marktype === "rect") bars.push(...scene.items as SceneItem[]);
        for (const child of (scene.items ?? []) as (Scene | SceneItem)[]) {
            if ((child as Scene).marktype || (child as { items?: unknown }).items) walk(child);
        }
    };
    walk((view.scenegraph() as unknown as { root: Scene }).root);
    await view.finalize();
    return bars as Array<SceneItem & { datum: Row; width: number; height: number }>;
}

describe("A365 credit geometry from captured results", () => {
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
