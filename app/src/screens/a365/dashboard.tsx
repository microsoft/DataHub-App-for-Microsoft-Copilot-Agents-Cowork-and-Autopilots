// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { useState, type ReactNode } from "react";
import { ArrowRight, ChevronRight, Download, Moon, Sun } from "lucide-react";
import { Figure } from "@/components/kpi-card";
import { Sparkline } from "@/components/sparkline";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { QueryError, QueryLoading } from "@/components/query-states";
import { useSummaryQuery, useTableQuery, type TableResult } from "@/hooks/use-table-query";
import { useThemeContext } from "@/hooks/theme.context";
import { isConnectionConfigured } from "@/lib/connections";
import { dateBetween, treatAs } from "@/lib/dax-filters";
import { formatKpi, type KpiFormat } from "@/lib/format-kpi";
import { fitFontSize } from "@/lib/kpi-fit";
import { runtimeConfig } from "@/lib/runtime-config";
import { readNumber, readText, type SummaryRow } from "@/lib/summary-row";
import { downloadTableCsv } from "@/lib/table-csv";
import { a365Sources, a365Weekly, analyses, exportGroups, exportInventory, exportSummary, observations,
    type Analysis, type Dimension } from "@/queries/a365";
import { Breakdown, DisplayTable } from "./explorer";
import { format, prettyDate } from "./dashboard-format";
import { Timeline } from "./dashboard-visuals";
import "./dashboard.css";

const sections = {
    overview: "Overview", adoption: "Adoption", cost: "Cost & limits", value: "Value",
    fit: "Model & tool fit", readiness: "Readiness", governance: "Governance", explore: "Explore data",
};
const products = {
    copilot: "Microsoft 365 Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub Copilot",
};
const resources = { health: "Data health", definitions: "Metric definitions" };
const pages = { ...sections, ...products, ...resources };
type Page = keyof typeof pages;
type Product = keyof typeof products;
const productKeys = Object.keys(products) as Product[];
const detailStages: Partial<Record<Page, string>> = {
    adoption: "adoption", cost: "spend-cap", value: "value", fit: "session-cost", readiness: "orgs",
    governance: "agents", copilot: "concentration", agents: "agents", cowork: "cowork", github: "trend", health: "sources",
};
const supporting: Record<Exclude<Page, keyof typeof resources | "overview">, Analysis> = {
    adoption: "copilot", cost: "cost", value: "cases", fit: "models", governance: "agents", explore: "copilot",
    readiness: "readiness", copilot: "copilot", agents: "agents", cowork: "cowork", github: "github",
};
const descriptions: Record<Page, string> = {
    overview: "Use, activity and recorded spend across products.",
    adoption: "Where is Copilot use strongest? Compare group reach with the weekly Chat trend.",
    cost: "The total comes from daily credits. Session costs explain charges, not extra spend.",
    value: "Assisted hours estimate human effort. They are not measured savings.",
    fit: "Compare the cost of billed sessions by model. Lower cost does not establish quality.",
    readiness: "Compare Copilot enablement and observed Cowork use. Missing activity does not establish eligibility.",
    governance: "Review active agents separately from configuration evidence. A name is not a verified identity.",
    explore: "Compare a metric, select a group or open the table for all results and CSV export.",
    copilot: "Compare people, counted actions and assisted hours in the Copilot export.",
    agents: "Only sessions with a person ID count here. Billed sessions are a separate measure.",
    cowork: "Task characteristics overlap. An output does not establish task quality.",
    github: "Acceptance is the share of suggested code completions accepted, not a measure of quality.",
    health: "Latest load by source, across all groups and dates. Earlier snapshots can still contribute activity.",
    definitions: "How to read the numbers and where to check coverage.",
};

function dateOnly(text: string | null) {
    if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text))) return "";
    return new Date(text).toISOString().startsWith(text) ? text : "";
}

