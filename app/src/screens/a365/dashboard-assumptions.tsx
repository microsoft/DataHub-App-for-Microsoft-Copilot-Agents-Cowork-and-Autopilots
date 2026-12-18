// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { createContext, useContext, useId, useMemo, useState, type ReactNode } from "react";
import { Download, RotateCcw } from "lucide-react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { QueryError, QueryLoading } from "@/components/query-states";
import { useFilterContext } from "@/hooks/filter.context";
import { useSummaryQuery, useTableQuery, type TableResult, type TableSource } from "@/hooks/use-table-query";
import { formatKpi } from "@/lib/format-kpi";
import { readNumber, type SummaryRow } from "@/lib/summary-row";
import { downloadTableCsv } from "@/lib/table-csv";
import { exportCopilotFeatureValue, exportCoworkValue, exportSummary, exportUseCaseValue } from "@/queries/a365";
import { MINUTES_MAX } from "@/queries/assumptions/task-times";
import { format } from "./dashboard-format";
import { TermLink } from "./dashboard-glossary";
import { dashboardLink } from "./dashboard-links";
import { Metric } from "./dashboard-visuals";

// Agents and Cowork use Agent 365's own minutes, completion and AI share per use case (core/valuelens_core/a365.py);
// Copilot uses researched minutes per feature action. Every minute value can be overridden for this session.
export const A365_METHOD = "https://learn.microsoft.com/microsoft-agent-365/business-analytics/reference/ai-value";
export const COPILOT_METHOD = "https://www.microsoft.com/en-us/worklab/how-we-measure-the-value-of-ai-at-work";

export type MinuteBand = "low" | "typical" | "high";
const BANDS: readonly [MinuteBand, string][] = [["low", "Low"], ["typical", "Typical"], ["high", "High"]];
const COLUMN: Record<MinuteBand, string> = { low: "Low", typical: "Typical", high: "High" };

/** Minutes typed into an input, or undefined unless 0–480. */
export function parseMinutes(text: string) {
    const trimmed = text.trim();
    const value = trimmed ? Number(trimmed) : NaN;
    return Number.isFinite(value) && value >= 0 && value <= MINUTES_MAX ? value : undefined;
}

/** The rate typed in, or the model's when nothing has been typed. */
export function effectiveRate(text: string | undefined, model?: number) {
    if (text === undefined) return model && model > 0 ? model : undefined;
    const value = text.trim() ? Number(text) : NaN;
    return Number.isFinite(value) && value > 0 ? value : undefined;
}

export type RateSource = "typed" | "model" | "a365" | "none";
const RATE_LABEL: Record<RateSource, string> = { typed: "Your rate", model: "Set in the model", a365: "Agent 365’s wage", none: "Not set" };

/** The hourly rate in effect: typed, else the model's, else Agent 365's wage for the use cases. */
export function hourlyRate(text: string | undefined, row?: SummaryRow): { rate?: number; source: RateSource } {
    if (text !== undefined) return { rate: effectiveRate(text), source: "typed" };
    const model = readNumber(row, "[Rate]");
    if (model && model > 0) return { rate: model, source: "model" };
    const a365 = readNumber(row, "[A365 rate]");
    return a365 && a365 > 0 ? { rate: a365, source: "a365" } : { source: "none" };
}

/** What the hourly rate input shows: the typed text, else the rate in effect. */
export const rateInput = (text: string | undefined, rate?: number) => text ?? (rate ? String(Math.round(rate * 100) / 100) : "");

interface ValueSettings {
    /** Minutes typed per use case, by Agent 365 use case ID. Agents and Cowork share them. */
    overrides: Readonly<Record<string, string>>;
    setOverride: (id: string, text: string) => void;
    /** Minutes typed per Copilot feature, by feature name. */
    features: Readonly<Record<string, string>>;
    setFeature: (name: string, text: string) => void;
    /** The researched Copilot minute band in effect where no minutes are typed. */
    band: MinuteBand;
    setBand: (band: MinuteBand) => void;
    /** Undefined until a rate is typed; the model's rate, or Agent 365's wage, applies until then. */
    rate: string | undefined;
    setRate: (text: string) => void;
    reset: () => void;
    changed: boolean;
}

