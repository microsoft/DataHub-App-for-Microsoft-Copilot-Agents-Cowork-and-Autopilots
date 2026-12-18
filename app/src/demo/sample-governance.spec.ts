import { describe, expect, it } from "vitest";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { governanceExposure, governancePublicWeb, governanceResourceGraph, governanceReviewQueue, governanceSummary, shadowAiStatus, shadowAiSummary, shadowAiTools } from "@/queries/governance";
import { foundryResourceSpend } from "@/queries/consumption";
import { syntheticQueryResult } from "./synthetic-model";

type Query = { query: string; columnMetadata?: ColumnMetadataMap };
function objects(source: Query) {
    const result = syntheticQueryResult(source.query, source.columnMetadata);
    if (result.status !== "success") throw Error(result.error.message);
    return result.table.rows.map(row => Object.fromEntries(result.table.columns.map((column, i) => [column.name.replace(/^.*\[/, "").replace(/\]$/, ""), row[i]])));
}

describe("synthetic governance exports", () => {
    it("matches Resource Graph agent configuration to the registry's Copilot Studio agents", () => {
        expect(objects(governanceResourceGraph())[0]).toMatchObject({
            "Configured Agents": 33, "Matched Agents": 31, "No Sign In": 3, "No Sign In Configured": 4,
            "Web Search": 6, "Web Search Configured": 7, "Foundry Resources": 15, "Foundry Public": 7, "Foundry Public Projects": 4, "Agent Status": "ok", "Foundry Status": "ok",
        });
    });

    it("flags no-sign-in agents first in the review queue and counts them in the summary", () => {
        const summary = objects(governanceSummary("registryOwnerFallback"))[0];
        const queue = objects(governanceReviewQueue("registryOwnerFallback"));
        expect(summary["No Sign In"]).toBe(3);
        expect(queue[0]).toMatchObject({ "Registry Id": "T_8110", Priority: 6, "Owner Account": "No owner on record" });
        expect(queue.filter(row => String(row.Flags).startsWith("No sign-in required")).map(row => row["Registry Id"]).sort()).toEqual(["T_2013", "T_8110", "T_8205"]);
        expect(queue[0].Flags).toMatch(/^No sign-in required/);
        expect(queue.every((row, i) => i === 0 || (queue[i - 1].Priority as number) >= (row.Priority as number))).toBe(true);
    });

    it("keeps public-web reach apart from declared data access", () => {
        expect(objects(governancePublicWeb()).map(row => row["Data Access"])).toEqual(["Public web"]);
        expect(objects(governanceExposure()).map(row => row["Scope Order"])).toEqual([...objects(governanceExposure()).map(row => row["Scope Order"])].sort());
    });

    it("reads Shadow AI from the watchlist, device activity and Cloud Discovery", () => {
        expect(objects(shadowAiSummary())[0]).toMatchObject({ "Tools Watched": 11, "Unsanctioned Tools": 3, "Tools Found": 9, Status: "9 of 11 watched tools found" });
        const tools = objects(shadowAiTools());
        expect(tools.some(row => row.Posture === "Sanctioned")).toBe(false);
        expect(new Set(tools.map(row => row.Layer))).toEqual(new Set(["Cloud Discovery", "Installed", "Network", "Ran"]));
        expect(objects(shadowAiStatus()).map(row => row.Status)).toEqual(["ok", "ok", "ok", "ok"]);
    });

    it("lists Foundry accounts with their projects and covered spend", () => {
        const rows = objects(foundryResourceSpend());
        expect(rows.find(row => row.Resource === "contoso-foundry-prod")).toMatchObject({ Projects: 2, Network: "Private", "Cost Export": "Covered" });
        expect(rows.find(row => row.Resource === "contoso-foundry-sandbox")).toMatchObject({ Network: "Public", "Cost Export": "Not covered", Cost: null });
    });
});
