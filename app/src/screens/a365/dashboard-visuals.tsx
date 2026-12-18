// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import type { DataTable, InteractionEvent } from "@microsoft/fabric-visuals-core";
import { VegaVisual, type VisualizationSpec } from "@/components/vega-visual";
import { Headlined } from "@/components/headlined";
import { Figure } from "@/components/kpi-card";
import { QueryError, QueryLoading } from "@/components/query-states";
import { useThemeContext } from "@/hooks/theme.context";
import { useTableQuery, type TableSource } from "@/hooks/use-table-query";
import { A365_DASHBOARD } from "@/lib/filter-profiles";
import { formatKpi, type KpiFormat } from "@/lib/format-kpi";
import { fitFontSize } from "@/lib/kpi-fit";
import { a365DailyCost, dashboardScatter, dashboardTrend, exploreQuery, exportTrendHeatmap, observations, tonedSpec,
    type Analysis, type ChartTone, type Dimension, type Observation } from "@/queries/a365";
import { FORMAT_PERCENT } from "@/queries/shared";
import { experiences, type Experience } from "./dashboard-experience";
import { cell, format, prettyDate } from "./dashboard-format";
import { hasTerm, TermLink } from "./dashboard-glossary";

/** The experience's colour mark. Decorative: a label always sits beside it. */
export function ExperienceDot({ experience }: { experience: Experience }) {
    return <i className="dh-xdot" data-experience={experience} aria-hidden />;
}

/** An experience's dot and name, with its export as the tooltip. */
export function ExperienceTag({ experience }: { experience: Experience }) {
    const { label, source } = experiences[experience];
    return <span className="dh-exp" data-experience={experience} title={source}><ExperienceDot experience={experience} />{label}</span>;
}

interface MetricProps { value?: number; title: string; detail: ReactNode; unit?: KpiFormat; experience?: Experience }

/** One figure in a band; its title links to the glossary when the glossary defines it. */
export function Metric({ value, title, detail, unit = "whole", experience }: MetricProps) {
    const prefix = unit === "money" ? "$" : undefined;
    const shown = formatKpi(value, unit, { compact: true, prefix });
    const exact = formatKpi(value, unit, { prefix });
    return <div data-experience={experience}><b>{experience && <ExperienceDot experience={experience} />}
        {hasTerm(title) ? <TermLink term={title} /> : title}</b>
        <strong className={prefix ? "dh-money" : undefined} style={{ fontSize: fitFontSize(shown, "--figure-size") }}
            title={shown === exact ? undefined : exact}><Figure shown={shown} exact={exact} /></strong>
        <small>{detail}</small></div>;
}

type Row = DataTable["rows"][number];
const defaultMetric: Record<Analysis, string> = {
    copilot: "Active people", agents: "Sessions", cases: "Attributed sessions", cowork: "Completed tasks",
    cost: "Cost USD", sessions: "Costed sessions", github: "Acceptance", models: "USD per session", readiness: "Active people",
    licences: "Active people", costValue: "Cost USD", leaders: "Active people", fit: "Judged sessions",
};
const fields = (table: DataTable, key: string) => table.columns.findIndex(column => column.name === key);

function selectedValue(events: InteractionEvent[], name: string) {
    const event = events.at(-1);
    if (event?.action !== "select") return;
    const predicate = event.selections[0]?.predicates.find(item => item.name === name);
    if (predicate?.type === "set") return predicate.values[0];
}

interface TimelineProps {
    points: Observation[];
    title: string;
    style?: "area" | "columns" | "spend";
    reading?: (value: number) => string;
    numberFormat?: string;
    onDate?: (time: number) => void;
    selected?: number;
    compare?: boolean;
}

