//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { stageAnchor } from "@/components/destinations";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { ChartPanel, KpiRowState } from "@/components/report-panels";
import { Section } from "@/components/section";
import { SourceError } from "@/components/source-states";
import { useStageFilter } from "@/hooks/stage-filter.context";
import { useSummaryQuery, useTableQuery, type SummaryResult } from "@/hooks/use-table-query";
import { isBusyMessage } from "@/lib/query-scheduler";
import { readNumber } from "@/lib/summary-row";
import { BODY } from "@/lib/type-scale";
import { a365ByOrg, a365Summary, a365TopAgents, a365Weekly } from "@/queries/a365";
import { a365Connection } from "@/queries/shared";

const SUMMARY = a365Summary();
const WEEKLY = a365Weekly();
const TOP_AGENTS = a365TopAgents();
const BY_ORG = a365ByOrg();
const SOURCE = { anchor: stageAnchor("a365-overview"), page: "A365 Core", model: "DataHub App A365 Core" };

const KPI_GRID = "grid gap-300 md:grid-cols-2 xl:grid-cols-5";
const EMPTY = "Load the Viva Insights exports into the A365 Core lakehouse and refresh its model.";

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
        return <SourceError {...SOURCE} alias={a365Connection} message={summary.error} onRetry={summary.refetch} />;
    }

    return (
        <div className="flex flex-col gap-800">
            {show("a365-overview") && <OverviewStage summary={summary} />}
            {show("a365-trend") && <TrendStage />}
            {show("a365-agents") && <AgentsStage />}
            {show("a365-orgs") && <OrgsStage />}
        </div>
    );
}

function OverviewStage({ summary }: { summary: SummaryResult }) {
    const row = summary.row;
    const linked = readNumber(row, "[People Linked]");
    return (
        <Section
            id={stageAnchor("a365-overview")}
            title="Overview"
            description="Who uses Microsoft 365 Copilot, agents, Cowork and GitHub Copilot, and what the credits cost."
        >
            <KpiRowState summary={summary} count={5} className={KPI_GRID} emptyTitle="No A365 exports yet" emptyDescription={EMPTY}>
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
                emptyDescription={EMPTY}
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
                emptyDescription={EMPTY}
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
                emptyDescription={EMPTY}
            />
        </Section>
    );
}