const noop = () => {};
const Settings = createContext<ValueSettings>({
    overrides: {}, setOverride: noop, features: {}, setFeature: noop, band: "typical", setBand: noop,
    rate: undefined, setRate: noop, reset: noop, changed: false,
});

const setKey = (key: string, text: string) => (current: Record<string, string>) => {
    const rest = { ...current };
    delete rest[key];
    return text ? { ...rest, [key]: text } : rest;
};

/** What-if settings for the value pages. They live in this session only. */
export function ValueSettingsProvider({ children }: { children: ReactNode }) {
    const [overrides, setOverrides] = useState<Record<string, string>>({});
    const [features, setFeatures] = useState<Record<string, string>>({});
    const [band, setBand] = useState<MinuteBand>("typical");
    const [rate, setRate] = useState<string>();
    const value = useMemo<ValueSettings>(() => ({
        overrides, features, band, setBand, rate, setRate,
        setOverride: (id, text) => setOverrides(setKey(id, text)),
        setFeature: (name, text) => setFeatures(setKey(name, text)),
        reset: () => { setOverrides({}); setFeatures({}); setBand("typical"); setRate(undefined); },
        changed: Object.keys(overrides).length > 0 || Object.keys(features).length > 0 || band !== "typical" || rate !== undefined,
    }), [overrides, features, band, rate]);
    return <Settings.Provider value={value}>{children}</Settings.Provider>;
}

export const useValueSettings = () => useContext(Settings);

type Row = DataTable["rows"][number];
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const text = (value: unknown) => value == null ? "" : String(value);
const bad = (typed: string) => typed.trim() !== "" && parseMinutes(typed) === undefined;
function reader(table: DataTable) {
    const index = new Map(table.columns.map((column, i) => [column.name, i]));
    return (row: Row, name: string): unknown => row[index.get(name) ?? -1];
}
function sum(values: readonly (number | undefined)[]) {
    return values.some(value => value != null) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : undefined;
}

export interface AgentRow {
    id: string; name: string; domain: string; category: string; people?: number; sessions: number;
    /** Agent 365's minutes, measured completion and AI share. */
    minutes?: number; completion?: number; share?: number;
    rest: boolean; typed: string; invalid: boolean; hours?: number;
}

function agentRows(table: DataTable, overrides: Readonly<Record<string, string>>): AgentRow[] {
    const get = reader(table);
    const rows: AgentRow[] = [];
    for (const row of table.rows) {
        const rest = get(row, "Kind") === "rest";
        const sessions = number(get(row, "Sessions"));
        if (sessions == null || (rest && !sessions)) continue;
        const id = text(get(row, "Id"));
        const typed = rest ? "" : overrides[id] ?? "";
        const own = parseMinutes(typed);
        const completion = number(get(row, "Completion")), share = number(get(row, "AI share"));
        const hours = !typed.trim() ? number(get(row, "Hours"))
            : own == null || completion == null || share == null ? undefined : sessions * completion * share * own / 60;
        rows.push({
            id, name: text(get(row, "Use case")), domain: text(get(row, "Domain")), category: text(get(row, "Category")),
            people: number(get(row, "People")), sessions, minutes: number(get(row, "Minutes")), completion, share,
            rest, typed, invalid: bad(typed), hours,
        });
    }
    return rows;
}

export interface CoworkRow {
    id: string; name: string; domain: string; tasks: number; minutes?: number; share?: number;
    rest: boolean; typed: string; invalid: boolean; perTask?: number;
}

function coworkRows(table: DataTable, overrides: Readonly<Record<string, string>>): CoworkRow[] {
    const get = reader(table);
    const rows: CoworkRow[] = [];
    for (const row of table.rows) {
        const rest = get(row, "Kind") === "rest";
        const tasks = number(get(row, "Tasks"));
        if (!tasks) continue;
        const id = text(get(row, "Id"));
        const typed = rest ? "" : overrides[id] ?? "";
        const own = parseMinutes(typed), share = number(get(row, "AI share"));
        const perTask = !typed.trim() ? number(get(row, "Hours per task")) : own == null || share == null ? undefined : share * own / 60;
        rows.push({
            id, name: text(get(row, "Use case")), domain: text(get(row, "Domain")), tasks, minutes: number(get(row, "Minutes")),
            share, rest, typed, invalid: bad(typed), perTask,
        });
    }
    return rows;
}

