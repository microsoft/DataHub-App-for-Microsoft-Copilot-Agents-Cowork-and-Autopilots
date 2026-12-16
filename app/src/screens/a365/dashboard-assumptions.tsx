// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Download, RotateCcw } from "lucide-react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { QueryError, QueryLoading } from "@/components/query-states";
import { useFilterContext } from "@/hooks/filter.context";
import { useSummaryQuery, useTableQuery } from "@/hooks/use-table-query";
import { formatKpi } from "@/lib/format-kpi";
import { readNumber, type SummaryRow } from "@/lib/summary-row";
import { downloadTableCsv } from "@/lib/table-csv";
import { exportSummary, exportUseCaseValue } from "@/queries/a365";
import { MINUTES_MAX } from "@/queries/assumptions/task-times";
import { format } from "./dashboard-format";
import { TermLink } from "./dashboard-glossary";
import { dashboardLink } from "./dashboard-links";
import { Metric } from "./dashboard-visuals";

// Agent 365's AI value method, as the model applies it (core/valuelens_core/a365.py): each classified session
// stands for the minutes a person would spend on the use case; 85% count as complete and 46% of that time is AI's.
export const COMPLETION_RATE = 0.85;
export const AI_CONTRIBUTION = 0.46;
export const MINUTES = { low: 150, typical: 195, high: 240 } as const;
const A365_METHOD = "https://learn.microsoft.com/microsoft-agent-365/business-analytics/reference/ai-value";
const COPILOT_METHOD = "https://www.microsoft.com/en-us/worklab/how-we-measure-the-value-of-ai-at-work";
const DEFAULT = String(MINUTES.typical);
const presets = [["Low", MINUTES.low], ["Typical", MINUTES.typical], ["High", MINUTES.high]] as const;

export const assistedHours = (sessions: number, minutes: number) => sessions * COMPLETION_RATE * AI_CONTRIBUTION * minutes / 60;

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

interface ValueSettings {
    minutes: string;
    setMinutes: (text: string) => void;
    /** Minutes typed for one use case, by name. */
    overrides: Readonly<Record<string, string>>;
    setOverride: (name: string, text: string) => void;
    /** Undefined until a rate is typed; the model's rate applies until then. */
    rate: string | undefined;
    setRate: (text: string) => void;
    reset: () => void;
    changed: boolean;
}

const noop = () => {};
const Settings = createContext<ValueSettings>({
    minutes: DEFAULT, setMinutes: noop, overrides: {}, setOverride: noop, rate: undefined, setRate: noop, reset: noop, changed: false,
});

/** What-if settings for the value pages. They live in this session only. */
export function ValueSettingsProvider({ children }: { children: ReactNode }) {
    const [minutes, setMinutes] = useState(DEFAULT);
    const [overrides, setOverrides] = useState<Record<string, string>>({});
    const [rate, setRate] = useState<string>();
    const value = useMemo<ValueSettings>(() => ({
        minutes, setMinutes, overrides, rate, setRate,
        setOverride: (name, text) => setOverrides(current => {
            const rest = { ...current };
            delete rest[name];
            return text ? { ...rest, [name]: text } : rest;
        }),
        reset: () => { setMinutes(DEFAULT); setOverrides({}); setRate(undefined); },
        changed: minutes !== DEFAULT || Object.keys(overrides).length > 0 || rate !== undefined,
    }), [minutes, overrides, rate]);
    return <Settings.Provider value={value}>{children}</Settings.Provider>;
}

export const useValueSettings = () => useContext(Settings);

export interface UseCase {
    name: string;
    domain: string;
    category: string;
    people?: number;
    sessions: number;
    /** The combined row for use cases below the minimum group size. */
    rest: boolean;
    /** Minutes typed for this use case. */
    text: string;
    minutes?: number;
    hours?: number;
}

const number = (value: unknown) => typeof value === "number" ? value : undefined;