export function Timeline({ points, title, style = "area", reading = format, numberFormat, onDate, selected, compare }: TimelineProps) {
    const { theme, isDark } = useThemeContext();
    const [pinned, setPinned] = useState<number>();
    if (!points.length) return <p role="status">No dates meet the reporting threshold for this measure.</p>;
    const { data, spec } = dashboardTrend(points, title, reading, isDark, style, numberFormat);
    const index = points.findIndex(point => point.time === (selected ?? pinned));
    const active = index === -1 && selected === undefined ? points.length - 1 : index;
    const observation = points[active];
    const pick = onDate ?? setPinned;
    const previous = points[active - 1];
    const change = compare && observation && previous?.value > 0 && previous.segment === observation.segment
        ? observation.value / previous.value - 1 : undefined;
    return <>
        <div className="dh-reading">
            <strong className={style === "spend" || title.includes("USD") ? "dh-money" : undefined}>{observation ? reading(observation.value) : "—"}</strong>
            <select aria-label={`Inspect ${title} by date`} value={active} onChange={e => pick(points[Number(e.target.value)].time)}>
                {!observation && selected !== undefined && <option value={-1} disabled>
                    {Number.isFinite(selected) ? prettyDate(new Date(selected).toISOString()) : "Not mapped"} · unavailable
                </option>}
                {data.rows.map((row, i) => <option key={points[i].time} value={i}>{String(row[3])}</option>)}
            </select>
            {change !== undefined && <b>{change > 0 ? "+" : ""}{format(change, "percent")} vs prior week</b>}
            {points.at(-1)?.segment ? <small>Gaps in reporting</small> : null}
        </div>
        <div className="dh-chart">
            <VegaVisual chromeless label={title} data={data} spec={spec} theme={theme}
                capabilities={{ disableStackedDataLabels: true }}
                onInteraction={events => {
                    const date = selectedValue(events, "Date");
                    const point = points[data.rows.findIndex(row => row[3] === date)];
                    if (point) pick(point.time);
                    else if (events.at(-1)?.action === "clear") pick(points[points.length - 1].time);
                }} />
        </div>
    </>;
}

interface ComparisonProps {
    id: Analysis;
    group: Dimension;
    table: DataTable;
    page: string;
    threshold?: number;
    onGroup?: (org: string) => void;
    /** The metric to rank by first, when the table has it. */
    metric?: string;
}

const dailyCost = { ...a365DailyCost(), filters: A365_DASHBOARD };

function History({ id, threshold, page }: ComparisonProps) {
    const daily = id === "cost";
    const value = page === "value";
    const field = daily ? "Cost" : value ? "Assisted hours" : page === "adoption" ? "Chat prompts" : "Actions";
    const title = daily ? "Daily credit cost" : `Weekly Copilot ${field.toLowerCase()}`;
    const result = useTableQuery(daily ? dailyCost : exploreQuery("copilot", "Week"));
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    if (!result.table || (daily && threshold == null)) return <QueryLoading />;
    const { table } = result;
    const users = fields(table, "Users");
    const rows = daily ? table.rows.filter(row => {
        const count = row[users];
        return threshold != null && typeof count === "number" && count >= Math.max(5, threshold);
    }) : table.rows;
    const index = fields(table, field);
    const points = observations(rows, index, daily);
    return <div>
        <h2>{title}</h2>
        <Timeline title={title} points={points} style={daily ? "spend" : value ? "area" : "columns"}
            reading={n => cell(n, table.columns[index])} />
        <small>{daily ? "Only reported days count. Missing days aren’t zero." : "Across the selected groups and reporting dates."}</small>
    </div>;
}

function Scatter({ table, id, select }: ComparisonProps & { select: (row: Row) => void }) {
    const { theme, isDark } = useThemeContext();
    const axes: Partial<Record<Analysis, [title: string, x: string, y: string]>> = {
        models: ["Volume and unit cost", "Billed sessions", "USD per session"],
        sessions: ["Session volume and cost", "Costed sessions", "Cost USD"],
        cases: ["Reach and attribution", "People", "Attributed sessions"],
        costValue: ["Cost against assisted hours", "Assisted hours", "Cost USD"],
        leaders: ["Reach and intensity", "Active people", "Actions per person"],
    };
    const [title, across, up] = axes[id] ?? ["Reach and frequency", "People", "Per person"];
    const x = fields(table, across), y = fields(table, up);
    const { data, spec } = dashboardScatter(table, x, y, isDark);
    return <div>
        <h2>{title}</h2>
        <small>Each dot represents one {table.columns[0].displayName?.toLowerCase()}. Select a dot to inspect it.</small>
        {data.rows.length ? <div className="dh-chart">
            <VegaVisual chromeless label={title} data={data} spec={spec} theme={theme} onInteraction={events => {
                const label = selectedValue(events, "Label");
                const matches = table.rows.filter(row => (row[0] ?? "Not mapped") === label);
                if (matches.length === 1) select(matches[0]);
            }} />
        </div> : <p>No published pairs for this comparison.</p>}
    </div>;
}

