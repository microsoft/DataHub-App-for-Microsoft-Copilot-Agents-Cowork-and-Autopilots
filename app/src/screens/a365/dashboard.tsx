// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { useCallback, useMemo, useState, type ReactNode, type SetStateAction } from "react";
import { ArrowRight, ChevronRight, Download, Moon, Sun } from "lucide-react";
import { ActivityFilter, FilterBar } from "@/components/filter-bar";
import { Figure } from "@/components/kpi-card";
import { Sparkline } from "@/components/sparkline";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { QueryError, QueryLoading } from "@/components/query-states";
import { FilterContext, useFilterContext } from "@/hooks/filter.context";
import { useSemanticModelQuery } from "@/hooks/use-semantic-model-query";
import { useSummaryQuery, useTableQuery, type TableResult } from "@/hooks/use-table-query";
import { useThemeContext } from "@/hooks/theme.context";
import { isConnectionConfigured } from "@/lib/connections";
import { A365_DASHBOARD } from "@/lib/filter-profiles";
import { isTenantDefaultRange, type Audience, type FilterKey, type FilterState } from "@/lib/filters";
import { formatKpi, type KpiFormat } from "@/lib/format-kpi";
import { fitFontSize } from "@/lib/kpi-fit";
import { describeOrgAttribute } from "@/lib/org-attribute";
import { filterParams, parseHash } from "@/lib/route";
import { runtimeConfig } from "@/lib/runtime-config";
import { readNumber, readText, type SummaryRow } from "@/lib/summary-row";
import { downloadTableCsv } from "@/lib/table-csv";
import { toFilterOptions, toOrgValues } from "@/queries/filters";
import { a365Sources, a365Weekly, analyses, exportFilterOptions, exportInventory, exportOrgValues, exportSummary, observations,
    type Analysis, type Dimension } from "@/queries/a365";
import { Breakdown, DisplayTable } from "./explorer";
import { format, prettyDate } from "./dashboard-format";
import { Timeline } from "./dashboard-visuals";
import "./dashboard.css";

const sections = {
    overview: "Overview", adoption: "Adoption", cost: "Cost & limits", value: "Value",
    fit: "Model & tool fit", readiness: "Readiness", governance: "Governance", explore: "Explore data",
};
const resources = { health: "Data health", definitions: "Metric definitions" };
const pages = { ...sections, ...resources };
type Page = keyof typeof pages;
const products = {
    copilot: "Microsoft 365 Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub Copilot",
};
type Product = keyof typeof products;
const productKeys = Object.keys(products) as Product[];
// Activity picks the product a page shows; Autopilot has no export of its own yet.
const audienceProducts: Partial<Record<Audience, Product>> = { copilot: "copilot", agents: "agents", cowork: "cowork", code: "github" };
const productAudiences: Record<Product, Audience> = { copilot: "copilot", agents: "agents", cowork: "cowork", github: "code" };
const audienceLabels = { copilot: products.copilot, code: products.github };

const detailStages: Partial<Record<Page | Product, string>> = {
    adoption: "adoption", cost: "spend-cap", value: "value", fit: "session-cost", readiness: "orgs",
    governance: "agents", copilot: "concentration", agents: "agents", cowork: "cowork", github: "trend", health: "sources",
};
const supporting: Record<Exclude<Page, keyof typeof resources | "overview">, Analysis> = {
    adoption: "copilot", cost: "cost", value: "cases", fit: "models", governance: "agents", explore: "copilot", readiness: "readiness",
};
const valueAnalyses: Partial<Record<Product, Analysis>> = { copilot: "copilot", cowork: "cowork" };
const descriptions: Record<Page, string> = {
    overview: "Use, activity and recorded spend across products.",
    adoption: "Compare reach across products. Pick an activity to see its detail.",
    cost: "The total comes from daily credits. Session costs explain charges, not extra spend.",
    value: "Assisted hours estimate human effort. They are not measured savings.",
    fit: "Compare the cost of billed sessions by model. Lower cost does not establish quality.",
    readiness: "Compare Copilot enablement and observed Cowork use. Missing activity does not establish eligibility.",
    governance: "Review active agents separately from configuration evidence. A name is not a verified identity.",
    explore: "Compare a metric, select a group or open the table for all results and CSV export.",
    health: "Latest load by source, across all groups and dates. Earlier snapshots can still contribute activity.",
    definitions: "How to read the numbers and where to check coverage.",
};
const productDescriptions: Record<Product, string> = {
    copilot: "Compare people, counted actions and assisted hours in the Copilot export.",
    agents: "Only sessions with a person ID count here. Billed sessions are a separate measure.",
    cowork: "Task characteristics overlap. An output does not establish task quality.",
    github: "Acceptance is the share of suggested code completions accepted, not a measure of quality.",
};

