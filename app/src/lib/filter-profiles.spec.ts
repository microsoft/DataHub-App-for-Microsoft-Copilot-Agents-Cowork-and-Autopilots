//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import {
    A365_CORE,
    A365_DASHBOARD,
    A365_TENANT_DEFAULT_DATES,
    CONSUMPTION_COWORK,
    CONSUMPTION_REPORTING,
    CONSUMPTION_STUDIO_AGENT,
    consumptionOrgAttribute,
    defaultProfile,
    EVALUATOR,
    FEEDBACK,
    LICENSE_ROSTER,
    groupNotFiltered,
    notApplied,
    REGISTRY,
    resolveFilters,
    unfiltered,
    VALUE_LENS,
    withRules,
} from "./filter-profiles";
import { defaultFilters, FILTER_KEYS, filterExpression, tenantDefaultDates, tenantDefaultFilters, type FilterState } from "./filters";

const ACTIVE: FilterState = {
    dateRange: { preset: "custom", from: "2026-01-01", to: "2026-03-31" },
    orgAttribute: "Organization",
    organizations: ["Sales"],
    licence: "licensed",
    audience: "copilot",
    agentTypes: ["Declarative"],
    agentNames: ["Helper"],
};

describe("resolveFilters", () => {
    it("gives every active filter on ValueLens as the report's own slicer would", () => {
        const { expressions, notFilteredBy } = resolveFilters(VALUE_LENS, ACTIVE, FILTER_KEYS);
        expect(expressions).toEqual(FILTER_KEYS.map((key) => filterExpression(ACTIVE, key)));
        expect(notFilteredBy).toEqual([]);
    });

    it("skips inactive filters and keys outside the destination", () => {
        const state: FilterState = { ...defaultFilters, organizations: ["Sales"] };
        expect(resolveFilters(REGISTRY, state, ["dateRange", "organizations"]).notFilteredBy).toEqual([
            { key: "organizations", reason: expect.stringMatching(/\.$/) },
        ]);
        expect(resolveFilters(REGISTRY, state, ["dateRange", "agentTypes"])).toEqual({
            expressions: [],
            notFilteredBy: [],
        });
    });

    it("reports what a profile can't take, in key order", () => {
        const { expressions, notFilteredBy } = resolveFilters(REGISTRY, ACTIVE, FILTER_KEYS);
        expect(expressions).toHaveLength(2);
        expect(notFilteredBy.map((item) => item.key)).toEqual(["dateRange", "organizations", "licence", "audience"]);
    });
});

