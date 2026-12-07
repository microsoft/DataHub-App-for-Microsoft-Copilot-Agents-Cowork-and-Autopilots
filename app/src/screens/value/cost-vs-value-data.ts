//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo } from "react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { useCommercialTerms } from "@/hooks/commercial-terms.context";
import { useFilterContext } from "@/hooks/filter.context";
import { useReportingCurrency } from "@/hooks/reporting-currency";
import { useConsumptionSummary, useConsumptionTable } from "@/hooks/use-consumption-query";
import { useSummaryQuery, useTableQuery, type TableResult } from "@/hooks/use-table-query";
import { useValueAssumptions, type Scenario } from "@/hooks/value-assumptions.context";
import { dateBetween, treatAs } from "@/lib/dax-filters";
import type { NotFiltered } from "@/lib/filter-profiles";
import { FILTER_KEYS, type FilterKey } from "@/lib/filters";
import { readNumber, readText } from "@/lib/summary-row";
import {
    consumptionByProduct,
    consumptionDates,
    consumptionNotes,
    coworkWindowCost,
    groupByFilter,
    isoDate,
    LICENSE_LIST_PRICE,
    reportingDateFilter,
    studioAgents,
} from "@/queries/consumption";
import {
    compare,
    compareCowork,
    costValueAgents,
    costValueBySource,
    costValueWindow,
    licenceCost,
    matchAgents,
    overlapSpan,
    pairLines,
    readAgentCredits,
    readAgentValues,
    readSourceValues,
    spanWeeks,
    toValueCurrency,
    type AgentMatch,
    type Comparison,
    type CoworkComparison,
    type Costs,
    type DateSpan,
    type PairId,
    type PairLine,
} from "@/queries/value";
import {
    comparedDays,
    CONSUMPTION_CONFIGURED,
    COST_IGNORED_FILTERS,
    COWORK_IGNORED_FILTERS,
    creditsState,
    SKIP,
    useCoworkWeeks,
    type CreditsState,
} from "@/hooks/use-cowork-weeks";

export { CONSUMPTION_CONFIGURED, COST_IGNORED_FILTERS, COWORK_IGNORED_FILTERS, type CreditsState };

/** The credit queries take the compared dates themselves, so the filter bar's dates aren't applied twice. */
const CREDIT_IGNORES: readonly FilterKey[] = ["dateRange", ...COST_IGNORED_FILTERS];

function orgReason(notFilteredBy: readonly NotFiltered[] | undefined): string | undefined {
    return notFilteredBy?.find((entry) => entry.key === "organizations")?.reason;
}

const STUDIO = /studio/i;
const AZURE = /azure|foundry/i;