/** Hours per Cowork task, weighted by Agent 365's tasks per use case. */
function coworkRate(rows: readonly CoworkRow[]) {
    const rated = rows.filter(row => row.perTask != null);
    const tasks = rated.reduce((total, row) => total + row.tasks, 0);
    return tasks ? rated.reduce((total, row) => total + row.tasks * row.perTask!, 0) / tasks : undefined;
}

export interface FeatureRow {
    name: string; app: string; band: string; people?: number; actions: number; meeting?: number;
    /** Researched minutes per action in the band in effect. */
    bandMinutes: number;
    rest: boolean; meetingOnly: boolean; typed: string; invalid: boolean; minutes?: number; hours?: number;
}

function featureRows(table: DataTable, features: Readonly<Record<string, string>>, band: MinuteBand): FeatureRow[] {
    const get = reader(table);
    const rows: FeatureRow[] = [];
    for (const row of table.rows) {
        const rest = get(row, "Kind") === "rest";
        const actions = number(get(row, "Actions")) ?? 0, meeting = number(get(row, "Meeting hours"));
        if (rest && !actions && !meeting) continue;
        const name = text(get(row, "Feature")), kind = text(get(row, "Band"));
        const meetingOnly = kind === "Meeting hours";
        const bandMinutes = number(get(row, COLUMN[band])) ?? 0;
        const typed = rest || meetingOnly ? "" : features[name] ?? "";
        const minutes = meetingOnly ? 0 : typed.trim() ? parseMinutes(typed) : bandMinutes;
        rows.push({
            name, app: text(get(row, "App")), band: kind, people: number(get(row, "People")), actions, meeting, bandMinutes,
            rest, meetingOnly, typed, invalid: bad(typed), minutes,
            hours: minutes == null ? undefined : actions * minutes / 60 + (meeting ?? 0),
        });
    }
    return rows;
}

const idle = (source: TableSource): TableSource => ({ ...source, query: "" });
const IDLE_CASES = idle(exportUseCaseValue), IDLE_COWORK = idle(exportCoworkValue), IDLE_FEATURES = idle(exportCopilotFeatureValue);
const pendingTable = (result: TableResult) => !result.table && !result.error;
type ValueTableId = "cases" | "cowork" | "feature";
const ALL_TABLES: readonly ValueTableId[] = ["cases", "cowork", "feature"];

/**
 * Assisted hours at the Assumptions settings: Copilot modelled + agent + Cowork. At the defaults they come from the
 * model; once minutes change they're worked out from the per-use-case and per-feature tables. `detail` loads those
 * tables anyway (all of them, or the ones listed), for pages that show them.
 */