function TaskMap({ table, rows, select, title = "How are tasks completed?" }: {
    table: DataTable; rows: Row[]; select: (row: Row) => void; title?: string;
}) {
    const rates = table.columns.filter(col => col.format === FORMAT_PERCENT);
    return <div>
        <h2>{title}</h2>
        <small>Darker cells show a higher rate.</small>
        <div className="dh-heat" style={{ "--heat-cols": rates.length } as CSSProperties}>
            <span />
            {rates.map(column => <small key={column.name}>{column.name}</small>)}
            {rows.map((row, i) => <Fragment key={i}>
                <small title={cell(row[0], table.columns[0])}>{cell(row[0], table.columns[0])}</small>
                {rates.map(column => {
                const rate = row[table.columns.indexOf(column)];
                const value = cell(rate, column);
                return <button key={`${row[0]}-${column.name}`} onClick={() => select(row)}
                    aria-label={`${cell(row[0], table.columns[0])}, ${column.name}: ${value}`}
                    data-strong={typeof rate === "number" && rate > 0.55 ? "" : undefined}
                    style={typeof rate === "number" ? { backgroundColor: `color-mix(in srgb, var(--plot) ${12 + Math.min(rate, 1) * 70}%, var(--paper))` } : undefined}>
                    {value}
                </button>;
            })}</Fragment>)}
        </div>
    </div>;
}

type ShareKind = "cowork" | "github" | "activation" | "idle";

function Share({ table, row, kind }: { table: DataTable; row: Row; kind: ShareKind }) {
    const value = (name: string) => row[fields(table, name)];
    const active = value("Active people"), both = value("Also active in Cowork"), enabled = value("Enabled people");
    const share = kind === "github" ? value("Acceptance") : kind === "activation" ? value("Activation rate")
        : kind === "idle" ? value("Idle share")
        : typeof active === "number" && active > 0 && typeof both === "number" ? both / active : undefined;
    const copy: Record<ShareKind, [title: string, reading: ReactNode, note: string, missing: string]> = {
        github: ["Code acceptance", `${format(value("Accepted"))} accepted`, "Share of suggested code completions.", "No published acceptance rate."],
        cowork: ["Copilot users also using Cowork", `${format(both)} of ${format(active)} active`,
            "Matched by export identifier, not licence status.", "No publishable overlap. This does not establish non-use."],
        activation: ["Enabled people who are active", `${format(active)} of ${format(enabled)} enabled`,
            "Active means at least one day of Copilot use in the period.", "No publishable activation rate."],
        idle: ["Enabled people with no Copilot use", `${format(value("Idle licences"))} of ${format(enabled)} enabled`,
            "Idle in the selected period. Check before reassigning.", "No publishable idle count for this group."],
    };
    const [title, reading, note, missing] = copy[kind];
    return <div>
        <h2>{title}</h2>
        <small>{cell(row[0], table.columns[0])}</small>
        {typeof share === "number" && share >= 0 && share <= 1 ? <div className="dh-share">
            <div className="dh-ring" style={{ background: `conic-gradient(var(--plot) ${share * 100}%, var(--tint) 0)` }}>
                <strong>{format(share, "percent")}</strong>
            </div>
            <div><b>{reading}</b><p>{note}</p></div>
        </div> : <p>{missing}</p>}
    </div>;
}

/** A chart the Core report also draws, from its own query and spec, recoloured to the dashboard palette. */
export function SpecChart({ source, title, note, empty, height, tone }: {
    source: TableSource & { vegaLiteSpec: VisualizationSpec }; title: string; note: string; empty: string; height?: string; tone?: ChartTone;
}) {
    const { theme, isDark } = useThemeContext();
    const result = useTableQuery(source);
    const spec = tone ? tonedSpec(source.vegaLiteSpec, tone, isDark) : source.vegaLiteSpec;
    return <section>
        <h2>{hasTerm(title) ? <TermLink term={title} /> : title}</h2>
        <small>{note}</small>
        {result.error ? <QueryError message={result.error} onRetry={result.refetch} />
            : !result.table ? <QueryLoading />
            : result.table.rows.length ? <div className="dh-chart" style={height ? { height } : undefined}>
                <VegaVisual chromeless label={title} data={result.table} spec={spec} theme={theme} />
            </div> : <p role="status">{empty}</p>}
    </section>;
}

