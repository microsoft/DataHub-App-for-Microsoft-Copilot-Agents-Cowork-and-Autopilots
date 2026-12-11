//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo, useState, type KeyboardEvent } from "react";
import { DataGrid, type GridColumnDef } from "@microsoft/fabric-datagrid";
import { stageAnchor } from "@/components/destinations";
import { KpiCard } from "@/components/kpi-card";
import { OnDemand } from "@/components/on-demand";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { Section } from "@/components/section";
import { SegmentedControl } from "@/components/segmented-control";
import { useReportingCurrency } from "@/hooks/reporting-currency";
import { useThemeContext } from "@/hooks/theme.context";
import { useFilterContext, useOrgAttribute } from "@/hooks/filter.context";
import { formatWholeWeeks, useCoworkWeeks } from "@/hooks/use-cowork-weeks";
import { useFilteredQuery } from "@/hooks/use-filtered-query";
import { SCENARIOS, useValueAssumptions } from "@/hooks/value-assumptions.context";
import { gridHeight } from "@/lib/chart-height";
import { vivaUsageOn } from "@/lib/optional-modules";
import { currencySymbol } from "@/lib/currency";
import { dateBetween, treatAs } from "@/lib/dax-filters";
import { formatKpi } from "@/lib/format-kpi";
import { columnHeat, heatRenderer } from "@/lib/heat";
import { withIndefiniteArticle, withOrgAttribute } from "@/lib/org-attribute";
import { readNumber, readText, toSummaryRow } from "@/lib/summary-row";
import { orgEmptyDescription } from "@/lib/department-coverage";
import { toDataTable } from "@/lib/to-data-table";
import {
    AGENT_VALUE_LIMIT,
    agentValue,
    AGENT_NAME_COLUMN,
    ORGANIZATION_VALUE_LIMIT,
    organizationValue,
    ORGANIZATION_COLUMN,
    perWeek,
    spanWeeks,
    valueSummary,
} from "@/queries/value";
import { TaskValueBreakdown } from "./task-value-breakdown";

const scenarios = SCENARIOS.map((id) => ({ id, label: id }));

/** How the Viva Insights exports are valued: Microsoft's own methods. Task times change on Assumptions. */
export const A365_VALUE_METHOD =
    "Copilot: 6 minutes per Copilot Chat prompt and feature action, plus meeting hours recapped, as Microsoft's " +
    "Copilot assisted hours count them. Agents and Cowork: Agent 365's method, sessions × time per use case " +
    "(195 minutes) × 46% AI contribution, × 85% completion for agents. Sessions with no use case carry no value.";

const clampRate = (value: number): number => Math.min(1000, Math.max(0, value));

const TABLE_MAX_HEIGHT = 520;

function asNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function formatCurrencyCell(value: unknown, prefix: string): string {
    return formatKpi(asNumber(value), "currency", { prefix });
}

function formatHoursCell(value: unknown): string {
    return formatKpi(asNumber(value), "hours");
}

function formatWholeCell(value: unknown): string {
    return formatKpi(asNumber(value), "whole");
}

/** Under Cowork, whether its whole weeks are known, still loading, missing or unreadable. Always ready outside Cowork. */
type WeeksState = "ready" | "loading" | "none" | "error";

/** As the model's [Projected Annualised Value]: a week's value, 52 times. */
const WEEKS_PER_YEAR = 52;

/**
 * The report's Estimated Value page, reworked as an explicit assumption model.
 *
 * The numbers are estimates of what the recorded work would have cost at the
 * chosen hourly rate, not booked savings. Value is read first in total, then
 * by Task Category, agent and organization so the assumptions stay visible.
 * Under Activity = Cowork, Cowork's own value, a week at a time over the whole
 * weeks Adoption and Cost vs value count, by Cowork task and organization.
 */