export function useAssistedHours(detail: boolean | readonly ValueTableId[] = false) {
    const { overrides, features, band } = useValueSettings();
    const custom = Object.keys(overrides).length > 0;
    const featureCustom = Object.keys(features).length > 0 || band !== "typical";
    const wanted = detail === true ? ALL_TABLES : detail || [];
    const summary = useSummaryQuery(exportSummary);
    const cases = useTableQuery(wanted.includes("cases") || custom ? exportUseCaseValue : IDLE_CASES);
    const cowork = useTableQuery(wanted.includes("cowork") || custom ? exportCoworkValue : IDLE_COWORK);
    const feature = useTableQuery(wanted.includes("feature") || featureCustom ? exportCopilotFeatureValue : IDLE_FEATURES);
    const agentList = useMemo(() => cases.table && agentRows(cases.table, overrides), [cases.table, overrides]);
    const coworkList = useMemo(() => cowork.table && coworkRows(cowork.table, overrides), [cowork.table, overrides]);
    const featureList = useMemo(() => feature.table && featureRows(feature.table, features, band), [feature.table, features, band]);
    const { row } = summary;
    const agentsInvalid = Object.values(overrides).some(bad);
    const featuresInvalid = Object.values(features).some(bad);
    const rate = custom ? coworkList && coworkRate(coworkList) : readNumber(row, "[Cowork per task]");
    const tasks = readNumber(row, "[Tasks]");
    const agents = !custom ? readNumber(row, "[Agent hours]") : agentsInvalid ? undefined : agentList && sum(agentList.map(item => item.hours));
    const coworkHours = !custom ? readNumber(row, "[Cowork hours]") : agentsInvalid || rate == null || tasks == null ? undefined : tasks * rate;
    const copilot = !featureCustom ? readNumber(row, "[Copilot modelled]")
        : featuresInvalid ? undefined : featureList && sum(featureList.map(item => item.hours));
    const pending = (!row && !summary.loaded && !summary.error)
        || (custom && (pendingTable(cases) || pendingTable(cowork))) || (featureCustom && pendingTable(feature));
    const invalid = agentsInvalid || featuresInvalid;
    const error = summary.error ?? (custom ? cases.error ?? cowork.error : undefined) ?? (featureCustom ? feature.error : undefined);
    return {
        copilot, agents, cowork: coworkHours, coworkRate: rate, invalid, pending, error,
        total: invalid || pending ? undefined : sum([copilot, agents, coworkHours]),
        refetch: summary.refetch, row, loaded: summary.loaded, summaryError: summary.error,
        agentRows: agentList, coworkRows: coworkList, featureRows: featureList, tables: { cases, cowork, feature },
    };
}
type AssistedHours = ReturnType<typeof useAssistedHours>;

const money = (value?: number) => formatKpi(value, "money", { prefix: "$" });
const hoursText = (value?: number) => value == null ? "—" : format(Math.round(value));
const twoDecimals = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const perTaskText = (value?: number) => value == null ? "—" : twoDecimals.format(value);
const minutesText = (value?: number) => value == null ? "—" : String(Math.round(value * 10) / 10);

/** Task breakdown's figures: agent sessions, and the value they stand for at the Assumptions settings. */
export function UseCaseBand({ row }: { row: SummaryRow }) {
    const { filters } = useFilterContext();
    const { rate, overrides } = useValueSettings();
    const value = useAssistedHours();
    const { rate: perHour } = hourlyRate(rate, row);
    const change = dashboardLink("assumptions", filters, "time-per-use-case");
    const hours = value.agents;
    return <>
        <section className="dh-band" data-size={4} aria-label="Key figures">
            <Metric title="Agent sessions" value={readNumber(row, "[Sessions]")} detail="Linked activity only" experience="agents" />
            <Metric title="Use case sessions" value={readNumber(row, "[Attributed]")} detail="Agent attribution, not completions" experience="agents" />
            <Metric title="Agent assisted hours" value={hours} unit="hours" experience="agents" detail={value.pending ? "Calculating…" : <>
                {Object.keys(overrides).length ? "Your minutes" : "Agent 365 minutes"} · <a href={change}>Change</a></>} />
            <Metric title="Agent assisted value" value={hours != null && perHour ? hours * perHour : undefined} unit="money" experience="agents"
                detail={perHour ? <>{money(perHour)}/hr · <a href={change}>Change</a></> : <a href={change}>Add an hourly rate</a>} />
        </section>
        {value.error && <QueryError message={value.error} onRetry={value.refetch} />}
    </>;
}

/** The value band's split of assisted hours: Copilot modelled, agent and Cowork. */
export function ValueMetrics() {
    const { filters } = useFilterContext();
    const { overrides, features, band } = useValueSettings();
    const value = useAssistedHours();
    const cases = dashboardLink("assumptions", filters, "time-per-use-case");
    const copilot = dashboardLink("assumptions", filters, "copilot-minutes");
    const detail = (content: ReactNode, href: string) => value.pending ? "Calculating…" : <>{content} · <a href={href}>Change</a></>;
    const bandText = Object.keys(features).length ? "Your minutes" : `${COLUMN[band]} minutes`;
    const caseText = Object.keys(overrides).length ? "Your minutes" : "Agent 365 minutes";
    return <>
        <Metric title="Copilot modelled hours" value={value.copilot} unit="hours" experience="copilot" detail={detail(bandText, copilot)} />
        <Metric title="Agent assisted hours" value={value.agents} unit="hours" experience="agents" detail={detail(caseText, cases)} />
        <Metric title="Cowork assisted hours" value={value.cowork} unit="hours" experience="cowork"
            detail={detail(`${perTaskText(value.coworkRate)} h per task`, cases)} />
    </>;
}