/** Classified use cases with the minutes in effect for each, and their totals. */
export function useUseCaseValue() {
    const result = useTableQuery(exportUseCaseValue);
    const { minutes, overrides } = useValueSettings();
    const { table } = result;
    const value = useMemo(() => {
        if (!table) return undefined;
        const at = (name: string) => table.columns.findIndex(column => column.name === name);
        const [name, domain, category, people, sessions, kind] = ["Use case", "Domain", "Category", "People", "Sessions", "Kind"].map(at);
        const fallback = parseMinutes(minutes);
        const cases: UseCase[] = [];
        for (const row of table.rows) {
            const count = number(row[sessions]);
            const rest = row[kind] === "rest";
            if (count == null || (rest && !count)) continue;
            const label = String(row[name] ?? "");
            const text = rest ? "" : overrides[label] ?? "";
            const own = text.trim() ? parseMinutes(text) : fallback;
            cases.push({
                name: label, domain: String(row[domain] ?? ""), category: String(row[category] ?? ""),
                people: number(row[people]), sessions: count, rest, text, minutes: own,
                hours: own == null ? undefined : assistedHours(count, own),
            });
        }
        const total = cases.length ? cases.reduce((sum, item) => sum + item.sessions, 0) : undefined;
        const hours = cases.length && cases.every(item => item.hours != null)
            ? cases.reduce((sum, item) => sum + item.hours!, 0) : undefined;
        return { cases, sessions: total, hours, custom: cases.some(item => item.text.trim()) };
    }, [table, minutes, overrides]);
    return { ...result, value };
}

const money = (value?: number) => formatKpi(value, "money", { prefix: "$" });
const hoursText = (value?: number) => value == null ? "—" : format(Math.round(value));

/** Task breakdown's figures: agent sessions, and the value they stand for at the Assumptions settings. */
export function UseCaseBand({ row }: { row: SummaryRow }) {
    const { filters } = useFilterContext();
    const { minutes, rate } = useValueSettings();
    const { value, error, refetch } = useUseCaseValue();
    const perHour = effectiveRate(rate, readNumber(row, "[Rate]"));
    const change = dashboardLink("assumptions", filters, "time-per-use-case");
    const hours = value?.hours;
    const pending = !value && !error;
    return <>
        <section className="dh-band" data-size={4} aria-label="Key figures">
            <Metric value={readNumber(row, "[Sessions]")} title="Agent sessions" detail="Linked activity only" />
            <Metric value={readNumber(row, "[Attributed]")} title="Use case sessions" detail="Agent attribution, not completions" />
            <Metric value={hours} unit="hours" title="Agent assisted hours" detail={pending ? "Calculating…" : <>
                {value?.custom ? "Your minutes per use case" : `${parseMinutes(minutes) ?? "—"} min per use case`} · <a href={change}>Change</a></>} />
            <Metric value={hours != null && perHour ? hours * perHour : undefined} unit="money" title="Agent assisted value"
                detail={perHour ? <>{money(perHour)}/hr · <a href={change}>Change</a></> : <a href={change}>Add an hourly rate</a>} />
        </section>
        {error && <QueryError message={error} onRetry={refetch} />}
    </>;
}

