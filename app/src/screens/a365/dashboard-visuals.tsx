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
import { a365Concentration, a365DailyCost, CORNERS, dashboardScatter, dashboardTrend, exploreQuery, exportTrendHeatmap, isCatchAll, observations, tonedSpec,
    type Analysis, type ChartTone, type Corner, type Dimension, type Observation } from "@/queries/a365";
import { FORMAT_PERCENT } from "@/queries/shared";
import { useChartPlot } from "@/hooks/use-chart-plot";
import { useCardColor, useHueColors } from "@/hooks/use-palette-theme";
import { EXPANSION_TIER_FALLBACKS, EXPANSION_TIER_VARS } from "@/lib/expansion-map";
import { experienceHues, experiences, type Experience } from "./dashboard-experience";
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
    copilot: "Active people", agents: "Sessions", autopilot: "Sessions", cases: "Attributed sessions", cowork: "Completed tasks",
    cost: "Cost USD", sessions: "Costed sessions", github: "Acceptance", models: "USD per session", readiness: "Active people",
    licences: "Active people", costValue: "Cost USD", leaders: "Active people", fit: "Judged sessions",
};
const fields = (table: DataTable, key: string) => table.columns.findIndex(column => column.name === key);

/** The experience each analysis reports on, which colours its bars, rings, heat cells and trend. Cost and mixed analyses keep the default. */
const analysisExperience: Partial<Record<Analysis, Experience>> = {
    copilot: "copilot", licences: "copilot", leaders: "copilot", agents: "agents", fit: "agents",
    autopilot: "autopilot", cowork: "cowork", readiness: "cowork", github: "code",
};

/** A heat cell's share, 0 to 1: dashboard.css turns it into a tint of the experience colour. */
const heat = (share: number) => ({ "--heat": Math.round(Math.min(Math.max(share, 0), 1) * 1000) / 1000 }) as CSSProperties;

function selectedValue(events: InteractionEvent[], name: string) {
    const event = events.at(-1);
    if (event?.action !== "select") return;
    const predicate = event.selections[0]?.predicates.find(item => item.name === name);
    if (predicate?.type === "set") return predicate.values[0];
}

interface TimelineProps {
    points: Observation[];
    title: string;
    /** What the big reading counts, read before the date: "people, week of". */
    unit?: string;
    style?: "area" | "columns" | "spend";
    reading?: (value: number) => string;
    numberFormat?: string;
    onDate?: (time: number) => void;
    selected?: number;
    compare?: boolean;
    /** Colours the line or columns; money is always teal. */
    experience?: Experience;
}

