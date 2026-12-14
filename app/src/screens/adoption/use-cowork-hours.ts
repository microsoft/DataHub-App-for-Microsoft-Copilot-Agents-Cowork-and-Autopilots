//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo } from "react";
import { useCoworkWeeks } from "@/hooks/use-cowork-weeks";
import { useSummaryQuery } from "@/hooks/use-table-query";
import { dateBetween, treatAs } from "@/lib/dax-filters";
import { readNumber } from "@/lib/summary-row";
import { adoptionCoworkHours } from "@/queries/adoption";
import { perWeek, spanWeeks, type DateSpan } from "@/queries/value";

export interface CoworkHours {
    /** Cowork's expert-equivalent hours a week at typical effort, over `weeks`. */
    perWeek: number | undefined;
    /** The whole Sunday–Saturday weeks counted, the same as Cost vs value's; undefined when none fits. */
    weeks: DateSpan | undefined;
    weekCount: number | undefined;
    loaded: boolean;
    error: string | undefined;
    refetch: () => void;
}

/**
 * Cowork's hours a week, counted over the whole weeks Cost vs value uses, so
 * the two pages agree. A part week would make the figure read low. Asks
 * nothing unless `enabled`.
 */
export function useCoworkHours(enabled: boolean): CoworkHours {
    const coworkWeeks = useCoworkWeeks(enabled);
    const weeks = enabled ? coworkWeeks.weeks : undefined;
    const extra = useMemo(
        () =>
            weeks
                ? [dateBetween("'Calendar'[Date]", weeks.from, weeks.to), treatAs("'Effort Scenario'[Scenario]", ["Typical"])]
                : [],
        [weeks],
    );
    const source = adoptionCoworkHours();
    const hours = useSummaryQuery(weeks ? source : { ...source, query: "" }, extra);

    // A skipped query keeps its last answer, so it's read only while asked.
    const total = weeks ? readNumber(hours.row, "[Cowork Hours]") : undefined;
    const weekCount = weeks ? spanWeeks(weeks) : undefined;
    const error = enabled ? (coworkWeeks.error ?? (weeks ? hours.error : undefined)) : undefined;
    return {
        perWeek: perWeek(total, weekCount),
        weeks,
        weekCount,
        loaded: !enabled || error !== undefined || (coworkWeeks.loaded && (!weeks || hours.loaded)),
        error,
        refetch: () => {
            coworkWeeks.refetch();
            if (weeks) hours.refetch();
        },
    };
}
