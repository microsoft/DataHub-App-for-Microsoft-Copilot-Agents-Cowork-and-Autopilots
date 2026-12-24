//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------
import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import { A365_CORE as filters } from "@/lib/filter-profiles";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_CREDITS, FORMAT_MONEY, FORMAT_PERCENT, FORMAT_WHOLE } from "../shared";
import concentrationQuery from "./concentration.dax?raw";
import concentrationSpec from "./concentration.json";
import dailyCostQuery from "./daily-cost.dax?raw";
import dailyCostSpec from "./daily-cost.json";
import insightsQuery from "./insights.dax?raw";
import sessionAgentsQuery from "./session-agents.dax?raw";
import sessionServicesQuery from "./session-services.dax?raw";
import sessionServicesSpec from "./session-services.json";
import spendCapQuery from "./spend-cap.dax?raw";
import spendCapSpec from "./spend-cap.json";

const column = (name: string, displayName: string, format?: string) => ({ name, displayName, ...(format ? { format } : {}) });

const insightColumns: ColumnMetadataMap = {
    "[AI Cost]": column("AI Cost", "AI cost (USD)", FORMAT_MONEY),
    "[Credits Cost]": column("Credits Cost", "Copilot credits cost (USD)", FORMAT_MONEY),
    "[GitHub Copilot Cost]": column("GitHub Copilot Cost", "GitHub Copilot cost (USD)", FORMAT_MONEY),
    "[AI Users]": column("AI Users", "People using AI", FORMAT_WHOLE),
    "[Run Rate]": column("Run Rate", "Daily run rate (USD)", FORMAT_MONEY),
    "[Projected Month]": column("Projected Month", "Projected month (USD)", FORMAT_MONEY),
    "[Change 7 Days]": column("Change 7 Days", "Change on the prior 7 days", FORMAT_PERCENT),
    "[Days This Week]": column("Days This Week", "Days with cost, last 7", FORMAT_WHOLE),
    "[Days Prior Week]": column("Days Prior Week", "Days with cost, prior 7", FORMAT_WHOLE),
    "[Data Through]": column("Data Through", "Data through", "dd mmm yyyy"),
    "[Top Cost Share]": column("Top Cost Share", "Top 10% share of cost", FORMAT_PERCENT),
    "[Top Actions Share]": column("Top Actions Share", "Top 10% share of Copilot actions", FORMAT_PERCENT),
    "[Cowork Output Rate]": column("Cowork Output Rate", "Tasks with an output", FORMAT_PERCENT),
    "[Cowork Scheduled Share]": column("Cowork Scheduled Share", "Scheduled tasks", FORMAT_PERCENT),
    "[Cowork Plugin Share]": column("Cowork Plugin Share", "Tasks using a plugin", FORMAT_PERCENT),
    "[Cowork Skill Share]": column("Cowork Skill Share", "Tasks using a skill", FORMAT_PERCENT),
    "[Cowork Tasks per User]": column("Cowork Tasks per User", "Tasks per person", FORMAT_WHOLE),
    "[Session Cost]": column("Session Cost", "Session-level cost (USD)", FORMAT_MONEY),
    "[Included Share]": column("Included Share", "Credits included in a licence or plan", FORMAT_PERCENT),
    "[Overage Credits]": column("Overage Credits", "Overage credits", FORMAT_CREDITS),
    "[Costed Agents]": column("Costed Agents", "Agents with cost", FORMAT_WHOLE),
    "[Judged Sessions]": column("Judged Sessions", "Judged sessions", FORMAT_WHOLE),
    "[Good Match Share]": column("Good Match Share", "Good match", FORMAT_PERCENT),
    "[Lighter Model Share]": column("Lighter Model Share", "Lighter model may do", FORMAT_PERCENT),
    "[Try Stronger Share]": column("Try Stronger Share", "Try stronger", FORMAT_PERCENT),
};

/** One row of the figures only the A365 exports support. */
export function a365Insights() {
    return { connection, filters, query: insightsQuery, columnMetadata: insightColumns };
}

const dailyCostColumns: ColumnMetadataMap = {
    "[Date]": column("Date", "Day", "dd mmm yyyy"),
    "[Cost]": column("Cost", "Cost (USD)", FORMAT_MONEY),
    "[Users]": column("Users", "People", FORMAT_WHOLE),
};

/** Consumption Insights cost each day. */
export function a365DailyCost() {
    return { connection, filters, query: dailyCostQuery, columnMetadata: dailyCostColumns, vegaLiteSpec: dailyCostSpec as VisualizationSpec };
}

const sessionServicesColumns: ColumnMetadataMap = {
    "[Service]": column("Service", "Service"),
    "[Billable]": column("Billable", "Billable credits", FORMAT_CREDITS),
    "[Included]": column("Included", "Included credits", FORMAT_CREDITS),
    "[Overage]": column("Overage", "Overage credits", FORMAT_CREDITS),
    "[Cost]": column("Cost", "Cost (USD)", FORMAT_MONEY),
    "[Sessions]": column("Sessions", "Sessions", FORMAT_WHOLE),
};

/** Session-level credits by service, billable against included. */
export function a365SessionServices() {
    return {
        connection,
        filters,
        query: sessionServicesQuery,
        columnMetadata: sessionServicesColumns,
        vegaLiteSpec: sessionServicesSpec as VisualizationSpec,
    };
}

const sessionAgentsColumns: ColumnMetadataMap = {
    "[Agent]": column("Agent", "Agent"),
    "[Instances]": column("Instances", "Instances", FORMAT_WHOLE),
    "[Sessions]": column("Sessions", "Sessions", FORMAT_WHOLE),
    "[Users]": column("Users", "People", FORMAT_WHOLE),
    "[Credits]": column("Credits", "Credits", FORMAT_CREDITS),
    "[Cost]": column("Cost", "Cost (USD)", FORMAT_MONEY),
    "[Included Share]": column("Included Share", "Included", FORMAT_PERCENT),
};

/** The fifteen agents with the most session-level cost, one row per agent name. */
export function a365SessionAgents() {
    return { connection, filters, query: sessionAgentsQuery, columnMetadata: sessionAgentsColumns };
}

const spendCapColumns: ColumnMetadataMap = {
    "[Cap]": column("Cap", "Monthly cap (USD)", FORMAT_WHOLE),
    "[Saved]": column("Saved", "Cost above the cap (USD)", FORMAT_MONEY),
    "[People]": column("People", "People above the cap", FORMAT_WHOLE),
    "[Share]": column("Share", "Share of cost", FORMAT_PERCENT),
};

/** Cost above each monthly per-person cap. */
export function a365SpendCap() {
    return {
        connection,
        filters,
        query: spendCapQuery,
        columnMetadata: spendCapColumns,
        vegaLiteSpec: spendCapSpec as VisualizationSpec,
    };
}

const concentrationColumns: ColumnMetadataMap = {
    "[Top]": column("Top", "Top % of people", FORMAT_WHOLE),
    "[Credit cost]": column("Credit cost", "Credit cost", FORMAT_PERCENT),
    "[Copilot actions]": column("Copilot actions", "Copilot actions", FORMAT_PERCENT),
    "[Agent sessions]": column("Agent sessions", "Agent sessions", FORMAT_PERCENT),
    "[Cowork tasks]": column("Cowork tasks", "Cowork tasks", FORMAT_PERCENT),
};

/** The share of cost and use from the top 10%, 25% and 50% of people. */
export function a365Concentration() {
    return {
        connection,
        filters,
        query: concentrationQuery,
        columnMetadata: concentrationColumns,
        vegaLiteSpec: concentrationSpec as VisualizationSpec,
    };
}
