//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_PERCENT, FORMAT_WHOLE } from "../shared";
import coworkQuery from "./activation-summary-cowork.dax?raw";
import query from "./activation-summary.dax?raw";

/**
 * Column metadata keyed by the exact column name returned by the DAX query.
 * Verified against live output from `npx fabric-app-data query vl`.
 */
const columnMetadata: ColumnMetadataMap = {
    "[Licensed Active]": { name: "Licensed Active", displayName: "Active licensed users", format: FORMAT_WHOLE },
    "[Licensed Inactive]": { name: "Licensed Inactive", displayName: "Inactive licensed users", format: FORMAT_WHOLE },
    "[Licensed Total]": { name: "Licensed Total", displayName: "Licensed users", format: FORMAT_WHOLE },
    "[Licensed Active Pct]": { name: "Licensed Active Pct", displayName: "% active licensed", format: FORMAT_PERCENT },
    "[Unlicensed Active]": { name: "Unlicensed Active", displayName: "Active unlicensed users", format: FORMAT_WHOLE },
    "[Unlicensed Inactive]": { name: "Unlicensed Inactive", displayName: "Inactive unlicensed users", format: FORMAT_WHOLE },
    "[Unlicensed Total]": { name: "Unlicensed Total", displayName: "Unlicensed users", format: FORMAT_WHOLE },
    "[Unlicensed Active Pct]": { name: "Unlicensed Active Pct", displayName: "% active unlicensed", format: FORMAT_PERCENT },
    "[All Active]": { name: "All Active", displayName: "Active users", format: FORMAT_WHOLE },
    "[All Inactive]": { name: "All Inactive", displayName: "Inactive users", format: FORMAT_WHOLE },
    "[All Total]": { name: "All Total", displayName: "Total users", format: FORMAT_WHOLE },
    "[All Active Pct]": { name: "All Active Pct", displayName: "% active", format: FORMAT_PERCENT },
    "[Agent Active]": { name: "Agent Active", displayName: "Users with agent activity", format: FORMAT_WHOLE },
    "[Agent NotUsing]": { name: "Agent NotUsing", displayName: "Copilot users not using agents", format: FORMAT_WHOLE },
    "[Agent Active Pct]": { name: "Agent Active Pct", displayName: "% using agents", format: FORMAT_PERCENT },
    "[Cowork Active]": { name: "Cowork Active", displayName: "Users with Cowork activity", format: FORMAT_WHOLE },
    "[Cowork NotUsing]": { name: "Cowork NotUsing", displayName: "Active users not using Cowork", format: FORMAT_WHOLE },
    "[Cowork Active Pct]": { name: "Cowork Active Pct", displayName: "% using Cowork", format: FORMAT_PERCENT },
};

const coworkColumnMetadata: ColumnMetadataMap = {
    "[Cowork Population]": { name: "Cowork Population", displayName: "Cowork policy members", format: FORMAT_WHOLE },
    "[Cowork Active]": { name: "Cowork Active", displayName: "Active Cowork policy members", format: FORMAT_WHOLE },
    "[Cowork Inactive]": { name: "Cowork Inactive", displayName: "Inactive Cowork policy members", format: FORMAT_WHOLE },
    "[Cowork Active Pct]": { name: "Cowork Active Pct", displayName: "% of Cowork policy members active", format: FORMAT_PERCENT },
    "[Cowork Users]": { name: "Cowork Users", displayName: "Users with Cowork activity", format: FORMAT_WHOLE },
    "[Cowork Outside]": { name: "Cowork Outside", displayName: "Cowork users outside a policy", format: FORMAT_WHOLE },
    "[Population As Of]": { name: "Population As Of", displayName: "Population as of" },
    "[Population Source]": { name: "Population Source", displayName: "Population source" },
};

interface ActivationSummaryParams {
    /**
     * Cowork's own figures instead: its population is the people in a Cowork
     * spending policy (or the installer's Cowork groups), Active those of them
     * with Cowork activity, and Inactive the rest. Needs the model's
     * 'Cowork Policy Members' table.
     */
    cowork?: boolean;
}

/**
 * Every activation figure for all five cohorts in a single query.
 *
 * The equivalent Power BI page fires roughly thirty queries to populate the
 * same cards; consolidating into one `ROW()` keeps the screen to one round
 * trip.
 */
export function activationSummary(params?: ActivationSummaryParams) {
    if (params?.cowork) return { connection, query: coworkQuery, columnMetadata: coworkColumnMetadata };
    return { connection, query, columnMetadata };
}
