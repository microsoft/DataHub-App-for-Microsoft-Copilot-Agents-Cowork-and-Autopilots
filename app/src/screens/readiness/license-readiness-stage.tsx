//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo } from "react";
import { DataGrid, type GridColumnDef } from "@microsoft/fabric-datagrid";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { stageAnchor } from "@/components/destinations";
import { NotFilteredHint } from "@/components/not-filtered-hint";
import { ExpansionMap } from "./expansion-map";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { Section } from "@/components/section";
import { TruncationNote } from "@/components/truncation-note";
import { useThemeContext } from "@/hooks/theme.context";
import { useOrgAttribute } from "@/hooks/filter.context";
import { useFilteredQuery } from "@/hooks/use-filtered-query";
import { useM365Activity } from "@/hooks/use-m365-activity";
import { formatKpi } from "@/lib/format-kpi";
import { listCount, listTotal } from "@/lib/list-total";
import { columnFormat, columnHeat, heatRenderer } from "@/lib/heat";
import { withOrgAttribute } from "@/lib/org-attribute";
import { readNumber, readText, toSummaryRow } from "@/lib/summary-row";
import { toDataTable } from "@/lib/to-data-table";
import { SMALL } from "@/lib/type-scale";
import { cn } from "@/lib/utils";
import {
    licenseCandidates,
    licenseCandidatesM365,
    licenseDemandSummary,
    licenseEstateSummary,
    licenseMismatchReason,
    licensePriorityByOrg,
} from "@/queries/licensing";

const MAP_FIELDS = { score: "Priority Score", people: "Active Unlicensed Users" };
const MAP_TITLES = { score: "Priority score", people: "Active unlicensed users" };
const MAP_DETAILS = [
    { field: "Active Days Per Week", title: "Active days per week", format: ",.1f" },
    { field: "Sessions Per User Per Week", title: "Sessions per user per week", format: ",.1f" },
] as const;
const MAP_EMPTY = {
    title: ({ noun }: { noun: string }) => `No unlicensed demand by ${noun}`,
    description: "Nobody without a licence has recorded Copilot use in the current selection.",
};
const mapMethod = (noun: string) =>
    `Priority score: 60% how much the ${noun}'s typical unlicensed user uses Copilot (tasks a week, full marks at 30) and 40% how often (active days a week, full marks at 5).`;

function candidateColumns(orgLabel: string, table: DataTable | undefined, withBreadth: boolean): GridColumnDef[] {
    const columns: GridColumnDef[] = [
        { id: "Rank", header: "Rank", width: 88, numericStyling: true },
        { id: "User", header: "User", width: 260 },
        { id: "Organization", header: orgLabel, minWidth: 160 },
        // Short headers, each wide enough for its sort arrow; the subtitle says sessions and active days are per week.
        // The user and organization share the rest.
        {
            id: "Priority Score",
            header: "Priority score",
            width: 124,
            numericStyling: true,
            cellRenderer: heatRenderer({
                domain: columnHeat(table, "Priority Score"),
                format: columnFormat(table, "Priority Score"),
            }),
        },
        { id: "Sessions Per Week", header: "Sessions", width: 96, numericStyling: true },
        { id: "Active Days Per Week", header: "Active days", width: 116, numericStyling: true },
    ];
    if (withBreadth) {
        columns.push({ id: "Workloads Per Day", header: "Workloads per day", width: 156, numericStyling: true });
    }
    return columns;
}

/**
 * Expansion demand from observed unlicensed use. Idle licences live in Optimise.
 */
