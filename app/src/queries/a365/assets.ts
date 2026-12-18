// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { TableSource } from "@/hooks/use-table-query";
import { A365_DASHBOARD } from "@/lib/filter-profiles";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_MONEY, FORMAT_PERCENT, FORMAT_RATE, FORMAT_WHOLE } from "../shared";
import inventory from "./asset-inventory.dax?raw";
import summary from "./asset-summary.dax?raw";
import useCases from "./asset-use-cases.dax?raw";

const column = (name: string, displayName = name, format?: string) => ({ name, displayName, ...(format ? { format } : {}) });
const columns = (...list: ReturnType<typeof column>[]): ColumnMetadataMap =>
    Object.fromEntries(list.map(item => [`[${item.name}]`, item]));

/** The trend's two halves and agent activity the agent list can't name. */
export const assetSummary: TableSource = {
    connection, filters: A365_DASHBOARD, query: summary,
    columnMetadata: columns(column("First"), column("Earlier To"), column("Later From"), column("Last"),
        column("People", "People", FORMAT_WHOLE), column("Autopilot People", "Autopilot people", FORMAT_WHOLE),
        column("Unlisted People", "People", FORMAT_WHOLE),
        column("Unlisted Share", "Share of sessions", FORMAT_PERCENT)),
};

/** One row per agent name: copies, reach, use, trend, use cases and cost. */
export const assetInventory: TableSource = {
    connection, filters: A365_DASHBOARD, query: inventory,
    columnMetadata: columns(column("Asset", "Agent"), column("Type"), column("Built by"), column("Published from"),
        column("Copies", "Copies", FORMAT_WHOLE), column("Copies used", "Copies used", FORMAT_WHOLE),
        column("People", "People", FORMAT_WHOLE), column("Sessions", "Sessions", FORMAT_WHOLE),
        column("Per person", "Sessions per person", FORMAT_RATE), column("Trend", "People trend", FORMAT_PERCENT),
        column("Use cases", "Use cases", FORMAT_WHOLE), column("Cost", "Cost (USD)", FORMAT_MONEY)),
};

/** Use case by agent: people, attributed sessions and the agent's share of the use case. */
export const assetUseCases: TableSource = {
    connection, filters: A365_DASHBOARD, query: useCases,
    columnMetadata: columns(column("Use case"), column("Agent"), column("People", "People", FORMAT_WHOLE),
        column("Attributed sessions", "Attributed sessions", FORMAT_WHOLE),
        column("Share of use case", "Share of use case", FORMAT_PERCENT)),
};
