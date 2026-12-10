//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_RATE, FORMAT_WHOLE } from "../shared";
import { cohortPrefix, workCohorts } from "./cohorts";
import query from "./work-summary.dax?raw";

/**
 * Column metadata keyed by the exact column name returned by the DAX query.
 * Each cohort carries Tasks, Users and Rate columns under its prefix.
 */
const columnMetadata: ColumnMetadataMap = Object.fromEntries(
    workCohorts.flatMap(({ id, label }) => {
        const prefix = cohortPrefix(id);
        const who = id === "all" ? "" : ` (${label})`;
        return [
            [`[${prefix} Tasks]`, { name: `${prefix} Tasks`, displayName: `Tasks${who}`, format: FORMAT_WHOLE }],
            [`[${prefix} Users]`, { name: `${prefix} Users`, displayName: `Active users${who}`, format: FORMAT_WHOLE }],
            [`[${prefix} Rate]`, { name: `${prefix} Rate`, displayName: `Tasks per active user${who}`, format: FORMAT_RATE }],
        ];
    }),
);

/**
 * Every cohort's headline figures on the Work destination, side by side, in a
 * single round trip.
 */
export function workSummary() {
    return { connection, query, columnMetadata };
}
