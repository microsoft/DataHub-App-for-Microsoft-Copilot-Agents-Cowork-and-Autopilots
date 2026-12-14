//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo, useState } from "react";
import { VegaVisual } from "@/components/vega-visual";
import { Headlined, HEADLINE_SPACE } from "@/components/headlined";
import { stageAnchor } from "@/components/destinations";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { Section } from "@/components/section";
import { SegmentedControl } from "@/components/segmented-control";
import { useThemeContext } from "@/hooks/theme.context";
import { useFilterContext } from "@/hooks/filter.context";
import { formatWholeWeeks } from "@/hooks/use-cowork-weeks";
import { useFilteredQuery } from "@/hooks/use-filtered-query";
import { PRODUCTS, selectedCohort } from "@/lib/filters";
import { formatFreshnessDate } from "@/lib/freshness";
import { readNumber, readText, type SummaryRow } from "@/lib/summary-row";
import { toDataTable } from "@/lib/to-data-table";
import { cn } from "@/lib/utils";
import { adoptionTrend, adoptionTrendPopulation, type AdoptionTrendMeasure } from "@/queries/adoption";
import { adoptionTrendHeadline } from "./headlines";
import { useAdoptionSummary } from "./use-adoption-summary";
import { useCoworkHours, type CoworkHours } from "./use-cowork-hours";
import { useTrendWeeks, wholeWeekRows, withPopulation } from "./use-trend-weeks";

/** The products usage is reported across, alongside the overall total. */
const surfaces = [
    { id: "overall", label: "Overall", usersColumn: "[Overall Users]", rateColumn: "[Overall SPUW]" },
    { id: "copilot", label: "Copilot Chat", usersColumn: "[Chat Users]", rateColumn: "[Chat SPUW]" },
    { id: "agents", label: "Agents", usersColumn: "[Agent Users]", rateColumn: "[Agent SPUW]" },
    { id: "cowork", label: "Cowork", usersColumn: "[Cowork Users]", rateColumn: "[Cowork SPUW]" },
    { id: "code", label: "Code", usersColumn: "[Code Users]", rateColumn: "[Code SPUW]" },
    { id: "autopilot", label: "Autopilot", usersColumn: "[Autopilot Users]", rateColumn: "[Autopilot SPUW]" },
] as const;

type Surface = (typeof surfaces)[number];

const coworkSurface = surfaces.find((surface) => surface.id === "cowork")!;

const PICKABLE = PRODUCTS;

const trendMeasures: { id: AdoptionTrendMeasure; label: string }[] = [
    { id: "sessionsPerUser", label: "Per user" },
    { id: "sessions", label: "Sessions" },
    { id: "hours", label: "Hours" },
];

const coworkTrendMeasures: { id: AdoptionTrendMeasure; label: string }[] = [
    { id: "users", label: "Users" },
    ...trendMeasures,
];

const populationSource = adoptionTrendPopulation();

/** One surface's sessions per user per week, with its active users. */
function SurfaceCard({ surface, row, emphasis, coworkHours }: {
    surface: Surface;
    row: SummaryRow;
    emphasis: boolean;
    /** Show the Cowork card's own hours a week, as the All view does. */
    coworkHours: boolean;
}) {
    const absent = surface.id !== "overall" && readNumber(row, surface.usersColumn) === undefined;
    return (
        <KpiCard
            label={surface.label}
            value={readNumber(row, surface.rateColumn)}
            format="rate"
            emptyValue={absent ? "No activity" : undefined}
            emphasis={emphasis}
            detail={
                absent ? (
                    `No ${surface.label} activity in the selected period.`
                ) : (
                    <div className="flex flex-col gap-100">
                        <span className="block pb-100">sessions per user per week</span>
                        <KpiStat label="Active users" value={readNumber(row, surface.usersColumn)} />
                        {surface.id === "overall" && (
                            <KpiStat label="Sessions" value={readNumber(row, "[Overall Sessions]")} />
                        )}
                        {surface.id === "cowork" && coworkHours && (
                            <KpiStat label="Hours per week" value={readNumber(row, "[Cowork Hours Wk]")} format="hours" />
                        )}
                    </div>
                )
            }
        />
    );
}

/** The outcome, or under Cowork the task, returning the most expert-equivalent hours. */
function OutcomeCard({ label, outcome, note, className }: {
    label: string;
    outcome: string | undefined;
    note: string;
    className?: string;
}) {
    return (
        <div className={cn("flex flex-col gap-200 rounded-xl border border-border bg-card p-500", className)}>
            <span className="text-[length:var(--text-200)] leading-200 text-muted-foreground">{label}</span>
            <span className="text-[length:var(--text-500)] leading-500 font-semibold text-card-foreground">
                {outcome ?? "Not yet established"}
            </span>
            <p className="border-t border-border pt-200 text-[length:var(--text-200)] leading-300 text-muted-foreground">
                {note}
            </p>
        </div>
    );
}