function Formula({ value, children }: { value: AssistedHours; children?: ReactNode }) {
    const { rate, setRate, reset, changed } = useValueSettings();
    const { rate: perHour, source } = hourlyRate(rate, value.row);
    const rateInvalid = rate !== undefined && rate.trim() !== "" && perHour === undefined;
    const total = value.total;
    return <section className="dh-method" aria-labelledby="dh-method-title">
        <div className="dh-line"><h2 id="dh-method-title">How value is estimated</h2>
            {value.pending && <small aria-live="polite">Calculating…</small>}
            <button type="button" onClick={reset} disabled={!changed}><RotateCcw size={15} aria-hidden /> Reset</button></div>
        <div className="dh-formula">
            <span><b><TermLink term="Copilot modelled hours" /></b><strong>{hoursText(value.copilot)}</strong></span>
            <i>+</i>
            <span><b><TermLink term="Agent assisted hours" /></b><strong>{hoursText(value.agents)}</strong></span>
            <i>+</i>
            <span><b><TermLink term="Cowork assisted hours" /></b><strong>{hoursText(value.cowork)}</strong></span>
            <i>=</i>
            <span><b><TermLink term="Assisted hours" /></b><strong>{hoursText(total)}</strong></span>
            <i>×</i>
            <label><b>Hourly rate (USD)</b>
                <input type="number" inputMode="decimal" min={0} step="any" placeholder="Rate" value={rateInput(rate, perHour)}
                    aria-invalid={rateInvalid || undefined} onChange={e => setRate(e.target.value)} />
                <small>{RATE_LABEL[source]}</small></label>
            <i>=</i>
            <span><b><TermLink term="Value scenario">Estimated value</TermLink></b>
                <strong className="dh-money">{total != null && perHour ? money(total * perHour) : "—"}</strong></span>
        </div>
        <div className="dh-line dh-presets">
            {children}
            <small>Agents and Cowork use <a href={A365_METHOD} target="_blank" rel="noreferrer">Agent 365’s method</a>; Copilot uses
                {" "}<a href={COPILOT_METHOD} target="_blank" rel="noreferrer">researched minutes</a> per feature.
                {" "}Changes apply to this browser session only.</small>
        </div>
    </section>;
}

interface Column<T> {
    name: string;
    value: (row: T) => string | number | null;
    /** Left out of the table when absent: CSV and search only. */
    cell?: (row: T) => ReactNode;
}

function ValueTable<T>({ title, heading, note, noun, placeholder, rows, columns, rowKey }: {
    title: string; heading: ReactNode; note: ReactNode; noun: string; placeholder: string;
    rows: readonly T[]; columns: readonly Column<T>[]; rowKey: (row: T) => string;
}) {
    const id = useId();
    const [search, setSearch] = useState("");
    const term = search.trim().toLowerCase();
    const shown = rows.filter(row => !term || columns.some(column => {
        const value = column.value(row);
        return typeof value === "string" && value.toLowerCase().includes(term);
    }));
    const visible = columns.filter(column => column.cell);
    const csv = (): DataTable => ({
        columns: columns.map(({ name }) => ({ name })),
        rows: shown.map(row => columns.map(column => column.value(row))),
    });
    return <section aria-labelledby={id}>
        <div className="dh-line"><h2 id={id}>{heading}</h2><small>{note}</small></div>
        <div className="dh-line dh-search">
            <input type="search" aria-label={`Search ${noun}`} placeholder={placeholder} value={search} onChange={e => setSearch(e.target.value)} />
            <small aria-live="polite">{shown.length ? `${shown.length} of ${rows.length}` : `No matching ${noun}`}</small>
            <button type="button" disabled={!shown.length} onClick={() => downloadTableCsv(csv(), title)}>
                <Download size={15} aria-hidden /> Export CSV
            </button>
        </div>
        <div className="dh-scroll dh-cases"><table aria-label={title}>
            <thead><tr>{visible.map(column => <th key={column.name}>{column.name}</th>)}</tr></thead>
            <tbody>{shown.map(row => <tr key={rowKey(row)}>{visible.map((column, i) => i === 0
                ? <th key={column.name} scope="row">{column.cell!(row)}</th>
                : <td key={column.name}>{column.cell!(row)}</td>)}</tr>)}</tbody>
        </table></div>
    </section>;
}

