//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { LICENSE_ROSTER } from "@/lib/filter-profiles";
import { connection, FORMAT_HOURS, FORMAT_WHOLE } from "../shared";
import query from "./license-estate-summary.dax?raw";

const columnMetadata: ColumnMetadataMap = {
    "[Total Licensed Users]": {
        name: "Total Licensed Users",
        displayName: "Total licensed users",
        format: FORMAT_WHOLE,
    },
    "[Avg Days Since Last Active]": {
        name: "Avg Days Since Last Active",
        displayName: "Avg days since last active",
        format: FORMAT_HOURS,
    },
    "[License Evidence Notice]": {
        name: "License Evidence Notice",
        displayName: "License evidence notice",
    },
    "[Reclaim Cost Notice]": { name: "Reclaim Cost Notice", displayName: "Reclaim cost notice" },
    // 1 when the license roster joins to the people using Copilot; 0 when it doesn't
    // (no roster, or user names hidden in the Microsoft 365 reports).
    "[License Inventory Usable]": { name: "License Inventory Usable", displayName: "License inventory usable" },
};

/** Models before installer 0.7.2 say only that licences don't match, not why. */
const UNEXPLAINED_MISMATCH = "License inventory does not reconcile";

/**
 * Why licences don't match, from the model's evidence notice when the inventory isn't usable.
 * Undefined for older models, so callers keep their own explanation.
 */
export function licenseMismatchReason(notice: string | undefined): string | undefined {
    return notice && !notice.startsWith(UNEXPLAINED_MISMATCH) ? notice : undefined;
}

/**
 * License roster totals and the model's evidence notes.
 *
 * The roster has no date grain. Org membership is projected onto its normalized
 * user key so the selected organization narrows the estate as well as demand.
 */
export function licenseEstateSummary() {
    return { connection, query, columnMetadata, filters: LICENSE_ROSTER };
}
