//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo, useState } from "react";
import { DataGrid, type GridColumnDef } from "@microsoft/fabric-datagrid";
import { ChoiceMenu } from "@/components/choice-menu";
import { stageAnchor } from "@/components/destinations";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { NotFilteredHint } from "@/components/not-filtered-hint";
import { QueryEmpty, QueryError } from "@/components/query-states";
import { ChartPanel, KpiRowState, NoteCard, Panel } from "@/components/report-panels";
import { Section } from "@/components/section";
import { SegmentedControl } from "@/components/segmented-control";
import { SourceError } from "@/components/source-states";
import { useThemeContext } from "@/hooks/theme.context";
import { useSummaryQuery, useTableQuery } from "@/hooks/use-table-query";
import { gridHeight, rowChartHeight } from "@/lib/chart-height";
import { isBusyMessage } from "@/lib/query-scheduler";
import { readNumber, readText } from "@/lib/summary-row";
import { formatCell } from "@/lib/tree-grid";
import { creditsByGroup } from "@/queries/a365/credits-by-group";
import { creditsServices } from "@/queries/a365/credits-services";
import { creditGroups, type CreditGroup, type CreditLens } from "@/queries/a365/credits-shared";
import { creditsSummary } from "@/queries/a365/credits-summary";
import { creditsWeekly } from "@/queries/a365/credits-weekly";
import { a365Connection } from "@/queries/shared";