export function EstimatedValueStage() {
    const { rate, setRate, scenario, setScenario } = useValueAssumptions();
    const [draftRate, setDraftRate] = useState(() => String(rate));
    const { theme } = useThemeContext();
    const org = useOrgAttribute();
    const { filters, applicable } = useFilterContext();
    const cowork = applicable.includes("audience") && filters.audience === "cowork";

    const coworkWeeks = useCoworkWeeks(cowork);
    const weeksError = cowork ? coworkWeeks.error : undefined;
    // Under Cowork, nothing is read until its whole weeks are known.
    const weeks = cowork && coworkWeeks.loaded ? coworkWeeks.weeks : undefined;
    const weekCount = weeks ? spanWeeks(weeks) : undefined;
    const span = weeks ? formatWholeWeeks(weeks) : undefined;
    const weeksState: WeeksState = !cowork
        ? "ready"
        : weeksError !== undefined
          ? "error"
          : !coworkWeeks.loaded
            ? "loading"
            : weekCount
              ? "ready"
              : "none";
    const detailShown = weeksState === "ready" || weeksState === "loading";

    const extra = useMemo(
        () => [
            treatAs("'Hourly Value'[Hourly Value]", [rate]),
            treatAs("'Effort Scenario'[Scenario]", [scenario]),
            ...(weeks ? [dateBetween("'Calendar'[Date]", weeks.from, weeks.to)] : []),
        ],
        [rate, scenario, weeks],
    );

    const summary = valueSummary({ cowork });
    // Cowork's totals wait for the weeks they're divided by.
    const summaryAsked = !cowork || Boolean(weekCount);
    const summaryResult = useFilteredQuery(
        {
            connection: summary.connection,
            query: summaryAsked ? summary.query : "",
            columnMetadata: summary.columnMetadata,
        },
        { extra },
    );
    // A kept answer to the other view's query has that view's columns, and a skipped query keeps its last answer.
    const summaryAnswer =
        summaryAsked && summaryResult.columnMetadata === summary.columnMetadata ? summaryResult.data : undefined;
    const agents = agentValue();
    // The agents grid reads Agents activity only, so it's always empty under Cowork.
    const agentResult = useFilteredQuery(
        { connection: agents.connection, query: cowork ? "" : agents.query, columnMetadata: agents.columnMetadata },
        { extra },
    );

    const summaryRow = useMemo(
        () => (summaryAnswer?.status === "success" ? toSummaryRow(summaryAnswer.table) : undefined),
        [summaryAnswer],
    );
    const agentTable = useMemo(
        () =>
            agentResult.data?.status === "success"
                ? toDataTable(agentResult.data.table, agents.columnMetadata)
                : undefined,
        [agentResult.data, agents.columnMetadata],
    );

    const currency = useReportingCurrency(readText(summaryRow, "[Currency Symbol]"));
    const prefix = currency.prefix;
    const agentHeight = agentTable ? gridHeight(agentTable.rows.length, { max: TABLE_MAX_HEIGHT }) : TABLE_MAX_HEIGHT;
    const assumption = `At ${prefix}${formatKpi(rate, "whole")} an hour, ${scenario.toLowerCase()} effort`;

    // Under Cowork the summary holds totals over the whole weeks, so each weekly figure is counted here.
    const assistedValue = readNumber(summaryRow, "[AI Assisted Value]");
    const hoursPerWeek = cowork
        ? perWeek(readNumber(summaryRow, "[Expert Equivalent Hours]"), weekCount)
        : readNumber(summaryRow, "[Expert Equivalent Hours Per Week]");
    const valuePerWeek = cowork ? perWeek(assistedValue, weekCount) : readNumber(summaryRow, "[AI Assisted Value Per Week]");
    const annualised = !cowork
        ? readNumber(summaryRow, "[Projected Annualised Value]")
        : valuePerWeek === undefined
          ? undefined
          : valuePerWeek * WEEKS_PER_YEAR;

    const commitRate = () => {
        const parsed = Number.parseFloat(draftRate);
        if (!Number.isFinite(parsed)) {
            setDraftRate(String(rate));
            return;
        }
        const next = clampRate(parsed);
        setRate(next);
        setDraftRate(String(next));
    };

    const onRateKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") {
            event.currentTarget.blur();
        }
    };

    const agentColumns: GridColumnDef[] = useMemo(
        () => [
            { id: AGENT_NAME_COLUMN, header: "Agent", minWidth: 220 },
            // Each width fits its header beside the sort arrow, leaving the name the rest.
            {
                id: "Active Agent Users",
                header: "Users",
                width: 84,
                numericStyling: true,
                cellRenderer: formatWholeCell,
            },
            {
                id: "Observed Agent Sessions",
                header: "Sessions",
                width: 96,
                numericStyling: true,
                cellRenderer: formatWholeCell,
            },
            {
                id: "Expert Equivalent Hours",
                header: "Hours",
                width: 84,
                numericStyling: true,
                cellRenderer: formatHoursCell,
            },
            {
                id: "AI Assisted Value",
                header: `Value (${currencySymbol(currency.code)})`,
                width: 112,
                numericStyling: true,
                cellRenderer: heatRenderer({
                    domain: columnHeat(agentTable, "AI Assisted Value"),
                    format: (value) => formatCurrencyCell(value, prefix),
                }),
            },
        ],
        [prefix, currency.code, agentTable],
    );

    return (
        <Section
            id={stageAnchor("estimated-value")}
            title="Estimated value"
            description="What the recorded work would have cost at the chosen rate — an estimate, not a saving."
            actions={
                <div className="flex flex-wrap items-center gap-200">
                    <label className="flex items-center gap-200 text-[length:var(--text-200)] leading-200 text-muted-foreground">
                        <span>Hourly rate</span>
                        <span className="flex h-700 items-center rounded-md border border-border bg-card text-card-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
                            <span className="border-r border-border px-200 text-muted-foreground" aria-hidden="true">
                                {currencySymbol(currency.code)}
                            </span>
                            <input
                                aria-label="Hourly rate"
                                type="number"
                                min={0}
                                max={1000}
                                step={1}
                                size={4}
                                value={draftRate}
                                onChange={(event) => setDraftRate(event.currentTarget.value)}
                                onBlur={commitRate}
                                onKeyDown={onRateKeyDown}
                                className="bg-transparent px-200 py-100 text-right font-numeric text-[length:var(--text-200)] tabular-nums outline-none"
                            />
                        </span>
                    </label>
                    <SegmentedControl label="Scenario" options={scenarios} value={scenario} onChange={setScenario} />
                </div>
            }
        >
            {weeksError !== undefined ? (
                <QueryError message={weeksError} onRetry={coworkWeeks.refetch} />
            ) : weeksState === "none" ? (
                <QueryEmpty
                    title="No whole week"
                    description="Needs a whole Sunday–Saturday week of Cowork activity in these dates."
                />
            ) : summaryAnswer?.status === "error" ? (
                <QueryError message={summaryAnswer.error.message} onRetry={summaryResult.refetch} />
            ) : weeksState === "loading" || summaryResult.isLoading || !summaryAnswer ? (
                <div className="grid gap-300 md:grid-cols-2 xl:grid-cols-4">
                    <QueryLoading />
                    <QueryLoading />
                    <QueryLoading />
                    <QueryLoading />
                </div>
            ) : !summaryRow ? (
                <QueryEmpty
                    title="No estimated value"
                    description="The semantic model returned no rows. Check that the model has been refreshed since the last data load."
                />
            ) : (
                <div className="grid gap-300 md:grid-cols-2 xl:grid-cols-4">
                    <KpiCard label="Expert-equivalent hours per week" value={hoursPerWeek} format="hours" />
                    <KpiCard label="AI assisted value" value={assistedValue} format="currency" prefix={prefix} emphasis />
                    <KpiCard label="Annualised value" value={annualised} format="currency" prefix={prefix} />
                    <KpiCard label="Value per week" value={valuePerWeek} format="currency" prefix={prefix} />
                </div>
            )}

            <p className="max-w-[68ch] text-[length:var(--text-300)] leading-300 text-muted-foreground">
                {span ? `${assumption}, over ${span}. Same weeks as Cost vs value.` : assumption}
            </p>
            {vivaUsageOn() && (
                <p className="max-w-[68ch] text-[length:var(--text-300)] leading-300 text-muted-foreground">{A365_VALUE_METHOD}</p>
            )}

            {detailShown && (
                <TaskValueBreakdown
                    extra={extra}
                    prefix={prefix}
                    assumption={assumption}
                    cowork={cowork ? { weekCount, span: span ?? "" } : undefined}
                />
            )}

            {!cowork && (
                <div className="flex flex-col" style={{ height: agentHeight }}>
                    {agentResult.data?.status === "error" ? (
                        <QueryError
                            className="h-full"
                            message={agentResult.data.error.message}
                            onRetry={agentResult.refetch}
                        />
                    ) : agentResult.isLoading || !agentTable ? (
                        <QueryLoading className="h-full" />
                    ) : agentTable.rows.length === 0 ? (
                        <QueryEmpty
                            className="h-full"
                            title="No agent value in this slice"
                            description="The agents table is empty when the Activity filter is set to Copilot chat, or when no named agents have recorded sessions."
                        />
                    ) : (
                        <DataGrid
                            columns={agentColumns}
                            data={agentTable}
                            defaultSort={[{ columnId: "AI Assisted Value", direction: "desc" }]}
                            theme={theme}
                            header={{
                                title: "Agents",
                                subtitle:
                                    agentTable.rows.length >= AGENT_VALUE_LIMIT
                                        ? `Top ${AGENT_VALUE_LIMIT} agents by estimated value`
                                        : "Named agents, highest estimated value first",
                            }}
                        />
                    )}
                </div>
            )}

            {detailShown && (
                <OnDemand
                    id="value-by-org"
                    label={`Show by ${org.noun}`}
                    note={
                        span
                            ? `Active users, weekly hours and value for each ${org.noun}, over ${span}.`
                            : `Active users, weekly hours and value for each ${org.noun}.`
                    }
                >
                    <OrganizationValue
                        extra={extra}
                        prefix={prefix}
                        currencyCode={currency.code}
                        cowork={cowork ? { weekCount } : undefined}
                    />
                </OnDemand>
            )}
        </Section>
    );
}