const heatColumns = ["Copilot", "Agents", "Cowork", "GitHub"] as const;
export type HeatColumn = (typeof heatColumns)[number];
const heatExperiences: Record<HeatColumn, Experience> = { Copilot: "copilot", Agents: "agents", Cowork: "cowork", GitHub: "code" };
const HEAT_ORGS = 12;
const HEAT_WEEKS = 12;

/** Active people per organisation and week for one product: the busiest organisations, latest weeks. */
export function Heatmap({ column }: { column: HeatColumn }) {
    const result = useTableQuery(exportTrendHeatmap);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    if (!result.table) return <QueryLoading />;
    const index = 2 + heatColumns.indexOf(column);
    const rows = result.table.rows.filter(row => typeof row[index] === "number");
    const weeks = [...new Set(rows.map(row => String(row[1]).slice(0, 10)))].sort().slice(-HEAT_WEEKS);
    const cells = new Map<string, Map<string, number>>();
    for (const row of rows) {
        const org = row[0] == null || row[0] === "" ? "Not mapped" : String(row[0]);
        const week = String(row[1]).slice(0, 10);
        if (!weeks.includes(week)) continue;
        cells.set(org, (cells.get(org) ?? new Map()).set(week, row[index] as number));
    }
    const peak = (org: string) => Math.max(...cells.get(org)!.values());
    const orgs = [...cells.keys()].sort((a, b) => peak(b) - peak(a) || a.localeCompare(b)).slice(0, HEAT_ORGS);
    const max = Math.max(1, ...orgs.map(peak));
    const label = (week: string) => prettyDate(week).slice(0, -5);
    return <section>
        <h2>Weekly active people · <ExperienceTag experience={heatExperiences[column]} /></h2>
        <small>Top {Math.min(HEAT_ORGS, orgs.length)} organisations by peak week. Darker means more people. A blank cell is withheld or missing.</small>
        {orgs.length ? <div className="dh-scroll"><table className="dh-heatmap" style={{ minWidth: `${8 + weeks.length * 3.5}rem` }}>
            <thead><tr><th scope="col">Organisation</th>{weeks.map(week => <th key={week} scope="col">{label(week)}</th>)}</tr></thead>
            <tbody>{orgs.map(org => <tr key={org}>
                <th scope="row" title={org}>{org}</th>
                {weeks.map(week => {
                    const value = cells.get(org)!.get(week);
                    return <td key={week} title={`${org}, week of ${label(week)}: ${value == null ? "withheld or missing" : format(value)}`}
                        style={value == null ? undefined : { backgroundColor: `color-mix(in srgb, var(--plot) ${12 + value / max * 70}%, var(--paper))` }}
                        data-strong={value != null && value / max > 0.55 ? "" : undefined}>
                        {value == null ? "—" : format(value)}
                    </td>;
                })}
            </tr>)}</tbody>
        </table></div> : <p role="status">No organisation meets the reporting threshold for this product.</p>}
    </section>;
}

const size = 6;

