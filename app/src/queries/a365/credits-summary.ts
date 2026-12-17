//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_CREDITS, FORMAT_MONEY, FORMAT_WHOLE } from "../shared";
import baseQuery from "./credits-summary.dax?raw";
import { creditsFilters as filters, withCreditServices, type CreditsParams } from "./credits-shared";

const columnMetadata: ColumnMetadataMap = {
    "[Credits Used]": { name: "Credits Used", displayName: "Copilot credits", format: FORMAT_CREDITS },
    "[Total Cost]": { name: "Total Cost", displayName: "Export cost (USD)", format: FORMAT_MONEY },
    "[Consuming Users]": { name: "Consuming Users", displayName: "Consuming people", format: FORMAT_WHOLE },
    "[Sessions]": { name: "Sessions", displayName: "Credit sessions", format: FORMAT_WHOLE },
    "[Credits Per User]": { name: "Credits Per User", displayName: "Credits per person", format: FORMAT_CREDITS },
    "[Cost Per User]": { name: "Cost Per User", displayName: "Cost per person (USD)", format: FORMAT_MONEY },
    "[Blended Rate]": { name: "Blended Rate", displayName: "Observed cost per credit (USD)", format: "#,0.0000" },
    "[Limited Users]": { name: "Limited Users", displayName: "People with a recorded limit", format: FORMAT_WHOLE },
    "[Observed Exceedance Users]": { name: "Observed Exceedance Users", displayName: "People with observed daily exceedance", format: FORMAT_WHOLE },
    "[Policies]": { name: "Policies", displayName: "Observed spending policies", format: FORMAT_WHOLE },
    "[First Day]": { name: "First Day", displayName: "First observed day", format: "dd mmm yyyy" },
    "[Last Day]": { name: "Last Day", displayName: "Last observed day", format: "dd mmm yyyy" },
};

export function creditsSummary(params?: CreditsParams) {
    return { connection, filters, lead: true, query: withCreditServices(baseQuery, params), columnMetadata };
}