const BASE: readonly FilterKey[] = ["dateRange", "organizations", "licence"];
const WITH_ACTIVITY: readonly FilterKey[] = [...BASE, "audience"];
const WITH_AGENTS: readonly FilterKey[] = [...BASE, "agentTypes", "agentNames"];
const ACTIVITY_AND_AGENTS: readonly FilterKey[] = [...WITH_ACTIVITY, "agentTypes", "agentNames"];
const NONE: readonly FilterKey[] = [];

/** The filters a page takes, as in the rest of the app: Activity only where it picks a product. */
export function dashboardFilters(page: Page, audience: Audience): readonly FilterKey[] {
    if (page === "adoption") return audience === "agents" ? ACTIVITY_AND_AGENTS : WITH_ACTIVITY;
    if (page === "overview" || page === "value") return WITH_ACTIVITY;
    if (page === "fit" || page === "governance" || page === "explore") return WITH_AGENTS;
    if (page === "cost" || page === "readiness") return BASE;
    return NONE;
}

/** The page and filters a hash names. The old product pages open Adoption on that activity. */
export function dashboardLocation(hash: string): { page: Page; filters: FilterState } {
    const key = hash.replace(/^#/, "").split("?")[0].split("/")[2] ?? "";
    const { filters } = parseHash(hash);
    if (Object.hasOwn(products, key)) return { page: "adoption", filters: { ...filters, audience: productAudiences[key as Product] } };
    return { page: Object.hasOwn(pages, key) ? key as Page : "overview", filters };
}

export function dashboardLink(page: Page, filters: FilterState) {
    const query = filterParams(filters).toString();
    return `#/dashboard/${page}${query ? `?${query}` : ""}`;
}

const ORG_ATTRIBUTES: readonly string[] = ["Organization", "FunctionType"];

/** The filter bar's state lives in the hash, so a link or refresh keeps the selection. */
function DashboardFilters({ page, state, applicable, children }: {
    page: Page; state: FilterState; applicable: readonly FilterKey[]; children: ReactNode;
}) {
    const [menuOpened, setMenuOpened] = useState(false);
    const requestFilterChoices = useCallback(() => setMenuOpened(true), []);
    const choices = useSemanticModelQuery(exportFilterOptions);
    const options = useMemo(() => choices.data?.status === "success" ? toFilterOptions(choices.data.table) : undefined, [choices.data]);
    const column = ORG_ATTRIBUTES.includes(state.orgAttribute) ? state.orgAttribute : ORG_ATTRIBUTES[0];
    const filters = useMemo(() => column === state.orgAttribute ? state : { ...state, orgAttribute: column, organizations: [] }, [state, column]);
    const orgAttribute = useMemo(() => describeOrgAttribute(column), [column]);
    const values = useMemo(() => exportOrgValues(column), [column]);
    const valuesResult = useSemanticModelQuery(menuOpened ? values : { ...values, query: "" });
    const orgValues = useMemo(() => valuesResult.data?.status === "success" && !valuesResult.isLoading
        ? toOrgValues(valuesResult.data.table) : undefined, [valuesResult.data, valuesResult.isLoading]);
    const setFilters = useCallback((next: SetStateAction<FilterState>) => {
        location.hash = dashboardLink(page, typeof next === "function" ? next(filters) : next);
    }, [page, filters]);
    const retryChoices = choices.refetch, retryValues = valuesResult.refetch;
    const retryOptions = useCallback(() => { retryChoices(); retryValues(); }, [retryChoices, retryValues]);
    const optionsError = choices.error ?? valuesResult.error;
    const value = useMemo(() => ({
        filters, setFilters, options, optionsError, retryOptions, applicable,
        orgAttribute, orgAttributes: ORG_ATTRIBUTES, orgValues, requestFilterChoices,
    }), [filters, setFilters, options, optionsError, retryOptions, applicable, orgAttribute, orgValues, requestFilterChoices]);
    return <FilterContext.Provider value={value}>{children}</FilterContext.Provider>;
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

function Scenario({ row }: { row: SummaryRow }) {
    const hours = readNumber(row, "[Hours]");
    const [rate, setRate] = useState(String(readNumber(row, "[Rate]") ?? ""));
    const value = hours != null && +rate > 0 ? hours * +rate : undefined;
    const shown = formatKpi(value, "money", { compact: true, prefix: "$" });
    const exact = formatKpi(value, "money", { prefix: "$" });
    return <div className="dh-scenario"><b>Value scenario</b>
        <strong className="dh-money" style={{ fontSize: fitFontSize(shown, "--figure-size") }}
            title={shown === exact ? undefined : exact}><Figure shown={shown} exact={exact} /></strong>
        <small><label><input type="number" min="0" step="any" placeholder="Rate" aria-label="Hourly rate (USD)"
            value={rate} onChange={e => setRate(e.target.value)} />USD/hr · not realised ROI</label></small></div>;
}

function Band({ row, page, product }: { row: SummaryRow; page: Page; product?: Product }) {
    const view = page === "adoption" ? product ?? "products" : page;
    const number = (key: string) => readNumber(row, `[${key}]`);
    const n = (key: string) => format(number(key));
    const cost = <Metric value={number("Cost")} title="Recorded credit cost" unit="money"
        detail={number("Cost dates") ? `${n("Cost dates")} dates reported · USD` : "No publishable daily cost"} />;
    const copilot = <Metric value={number("Copilot")} title="Active Copilot users" detail={`${n("Enabled")} enabled people`} />;
    const agents = <Metric value={number("Sessions")} title="Agent sessions" detail={`${n("Tools")} agents · linked activity only`} />;
    const agentUsers = <Metric value={number("Agents")} title="Agent users" detail="Distinct people in activity" />;
    const cowork = <Metric value={number("Cowork")} title="Active Cowork users" detail={view === "cowork" ? `Through ${prettyDate(row["[Cowork through]"])}` : `${n("Tasks")} tasks completed`} />;
    const github = <Metric value={number("GitHub")} title="GitHub Copilot people" detail="People represented in the export" />;
    const hours = <Metric value={number("Hours")} unit="hours" title="Copilot assisted hours" detail="Reported by the export" />;
    const attributed = <Metric value={number("Attributed")} title="Use case sessions" detail="Agent attribution, not completions" />;
    const actions = <Metric value={number("Actions")} title="Copilot actions" detail={`${n("Prompts")} Chat prompts`} />;
    const bands: Partial<Record<typeof view, ReactNode>> = {
        overview: <>{copilot}{agents}{cost}</>,
        products: <>{copilot}{agentUsers}{cowork}{github}</>,
        cost: <>{cost}<Metric value={number("Credits")} title="Credits used" detail="Daily consumption" />
            <Metric value={number("Consumers")} title="Consuming people" detail="Positive credits" /></>,
        copilot: <>{copilot}{actions}{hours}</>,
        readiness: <>{copilot}{actions}{cowork}</>,
        value: <>{hours}<Scenario row={row} />{attributed}{cowork}</>,
        agents: <>{agents}{agentUsers}{attributed}</>,
        governance: <>{agents}{agentUsers}{attributed}</>,
        cowork: <>{cowork}<Metric value={number("Tasks")} title="Completed tasks" detail="Not distinct people" />
            <Metric value={number("Scheduled")} unit="percent" title="Scheduled share" detail="Of scheduled and user-initiated tasks" /></>,
        github: <>{github}<Metric value={number("Chat")} title="Chat requests" detail="User initiated" />
            <Metric value={number("Acceptance")} unit="percent" title="Code acceptance" detail={`${n("Accepted")} accepted completions`} /></>,
    };
    const metrics = bands[view];
    if (!metrics) return null;
    return <section className="dh-band" data-size={view === "products" || view === "value" ? 4 : 3} aria-label="Key figures">{metrics}</section>;
}

const weekly = { ...a365Weekly(), filters: A365_DASHBOARD };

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

function Trend({ result, filtered, locked }: { result: TableResult; filtered: boolean; locked?: Product }) {
    const [chosen, setProduct] = useState<Product>("copilot");
    const product = locked ?? chosen;
    const { table, error, refetch } = result;
    if (error) return <QueryError message={error} onRetry={refetch} />;
    if (!table) return <QueryLoading />;
    const points = weeklyPeople(result, product);
    return <section className="dh-trend">
        <div className="dh-line"><h2>Weekly {product === "github" ? "people" : "active users"}{locked && ` · ${products[product]}`}</h2>
            {!locked && <select aria-label="Trend product" value={product} onChange={e => setProduct(e.target.value as Product)}>
                {productKeys.map(key => <option key={key} value={key}>{products[key]}</option>)}
            </select>}
        </div>
        <Timeline key={product} title={`Weekly people using ${products[product]}`} points={points} compare={!filtered && product === "copilot"} />
        <small>Weeks start Monday. Missing weeks aren’t zero.</small>
    </section>;
}

function Overview({ row, product }: { row?: SummaryRow; product?: Product }) {
    const { filters } = useFilterContext();
    const result = useTableQuery(weekly);
    const filtered = !!filters.dateRange && !isTenantDefaultRange(filters.dateRange);
    const trend = <Trend result={result} filtered={filtered} locked={product} />;
    if (!row) return <div className="dh-split">{trend}<QueryLoading /></div>;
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
    const attention = (key: Page, title: string, detail: string) => <a href={dashboardLink(key, filters)}>
        <span><b>{title}</b><small>{detail}</small></span><ArrowRight size={17} aria-hidden />
    </a>;
    return <>
        <div className="dh-split">
            {trend}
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
                <a href={dashboardLink("explore", filters)}>Explore data →</a>
                <button onClick={() => downloadTableCsv(summary, "Product overview")}><Download size={15} aria-hidden /> Export CSV</button>
            </div>
            <div className="dh-product-list">
                {data.map(({ key, people, through }) => <a key={key} href={dashboardLink("adoption", { ...filters, audience: productAudiences[key] })}
                    aria-current={key === product ? "true" : undefined}>
                    <span>{products[key]}<ChevronRight size={15} aria-hidden /></span>
                    <span><strong>{format(people)}</strong>{people != null && <ProductHistory result={result} product={key} />}</span>
                    <span className="dh-track" aria-hidden>{people != null && <i style={{ width: `${people / max * 100}%` }} />}</span>
                    <small>{people == null ? "Unavailable" : actions[key]}</small>
                    <small>Through {prettyDate(through)}</small>
                </a>)}
            </div>
            <small>Bars compare reach. Lines show each product’s own trend. People can use several products.</small>
        </section>
    </>;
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
    ["Activity", "Picks the product a page shows rather than filtering people. Autopilot has no export yet."],
    ["Credit cost", "Recorded daily USD cost only. Billing, session, Azure and entitlement views must not be added to it."],
    ["Assisted hours", "Copilot hours come from the export. For each use case, frequency × completion rate × AI contribution × human minutes ÷ 60 yields assisted hours. Multiply by that use case’s hourly rate to estimate value."],
    ["Readiness", "The same identifier must appear in both activity sources. Unknown licence status is not an unlicensed person. A missing match is not evidence of non-use."],
    ["Governance", "Configuration and activity have separate scopes. An inventory row does not prove usage, compliance or inactivity."],
];

function analysisFor(page: Exclude<Page, keyof typeof resources | "overview">, product?: Product): Analysis {
    if (page === "adoption") return product ?? "copilot";
    if (page === "value") return (product && valueAnalyses[product]) ?? "cases";
    return supporting[page];
}

function Activity({ page, product }: { page: Page; product?: Product }) {
    const { filters, setFilters } = useFilterContext();
    const result = useSummaryQuery(exportSummary);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    const row = result.row;
    if (!row && result.loaded) return <p role="status">No activity summary returned for this selection.</p>;
    if (page === "definitions" || page === "health") return null;
    const analysis = page === "overview" ? "copilot" : analysisFor(page, product);
    const start: Dimension = page === "governance" ? "Publisher" : analyses[analysis].groups[0];
    const choices = page === "adoption" && !product ? productKeys : undefined;
    return <>
        {row ? <Band row={row} page={page} product={product} /> : <QueryLoading className="min-h-[96px]" />}
        {page === "overview" ? <Overview row={row} product={product} /> : <>
            <Breakdown key={`${analysis}-${product ?? "all"}`} initial={analysis} group={start} page={page}
                threshold={readNumber(row, "[Threshold]")} choices={choices}
                onGroup={(value, column) => setFilters(current => ({ ...current, orgAttribute: column, organizations: [value] }))} />
        </>}
        {row && <footer>
            <span>{prettyDate(row["[Data From]"])} – {prettyDate(row["[Data To]"])} · Groups of {format(row["[Threshold]"])}+ · — unavailable or withheld</span>
            <a href={dashboardLink("health", filters)}>Last load: {prettyDate(row["[Loaded]"])}</a>
        </footer>}
    </>;
}

export default function Dashboard({ hash }: { hash: string }) {
    const { isDark, toggleTheme } = useThemeContext();
    const { page, filters } = dashboardLocation(hash);
    const product = audienceProducts[filters.audience];
    const shown = page === "adoption" || page === "overview" || page === "value" ? product : undefined;
    const config = runtimeConfig();
    const inventory = config.modules?.resourceGraph && isConnectionConfigured(config.semanticModels, "vl");
    const [showInventory, setShowInventory] = useState(false);
    const snapshot = page === "governance" && inventory && showInventory;
    const global = page === "health" || page === "definitions" || snapshot;
    const applicable = global ? NONE : dashboardFilters(page, filters.audience);
    const nav = (items: Partial<Record<Page, string>>) => Object.keys(items).map(id => {
        const target = id as Page;
        return <a key={target} href={dashboardLink(target, filters)} aria-current={page === target ? "page" : undefined}>{pages[target]}</a>;
    });
    const stage = detailStages[page === "adoption" && product ? product : page] ?? "overview";
    return <DashboardFilters page={page} state={filters} applicable={applicable}>
        <div className="dh-dashboard">
            <aside>
                <div className="dh-brand"><i aria-hidden /><b>DataHub App</b>
                    <button onClick={toggleTheme} aria-label={isDark ? "Light mode" : "Dark mode"}>{isDark ? <Sun size={16} /> : <Moon size={16} />}</button>
                </div>
                <nav aria-label="Analytics">{nav(sections)}<hr />
                    {nav(resources)}<a href={`#/a365/a365-${stage}?${filterParams(filters)}`}>Detailed reports →</a>
                </nav>
            </aside>
            <main key={page} data-page={page}>
                <header><div><h1>{pages[page]}</h1>
                    <p>{page === "adoption" && product ? productDescriptions[product] : descriptions[page]}</p></div>
                    {applicable.includes("audience") && <div className="dh-filters"><ActivityFilter labels={audienceLabels} /></div>}</header>
                {applicable.length > 0 && <div className="dh-filters">
                    <FilterBar destinationLabel={pages[page]} omit={["audience"]} />
                </div>}
                {page === "governance" && (inventory ? <button className="dh-switch" onClick={() => setShowInventory(!showInventory)}>
                    {snapshot ? "Return to filtered activity" : "View workspace configuration (unfiltered)"}</button> :
                    <p>Agent configuration isn’t connected. Only export activity is shown.</p>)}
                {page === "definitions" ? <section>{notes.map(([title, text]) => <div key={title} className="dh-note"><h2>{title}</h2><p>{text}</p></div>)}</section>
                    : global ? <SourceTable inventory={!!snapshot} /> : <Activity page={page} product={shown} />}
            </main>
        </div>
    </DashboardFilters>;
}
