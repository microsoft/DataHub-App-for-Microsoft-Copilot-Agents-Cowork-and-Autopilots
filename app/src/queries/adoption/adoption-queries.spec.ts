//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { defaultFilters, type FilterState } from "@/lib/filters";
import {
    activationByOrg,
    activationSummary,
    adoptionCoworkHours,
    adoptionSummary,
    adoptionSummarySpuw,
    adoptionTrend,
    adoptionTrendPopulation,
    adoptionTrendWindow,
    habitSummary,
    habitTrend,
    habitTrendMonths,
    inactiveNotMeasuredFor,
    POLICY_MEMBERS,
    trendHeatmap,
    trendHeatmapHeadline,
} from "./index";
import { liveColumns } from "./live-columns.fixture";

const modules = [
    { name: "activationSummary", factory: activationSummary, columns: liveColumns.activationSummary },
    {
        name: "activationSummary (cowork)",
        factory: () => activationSummary({ cowork: true }),
        columns: liveColumns.activationSummaryCowork,
    },
    { name: "activationByOrg", factory: activationByOrg, columns: liveColumns.activationByOrg },
    {
        name: "activationByOrg (cowork population)",
        factory: () => activationByOrg({ cohort: "cowork", population: true }),
        columns: liveColumns.activationByOrgCowork,
    },
    { name: "adoptionSummary", factory: adoptionSummary, columns: liveColumns.adoptionSummary },
    { name: "adoptionSummarySpuw", factory: adoptionSummarySpuw, columns: liveColumns.adoptionSummarySpuw },
    { name: "adoptionCoworkHours", factory: adoptionCoworkHours, columns: liveColumns.adoptionCoworkHours },
    { name: "adoptionTrend", factory: adoptionTrend, columns: liveColumns.adoptionTrend },
    {
        name: "adoptionTrend (cowork)",
        factory: () => adoptionTrend({ cowork: true }),
        columns: liveColumns.adoptionTrendCowork,
    },
    { name: "adoptionTrendPopulation", factory: adoptionTrendPopulation, columns: liveColumns.adoptionTrendPopulation },
    { name: "adoptionTrendWindow", factory: adoptionTrendWindow, columns: liveColumns.adoptionTrendWindow },
    { name: "habitSummary", factory: habitSummary, columns: liveColumns.habitSummary },
    { name: "habitTrend", factory: habitTrend, columns: liveColumns.habitTrend },
    { name: "trendHeatmap", factory: trendHeatmap, columns: liveColumns.trendHeatmap },
    { name: "trendHeatmapHeadline", factory: trendHeatmapHeadline, columns: liveColumns.trendHeatmapHeadline },
];

/** Characters `ColumnDef.name` strips from the original DAX column name. */
function cleanColumnName(original: string): string {
    return original.replace(/[.[\]\\"']/g, "");
}

/** Every `field` reference anywhere in a Vega-Lite spec. */
function collectFields(node: unknown, found: Set<string> = new Set()): Set<string> {
    if (Array.isArray(node)) {
        node.forEach((item) => collectFields(item, found));
    } else if (node && typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
            if (key === "field" && typeof value === "string") {
                found.add(value);
            } else if (key === "fold" && Array.isArray(value)) {
                value.forEach((item) => typeof item === "string" && found.add(item));
            } else {
                collectFields(value, found);
            }
        }
    }
    return found;
}

/** Names a spec's own transforms introduce, which never come from the query. */
function collectDerivedFields(node: unknown, found: Set<string> = new Set()): Set<string> {
    if (Array.isArray(node)) {
        node.forEach((item) => collectDerivedFields(item, found));
    } else if (node && typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
            if (key === "as") {
                if (typeof value === "string") found.add(value);
                if (Array.isArray(value)) {
                    value.forEach((item) => typeof item === "string" && found.add(item));
                }
            } else {
                collectDerivedFields(value, found);
            }
        }
    }
    return found;
}

