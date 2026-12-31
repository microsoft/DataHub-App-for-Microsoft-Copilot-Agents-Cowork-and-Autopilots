//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { DataGrid, type GridColumnDef } from "@microsoft/fabric-datagrid";
import { stageAnchor } from "@/components/destinations";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { QueryEmpty } from "@/components/query-states";
import { ChartPanel, KpiRowState, Panel } from "@/components/report-panels";
import { Section } from "@/components/section";
import { SourceError } from "@/components/source-states";
import { useStageFilter } from "@/hooks/stage-filter.context";
import { useThemeContext } from "@/hooks/theme.context";
import { useSummaryQuery, useTableQuery } from "@/hooks/use-table-query";
import { gridHeight } from "@/lib/chart-height";
import { liteOn } from "@/lib/optional-modules";
import { isBusyMessage } from "@/lib/query-scheduler";
import { readNumber } from "@/lib/summary-row";
import { formatCell } from "@/lib/tree-grid";
import { BODY } from "@/lib/type-scale";
import {
    a365ByOrg,
    a365Concentration,
    a365DailyCost,
    a365Insights,
    a365SessionAgents,
    a365SessionServices,
    a365Sources,
    a365SpendCap,
    a365Stages,
    a365Summary,
    a365TopAgents,
    a365UseCaseDetail,
    a365UseCaseDomains,
    a365Weekly,
} from "@/queries/a365";
import { a365Connection } from "@/queries/shared";

const SUMMARY = a365Summary();
const WEEKLY = a365Weekly();
const TOP_AGENTS = a365TopAgents();
const BY_ORG = a365ByOrg();
const STAGES = a365Stages();
const USE_CASE_DOMAINS = a365UseCaseDomains();
const USE_CASE_DETAIL = a365UseCaseDetail();
const SOURCES = a365Sources();
const INSIGHTS = a365Insights();
const DAILY_COST = a365DailyCost();
const SESSION_SERVICES = a365SessionServices();
const SESSION_AGENTS = a365SessionAgents();
const SPEND_CAP = a365SpendCap();
const CONCENTRATION = a365Concentration();
const source = () => ({ anchor: stageAnchor("a365-overview"), page: "A365 Core", model: liteOn() ? "DataHub App (Lite)" : "DataHub App A365 Core" });

const KPI_GRID = "grid gap-300 md:grid-cols-2 xl:grid-cols-5";
const KPI_GRID_4 = "grid gap-300 md:grid-cols-2 xl:grid-cols-4";
const emptyText = () =>
    liteOn()
        ? "Sign the DataHub App (Lite) model in to Viva Insights, then refresh it."
        : "Load the Viva Insights exports into the A365 Core lakehouse and refresh its model.";
const EMPTY_SESSIONS = "Add the Consumption Insights session-level export to the A365 dataflow, then refresh the dataflow, notebook and model.";

/**
 * The A365 Core model: Copilot Chat, agents, Cowork, credits and Code
 * (GitHub Copilot) from the Viva Insights exports. It reads its own model, so
 * date and supported org filters reach it. The model blanks figures below its
 * minimum group size; unsupported dimensions are never inferred.
 */
export function A365Screen() {
    const { show } = useStageFilter();

    return (
        <div className="flex flex-col gap-800">
            {show("a365-overview") && <OverviewStage />}
            {show("a365-highlights") && <HighlightsStage />}
            {show("a365-adoption") && <AdoptionStage />}
            {show("a365-trend") && <TrendStage />}
            {show("a365-concentration") && <ConcentrationStage />}
            {show("a365-cowork") && <CoworkStage />}
            {show("a365-agents") && <AgentsStage />}
            {show("a365-value") && <ValueStage />}
            {show("a365-cost") && <RunRateStage />}
            {show("a365-session-cost") && <SessionCostStage />}
            {show("a365-spend-cap") && <SpendCapStage />}
            {show("a365-orgs") && <OrgsStage />}
            {show("a365-sources") && <SourcesStage />}
        </div>
    );
}