function productCost(table: DataTable | undefined, pattern: RegExp): number | undefined {
    if (!table) return undefined;
    const product = table.columns.findIndex((column) => column.name === "Product");
    const cost = table.columns.findIndex((column) => column.name === "Cost");
    const row = table.rows.find((candidate) => pattern.test(String(candidate[product] ?? "")));
    const value = row?.[cost];
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function sumKnown(parts: readonly (number | undefined)[]): number | undefined {
    const known = parts.filter((part): part is number => part !== undefined);
    return known.length === 0 ? undefined : known.reduce((a, b) => a + b, 0);
}

export interface CostVsValue {
    /** `cowork` when the Activity filter picks Cowork: Cowork's credits against Cowork's work, over whole weeks. */
    mode: "all" | "cowork";
    /** The filter-bar filters this comparison doesn't take. */
    ignored: readonly FilterKey[];
    rate: number;
    scenario: Scenario;
    /** ISO code of the reporting currency every figure here is in. */
    code: string;
    /** Printed before an amount in the reporting currency. */
    prefix: string;
    /** Whether that is the US dollar, so costs need no exchange rate. */
    dollar: boolean;
    /** The reporting currency per US dollar, when one is set. */
    exchangeRate: number | undefined;
    /** Whether a cost in dollars can be set against value: the value is in dollars or a rate is set. */
    convertible: boolean;
    /** The days compared, once known. */
    span: DateSpan | undefined;
    /**
     * The days ValueLens holds activity for inside the date filter, once known.
     * Under Cowork, from Cowork's first use: later days without it are zeros.
     */
    activity: DateSpan | undefined;
    /** The last day ValueLens holds any activity for inside the date filter. */
    dataTo: string | undefined;
    /** The dates Consumption Central holds credits for: Cowork's credit weeks, under Cowork. */
    held: DateSpan | undefined;
    /** Under Cowork, the whole weeks compared; undefined until known or when none fits. */
    weeks: DateSpan | undefined;
    credits: CreditsState;
    users: number | undefined;
    licencePrice: number;
    /** Whether the licence price is the US list price because none is saved. */
    listPrice: boolean;
    /** Each cost in US dollars, as billed. Work IQ's credits are left out of the total. */
    usd: {
        licences: number | undefined;
        studio: number | undefined;
        cowork: number | undefined;
        workIq: number | undefined;
        total: number | undefined;
    };
    /** Each cost in the reporting currency, undefined until it can be converted. */
    costs: Costs;
    /** Work IQ's credits in the reporting currency: left out, as ValueLens doesn't record that work. */
    workIq: number | undefined;
    comparison: Comparison;
    /** Cowork alone, a week at a time: the headline figures under Cowork. */
    cowork: CoworkComparison;
    pairs: PairLine[];
    agents: AgentMatch;
    azure: { cost: number | undefined; currency: string | undefined };
    /** The headline figures and the products comparison. */
    summary: TableResult;
    /** The agents comparison. */
    agentResult: TableResult;
    /** Costs left out because the org filter can't narrow them, and why. */
    notFilteredBy: NotFiltered[];
}

/**
 * Everything the Cost vs value stage reads: the activity's dates, licences and
 * currency from ValueLens, value by source and by agent over the dates both
 * models hold, and the credit costs from Consumption Central. Under Activity =
 * Cowork, only Cowork's work and Cowork's credits, over whole weeks.
 */
export function useCostVsValue(): CostVsValue {
    const { rate, scenario } = useValueAssumptions();
    const terms = useCommercialTerms();
    const { filters, applicable } = useFilterContext();
    const cowork = applicable.includes("audience") && filters.audience === "cowork";
    const ignored = cowork ? COWORK_IGNORED_FILTERS : COST_IGNORED_FILTERS;

    const activityWindow = useSummaryQuery(costValueWindow(), [], COST_IGNORED_FILTERS);
    const firstActivity = isoDate(activityWindow.row?.["[First Date]"]);
    const lastActivity = isoDate(activityWindow.row?.["[Last Date]"]);
    const allActivity = useMemo(
        () => (firstActivity && lastActivity ? { from: firstActivity, to: lastActivity } : undefined),
        [firstActivity, lastActivity],
    );
    const modelSymbol = readText(activityWindow.row, "[Currency Symbol]");
    const currency = useReportingCurrency(modelSymbol);
    const users = readNumber(activityWindow.row, "[Licensed Users]");

    // Under Cowork, the same whole weeks the Adoption page counts Cowork's hours over.
    const coworkWeeks = useCoworkWeeks(cowork);

    const dates = useConsumptionSummary(
        CONSUMPTION_CONFIGURED && !cowork ? consumptionDates() : { ...consumptionDates(), ...SKIP },
    );
    const firstCredit = isoDate(dates.row?.["[First Date]"]);
    const lastCredit = isoDate(dates.row?.["[Last Date]"]);
    const allHeld = useMemo(
        () => (firstCredit && lastCredit ? { from: firstCredit, to: lastCredit } : undefined),
        [firstCredit, lastCredit],
    );
    const allOverlap = useMemo(() => overlapSpan(allActivity, allHeld), [allActivity, allHeld]);
    const allCredits = creditsState(CONSUMPTION_CONFIGURED, dates, allOverlap, allHeld);

    const activity = cowork ? coworkWeeks.activity : allActivity;
    const held = cowork ? coworkWeeks.held : allHeld;
    const credits = cowork ? coworkWeeks.credits : allCredits;
    const ready = credits.kind === "ready";
    const basis = cowork ? coworkWeeks.basis : comparedDays(allCredits, allOverlap, allActivity);
    const weeks = coworkWeeks.weeks;
    const span = weeks ?? basis;
    // Credits are weekly, so under Cowork they're counted only over whole weeks.
    const costed = ready && (!cowork || weeks !== undefined);
    // Licences, Copilot Studio, agents and Azure have no place in Cowork's own figures.
    const allCosts = ready && !cowork;

    const valueExtra = useMemo(
        () =>
            span
                ? [treatAs("'Hourly Value'[Hourly Value]", [rate]), dateBetween("'Calendar'[Date]", span.from, span.to)]
                : [],
        [rate, span],
    );
    const agentExtra = useMemo(
        () => (span ? [...valueExtra, treatAs("'Effort Scenario'[Scenario]", [scenario])] : []),
        [valueExtra, scenario, span],
    );
    const bySourceSource = costValueBySource();
    const bySource = useTableQuery(span ? bySourceSource : { ...bySourceSource, query: "" }, valueExtra, ignored);
    const agentValueSource = costValueAgents();
    const agentValues = useTableQuery(
        span && allCosts ? agentValueSource : { ...agentValueSource, query: "" },
        agentExtra,
        COST_IGNORED_FILTERS,
    );

    const creditExtra = useMemo(() => (costed && span ? [reportingDateFilter(span.from, span.to)] : []), [costed, span]);
    const byProductSource = consumptionByProduct();
    const byProduct = useConsumptionTable(
        allCosts ? byProductSource : { ...byProductSource, ...SKIP },
        creditExtra,
        CREDIT_IGNORES,
    );
    const coworkSource = coworkWindowCost();
    const coworkCost = useConsumptionSummary(
        costed ? coworkSource : { ...coworkSource, ...SKIP },
        creditExtra,
        CREDIT_IGNORES,
    );
    const notes = useConsumptionSummary(
        allCosts ? consumptionNotes() : { ...consumptionNotes(), ...SKIP },
        creditExtra,
        FILTER_KEYS,
    );
    const studioSource = studioAgents();
    const agentExtraCredits = useMemo(() => [groupByFilter(undefined)], []);
    const agentCredits = useConsumptionTable(
        allCosts ? studioSource : { ...studioSource, ...SKIP },
        agentExtraCredits,
        CREDIT_IGNORES,
    );

    // A cost the org filter can't narrow would be set against the org's value alone, so it is left out.
    const studioReason = allCosts ? orgReason(byProduct.notFilteredBy) : undefined;
    const coworkReason = costed ? orgReason(coworkCost.notFilteredBy) : undefined;
    const notFilteredBy = useMemo<NotFiltered[]>(
        () => [
            ...(studioReason
                ? [{ key: "organizations" as const, reason: "Copilot Studio is billed for the tenant, not per person, so its cost is left out." }]
                : []),
            ...(coworkReason
                ? [{ key: "organizations" as const, reason: `${coworkReason.replace(/\.$/, "")}, so Cowork's cost is left out.` }]
                : []),
        ],
        [studioReason, coworkReason],
    );

    const saved = terms.saved;
    const licencePrice = saved?.licensePrice ?? LICENSE_LIST_PRICE;
    const exchangeRate = currency.exchangeRate;
    const dollar = currency.isUsd;
    const code = currency.code;

    const usd = useMemo(() => {
        const licences = !cowork && users !== undefined && span ? licenceCost(users, licencePrice, span) : undefined;
        const studio = allCosts && !studioReason ? productCost(byProduct.table, STUDIO) : undefined;
        const counted = costed && !coworkReason;
        // The Cowork service's own credits: Work IQ's share of the same weekly credits pays for work ValueLens doesn't record.
        const coworkOnly = counted ? readNumber(coworkCost.row, "[Cowork Cost]") : undefined;
        const both = counted ? readNumber(coworkCost.row, "[Cost]") : undefined;
        const workIq = !cowork && both !== undefined && both - (coworkOnly ?? 0) > 0 ? both - (coworkOnly ?? 0) : undefined;
        return { licences, studio, cowork: coworkOnly, workIq, total: sumKnown([licences, studio, coworkOnly]) };
    }, [cowork, users, span, licencePrice, allCosts, costed, byProduct.table, coworkCost.row, studioReason, coworkReason]);

    const costs = useMemo<Costs>(
        () => ({
            licences: toValueCurrency(usd.licences, code, exchangeRate),
            studio: toValueCurrency(usd.studio, code, exchangeRate),
            cowork: toValueCurrency(usd.cowork, code, exchangeRate),
        }),
        [usd, code, exchangeRate],
    );
    const workIq = toValueCurrency(usd.workIq, code, exchangeRate);

    const sourceValues = useMemo(() => readSourceValues(bySource.table), [bySource.table]);
    const sourceHours = useMemo(() => readSourceValues(bySource.table, "Hours"), [bySource.table]);
    const comparison = useMemo(() => compare(sourceValues, costs, scenario, rate), [sourceValues, costs, scenario, rate]);
    const weekCount = weeks ? spanWeeks(weeks) : undefined;
    const coworkComparison = useMemo(
        () => compareCowork(sourceValues, sourceHours, costs.cowork, scenario, weekCount),
        [sourceValues, sourceHours, costs.cowork, scenario, weekCount],
    );
    const pairIds = useMemo<PairId[]>(
        () =>
            cowork
                ? ["cowork"]
                : ready
                  ? [
                        "licences",
                        ...(studioReason ? [] : (["studio"] as const)),
                        ...(coworkReason ? [] : (["cowork"] as const)),
                    ]
                  : ["licences"],
        [cowork, ready, studioReason, coworkReason],
    );
    const pairs = useMemo(() => pairLines(sourceValues, costs, scenario, pairIds), [sourceValues, costs, scenario, pairIds]);
    const agents = useMemo(
        () => matchAgents(readAgentValues(agentValues.table), readAgentCredits(agentCredits.table), costs.studio),
        [agentValues.table, agentCredits.table, costs.studio],
    );

    // A skipped query keeps its last result, so its error counts only while it runs.
    const summaryError =
        activityWindow.error ??
        (cowork ? coworkWeeks.error : undefined) ??
        (span ? bySource.error : undefined) ??
        (allCosts ? byProduct.error : undefined) ??
        (costed ? coworkCost.error : undefined);
    const summaryLoading =
        summaryError === undefined &&
        (!activityWindow.loaded ||
            (cowork && !coworkWeeks.loaded) ||
            terms.status === "loading" ||
            credits.kind === "loading" ||
            (activity !== undefined && !bySource.table) ||
            (allCosts && !byProduct.table) ||
            (costed && !coworkCost.loaded));
    const summary: TableResult = {
        table: bySource.table,
        error: summaryError,
        isLoading: summaryLoading,
        refetch: () => {
            activityWindow.refetch();
            if (cowork) coworkWeeks.refetch();
            else if (CONSUMPTION_CONFIGURED) dates.refetch();
            if (span) bySource.refetch();
            if (allCosts) byProduct.refetch();
            if (costed) coworkCost.refetch();
        },
    };
    const agentError = allCosts ? ((span ? agentValues.error : undefined) ?? agentCredits.error) : undefined;
    const agentResult: TableResult = {
        table: agentValues.table,
        error: agentError,
        isLoading: agentError === undefined && (summaryLoading || !agentValues.table || !agentCredits.table),
        refetch: () => {
            agentValues.refetch();
            agentCredits.refetch();
        },
    };

    return {
        mode: cowork ? "cowork" : "all",
        ignored,
        rate,
        scenario,
        code,
        prefix: currency.prefix,
        dollar,
        exchangeRate,
        convertible: dollar || exchangeRate !== undefined,
        span,
        activity,
        dataTo: lastActivity,
        held,
        weeks,
        credits,
        users,
        licencePrice,
        listPrice: saved?.licensePrice === undefined,
        usd,
        costs,
        workIq,
        comparison,
        cowork: coworkComparison,
        pairs,
        agents,
        azure: {
            cost: allCosts ? productCost(byProduct.table, AZURE) : undefined,
            currency: allCosts ? readText(notes.row, "[Azure Currency]") : undefined,
        },
        summary,
        agentResult,
        notFilteredBy,
    };
}