export function selection(hash: string) {
    const [path, search] = hash.split("?");
    const key = path.split("/")[2];
    const page = Object.hasOwn(pages, key) ? key as Page : "overview";
    const params = new URLSearchParams(search);
    const org = params.get("org") ?? "";
    const from = dateOnly(params.get("from")), to = dateOnly(params.get("to"));
    const range = from && to && from <= to ? { from, to } : undefined;
    const extra = [
        ...(org ? [treatAs("'a365_person_map'[Organization]", [org])] : []),
        ...(range ? [dateBetween("'Calendar'[Date]", range.from, range.to)] : []),
    ];
    const link = (target: Page, group = org, dates = range) => {
        const query = new URLSearchParams();
        if (group) query.set("org", group);
        if (dates?.from && dates.to) { query.set("from", dates.from); query.set("to", dates.to); }
        return `#/dashboard/${target}${query.size ? `?${query}` : ""}`;
    };
    return { page, org, range, link, extra };
}
type Selection = ReturnType<typeof selection>;

function Filters({ scope }: { scope: Selection }) {
    const { page, link, org, range } = scope;
    const groups = useTableQuery(exportGroups);
    const [open, setOpen] = useState(false);
    const [from, setFrom] = useState(range?.from ?? "");
    const [to, setTo] = useState(range?.to ?? "");
    const choices = new Set(groups.table?.rows.map(([name]) => String(name)));
    if (org) choices.add(org);
    return <div className="dh-controls">
        {groups.error ? <button title={groups.error} onClick={groups.refetch}>Retry groups</button> :
            <select aria-label="Organisation" value={org} disabled={groups.isLoading} onChange={e => { location.hash = link(page, e.target.value); }}>
                <option value="">All groups</option>
                {[...choices].map(name => <option key={name}>{name}</option>)}
            </select>}
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
            {range ? `${prettyDate(range.from)} – ${prettyDate(range.to)}` : "All reporting dates"} ▾
        </button>
        {open && <form onSubmit={event => {
            event.preventDefault();
            location.hash = link(page, org, { from, to });
            setOpen(false);
        }} onKeyDown={e => { if (e.key === "Escape") setOpen(false); }}>
            <label>From<input type="date" required value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
            <label>To<input type="date" required value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
            <button type="submit">Apply dates</button>
            <a href={link(page, org, { from: "", to: "" })} onClick={() => setOpen(false)}>All dates</a>
        </form>}
    </div>;
}

function Metric({ value, title, detail, unit = "whole" }: { value?: number; title: string; detail: string; unit?: KpiFormat }) {
    const prefix = unit === "money" ? "$" : undefined;
    const shown = formatKpi(value, unit, { compact: true, prefix });
    const exact = formatKpi(value, unit, { prefix });
    return <div><b>{title}</b>
        <strong className={prefix ? "dh-money" : undefined} style={{ fontSize: fitFontSize(shown, "--figure-size") }}
            title={shown === exact ? undefined : exact}><Figure shown={shown} exact={exact} /></strong>
        <small>{detail}</small></div>;
}

