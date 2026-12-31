// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { useMemo } from "react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { QueryError, QueryLoading } from "@/components/query-states";
import { TruncationNote } from "@/components/truncation-note";
import { useOrgAttribute } from "@/hooks/filter.context";
import { useSummaryQuery, useTableQuery, type TableResult, type TableSource } from "@/hooks/use-table-query";
import type { KpiFormat } from "@/lib/format-kpi";
import { listCount } from "@/lib/list-total";
import { readNumber, type SummaryRow } from "@/lib/summary-row";
import { expandCoworkByOrg, expandCoworkCandidates, expandCoworkSummary, expandLicenceByOrg, expandLicenceCandidates,
    expandLicenceSummary } from "@/queries/a365";
import { ExpansionMapView, type ExpansionMapViewProps } from "@/screens/readiness/expansion-map";
import { DisplayTable } from "./explorer";
import { Metric } from "./dashboard-visuals";

export type ExpandStage = "licence-readiness" | "cowork-readiness";

interface StageSpec {
    summary: ReturnType<typeof expandLicenceSummary>;
    byOrg: (attribute: string, label: string) => TableSource;
    candidates: (attribute: string, label: string) => TableSource;
    figures: readonly { column: string; title: string; unit?: KpiFormat; detail: string }[];
    map: Omit<ExpansionMapViewProps, "table">;
    list: { title: string; empty: string; by: string };
    note: string;
}

const PERSON_NOTE = "People show as the export's de-identified person ID unless identifiable export is on.";

const specs: Record<ExpandStage, StageSpec> = {
    "licence-readiness": {
        summary: expandLicenceSummary(),
        byOrg: expandLicenceByOrg,
        candidates: expandLicenceCandidates,
        figures: [
            { column: "Active Unlicensed Users", title: "Active unlicensed people", detail: "Used agents, Cowork or Chat" },
            { column: "Unlicensed Share", title: "Share of active people", unit: "percent", detail: "Of everyone active in the period" },
            { column: "Activity Per User Per Week", title: "Activity a week", unit: "rate", detail: "Sessions, tasks and prompts per person" },
            { column: "Active Days Per Week", title: "Active days a week", unit: "rate", detail: "Per person, out of 5" },
        ],
        map: {
            fields: { score: "Priority Score", people: "Active Unlicensed Users" },
            titles: { score: "Priority score", people: "Active unlicensed people" },
            unit: "active unlicensed people",
            size: { field: "Team People", title: "People in the team", unit: "people in the team" },
            details: [
                { field: "Activity Per User Per Week", title: "Activity a week", format: ",.1f" },
                { field: "Active Days Per Week", title: "Active days a week", format: ",.1f" },
            ],
            method: (noun) => `Priority score: 60% how much the ${noun}'s typical unlicensed person uses agents, Cowork and Chat (activity a week, full marks at 30) and 40% how often (active days a week, full marks at 5).`,
            empty: {
                title: ({ noun }) => `No unlicensed demand by ${noun}`,
                description: "Nobody without a Copilot licence has recorded use with an org attribute in this selection.",
            },
        },
        list: {
            title: "Who to license next",
            empty: "Nobody without a Copilot licence has recorded use in this selection.",
            by: "by priority score",
        },
        note: "Unlicensed means the Copilot export doesn't show the person as Copilot-enabled, not a confirmed missing licence. Check Idle licences before buying more.",
    },
    "cowork-readiness": {
        summary: expandCoworkSummary(),
        byOrg: expandCoworkByOrg,
        candidates: expandCoworkCandidates,
        figures: [
            { column: "Eligible Users", title: "People yet to try Cowork", detail: "Active in Copilot, no Cowork" },
            { column: "Apps Per Week", title: "Apps a week", unit: "rate", detail: "Copilot apps per active week" },
            { column: "Actions Per Active Day", title: "Actions per active day", unit: "rate", detail: "Copilot actions" },
            { column: "Agent User Share", title: "Already using agents", unit: "percent", detail: "Of people yet to try Cowork" },
        ],
        map: {
            fields: { score: "Readiness Score", people: "Eligible Users" },
            titles: { score: "Readiness score", people: "People yet to try Cowork" },
            unit: "people yet to try Cowork",
            size: { field: "Team People", title: "People in the team", unit: "people in the team" },
            details: [
                { field: "Apps Per Week", title: "Apps a week", format: ",.1f" },
                { field: "Actions Per Active Day", title: "Actions per active day", format: ",.1f" },
                { field: "Agent User Share", title: "Already using agents", format: ".0%" },
            ],
            method: (noun) => `Readiness score: 45% breadth (Copilot apps a week), 35% depth (actions per active day) and 20% agent use, averaged across the ${noun}'s people yet to try Cowork.`,
            empty: {
                title: ({ plural }) => `No ${plural} to compare`,
                description: "Nobody active in Copilot without Cowork has an org attribute in this selection.",
            },
        },
        list: {
            title: "Who to offer Cowork next",
            empty: "Everyone active in Copilot in this selection has tried Cowork.",
            by: "by readiness score",
        },
        note: "No Cowork activity in the export is not proof someone can't use it. Check Cowork licensing and policy before offering it.",
    },
};