function MinutesInput({ label, value, placeholder, onChange }: {
    label: string; value: string; placeholder?: number; onChange: (text: string) => void;
}) {
    return <input className="dh-minutes" type="number" inputMode="decimal" min={0} max={MINUTES_MAX} step="any"
        aria-label={`Minutes for ${label}`} placeholder={placeholder == null ? "" : minutesText(placeholder)} value={value}
        aria-invalid={bad(value) || undefined} onChange={e => onChange(e.target.value)} />;
}

const blank = (value: string) => value || null;
const REST_KEY = "\u0000rest";

function AgentTable({ rows }: { rows: readonly AgentRow[] }) {
    const { overrides, setOverride } = useValueSettings();
    const columns: Column<AgentRow>[] = [
        { name: "Use case", value: row => row.name, cell: row => row.rest ? <TermLink term="Smaller use cases" /> : row.name },
        { name: "Domain", value: row => blank(row.domain), cell: row => row.domain || "—" },
        { name: "Category", value: row => blank(row.category) },
        { name: "People", value: row => row.people ?? null, cell: row => format(row.people) },
        { name: "Sessions", value: row => row.sessions, cell: row => format(row.sessions) },
        { name: "Completion", value: row => row.completion ?? null, cell: row => format(row.completion, "percent") },
        { name: "AI share", value: row => row.share ?? null, cell: row => format(row.share, "percent") },
        { name: "Minutes", value: row => (row.typed.trim() ? parseMinutes(row.typed) : row.minutes) ?? null,
            cell: row => row.rest ? <span className="dh-dim">Agent 365’s</span>
                : <MinutesInput label={row.name} value={overrides[row.id] ?? ""} placeholder={row.minutes} onChange={typed => setOverride(row.id, typed)} /> },
        { name: "Assisted hours", value: row => row.hours == null ? null : Math.round(row.hours), cell: row => hoursText(row.hours) },
    ];
    return <ValueTable title="Agent use cases" heading={<TermLink term="Minutes per use case">Agent use cases</TermLink>}
        note="Agent 365’s minutes, completion and AI share. Type minutes to override." noun="agent use cases"
        placeholder="Find a use case, domain or category" rows={rows} columns={columns} rowKey={row => row.rest ? REST_KEY : row.id} />;
}

function CoworkTable({ rows }: { rows: readonly CoworkRow[] }) {
    const { overrides, setOverride } = useValueSettings();
    const columns: Column<CoworkRow>[] = [
        { name: "Use case", value: row => row.name, cell: row => row.rest ? <TermLink term="Smaller use cases" /> : row.name },
        { name: "Domain", value: row => blank(row.domain), cell: row => row.domain || "—" },
        { name: "Tasks", value: row => row.tasks, cell: row => format(row.tasks) },
        { name: "AI share", value: row => row.share ?? null, cell: row => format(row.share, "percent") },
        { name: "Minutes", value: row => (row.typed.trim() ? parseMinutes(row.typed) : row.minutes) ?? null,
            cell: row => row.rest ? <span className="dh-dim">Agent 365’s</span>
                : <MinutesInput label={`${row.name} (Cowork)`} value={overrides[row.id] ?? ""} placeholder={row.minutes} onChange={typed => setOverride(row.id, typed)} /> },
        { name: "Hours per task", value: row => row.perTask ?? null, cell: row => perTaskText(row.perTask) },
    ];
    return <ValueTable title="Cowork use cases" heading={<TermLink term="Hours per task">Cowork use cases</TermLink>}
        note="Minutes apply to agents and Cowork alike. Tasks are Agent 365’s, tenant-wide; they only weight the rate."
        noun="Cowork use cases" placeholder="Find a use case or domain" rows={rows} columns={columns}
        rowKey={row => row.rest ? REST_KEY : row.id} />;
}

