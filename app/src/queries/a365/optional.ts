//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------
import { A365_DASHBOARD, notApplied, unfiltered, withRules } from "@/lib/filter-profiles";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_AMOUNT, FORMAT_MONEY, FORMAT_PERCENT, FORMAT_RATE, FORMAT_WHOLE } from "../shared";
import azureQuery from "./optional-azure.dax?raw";
import configQuery from "./optional-config.dax?raw";
import defenderQuery from "./optional-defender.dax?raw";
import enrichmentQuery from "./optional-enrichment.dax?raw";
import qualityQuery from "./optional-quality.dax?raw";
import summaryQuery from "./optional-summary.dax?raw";

const column = (name: string, displayName: string, format?: string) => ({ name, displayName, ...(format ? { format } : {}) });
const filters = unfiltered("optional module data is a module-wide snapshot, not date or org filtered.");
const DATE = "dd mmm yyyy";

const summaryColumns: ColumnMetadataMap = {
    "[Azure Cost]": column("Azure Cost", "Azure AI cost", FORMAT_MONEY),
    "[Azure Currency]": column("Azure Currency", "Currency"),
    "[Azure Tokens]": column("Azure Tokens", "Azure AI tokens", FORMAT_WHOLE),
    "[Azure From]": column("Azure From", "From", DATE),
    "[Azure To]": column("Azure To", "To", DATE),
    "[Foundry Resources]": column("Foundry Resources", "Foundry resources", FORMAT_WHOLE),
    "[Configured Agents]": column("Configured Agents", "Configured agents", FORMAT_WHOLE),
    "[Quarantined Agents]": column("Quarantined Agents", "Quarantined agents", FORMAT_WHOLE),
    "[Shared Tenant-wide]": column("Shared Tenant-wide", "Shared tenant-wide", FORMAT_WHOLE),
    "[Environments]": column("Environments", "Power Platform environments", FORMAT_WHOLE),
    "[Config Snapshot]": column("Config Snapshot", "Snapshot", DATE),
    "[Shadow Tools]": column("Shadow Tools", "Shadow AI tools", FORMAT_WHOLE),
    "[Shadow Users]": column("Shadow Users", "Shadow AI users", FORMAT_WHOLE),
    "[Shadow Devices]": column("Shadow Devices", "Shadow AI devices", FORMAT_WHOLE),
    "[Shadow Events]": column("Shadow Events", "Shadow AI events", FORMAT_WHOLE),
    "[Shadow Through]": column("Shadow Through", "To", DATE),
    "[Defender Agents]": column("Defender Agents", "Defender AI agents", FORMAT_WHOLE),
    "[No Sign-in]": column("No Sign-in", "Agents without sign-in", FORMAT_WHOLE),
    "[Evaluated Sessions]": column("Evaluated Sessions", "Evaluated sessions", FORMAT_WHOLE),
    "[Error Rate]": column("Error Rate", "Session error rate", FORMAT_PERCENT),
    "[With Feedback]": column("With Feedback", "Sessions with feedback", FORMAT_WHOLE),
    "[Positive Rate]": column("Positive Rate", "Positive feedback rate", FORMAT_PERCENT),
};

/** One row of the optional-module figures. Blank where a module isn't installed. */
export function a365OptionalSummary() {
    return { connection, filters, query: summaryQuery, columnMetadata: summaryColumns };
}

const enrichmentColumns: ColumnMetadataMap = {
    "[Azure Build Cost]": column("Azure Build Cost", "Azure AI build cost", FORMAT_AMOUNT),
    "[Azure Currency]": column("Azure Currency", "Currency"),
    "[PAYG Billed]": column("PAYG Billed", "Pay-as-you-go billed in Azure", FORMAT_AMOUNT),
    "[PAYG Credits]": column("PAYG Credits", "Pay-as-you-go credits in Azure", FORMAT_WHOLE),
    "[PAYG Currency]": column("PAYG Currency", "Currency"),
    "[Export Credits]": column("Export Credits", "Export credits", FORMAT_WHOLE),
    "[Azure Rows]": column("Azure Rows", "Azure AI cost rows", FORMAT_WHOLE),
    "[PAYG Rows]": column("PAYG Rows", "Pay-as-you-go rows", FORMAT_WHOLE),
    "[M365 People]": column("M365 People", "M365 active people", FORMAT_WHOLE),
    "[Copilot Share]": column("Copilot Share", "Copilot share of M365 active", FORMAT_PERCENT),
    "[Configured Agents]": column("Configured Agents", "Configured agents", FORMAT_WHOLE),
    "[Unused Agents]": column("Unused Agents", "Configured, no activity", FORMAT_WHOLE),
    "[No Sign-in Used]": column("No Sign-in Used", "In use without sign-in", FORMAT_WHOLE),
    "[Tenant-wide Used]": column("Tenant-wide Used", "In use and shared tenant-wide", FORMAT_WHOLE),
    "[Evaluated Sessions]": column("Evaluated Sessions", "Evaluated sessions", FORMAT_WHOLE),
    "[Error Rate]": column("Error Rate", "Session error rate", FORMAT_PERCENT),
    "[Positive Rate]": column("Positive Rate", "Positive feedback rate", FORMAT_PERCENT),
};
const NO_EXPORT_COLUMNS = notApplied("installed modules have no export organisation, licence or agent columns.");

