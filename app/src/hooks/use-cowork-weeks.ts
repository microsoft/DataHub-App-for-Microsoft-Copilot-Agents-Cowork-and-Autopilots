//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo } from "react";
import { useConsumptionSummary } from "@/hooks/use-consumption-query";
import { useSummaryQuery } from "@/hooks/use-table-query";
import { isConnectionConfigured } from "@/lib/connections";
import { FILTER_KEYS, formatDateRange, type FilterKey } from "@/lib/filters";
import { formatKpi } from "@/lib/format-kpi";
import { runtimeConfig } from "@/lib/runtime-config";
import { coworkCreditWeeks, isoDate } from "@/queries/consumption";
import { consumptionConnection } from "@/queries/shared";
import {
    addDays,
    completeWeeks,
    costValueWindow,
    overlapSpan,
    spanWeeks,
    WEEK_ANCHOR,
    type DateSpan,
} from "@/queries/value";

/** Costs aren't recorded by license, activity or agent, so only the date and org filters narrow this stage. */
export const COST_IGNORED_FILTERS: readonly FilterKey[] = FILTER_KEYS.filter(
    (key) => key !== "dateRange" && key !== "organizations",
);

/** Under Activity = Cowork, Cowork's credits are set against Cowork's work alone, so that filter applies too. */
export const COWORK_IGNORED_FILTERS: readonly FilterKey[] = COST_IGNORED_FILTERS.filter((key) => key !== "audience");

/** Whether the install set up Consumption Central, where the credit costs come from. */
export const CONSUMPTION_CONFIGURED = isConnectionConfigured(runtimeConfig().semanticModels, consumptionConnection);

/** A query left unasked. */
export const SKIP = { connection: "", query: "" };

/**
 * Whether the credit costs can be counted: Consumption Central isn't set up
 * (`off`), is still answering, couldn't be read, holds dates that miss the
 * activity entirely (`apart`), or is `ready`.
 */
export type CreditsState =
    | { kind: "off" }
    | { kind: "loading" }
    | { kind: "error"; message: string }
    | { kind: "apart"; held: DateSpan | undefined }
    | { kind: "ready" };

/** Where the credits stand, from the query for the dates Consumption Central `held` and their `overlap` with the activity. */
export function creditsState(
    configured: boolean,
    query: { error: string | undefined; loaded: boolean },
    overlap: DateSpan | undefined,
    held: DateSpan | undefined,
): CreditsState {
    if (!configured) return { kind: "off" };
    if (query.error !== undefined) return { kind: "error", message: query.error };
    if (!query.loaded) return { kind: "loading" };
    return overlap ? { kind: "ready" } : { kind: "apart", held };
}

/** The days compared: those both models hold once the credits count, else the activity's own, and none while the credits load. */
export function comparedDays(
    credits: CreditsState,
    overlap: DateSpan | undefined,
    activity: DateSpan | undefined,
): DateSpan | undefined {
    return credits.kind === "ready" ? overlap : credits.kind === "loading" ? undefined : activity;
}

export interface CoworkWeeks {
    /** From Cowork's first use to the last day ValueLens holds any activity, inside the filters. */
    activity: DateSpan | undefined;
    /** First to last day of the weeks Consumption Central holds Cowork credits for. */
    held: DateSpan | undefined;
    credits: CreditsState;
    /** The days compared, before they're cut to whole weeks. */
    basis: DateSpan | undefined;
    /** The whole Sunday–Saturday weeks every Cowork weekly figure is counted over; undefined until known or when none fits. */
    weeks: DateSpan | undefined;
    /** The last day ValueLens holds any activity for inside the date filter. */
    dataTo: string | undefined;
    /** True once the weeks are known, or known not to fit. */
    loaded: boolean;
    /** ValueLens couldn't be read. A Consumption Central error is in `credits`. */
    error: string | undefined;
    refetch: () => void;
}

/** "8 whole weeks: 7 Jun – 1 Aug 2026" */
export function formatWholeWeeks(weeks: DateSpan): string {
    const count = spanWeeks(weeks);
    return `${formatKpi(count, "whole")} whole ${count === 1 ? "week" : "weeks"}: ${formatDateRange(weeks.from, weeks.to)}`;
}

/**
 * The whole weeks Cowork's weekly figures are counted over, the same on every
 * page: from Cowork's first use, over the dates ValueLens and Consumption
 * Central both hold, inside the date, org and Activity filters. A part week at
 * either end would make a weekly figure read low. Asks nothing unless `enabled`.
 */
export function useCoworkWeeks(enabled: boolean): CoworkWeeks {
    const windowSource = costValueWindow();
    const source = enabled ? windowSource : { ...windowSource, query: "" };
    const lastWindow = useSummaryQuery(source, [], COST_IGNORED_FILTERS);
    const firstWindow = useSummaryQuery(source, [], COWORK_IGNORED_FILTERS);
    // A skipped query keeps its last answer, so each is read only while asked.
    const firstCowork = enabled ? isoDate(firstWindow.row?.["[First Date]"]) : undefined;
    const dataTo = enabled ? isoDate(lastWindow.row?.["[Last Date]"]) : undefined;
    const activity = useMemo(
        () => (firstCowork && dataTo ? { from: firstCowork, to: dataTo } : undefined),
        [firstCowork, dataTo],
    );

    // Cowork's credits come a week at a time, each week dated by its first day.
    const creditSource = coworkCreditWeeks();
    const creditWeeks = useConsumptionSummary(
        CONSUMPTION_CONFIGURED && enabled ? creditSource : { ...creditSource, ...SKIP },
    );
    const firstWeek = enabled ? isoDate(creditWeeks.row?.["[First Week]"]) : undefined;
    const lastWeek = enabled ? isoDate(creditWeeks.row?.["[Last Week]"]) : undefined;
    const held = useMemo(
        () => (firstWeek && lastWeek ? { from: firstWeek, to: addDays(lastWeek, 6) } : undefined),
        [firstWeek, lastWeek],
    );

    const overlap = useMemo(() => overlapSpan(activity, held), [activity, held]);
    const credits = creditsState(CONSUMPTION_CONFIGURED, creditWeeks, overlap, held);
    const basis = comparedDays(credits, overlap, activity);
    const weeks = useMemo(
        () => (enabled ? completeWeeks(basis, firstWeek ?? WEEK_ANCHOR) : undefined),
        [enabled, basis, firstWeek],
    );

    const error = enabled ? (lastWindow.error ?? firstWindow.error) : undefined;
    return {
        activity,
        held,
        credits,
        basis,
        weeks,
        dataTo,
        loaded: !enabled || error !== undefined || (lastWindow.loaded && firstWindow.loaded && credits.kind !== "loading"),
        error,
        refetch: () => {
            if (!enabled) return;
            lastWindow.refetch();
            firstWindow.refetch();
            if (CONSUMPTION_CONFIGURED) creditWeeks.refetch();
        },
    };
}
