//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo, useState } from "react";
import { Headlined, HEADLINE_SPACE } from "@/components/headlined";
import { VegaVisual } from "@/components/vega-visual";
import { stageAnchor } from "@/components/destinations";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { Section } from "@/components/section";
import { SegmentedControl } from "@/components/segmented-control";
import { useFilterContext } from "@/hooks/filter.context";
import { useThemeContext } from "@/hooks/theme.context";
import { useFilteredQuery } from "@/hooks/use-filtered-query";
import { selectedCohort } from "@/lib/filters";
import { rowChartHeight } from "@/lib/chart-height";
import { readNumber, readText, toSummaryRow } from "@/lib/summary-row";
import { toDataTable } from "@/lib/to-data-table";
import { vivaUsageOn } from "@/lib/optional-modules";
import { topNote, topWithOther } from "@/lib/top-n";
import { taskBreakdown, taskDimensions, topOutcome, workSummary, type TaskDimension } from "@/queries/work";
import { COWORK_TASK_HEADLINE, TASK_BREAKDOWN_HEADLINES } from "./headlines";

/** Which summary columns each cohort card reads. */
const cards = [
    { id: "all", label: "Everyone", tasks: "[All Tasks]", users: "[All Users]", rate: "[All Rate]" },
    { id: "licensed", label: "Licensed", tasks: "[Licensed Tasks]", users: "[Licensed Users]", rate: "[Licensed Rate]" },
    {
        id: "unlicensed",
        label: "Unlicensed",
        tasks: "[Unlicensed Tasks]",
        users: "[Unlicensed Users]",
        rate: "[Unlicensed Rate]",
    },
    { id: "agents", label: "Agents", tasks: "[Agent Tasks]", users: "[Agent Users]", rate: "[Agent Rate]" },
    { id: "cowork", label: "Cowork", tasks: "[Cowork Tasks]", users: "[Cowork Users]", rate: "[Cowork Rate]" },
] as const;

// The Viva Insights exports carry no workflow action, so that lens would be one blank bar.
const pickableDimensions = () => (vivaUsageOn() ? taskDimensions.filter((option) => option.id !== "action") : taskDimensions);

const PICKABLE = ["licensed", "unlicensed", "agents", "cowork"] as const;

const coworkCard = cards.find((card) => card.id === "cowork")!;

/**
 * The Value destination's task breakdown: how much got done, and what kind of
 * work it was.
 *
 * Power BI spends thirty-nine visuals across the Activity page on this. Here
 * it is three queries — one row of headline figures with every cohort side by
 * side, the most common benefit for the selected group, and one breakdown
 * carrying all three lenses at once. Under Activity = Cowork, only Cowork's
 * card shows and the breakdown is by Cowork task category.
 */