function OverviewStage() {
    const summary = useSummaryQuery(SUMMARY);
    if (summary.error !== undefined && !isBusyMessage(summary.error)) {
        return <SourceError {...source()} alias={a365Connection} message={summary.error} onRetry={summary.refetch} />;
    }
    const row = summary.row;
    const linked = readNumber(row, "[People Linked]");
    const loaded = dateTimeText(row?.["[Last Loaded]"]);
    return (
        <Section
            id={stageAnchor("a365-overview")}
            title="Overview"
            description={`Who uses Copilot Chat, agents, Cowork and Code (GitHub Copilot), and what the credits cost. From the Viva Insights exports${loaded ? `, last loaded ${loaded}` : ""}.`}
        >
            <KpiRowState summary={summary} count={5} className={KPI_GRID} emptyTitle="No A365 exports yet" emptyDescription={emptyText()}>
                <KpiCard
                    label="Copilot active people"
                    value={readNumber(row, "[Copilot Active Users]")}
                    emphasis
                    detail={
                        <div className="flex flex-col gap-100">
                            <KpiStat label="Enabled" value={readNumber(row, "[Copilot Enabled Users]")} />
                            <KpiStat label="Actions" value={readNumber(row, "[Copilot Actions]")} />
                        </div>
                    }
                />
                <KpiCard
                    label="Agent users"
                    value={readNumber(row, "[Agent Users]")}
                    detail={
                        <div className="flex flex-col gap-100">
                            <KpiStat label="Agents used" value={readNumber(row, "[Agents Used]")} />
                            <KpiStat label="Sessions" value={readNumber(row, "[Agent Sessions]")} />
                        </div>
                    }
                />
                <KpiCard
                    label="Cowork active people"
                    value={readNumber(row, "[Cowork Active Users]")}
                    detail={<KpiStat label="Tasks completed" value={readNumber(row, "[Cowork Tasks Completed]")} />}
                />
                <KpiCard
                    label="Credits used"
                    value={readNumber(row, "[Credits Used]")}
                    detail={<KpiStat label="Cost" value={readNumber(row, "[Credits Cost]")} format="money" prefix="$" />}
                />
                <KpiCard
                    label="Code people"
                    value={readNumber(row, "[GitHub Copilot Users]")}
                    detail={<KpiStat label="Code accepted" value={readNumber(row, "[Code Acceptance Rate]")} format="percent" />}
                />
            </KpiRowState>
            {summary.loaded && row && linked === undefined && (
                <p className={`max-w-[80ch] ${BODY} text-muted-foreground`}>
                    The exports are de-identified, so nobody is linked to the Entra org data yet. Turn on identifiable
                    export in Viva Insights to break figures down by the org data.
                </p>
            )}
        </Section>
    );
}

function AdoptionStage() {
    const stages = useTableQuery(STAGES);
    return (
        <Section
            id={stageAnchor("a365-adoption")}
            title="Adoption stages"
            description="Copilot-enabled people by active days in the last full month: Beginner 1–5, Developing 6–10, Habitual 11–15, Power 16 or more."
        >
            <ChartPanel
                result={stages}
                spec={STAGES.vegaLiteSpec}
                height={360}
                title="People by adoption stage"
                subtitle="Hover for each stage's share"
                emptyTitle="No adoption stages"
                emptyDescription={emptyText()}
            />
        </Section>
    );
}

function TrendStage() {
    const weekly = useTableQuery(WEEKLY);
    return (
        <Section id={stageAnchor("a365-trend")} title="Weekly trend" description="Active people each week, by product.">
            <ChartPanel
                result={weekly}
                spec={WEEKLY.vegaLiteSpec}
                height={420}
                title="Active people by week"
                subtitle="One line per product"
                emptyTitle="No weekly activity"
                emptyDescription={emptyText()}
            />
        </Section>
    );
}

function AgentsStage() {
    const agents = useTableQuery(TOP_AGENTS);
    return (
        <Section id={stageAnchor("a365-agents")} title="Top agents" description="The fifteen agents with the most sessions.">
            <ChartPanel
                result={agents}
                spec={TOP_AGENTS.vegaLiteSpec}
                height={480}
                title="Sessions by agent"
                subtitle="Hover for how many people used each"
                emptyTitle="No agent sessions"
                emptyDescription={emptyText()}
            />
        </Section>
    );
}