const LENSES = [{ id: "credits", label: "Credits" }, { id: "cost", label: "Cost" }] as const;
const EMPTY = "No visible Consumption Insights rows in this selection. Check the export, selected dates and minimum group size.";
const COLUMNS: GridColumnDef[] = [
    { id: "Group", header: "Group", width: 220 },
    { id: "Users", header: "People", width: 90, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Credits", header: "Credits", width: 128, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Credits Per User", header: "Credits / person", width: 136, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Total Cost", header: "Export cost (USD)", width: 144, numericStyling: true, cellRenderer: formatCell("money") },
    { id: "Cost Per User", header: "USD / person", width: 124, numericStyling: true, cellRenderer: formatCell("money") },
    { id: "Limited Users", header: "People with limit", width: 144, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Observed Exceedance Users", header: "Daily exceedance", width: 152, numericStyling: true, cellRenderer: formatCell("whole") },
];

/** Source-reported credits and cost only: commercial terms never reprice this stage. */
export function A365CreditsStage({ focus, stage }: { focus?: "cowork"; stage?: "a365-credits" }) {
    const [lens, setLens] = useState<CreditLens>("credits");
    const [service, setService] = useState<string | undefined>(focus === "cowork" ? "cowork-workiq" : undefined);
    const [groupBy, setGroupBy] = useState<CreditGroup>("organization");
    const { theme } = useThemeContext();
    const services = useMemo(
        () => service === "cowork-workiq" ? ["Cowork", "WorkIQ"] : service?.startsWith("service:") ? [service.slice(8)] : undefined,
        [service],
    );
    const options = useTableQuery(creditsServices());
    const serviceChoices = useMemo(() => {
        const index = options.table?.columns.findIndex((column) => column.name === "Service") ?? -1;
        const values = index < 0 ? [] : [...new Set(
            options.table!.rows.map((row) => row[index]).filter((value): value is string => typeof value === "string" && value.length > 0),
        )];
        if (service?.startsWith("service:") && !values.includes(service.slice(8))) values.push(service.slice(8));
        return [
            { value: "cowork-workiq", label: "Cowork / WorkIQ" },
            ...values.sort().map((value) => ({ value: `service:${value}`, label: value })),
        ];
    }, [options.table, service]);
    const summary = useSummaryQuery(creditsSummary({ services }));
    const weeklySource = creditsWeekly({ services, lens });
    const weekly = useTableQuery(weeklySource);
    const serviceSource = creditsServices({ services, lens });
    const byService = useTableQuery(serviceSource);
    const groups = useTableQuery(creditsByGroup({ services, groupBy }));
    const row = summary.row;
    const first = readText(row, "[First Day]")?.slice(0, 10);
    const last = readText(row, "[Last Day]")?.slice(0, 10);
    const observed = first && last ? `${first} – ${last}` : undefined;
    const anchor = stageAnchor(stage ?? (focus === "cowork" ? "cowork-credits" : "consumption-overview"));
    const title = stage ? "A365 credits" : focus === "cowork" ? "Cowork / WorkIQ credits" : "Copilot credits";
    const noVisibleCredits = summary.loaded && readNumber(row, "[Credits Used]") === undefined;

    if (summary.error && !isBusyMessage(summary.error)) {
        return <SourceError anchor={anchor} page={title} model="A365 Core" alias={a365Connection} message={summary.error} onRetry={summary.refetch} />;
    }

    return (
        <Section
            id={anchor}
            title={title}
            description="Consumption Insights is the single source for these credits and USD costs. Studio billing and Azure details remain separate."
            actions={
                <div className="flex flex-wrap items-center gap-200">
                    <ChoiceMenu label="Service" allLabel="All services" choices={serviceChoices} value={service} onChange={setService} />
                    <ChoiceMenu label="Group by" allLabel="Organization" choices={creditGroups.filter((group) => group.value !== "organization")}
                        value={groupBy === "organization" ? undefined : groupBy}
                        onChange={(value) => setGroupBy(value === "function" ? "function" : "organization")} />
                    <SegmentedControl label="Credit metric" options={LENSES} value={lens} onChange={setLens} />
                </div>
            }
        >
            <NotFilteredHint from={[summary.notFilteredBy, weekly.notFilteredBy, groups.notFilteredBy]} />
            {options.error && <QueryError message={options.error} onRetry={options.refetch} />}
            {noVisibleCredits ? <QueryEmpty title="No visible credits" description={EMPTY} /> : (
                <KpiRowState summary={summary} count={4} className="grid gap-300 md:grid-cols-2 xl:grid-cols-4" emptyTitle="No visible credits" emptyDescription={EMPTY}>
                    <KpiCard label="Credits used" value={readNumber(row, "[Credits Used]")} emphasis={lens === "credits"} detail={observed} />
                    <KpiCard label="Export cost (USD)" value={readNumber(row, "[Total Cost]")} format="money" prefix="$" emphasis={lens === "cost"}
                        detail={<KpiStat label="Observed / credit" value={readNumber(row, "[Blended Rate]")} format="price" prefix="$" />} />
                    <KpiCard label="Consuming people" value={readNumber(row, "[Consuming Users]")}
                        detail={<KpiStat label={lens === "cost" ? "USD / person" : "Credits / person"}
                            value={readNumber(row, lens === "cost" ? "[Cost Per User]" : "[Credits Per User]")}
                            format={lens === "cost" ? "money" : "whole"} />} />
                    <KpiCard label="Spending policies" value={readNumber(row, "[Policies]")}
                        detail={<div className="flex flex-col gap-100">
                            <KpiStat label="People with a recorded limit" value={readNumber(row, "[Limited Users]")} />
                            <KpiStat label="Observed daily exceedance" value={readNumber(row, "[Observed Exceedance Users]")} />
                        </div>} />
                </KpiRowState>
            )}
            <div className="grid gap-400 xl:grid-cols-3">
                <div className="min-w-0 xl:col-span-2">
                    <ChartPanel result={weekly} spec={weeklySource.vegaLiteSpec}
                        height={rowChartHeight(byService.table?.rows.length ?? 0, { min: 360, perRow: 26, chrome: 110 })}
                        title={lens === "cost" ? "Export cost by week" : "Credits by week"}
                        subtitle="Selected services and dates · partial weeks contain only the selected days"
                        emptyTitle="No weekly credits" emptyDescription={EMPTY} />
                </div>
                <div className="min-w-0">
                    <ChartPanel result={byService} spec={serviceSource.vegaLiteSpec}
                        height={rowChartHeight(byService.table?.rows.length ?? 0, { min: 360, perRow: 26, chrome: 110 })}
                        title={lens === "cost" ? "Export cost by service" : "Credits by service"}
                        subtitle="Same selection · never added to the total a second time"
                        emptyTitle="No service credits" emptyDescription={EMPTY} />
                </div>
            </div>
            <Panel result={groups} height={gridHeight(groups.table?.rows.length ?? 0)}
                emptyTitle="No group credits" emptyDescription={EMPTY}>
                {(table) => <DataGrid data={table} columns={COLUMNS} theme={theme}
                    header={{ title: `Credits by ${groupBy === "function" ? "function" : "organization"}`, subtitle: "Top 40 by credits · distinct people within each group; not additive across services or policies" }} />}
            </Panel>
            <p className="text-200 leading-200 text-muted-foreground">
                Daily exceedance counts distinct people with a daily selected-service total above a recorded positive user limit.
                Policy reset cadence and historical limits are not supplied: this is not compliance, remaining allowance or a right-sizing recommendation.
            </p>
            <NoteCard title="How to read these credits" notes={[
                { term: "One cost source", text: "Cost_in_USD from Consumption Insights, once. Agent-billed exports, Cowork activity and Copilot Studio tenant billing can overlap and are not added here." },
                { term: "Observed rate", text: "Export cost divided by export credits. Commercial terms do not reprice source-reported costs; use the optional billing views for those scenarios." },
                { term: "Policy observations", text: "A person with several policies is counted once. No allowance percentage or headroom is shown without a verified reset cadence. Blank means no qualifying limits or the minimum group size suppressed the result." },
                { term: "Coverage", text: "All services means everything present in this export, not all tenant billing. Missing or suppressed rows are never replaced with another source." },
                { term: "Privacy", text: "Selections and breakdowns need at least five consuming people, or the source's higher threshold. Suppressed breakdowns may not add up to the visible total. This display protection does not replace source access controls." },
            ]} />
        </Section>
    );
}
