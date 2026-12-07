//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_HOURS } from "../shared";
import query from "./adoption-cowork-hours.dax?raw";

const columnMetadata: ColumnMetadataMap = {
    "[Cowork Hours]": { name: "Cowork Hours", displayName: "Cowork expert-equivalent hours", format: FORMAT_HOURS },
};

/**
 * Expert-equivalent hours under Activity = Cowork, which leaves only Cowork's
 * own hours. The caller limits it to the whole weeks Cowork's weekly figures
 * share and divides by their number: the model's own weekly measure counts
 * every week in the date range, including those before Cowork was used.
 */
export function adoptionCoworkHours() {
    return { connection, query, columnMetadata };
}
