//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo } from "react";
import { VegaVisual } from "@/components/vega-visual";
import { stageAnchor } from "@/components/destinations";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { OnDemand } from "@/components/on-demand";
import { AdminSteps, QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { NoteCard } from "@/components/report-panels";
import { Section } from "@/components/section";
import { useThemeContext } from "@/hooks/theme.context";
import { useFilterContext, useOrgAttribute } from "@/hooks/filter.context";
import { useCoworkCreditSources } from "@/hooks/use-cowork-credit-sources";
import { useFilteredQuery } from "@/hooks/use-filtered-query";
import { useSummaryQuery } from "@/hooks/use-table-query";
import { PRODUCTS, selectedCohort, unlicensedOnly } from "@/lib/filters";
import { formatFreshnessDate } from "@/lib/freshness";
import { rowChartHeight } from "@/lib/chart-height";
import { isMissingFromModelError, isModelNotRefreshedError } from "@/lib/model-errors";
import { withIndefiniteArticle, withOrgAttribute } from "@/lib/org-attribute";
import { readNumber, readText, toSummaryRow } from "@/lib/summary-row";
import { orgEmptyDescription } from "@/lib/department-coverage";
import { toDataTable } from "@/lib/to-data-table";
import { topNote, topWithOther } from "@/lib/top-n";
import { activationByOrg, activationSummary, type ActivationCohort } from "@/queries/adoption";
import { coworkCountingNotes } from "./cowork-counting";
import { trendCompleteTo, useTrendWeeks } from "./use-trend-weeks";

/** The cards Activity can pick; every other selection highlights Everyone. */
const PICKABLE = PRODUCTS;

/** The cohorts the Activation page reports on, in reading order. */
const cohorts: {
    id: ActivationCohort;
    label: string;
    activeColumn: string;
    inactiveColumn: string;
    totalColumn?: string;
    percentColumn: string;
    activeLabel: string;
    inactiveLabel: string;
}[] = [
    {
        id: "all",
        label: "Everyone",
        activeColumn: "[All Active]",
        inactiveColumn: "[All Inactive]",
        totalColumn: "[All Total]",
        percentColumn: "[All Active Pct]",
        activeLabel: "Active",
        inactiveLabel: "Inactive",
    },
    {
        id: "copilot",
        label: "Copilot Chat",
        activeColumn: "[Chat Active]",
        inactiveColumn: "[Chat NotUsing]",
        percentColumn: "[Chat Active Pct]",
        activeLabel: "Using Copilot Chat",
        inactiveLabel: "Not using Copilot Chat",
    },
    {
        id: "agents",
        label: "Agents",
        activeColumn: "[Agent Active]",
        inactiveColumn: "[Agent NotUsing]",
        percentColumn: "[Agent Active Pct]",
        activeLabel: "Using agents",
        inactiveLabel: "Not using agents",
    },
    {
        id: "cowork",
        label: "Cowork",
        activeColumn: "[Cowork Active]",
        inactiveColumn: "[Cowork NotUsing]",
        percentColumn: "[Cowork Active Pct]",
        activeLabel: "Using Cowork",
        inactiveLabel: "Not using Cowork",
    },
    {
        id: "code",
        label: "Code",
        activeColumn: "[Code Active]",
        inactiveColumn: "[Code NotUsing]",
        percentColumn: "[Code Active Pct]",
        activeLabel: "Using Code",
        inactiveLabel: "Not using Code",
    },
    {
        id: "autopilot",
        label: "Autopilot",
        activeColumn: "[Autopilot Active]",
        inactiveColumn: "[Autopilot NotUsing]",
        percentColumn: "[Autopilot Active Pct]",
        activeLabel: "Using Autopilot",
        inactiveLabel: "Not using Autopilot",
    },
];

const UNLICENSED_COWORK = {
    title: "No Cowork activity for unlicensed people",
    description: "Cowork needs a Copilot license, so unlicensed people don't use it. Set License to All or Licensed.",
};

/**
 * Stage one of the funnel: who has ever picked Copilot up.
 *
 * Power BI spends thirty-one visuals on this page. Here it is two queries —
 * one for every headline figure, overall and per product, one for the
 * per-organization split they all share, which waits for a click.
 * Activity = Cowork swaps both for Cowork's own population: the people Cowork
 * is turned on for, and which of them use it.
 */
export function ActivationStage() {
    const { filters, applicable } = useFilterContext();
    const cohort: ActivationCohort = selectedCohort(filters, applicable, PICKABLE);
    const org = useOrgAttribute();
    const cowork = cohort === "cowork";

    const selected = cohorts.find((entry) => entry.id === cohort) ?? cohorts[0];
    const byOrg = (
        <OnDemand
            id="activation-by-org"
            label={`Show by ${org.noun}`}
            note={
                cowork
                    ? `Cowork policy members for each ${org.noun}, active and inactive side by side.`
                    : `${selected.label} activation for each ${org.noun}, active and inactive side by side.`
            }
        >
            <ActivationByOrg cohort={cohort} label={selected.label} />
        </OnDemand>
    );
    return (
        <Section
            id={stageAnchor("activation")}
            title="Activation"
            description={
                cowork
                    ? "How many of the people Cowork is turned on for have used it."
                    : "How much of the population has picked Copilot up at all — before asking how often or how deeply."
            }
        >
            {cowork ? <CoworkActivation /> : <CohortActivation cohort={cohort} />}

            {cowork ? (
                <div className="grid grid-cols-1 gap-500 xl:grid-cols-[minmax(0,1fr)_320px]">
                    <div className="min-w-0 xl:self-start">{byOrg}</div>
                    <div className="xl:self-start">
                        <CoworkCounting />
                    </div>
                </div>
            ) : (
                byOrg
            )}
        </Section>
    );
}

/** One card per cohort, the selected one emphasised. */
function CohortActivation({ cohort }: { cohort: ActivationCohort }) {
    const summary = useFilteredQuery(activationSummary());

    const summaryRow = useMemo(
        () => (summary.data?.status === "success" ? toSummaryRow(summary.data.table) : undefined),
        [summary.data],
    );

    return (
        <>
            {summary.data?.status === "error" ? (
                <QueryError message={summary.data.error.message} onRetry={summary.refetch} />
            ) : summary.isLoading || !summary.data ? (
                <div className="grid gap-300 md:grid-cols-3 xl:grid-cols-6">
                    {cohorts.map((entry) => (
                        <QueryLoading key={entry.id} />
                    ))}
                </div>
            ) : !summaryRow ? (
                <QueryEmpty
                    title="No activation data"
                    description="The semantic model returned no rows. Check that the model has been refreshed since the last data load."
                />
            ) : (
                <div className="grid gap-300 md:grid-cols-3 xl:grid-cols-6">
                    {cohorts.map((entry) => (
                        <KpiCard
                            key={entry.id}
                            label={entry.label}
                            value={readNumber(summaryRow, entry.percentColumn)}
                            format="percent"
                            emphasis={entry.id === cohort}
                            detail={
                                <div className="flex flex-col gap-100">
                                    <KpiStat
                                        label={entry.activeLabel}
                                        value={readNumber(summaryRow, entry.activeColumn)}
                                    />
                                    <KpiStat
                                        label={entry.inactiveLabel}
                                        value={readNumber(summaryRow, entry.inactiveColumn)}
                                    />
                                    {entry.totalColumn && (
                                        <KpiStat
                                            label="Population"
                                            value={readNumber(summaryRow, entry.totalColumn)}
                                        />
                                    )}
                                </div>
                            }
                        />
                    ))}
                </div>
            )}
        </>
    );
}

const COWORK_GRID = "grid gap-300 md:grid-cols-2 xl:grid-cols-4";

/**
 * The Cowork view's activation: Population is the people in a Cowork spending
 * policy (or, without one, the installer's Cowork groups) as of the latest
 * load, Active those of them with Cowork activity in the dates selected, and
 * Inactive the rest. Cowork users who aren't in the population are counted
 * apart. A model without the population table yet still shows who used Cowork.
 */
function CoworkActivation() {
    const { filters, applicable } = useFilterContext();
    const unlicensed = unlicensedOnly(filters, applicable);
    const source = activationSummary({ cowork: true });
    const population = useSummaryQuery(unlicensed ? { ...source, query: "" } : source);
    const outdated =
        !unlicensed &&
        population.error !== undefined &&
        (isMissingFromModelError(population.error) || isModelNotRefreshedError(population.error));
    const users = activationSummary();
    const fallback = useSummaryQuery(outdated ? users : { ...users, query: "" });

    if (unlicensed) return <QueryEmpty {...UNLICENSED_COWORK} />;

    if (outdated) {
        return (
            <div className={COWORK_GRID}>
                {fallback.error ? (
                    <QueryError message={fallback.error} onRetry={fallback.refetch} />
                ) : !fallback.loaded ? (
                    <QueryLoading />
                ) : (
                    <CoworkUsersCard value={readNumber(fallback.row, "[Cowork Active]")} />
                )}
                <QueryError className="xl:col-span-3" message={population.error ?? ""} onRetry={population.refetch} />
            </div>
        );
    }

    if (population.error) return <QueryError message={population.error} onRetry={population.refetch} />;
    if (!population.loaded) {
        return (
            <div className={COWORK_GRID}>
                {Array.from({ length: 4 }, (_, i) => (
                    <QueryLoading key={i} />
                ))}
            </div>
        );
    }

    const row = population.row;
    const asOf = formatFreshnessDate(readText(row, "[Population As Of]"));
    if (!asOf) {
        return (
            <div className={COWORK_GRID}>
                <CoworkUsersCard value={readNumber(row, "[Cowork Users]")} />
                <QueryEmpty
                    className="xl:col-span-3"
                    title="No Cowork population yet"
                    description={
                        <>
                            <p>Active and Inactive count the people Cowork is turned on for, which the model doesn't hold yet.</p>
                            <AdminSteps>
                                <p>
                                    Run the installer again and turn on Copilot Cost Management (beta), which reads who is in
                                    each Cowork spending policy, or give it the Entra groups Cowork is turned on for. The
                                    population fills in after the next load and model refresh.
                                </p>
                            </AdminSteps>
                        </>
                    }
                />
            </div>
        );
    }

    const members = readNumber(row, "[Cowork Population]") ?? 0;
    const inactive = readNumber(row, "[Cowork Inactive]") ?? 0;
    return (
        <div className={COWORK_GRID}>
            <KpiCard label="Policy members" value={members} detail={`Current members, as of ${asOf}`} />
            <KpiCard
                label="Active"
                value={readNumber(row, "[Cowork Active]") ?? 0}
                emphasis
                detail={<KpiStat label="Of policy members" value={readNumber(row, "[Cowork Active Pct]")} format="percent" />}
            />
            <KpiCard
                label="Inactive"
                value={inactive}
                detail={<KpiStat label="Of policy members" value={members ? inactive / members : undefined} format="percent" />}
            />
            <KpiCard
                label="Outside a policy"
                value={readNumber(row, "[Cowork Outside]") ?? 0}
                detail="Used Cowork without being a policy member"
            />
        </div>
    );
}

/** Everyone with Cowork activity in the dates selected, for when the population isn't known. */
function CoworkUsersCard({ value }: { value: number | undefined }) {
    return <KpiCard label="Used Cowork" value={value ?? 0} emphasis detail="People with Cowork activity in the dates selected" />;
}

/**
 * How the cards above count, where their data comes from and how complete it
 * is, and how they line up with the admin center's Cowork report. The summary
 * query is the cards' own, so it's asked once.
 */
function CoworkCounting() {
    const { filters, applicable } = useFilterContext();
    const unlicensed = unlicensedOnly(filters, applicable);
    const source = activationSummary({ cowork: true });
    const population = useSummaryQuery(unlicensed ? { ...source, query: "" } : source);
    const { loadedTo } = useTrendWeeks(!unlicensed);
    const credits = useCoworkCreditSources(!unlicensed);
    if (unlicensed) return null;

    // An older model without the population answers with an error; its notes explain Used Cowork alone.
    const row = population.error === undefined ? population.row : undefined;
    return (
        <NoteCard
            title="How Cowork is counted"
            notes={coworkCountingNotes({
                source: readText(row, "[Population Source]"),
                asOf: readText(row, "[Population As Of]"),
                completeTo: trendCompleteTo(undefined, loadedTo),
                credits,
            })}
        />
    );
}

/** The per-organization split, which counts the whole population per org and so is the slowest part of the page. */
function ActivationByOrg({ cohort, label }: { cohort: ActivationCohort; label: string }) {
    const { theme } = useThemeContext();
    const { filters, applicable } = useFilterContext();
    const org = useOrgAttribute();
    const population = cohort === "cowork";
    const unlicensed = population && unlicensedOnly(filters, applicable);
    const byOrg = useMemo(() => withOrgAttribute(activationByOrg({ cohort, population }), org), [cohort, population, org]);
    const orgResult = useFilteredQuery({
        connection: byOrg.connection,
        query: unlicensed ? "" : byOrg.query,
        columnMetadata: byOrg.columnMetadata,
    });
    // The largest fifteen by the cohort's active users, and everyone else in one Other bar. The answer is
    // read by the columns it was asked with: one for another Group by keys its org column differently.
    const top = useMemo(
        () =>
            orgResult.data?.status === "success"
                ? topWithOther(toDataTable(orgResult.data.table, orgResult.columnMetadata ?? byOrg.columnMetadata), {
                      label: byOrg.organization,
                      by: byOrg.active,
                      sum: byOrg.counts,
                      other: (count) => `Other (${count.toLocaleString("en-US")})`,
                  })
                : undefined,
        [orgResult.data, orgResult.columnMetadata, byOrg],
    );
    const orgTable = top?.table;

    if (unlicensed) return <QueryEmpty {...UNLICENSED_COWORK} />;

    return (
        <div className="h-[420px]" style={orgTable ? { height: rowChartHeight(orgTable.rows.length, { chrome: 156 }) } : undefined}>
            {orgResult.data?.status === "error" ? (
                <QueryError className="h-full" message={orgResult.data.error.message} onRetry={orgResult.refetch} />
            ) : orgResult.isLoading || !orgTable ? (
                <QueryLoading className="h-full" />
            ) : orgTable.rows.length === 0 ? (
                <QueryEmpty
                    className="h-full"
                    title={`No ${org.plural} to compare`}
                    description={orgEmptyDescription(
                        `No rows carry ${withIndefiniteArticle(org.noun)} value. Populate that column in the org data in the lakehouse to break activation down by team.`,
                        org,
                    )}
                />
            ) : (
                <VegaVisual
                    label={`${label} activation by ${org.noun}`}
                    spec={byOrg.vegaLiteSpec}
                    data={orgTable}
                    theme={theme}
                    header={{
                        title: population ? `Cowork policy members by ${org.noun}` : `${label} activation by ${org.noun}`,
                        subtitle: top && top.shown < top.of
                            ? `${topNote(top, org.plural, cohort === "agents" ? "agent users" : population ? "active policy members" : "active users")}, the rest as Other`
                            : population
                              ? "Active and inactive policy members, sharing a baseline"
                              : "Active and inactive users, sharing a baseline",
                    }}
                />
            )}
        </div>
    );
}
