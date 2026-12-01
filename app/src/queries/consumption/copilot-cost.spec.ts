//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { syntheticQueryResult } from "@/demo/synthetic-model";
import { splitQueryParts } from "@/lib/query-parts";
import { COPILOT_COST_PARTS, copilotCostAggregates } from "./copilot-cost";

describe("Cost Management aggregates", () => {
    it("keeps the service, funding and balance grains separate", () => {
        const { query, columnMetadata } = copilotCostAggregates();
        expect(query).toContain("'Copilot Cost Service Usage'");
        expect(query).toContain("'Copilot Cost Funding Usage'");
        expect(query).toContain("'Copilot Cost Balance'");
        expect(query).toContain("UNION(ServiceRows, FundingRows, BalanceRows)");
        expect(Object.keys(columnMetadata)).toEqual([
            "[As Of]", "[Category]", "[Unit]", "[Consumed]", "[Purchased]", "[Remaining]",
        ]);
    });

    it("handles the empty connector response observed before data lands", () => {
        const parts = splitQueryParts({ columns: [], rows: [] }, COPILOT_COST_PARTS);
        for (const part of COPILOT_COST_PARTS) expect(parts[part].rows).toEqual([]);
    });

    it("does not invent preview aggregates in the synthetic sample", () => {
        const { query, columnMetadata } = copilotCostAggregates();
        const result = syntheticQueryResult(query, columnMetadata);
        expect(result.status).toBe("success");
        if (result.status === "success") expect(result.table.rows).toEqual([]);
    });
});