function Formula({ sessions, hours, model }: { sessions?: number; hours?: number; model?: number }) {
    const { minutes, setMinutes, rate, setRate, reset, changed } = useValueSettings();
    const perHour = effectiveRate(rate, model);
    const invalid = parseMinutes(minutes) === undefined;
    const rateText = rate ?? (model ? String(model) : "");
    const rateInvalid = rateText.trim() !== "" && perHour === undefined;
    return <section className="dh-method" aria-labelledby="dh-method-title">
        <div className="dh-line"><h2 id="dh-method-title">How agent value is estimated</h2>
            <button type="button" onClick={reset} disabled={!changed}><RotateCcw size={15} aria-hidden /> Reset</button></div>
        <div className="dh-formula">
            <span><b><TermLink term="Classified sessions" /></b><strong>{format(sessions)}</strong></span>
            <i>×</i>
            <span><b><TermLink term="Completion rate" /></b><strong>{format(COMPLETION_RATE, "percent")}</strong><small>Fixed</small></span>
            <i>×</i>
            <span><b><TermLink term="AI contribution" /></b><strong>{format(AI_CONTRIBUTION, "percent")}</strong><small>Fixed</small></span>
            <i>×</i>
            <label><b>Minutes per use case</b>
                <input type="number" inputMode="decimal" min={0} max={MINUTES_MAX} step="any" value={minutes}
                    aria-invalid={invalid || undefined} aria-describedby="dh-minutes-help" onChange={e => setMinutes(e.target.value)} />
                <small id="dh-minutes-help">{invalid ? `Enter 0–${MINUTES_MAX} minutes` : "Unless set below"}</small></label>
            <i>÷ 60 =</i>
            <span><b><TermLink term="Agent assisted hours" /></b><strong>{hoursText(hours)}</strong></span>
            <i>×</i>
            <label><b>Hourly rate (USD)</b>
                <input type="number" inputMode="decimal" min={0} step="any" placeholder="Rate" value={rateText}
                    aria-invalid={rateInvalid || undefined} onChange={e => setRate(e.target.value)} />
                <small>{rate === undefined ? model ? "Set in the model" : "Not set in the model" : "Your rate"}</small></label>
            <i>=</i>
            <span><b><TermLink term="Agent assisted value" /></b>
                <strong className="dh-money">{hours != null && perHour ? money(hours * perHour) : "—"}</strong></span>
        </div>
        <div className="dh-line dh-presets" role="group" aria-label="Minutes per use case presets">
            {presets.map(([label, value]) => <button key={label} type="button" aria-pressed={minutes === String(value)}
                onClick={() => setMinutes(String(value))}>{label} · {value} min</button>)}
            <small>Microsoft’s <a href={A365_METHOD} target="_blank" rel="noreferrer">Agent 365 method</a> sets the range.
                {" "}Changes apply to this browser session only, across all loaded dates and groups.</small>
        </div>
    </section>;
}

function UseCaseTable({ cases }: { cases: readonly UseCase[] }) {
    const { minutes, overrides, setOverride } = useValueSettings();
    const [search, setSearch] = useState("");
    const term = search.trim().toLowerCase();
    const rows = cases.filter(item => !term || [item.name, item.domain, item.category].some(text => text.toLowerCase().includes(term)));
    const fallback = parseMinutes(minutes);
    const csv = (): DataTable => ({
        columns: ["Use case", "Domain", "Category", "People", "Sessions", "Minutes", "Agent assisted hours"].map(name => ({ name })),
        rows: rows.map(item => [item.name, item.domain || null, item.category || null, item.people ?? null, item.sessions,
            item.minutes ?? null, item.hours == null ? null : Math.round(item.hours)]),
    });
    return <section aria-labelledby="dh-cases-title">
        <div className="dh-line"><h2 id="dh-cases-title"><TermLink term="Minutes per use case">Time per use case</TermLink></h2>
            <small>Leave a row blank to use {fallback ?? "the default"} minutes.</small></div>
        <div className="dh-line dh-search">
            <input type="search" aria-label="Search use cases" placeholder="Find a use case, domain or category"
                value={search} onChange={e => setSearch(e.target.value)} />
            <small aria-live="polite">{rows.length ? `${rows.length} of ${cases.length}` : "No matching use cases"}</small>
            <button type="button" disabled={!rows.length} onClick={() => downloadTableCsv(csv(), "Time per use case")}>
                <Download size={15} aria-hidden /> Export CSV
            </button>
        </div>
        <div className="dh-scroll dh-cases"><table aria-label="Time per use case">
            <thead><tr><th>Use case</th><th>Domain</th><th>Category</th><th>People</th><th>Sessions</th><th>Minutes</th><th>Assisted hours</th></tr></thead>
            <tbody>{rows.map(item => {
                const text = overrides[item.name] ?? "";
                const invalid = text.trim() !== "" && item.minutes === undefined;
                return <tr key={item.rest ? "\u0000rest" : item.name}>
                    <th scope="row">{item.rest ? <TermLink term="Smaller use cases" /> : item.name}</th>
                    <td>{item.domain || "—"}</td><td>{item.category || "—"}</td>
                    <td>{format(item.people)}</td><td>{format(item.sessions)}</td>
                    <td>{item.rest ? <span className="dh-dim">{fallback ?? "—"}</span>
                        : <input className="dh-minutes" type="number" inputMode="decimal" min={0} max={MINUTES_MAX} step="any"
                            aria-label={`Minutes for ${item.name}`} placeholder={fallback == null ? "" : String(fallback)} value={text}
                            aria-invalid={invalid || undefined} onChange={e => setOverride(item.name, e.target.value)} />}</td>
                    <td>{hoursText(item.hours)}</td>
                </tr>;
            })}</tbody>
        </table></div>
    </section>;
}