export function Comparison(props: ComparisonProps) {
    const { id, group, table, onGroup, page } = props;
    const [metric, setMetric] = useState(props.metric && fields(table, props.metric) !== -1 ? props.metric : defaultMetric[id]);
    const [selected, setSelected] = useState<Row>();
    const list = useRef<HTMLDivElement>(null);
    const index = fields(table, metric);
    const column = table.columns[index];
    const calendar = group === "Week";
    const money = metric.includes("USD");
    const enabled = fields(table, "Enabled people");
    const paired = enabled !== -1 && metric === "Active people";
    const rows = [...table.rows].sort((a, b) => calendar ? String(b[0]).localeCompare(String(a[0]))
        : Number(b[index] ?? -Infinity) - Number(a[index] ?? -Infinity));
    const current = selected && rows.includes(selected) ? selected : rows[0];
    const position = rows.indexOf(current);
    const max = rows.reduce((peak, row) => Math.max(peak, Number(row[index] ?? 0), paired ? Number(row[enabled] ?? 0) : 0),
        column.format === FORMAT_PERCENT ? 1 : 0);
    const select = (row: Row) => setSelected(row);
    // Keep the selection in view when it's picked from the companion chart.
    useEffect(() => {
        const box = list.current, item = box?.children[position] as HTMLElement | undefined;
        if (!box || !item) return;
        const top = item.offsetTop, bottom = top + item.offsetHeight;
        if (top < box.scrollTop) box.scrollTop = top;
        else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
    }, [metric, position]);
    const name = (row: Row) => cell(row[0], table.columns[0]);
    const title = `${metric} by ${group.toLowerCase()}`;
    const leader = rows[0];
    const headline = !calendar && rows.length > 1 && typeof leader[index] === "number" && typeof rows[1][index] === "number"
        && leader[index] !== rows[1][index]
        ? `${metric}: ${name(leader)} ranks first at ${cell(leader[index], column)}.` : undefined;
    const ranking = <div className="dh-ranking">
        <div className="dh-line">
            <h2>{calendar ? "Reporting weeks" : `By ${group.toLowerCase()}`}</h2>
            <select aria-label="Compare metric" value={metric} onChange={e => { setMetric(e.target.value); setSelected(undefined); }}>
                {table.columns.slice(1).map(col => <option key={col.name} value={col.name}>{col.displayName ?? col.name}</option>)}
            </select>
        </div>
        <div ref={list} className="dh-ranks" role="group" aria-label={title}>
            {rows.map((row, i) => {
                const value = row[index], peer = row[enabled];
                return <button key={i} aria-pressed={row === current} onClick={() => select(row)}>
                    <span title={name(row)}>{name(row)}</span>
                    <span aria-hidden className={`dh-track${money ? " dh-spend" : ""}${id === "models" ? " dh-dot" : ""}`}>
                        {typeof value === "number" && <i style={{ width: `${max ? value / max * 100 : 0}%` }} />}
                        {paired && typeof peer === "number" && max > 0 && <em style={{ left: `${peer / max * 100}%` }} />}
                    </span>
                    <b>{cell(value, column)}</b>
                </button>;
            })}
        </div>
        <div className="dh-line dh-paging">
            <small>{paired ? "Bars: active · Markers: enabled" : calendar ? "Latest first" : "Highest first"}</small>
            {rows.length > size && <small>Scroll to see all {rows.length}</small>}
        </div>
    </div>;
    const weeks = calendar ? observations(rows, index) : [];
    const weekStart = (row: Row) => Date.parse(String(row[0]).slice(0, 10));
    const companion = calendar ? <div>
        <h2>{title}</h2>
        <Timeline key={metric} points={weeks} title={title} reading={n => cell(n, column)}
            style={money ? "columns" : "area"} numberFormat={column.format} selected={weekStart(current)}
            onDate={time => { const week = rows.find(row => weekStart(row) === time); if (week) select(week); }} />
    </div> : id === "cowork" ? <TaskMap table={table} rows={rows} select={select} />
        : id === "fit" ? <TaskMap table={table} rows={rows} select={select} title="Fit verdict, judged sessions only" />
        : id === "readiness" || id === "github" || id === "licences"
            ? <Share table={table} row={current} kind={id === "licences" ? page === "idle-licenses" ? "idle" : "activation" : id === "github" ? "github" : "cowork"} />
        : id === "models" || id === "agents" || id === "sessions" || id === "costValue" || id === "leaders" || (id === "cases" && page !== "value")
            ? <Scatter {...props} select={select} />
            : <History {...props} />;
    const historyFirst = calendar || id === "cost" || page === "value";
    const label = current[0];
    return <>
        <Headlined text={headline}>
            <div className="dh-compare">{historyFirst ? <>{companion}{ranking}</> : <>{ranking}{companion}</>}</div>
        </Headlined>
        <div className="dh-focus" role="region" aria-label="Selected breakdown" aria-live="polite">
            <b>{name(current)}</b>
            <dl>{table.columns.slice(1).map((col, i) => <div key={col.name}>
                <dt>{col.displayName ?? col.name}</dt><dd>{cell(current[i + 1], col)}</dd>
            </div>)}</dl>
            {onGroup && typeof label === "string" && label && <button onClick={() => onGroup(label)}>Filter to group <ArrowRight size={15} /></button>}
        </div>
    </>;
}