export function Timeline({ points, title, unit, style = "area", reading = format, numberFormat, onDate, selected, compare, experience }: TimelineProps) {
    const { theme, isDark } = useThemeContext();
    const [pinned, setPinned] = useState<number>();
    if (!points.length) return <p role="status">No dates meet the reporting threshold for this measure.</p>;
    const hue = experience && experienceHues[experience][isDark ? 1 : 0];
    const { data, spec } = dashboardTrend(points, title, reading, isDark, style, numberFormat, hue);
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
            {unit && <span className="dh-unit">{unit}</span>}
            <select aria-label={`Inspect ${title} by date`} value={active} onChange={e => pick(points[Number(e.target.value)].time)}>
                {!observation && selected !== undefined && <option value={-1} disabled>
                    {Number.isFinite(selected) ? prettyDate(new Date(selected).toISOString()) : "Not mapped"} (unavailable)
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
    /** Filters to the group and lists its people. */
    onPeople?: (org: string) => void;
    /** The metric to rank by first, when the table has it. */
    metric?: string;
}

const dailyCost = { ...a365DailyCost(), filters: A365_DASHBOARD };

/** Lower-cases a label's first letter for mid-sentence use, leaving acronyms such as "AI credits" alone. */
const midSentence = (label: string) => /^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
const plural = (label: string) => /[^aeiou]y$/.test(label) ? `${label.slice(0, -1)}ies` : `${label}s`;

function History({ id, threshold, page }: ComparisonProps) {
    const daily = id === "cost";
    const value = page === "value";
    const field = daily ? "Cost" : value ? "Assisted hours" : page === "adoption" ? "Chat prompts" : "Actions";
    const measure = daily ? "credit cost" : value ? "Copilot assisted hours" : page === "adoption" ? "Copilot Chat prompts" : "Copilot actions";
    const title = daily ? "Daily credit cost" : `Weekly ${measure}`;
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
        <small>{daily ? "USD on each reported day. Missing days aren’t zero." : "Weekly totals across the selected groups and dates. Weeks start Monday."}</small>
        <Timeline title={title} unit={daily ? "credit cost on" : `${measure}, week of`} points={points} experience={daily ? undefined : "copilot"}
            style={daily ? "spend" : value ? "area" : "columns"} reading={n => cell(n, table.columns[index])} />
    </div>;
}

interface QuadrantSetup {
    axes: [x: string, y: string];
    size?: string;
    /** Each quarter's name: top right, bottom right, top left, bottom left. */
    corners: [string, string, string, string];
    focus?: Corner;
}

const quadrantSetups: Partial<Record<Analysis, QuadrantSetup>> = {
    models: { axes: ["Billed sessions", "USD per session"], size: "People",
        corners: ["Review first", "Efficient at scale", "Check need", "Low use"] },
    sessions: { axes: ["Costed sessions", "Cost USD"], size: "People",
        corners: ["Biggest spend", "Efficient volume", "Costly per session", "Low use"] },
    cases: { axes: ["People", "Attributed sessions"], corners: ["Proven, scale it", "Deepen use", "Spread it", "Emerging"] },
    costValue: { axes: ["Assisted hours", "Cost USD"], size: "People", focus: "BR",
        corners: ["High cost, high value", "Best value", "Cost ahead of value", "Low use"] },
    leaders: { axes: ["Active people", "Actions per person"], size: "Agent users",
        corners: ["Leaders", "Deepen use", "Champions", "Build habits"] },
};
const defaultSetup: QuadrantSetup = { axes: ["People", "Per person"], size: "Sessions", corners: ["Scale it", "Deepen use", "Promote", "Experiments"] };
/** The key mirrors the plot: top left, top right, bottom left, bottom right. */
const KEY_ORDER: readonly Corner[] = ["TL", "TR", "BL", "BR"];

function Scatter({ table, id, select, current }: ComparisonProps & { select: (row: Row) => void; current?: Row }) {
    const { theme, isDark } = useThemeContext();
    const colors = useHueColors(EXPANSION_TIER_VARS) ?? EXPANSION_TIER_FALLBACKS;
    const halo = useCardColor();
    const [chartRef, plot] = useChartPlot<HTMLDivElement>();
    const setup = quadrantSetups[id] ?? defaultSetup;
    const [across, up] = setup.axes;
    const x = fields(table, across), y = fields(table, up);
    const sizeAt = setup.size ? fields(table, setup.size) : -1;
    const shown = (index: number) => table.columns[index]?.displayName ?? table.columns[index]?.name ?? "";
    const title = `${shown(y)} against ${midSentence(shown(x))}`;
    const { data, spec, quadrants, omitted } = dashboardScatter(table, x, y, isDark, {
        corners: setup.corners, colors, focus: setup.focus, halo, plot,
        size: sizeAt === -1 ? undefined : sizeAt, selected: current?.[0] ?? undefined,
    });
    const group = table.columns[0].displayName?.toLowerCase() ?? "group";
    const sized = quadrants && sizeAt !== -1 ? `, sized by ${midSentence(shown(sizeAt))}` : "";
    return <div className="dh-scatter">
        <h2>{title}</h2>
        <small>One dot per {group}{sized}.{quadrants ? " Dashed lines are the medians." : ""}
            {omitted.length ? ` ${omitted.join(" and ")} ${omitted.length > 1 ? "are" : "is"} left off.` : ""} Select a dot to inspect it.</small>
        {data.rows.length ? <div className="dh-chart" ref={chartRef}>
            <VegaVisual chromeless label={title} data={data} spec={spec} theme={theme} onInteraction={events => {
                const label = selectedValue(events, "Label");
                const matches = table.rows.filter(row => (row[0] ?? "Not mapped") === label);
                if (matches.length === 1) select(matches[0]);
            }} />
        </div> : <p>No published pairs for this comparison.</p>}
        {quadrants && <ul className="dh-quads" aria-label={`How the ${plural(group)} split at the medians`}>
            {KEY_ORDER.map(corner => {
                const at = CORNERS.indexOf(corner);
                return <li key={corner} style={{ "--quad": colors[at] } as CSSProperties} data-focus={corner === (setup.focus ?? "TR") ? "" : undefined}>
                    <i aria-hidden />{setup.corners[at]}<b>{quadrants.counts[at]}</b>
                </li>;
            })}
        </ul>}
    </div>;
}

function TaskMap({ table, rows, select, title, note }: {
    table: DataTable; rows: Row[]; select: (row: Row) => void; title: string; note: string;
}) {
    const rates = table.columns.filter(col => col.format === FORMAT_PERCENT);
    const label = (column: DataTable["columns"][number]) => column.displayName ?? column.name;
    return <div>
        <h2>{title}</h2>
        <small>{note}</small>
        <div className="dh-heat" style={{ "--heat-cols": rates.length } as CSSProperties}>
            <span />
            {rates.map(column => <small key={column.name} data-head title={label(column)}>{label(column)}</small>)}
            {rows.map((row, i) => <Fragment key={i}>
                <small title={cell(row[0], table.columns[0])}>{cell(row[0], table.columns[0])}</small>
                {rates.map(column => {
                const rate = row[table.columns.indexOf(column)];
                const value = cell(rate, column);
                return <button key={`${row[0]}-${column.name}`} onClick={() => select(row)}
                    aria-label={`${cell(row[0], table.columns[0])}, ${label(column)}: ${value}`}
                    data-strong={typeof rate === "number" && rate > 0.55 ? "" : undefined}
                    style={typeof rate === "number" ? heat(rate) : undefined}>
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
            <div className="dh-ring" style={{ "--share": `${share * 100}%` } as CSSProperties}>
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
    return <section className="dh-spec">
        <h2>{hasTerm(title) ? <TermLink term={title} /> : title}</h2>
        <small>{note}</small>
        {result.error ? <QueryError message={result.error} onRetry={result.refetch} />
            : !result.table ? <QueryLoading />
            : result.table.rows.length ? <div className="dh-chart" style={height ? { height } : undefined}>
                <VegaVisual chromeless label={title} data={result.table} spec={spec} theme={theme} />
            </div> : <p role="status">{empty}</p>}
    </section>;
}

const heatColumns = ["Copilot", "Agents", "Cowork", "GitHub", "Autopilot"] as const;
export type HeatColumn = (typeof heatColumns)[number];
const heatExperiences: Record<HeatColumn, Experience> = { Copilot: "copilot", Agents: "agents", Cowork: "cowork", GitHub: "code", Autopilot: "autopilot" };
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
    return <section data-experience={heatExperiences[column]}>
        <h2>Weekly active people in <ExperienceTag experience={heatExperiences[column]} /></h2>
        <small>Top {Math.min(HEAT_ORGS, orgs.length)} organisations by peak week. Darker means more people. A blank cell is withheld or missing.</small>
        {orgs.length ? <div className="dh-scroll"><table className="dh-heatmap" style={{ minWidth: `${8 + weeks.length * 3.5}rem` }}>
            <thead><tr><th scope="col">Organisation</th>{weeks.map(week => <th key={week} scope="col">{label(week)}</th>)}</tr></thead>
            <tbody>{orgs.map(org => <tr key={org}>
                <th scope="row" title={org}>{org}</th>
                {weeks.map(week => {
                    const value = cells.get(org)!.get(week);
                    return <td key={week} title={`${org}, week of ${label(week)}: ${value == null ? "withheld or missing" : format(value)}`}
                        style={value == null ? undefined : heat(value / max)}>
                        {value == null ? "—" : format(value)}
                    </td>;
                })}
            </tr>)}</tbody>
        </table></div> : <p role="status">No organisation meets the reporting threshold for this product.</p>}
    </section>;
}

const concentrationSource = { ...a365Concentration(), filters: A365_DASHBOARD };
const concentrationRows: { label: ReactNode; name: string; experience?: Experience }[] = [
    { label: "Credit cost, all experiences", name: "credit cost" },
    { label: <>Actions in <ExperienceTag experience="copilot" /></>, name: "Copilot Chat actions", experience: "copilot" },
    { label: <>Sessions with <ExperienceTag experience="agents" /></>, name: "agent sessions", experience: "agents" },
    { label: <>Tasks in <ExperienceTag experience="cowork" /></>, name: "Cowork tasks", experience: "cowork" },
];

/** How much of each total the heaviest people account for: one row per measure, ranked separately. */
export function Concentration() {
    const result = useTableQuery(concentrationSource);
    const tops = (result.table?.rows ?? []).filter(row => typeof row[0] === "number");
    const filled = tops.some(row => row.slice(1).some(value => typeof value === "number"));
    return <section>
        <h2><TermLink term="Concentration" /></h2>
        <small>Share of each total from its heaviest 10%, 25% and 50% of people, ranked separately per measure.
            An even spread reads 10%, 25% and 50%; higher means fewer people drive it.</small>
        {result.error ? <QueryError message={result.error} onRetry={result.refetch} />
            : !result.table ? <QueryLoading />
            : filled ? <div className="dh-scroll"><table className="dh-heatmap dh-concentration" aria-label="Concentration">
                <thead><tr><th scope="col">Measure</th>{tops.map(row => <th key={String(row[0])} scope="col">Top {String(row[0])}%</th>)}</tr></thead>
                <tbody>{concentrationRows.map(({ label, name, experience }, index) => <tr key={name} data-experience={experience}>
                    <th scope="row">{label}</th>
                    {tops.map(row => {
                        const share = row[index + 1];
                        const value = typeof share === "number" ? share : undefined;
                        return <td key={String(row[0])} title={`Top ${String(row[0])}% of people: ${value == null ? "no data" : format(value, "percent")} of ${name}`}
                            style={value == null ? undefined : heat(value)}>
                            {format(value, "percent")}
                        </td>;
                    })}
                </tr>)}</tbody>
            </table></div> : <p role="status">No concentration for this selection.</p>}
    </section>;
}

/** A ranked list shows this many rows in full. A longer one scrolls, with a row cut off to show there is more. */
const FULL_ROWS = 10, PEEK_ROWS = 8.5;

export function Comparison(props: ComparisonProps) {
    const { id, group, table, onGroup, onPeople, page } = props;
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
    // The list grows to fill its card, so whether it scrolls depends on the card, not just the count.
    const [measured, setMeasured] = useState<{ count: number; scrolls: boolean }>();
    const overflow = measured?.count === rows.length ? measured.scrolls : rows.length > FULL_ROWS;
    useEffect(() => {
        const box = list.current, count = rows.length;
        if (!box || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => {
            if (box.clientHeight > 0) setMeasured({ count, scrolls: box.scrollHeight > box.clientHeight + 1 });
        });
        observer.observe(box);
        return () => observer.disconnect();
    }, [rows.length]);
    const name = (row: Row) => cell(row[0], table.columns[0]);
    const display = column.displayName ?? metric;
    const title = `${display} by ${group.toLowerCase()}`;
    const [leader, next] = rows.filter(row => !isCatchAll(row[0]));
    const place = isCatchAll(rows[0][0]) ? `leads the named ${plural(midSentence(group))}` : "ranks first";
    const headline = !calendar && next && typeof leader[index] === "number" && typeof next[index] === "number"
        && leader[index] !== next[index]
        ? `${display}: ${name(leader)} ${place} at ${cell(leader[index], column)}.` : undefined;
    const ranking = <div className="dh-ranking">
        <div className="dh-line">
            <h2>{calendar ? "Weeks, showing" : `${plural(group)} ranked by`}</h2>
            <select aria-label="Compare metric" value={metric} onChange={e => { setMetric(e.target.value); setSelected(undefined); }}>
                {table.columns.slice(1).map(col => <option key={col.name} value={col.name}>{col.displayName ?? col.name}</option>)}
            </select>
        </div>
        <div ref={list} className="dh-ranks" role="group" aria-label={title} style={{ "--rank-rows": rows.length > FULL_ROWS ? PEEK_ROWS : rows.length } as CSSProperties}>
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
            <small>{paired ? "Bars show active people. Markers show enabled people." : calendar ? "Latest first" : "Highest first"}</small>
            {overflow && <small>Scroll to see all {rows.length}</small>}
        </div>
    </div>;
    const weeks = calendar ? observations(rows, index) : [];
    const weekStart = (row: Row) => Date.parse(String(row[0]).slice(0, 10));
    const companion = calendar ? <div>
        <h2>{title}</h2>
        <Timeline key={metric} points={weeks} title={title} unit={`${midSentence(display)}, week of`} reading={n => cell(n, column)}
            experience={analysisExperience[id]}
            style={money ? "columns" : "area"} numberFormat={column.format} selected={weekStart(current)}
            onDate={time => { const week = rows.find(row => weekStart(row) === time); if (week) select(week); }} />
    </div> : id === "cowork" ? <TaskMap table={table} rows={rows} select={select} title={`Cowork task mix by ${group.toLowerCase()}`}
            note={`Share of completed Cowork tasks in each ${group.toLowerCase()}. Darker means a higher share.`} />
        : id === "fit" ? <TaskMap table={table} rows={rows} select={select} title={`Fit verdict by ${group.toLowerCase()}`}
            note={`Share of judged sessions in each ${group.toLowerCase()}. Darker means a higher share.`} />
        : id === "readiness" || id === "github" || id === "licences"
            ? <Share table={table} row={current} kind={id === "licences" ? page === "idle-licenses" ? "idle" : "activation" : id === "github" ? "github" : "cowork"} />
        : id === "models" || id === "agents" || id === "autopilot" || id === "sessions" || id === "costValue" || id === "leaders"
            || (id === "cases" && page !== "value")
            ? <Scatter {...props} select={select} current={current} />
            : <History {...props} />;
    const historyFirst = calendar || id === "cost" || page === "value";
    const label = current[0];
    return <>
        <Headlined text={headline}>
            <div className="dh-compare" data-experience={analysisExperience[id]}>{historyFirst ? <>{companion}{ranking}</> : <>{ranking}{companion}</>}</div>
        </Headlined>
        <div className="dh-focus" role="region" aria-label="Selected breakdown" aria-live="polite">
            <b>{name(current)}</b>
            <dl>{table.columns.slice(1).map((col, i) => <div key={col.name}>
                <dt>{col.displayName ?? col.name}</dt><dd>{cell(current[i + 1], col)}</dd>
            </div>)}</dl>
            {(onGroup || onPeople) && typeof label === "string" && label && <div className="dh-actions">
                {onGroup && <button onClick={() => onGroup(label)}>Filter to group <ArrowRight size={15} /></button>}
                {onPeople && <button onClick={() => onPeople(label)}>See people <ArrowRight size={15} /></button>}
            </div>}
        </div>
    </>;
}