function OtherAssumptions({ row }: { row?: SummaryRow }) {
    const { minutes, rate } = useValueSettings();
    const model = readNumber(row, "[Rate]");
    const perHour = effectiveRate(rate, model);
    const threshold = readNumber(row, "[Threshold]");
    const shown = parseMinutes(minutes);
    const items: [string, ReactNode][] = [
        ["Value method", <>Agent 365’s <a href={A365_METHOD} target="_blank" rel="noreferrer">method</a>: {shown ?? "—"} minutes per use case
            × 46% AI contribution × 85% completion. Only classified use cases carry value.</>],
        ["Copilot assisted hours", <>Reported by the Microsoft 365 Copilot export, following Microsoft’s{" "}
            <a href={COPILOT_METHOD} target="_blank" rel="noreferrer">AI value method</a>. They can’t be adjusted here.</>],
        ["Hourly rate", perHour ? `${money(perHour)} per assisted hour${rate === undefined ? ", set in the model" : ", entered for this session"}.`
            : "Not configured. Value pages show hours; enter a rate to estimate value."],
        ["Minimum group size", threshold ? `Groups under ${format(threshold)} people are withheld.` : "Groups below the minimum group size are withheld."],
        ["Freshness", "Business Analytics exports run about three days behind."],
        ["Licences", "Unknown licence status is not an unlicensed person."],
        ["Scopes", "Agent configuration and activity are separate scopes."],
    ];
    return <section>{items.map(([title, text]) => <div key={title} className="dh-note"><h2>{title}</h2><p>{text}</p></div>)}</section>;
}

/** The Assumptions page: the value method, editable time per use case, and the other settings behind the numbers. */
export function AssumptionsPage({ stage }: { stage: string }) {
    const summary = useSummaryQuery(exportSummary);
    const cases = useUseCaseValue();
    if (summary.error) return <QueryError message={summary.error} onRetry={summary.refetch} />;
    if (stage === "other-assumptions") return summary.row || summary.loaded ? <OtherAssumptions row={summary.row} /> : <QueryLoading />;
    const { value } = cases;
    const copilot = readNumber(summary.row, "[Hours]");
    return <>
        <Formula sessions={value?.sessions} hours={value?.hours} model={readNumber(summary.row, "[Rate]")} />
        {cases.error ? <QueryError message={cases.error} onRetry={cases.refetch} />
            : !value ? <QueryLoading />
            : value.cases.length ? <UseCaseTable cases={value.cases} />
            : <section><p role="status">No classified use cases above the minimum group size.</p></section>}
        <p className="dh-aside"><TermLink term="Copilot assisted hours" />: {hoursText(copilot)}, reported by the export and fixed.</p>
    </>;
}