const USE_CASE_COLUMNS: GridColumnDef[] = [
    { id: "Use Case", header: "Use case", width: 260 },
    { id: "Domain", header: "Domain", width: 160 },
    { id: "Category", header: "Category", width: 180 },
    { id: "Sessions", header: "Sessions", width: 100, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Users", header: "People", width: 96, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Hours", header: "Assisted hours", width: 120, numericStyling: true, cellRenderer: formatCell("hours") },
    { id: "Value", header: "Assisted value", width: 120, numericStyling: true, cellRenderer: formatCell("money") },
];

/**
 * Agent sessions by the Agent 365 export's own use cases, valued by Agent 365's method.
 * Lite has no use-case source, so it says so rather than querying.
 */
function ValueStage() {
    if (liteOn()) {
        return (
            <Section id={stageAnchor("a365-value")} title="Agent use cases" description="Agent sessions by Agent 365 use case.">
                <QueryEmpty title="Needs Fabric or Azure" description="Use cases come from the Agent 365 export's use-case tables, which Lite doesn't load." />
            </Section>
        );
    }
    return <UseCaseStage />;
}

function UseCaseStage() {
    const domains = useTableQuery(USE_CASE_DOMAINS);
    const detail = useTableQuery(USE_CASE_DETAIL);
    const { theme } = useThemeContext();
    return (
        <Section
            id={stageAnchor("a365-value")}
            title="Agent use cases"
            description="Agent sessions by Agent 365 use case. Assisted hours use Agent 365's own minutes, completion and AI share per use case. Other carries no value. The Cowork export has no use cases."
        >
            <ChartPanel
                result={domains}
                spec={USE_CASE_DOMAINS.vegaLiteSpec}
                height={420}
                title="Use-case sessions by domain"
                subtitle="Hover for assisted hours"
                emptyTitle="No use cases in the export"
                emptyDescription={emptyText()}
            />
            <Panel result={detail} height={gridHeight(detail.table?.rows.length ?? 10)} emptyTitle="No use cases in the export" emptyDescription={emptyText()}>
                {(table) => (
                    <DataGrid
                        columns={USE_CASE_COLUMNS}
                        data={table}
                        theme={theme}
                        header={{ title: "Top use cases", subtitle: "The twenty-five with the most sessions" }}
                    />
                )}
            </Panel>
        </Section>
    );
}

/** Figures only the exports support: one cost and one reach across products, the run rate and concentration. */
function HighlightsStage() {
    const insights = useSummaryQuery(INSIGHTS);
    const row = insights.row;
    const through = dateText(row?.["[Data Through]"]);
    return (
        <Section
            id={stageAnchor("a365-highlights")}
            title="Highlights"
            description={`Cost and reach across Copilot Chat, agents, Cowork and Code (GitHub Copilot).${through ? ` Credits run to ${through}; the exports run about three days behind.` : ""}`}
        >
            <KpiRowState summary={insights} count={4} className={KPI_GRID_4} emptyTitle="No A365 exports yet" emptyDescription={emptyText()}>
                <KpiCard
                    label="AI cost"
                    value={readNumber(row, "[AI Cost]")}
                    format="money"
                    prefix="$"
                    emphasis
                    detail={
                        <div className="flex flex-col gap-100">
                            <KpiStat label="Copilot credits" value={readNumber(row, "[Credits Cost]")} format="money" prefix="$" />
                            <KpiStat label="Code (GitHub Copilot)" value={readNumber(row, "[GitHub Copilot Cost]")} format="money" prefix="$" />
                        </div>
                    }
                />
                <KpiCard label="People using AI" value={readNumber(row, "[AI Users]")} />
                <KpiCard
                    label="Credits per day"
                    value={readNumber(row, "[Run Rate]")}
                    format="money"
                    prefix="$"
                    detail={
                        <div className="flex flex-col gap-100">
                            <KpiStat label="Projected month" value={readNumber(row, "[Projected Month]")} format="money" prefix="$" />
                            <KpiStat label="Change on prior 7 days" value={readNumber(row, "[Change 7 Days]")} format="percent" />
                        </div>
                    }
                />
                <KpiCard
                    label="Top 10% share of credit cost"
                    value={readNumber(row, "[Top Cost Share]")}
                    format="percent"
                    detail={<KpiStat label="Of Copilot actions" value={readNumber(row, "[Top Actions Share]")} format="percent" />}
                />
            </KpiRowState>
        </Section>
    );
}