function Band({ row, page }: { row: SummaryRow; page: Page }) {
    const number = (key: string) => readNumber(row, `[${key}]`);
    const n = (key: string) => format(number(key));
    const cost = <Metric value={number("Cost")} title="Recorded credit cost" unit="money"
        detail={number("Cost dates") ? `${n("Cost dates")} dates reported · USD` : "No publishable daily cost"} />;
    const copilot = <Metric value={number("Copilot")} title="Active Copilot users" detail={`${n("Enabled")} enabled people`} />;
    const agents = <Metric value={number("Sessions")} title="Agent sessions" detail={`${n("Tools")} agents · linked activity only`} />;
    const cowork = <Metric value={number("Cowork")} title="Active Cowork users" detail={page === "cowork" ? `Through ${prettyDate(row["[Cowork through]"])}` : `${n("Tasks")} tasks completed`} />;
    const hours = <Metric value={number("Hours")} unit="hours" title="Copilot assisted hours" detail="Reported by the export" />;
    const attributed = <Metric value={number("Attributed")} title="Use case sessions" detail="Agent attribution, not completions" />;
    let metrics: ReactNode = <>{copilot}{agents}{cost}</>;
    if (page === "cost") metrics = <>{cost}<Metric value={number("Credits")} title="Credits used" detail="Daily consumption" />
        <Metric value={number("Consumers")} title="Consuming people" detail="Positive credits" /></>;
    if (["adoption", "copilot", "readiness"].includes(page)) metrics = <>{copilot}
        <Metric value={number("Actions")} title="Copilot actions" detail={`${n("Prompts")} Chat prompts`} />
        {page === "readiness" ? cowork : hours}</>;
    if (page === "value") metrics = <>{hours}{attributed}{cowork}</>;
    if (page === "agents" || page === "governance") metrics = <>{agents}
        <Metric value={number("Agents")} title="Agent users" detail="Distinct people in activity" />{attributed}</>;
    if (page === "cowork") metrics = <>{cowork}<Metric value={number("Tasks")} title="Completed tasks" detail="Not distinct people" />
        <Metric value={number("Scheduled")} unit="percent" title="Scheduled share" detail="Of scheduled and user-initiated tasks" /></>;
    if (page === "github") metrics = <><Metric value={number("GitHub")} title="GitHub Copilot people" detail="People represented in the export" />
        <Metric value={number("Chat")} title="Chat requests" detail="User initiated" />
        <Metric value={number("Acceptance")} unit="percent" title="Code acceptance" detail={`${n("Accepted")} accepted completions`} /></>;
    if (page === "fit" || page === "explore") return null;
    return <section className="dh-band" aria-label="Key figures">{metrics}</section>;
}

function weeklyPeople(result: TableResult, product: Product) {
    return observations(result.table?.rows.filter(row => row[1] === products[product]) ?? [], 2);
}

function ProductHistory({ result, product }: { result: TableResult; product: Product }) {
    const points = weeklyPeople(result, product);
    if (points.length < 3 || points.at(-1)?.segment) return <small>{points.length === 1 ? "1 week" : points.length ? `${points.length} weeks` : "—"}</small>;
    const series = points.map(p => ({ value: p.value, label: prettyDate(new Date(p.time).toISOString()).slice(0, -5) }));
    return <Sparkline className="dh-spark" points={series}
        description={`${products[product]} weekly people: ${series.map(p => `${p.label}: ${format(p.value)}`).join(", ")}`} />;
}

function Trend({ result, filtered }: { result: TableResult; filtered: boolean }) {
    const [product, setProduct] = useState<Product>("copilot");
    const { table, error, refetch } = result;
    if (error) return <QueryError message={error} onRetry={refetch} />;
    if (!table) return <QueryLoading />;
    const points = weeklyPeople(result, product);
    return <section className="dh-trend">
        <div className="dh-line"><h2>Weekly {product === "github" ? "people" : "active users"}</h2>
            <select aria-label="Trend product" value={product} onChange={e => setProduct(e.target.value as Product)}>
                {productKeys.map(key => <option key={key} value={key}>{products[key]}</option>)}
            </select>
        </div>
        <Timeline key={product} title={`Weekly people using ${products[product]}`} points={points} compare={!filtered && product === "copilot"} />
        <small>Weeks start Monday. Missing weeks aren’t zero.</small>
    </section>;
}