/** Cowork's hours a week over the whole weeks Cost vs value counts, so the two pages agree. */
function CoworkHoursCard({ hours }: { hours: CoworkHours }) {
    if (hours.error) return <QueryError message={hours.error} onRetry={hours.refetch} />;
    if (!hours.loaded) return <QueryLoading />;
    const { perWeek, weeks, weekCount } = hours;
    const span = weeks && weekCount ? formatWholeWeeks(weeks) : undefined;
    return (
        <KpiCard
            label="Hours per week"
            value={perWeek}
            format="hours"
            emptyValue={span ? "No activity" : "No whole week"}
            detail={
                !span
                    ? "Needs a whole Sunday–Saturday week of Cowork activity in these dates."
                    : perWeek === undefined
                      ? `No Cowork hours in ${span}.`
                      : `Cowork's expert-equivalent time at typical effort, over ${span}. Same weeks as Cost vs value.`
            }
        />
    );
}

/**
 * Stage two of the funnel: how much the people who activated actually use it.
 *
 * Sessions per user per week is the spine of this stage — it is the one figure
 * that is comparable across Copilot Chat, Agents, Cowork, Code and Autopilot. Under
 * Activity = Cowork, only Cowork's own figures show.
 */
export function AdoptionStage() {
    const [picked, setMeasure] = useState<AdoptionTrendMeasure>();
    const { theme } = useThemeContext();
    const { filters, applicable } = useFilterContext();
    const cohort = selectedCohort(filters, applicable, PICKABLE);
    const highlighted = surfaces.find((surface) => surface.id === cohort) ?? surfaces[0];
    const coworkView = cohort === "cowork";
    // Under Cowork the trend opens on the people using it; Users is Cowork's alone.
    const measure: AdoptionTrendMeasure =
        picked === "users" && !coworkView ? "sessionsPerUser" : (picked ?? (coworkView ? "users" : "sessionsPerUser"));
    const summary = useAdoptionSummary();
    const coworkHours = useCoworkHours(coworkView);
    const trendWeeks = useTrendWeeks(coworkView);

    // Cowork's population by week, alongside the people using it. Fails soft:
    // without it, the line is left off.
    const populationResult = useFilteredQuery({
        connection: populationSource.connection,
        query: coworkView ? populationSource.query : "",
        columnMetadata: populationSource.columnMetadata,
    });
    const populationTable = useMemo(() => {
        // A skipped query keeps its last answer, so it's read only while asked.
        if (!coworkView || populationResult.data?.status !== "success") return undefined;
        const table = toDataTable(populationResult.data.table, populationSource.columnMetadata);
        return table.rows.length > 0 ? table : undefined;
    }, [coworkView, populationResult.data]);
    const populationSettled = !coworkView || !populationResult.isLoading;

    const trend = useMemo(
        () => adoptionTrend({ measure, cowork: coworkView, population: populationTable !== undefined }),
        [measure, coworkView, populationTable],
    );
    const trendResult = useFilteredQuery(
        { connection: trend.connection, query: trend.query, columnMetadata: trend.columnMetadata },
    );

    const summaryRow = summary.row;

    const trendTable = useMemo(() => {
        // The other view's answer stays until this one's lands, and doesn't fit this view's chart.
        if (trendResult.data?.status !== "success" || trendResult.columnMetadata !== trend.columnMetadata) return undefined;
        const table = toDataTable(trendResult.data.table, trend.columnMetadata);
        // Under Cowork, whole weeks alone: a part week at either end reads as a fall.
        return coworkView ? withPopulation(wholeWeekRows(table, trendWeeks.weeks), populationTable) : table;
    }, [trendResult.data, trendResult.columnMetadata, trend.columnMetadata, coworkView, trendWeeks.weeks, populationTable]);

    const topOutcome = readText(summaryRow, "[Overall Top Outcome]");
    const coworkUsers = readNumber(summaryRow, "[Cowork Users]");
    const chatUsers = readNumber(summaryRow, "[Chat Users]");
    const agentUsers = readNumber(summaryRow, "[Agent Users]");
    const codeUsers = readNumber(summaryRow, "[Code Users]");
    const autopilotUsers = readNumber(summaryRow, "[Autopilot Users]");
    const trendHeadline = useMemo(
        () =>
            trendTable
                ? adoptionTrendHeadline(
                      measure,
                      {
                          "Copilot Chat": chatUsers,
                          Agents: agentUsers,
                          Cowork: coworkUsers,
                          Code: codeUsers,
                          Autopilot: autopilotUsers,
                      },
                      coworkView,
                  )(trendTable)
                : undefined,
        [trendTable, measure, chatUsers, agentUsers, coworkUsers, codeUsers, autopilotUsers, coworkView],
    );
    const completeTo = formatFreshnessDate(trendWeeks.completeTo);
    const trendSubtitle = coworkView
        ? `Each point is a whole week, Monday to Sunday.${completeTo ? ` Data complete to ${completeTo}.` : ""}`
        : "Each point is a calendar week";

    return (
        <Section
            id={stageAnchor("adoption")}
            title="Adoption"
            description="How often the activated population comes back, measured the same way across every surface."
            actions={
                <SegmentedControl
                    label="Trend measure"
                    options={coworkView ? coworkTrendMeasures : trendMeasures}
                    value={measure}
                    onChange={setMeasure}
                />
            }
        >
            {summary.error ? (
                <QueryError message={summary.error} onRetry={summary.refetch} />
            ) : !summary.loaded ? (
                <div className={cn("grid gap-300", coworkView ? "md:grid-cols-3" : "md:grid-cols-3 xl:grid-cols-6")}>
                    {Array.from({ length: coworkView ? 3 : surfaces.length }, (_, index) => (
                        <QueryLoading key={index} />
                    ))}
                </div>
            ) : !summaryRow ? (
                <QueryEmpty
                    title="No adoption data"
                    description="The semantic model returned no rows for the current selection."
                />
            ) : coworkView ? (
                <div className="grid gap-300 md:grid-cols-3">
                    <SurfaceCard surface={coworkSurface} row={summaryRow} emphasis coworkHours={false} />
                    <CoworkHoursCard hours={coworkHours} />
                    <OutcomeCard
                        label="Top Cowork task"
                        outcome={readText(summaryRow, "[Cowork Top Outcome]")}
                        note="The Cowork task category returning the most expert-equivalent hours."
                    />
                </div>
            ) : (
                <>
                    <div className="grid gap-300 md:grid-cols-3 xl:grid-cols-6">
                        {surfaces.map((surface) => (
                            <SurfaceCard
                                key={surface.id}
                                surface={surface}
                                row={summaryRow}
                                emphasis={surface.id === highlighted.id}
                                coworkHours
                            />
                        ))}
                    </div>

                    <div className="grid gap-300 md:grid-cols-3">
                        <KpiCard
                            label="Hours per week"
                            value={readNumber(summaryRow, "[Overall Hours Wk]")}
                            format="hours"
                            detail="Expert-equivalent time returned across the whole population"
                        />
                        <OutcomeCard
                            label="Top value outcome"
                            outcome={topOutcome}
                            className="md:col-span-2"
                            note={
                                coworkUsers === undefined
                                    ? "Cowork is not reporting any activity in this tenant, so outcomes reflect the other products only."
                                    : "The outcome category contributing the most expert-equivalent hours."
                            }
                        />
                    </div>
                </>
            )}

            <div style={{ height: 420 + (trendHeadline ? HEADLINE_SPACE : 0) }}>
                {trendResult.data?.status === "error" ? (
                    <QueryError
                        className="h-full"
                        message={trendResult.data.error.message}
                        onRetry={trendResult.refetch}
                    />
                ) : trendWeeks.error ? (
                    <QueryError className="h-full" message={trendWeeks.error} onRetry={trendWeeks.refetch} />
                ) : trendResult.isLoading || !trendTable || !trendWeeks.loaded || !populationSettled ? (
                    <QueryLoading className="h-full" />
                ) : trendTable.rows.length === 0 ? (
                    <QueryEmpty
                        className="h-full"
                        title={coworkView ? "No whole week to show" : "No weekly history"}
                        description={
                            coworkView
                                ? "The trend counts whole weeks, Monday to Sunday, and none in the dates selected has Cowork activity."
                                : "There are no dated interactions in the current selection, so there is nothing to trend."
                        }
                    />
                ) : (
                    <Headlined text={trendHeadline}>
                        <VegaVisual
                            label="Weekly adoption trend"
                            spec={trend.vegaLiteSpec}
                            data={trendTable}
                            theme={theme}
                            header={{
                                title: "Weekly adoption trend",
                                subtitle: trendSubtitle,
                            }}
                        />
                    </Headlined>
                )}
            </div>
        </Section>
    );
}