function ConcentrationStage() {
    const concentration = useTableQuery(CONCENTRATION);
    return (
        <Section
            id={stageAnchor("a365-concentration")}
            title="Concentration"
            description="How much of each export's total comes from its heaviest users. A high share means a few people drive the cost or use."
        >
            <ChartPanel
                result={concentration}
                spec={CONCENTRATION.vegaLiteSpec}
                height={360}
                title="Share from the top 10%, 25% and 50% of people"
                subtitle="People ranked separately for each measure"
                emptyTitle="Not enough people to rank"
                emptyDescription={emptyText()}
            />
        </Section>
    );
}

function CoworkStage() {
    const insights = useSummaryQuery(INSIGHTS);
    const row = insights.row;
    return (
        <Section
            id={stageAnchor("a365-cowork")}
            title="Cowork behaviour"
            description="How people use Cowork: completed tasks that produced an output, ran on a schedule, or used a plugin or skill."
        >
            <KpiRowState summary={insights} count={5} className={KPI_GRID} emptyTitle="No Cowork export yet" emptyDescription={emptyText()}>
                <KpiCard label="Tasks with an output" value={readNumber(row, "[Cowork Output Rate]")} format="percent" emphasis />
                <KpiCard label="Scheduled tasks" value={readNumber(row, "[Cowork Scheduled Share]")} format="percent" />
                <KpiCard label="Tasks using a plugin" value={readNumber(row, "[Cowork Plugin Share]")} format="percent" />
                <KpiCard label="Tasks using a skill" value={readNumber(row, "[Cowork Skill Share]")} format="percent" />
                <KpiCard label="Tasks per person" value={readNumber(row, "[Cowork Tasks per User]")} />
            </KpiRowState>
        </Section>
    );
}

function RunRateStage() {
    const daily = useTableQuery(DAILY_COST);
    return (
        <Section
            id={stageAnchor("a365-cost")}
            title="Credit run rate"
            description="Consumption Insights cost each day. Highlights projects the month from the last seven days with data."
        >
            <ChartPanel
                result={daily}
                spec={DAILY_COST.vegaLiteSpec}
                height={360}
                title="Credit cost by day"
                subtitle="Hover for people using credits"
                emptyTitle="No Consumption Insights cost"
                emptyDescription={emptyText()}
            />
        </Section>
    );
}

const SESSION_AGENT_COLUMNS: GridColumnDef[] = [
    { id: "Agent", header: "Agent", width: 260 },
    { id: "Instances", header: "Instances", width: 96, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Sessions", header: "Sessions", width: 100, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Users", header: "People", width: 96, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Credits", header: "Credits", width: 110, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Cost", header: "Cost", width: 110, numericStyling: true, cellRenderer: formatCell("money") },
    { id: "Included Share", header: "Included", width: 96, numericStyling: true, cellRenderer: formatCell("percent") },
];