function Overview({ row, scope }: { row?: SummaryRow; scope: Selection }) {
    const weekly = useTableQuery(a365Weekly(), scope.extra);
    if (!row) return <div className="dh-split"><Trend result={weekly} filtered={!!scope.range} /><QueryLoading /></div>;
    const number = (key: string) => readNumber(row, `[${key}]`);
    const n = (key: string) => format(number(key));
    const actions = {
        copilot: `${n("Actions")} actions`, agents: `${n("Sessions")} sessions`,
        cowork: `${n("Tasks")} completed tasks`, github: `${format(number("Acceptance"), "percent")} code acceptance`,
    };
    const fields = { copilot: "Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub" };
    const data = productKeys.map(key => ({
        key, people: number(fields[key]), through: readText(row, `[${fields[key]} through]`)?.slice(0, 10),
    })).sort((a, b) => (b.people ?? -1) - (a.people ?? -1));
    const max = data[0].people || 1;
    const dates = number("Cost dates");
    const summary: DataTable = {
        columns: ["Product", "People", "Activity", "Latest reporting date"].map(name => ({ name })),
        rows: data.map(({ key, people, through }) => [products[key], people ?? null, people == null ? null : actions[key], through ?? null]),
    };
    const attention = (key: Page, title: string, detail: string) => <a href={scope.link(key)}>
        <span><b>{title}</b><small>{detail}</small></span><ArrowRight size={17} aria-hidden />
    </a>;
    return <>
        <div className="dh-split">
            <Trend result={weekly} filtered={!!scope.range} />
            <section className="dh-attention"><h2>What needs attention</h2>
                {attention("health", dates ? `Cost reported on ${dates} dates` : "Daily cost unavailable", "Check coverage before comparing spend.")}
                {attention("value", number("Rate") ? "Review assisted value" : "No hourly rate configured", "See reported hours and model a scenario.")}
                {readText(row, "[Cowork status]") === "missing"
                    ? attention("health", "Cowork missing from latest load", "Only earlier activity is available.")
                    : attention("readiness", "Compare Copilot and Cowork", "Check overlap before allocating licences.")}
            </section>
        </div>
        <section className="dh-products">
            <div className="dh-line"><h2>People and weekly trends by product</h2>
                <a href={scope.link("explore")}>Explore data →</a>
                <button onClick={() => downloadTableCsv(summary, "Product overview")}><Download size={15} aria-hidden /> Export CSV</button>
            </div>
            <div className="dh-product-list">
                {data.map(({ key, people, through }) => <a key={key} href={scope.link(key)}>
                    <span>{products[key]}<ChevronRight size={15} aria-hidden /></span>
                    <span><strong>{format(people)}</strong>{people != null && <ProductHistory result={weekly} product={key} />}</span>
                    <span className="dh-track" aria-hidden>{people != null && <i style={{ width: `${people / max * 100}%` }} />}</span>
                    <small>{people == null ? "Unavailable" : actions[key]}</small>
                    <small>Through {prettyDate(through)}</small>
                </a>)}
            </div>
            <small>Bars compare reach. Lines show each product’s own trend. People can use several products.</small>
        </section>
    </>;
}

function Value({ row }: { row: SummaryRow }) {
    const hours = readNumber(row, "[Hours]");
    const [rate, setRate] = useState(String(readNumber(row, "[Rate]") ?? ""));
    return <section className="dh-value">
        <div><h2>Copilot value scenario</h2><small>Exported assisted hours × your hourly rate. Local only, not realised ROI.</small></div>
        <label>Hourly rate (USD)<input type="number" min="0" step="any" placeholder="Enter rate" value={rate} onChange={e => setRate(e.target.value)} /></label>
        <strong className="dh-money">{hours != null && +rate > 0 ? format(hours * +rate, "usd") : "—"}</strong>
    </section>;
}

function SourceTable({ inventory }: { inventory: boolean }) {
    const result = useTableQuery(inventory ? exportInventory : a365Sources());
    return <section>
        <h2>{inventory ? "Agent configuration · latest snapshot" : "Business Analytics exports"}</h2>
        <DisplayTable result={result} title={inventory ? "Agent configuration" : "Load history"} />
    </section>;
}

