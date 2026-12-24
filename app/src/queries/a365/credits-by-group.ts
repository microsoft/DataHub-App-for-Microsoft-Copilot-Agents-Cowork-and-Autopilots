//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_CREDITS, FORMAT_MONEY, FORMAT_WHOLE } from "../shared";
import baseQuery from "./credits-by-group.dax?raw";
import baseSpec from "./credits-by-group.json";
import { creditGroupColumn, creditMetric, creditsFilters as filters, withCreditServices, type CreditGroup, type CreditLens, type CreditsParams } from "./credits-shared";

const columnMetadata: ColumnMetadataMap = {
    "[Group]": { name: "Group", displayName: "Group" },
    "[Users]": { name: "Users", displayName: "Consuming people", format: FORMAT_WHOLE },
    "[Credits]": { name: "Credits", displayName: "Copilot credits", format: FORMAT_CREDITS },
    "[Credits Per User]": { name: "Credits Per User", displayName: "Credits per person", format: FORMAT_CREDITS },
    "[Limited Users]": { name: "Limited Users", displayName: "People with a recorded limit", format: FORMAT_WHOLE },
    "[Observed Exceedance Users]": { name: "Observed Exceedance Users", displayName: "People with observed daily exceedance", format: FORMAT_WHOLE },
    "[Total Cost]": { name: "Total Cost", displayName: "Export cost (USD)", format: FORMAT_MONEY },
    "[Cost Per User]": { name: "Cost Per User", displayName: "Cost per person (USD)", format: FORMAT_MONEY },
};

export function creditsByGroup(params?: CreditsParams & { groupBy?: CreditGroup; lens?: CreditLens }) {
    const groupColumn = creditGroupColumn[params?.groupBy ?? "organization"] ?? creditGroupColumn.organization;
    const query = withCreditServices(baseQuery.replaceAll(creditGroupColumn.organization, groupColumn), params);
    const { title } = creditMetric(params?.lens ?? "credits");
    const vegaLiteSpec = structuredClone(baseSpec);
    Object.assign(vegaLiteSpec.encoding.x, { field: params?.lens === "cost" ? "Total Cost" : "Credits", title });
    return { connection, filters, query, columnMetadata, vegaLiteSpec: vegaLiteSpec as VisualizationSpec };
}
