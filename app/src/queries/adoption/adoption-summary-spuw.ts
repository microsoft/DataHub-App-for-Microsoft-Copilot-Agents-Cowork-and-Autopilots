//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_RATE } from "../shared";
import query from "./adoption-summary-spuw.dax?raw";

const columnMetadata: ColumnMetadataMap = {
    "[Overall SPUW]": { name: "Overall SPUW", displayName: "Sessions per user per week", format: FORMAT_RATE },
    "[Chat SPUW]": { name: "Chat SPUW", displayName: "Copilot Chat sessions per user per week", format: FORMAT_RATE },
    "[Agent SPUW]": { name: "Agent SPUW", displayName: "Agent sessions per user per week", format: FORMAT_RATE },
    "[Cowork SPUW]": { name: "Cowork SPUW", displayName: "Cowork sessions per user per week", format: FORMAT_RATE },
    "[Code SPUW]": { name: "Code SPUW", displayName: "Code sessions per user per week", format: FORMAT_RATE },
    "[Autopilot SPUW]": { name: "Autopilot SPUW", displayName: "Autopilot sessions per user per week", format: FORMAT_RATE },
};

/**
 * Sessions per user per week overall and per product: the rest of
 * the Adoption summary, asked with `adoptionSummary` and under the same
 * filters. None of these figures reads hours, so the task times saved in the
 * app leave them alone and the query doesn't wait for them.
 *
 * A product's rate returns blank when the data holds none of its activity.
 */
export function adoptionSummarySpuw() {
    return { connection, query, columnMetadata };
}