export function TasksStage() {
    const [dimension, setDimension] = useState<TaskDimension>("behaviour");
    const { theme } = useThemeContext();
    const { filters, applicable } = useFilterContext();
    const cohort = selectedCohort(filters, applicable, PICKABLE);
    const highlighted = cards.find((card) => card.id === cohort) ?? cards[0];
    const coworkView = cohort === "cowork";
    const shown = coworkView ? [coworkCard] : cards;
    const summary = useFilteredQuery(workSummary());
    const outcome = useFilteredQuery(topOutcome());
    const breakdown = useMemo(() => taskBreakdown({ dimension, cowork: coworkView }), [dimension, coworkView]);
    const breakdownResult = useFilteredQuery({
        connection: breakdown.connection,
        query: breakdown.query,
    });

    const summaryRow = useMemo(
        () => (summary.data?.status === "success" ? toSummaryRow(summary.data.table) : undefined),
        [summary.data],
    );

    const breakdownTable = useMemo(
        () =>
            breakdownResult.data?.status === "success"
                ? toDataTable(breakdownResult.data.table, breakdown.columnMetadata)
                : undefined,
        [breakdownResult.data, breakdown.columnMetadata],
    );

    // The chosen lens's fifteen largest categories, and the rest as Other so the bars still add up to every task.
    const top = useMemo(() => {
        if (!breakdownTable) return undefined;
        const at = breakdownTable.columns.findIndex((column) => column.name === "Dimension");
        const lens = { ...breakdownTable, rows: breakdownTable.rows.filter((row) => row[at] === breakdown.dimension) };
        return topWithOther(lens, {
            label: "Category",
            by: "Tasks",
            sum: ["Tasks", "Share"],
            other: (count) => `Other (${count.toLocaleString("en-US")})`,
        });
    }, [breakdownTable, breakdown.dimension]);

    const benefit = useMemo(
        () => (outcome.data?.status === "success" ? readText(toSummaryRow(outcome.data.table), "[Top Value Outcome]") : undefined),
        [outcome.data],
    );

    // The benefit sentence above already names the leading value outcome, so that lens isn't headlined twice.
    const breakdownHeadline = useMemo(
        () =>
            !breakdownTable
                ? undefined
                : coworkView
                  ? COWORK_TASK_HEADLINE(breakdownTable)
                  : !(dimension === "outcome" && benefit)
                    ? TASK_BREAKDOWN_HEADLINES[dimension](breakdownTable)
                    : undefined,
        [breakdownTable, coworkView, dimension, benefit],
    );

    const grid = coworkView ? "grid gap-300 md:grid-cols-3" : "grid gap-300 md:grid-cols-2 xl:grid-cols-5";

    return (
        <Section
            id={stageAnchor("task-breakdown")}
            title="Task breakdown"
            description="How much work Copilot was asked to do, by whom, and what kind of work it was."
        >
            {summary.data?.status === "error" ? (
                <QueryError message={summary.data.error.message} onRetry={summary.refetch} />
            ) : summary.isLoading || !summary.data ? (
                <div className={grid}>
                    {shown.map((card) => (
                        <QueryLoading key={card.id} />
                    ))}
                </div>
            ) : !summaryRow ? (
                <QueryEmpty
                    title="No activity recorded"
                    description="The semantic model returned no rows. Check that the model has been refreshed since the last data load."
                />
            ) : (
                <div className={grid}>
                    {shown.map((card) => (
                        <KpiCard
                            key={card.id}
                            label={card.label}
                            value={readNumber(summaryRow, card.tasks)}
                            emphasis={card.id === highlighted.id}
                            detail={
                                <div className="flex flex-col gap-100">
                                    <KpiStat label="Active users" value={readNumber(summaryRow, card.users)} />
                                    <KpiStat
                                        label="Tasks per user"
                                        value={readNumber(summaryRow, card.rate)}
                                        format="rate"
                                    />
                                </div>
                            }
                        />
                    ))}
                </div>
            )}

            {benefit && (
                <p className="border-l-2 border-primary pl-400 text-[length:var(--text-400)] leading-400 text-foreground">
                    {coworkView
                        ? `The Cowork task with the most expert-equivalent hours is ${benefit}.`
                        : `The benefit people report most often is ${benefit.toLowerCase()}.`}
                </p>
            )}

            <div className="flex flex-col gap-300">
                {!coworkView && (
                    <div className="flex flex-wrap items-center gap-300">
                        <span aria-hidden="true" className="text-[length:var(--text-300)] leading-300 font-semibold text-foreground">
                            Break down by
                        </span>
                        <SegmentedControl
                            label="Break down by"
                            options={pickableDimensions()}
                            value={dimension}
                            onChange={setDimension}
                        />
                    </div>
                )}

                <div
                    style={{
                        height:
                            rowChartHeight(top?.table.rows.length ?? 12, { perRow: 28, chrome: 100, min: 240 }) +
                            (breakdownHeadline ? HEADLINE_SPACE : 0),
                    }}
                >
                    {breakdownResult.data?.status === "error" ? (
                        <QueryError
                            className="h-full"
                            message={breakdownResult.data.error.message}
                            onRetry={breakdownResult.refetch}
                        />
                    ) : breakdownResult.isLoading || !top ? (
                        <QueryLoading className="h-full" />
                    ) : top.table.rows.length === 0 ? (
                        <QueryEmpty
                            className="h-full"
                            title="Nothing to break down"
                            description="No rows carry a classification. Enrichment has to run before tasks can be grouped this way."
                        />
                    ) : (
                        <Headlined text={breakdownHeadline}>
                            <VegaVisual
                                label={breakdown.title}
                                spec={breakdown.vegaLiteSpec}
                                data={top.table}
                                theme={theme}
                                header={{
                                    title: breakdown.title,
                                    subtitle: top.shown < top.of
                                        ? `${topNote(top, "categories", "tasks")}, the rest as Other`
                                        : breakdown.subtitle,
                                }}
                            />
                        </Headlined>
                    )}
                </div>
            </div>
        </Section>
    );
}
