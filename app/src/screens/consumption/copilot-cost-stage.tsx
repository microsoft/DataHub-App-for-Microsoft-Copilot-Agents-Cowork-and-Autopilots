//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { DataGrid, type GridColumnDef } from "@microsoft/fabric-datagrid";
import { NotFilteredHint } from "@/components/not-filtered-hint";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { Panel } from "@/components/report-panels";
import { Section } from "@/components/section";
import { useConsumptionTableParts } from "@/hooks/use-consumption-query";
import { useThemeContext } from "@/hooks/theme.context";
import { gridHeight } from "@/lib/chart-height";
import { isMissingFromModelError } from "@/lib/model-errors";
import { COPILOT_COST_PARTS, copilotCostAggregates } from "@/queries/consumption";

const SOURCE = copilotCostAggregates();
const BASE_COLUMNS: GridColumnDef[] = [
    { id: "As Of", header: "Date", width: 160 },
    { id: "Category", header: "Category", width: 220 },
    { id: "Unit", header: "Unit", width: 120 },
    { id: "Consumed", header: "Consumed", width: 140, numericStyling: true },
];
const BALANCE_COLUMNS: GridColumnDef[] = [
    ...BASE_COLUMNS,
    { id: "Purchased", header: "Purchased", width: 140, numericStyling: true },
    { id: "Remaining", header: "Remaining", width: 140, numericStyling: true },
];
const LABELS = {
    Service: ["Service usage", "Daily usage by service and unit."],
    Funding: ["Funding usage", "Monthly usage by funding class and unit."],
    Balance: ["Tenant balance", "Balance snapshots by billing method and unit."],
} as const;

export function CopilotCostStage() {
    const parts = useConsumptionTableParts(SOURCE, COPILOT_COST_PARTS);
    const { theme } = useThemeContext();
    const result = parts.Service;
    const empty = COPILOT_COST_PARTS.every((part) => parts[part].table?.rows.length === 0);

    return (
        <Section
            title="Microsoft 365 Copilot Cost Management (preview)"
            description="Tenant-wide Graph API aggregates are separate from person-level Cowork usage. Service, funding and balance figures overlap and must not be added together."
        >
            <NotFilteredHint from={[result.notFilteredBy]} />
            {result.error !== undefined ? (
                isMissingFromModelError(result.error) ? (
                    <QueryEmpty title="Updated consumption model required" description="Update the consumption model to view the optional Cost Management API data." />
                ) : <QueryError message={result.error} onRetry={result.refetch} />
            ) : !result.table ? <QueryLoading /> : empty ? (
                <QueryEmpty title="No Cost Management data" description="No tenant-wide aggregates are available to you. Check the preview collector and model refresh, or your access scope." />
            ) : (
                <>
                    <p className="text-[length:var(--text-300)] leading-300 text-muted-foreground">
                        Each list shows the most recent 250 rows, including ties. Quantities retain their reported units and are not currency.
                    </p>
                    {COPILOT_COST_PARTS.map((part) => (
                        <Panel
                            key={part}
                            result={parts[part]}
                            height={gridHeight(parts[part].table?.rows.length ?? 0)}
                            emptyTitle={`No ${LABELS[part][0].toLowerCase()}`}
                            emptyDescription="No rows are available for this aggregate."
                        >
                            {(table) => (
                                <DataGrid
                                    columns={part === "Balance" ? BALANCE_COLUMNS : BASE_COLUMNS}
                                    data={table}
                                    theme={theme}
                                    header={{ title: LABELS[part][0], subtitle: LABELS[part][1] }}
                                />
                            )}
                        </Panel>
                    ))}
                </>
            )}
        </Section>
    );
}
