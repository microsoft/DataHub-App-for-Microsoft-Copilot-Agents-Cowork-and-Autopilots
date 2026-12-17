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
import { useSummaryQuery, useTableQuery, type SummaryResult } from "@/hooks/use-table-query";
import { gridHeight } from "@/lib/chart-height";
import { liteOn } from "@/lib/optional-modules";
import { isBusyMessage } from "@/lib/query-scheduler";
import { readNumber } from "@/lib/summary-row";
import { formatCell } from "@/lib/tree-grid";
import { BODY } from "@/lib/type-scale";
import {
    a365ByOrg,
    a365CreditsByService,
    a365Policies,
    a365Sources,
    a365Stages,
    a365Summary,
    a365TopAgents,
    a365UseCaseDetail,
    a365UseCaseDomains,
    a365UseCases,
    a365Weekly,
} from "@/queries/a365";
import { a365Connection } from "@/queries/shared";

const SUMMARY = a365Summary();
const WEEKLY = a365Weekly();
const TOP_AGENTS = a365TopAgents();
const BY_ORG = a365ByOrg();
const STAGES = a365Stages();
const USE_CASES = a365UseCases();
const USE_CASE_DOMAINS = a365UseCaseDomains();
const USE_CASE_DETAIL = a365UseCaseDetail();
const CREDITS = a365CreditsByService();
const POLICIES = a365Policies();
const SOURCES = a365Sources();
const source = () => ({ anchor: stageAnchor("a365-overview"), page: "A365 Core", model: liteOn() ? "DataHub App (Lite)" : "DataHub App A365 Core" });

const KPI_GRID = "grid gap-300 md:grid-cols-2 xl:grid-cols-5";
const emptyText = () =>
    liteOn()
        ? "Run the weekly Agent 365 dataflow, then refresh the DataHub App (Lite) model."
        : "Load the Viva Insights exports into the A365 Core lakehouse and refresh its model.";

/**
 * The A365 Core model: Microsoft 365 Copilot, agents, Cowork, credits and
 * GitHub Copilot from the Viva Insights exports. It reads its own model, so
 * the filter bar doesn't reach it, and the model blanks any figure below its
 * minimum group size.
 */
export function A365Screen() {
    const summary = useSummaryQuery(SUMMARY);
    const { show } = useStageFilter();

    if (summary.error !== undefined && !isBusyMessage(summary.error)) {
        return <SourceError {...source()} alias={a365Connection} message={summary.error} onRetry={summary.refetch} />;
    }

    return (
        <div className="flex flex-col gap-800">
            {show("a365-overview") && <OverviewStage summary={summary} />}
            {show("a365-adoption") && <AdoptionStage />}
            {show("a365-trend") && <TrendStage />}
            {show("a365-agents") && <AgentsStage />}
            {show("a365-value") && <ValueStage />}
            {show("a365-credits") && <CreditsStage />}
            {show("a365-orgs") && <OrgsStage />}
            {show("a365-sources") && <SourcesStage />}
        </div>
    );
}