/**
 * Value for each organization, summed across the whole population per org, so it waits for a click.
 * Under Cowork, hours are its totals divided by the `weekCount` whole weeks; nothing is asked until those are known.
 */
function OrganizationValue({
    extra,
    prefix,
    currencyCode,
    cowork,
}: {
    extra: readonly string[];
    prefix: string;
    currencyCode: string | undefined;
    cowork?: { weekCount: number | undefined };
}) {
    const { theme } = useThemeContext();
    const org = useOrgAttribute();
    const coworkView = cowork !== undefined;
    const weekCount = cowork?.weekCount;
    const organizations = useMemo(
        () => withOrgAttribute(organizationValue({ cowork: coworkView }), org),
        [org, coworkView],
    );
    const asked = !coworkView || Boolean(weekCount);
    const organizationResult = useFilteredQuery(
        {
            connection: organizations.connection,
            query: asked ? organizations.query : "",
            columnMetadata: organizations.columnMetadata,
        },
        { extra },
    );
    const hoursColumn = coworkView ? "Expert Equivalent Hours" : "Expert Equivalent Hours Per Week";
    // Read each answer with the metadata it was asked with: a kept answer may be for another org attribute.
    const metadata = organizationResult.columnMetadata ?? organizations.columnMetadata;
    // The other view's kept answer has the other hours column, and a skipped query keeps its last answer.
    const answer = asked && metadata?.[`[${hoursColumn}]`] !== undefined ? organizationResult.data : undefined;
    const organizationTable = useMemo(
        () => (answer?.status === "success" ? toDataTable(answer.table, metadata) : undefined),
        [answer, metadata],
    );
    const organizationHeight = organizationTable
        ? gridHeight(organizationTable.rows.length, { max: TABLE_MAX_HEIGHT })
        : TABLE_MAX_HEIGHT;

    const organizationColumns: GridColumnDef[] = useMemo(
        () => [
            { id: ORGANIZATION_COLUMN, header: org.label, minWidth: 180 },
            {
                id: "Active Users",
                header: "Active users",
                width: 120,
                numericStyling: true,
                cellRenderer: formatWholeCell,
            },
            {
                id: hoursColumn,
                header: "Hours per week",
                width: 136,
                numericStyling: true,
                // Dividing every row by the same weeks keeps the column's order.
                cellRenderer: weekCount
                    ? (value: unknown) => formatHoursCell(perWeek(asNumber(value), weekCount))
                    : formatHoursCell,
            },
            {
                id: "AI Assisted Value",
                header: `Value (${currencySymbol(currencyCode)})`,
                width: 112,
                numericStyling: true,
                cellRenderer: heatRenderer({
                    domain: columnHeat(organizationTable, "AI Assisted Value"),
                    format: (value) => formatCurrencyCell(value, prefix),
                }),
            },
        ],
        [prefix, currencyCode, org.label, organizationTable, hoursColumn, weekCount],
    );

    return (
        <div className="flex flex-col" style={{ height: organizationHeight }}>
            {answer?.status === "error" ? (
                <QueryError
                    className="h-full"
                    message={answer.error.message}
                    onRetry={organizationResult.refetch}
                />
            ) : organizationResult.isLoading || !organizationTable ? (
                <QueryLoading className="h-full" />
            ) : organizationTable.rows.length === 0 ? (
                <QueryEmpty
                    className="h-full"
                    title={`No ${org.plural} to compare`}
                    description={orgEmptyDescription(
                        `No rows carry both ${withIndefiniteArticle(org.noun)} and an estimated value for this slice.`,
                        org,
                    )}
                />
            ) : (
                <DataGrid
                    columns={organizationColumns}
                    data={organizationTable}
                    defaultSort={[{ columnId: "AI Assisted Value", direction: "desc" }]}
                    theme={theme}
                    header={{
                        title: org.plural.charAt(0).toUpperCase() + org.plural.slice(1),
                        subtitle:
                            organizationTable.rows.length >= ORGANIZATION_VALUE_LIMIT
                                ? `Top ${ORGANIZATION_VALUE_LIMIT} ${org.plural} by estimated value`
                                : "Users, weekly hours and value in one view",
                    }}
                />
            )}
        </div>
    );
}