function FeatureTable({ rows }: { rows: readonly FeatureRow[] }) {
    const { features, setFeature } = useValueSettings();
    const columns: Column<FeatureRow>[] = [
        { name: "Feature", value: row => row.name, cell: row => row.rest ? <TermLink term="Smaller features" /> : row.name },
        { name: "App", value: row => blank(row.app), cell: row => row.app || "—" },
        { name: "Band", value: row => blank(row.band) },
        { name: "People", value: row => row.people ?? null, cell: row => format(row.people) },
        { name: "Actions", value: row => row.actions, cell: row => format(row.actions) },
        { name: "Meeting hours", value: row => row.meeting ?? null },
        { name: "Minutes", value: row => row.minutes ?? null,
            cell: row => row.meetingOnly ? <span className="dh-dim">Meeting time</span>
                : row.rest ? <span className="dh-dim">{minutesText(row.bandMinutes)}</span>
                : <MinutesInput label={row.name} value={features[row.name] ?? ""} placeholder={row.bandMinutes} onChange={typed => setFeature(row.name, typed)} /> },
        { name: "Assisted hours", value: row => row.hours == null ? null : Math.round(row.hours), cell: row => hoursText(row.hours) },
    ];
    return <ValueTable title="Copilot features" heading={<TermLink term="Minutes per feature">Copilot features</TermLink>}
        note="Researched minutes per action. Meeting recaps count the meeting hours recapped." noun="features"
        placeholder="Find a feature or app" rows={rows} columns={columns} rowKey={row => row.rest ? REST_KEY : `${row.name}\u0000${row.band}`} />;
}

function BandPicker() {
    const { band, setBand } = useValueSettings();
    return <div className="dh-line dh-presets" role="group" aria-label="Copilot minute band">
        {BANDS.map(([id, label]) => <button key={id} type="button" aria-pressed={band === id} onClick={() => setBand(id)}>{label}</button>)}
    </div>;
}

function TableState({ result, empty, children }: { result: TableResult; empty: string; children: ReactNode }) {
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    if (!result.table) return <QueryLoading />;
    return children ?? <section><p role="status">{empty}</p></section>;
}

function OtherAssumptions({ row }: { row?: SummaryRow }) {
    const { rate } = useValueSettings();
    const { rate: perHour, source } = hourlyRate(rate, row);
    const threshold = readNumber(row, "[Threshold]");
    const where = { typed: "entered for this session", model: "set in the model", a365: "Agent 365’s wage for the use cases", none: "" }[source];
    const items: [string, ReactNode][] = [
        ["Value method", <>Agents and Cowork follow Agent 365’s <a href={A365_METHOD} target="_blank" rel="noreferrer">method</a>, with its
            own minutes, completion and AI share per use case. Copilot uses researched minutes per feature action, plus meeting
            hours recapped. Only classified use cases carry agent value.</>],
        ["Copilot assisted hours", <>Reported by the Microsoft 365 Copilot export, following Microsoft’s{" "}
            <a href={COPILOT_METHOD} target="_blank" rel="noreferrer">AI value method</a>. Shown for comparison; value uses Copilot modelled hours.</>],
        ["Hourly rate", perHour ? `${money(perHour)} per assisted hour, ${where}.` : "Not configured. Value pages show hours; enter a rate to estimate value."],
        ["Minimum group size", threshold ? `Groups under ${format(threshold)} people are withheld.` : "Groups below the minimum group size are withheld."],
        ["Freshness", "Business Analytics exports run about three days behind."],
        ["Licences", "Unknown licence status is not an unlicensed person."],
        ["Scopes", "Agent configuration and activity are separate scopes."],
    ];
    return <section>{items.map(([title, body]) => <div key={title} className="dh-note"><h2>{title}</h2><p>{body}</p></div>)}</section>;
}