const notes = [
    ["People", "Distinct export identifiers within a product and selection. Organisational attributes do not establish a verified identity."],
    ["Coverage", "Filters select reporting dates, not individual events. A weekly record is not spread across its days. A dash means missing or withheld, not zero."],
    ["Credit cost", "Recorded daily USD cost only. Billing, session, Azure and entitlement views must not be added to it."],
    ["Assisted hours", "Copilot hours come from the export. For each use case, frequency × completion rate × AI contribution × human minutes ÷ 60 yields assisted hours. Multiply by that use case’s hourly rate to estimate value."],
    ["Readiness", "The same identifier must appear in both activity sources. Unknown licence status is not an unlicensed person. A missing match is not evidence of non-use."],
    ["Governance", "Configuration and activity have separate scopes. An inventory row does not prove usage, compliance or inactivity."],
];

function Activity({ scope }: { scope: Selection }) {
    const { page, extra, link } = scope;
    const result = useSummaryQuery(exportSummary, extra);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    const row = result.row;
    if (!row && result.loaded) return <p role="status">No activity summary returned for this selection.</p>;
    if (page === "definitions" || page === "health") return null;
    const analysis = page === "overview" ? "copilot" : supporting[page];
    const start: Dimension = page === "governance" ? "Publisher" : analyses[analysis].groups[0];
    return <>
        {row ? <Band row={row} page={page} /> : <QueryLoading className="min-h-[96px]" />}
        {page === "overview" ? <Overview row={row} scope={scope} /> : <>
            {page === "value" && row && <Value row={row} />}
            <Breakdown initial={analysis} group={start} extra={extra} page={page} threshold={readNumber(row, "[Threshold]")}
                onGroup={org => { location.hash = link(page, org); }} />
        </>}
        {row && <footer>
            <span>{prettyDate(row["[Data From]"])} – {prettyDate(row["[Data To]"])} · Groups of {format(row["[Threshold]"])}+ · — unavailable or withheld</span>
            <a href={link("health")}>Last load: {prettyDate(row["[Loaded]"])}</a>
        </footer>}
    </>;
}

export default function Dashboard({ hash }: { hash: string }) {
    const { isDark, toggleTheme } = useThemeContext();
    const scope = selection(hash);
    const { page, link, org, range } = scope;
    const config = runtimeConfig();
    const inventory = config.modules?.resourceGraph && isConnectionConfigured(config.semanticModels, "vl");
    const [showInventory, setShowInventory] = useState(false);
    const snapshot = page === "governance" && inventory && showInventory;
    const global = page === "health" || page === "definitions" || snapshot;
    const nav = (items: Partial<Record<Page, string>>) => Object.keys(items).map(id => {
        const target = id as Page;
        return <a key={target} href={link(target)} aria-current={page === target ? "page" : undefined}>{pages[target]}</a>;
    });
    const legacy = new URLSearchParams(range ?? { dates: "all" });
    if (org) legacy.set("org", org);
    return <div className="dh-dashboard">
        <aside>
            <div className="dh-brand"><i aria-hidden /><b>DataHub App</b>
                <button onClick={toggleTheme} aria-label={isDark ? "Light mode" : "Dark mode"}>{isDark ? <Sun size={16} /> : <Moon size={16} />}</button>
            </div>
            <nav aria-label="Analytics">{nav(sections)}<hr /><small>Products</small>{nav(products)}<hr />
                {nav(resources)}<a href={`#/a365/a365-${detailStages[page] ?? "overview"}?${legacy}`}>Detailed reports →</a>
            </nav>
        </aside>
        <main key={hash} data-page={page}>
            <header><div><h1>{pages[page]}</h1><p>{descriptions[page]}</p></div>{!global && <Filters scope={scope} />}</header>
            {page === "governance" && (inventory ? <button className="dh-switch" onClick={() => setShowInventory(!showInventory)}>
                {snapshot ? "Return to filtered activity" : "View workspace configuration (unfiltered)"}</button> :
                <p>Agent configuration isn’t connected. Only export activity is shown.</p>)}
            {page === "definitions" ? <section>{notes.map(([title, text]) => <div key={title} className="dh-note"><h2>{title}</h2><p>{text}</p></div>)}</section>
                : global ? <SourceTable inventory={!!snapshot} /> : <Activity scope={scope} />}
        </main>
    </div>;
}
