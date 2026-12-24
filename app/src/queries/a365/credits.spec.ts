//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

// @vitest-environment node
import { describe, expect, it } from "vitest";
import { creditsSummary } from "./credits-summary";
import { creditsWeekly } from "./credits-weekly";
import { creditsServices } from "./credits-services";
import { creditsByGroup } from "./credits-by-group";
import summaryRows from "./credits-summary.rows.json";
import weeklyRows from "./credits-weekly.rows.json";
import serviceRows from "./credits-services.rows.json";
import groupRows from "./credits-by-group.rows.json";

// Captured read-only from A365 Core. Group and nonstandard service labels
// were anonymized; numeric values are unchanged.
const fixtures = [
    { factory: creditsSummary, rows: summaryRows },
    { factory: creditsWeekly, rows: weeklyRows },
    { factory: creditsServices, rows: serviceRows },
    { factory: creditsByGroup, rows: groupRows },
];

describe("A365 credits query contracts", () => {
    it.each(fixtures)("uses dh and the exact captured column names: $factory.name", ({ factory, rows }) => {
        const source = factory();
        expect(source.connection).toBe("dh");
        expect(Object.keys(source.columnMetadata).sort()).toEqual(Object.keys(rows[0]).sort());
        expect(source.query).not.toContain("/*SERVICES*/");
        expect(source.query).toContain("MAX ( 5, [Min Group Size Value] )");
        expect(source.query).not.toMatch(/Allowance Used|Credit Limit Breach Rate|Agent Cost|Cowork Cost|Studio/i);
        for (const key of ["licence", "audience", "agentTypes", "agentNames"] as const) {
            expect(source.filters[key]).toHaveProperty("reason");
        }
    });

    it.each(fixtures)("intersects an escaped, deduplicated service selection: $factory.name", ({ factory }) => {
        const query = factory({ services: ['Cowork', 'WorkIQ', 'quoted "service"', 'Cowork'] }).query;
        expect(query).toContain("KEEPFILTERS(TREATAS(");
        expect(query).toContain("'a365_consumption_person_day'[ServiceName]");
        expect(query.match(/"Cowork"/g)).toHaveLength(1);
        expect(query).toContain('"quoted ""service"""');
        expect(factory({ services: [] }).query).toBe(factory().query);
    });

    it("groups only on supported Core columns and makes top-40 ties deterministic", () => {
        const query = creditsByGroup({ groupBy: "function" }).query;
        expect(query).not.toContain("'a365_person_map'[Organization]");
        expect(query).toContain("'a365_person_map'[FunctionType]");
        expect(query).toMatch(/\[@Credits\], DESC,\s*'a365_person_map'\[FunctionType\], ASC/);
        expect(query).toContain("ORDER BY [Credits] DESC, [Group] ASC");
    });

    it("changes only chart encoding when switching metric, without repricing export cost", () => {
        for (const factory of [creditsWeekly, creditsServices, creditsByGroup]) {
            const credits = factory({ lens: "credits" });
            const cost = factory({ lens: "cost" });
            expect(cost.query).toBe(credits.query);
            expect(JSON.stringify(cost.vegaLiteSpec)).toContain('"title":"Export cost (USD)"');
            expect(JSON.stringify(factory().vegaLiteSpec)).toContain('"title":"Copilot credits"');
        }
    });

    it("reconciles weekly totals and leaves suppressed service contributions out of breakdowns", () => {
        const summary = summaryRows[0];
        expect(weeklyRows.reduce((sum, row) => sum + row["[Credits]"], 0)).toBeCloseTo(summary["[Credits Used]"], 5);
        expect(weeklyRows.reduce((sum, row) => sum + row["[Cost]"], 0)).toBeCloseTo(summary["[Total Cost]"], 6);
        expect(serviceRows.reduce((sum, row) => sum + row["[Credits]"], 0)).toBeLessThan(summary["[Credits Used]"]);
        expect(serviceRows.reduce((sum, row) => sum + row["[Cost]"], 0)).toBeLessThan(summary["[Total Cost]"]);
        expect(serviceRows.every(row => row["[Users]"] >= 5)).toBe(true);
        expect(summary["[Blended Rate]"]).toBeCloseTo(summary["[Total Cost]"] / summary["[Credits Used]"], 10);
        expect(summary["[Limited Users]"]).toBeLessThanOrEqual(summary["[Consuming Users]"]);
        expect(serviceRows.reduce((sum, row) => sum + (row["[Users]"] ?? 0), 0)).toBeGreaterThan(summary["[Consuming Users]"]);
    });
});