/** Optional-module figures beside the export pages, for the selected dates only. */
export function a365OptionalEnrichment() {
    return {
        connection, query: enrichmentQuery, columnMetadata: enrichmentColumns,
        filters: withRules(A365_DASHBOARD, {
            organizations: NO_EXPORT_COLUMNS, licence: NO_EXPORT_COLUMNS, agentTypes: NO_EXPORT_COLUMNS, agentNames: NO_EXPORT_COLUMNS,
        }),
    };
}

const azureColumns: ColumnMetadataMap = {
    "[Resource]": column("Resource", "Resource"),
    "[Service]": column("Service", "Service"),
    "[Cost]": column("Cost", "Cost", FORMAT_AMOUNT),
    "[Currency]": column("Currency", "Currency"),
    "[Tokens]": column("Tokens", "Tokens", FORMAT_WHOLE),
    "[First Day]": column("First Day", "From", DATE),
    "[Last Day]": column("Last Day", "To", DATE),
};

/** Azure AI cost and tokens per resource, in the billing currency. */
export function a365AzureResources() {
    return { connection, filters, query: azureQuery, columnMetadata: azureColumns };
}

const configColumns: ColumnMetadataMap = {
    "[Agent]": column("Agent", "Agent"),
    "[Environment]": column("Environment", "Environment"),
    "[Authentication]": column("Authentication", "Authentication"),
    "[No sign-in]": column("No sign-in", "No sign-in"),
    "[Quarantined]": column("Quarantined", "Quarantined"),
    "[Shared tenant-wide]": column("Shared tenant-wide", "Shared tenant-wide"),
    "[Shared users]": column("Shared users", "Shared with", FORMAT_WHOLE),
    "[Connectors]": column("Connectors", "Connectors", FORMAT_WHOLE),
    "[MCP]": column("MCP", "MCP connectors", FORMAT_WHOLE),
    "[Knowledge]": column("Knowledge", "Knowledge sources", FORMAT_WHOLE),
    "[Web search]": column("Web search", "Web search"),
    "[Model]": column("Model", "Model"),
    "[Published]": column("Published", "Published", DATE),
};

/** Copilot Studio agent configuration from the latest Resource Graph snapshot. */
export function a365AgentConfiguration() {
    return { connection, filters, query: configQuery, columnMetadata: configColumns };
}

const defenderColumns: ColumnMetadataMap = {
    "[Tool]": column("Tool", "Tool"),
    "[Category]": column("Category", "Category"),
    "[Posture]": column("Posture", "Posture"),
    "[Devices]": column("Devices", "Devices", FORMAT_WHOLE),
    "[People]": column("People", "People", FORMAT_WHOLE),
    "[Events]": column("Events", "Events", FORMAT_WHOLE),
};

/** AI tools not marked Sanctioned seen on devices in the last 30 days of Defender data. */
export function a365ShadowAiTools() {
    return { connection, filters, query: defenderQuery, columnMetadata: defenderColumns };
}

const qualityColumns: ColumnMetadataMap = {
    "[Agent]": column("Agent", "Agent"),
    "[Sessions]": column("Sessions", "Sessions", FORMAT_WHOLE),
    "[Messages per session]": column("Messages per session", "Messages per session", FORMAT_RATE),
    "[Error rate]": column("Error rate", "Error rate", FORMAT_PERCENT),
    "[Seconds per session]": column("Seconds per session", "Seconds per session", FORMAT_RATE),
    "[Thumbs up]": column("Thumbs up", "Thumbs up", FORMAT_WHOLE),
    "[Thumbs down]": column("Thumbs down", "Thumbs down", FORMAT_WHOLE),
};

/** Agent session quality per agent, from parsed transcripts. */
export function a365AgentQuality() {
    return { connection, filters, query: qualityQuery, columnMetadata: qualityColumns };
}
