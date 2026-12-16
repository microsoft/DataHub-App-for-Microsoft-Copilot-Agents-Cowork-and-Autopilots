// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { Fragment, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { DataTable, InteractionEvent } from "@microsoft/fabric-visuals-core";
import { VegaVisual } from "@/components/vega-visual";
import { Headlined } from "@/components/headlined";
import { QueryError, QueryLoading } from "@/components/query-states";
import { useThemeContext } from "@/hooks/theme.context";
import { useTableQuery } from "@/hooks/use-table-query";
import { A365_DASHBOARD } from "@/lib/filter-profiles";
import { a365DailyCost, dashboardScatter, dashboardTrend, exploreQuery, observations,
    type Analysis, type Dimension, type Observation } from "@/queries/a365";
import { FORMAT_PERCENT } from "@/queries/shared";
import { cell, format, prettyDate } from "./dashboard-format";

type Row = DataTable["rows"][number];
const defaultMetric: Record<Analysis, string> = {
    copilot: "Active people", agents: "Sessions", cases: "Attributed sessions", cowork: "Completed tasks",
    cost: "Cost USD", sessions: "Costed sessions", github: "Acceptance", models: "USD per session", readiness: "Active people",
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
    const model = id === "models", sessions = id === "sessions";
    const title = model ? "Volume and unit cost" : sessions ? "Session volume and cost"
        : id === "cases" ? "Reach and attribution" : "Reach and frequency";
    const x = fields(table, model ? "Billed sessions" : sessions ? "Costed sessions" : "People");
    const y = fields(table, model ? "USD per session" : sessions ? "Cost USD" : id === "cases" ? "Attributed sessions" : "Per person");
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

function TaskMap({ table, rows, select }: { table: DataTable; rows: Row[]; select: (row: Row) => void }) {
    const rates = table.columns.filter(col => col.format === FORMAT_PERCENT);
    return <div>
        <h2>How are tasks completed?</h2>
        <small>Darker cells show a higher rate.</small>
        <div className="dh-heat">
            <span />
            {rates.map(column => <small key={column.name}>{column.name}</small>)}
            {rows.map((row, i) => <Fragment key={i}>
                <small title={cell(row[0], table.columns[0])}>{cell(row[0], table.columns[0])}</small>
                {rates.map(column => {
                const rate = row[table.columns.indexOf(column)];
                const value = cell(rate, column);
                return <button key={`${row[0]}-${column.name}`} onClick={() => select(row)}
                    aria-label={`${cell(row[0], table.columns[0])}, ${column.name}: ${value}`}
                    style={typeof rate === "number" ? { backgroundColor: `color-mix(in srgb, var(--plot) ${Math.min(rate, 1) * 36}%, var(--paper))` } : undefined}>
                    {value}
                </button>;
            })}</Fragment>)}
        </div>
    </div>;
}

function Share({ table, row, github }: { table: DataTable; row: Row; github: boolean }) {
    const active = row[fields(table, "Active people")], both = row[fields(table, "Also active in Cowork")];
    const share = github ? row[fields(table, "Acceptance")]
        : typeof active === "number" && active > 0 && typeof both === "number" ? both / active : undefined;
    const title = github ? "Code acceptance" : "Copilot users also using Cowork";
    return <div>
        <h2>{title}</h2>
        <small>{cell(row[0], table.columns[0])}</small>
        {typeof share === "number" && share >= 0 && share <= 1 ? <div className="dh-share">
            <div className="dh-ring" style={{ background: `conic-gradient(var(--plot) ${share * 100}%, var(--tint) 0)` }}>
                <strong>{format(share, "percent")}</strong>
            </div>
            <div>{github ? <><b>{format(row[fields(table, "Accepted")])} accepted</b><p>Share of suggested code completions.</p></>
                : <><b>{format(both)} of {format(active)} active</b><p>Matched by export identifier, not licence status.</p></>}</div>
        </div> : <p>{github ? "No published acceptance rate." : "No publishable overlap. This does not establish non-use."}</p>}
    </div>;
}

const size = 6;

export function Comparison(props: ComparisonProps) {
    const { id, group, table, onGroup, page } = props;
    const [metric, setMetric] = useState(defaultMetric[id]);
    const [offset, setOffset] = useState(0);
    const [selected, setSelected] = useState<Row>();
    const index = fields(table, metric);
    const column = table.columns[index];
    const calendar = group === "Week";
    const money = metric.includes("USD");
    const paired = id === "readiness" && metric === "Active people";
    const enabled = fields(table, "Enabled people");
    const rows = [...table.rows].sort((a, b) => calendar ? String(b[0]).localeCompare(String(a[0]))
        : Number(b[index] ?? -Infinity) - Number(a[index] ?? -Infinity));
    const visible = rows.slice(offset, offset + size);
    const current = selected && rows.includes(selected) ? selected : visible[0];
    const max = rows.reduce((peak, row) => Math.max(peak, Number(row[index] ?? 0), paired ? Number(row[enabled] ?? 0) : 0),
        column.format === FORMAT_PERCENT ? 1 : 0);
    const select = (row: Row) => {
        setOffset(Math.floor(rows.indexOf(row) / size) * size);
        setSelected(row);
    };
    const move = (next: number) => { setOffset(next); setSelected(undefined); };
    const name = (row: Row) => cell(row[0], table.columns[0]);
    const title = `${metric} by ${group.toLowerCase()}`;
    const leader = rows[0];
    const headline = !calendar && rows.length > 1 && typeof leader[index] === "number" && typeof rows[1][index] === "number"
        && leader[index] !== rows[1][index]
        ? `${metric}: ${name(leader)} ranks first at ${cell(leader[index], column)}.` : undefined;
    const ranking = <div className="dh-ranking">
        <div className="dh-line">
            <h2>{calendar ? "Reporting weeks" : `By ${group.toLowerCase()}`}</h2>
            <select aria-label="Compare metric" value={metric} onChange={e => { setMetric(e.target.value); move(0); }}>
                {table.columns.slice(1).map(col => <option key={col.name} value={col.name}>{col.displayName ?? col.name}</option>)}
            </select>
        </div>
        <div className="dh-ranks" role="group" aria-label={title}>
            {visible.map((row, i) => {
                const value = row[index], peer = row[enabled];
                return <button key={offset + i} aria-pressed={row === current} onClick={() => select(row)}>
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
            {rows.length > size && <>
                <small>{offset + 1}–{offset + visible.length} of {rows.length}</small>
                <button aria-label="Previous results" disabled={!offset} onClick={() => move(offset - size)}><ChevronLeft size={16} /></button>
                <button aria-label="Next results" disabled={offset + size >= rows.length} onClick={() => move(offset + size)}><ChevronRight size={16} /></button>
            </>}
        </div>
    </div>;
    const weeks = calendar ? observations(rows, index) : [];
    const weekStart = (row: Row) => Date.parse(String(row[0]).slice(0, 10));
    const companion = calendar ? <div>
        <h2>{title}</h2>
        <Timeline key={metric} points={weeks} title={title} reading={n => cell(n, column)}
            style={money ? "columns" : "area"} numberFormat={column.format} selected={weekStart(current)}
            onDate={time => { const week = rows.find(row => weekStart(row) === time); if (week) select(week); }} />
    </div> : id === "cowork" ? <TaskMap table={table} rows={visible} select={select} />
        : id === "readiness" || id === "github" ? <Share table={table} row={current} github={id === "github"} />
        : id === "models" || id === "agents" || id === "sessions" || (id === "cases" && page !== "value")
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
