//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------
import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import { A365_CORE as filters, notApplied, unfiltered, withRules } from "@/lib/filter-profiles";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_CREDITS, FORMAT_HOURS, FORMAT_MONEY, FORMAT_PERCENT, FORMAT_WHOLE } from "../shared";
import byOrgQuery from "./by-org.dax?raw";
import byOrgSpec from "./by-org.json";
import creditsByServiceQuery from "./credits-by-service.dax?raw";
import creditsByServiceSpec from "./credits-by-service.json";
import policiesQuery from "./policies.dax?raw";
import sourcesQuery from "./sources.dax?raw";
import stagesQuery from "./stages.dax?raw";
import stagesSpec from "./stages.json";
import summaryQuery from "./summary.dax?raw";
import topAgentsQuery from "./top-agents.dax?raw";
import topAgentsSpec from "./top-agents.json";
import useCaseDetailQuery from "./use-case-detail.dax?raw";
import useCaseDomainsQuery from "./use-case-domains.dax?raw";
import useCaseDomainsSpec from "./use-case-domains.json";
import useCasesQuery from "./use-cases.dax?raw";
import useCasesSpec from "./use-cases.json";
import weeklyQuery from "./weekly.dax?raw";
import weeklySpec from "./weekly.json";

const column = (name: string, displayName: string, format?: string) => ({ name, displayName, ...(format ? { format } : {}) });

const summaryColumns: ColumnMetadataMap = {
    "[Copilot Active Users]": column("Copilot Active Users", "Copilot active people", FORMAT_WHOLE),
    "[Copilot Enabled Users]": column("Copilot Enabled Users", "Copilot enabled people", FORMAT_WHOLE),
    "[Copilot Actions]": column("Copilot Actions", "Copilot actions", FORMAT_WHOLE),
    "[Copilot Assisted Hours]": column("Copilot Assisted Hours", "Assisted hours", FORMAT_HOURS),
    "[Agent Users]": column("Agent Users", "Agent users", FORMAT_WHOLE),
    "[Agents Used]": column("Agents Used", "Agents used", FORMAT_WHOLE),
    "[Agent Sessions]": column("Agent Sessions", "Agent sessions", FORMAT_WHOLE),
    "[Agent Credits Used]": column("Agent Credits Used", "Agent credits", FORMAT_CREDITS),
    "[Cowork Active Users]": column("Cowork Active Users", "Cowork active people", FORMAT_WHOLE),
    "[Cowork Tasks Completed]": column("Cowork Tasks Completed", "Cowork tasks completed", FORMAT_WHOLE),
    "[Cowork Credits Used]": column("Cowork Credits Used", "Cowork credits", FORMAT_CREDITS),
    "[Credits Used]": column("Credits Used", "Credits used", FORMAT_CREDITS),
    "[Credits Cost]": column("Credits Cost", "Credits cost (USD)", FORMAT_MONEY),
    "[GitHub Copilot Users]": column("GitHub Copilot Users", "GitHub Copilot people", FORMAT_WHOLE),
    "[Code Acceptance Rate]": column("Code Acceptance Rate", "Code acceptance", FORMAT_PERCENT),
    "[GitHub Copilot Cost]": column("GitHub Copilot Cost", "GitHub Copilot cost", FORMAT_MONEY),
    "[People Linked]": column("People Linked", "People linked to org data", FORMAT_WHOLE),
    "[Last Loaded]": column("Last Loaded", "Last loaded", "dd mmm yyyy hh:mm"),
};

/** One row of headline figures across the Viva Insights exports. */
export function a365Summary() {
    return { connection, filters, query: summaryQuery, columnMetadata: summaryColumns };
}

const weeklyColumns: ColumnMetadataMap = {
    "[Week Start]": column("Week Start", "Week starting", "dd mmm yyyy"),
    "[Product]": column("Product", "Product"),
    "[Users]": column("Users", "Active people", FORMAT_WHOLE),
};

/** Active people each week, one line per product. */
export function a365Weekly() {
    return { connection, filters, query: weeklyQuery, columnMetadata: weeklyColumns, vegaLiteSpec: weeklySpec as VisualizationSpec };
}

const topAgentsColumns: ColumnMetadataMap = {
    "[Agent]": column("Agent", "Agent"),
    "[Sessions]": column("Sessions", "Sessions", FORMAT_WHOLE),
    "[Users]": column("Users", "People", FORMAT_WHOLE),
};

/** The fifteen agents with the most sessions. */
export function a365TopAgents() {
    return { connection, filters, query: topAgentsQuery, columnMetadata: topAgentsColumns, vegaLiteSpec: topAgentsSpec as VisualizationSpec };
}

const byOrgColumns: ColumnMetadataMap = {
    "[Organization]": column("Organization", "Organisation"),
    "[Active Users]": column("Active Users", "Active people", FORMAT_WHOLE),
    "[Actions]": column("Actions", "Copilot actions", FORMAT_WHOLE),
};

/** Microsoft 365 Copilot use by organisation, largest first. */
export function a365ByOrg() {
    return { connection, filters, query: byOrgQuery, columnMetadata: byOrgColumns, vegaLiteSpec: byOrgSpec as VisualizationSpec };
}