export function LicenseReadinessStage() {
    const { theme } = useThemeContext();
    const org = useOrgAttribute();

    const demand = useFilteredQuery(licenseDemandSummary());
    const estate = useFilteredQuery(licenseEstateSummary());
    // With Microsoft 365 activity matched to people, the score also weighs how widely they work across it.
    const m365 = useM365Activity();
    const withBreadth = m365.state === "ready" && !m365.concealed;
    const candidates = useMemo(
        () => withOrgAttribute(withBreadth ? licenseCandidatesM365() : licenseCandidates(), org),
        [withBreadth, org],
    );
    const candidatesResult = useFilteredQuery({
        connection: candidates.connection,
        query: m365.state === "loading" ? "" : candidates.query,
    });

    const demandRow = useMemo(
        () => (demand.data?.status === "success" ? toSummaryRow(demand.data.table) : undefined),
        [demand.data],
    );
    const estateRow = useMemo(
        () => (estate.data?.status === "success" ? toSummaryRow(estate.data.table) : undefined),
        [estate.data],
    );
    const candidatesTable = useMemo(
        () =>
            candidatesResult.data?.status === "success"
                ? toDataTable(candidatesResult.data.table, candidates.columnMetadata)
                : undefined,
        [candidatesResult.data, candidates.columnMetadata],
    );
    const columns = useMemo(
        () => candidateColumns(org.label, candidatesTable, withBreadth),
        [org.label, candidatesTable, withBreadth],
    );

    const summaryError =
        demand.data?.status === "error"
            ? { message: demand.data.error.message, retry: demand.refetch }
            : estate.data?.status === "error"
              ? { message: estate.data.error.message, retry: estate.refetch }
              : undefined;
    const summaryLoading = demand.isLoading || !demand.data || estate.isLoading || !estate.data;
    const evidenceNotice = readText(estateRow, "[License Evidence Notice]");
    // The roster doesn't join to the people using Copilot, so everyone reads as unlicensed.
    const unreconciled = readNumber(estateRow, "[License Inventory Usable]") === 0;
    const mismatchReason = unreconciled ? licenseMismatchReason(evidenceNotice) : undefined;

    return (
        <Section
            id={stageAnchor("license-readiness")}
            title="License readiness"
            description="Who is already reaching for Copilot without a licence. Review idle seats in Optimise before purchasing more."
        >
            {unreconciled && (
                <p role="status" className={cn(SMALL, "max-w-[90ch] rounded-md bg-secondary px-300 py-200 text-foreground")}>
                    {mismatchReason ? (
                        <>Licenses don't match the people using Copilot, so the list below may include people who already have a license. {mismatchReason}</>
                    ) : (
                        <>
                            Licenses don't match the people using Copilot, so everyone here counts as unlicensed and the list
                            below may include people who already have a license. This is usually because Microsoft 365 reports
                            hide user names: in the Microsoft 365 admin center, go to Settings &gt; Org settings &gt; Reports,
                            untick "Display concealed user, group, and site names in all reports", then run the pipeline again.
                        </>
                    )}
                </p>
            )}

            {summaryError ? (
                <QueryError message={summaryError.message} onRetry={summaryError.retry} />
            ) : summaryLoading ? (
                <div className="grid gap-300 md:grid-cols-2">
                    <QueryLoading />
                    <QueryLoading />
                </div>
            ) : !demandRow && !estateRow ? (
                <QueryEmpty
                    title="No license readiness data"
                    description="The semantic model returned no rows for the current selection."
                />
            ) : (
                <div className="grid gap-300 md:grid-cols-2">
                    <KpiCard
                        label="Active unlicensed users"
                        value={readNumber(demandRow, "[Active Unlicensed Users]")}
                        emphasis
                        detail={
                            <div className="flex flex-col gap-100">
                                <KpiStat
                                    label="Share of active users"
                                    value={readNumber(demandRow, "[Unlicensed Share]")}
                                    format="percent"
                                />
                                <KpiStat
                                    label="Median sessions/user/week"
                                    value={readNumber(demandRow, "[Median Sessions Per User Per Week]")}
                                    format="rate"
                                />
                            </div>
                        }
                    />
                    <KpiCard
                        label="Observed unlicensed use"
                        value={readNumber(demandRow, "[Observed Sessions Per User Per Week]")}
                        format="rate"
                        detail="sessions per user per week, averaged across the active unlicensed population"
                    />
                </div>
            )}

            <NotFilteredHint from={[estate.notFilteredBy]} />

            <ExpansionMap
                query={licensePriorityByOrg}
                fields={MAP_FIELDS}
                titles={MAP_TITLES}
                unit="active unlicensed users"
                details={MAP_DETAILS}
                method={mapMethod}
                empty={MAP_EMPTY}
            />

            <div className="flex h-[560px] flex-col">
                {candidatesResult.data?.status === "error" ? (
                    <QueryError
                        className="h-full"
                        message={candidatesResult.data.error.message}
                        onRetry={candidatesResult.refetch}
                    />
                ) : candidatesResult.isLoading || !candidatesTable ? (
                    <QueryLoading className="h-full" />
                ) : candidatesTable.rows.length === 0 ? (
                    <QueryEmpty
                        className="h-full"
                        title="Nobody to license next"
                        description="No active unlicensed users have enough observed activity to rank in the current selection."
                    />
                ) : (
                    <DataGrid
                        columns={columns}
                        data={candidatesTable}
                        defaultSort={[{ columnId: "Rank", direction: "asc" }]}
                        theme={theme}
                        header={{
                            title: "Who to license next",
                            subtitle: `${formatKpi(listCount(candidatesTable), "whole")} unlicensed users, ranked by priority score${
                                withBreadth
                                    ? ": how much they use Copilot, and how many Microsoft 365 workloads they use a day"
                                    : ""
                            }. Sessions and active days are per week.${unreconciled ? " Some may already have a license: see the note above." : ""}`,
                        }}
                    />
                )}
            </div>
            {candidatesTable && !candidatesResult.isLoading && candidatesResult.data?.status === "success" && (
                <TruncationNote
                    shown={candidatesTable.rows.length}
                    total={listTotal(candidatesTable)}
                    noun="unlicensed users"
                    by="by priority score"
                />
            )}

            {evidenceNotice && !mismatchReason && (
                <div className="flex flex-col gap-200">
                    {evidenceNotice && (
                        <p className="max-w-[90ch] text-[length:var(--text-300)] leading-300 text-muted-foreground">
                            {evidenceNotice}
                        </p>
                    )}
                </div>
            )}
        </Section>
    );
}
