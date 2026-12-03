//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo } from "react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { useFilterContext } from "@/hooks/filter.context";
import { useSummaryQuery } from "@/hooks/use-table-query";
import { FILTER_KEYS, isTenantDefaultRange, type DateFilterValue, type FilterKey } from "@/lib/filters";
import { adoptionTrendWindow, AUDIT_WEEK_ANCHOR, POLICY_MEMBERS, TREND_WEEK } from "@/queries/adoption";
import { isoDate } from "@/queries/consumption";
import { addDays, completeWeeks, type DateSpan } from "@/queries/value";

/** The weeks are the tenant's, whoever the other filters pick, so only the dates narrow them. */
const WINDOW_IGNORED_FILTERS: readonly FilterKey[] = FILTER_KEYS.filter((key) => key !== "dateRange");

/** The date filter's fixed last day, or undefined when it runs to the last day loaded. */
export function rangeEnd(range: DateFilterValue | undefined): string | undefined {
    return range && !isTenantDefaultRange(range) ? range.to : undefined;
}

/**
 * The last complete day: the day before the last one loaded, since each load
 * reads up to the minute it starts, or the date filter's end when sooner.
 */
export function trendCompleteTo(rangeTo: string | undefined, loadedTo: string | undefined): string | undefined {
    if (!loadedTo) return undefined;
    const lastWhole = addDays(loadedTo, -1);
    return rangeTo && rangeTo < lastWhole ? rangeTo : lastWhole;
}

/** The whole Monday–Sunday weeks from the first day with activity to the last complete day. */
export function trendWeeks(firstDate: string | undefined, completeTo: string | undefined): DateSpan | undefined {
    return firstDate && completeTo ? completeWeeks({ from: firstDate, to: completeTo }, AUDIT_WEEK_ANCHOR) : undefined;
}

/** The trend's rows for whole weeks alone. A part week at either end would read as a fall. */
export function wholeWeekRows(table: DataTable, weeks: DateSpan | undefined): DataTable {
    const at = table.columns.findIndex((column) => column.name === TREND_WEEK);
    if (at < 0 || !weeks) return { ...table, rows: [] };
    return {
        ...table,
        rows: table.rows.filter((row) => {
            const week = isoDate(row[at]);
            return week !== undefined && week >= weeks.from && addDays(week, 6) <= weeks.to;
        }),
    };
}

/**
 * The trend with each week's Cowork policy members alongside. Weeks before
 * the first snapshot have none, so their line starts later.
 */
export function withPopulation(trend: DataTable, population: DataTable | undefined): DataTable {
    const weekAt = population?.columns.findIndex((column) => column.name === TREND_WEEK) ?? -1;
    const membersAt = population?.columns.findIndex((column) => column.name === POLICY_MEMBERS) ?? -1;
    const trendWeekAt = trend.columns.findIndex((column) => column.name === TREND_WEEK);
    if (!population || weekAt < 0 || membersAt < 0 || trendWeekAt < 0) return trend;

    const members = new Map<string, unknown>();
    for (const row of population.rows) {
        const week = isoDate(row[weekAt]);
        if (week) members.set(week, row[membersAt]);
    }
    return {
        columns: [...trend.columns, population.columns[membersAt]],
        rows: trend.rows.map((row) => [...row, members.get(isoDate(row[trendWeekAt]) ?? "") ?? null]),
    };
}

export interface TrendWeeks {
    /** The whole weeks the Cowork trend shows; undefined until known or when none fits. */
    weeks: DateSpan | undefined;
    /** The last complete day loaded, inside the date filter. */
    completeTo: string | undefined;
    /** The latest day loaded, whatever the filters. */
    loadedTo: string | undefined;
    loaded: boolean;
    error: string | undefined;
    refetch: () => void;
}

/** The whole weeks the Cowork trend can show. Asks nothing unless `enabled`. */
export function useTrendWeeks(enabled: boolean): TrendWeeks {
    const { filters, applicable } = useFilterContext();
    const source = adoptionTrendWindow();
    const dates = useSummaryQuery(enabled ? source : { ...source, query: "" }, [], WINDOW_IGNORED_FILTERS);

    // A skipped query keeps its last answer, so it's read only while asked.
    const firstDate = enabled ? isoDate(dates.row?.["[First Date]"]) : undefined;
    const loadedTo = enabled ? isoDate(dates.row?.["[Loaded To]"]) : undefined;
    const rangeTo = applicable.includes("dateRange") ? rangeEnd(filters.dateRange) : undefined;
    const completeTo = trendCompleteTo(rangeTo, loadedTo);
    const weeks = useMemo(() => trendWeeks(firstDate, completeTo), [firstDate, completeTo]);

    const error = enabled ? dates.error : undefined;
    return {
        weeks,
        completeTo,
        loadedTo,
        loaded: !enabled || error !== undefined || dates.loaded,
        error,
        refetch: () => {
            if (enabled) dates.refetch();
        },
    };
}