/** The session-level export: cost by service and agent, and how much a licence or plan already covers. */
function SessionCostStage() {
    const insights = useSummaryQuery(INSIGHTS);
    const services = useTableQuery(SESSION_SERVICES);
    const agents = useTableQuery(SESSION_AGENTS);
    const { theme } = useThemeContext();
    const row = insights.row;
    return (
        <Section
            id={stageAnchor("a365-session-cost")}
            title="Cost by service and agent"
            description="From the session-level Consumption Insights export. Included credits are covered by a licence or plan; billable and overage credits are charged."
        >
            <KpiRowState summary={insights} count={4} className={KPI_GRID_4} emptyTitle="No session-level export yet" emptyDescription={EMPTY_SESSIONS}>
                <KpiCard label="Session-level cost" value={readNumber(row, "[Session Cost]")} format="money" prefix="$" emphasis />
                <KpiCard label="Credits included" value={readNumber(row, "[Included Share]")} format="percent" />
                <KpiCard label="Overage credits" value={readNumber(row, "[Overage Credits]")} />
                <KpiCard label="Agents with cost" value={readNumber(row, "[Costed Agents]")} />
            </KpiRowState>
            <ChartPanel
                result={services}
                spec={SESSION_SERVICES.vegaLiteSpec}
                height={420}
                title="Credits by service"
                subtitle="Billable, included and overage; hover for cost and sessions"
                emptyTitle="No session-level export yet"
                emptyDescription={EMPTY_SESSIONS}
            />
            <Panel
                result={agents}
                height={gridHeight(agents.table?.rows.length ?? 10)}
                emptyTitle="No agent cost yet"
                emptyDescription={EMPTY_SESSIONS}
            >
                {(table) => (
                    <DataGrid
                        columns={SESSION_AGENT_COLUMNS}
                        data={table}
                        theme={theme}
                        header={{ title: "Agents by cost", subtitle: "The fifteen with the most session-level cost" }}
                    />
                )}
            </Panel>
        </Section>
    );
}

function SpendCapStage() {
    const caps = useTableQuery(SPEND_CAP);
    return (
        <Section
            id={stageAnchor("a365-spend-cap")}
            title="Spending cap what-if"
            description="Consumption Insights cost above a monthly cap per person, in the months loaded: what each cap would have held back, before any change in behaviour."
        >
            <ChartPanel
                result={caps}
                spec={SPEND_CAP.vegaLiteSpec}
                height={360}
                title="Cost above each monthly cap"
                subtitle="Hover for the share of cost and people affected"
                emptyTitle="No Consumption Insights cost"
                emptyDescription={emptyText()}
            />
        </Section>
    );
}

function OrgsStage() {
    const orgs = useTableQuery(BY_ORG);
    return (
        <Section
            id={stageAnchor("a365-orgs")}
            title="By organisation"
            description="Microsoft 365 Copilot active people by the organisation in the export, largest first."
        >
            <ChartPanel
                result={orgs}
                spec={BY_ORG.vegaLiteSpec}
                height={480}
                title="Copilot active people by organisation"
                subtitle="The fifteen largest"
                emptyTitle="No organisations in the export"
                emptyDescription={emptyText()}
            />
        </Section>
    );
}

const SOURCE_COLUMNS: GridColumnDef[] = [
    { id: "Table", header: "Table", width: 220 },
    { id: "Source", header: "Export table", width: 220 },
    { id: "Status", header: "Status", width: 96 },
    { id: "Rows", header: "Rows", width: 96, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Data From", header: "From", width: 112, cellRenderer: dateText },
    { id: "Data To", header: "To", width: 112, cellRenderer: dateText },
    { id: "Loaded", header: "Loaded", width: 160, cellRenderer: dateTimeText },
];

function SourcesStage() {
    const sources = useTableQuery(SOURCES);
    const { theme } = useThemeContext();
    return (
        <Section
            id={stageAnchor("a365-sources")}
            title="Data sources"
            description="Every figure on this page comes from the Viva Insights exports, loaded by the A365 Core dataflow and notebook. This is each table's latest load."
        >
            <Panel
                result={sources}
                height={gridHeight(sources.table?.rows.length ?? 8)}
                emptyTitle="Nothing loaded yet"
                emptyDescription={emptyText()}
            >
                {(table) => (
                    <DataGrid
                        columns={SOURCE_COLUMNS}
                        data={table}
                        theme={theme}
                        header={{ title: "Load status", subtitle: "Rows and dates per table" }}
                    />
                )}
            </Panel>
        </Section>
    );
}

function asDate(value: unknown): Date | undefined {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
    if (typeof value !== "string" && typeof value !== "number") return undefined;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

function dateText(value: unknown): string | null {
    const date = asDate(value);
    return date ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : null;
}

function dateTimeText(value: unknown): string | undefined {
    const date = asDate(value);
    return date
        ? date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
        : undefined;
}