describe("adoption query contract", () => {
    it.each(modules)("$name covers exactly the columns the model returns", ({ factory, columns }) => {
        const { columnMetadata } = factory();
        expect(Object.keys(columnMetadata).sort()).toEqual([...columns].sort());
    });

    it.each(modules)("$name derives ColumnDef names by the documented rule", ({ factory }) => {
        const { columnMetadata } = factory();
        for (const [original, def] of Object.entries(columnMetadata)) {
            expect(def.name).toBe(cleanColumnName(original));
        }
    });

    it.each(modules)("$name targets the bound connection", ({ factory }) => {
        expect(factory().connection).toBe("vl");
    });

    it.each(modules)("$name ships a non-empty DAX query", ({ factory }) => {
        const raw = factory().query;
        // `trim()` treats U+FEFF as whitespace, so the BOM has to be checked on
        // the raw string — it survives Vite's ?raw import and would otherwise be
        // sent to the query service as part of the statement.
        expect(raw.charCodeAt(0)).not.toBe(0xfeff);
        expect(raw.trim()).toMatch(/^(EVALUATE|DEFINE)\b/);
        expect(raw).toContain("EVALUATE");
    });
});

describe("adoption spec field references", () => {
    const specModules = [
        { name: "activationByOrg", factory: () => activationByOrg({ cohort: "copilot" }) },
        { name: "activationByOrg (agents)", factory: () => activationByOrg({ cohort: "agents" }) },
        {
            name: "activationByOrg (cowork population)",
            factory: () => activationByOrg({ cohort: "cowork", population: true }),
        },
        { name: "adoptionTrend", factory: () => adoptionTrend() },
        { name: "adoptionTrend (hours)", factory: () => adoptionTrend({ measure: "hours" }) },
        { name: "adoptionTrend (cowork users)", factory: () => adoptionTrend({ measure: "users", cowork: true }) },
        { name: "adoptionTrend (cowork per user)", factory: () => adoptionTrend({ cowork: true }) },
        { name: "adoptionTrend (cowork sessions)", factory: () => adoptionTrend({ measure: "sessions", cowork: true }) },
        { name: "adoptionTrend (cowork hours)", factory: () => adoptionTrend({ measure: "hours", cowork: true }) },
        { name: "habitTrend", factory: () => habitTrend() },
        { name: "habitTrend (count)", factory: () => habitTrend({ scale: "count" }) },
        { name: "trendHeatmap", factory: () => trendHeatmap() },
        { name: "trendHeatmap (active days)", factory: () => trendHeatmap({ metric: "activeDays" }) },
        { name: "trendHeatmap (hours)", factory: () => trendHeatmap({ metric: "expertHours" }) },
        { name: "trendHeatmap (sessions)", factory: () => trendHeatmap({ metric: "sessions" }) },
    ];

    it.each(specModules)("$name only references columns the query returns", ({ factory }) => {
        const { columnMetadata, vegaLiteSpec } = factory();
        const available = new Set(Object.values(columnMetadata).map((def) => def.name));
        const derived = collectDerivedFields(vegaLiteSpec);

        for (const field of collectFields(vegaLiteSpec)) {
            if (derived.has(field)) continue;
            expect(available, `unknown field "${field}"`).toContain(field);
        }
    });

    it("leaves no unsubstituted placeholders in the org spec", () => {
        const serialized = JSON.stringify(activationByOrg().vegaLiteSpec);
        expect(serialized).not.toMatch(/__[A-Z]+__/);
    });

    it("leaves no unsubstituted placeholders in the heatmap spec", () => {
        const serialized = JSON.stringify(trendHeatmap({ metric: "sessions" }).vegaLiteSpec);
        expect(serialized).not.toMatch(/__[A-Z]+__/);
    });

    // DAX returns dates as ISO strings. Vega-Lite's `timeUnit` does not parse
    // them, so every point collapses onto one x position and the marks render
    // with empty geometry - a failure no type check or unit test can see.
    // Dates must be converted with an explicit `toDate` calculate transform.
    it.each(specModules)("$name never relies on timeUnit to parse dates", ({ factory }) => {
        const serialized = JSON.stringify(factory().vegaLiteSpec);
        expect(serialized).not.toMatch(/"timeUnit"/);
    });

    it("derives the habit trend month with an explicit date conversion", () => {
        const spec = habitTrend().vegaLiteSpec as {
            transform: { calculate?: string; as?: string }[];
            encoding: { x: { field: string; type: string } };
        };
        const monthField = spec.encoding.x.field;

        expect(spec.encoding.x.type).toBe("temporal");
        expect(
            spec.transform.some(
                (step) => step.as === monthField && step.calculate?.includes("toDate("),
            ),
            `x field "${monthField}" must come from a toDate transform`,
        ).toBe(true);
    });

    it("stacks the habit trend with Power on top, matching the legend and ladder", () => {
        const spec = habitTrend().vegaLiteSpec as {
            transform: { calculate?: string; as?: string }[];
            encoding: {
                color: { field: string; sort: unknown; scale: { domain: string[]; range: string[] }; legend: { symbolLimit?: number } };
                order: { field: string; sort: string };
            };
        };
        const { color, order } = spec.encoding;

        expect(color.scale.domain).toEqual(["Power", "Habitual", "Developing", "Beginner", "Inactive"]);
        expect(color.sort).toBeNull();
        // The first stacked series sits on the baseline, so Inactive must rank lowest and Power highest.
        const rank = spec.transform.find((step) => step.as === order.field)?.calculate ?? "";
        expect(rank).toContain("['Inactive', 'Beginner', 'Developing', 'Habitual', 'Power']");
        expect(order.sort).toBe("ascending");
        // Without an explicit limit the library truncates a narrow legend to "…4 entries".
        expect(color.legend.symbolLimit).toBeGreaterThanOrEqual(color.scale.domain.length);
        // The theme fades areas to 60%, which would stop the fills matching the ladder's swatches.
        expect((spec as { config?: { area?: { fillOpacity?: number } } }).config?.area?.fillOpacity).toBe(1);
    });

    it("takes the ladder colours from the theme, Power first", () => {
        const colors = ["#111111", "#222222", "#333333", "#444444", "#555555"];
        const themed = habitTrend({ colors }).vegaLiteSpec as { encoding: { color: { scale: { range: string[] } } } };
        expect(themed.encoding.color.scale.range).toEqual(colors);

        const partial = habitTrend({ colors: colors.slice(0, 2) }).vegaLiteSpec as typeof themed;
        expect(partial.encoding.color.scale.range).not.toEqual(colors.slice(0, 2));
    });

    it("drops the colour legend when a single series is plotted", () => {
        const single = adoptionTrend({ measure: "sessions" }).vegaLiteSpec as { encoding: { color?: unknown } };
        expect(single.encoding.color).toBeUndefined();

        const multi = adoptionTrend().vegaLiteSpec as { encoding: { color?: unknown } };
        expect(multi.encoding.color).toBeDefined();
    });

    it("plots Cowork's own series under Cowork", () => {
        const folded = (params: Parameters<typeof adoptionTrend>[0]) =>
            (adoptionTrend(params).vegaLiteSpec as { transform: { fold?: string[] }[] }).transform.find(
                (step) => step.fold,
            )?.fold;

        expect(folded({ cowork: true })).toEqual(["Cowork"]);
        expect(folded({ measure: "users", cowork: true })).toEqual(["Used Cowork"]);
        expect(folded({ measure: "users", cowork: true, population: true })).toEqual(["Used Cowork", POLICY_MEMBERS]);
        expect(folded({ measure: "sessions", cowork: true })).toEqual(["All Sessions"]);
        expect(folded({ measure: "hours", cowork: true })).toEqual(["Hours"]);
        // Users is Cowork's alone; elsewhere it falls back to sessions per user.
        expect(folded({ measure: "users" })).toEqual(["Copilot Chat", "Agents", "Cowork", "Code", "Autopilot"]);
        expect(adoptionTrend({ cowork: true }).query).not.toBe(adoptionTrend().query);
    });

    it("draws the policy members line from the column the population query returns", () => {
        const trend = adoptionTrend({ measure: "users", cowork: true, population: true });
        const merged = { ...trend.columnMetadata, ...adoptionTrendPopulation().columnMetadata };
        const available = new Set(Object.values(merged).map((def) => def.name));
        const derived = collectDerivedFields(trend.vegaLiteSpec);
        for (const field of collectFields(trend.vegaLiteSpec)) {
            if (derived.has(field)) continue;
            expect(available, `unknown field "${field}"`).toContain(field);
        }

        const spec = trend.vegaLiteSpec as {
            encoding: { color: { sort: string[] } };
            layer: [unknown, { encoding: { tooltip: { title: string }[] } }];
        };
        expect(spec.encoding.color.sort).toEqual(["Used Cowork", POLICY_MEMBERS]);
        expect(spec.layer[1].encoding.tooltip[1].title).toBe("Who");
    });

    it("counts the distinct months in a habit trend result", () => {
        expect(habitTrendMonths([])).toBe(0);
        expect(
            habitTrendMonths([
                ["2026-05-01T00:00:00", "4 - Power", 3],
                ["2026-05-01T00:00:00", "0 - Inactive", 9],
            ]),
        ).toBe(1);
        expect(
            habitTrendMonths([
                ["2026-05-01T00:00:00", "4 - Power", 3],
                ["2026-06-01T00:00:00", "4 - Power", 4],
                [null, "4 - Power", 1],
            ]),
        ).toBe(2);
    });

    it("says Inactive isn't measured for unlicensed users, agents and Cowork", () => {
        const all = ["audience", "licence"] as const;
        const state = (audience: FilterState["audience"], licence: FilterState["licence"]): FilterState => ({
            ...defaultFilters,
            audience,
            licence,
        });
        expect(inactiveNotMeasuredFor(state("all", "all"), all)).toBeUndefined();
        expect(inactiveNotMeasuredFor(state("copilot", "licensed"), all)).toBeUndefined();
        expect(inactiveNotMeasuredFor(state("cowork", "all"), all)).toBe("Cowork");
        expect(inactiveNotMeasuredFor(state("agents", "all"), all)).toBe("Agents");
        expect(inactiveNotMeasuredFor(state("all", "unlicensed"), all)).toBe("unlicensed users");
        // A filter the destination doesn't offer can't narrow it.
        expect(inactiveNotMeasuredFor(state("cowork", "unlicensed"), [])).toBeUndefined();
    });

    it("does not let one variant's spec changes leak into the next", () => {
        adoptionTrend({ measure: "hours" });
        adoptionTrend({ measure: "users", cowork: true, population: true });
        const followUp = adoptionTrend().vegaLiteSpec as {
            transform: { fold?: string[] }[];
            encoding: { color?: unknown };
            layer: [unknown, { encoding: { tooltip: { title: string }[] } }];
        };
        expect(followUp.transform.find((step) => step.fold)?.fold).toEqual(["Copilot Chat", "Agents", "Cowork", "Code", "Autopilot"]);
        expect(followUp.encoding.color).toBeDefined();
        expect(followUp.layer[1].encoding.tooltip[1].title).toBe("Surface");
    });

    it("does not let one heatmap metric's spec changes leak into the next", () => {
        trendHeatmap({ metric: "sessions" });
        const followUp = trendHeatmap().vegaLiteSpec as unknown as {
            layer: [{ encoding: { color: { field: string } } }];
        };

        expect(followUp.layer[0].encoding.color.field).toBe("Active Users");
    });
});
