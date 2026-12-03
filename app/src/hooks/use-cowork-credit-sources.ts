//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useConsumptionSummary } from "@/hooks/use-consumption-query";
import { CONSUMPTION_CONFIGURED, SKIP } from "@/hooks/use-cowork-weeks";
import { formatDateRange } from "@/lib/filters";
import { isMissingFromModelError } from "@/lib/model-errors";
import type { SummaryRow } from "@/lib/summary-row";
import { coworkCreditSources, isoDate } from "@/queries/consumption";
import { addDays, type DateSpan } from "@/queries/value";

/**
 * Where Cowork's credits come from: Viva Insights' export alone, as an older
 * template reads them, or the days each source covers. Unknown while
 * Consumption Central isn't set up, is still answering or can't be read.
 */
export type CreditSources =
    | { kind: "unknown" }
    | { kind: "viva" }
    | { kind: "weeks"; viva: DateSpan | undefined; api: DateSpan | undefined };

/** First to last day of the weeks from `first` to `last`, each given as its week's start. */
function weekSpan(row: SummaryRow | undefined, first: string, last: string): DateSpan | undefined {
    const from = isoDate(row?.[first]);
    const lastWeek = isoDate(row?.[last]);
    return from && lastWeek ? { from, to: addDays(lastWeek, 6) } : undefined;
}

/** The credit sources from {@link coworkCreditSources}' answer. */
export function readCreditSources(
    configured: boolean,
    query: { row: SummaryRow | undefined; loaded?: boolean; error?: string },
): CreditSources {
    if (!configured) return { kind: "unknown" };
    // A template without CreditsWeekly[CreditsSource] reads Viva alone.
    if (query.error !== undefined) return isMissingFromModelError(query.error) ? { kind: "viva" } : { kind: "unknown" };
    if (!query.loaded) return { kind: "unknown" };
    return {
        kind: "weeks",
        viva: weekSpan(query.row, "[Viva First Week]", "[Viva Last Week]"),
        api: weekSpan(query.row, "[API First Week]", "[API Last Week]"),
    };
}

const VIVA = "Viva Insights' export, by person and service";
const API_SPLIT =
    "each person's daily total is split between Cowork and Work IQ by the tenant's mix that day, so it's an estimate on days both were used.";

/** Each source and the days it covers; undefined when unknown or when neither holds Cowork credits. */
export function creditSourcesText(credits: CreditSources): string | undefined {
    if (credits.kind === "unknown") return undefined;
    if (credits.kind === "viva") return `${VIVA}.`;
    const parts = [
        credits.viva && `${VIVA}, for ${formatDateRange(credits.viva.from, credits.viva.to)}.`,
        credits.api && `Copilot Cost Management (beta), for ${formatDateRange(credits.api.from, credits.api.to)}: ${API_SPLIT}`,
    ].filter((part): part is string => Boolean(part));
    return parts.length > 0 ? parts.join("\n") : undefined;
}

/** Where Cowork's credits come from. Asks nothing unless `enabled`. */
export function useCoworkCreditSources(enabled: boolean): CreditSources {
    const asked = CONSUMPTION_CONFIGURED && enabled;
    const source = coworkCreditSources();
    const query = useConsumptionSummary(asked ? source : { ...source, ...SKIP });
    // A skipped query keeps its last answer, so it's read only while asked.
    return readCreditSources(asked, query);
}
