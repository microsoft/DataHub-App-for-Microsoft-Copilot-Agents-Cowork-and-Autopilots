//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_HOURS, FORMAT_WHOLE } from "../shared";
import query from "./adoption-summary.dax?raw";

const columnMetadata: ColumnMetadataMap = {
    "[Overall Users]": { name: "Overall Users", displayName: "Active users", format: FORMAT_WHOLE },
    "[Overall Sessions]": { name: "Overall Sessions", displayName: "Sessions", format: FORMAT_WHOLE },
    "[Overall Hours Wk]": { name: "Overall Hours Wk", displayName: "Expert-equivalent hours per week", format: FORMAT_HOURS },
    "[Overall Top Outcome]": { name: "Overall Top Outcome", displayName: "Top value outcome" },
    "[Chat Users]": { name: "Chat Users", displayName: "Copilot Chat users", format: FORMAT_WHOLE },
    "[Agent Users]": { name: "Agent Users", displayName: "Agent users", format: FORMAT_WHOLE },
    "[Cowork Users]": { name: "Cowork Users", displayName: "Cowork users", format: FORMAT_WHOLE },
    "[Cowork Hours Wk]": { name: "Cowork Hours Wk", displayName: "Cowork hours per week", format: FORMAT_HOURS },
    "[Cowork Top Outcome]": { name: "Cowork Top Outcome", displayName: "Top cowork outcome" },
    "[Code Users]": { name: "Code Users", displayName: "Code users", format: FORMAT_WHOLE },
    "[Autopilot Users]": { name: "Autopilot Users", displayName: "Autopilot users", format: FORMAT_WHOLE },
};

/**
 * Depth-of-use figures overall and per product — Copilot Chat, Agents, Cowork,
 * Code and Autopilot: active users, sessions, hours and top outcomes. Their sessions per user per week are `adoptionSummarySpuw`, a
 * query of its own that the Adoption screen asks at the same time.
 *
 * A product's columns return blank when the data holds none of its activity,
 * which callers should surface as an empty state rather than a zero.
 */
export function adoptionSummary() {
    return { connection, query, columnMetadata };
}
