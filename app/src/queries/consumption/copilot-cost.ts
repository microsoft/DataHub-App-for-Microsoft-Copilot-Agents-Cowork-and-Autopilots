//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { unfiltered } from "@/lib/filter-profiles";
import { consumptionConnection } from "../shared";
import query from "./copilot-cost-aggregates.dax?raw";

export const COPILOT_COST_PARTS = ["Service", "Funding", "Balance"] as const;

const columnMetadata: ColumnMetadataMap = {
    "[As Of]": { name: "As Of", displayName: "Date" },
    "[Category]": { name: "Category", displayName: "Category" },
    "[Unit]": { name: "Unit", displayName: "Unit" },
    "[Consumed]": { name: "Consumed", displayName: "Consumed", format: "#,##0.##" },
    "[Purchased]": { name: "Purchased", displayName: "Purchased", format: "#,##0.##" },
    "[Remaining]": { name: "Remaining", displayName: "Remaining", format: "#,##0.##" },
};

/** Separate tenant-wide Graph preview grains, not person-level Cowork usage or a cost in currency. */
export function copilotCostAggregates() {
    return {
        connection: consumptionConnection,
        filters: unfiltered("Cost Management reports tenant-wide aggregates at separate daily, monthly and snapshot grains."),
        query,
        columnMetadata,
    };
}