/** The capped person list with its whole-list count dropped and the person first, so search finds a person. */
export function personTable(table: DataTable): DataTable {
    const kept = table.columns.map((column, index) => ({ column, index })).filter(({ column }) => column.name !== "Total");
    const person = kept.findIndex(({ column }) => column.name === "User");
    const order = person > 0 ? [kept[person], ...kept.filter((_, index) => index !== person)] : kept;
    return { ...table, columns: order.map(({ column }) => column), rows: table.rows.map(row => order.map(({ index }) => row[index])) };
}

function Figures({ spec }: { spec: StageSpec }) {
    const result = useSummaryQuery(spec.summary);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    const row: SummaryRow | undefined = result.row;
    if (!row) return result.loaded ? <p role="status">No figures returned for this selection.</p> : <QueryLoading className="min-h-[96px]" />;
    return <section className="dh-band" data-size={4} aria-label="Key figures">
        {spec.figures.map(figure => <Metric key={figure.column} value={readNumber(row, `[${figure.column}]`)} title={figure.title}
            unit={figure.unit} detail={figure.detail} />)}
    </section>;
}

function ReadinessMap({ spec, attribute, label }: { spec: StageSpec; attribute: string; label: string }) {
    const source = useMemo(() => spec.byOrg(attribute, label), [spec, attribute, label]);
    const { table, error, refetch } = useTableQuery(source);
    return <div>
        {error ? <QueryError className="h-[420px]" message={error} onRetry={refetch} />
            : table ? <ExpansionMapView table={table} {...spec.map} emptyClassName="bg-card" />
            : <QueryLoading className="h-[420px]" />}
    </div>;
}

function People({ spec, attribute, label }: { spec: StageSpec; attribute: string; label: string }) {
    const source = useMemo(() => spec.candidates(attribute, label), [spec, attribute, label]);
    const result = useTableQuery(source);
    const shaped = useMemo(() => result.table && personTable(result.table), [result.table]);
    const list: TableResult = { ...result, table: shaped };
    const sort = shaped ? Math.max(0, shaped.columns.findIndex(column => column.name.endsWith("Score"))) : 0;
    return <section>
        <h2>{spec.list.title}</h2>
        <p>{PERSON_NOTE}</p>
        {shaped && !shaped.rows.length ? <p role="status">{spec.list.empty}</p>
            : <DisplayTable key={sort} result={list} title={spec.list.title} initialSort={sort} />}
        {result.table && <TruncationNote shown={result.table.rows.length} total={listCount(result.table)} noun="people" by={spec.list.by} />}
    </section>;
}

/** Licence or Cowork readiness: headline figures, the expansion map by org group and the ranked people. */
export function ExpandReadiness({ stage }: { stage: ExpandStage }) {
    const spec = specs[stage];
    const org = useOrgAttribute();
    return <>
        <Figures spec={spec} />
        <p className="dh-aside">{spec.note}</p>
        <ReadinessMap spec={spec} attribute={org.column} label={org.label} />
        <People spec={spec} attribute={org.column} label={org.label} />
    </>;
}
