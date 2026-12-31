//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_CREDITS, FORMAT_MONEY, FORMAT_WHOLE } from "../shared";
import baseQuery from "./credits-services.dax?raw";
import baseSpec from "./credits-services.json";
import { creditMetric, creditsFilters as filters, withCreditServices, type CreditLens, type CreditsParams } from "./credits-shared";

const columnMetadata: ColumnMetadataMap = {
    "[Service]": { name: "Service", displayName: "Service" },
    "[Credits]": { name: "Credits", displayName: "Copilot credits", format: FORMAT_CREDITS },
    "[Cost]": { name: "Cost", displayName: "Export cost (USD)", format: FORMAT_MONEY },
    "[Users]": { name: "Users", displayName: "Consuming people", format: FORMAT_WHOLE },
};

export function creditsServices(params?: CreditsParams & { lens?: CreditLens }) {
    const { field, title } = creditMetric(params?.lens ?? "credits");
    const vegaLiteSpec = structuredClone(baseSpec);
    Object.assign(vegaLiteSpec.encoding.x, { field, title });
    return { connection, filters, query: withCreditServices(baseQuery, params), columnMetadata, vegaLiteSpec: vegaLiteSpec as VisualizationSpec };
}