function OverviewStage({ summary }: { summary: SummaryResult }) {
    const row = summary.row;
    const linked = readNumber(row, "[People Linked]");
    const loaded = dateTimeText(row?.["[Last Loaded]"]);
    return (
        <Section
            id={stageAnchor("a365-overview")}
            title="Overview"
            description={`Who uses Microsoft 365 Copilot, agents, Cowork and GitHub Copilot, and what the credits cost. From the Viva Insights exports${loaded ? `, last loaded ${loaded}` : ""}.`}
        >
            <KpiRowState summary={summary} count={5} className={KPI_GRID} emptyTitle="No A365 exports yet" emptyDescription={emptyText()}>
                <KpiCard
                    label="Copilot active people"
                    value={readNumber(row, "[Copilot Active Users]")}
                    emphasis
                    detail={
                        <div className="flex flex-col gap-100">
                            <KpiStat label="Enabled" value={readNumber(row, "[Copilot Enabled Users]")} />
                            <KpiStat label="Assisted hours" value={readNumber(row, "[Copilot Assisted Hours]")} format="hours" />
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
                    label="GitHub Copilot people"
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
    { id: "Use Case", header: "Use case", width: 240 },
    { id: "Domain", header: "Domain", width: 160 },
    { id: "Category", header: "Category", width: 180 },
    { id: "Agent Sessions", header: "Agent sessions", width: 116, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Agent Completion", header: "Agent completion", width: 120, numericStyling: true, cellRenderer: formatCell("percent") },
    { id: "Cowork Sessions", header: "Cowork sessions", width: 120, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Cowork Success", header: "Cowork success", width: 116, numericStyling: true, cellRenderer: formatCell("percent") },
    { id: "Cowork Cost", header: "Cowork cost", width: 108, numericStyling: true, cellRenderer: formatCell("money") },
    { id: "Hours", header: "Modelled hours", width: 120, numericStyling: true, cellRenderer: formatCell("hours") },
    { id: "Value", header: "Modelled value", width: 120, numericStyling: true, cellRenderer: formatCell("money") },
];

/**
 * Use cases from the Agent 365 use-case exports, classified by the task taxonomy.
 * Falls back to the older agent use-case table when those exports aren't loaded.
 * Lite has no use-case source, so it says so rather than querying.
 */
function ValueStage() {
    if (liteOn()) {
        return (
            <Section id={stageAnchor("a365-value")} title="Use cases" description="What agents and Cowork are used for, by task taxonomy.">
                <QueryEmpty title="Needs Fabric or Azure" description="Use cases come from the Agent 365 use-case exports, which Lite doesn't load." />
            </Section>
        );
    }
    return <UseCaseStage />;
}

function UseCaseStage() {
    const domains = useTableQuery(USE_CASE_DOMAINS);
    const detail = useTableQuery(USE_CASE_DETAIL);
    const legacy = useTableQuery(USE_CASES);
    const { theme } = useThemeContext();
    const noTaxonomy = !domains.isLoading && (domains.error !== undefined || (domains.table?.rows.length ?? 0) === 0);
    if (noTaxonomy) {
        return (
            <Section
                id={stageAnchor("a365-value")}
                title="Value by use case"
                description="Agent sessions by use case, from the Agent 365 export. Hours saved and value show when the export includes minutes per use case."
            >
                <ChartPanel
                    result={legacy}
                    spec={USE_CASES.vegaLiteSpec}
                    height={480}
                    title="Sessions by use case"
                    subtitle="The fifteen busiest; hover for hours saved"
                    emptyTitle="No use cases in the export"
                    emptyDescription={emptyText()}
                />
            </Section>
        );
    }
    return (
        <Section
            id={stageAnchor("a365-value")}
            title="Use cases"
            description="What agents and Cowork are used for, by task taxonomy. Sessions count each use case in a session. Hours and value are modelled estimates, not realised savings."
        >
            <ChartPanel
                result={domains}
                spec={USE_CASE_DOMAINS.vegaLiteSpec}
                height={420}
                title="Use-case sessions by domain"
                subtitle="Agents and Cowork"
                emptyTitle="No use cases in the export"
                emptyDescription={emptyText()}
            />
            <Panel result={detail} height={gridHeight(detail.table?.rows.length ?? 10)} emptyTitle="No use cases in the export" emptyDescription={emptyText()}>
                {(table) => (
                    <DataGrid
                        columns={USE_CASE_COLUMNS}
                        data={table}
                        theme={theme}
                        header={{ title: "Top use cases", subtitle: "Completion, Cowork cost and modelled value; Other carries no value" }}
                    />
                )}
            </Panel>
        </Section>
    );
}

const POLICY_COLUMNS: GridColumnDef[] = [
    { id: "Policy", header: "Spending policy", width: 220 },
    { id: "Status", header: "Status", width: 96 },
    { id: "Plan Limit", header: "Plan limit", width: 108, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "User Limit", header: "User limit", width: 108, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Credits", header: "Credits used", width: 120, numericStyling: true, cellRenderer: formatCell("whole") },
    { id: "Cost", header: "Cost", width: 108, numericStyling: true, cellRenderer: formatCell("money") },
    { id: "Users", header: "People", width: 88, numericStyling: true, cellRenderer: formatCell("whole") },
];

function CreditsStage() {
    const credits = useTableQuery(CREDITS);
    const policies = useTableQuery(POLICIES);
    const { theme } = useThemeContext();
    return (
        <Section
            id={stageAnchor("a365-credits")}
            title="Credits and policies"
            description="Copilot credit cost by service, and the spending policies the credits are charged to."
        >
            <ChartPanel
                result={credits}
                spec={CREDITS.vegaLiteSpec}
                height={360}
                title="Cost by service"
                subtitle="Hover for credits and people"
                emptyTitle="No credits in the export"
                emptyDescription={emptyText()}
            />
            <Panel
                result={policies}
                height={gridHeight(policies.table?.rows.length ?? 4)}
                emptyTitle="No spending policies"
                emptyDescription={emptyText()}
            >
                {(table) => (
                    <DataGrid
                        columns={POLICY_COLUMNS}
                        data={table}
                        theme={theme}
                        header={{ title: "Spending policies", subtitle: "Limits and the credits charged to each" }}
                    />
                )}
            </Panel>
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