/** The Assumptions page: the value method, editable minutes per use case and per Copilot feature, and the other settings. */
export function AssumptionsPage({ stage }: { stage: string }) {
    const value = useAssistedHours(stage !== "other-assumptions");
    if (value.summaryError) return <QueryError message={value.summaryError} onRetry={value.refetch} />;
    if (stage === "other-assumptions") return value.row || value.loaded ? <OtherAssumptions row={value.row} /> : <QueryLoading />;
    const { cases, cowork, feature } = value.tables;
    if (stage === "copilot-minutes") return <>
        <Formula value={value}><BandPicker /></Formula>
        <TableState result={feature} empty="No Copilot feature actions above the minimum group size.">
            {value.featureRows?.length ? <FeatureTable rows={value.featureRows} /> : null}
        </TableState>
        <p className="dh-aside"><TermLink term="Copilot assisted hours" />: {hoursText(readNumber(value.row, "[Hours]"))}, reported by the
            export, for comparison.</p>
    </>;
    return <>
        <Formula value={value} />
        <TableState result={cases} empty="No classified agent use cases above the minimum group size.">
            {value.agentRows?.length ? <AgentTable rows={value.agentRows} /> : null}
        </TableState>
        <TableState result={cowork} empty="No Agent 365 Cowork use cases above the minimum group size.">
            {value.coworkRows?.length ? <CoworkTable rows={value.coworkRows} /> : null}
        </TableState>
    </>;
}

/** Task breakdown for Copilot or Cowork: the product's figures, then its features or use cases. */
export function ProductTasks({ product, row }: { product: "copilot" | "cowork"; row: SummaryRow }) {
    const { filters } = useFilterContext();
    const { rate, overrides, features, band } = useValueSettings();
    const copilot = product === "copilot";
    const value = useAssistedHours([copilot ? "feature" : "cowork"]);
    const { rate: perHour } = hourlyRate(rate, row);
    const change = dashboardLink("assumptions", filters, copilot ? "copilot-minutes" : "time-per-use-case");
    const hours = copilot ? value.copilot : value.cowork;
    const source = copilot ? Object.keys(features).length ? "Your minutes" : `${COLUMN[band]} minutes`
        : Object.keys(overrides).length ? "Your minutes" : "Agent 365 minutes";
    const { feature, cowork } = value.tables;
    const hoursDetail = value.pending ? "Calculating…" : <>{source} · <a href={change}>Change</a></>;
    const worth = hours != null && perHour ? hours * perHour : undefined;
    const rateDetail = perHour ? <>{money(perHour)}/hr · <a href={change}>Change</a></> : <a href={change}>Add an hourly rate</a>;
    return <>
        <section className="dh-band" data-size={4} aria-label="Key figures">
            {copilot ? <>
                <Metric title="Active people" value={readNumber(row, "[Copilot]")} detail="Copilot Chat" experience="copilot" />
                <Metric title="Copilot actions" value={readNumber(row, "[Actions]")} detail="Counted feature actions" experience="copilot" />
                <Metric title="Copilot modelled hours" value={hours} unit="hours" detail={hoursDetail} experience="copilot" />
                <Metric title="Copilot modelled value" value={worth} unit="money" detail={rateDetail} experience="copilot" />
            </> : <>
                <Metric title="Active people" value={readNumber(row, "[Cowork]")} detail="Cowork" experience="cowork" />
                <Metric title="Completed tasks" value={readNumber(row, "[Tasks]")} detail={`${perTaskText(value.coworkRate)} h per task`} experience="cowork" />
                <Metric title="Cowork assisted hours" value={hours} unit="hours" detail={hoursDetail} experience="cowork" />
                <Metric title="Cowork assisted value" value={worth} unit="money" detail={rateDetail} experience="cowork" />
            </>}
        </section>
        {value.error && <QueryError message={value.error} onRetry={value.refetch} />}
        {copilot
            ? <TableState result={feature} empty="No Copilot feature actions above the minimum group size.">
                {value.featureRows?.length ? <FeatureTable rows={value.featureRows} /> : null}
            </TableState>
            : <TableState result={cowork} empty="No Agent 365 Cowork use cases above the minimum group size.">
                {value.coworkRows?.length ? <CoworkTable rows={value.coworkRows} /> : null}
            </TableState>}
    </>;
}