describe("profiles", () => {
    it("filters A365 on verified calendar and person-map attributes only", () => {
        const result = resolveFilters(A365_CORE, ACTIVE, FILTER_KEYS);
        expect(result.expressions).toHaveLength(2);
        expect(result.expressions[0]).toContain("'Calendar'[Date]");
        expect(result.expressions[1]).toContain("'a365_person_map'[Organization]");
        expect(resolveFilters(A365_CORE, { ...ACTIVE, orgAttribute: "FunctionType" }, ["organizations"]).expressions[0]).toContain("[FunctionType]");
        const custom = resolveFilters(A365_CORE, { ...ACTIVE, orgAttribute: "officeLocation" }, ["organizations"]);
        expect(custom.expressions).toEqual([]);
        expect(custom.notFilteredBy[0].reason).toContain("no other org attribute is inferred");
        expect(resolveFilters(A365_CORE, tenantDefaultFilters, ["dateRange"]).expressions).toEqual([]);
    });
    it("narrows A365 by every org column at once, and only by the person map's own", () => {
        const both = { ...ACTIVE, orgFilters: { FunctionType: ['R"D'] } };
        expect(resolveFilters(A365_CORE, both, ["organizations"]).expressions).toEqual([
            "FILTER(ALL('a365_person_map'[Organization], 'a365_person_map'[FunctionType]), "
                + "'a365_person_map'[Organization] IN {\"Sales\"} && 'a365_person_map'[FunctionType] IN {\"R\"\"D\"})",
        ]);
        const extraOnly = { ...ACTIVE, organizations: [], orgFilters: { FunctionType: ["Sales"] } };
        expect(resolveFilters(A365_CORE, extraOnly, ["organizations"]).expressions).toEqual([
            "TREATAS({\"Sales\"}, 'a365_person_map'[FunctionType])",
        ]);
        const unknown = resolveFilters(A365_CORE, { ...ACTIVE, orgFilters: { officeLocation: ["Paris"] } }, ["organizations"]);
        expect(unknown.notFilteredBy[0].reason).toContain("no other org attribute is inferred");
    });
    it("gives the export dashboard the model's own default dates, licence flags and agent filters", () => {
        expect(resolveFilters(A365_DASHBOARD, tenantDefaultFilters, ["dateRange"]).expressions).toEqual([A365_TENANT_DEFAULT_DATES]);
        const { expressions, notFilteredBy } = resolveFilters(A365_DASHBOARD, ACTIVE, FILTER_KEYS);
        expect(expressions[0]).toContain("DATE(2026, 3, 31)");
        expect(expressions[2]).toMatch(/\[IsCopilotLicensed\] IN \{"true"/);
        expect(expressions.slice(3)).toEqual([
            expect.stringContaining("'a365_agent_dim'[CreatorType]"),
            expect.stringContaining("'a365_agent_dim'[AgentName]"),
        ]);
        expect(notFilteredBy.map((item) => item.key)).toEqual(["audience"]);
        const unlicensed = resolveFilters(A365_DASHBOARD, { ...ACTIVE, licence: "unlicensed" }, ["licence"]).expressions[0];
        expect(unlicensed).toContain("NOT ISBLANK");
        expect(unlicensed).toContain("NOT (");
    });
    it("projects custom org membership onto license inventory without treating it as dated activity", () => {
        const { expressions, notFilteredBy } = resolveFilters(
            LICENSE_ROSTER, { ...ACTIVE, orgAttribute: "CustomBand" }, ["dateRange", "organizations"],
        );
        expect(expressions).toHaveLength(1);
        expect(expressions[0]).toContain("'Org Attribute Source'[Attribute] = \"CustomBand\"");
        expect(expressions[0]).toContain("'Copilot Licensed'[UPN_Normalized]");
        expect(expressions[0]).not.toContain("REMOVEFILTERS");
        expect(notFilteredBy).toEqual([{ key: "dateRange", reason: expect.stringContaining("current snapshot") }]);
        expect(resolveFilters(LICENSE_ROSTER, defaultFilters, ["organizations"]).expressions).toEqual([]);
    });

    it("say for every filter either how it applies or why it can't", () => {
        for (const profile of [
            VALUE_LENS,
            FEEDBACK,
            REGISTRY,
            EVALUATOR,
            CONSUMPTION_REPORTING,
            CONSUMPTION_COWORK,
            CONSUMPTION_STUDIO_AGENT,
        ]) {
            const { expressions, notFilteredBy } = resolveFilters(profile, ACTIVE, FILTER_KEYS);
            expect(expressions.length + notFilteredBy.length).toBe(FILTER_KEYS.length);
            for (const { reason } of notFilteredBy) expect(reason).toMatch(/^\S.*\.$/);
        }
    });

    it("matches feedback to agents of the chosen type through the registry's names", () => {
        const { expressions } = resolveFilters(FEEDBACK, ACTIVE, ["agentTypes", "agentNames"]);
        expect(expressions[0]).toContain("'Agents 365'[Agent name]");
        expect(expressions[0]).toContain("'ProductFeedback'[AgentName]");
        expect(expressions[1]).toContain("'ProductFeedback'[AgentName]");
    });

    it("filters the Agent Evaluator's org data only where it holds the column", () => {
        const held = { evaluatorOrgAttributes: ["Organization", "CustomBand"] };
        expect(resolveFilters(EVALUATOR, ACTIVE, ["organizations"], held).expressions).toHaveLength(1);
        const [custom] = resolveFilters(EVALUATOR, { ...ACTIVE, orgAttribute: "CustomBand" }, ["organizations"], held).expressions;
        expect(custom).toContain(`[Attribute] = "CustomBand"`);
        expect(custom).toContain("'Chat + Agent Org Data'[Org Join Key]");
        expect(custom).not.toContain("[CustomBand]");
        const other = { ...ACTIVE, orgAttribute: "CostCenter" };
        expect(resolveFilters(EVALUATOR, other, ["organizations"], held).notFilteredBy).toHaveLength(1);
        expect(resolveFilters(EVALUATOR, ACTIVE, ["organizations"]).notFilteredBy[0].reason).toContain("still being checked");
    });

    it("leaves a model other than ValueLens unfiltered unless the query says how", () => {
        expect(defaultProfile("vl", "vl")).toBe(VALUE_LENS);
        expect(resolveFilters(defaultProfile("cc", "vl"), ACTIVE, FILTER_KEYS).expressions).toEqual([]);
    });

    it("builds profiles from shared reasons and overrides", () => {
        const none = unfiltered("it is fixed.");
        expect(resolveFilters(none, ACTIVE, FILTER_KEYS).notFilteredBy).toHaveLength(FILTER_KEYS.length);
        const dated = withRules(none, { dateRange: VALUE_LENS.dateRange });
        expect(resolveFilters(dated, ACTIVE, ["dateRange"]).expressions).toEqual([filterExpression(ACTIVE, "dateRange")]);
        expect(notApplied("why.")).toEqual({ reason: "why." });
    });
});

describe("Consumption Central's org filter", () => {
    it("names the attribute as the model does", () => {
        expect(consumptionOrgAttribute("Organization")).toBe("Organisation");
        expect(consumptionOrgAttribute("department")).toBe("Department");
        expect(consumptionOrgAttribute("costCentre")).toBe("Cost Center");
        expect(consumptionOrgAttribute("displayName")).toBe("User");
        expect(consumptionOrgAttribute("Squad")).toBe("Squad");
    });

    it("narrows people through the org attributes, never the page's Group by", () => {
        const [expression] = resolveFilters(CONSUMPTION_COWORK, ACTIVE, ["organizations"]).expressions;
        expect(expression).toContain("'Org Attribute Source'[Attribute] = \"Organisation\"");
        expect(expression).toContain("'Org'[UserPrincipalName]");
        expect(expression).not.toContain("'Group By'");
    });

    it("applies while the attributes load, and says so when the model lacks the one in use", () => {
        expect(resolveFilters(CONSUMPTION_COWORK, ACTIVE, ["organizations"], {}).expressions).toHaveLength(1);
        const held = { consumptionOrgAttributes: ["Organisation"] };
        expect(resolveFilters(CONSUMPTION_COWORK, ACTIVE, ["organizations"], held).expressions).toHaveLength(1);
        const missing = { consumptionOrgAttributes: ["Department"] };
        expect(resolveFilters(CONSUMPTION_COWORK, ACTIVE, ["organizations"], missing).notFilteredBy).toEqual([
            { key: "organizations", reason: "DataHub App has no organization for people." },
        ]);
    });
});

describe("groupNotFiltered", () => {
    it("says each reason once, with every filter it covers", () => {
        expect(
            groupNotFiltered([
                [{ key: "dateRange", reason: "a." }],
                undefined,
                [
                    { key: "organizations", reason: "a." },
                    { key: "dateRange", reason: "a." },
                    { key: "agentNames", reason: "b." },
                ],
            ]),
        ).toEqual([
            { keys: ["dateRange", "organizations"], reason: "a." },
            { keys: ["agentNames"], reason: "b." },
        ]);
    });
});

describe("resolveFilters under the tenant's default dates", () => {
    it("applies the window worked out in the query on ValueLens, whatever the options say", () => {
        for (const largeTenant of [true, false, undefined]) {
            const resolved = resolveFilters(VALUE_LENS, tenantDefaultFilters, FILTER_KEYS, { largeTenant });
            expect(resolved.expressions).toEqual([tenantDefaultDates()]);
            expect(resolved.notFilteredBy).toEqual([]);
        }
        expect(resolveFilters(FEEDBACK, tenantDefaultFilters, ["dateRange"]).expressions).toEqual([tenantDefaultDates()]);
    });

    it("keeps every date on Consumption Central and the Agent Evaluator, saying so only on a large tenant", () => {
        for (const profile of [CONSUMPTION_REPORTING, EVALUATOR]) {
            const large = resolveFilters(profile, tenantDefaultFilters, ["dateRange"], { largeTenant: true });
            expect(large.expressions).toEqual([]);
            expect(large.notFilteredBy).toHaveLength(1);
            expect(large.notFilteredBy[0].reason).toMatch(/^the default last 12 weeks follows Copilot activity, so .+ keeps every date until you choose a range\.$/);

            for (const largeTenant of [false, undefined]) {
                const small = resolveFilters(profile, tenantDefaultFilters, ["dateRange"], { largeTenant });
                expect(small).toEqual({ expressions: [], notFilteredBy: [] });
            }
        }
    });

    it("still applies a chosen range on Consumption Central and the Agent Evaluator", () => {
        expect(resolveFilters(CONSUMPTION_REPORTING, ACTIVE, ["dateRange"]).expressions[0]).toContain("'Reporting Date'[Date]");
        expect(resolveFilters(EVALUATOR, ACTIVE, ["dateRange"]).expressions[0]).toContain("'Calendar'[Date] >= DATE(2026, 1, 1)");
    });

    it("says a stage with its own period isn't filtered by the default only on a large tenant", () => {
        expect(resolveFilters(CONSUMPTION_COWORK, tenantDefaultFilters, ["dateRange"], { largeTenant: true }).notFilteredBy).toHaveLength(1);
        expect(resolveFilters(CONSUMPTION_COWORK, tenantDefaultFilters, ["dateRange"], { largeTenant: false }).notFilteredBy).toEqual([]);
    });
});
