//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { treatAs } from "@/lib/dax-filters";
import { A365_CORE, notApplied, withRules } from "@/lib/filter-profiles";
import { FORMAT_CREDITS, FORMAT_MONEY } from "../shared";

export type CreditLens = "credits" | "cost";
export type CreditGroup = "organization" | "function";
export interface CreditsParams {
    /** Undefined or empty means every service in the Consumption Insights export. */
    services?: readonly string[];
}

export const creditsFilters = withRules(A365_CORE, {
    licence: notApplied("Consumption Insights credits are not split by Copilot license."),
    audience: notApplied("Consumption Insights records services, not activity types."),
    agentTypes: notApplied("Consumption Insights credits are not attributed to agent types."),
    agentNames: notApplied("Consumption Insights credits are not attributed to individual agents."),
});

export const creditGroups = [
    { value: "organization", label: "Organization" },
    { value: "function", label: "Function" },
] as const;

export const creditGroupColumn: Record<CreditGroup, string> = {
    organization: "'a365_person_map'[Organization]",
    function: "'a365_person_map'[FunctionType]",
};

/** Match the export's service names exactly; values are escaped as DAX strings. */
export function withCreditServices(query: string, params?: CreditsParams): string {
    const services = [...new Set(params?.services ?? [])];
    return query.replace(
        "/*SERVICES*/",
        services.length ? `,\n    KEEPFILTERS(${treatAs("'a365_consumption_person_day'[ServiceName]", services)})` : "",
    );
}

export function creditMetric(lens: CreditLens) {
    return lens === "cost"
        ? { field: "Cost", title: "Export cost (USD)", format: FORMAT_MONEY }
        : { field: "Credits", title: "Copilot credits", format: FORMAT_CREDITS };
}