const stagesColumns: ColumnMetadataMap = {
    "[Stage]": column("Stage", "Stage"),
    "[Order]": column("Order", "Order", FORMAT_WHOLE),
    "[Users]": column("Users", "People", FORMAT_WHOLE),
    "[Share]": column("Share", "Share", FORMAT_PERCENT),
};

/** Microsoft 365 Copilot people by adoption stage in the last full month. */
export function a365Stages() {
    return { connection, filters: withRules(filters, { dateRange: notApplied("adoption stages use the last full month in the source model.") }), query: stagesQuery, columnMetadata: stagesColumns, vegaLiteSpec: stagesSpec as VisualizationSpec };
}

const useCasesColumns: ColumnMetadataMap = {
    "[Use Case]": column("Use Case", "Use case"),
    "[Category]": column("Category", "Category"),
    "[Sessions]": column("Sessions", "Sessions", FORMAT_WHOLE),
    "[Hours Saved]": column("Hours Saved", "Hours saved", FORMAT_HOURS),
    "[Value]": column("Value", "Value", FORMAT_MONEY),
};

/** The fifteen agent use cases with the most sessions. */
export function a365UseCases() {
    return { connection, filters, query: useCasesQuery, columnMetadata: useCasesColumns, vegaLiteSpec: useCasesSpec as VisualizationSpec };
}

const useCaseDomainsColumns: ColumnMetadataMap = {
    "[Domain]": column("Domain", "Domain"),
    "[Source]": column("Source", "Source"),
    "[Sessions]": column("Sessions", "Use-case sessions", FORMAT_WHOLE),
};

/** Agent and Cowork use-case sessions by taxonomy domain. */
export function a365UseCaseDomains() {
    return {
        connection,
        filters,
        query: useCaseDomainsQuery,
        columnMetadata: useCaseDomainsColumns,
        vegaLiteSpec: useCaseDomainsSpec as VisualizationSpec,
    };
}

const useCaseDetailColumns: ColumnMetadataMap = {
    "[Use Case]": column("Use Case", "Use case"),
    "[Domain]": column("Domain", "Domain"),
    "[Category]": column("Category", "Category"),
    "[Agent Sessions]": column("Agent Sessions", "Agent sessions", FORMAT_WHOLE),
    "[Agent Completion]": column("Agent Completion", "Agent completion", FORMAT_PERCENT),
    "[Cowork Sessions]": column("Cowork Sessions", "Cowork sessions", FORMAT_WHOLE),
    "[Cowork Success]": column("Cowork Success", "Cowork success", FORMAT_PERCENT),
    "[Cowork Cost]": column("Cowork Cost", "Cowork cost (USD)", FORMAT_MONEY),
    "[Hours]": column("Hours", "Modelled hours", FORMAT_HOURS),
    "[Value]": column("Value", "Modelled value", FORMAT_MONEY),
};

/** The twenty-five busiest use cases across agents and Cowork, with completion, cost and modelled value. */
export function a365UseCaseDetail() {
    return { connection, filters, query: useCaseDetailQuery, columnMetadata: useCaseDetailColumns };
}

const creditsByServiceColumns: ColumnMetadataMap = {
    "[Service]": column("Service", "Service"),
    "[Credits]": column("Credits", "Credits", FORMAT_CREDITS),
    "[Cost]": column("Cost", "Cost (USD)", FORMAT_MONEY),
    "[Users]": column("Users", "People", FORMAT_WHOLE),
};

/** Copilot credits and cost by service. */
export function a365CreditsByService() {
    return {
        connection,
        filters,
        query: creditsByServiceQuery,
        columnMetadata: creditsByServiceColumns,
        vegaLiteSpec: creditsByServiceSpec as VisualizationSpec,
    };
}

const policiesColumns: ColumnMetadataMap = {
    "[Policy]": column("Policy", "Spending policy"),
    "[Status]": column("Status", "Status"),
    "[Plan Limit]": column("Plan Limit", "Plan limit", FORMAT_WHOLE),
    "[User Limit]": column("User Limit", "User limit", FORMAT_WHOLE),
    "[Credits]": column("Credits", "Credits used", FORMAT_CREDITS),
    "[Cost]": column("Cost", "Cost (USD)", FORMAT_MONEY),
    "[Users]": column("Users", "People", FORMAT_WHOLE),
};

/** Spending policies with their limits and the credits charged to each. */
export function a365Policies() {
    return { connection, filters, query: policiesQuery, columnMetadata: policiesColumns };
}

const sourcesColumns: ColumnMetadataMap = {
    "[Table]": column("Table", "Table"),
    "[Source]": column("Source", "Export table"),
    "[Status]": column("Status", "Status"),
    "[Rows]": column("Rows", "Rows", FORMAT_WHOLE),
    "[Data From]": column("Data From", "From", "dd mmm yyyy"),
    "[Data To]": column("Data To", "To", "dd mmm yyyy"),
    "[Loaded]": column("Loaded", "Loaded", "dd mmm yyyy hh:mm"),
};

/** The latest load of each A365 Core table from the Viva Insights exports. */
export function a365Sources() {
    return { connection, filters: unfiltered("load status describes the whole export, not the current selection."), query: sourcesQuery, columnMetadata: sourcesColumns };
}
