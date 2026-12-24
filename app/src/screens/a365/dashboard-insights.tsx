// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { useMemo } from "react";
import { Lightbulb } from "lucide-react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { useTableQuery } from "@/hooks/use-table-query";
import { A365_DASHBOARD } from "@/lib/filter-profiles";
import type { Audience } from "@/lib/filters";
import type { SummaryRow } from "@/lib/summary-row";
import { a365Weekly, exploreQuery, observations, type Observation } from "@/queries/a365";
import { insightSpec, pageInsights, weeklyNames, type InsightGroups, type InsightProduct } from "./dashboard-insights-rules";

interface Props { page: string; stage: string; product?: InsightProduct; row?: SummaryRow }

const weeklySource = { ...a365Weekly(), filters: A365_DASHBOARD };
const hue: Record<InsightProduct, Audience> = { copilot: "copilot", agents: "agents", cowork: "cowork", github: "code", autopilot: "autopilot" };

/**
 * A few plain sentences on what the page shows, worked out by fixed rules from the same queries the page already
 * runs, so they follow every filter. Nothing is sent to a model.
 */
export function KeyInsights({ page, stage, product, row }: Props) {
    const spec = insightSpec(page, stage, product);
    if (!spec || !row) return null;
    const box = { page, stage, product, row };
    if (spec.weekly) return <WeeklyInsights {...box} weekly={spec.weekly} groups={spec.groups} />;
    if (spec.groups) return <GroupInsights {...box} groups={spec.groups} />;
    return <InsightBox {...box} />;
}

function WeeklyInsights({ weekly, groups, ...box }: Props & { row: SummaryRow; weekly: InsightProduct; groups?: InsightGroups }) {
    const result = useTableQuery(weeklySource);
    const points = useMemo(() => result.table ? observations(result.table.rows.filter(r => r[1] === weeklyNames[weekly]), 2) : undefined,
        [result.table, weekly]);
    const pending = !result.table && !result.error;
    return groups ? <GroupInsights {...box} groups={groups} weekly={points} pending={pending} />
        : <InsightBox {...box} weekly={points} pending={pending} />;
}

function GroupInsights({ groups, pending, ...box }: Props & { row: SummaryRow; groups: InsightGroups; weekly?: Observation[]; pending?: boolean }) {
    const source = useMemo(() => exploreQuery(groups.analysis, groups.group), [groups.analysis, groups.group]);
    const result = useTableQuery(source);
    return <InsightBox {...box} groups={result.table} pending={pending || (!result.table && !result.error)} />;
}

function InsightBox({ pending, product, ...inputs }: Props & { row: SummaryRow; weekly?: Observation[]; groups?: DataTable; pending?: boolean }) {
    const lines = pageInsights({ ...inputs, product });
    if (!lines.length && !pending) return null;
    return <section className="dh-insights" aria-label="Key insights" data-experience={product ? hue[product] : undefined}>
        <div className="dh-line">
            <h2><Lightbulb size={16} aria-hidden /> Key insights</h2>
            <small>Rule-based. Follows your filters.</small>
        </div>
        <ul aria-live="polite" aria-busy={pending || undefined}>
            {lines.map(line => <li key={line}>{line}</li>)}
            {pending && <li className="dh-insights-wait" role="status">Reading the breakdown…</li>}
        </ul>
    </section>;
}
