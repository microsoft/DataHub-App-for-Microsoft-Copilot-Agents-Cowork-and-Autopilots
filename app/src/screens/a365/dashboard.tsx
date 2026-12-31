// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type SetStateAction } from "react";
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
import { A365_DASHBOARD, notApplied, withRules } from "@/lib/filter-profiles";
import { isTenantDefaultRange, withOrgFilters, type Audience, type FilterKey, type FilterState } from "@/lib/filters";
import { formatKpi } from "@/lib/format-kpi";
import { fitFontSize } from "@/lib/kpi-fit";
import { describeOrgAttribute } from "@/lib/org-attribute";
import { filterParams, parseHash } from "@/lib/route";
import { runtimeConfig } from "@/lib/runtime-config";
import { readNumber, readText, type SummaryRow } from "@/lib/summary-row";
import { downloadTableCsv } from "@/lib/table-csv";
import { toFilterOptions, toOrgValues } from "@/queries/filters";
import { a365AgentConfiguration, a365AgentQuality, a365AzureResources, a365DailyCost, a365Insights,
    a365OptionalEnrichment, a365OptionalSummary, a365ShadowAiTools, a365Sources, a365SpendCap, a365Stages, a365Weekly, analyses,
    exportFilterOptions, exportOrgValues, exportSummary, observations, type Analysis, type Dimension } from "@/queries/a365";
import { Breakdown, DisplayTable } from "./explorer";
import { KeyInsights } from "./dashboard-insights";
import { ExpandReadiness } from "./dashboard-expand";
import { AgentAssets } from "./dashboard-assets";
import { AssumptionsPage, hourlyRate, ProductTasks, rateInput, useAssistedHours, UseCaseBand, useValueSettings, ValueMetrics,
    ValueSettingsProvider } from "./dashboard-assumptions";
import { format, prettyDate } from "./dashboard-format";
import { GlossaryStage, hasSection, SectionLink, TermLink } from "./dashboard-glossary";
import { dashboardLink as link, parseOrgFilters } from "./dashboard-links";
import { Concentration, ExperienceDot, ExperienceTag, Heatmap, Metric, SpecChart, Timeline, type HeatColumn } from "./dashboard-visuals";
import { experienceLabels, experiences, type Experience } from "./dashboard-experience";
import "./dashboard.css";

// Sections read as one story: who uses AI, for what, what it costs, what it's worth, where to act, and how it's governed.
const sections = {
    overview: "Overview", adoption: "Adoption", "use-cases": "Use cases", consumption: "Cost & consumption", value: "Value",
    opportunities: "Opportunities", governance: "Governance",
};
const resources = { explore: "Explore data", health: "Data health", assumptions: "Assumptions", help: "Help" };
const pages = { ...sections, ...resources };
type Page = keyof typeof pages;
const sectionOrder = Object.keys(sections) as Page[];
const stages: Partial<Record<Page, Record<string, string>>> = {
    adoption: { adoption: "Reach", activation: "Activation", "habit-formation": "Habits", "trend-heatmap": "Weekly trend", groups: "By group" },
    "use-cases": { cases: "Use cases", agents: "Agents", assets: "Agent inventory" },
    consumption: { "consumption-overview": "Copilot credits", chargeback: "Chargeback", "a365-credits": "Agent session cost",
        forecast: "Forecast", "budget-runway": "Spending caps" },
    value: { "estimated-value": "Estimated value", "cost-vs-value": "Cost vs value" },
    opportunities: { "idle-licenses": "Idle licences", "model-fit": "Model fit", "licence-readiness": "Licence readiness",
        "cowork-readiness": "Cowork readiness", overlap: "Cowork by group" },
    assumptions: { "time-per-use-case": "Time per use case", "copilot-minutes": "Copilot features", "other-assumptions": "Other assumptions" },
    help: { glossary: "Glossary", notes: "How to read" },
};
// Optional-module stages, shown only when the install records the module.
const moduleStages = ["azure-ai", "configuration", "defender", "agent-quality"];
// Earlier page and stage names still open, on the page that replaced them. `page/stage` wins over `page`;
// without a stage, a stage the new page also has is kept.
const redirects: Record<string, [Page, string?, Audience?]> = {
    cost: ["consumption"], fit: ["opportunities", "model-fit"], readiness: ["opportunities", "licence-readiness"],
    definitions: ["help", "glossary"], appendix: ["help"], optimise: ["opportunities"], expand: ["opportunities"],
    leaderboards: ["adoption", "groups"], "leaderboards/agents": ["use-cases", "agents"], "leaderboards/assets": ["use-cases", "assets"],
    "value/task-breakdown": ["use-cases", "cases"], "optimise/cowork-fit": ["adoption", "adoption", "cowork"],
};
type Product = "copilot" | "agents" | "cowork" | "github" | "autopilot";
// Each export shows as its experience. Autopilots are the Microsoft-built Autopilot agents in the Agent 365 export.
const productAudiences: Record<Product, Experience> = { copilot: "copilot", agents: "agents", cowork: "cowork", github: "code", autopilot: "autopilot" };
const productKeys = Object.keys(productAudiences) as Product[];
const products = Object.fromEntries(productKeys.map(key => [key, experiences[productAudiences[key]].label])) as Record<Product, string>;
// The weekly query names each export, not its experience.
const weeklyNames: Record<Product, string> = { copilot: "Microsoft 365 Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub Copilot", autopilot: "Autopilots" };
// Activity picks the product a page shows.
const audienceProducts: Partial<Record<Audience, Product>> = { copilot: "copilot", agents: "agents", cowork: "cowork", code: "github", autopilot: "autopilot" };
const heatColumns: Record<Product, HeatColumn> = { copilot: "Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub", autopilot: "Autopilot" };

const detailAnchors: Record<string, string> = {
    "habit-formation": "adoption", "trend-heatmap": "trend", "budget-runway": "spend-cap", forecast: "cost",
    "consumption-overview": "cost", chargeback: "orgs", "a365-credits": "session-cost", "model-fit": "session-cost",
    groups: "orgs", opportunities: "orgs", "licence-readiness": "orgs", "cowork-readiness": "cowork", overlap: "orgs", agents: "agents", assets: "agents", governance: "agents",
    "azure-ai": "cost", configuration: "agents", defender: "agents", "agent-quality": "agents",
    cases: "value", "estimated-value": "value", "cost-vs-value": "value", activation: "highlights",
    "idle-licenses": "highlights", health: "sources",
};
const productAnchors: Record<Product, string> = { copilot: "concentration", agents: "agents", cowork: "cowork", github: "trend", autopilot: "agents" };
const valueAnalyses: Partial<Record<Product, Analysis>> = { copilot: "copilot", cowork: "cowork" };
// Each section header asks its question first, then says what the numbers can't show.
const descriptions: Record<Page, [string, string]> = {
    overview: ["How is AI landing?", "Use, activity and recorded spend across Copilot Chat, Agents, Cowork, Code and Autopilots."],
    adoption: ["Who is using AI, and is it sticking?", "Reach, activation and habit by experience and group. Groups below the minimum size are withheld."],
    "use-cases": ["What are people using AI for?", "Use cases, the agents behind them and the agent inventory. Attribution is from the exports, not observed outcomes."],
    consumption: ["What is it costing?", "The total comes from daily credits. Session costs explain charges, not extra spend."],
    value: ["What is it worth?", "Assisted hours estimate human effort. They are not measured savings."],
    opportunities: ["Where can you save or grow?", "Right-size seats and models, then find who to license or offer Cowork next. Observed use doesn't prove eligibility, and a cheaper model isn't proven equal."],
    governance: ["Which agents are active, and what evidence is there?", "Review active agents separately from configuration evidence. A name is not a verified identity."],
    explore: ["", "Compare a metric, select a group or open the table for all results and CSV export."],
    health: ["", "Latest refresh of each export table, across all groups and dates. A table not in this refresh keeps its earlier data."],
    assumptions: ["", "The value method and settings behind the numbers. Edits last for this session."],
    help: ["", "Definitions for every page, and how to read the numbers."],
};
const productDescriptions: Record<Product, string> = {
    copilot: "Compare people, counted actions and assisted hours in the Copilot export.",
    agents: "Only sessions with a person ID count here. Billed sessions are a separate measure.",
    cowork: "Task characteristics overlap. An output does not establish task quality.",
    github: "Acceptance is the share of suggested code completions accepted, not a measure of quality.",
    autopilot: "Microsoft-built agents named Autopilot in the Agent 365 export. They are also counted in Agents.",
};

const BASE: readonly FilterKey[] = ["dateRange", "organizations", "licence"];
const WITH_ACTIVITY: readonly FilterKey[] = [...BASE, "audience"];
const WITH_AGENTS: readonly FilterKey[] = [...BASE, "agentTypes", "agentNames"];
const ACTIVITY_AND_AGENTS: readonly FilterKey[] = [...WITH_ACTIVITY, "agentTypes", "agentNames"];
const NONE: readonly FilterKey[] = [];

/** A page's stages, with a stage for each optional module the install records. */
function stagesFor(page: Page): Record<string, string> | undefined {
    const modules = runtimeConfig().modules;
    if (page === "consumption" && modules?.azureAi) return { ...stages.consumption, "azure-ai": "Azure AI" };
    if (page !== "governance") return stages[page];
    const extra: Record<string, string> = {
        ...(modules?.resourceGraph ? { configuration: "Configuration" } : {}),
        ...(modules?.defender ? { defender: "Defender & shadow AI" } : {}),
        ...(modules?.agentEvaluator ? { "agent-quality": "Agent quality" } : {}),
    };
    return Object.keys(extra).length ? { agents: "Agent activity", ...extra } : undefined;
}

function stageList(page: Page) {
    return Object.entries(stagesFor(page) ?? {});
}

function validStage(page: Page, stage: string) {
    const list = stagesFor(page);
    return list && Object.hasOwn(list, stage) ? stage : stageList(page)[0]?.[0] ?? "";
}

/** The filters a page and stage take, as in the rest of the app: Activity only where it picks a product. */
export function dashboardFilters(page: Page, audience: Audience, stage = validStage(page, "")): readonly FilterKey[] {
    if (moduleStages.includes(stage)) return NONE;
    switch (page) {
        case "overview": return WITH_ACTIVITY;
        case "adoption":
            if (stage === "activation" || stage === "habit-formation") return BASE;
            if (stage === "trend-heatmap") return WITH_ACTIVITY;
            if (stage === "groups") return BASE;
            return audience === "agents" || audience === "autopilot" ? ACTIVITY_AND_AGENTS : WITH_ACTIVITY;
        case "use-cases":
            if (stage === "agents" || stage === "assets") return WITH_AGENTS;
            return audience === "agents" || audience === "autopilot" ? ACTIVITY_AND_AGENTS : WITH_ACTIVITY;
        case "value": return stage === "cost-vs-value" ? BASE : WITH_ACTIVITY;
        case "opportunities":
            if (stage === "model-fit") return WITH_AGENTS;
            return stage === "licence-readiness" ? BASE.filter(key => key !== "licence") : BASE;
        case "governance": case "explore": return WITH_AGENTS;
        case "consumption": return BASE;
        default: return NONE;
    }
}

/** The page, stage, glossary term and filters a hash names. The old product pages open Adoption on that activity. */
export function dashboardLocation(hash: string): { page: Page; stage: string; term?: string; filters: FilterState } {
    const [, , key = "", requested = "", term = ""] = hash.replace(/^#/, "").split("?")[0].split("/");
    const parsed = parseHash(hash).filters;
    const orgFilters = parseOrgFilters(hash);
    const filters = orgFilters ? { ...parsed, orgFilters } : parsed;
    if (Object.hasOwn(products, key)) {
        return { page: "adoption", stage: "adoption", filters: { ...filters, audience: productAudiences[key as Product] } };
    }
    const moved = redirects[`${key}/${requested}`] ?? (Object.hasOwn(redirects, key) ? redirects[key] : undefined);
    const [page, redirected, audience]: [Page, string?, Audience?] = moved ?? [Object.hasOwn(pages, key) ? key as Page : "overview"];
    const stage = validStage(page, redirected ?? requested);
    const movedFilters = audience ? { ...filters, audience } : filters;
    return stage === "glossary" && term ? { page, stage, term, filters: movedFilters } : { page, stage, filters: movedFilters };
}

export function dashboardLink(page: Page, filters: FilterState, stage = "", term = "") {
    return link(page, filters, stage, term);
}

function detailAnchor(page: Page, stage: string, product?: Product) {
    if (page === "adoption" && stage === "adoption") return product ? productAnchors[product] : "adoption";
    return detailAnchors[stage] ?? detailAnchors[page] ?? "overview";
}

const ORG_ATTRIBUTES: readonly string[] = ["Organization", "FunctionType"];
/** The dashboard writes UK English, so the Entra column reads "Organisation". */
const describeColumn = (column: string) => column === "Organization"
    ? { column, label: "Organisation", noun: "organisation", plural: "organisations" } : describeOrgAttribute(column);

/** The values of one org column, loaded once `wanted`. */
function useExportOrgValues(column: string, wanted: boolean) {
    const query = useMemo(() => exportOrgValues(column), [column]);
    const result = useSemanticModelQuery(wanted ? query : { ...query, query: "" });
    const values = useMemo(() => result.data?.status === "success" && !result.isLoading
        ? toOrgValues(result.data.table) : undefined, [result.data, result.isLoading]);
    return { values, error: result.error, refetch: result.refetch };
}

/** The filters with the org columns the model has: an unknown grouping column falls back, unknown extra ones drop. */
function knownOrgColumns(state: FilterState): FilterState {
    const column = ORG_ATTRIBUTES.includes(state.orgAttribute) ? state.orgAttribute : ORG_ATTRIBUTES[0];
    const grouped = column === state.orgAttribute ? state : { ...state, orgAttribute: column, organizations: [] };
    if (!state.orgFilters) return grouped;
    return withOrgFilters(grouped, Object.fromEntries(Object.entries(state.orgFilters)
        .filter(([key]) => ORG_ATTRIBUTES.includes(key))));
}

/** The filter bar's state lives in the hash, so a link or refresh keeps the selection. */
function DashboardFilters({ page, stage, state, applicable, children }: {
    page: Page; stage: string; state: FilterState; applicable: readonly FilterKey[]; children: ReactNode;
}) {
    const [menuOpened, setMenuOpened] = useState(false);
    const [requested, setRequested] = useState<readonly string[]>([]);
    const requestFilterChoices = useCallback(() => setMenuOpened(true), []);
    const requestOrgValues = useCallback((column: string) =>
        setRequested((current) => current.includes(column) ? current : [...current, column]), []);
    const choices = useSemanticModelQuery(exportFilterOptions);
    const options = useMemo(() => choices.data?.status === "success" ? toFilterOptions(choices.data.table) : undefined, [choices.data]);
    const filters = useMemo(() => knownOrgColumns(state), [state]);
    const column = filters.orgAttribute;
    const orgAttribute = useMemo(() => describeColumn(column), [column]);
    const wanted = (name: string) => (menuOpened && name === column) || requested.includes(name);
    // One query per column the model has, so an extra org filter's values load beside the grouping column's.
    const organisations = useExportOrgValues("Organization", wanted("Organization"));
    const functionTypes = useExportOrgValues("FunctionType", wanted("FunctionType"));
    const orgValues = column === "FunctionType" ? functionTypes.values : organisations.values;
    const extraOrgValues = useCallback((name: string) =>
        name === "FunctionType" ? functionTypes.values : name === "Organization" ? organisations.values : undefined,
    [organisations.values, functionTypes.values]);
    const setFilters = useCallback((next: SetStateAction<FilterState>) => {
        location.hash = dashboardLink(page, typeof next === "function" ? next(filters) : next, stage);
    }, [page, stage, filters]);
    const retryChoices = choices.refetch, retryOrganisations = organisations.refetch, retryFunctions = functionTypes.refetch;
    const retryOptions = useCallback(() => { retryChoices(); retryOrganisations(); retryFunctions(); },
        [retryChoices, retryOrganisations, retryFunctions]);
    const optionsError = choices.error ?? organisations.error ?? functionTypes.error;
    const value = useMemo(() => ({
        filters, setFilters, options, optionsError, retryOptions, applicable,
        orgAttribute, orgAttributes: ORG_ATTRIBUTES, orgValues, requestFilterChoices, describeOrgColumn: describeColumn,
        extraOrgValues, requestOrgValues,
    }), [filters, setFilters, options, optionsError, retryOptions, applicable, orgAttribute, orgValues, requestFilterChoices,
        extraOrgValues, requestOrgValues]);
    return <FilterContext.Provider value={value}>{children}</FilterContext.Provider>;
}

function Scenario({ row }: { row: SummaryRow }) {
    const { filters } = useFilterContext();
    const { rate, setRate } = useValueSettings();
    const { total } = useAssistedHours();
    const { rate: perHour } = hourlyRate(rate, row);
    const value = total != null && perHour ? total * perHour : undefined;
    const shown = formatKpi(value, "money", { compact: true, prefix: "$" });
    const exact = formatKpi(value, "money", { prefix: "$" });
    return <div className="dh-scenario"><b><TermLink term="Value scenario" /></b>
        <strong className="dh-money" style={{ fontSize: fitFontSize(shown, "--figure-size") }}
            title={shown === exact ? undefined : exact}><Figure shown={shown} exact={exact} /></strong>
        <small><label><input type="number" min="0" step="any" placeholder="Rate" aria-label="Hourly rate (USD)"
            value={rateInput(rate, perHour)} onChange={e => setRate(e.target.value)} />USD/hr</label>
            {" for "}{formatKpi(total, "hours", { compact: true })} assisted hours.{" "}
            <a href={dashboardLink("assumptions", filters, "time-per-use-case")}>Method</a></small></div>;
}

type View = "overview" | "products" | "cost" | "expand" | "value" | "governance" | "activation" | "costValue" | "leaders" | Product;

function Band({ row, view }: { row: SummaryRow; view: View }) {
    const number = (key: string) => readNumber(row, `[${key}]`);
    const n = (key: string) => format(number(key));
    const enabled = number("Enabled"), active = number("Copilot");
    // Active Copilot people can include unlicensed Chat use, so a rate above 100% isn't an activation rate.
    const rate = enabled && active != null ? active / enabled : undefined;
    const cost = <Metric value={number("Cost")} title="Recorded credit cost" unit="money"
        detail={number("Cost dates") ? `USD over ${n("Cost dates")} reported dates` : "No publishable daily cost"} />;
    const copilot = <Metric value={active} title="Active Copilot users" detail={`${n("Enabled")} enabled people`} experience="copilot" />;
    const agents = <Metric value={number("Sessions")} title="Agent sessions" detail={`${n("Tools")} agents with linked activity`} experience="agents" />;
    const agentUsers = <Metric value={number("Agents")} title="Agent users" detail="Distinct people in activity" experience="agents" />;
    const cowork = <Metric value={number("Cowork")} title="Active Cowork users" experience="cowork"
        detail={view === "cowork" ? `Through ${prettyDate(row["[Cowork through]"])}` : `${n("Tasks")} tasks completed`} />;
    const github = <Metric value={number("GitHub")} title="Code people" detail="People active in GitHub Copilot" experience="code" />;
    const hours = <Metric value={number("Hours")} unit="hours" title="Copilot assisted hours" detail="Reported by the export" experience="copilot" />;
    const attributed = <Metric value={number("Attributed")} title="Use case sessions" detail="Agent attribution, not completions" experience="agents" />;
    const actions = <Metric value={number("Actions")} title="Copilot actions" detail={`${n("Prompts")} Chat prompts`} experience="copilot" />;
    const bands: Record<View, ReactNode> = {
        overview: <>{copilot}{agents}{cost}</>,
        products: <>{copilot}{agentUsers}{cowork}{github}</>,
        cost: <>{cost}<Metric value={number("Credits")} title="Credits used" detail="Copilot credits, summed over the period" />
            <Metric value={number("Consumers")} title="Consuming people" detail="People who used credits in the period" /></>,
        copilot: <>{copilot}{actions}{hours}</>,
        expand: <>{copilot}{actions}{cowork}</>,
        value: <><Scenario row={row} /><ValueMetrics /></>,
        agents: <>{agents}{agentUsers}{attributed}</>,
        governance: <>{agents}{agentUsers}{attributed}</>,
        cowork: <>{cowork}<Metric value={number("Tasks")} title="Completed tasks" detail="Not distinct people" experience="cowork" />
            <Metric value={number("Scheduled")} unit="percent" title="Scheduled share" detail="Of scheduled and user-initiated tasks" experience="cowork" /></>,
        github: <>{github}<Metric value={number("Chat")} title="Chat requests" detail="User initiated" experience="code" />
            <Metric value={number("Acceptance")} unit="percent" title="Code acceptance" detail={`${n("Accepted")} accepted completions`} experience="code" /></>,
        autopilot: <><Metric value={number("Autopilot")} title="Autopilot users" experience="autopilot"
                detail={`Through ${prettyDate(row["[Autopilot through]"])}. Also in Agents`} />
            <Metric value={number("Autopilot sessions")} title="Autopilot sessions" detail="Also counted in agent sessions" experience="autopilot" />
            <Metric value={number("Autopilot agents")} title="Autopilot agents" detail="Distinct Autopilot agents with activity" experience="autopilot" /></>,
        activation: <><Metric value={enabled} title="Enabled people" detail="Copilot enabled in the period" experience="copilot" />
            <Metric value={active} title="Active Copilot users" detail="At least one active day" experience="copilot" />
            <Metric value={rate != null && rate <= 1 ? rate : undefined} unit="percent" title="Activation rate" experience="copilot"
                detail={rate != null && rate > 1 ? "Active includes unlicensed use" : "Active ÷ enabled people"} /></>,
        costValue: <>{copilot}{hours}{cost}</>,
        leaders: <>{copilot}{actions}{agentUsers}</>,
    };
    return <section className="dh-band" data-size={view === "products" || view === "value" ? 4 : 3} aria-label="Key figures">{bands[view]}</section>;
}

const insights = { ...a365Insights(), filters: A365_DASHBOARD };
/** Fewer reported days than this in either week makes the week-on-week change too noisy to show. */
const FORECAST_MIN_DAYS = 5;

/** Forecast, session and model-fit figures that only the Agent 365 exports hold. */
function InsightBand({ view }: { view: "forecast" | "sessions" | "fit" }) {
    const result = useSummaryQuery(insights);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    const row = result.row;
    if (!row) return result.loaded ? <p role="status">No figures returned for this selection.</p> : <QueryLoading className="min-h-[96px]" />;
    const number = (key: string) => readNumber(row, `[${key}]`);
    const days = number("Days This Week") ?? 0, priorDays = number("Days Prior Week") ?? 0;
    const thin = days < FORECAST_MIN_DAYS || priorDays < FORECAST_MIN_DAYS;
    return <section className="dh-band" data-size={3} aria-label="Key figures">{view === "forecast" ? <>
        <Metric value={number("Run Rate")} unit="money" title="Daily run rate"
            detail={`Average of ${format(days)} ${days === 1 ? "day" : "days"} with cost in the 7 days to ${prettyDate(row["[Data Through]"])}`} />
        <Metric value={number("Projected Month")} unit="money" title="Projected month" detail="Month to date plus the run rate" />
        <Metric value={thin ? undefined : number("Change 7 Days")} unit="percent" title="Change"
            detail={thin
                ? `Withheld: ${format(days)} days with cost against ${format(priorDays)} before. Needs ${FORECAST_MIN_DAYS} in each week.`
                : `Average daily cost: ${format(days)} days with cost against ${format(priorDays)} the week before`} />
    </> : view === "sessions" ? <>
        <Metric value={number("Session Cost")} unit="money" title="Session-level cost" detail="Attribution, not extra spend" />
        <Metric value={number("Included Share")} unit="percent" title="Included share" detail="Of session credits, included in a licence or plan" />
        <Metric value={number("Overage Credits")} title="Overage credits" detail="Session credits above included credits" />
    </> : <>
        <Metric value={number("Judged Sessions")} title="Judged sessions" detail="Model tier and work grade both known" />
        <Metric value={number("Lighter Model Share")} unit="percent" title="Lighter model may do" detail="A cheaper model may suit the work" />
        <Metric value={number("Good Match Share")} unit="percent" title="Good match"
            detail={`${format(number("Try Stronger Share"), "percent")} try stronger`} />
    </>}</section>;
}

type ModuleView = "azure" | "configuration" | "defender" | "quality";
const moduleSummary = a365OptionalSummary();
const moduleTables = {
    azure: { source: a365AzureResources(), title: "Azure AI resources", sort: 2 },
    configuration: { source: a365AgentConfiguration(), title: "Agent configuration", sort: 0 },
    defender: { source: a365ShadowAiTools(), title: "AI tools not marked Sanctioned", sort: 3 },
    quality: { source: a365AgentQuality(), title: "Agent quality", sort: 1 },
} as const;
const MODULE_NOTE = "Module-wide snapshot. Date, organisation and agent filters don’t apply.";

/** Figures from an optional module. Its tables stand alone, so dashboard filters don't reach them. */
function ModuleBand({ view }: { view: ModuleView }) {
    const result = useSummaryQuery(moduleSummary);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    const row = result.row;
    if (!row) return result.loaded ? <p role="status">No module figures returned.</p> : <QueryLoading className="min-h-[96px]" />;
    const number = (key: string) => readNumber(row, `[${key}]`);
    const date = (key: string) => prettyDate(row[`[${key}]`]);
    const currency = readText(row, "[Azure Currency]");
    const bands: Record<ModuleView, ReactNode> = {
        azure: <>
            <Metric value={number("Azure Cost")} unit={currency === "USD" ? "money" : "whole"} title="Azure AI cost"
                detail={row["[Azure From]"] == null ? "No Azure cost loaded" :                 number("Azure Cost") == null ? "Mixed currencies. See the table."
                                    : `${currency}, ${date("Azure From")} – ${date("Azure To")}`} />
            <Metric value={number("Azure Tokens")} title="Azure AI tokens" detail="Input and output tokens" />
            <Metric value={number("Foundry Resources")} title="Foundry resources"
                detail={number("Foundry Resources") == null ? "Needs the Resource Graph module" : "Latest Resource Graph snapshot"} />
        </>,
        configuration: <>
            <Metric value={number("Configured Agents")} title="Configured agents" experience="agents"
                detail={`${format(number("Environments"))} environments as of ${date("Config Snapshot")}`} />
            <Metric value={number("Quarantined Agents")} title="Quarantined agents" experience="agents" detail="Blocked in the latest snapshot" />
            <Metric value={number("Shared Tenant-wide")} title="Shared tenant-wide" experience="agents" detail="Shared with the whole organisation" />
        </>,
        defender: <>
            <Metric value={number("Shadow Tools")} title="Shadow AI tools"             detail={`${format(number("Shadow Devices"))} devices in the last 30 days`} />
                        <Metric value={number("Shadow Users")} title="Shadow AI users" detail={`A floor, not a census. Through ${date("Shadow Through")}`} />
            <Metric value={number("No Sign-in")} title="Agents without sign-in" experience="agents" detail={`Of ${format(number("Defender Agents"))} agents Defender lists`} />
        </>,
        quality: <>
            <Metric value={number("Evaluated Sessions")} title="Evaluated sessions" experience="agents" detail="Parsed agent transcripts" />
            <Metric value={number("Error Rate")} unit="percent" title="Session error rate" experience="agents" detail="Sessions with at least one error" />
            <Metric value={number("Positive Rate")} unit="percent" title="Positive feedback rate" experience="agents"
                detail={`${format(number("With Feedback"))} sessions with feedback`} />
        </>,
    };
    return <section className="dh-band" data-size={3} aria-label="Key figures">{bands[view]}</section>;
}

function ModuleTable({ view }: { view: ModuleView }) {
    const { source, title, sort } = moduleTables[view];
    const result = useTableQuery(source);
    return <section>
        <h2>{title}</h2>
        <DisplayTable result={result} title={title} initialSort={sort} />
        <small>{MODULE_NOTE}</small>
    </section>;
}

type EnrichView = "cost" | "reach" | "agents";
type EnrichModule = "azureAi" | "m365Activity" | "resourceGraph" | "agentEvaluator";
const enrichment = a365OptionalEnrichment();
const enrichModules: Record<EnrichView, readonly EnrichModule[]> = {
    cost: ["azureAi"], reach: ["m365Activity"], agents: ["resourceGraph", "agentEvaluator"],
};
const ENRICH_FILTERS = "Dates apply. Organisation, licence and agent filters don’t.";

/** Installed-module figures beside an export view. Nothing shows until the module holds data. */
function Enrichment({ view }: { view: EnrichView }) {
    const modules = runtimeConfig().modules;
    const installed = enrichModules[view].filter(name => modules?.[name]);
    return installed.length ? <EnrichmentBands installed={installed} /> : null;
}

function EnrichmentBands({ installed }: { installed: readonly EnrichModule[] }) {
    const result = useSummaryQuery(enrichment);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    const row = result.row;
    if (!row) return null;
    const number = (key: string) => readNumber(row, `[${key}]`);
    const spend = (key: string, rows: string, currency?: string) => ({
        value: number(key), unit: currency === "USD" ? "money" as const : "whole" as const,
        prefix: number(key) != null ? `${currency ?? "Currency not recorded"}. ` : number(rows) ? "Mixed currencies. See Azure AI. " : "None in these dates. ",
    });
    const build = spend("Azure Build Cost", "Azure Rows", readText(row, "[Azure Currency]"));
    const payg = spend("PAYG Billed", "PAYG Rows", readText(row, "[PAYG Currency]"));
    const groups: Record<EnrichModule, { title: string; size: number; keys: string[]; note: string; metrics: ReactNode }> = {
        azureAi: { title: "Azure billing", size: 3, keys: ["Azure Rows", "PAYG Rows"],
            note: "Azure Cost Management, in the billing currency.", metrics: <>
                <Metric value={build.value} unit={build.unit} title="Azure AI build cost"
                    detail={`${build.prefix}Model and build spend the exports don’t hold`} />
                <Metric value={payg.value} unit={payg.unit} title="Pay-as-you-go billed in Azure"
                    detail={`${payg.prefix}Already in the export cost. Reconcile, don’t add`} />
                <Metric value={number("PAYG Credits")} title="Credits billed in Azure"
                    detail={`${format(number("Export Credits"))} in the export. Timing and rates can differ`} />
            </> },
        m365Activity: { title: "Microsoft 365 reach", size: 2, keys: ["M365 People", "Copilot Share"],
            note: "Graph usage reports.", metrics: <>
                <Metric value={number("M365 People")} title="M365 active people" detail="Active in any Microsoft 365 app" />
                <Metric value={number("Copilot Share")} unit="percent" title="Copilot share of M365 active" experience="copilot"
                    detail="Copilot active people among them, by UPN or by count" />
            </> },
        resourceGraph: { title: "Agent configuration", size: 3, keys: ["Configured Agents", "Unused Agents", "No Sign-in Used", "Tenant-wide Used"],
            note: "Latest Resource Graph snapshot, matched to active agents by name. A name is not a verified identity.", metrics: <>
                <Metric value={number("Unused Agents")} title="Configured, no activity" experience="agents"
                    detail={`Of ${format(number("Configured Agents"))} configured agents`} />
                <Metric value={number("No Sign-in Used")} title="In use without sign-in" experience="agents" detail="Active agents set to no authentication" />
                <Metric value={number("Tenant-wide Used")} title="In use, shared tenant-wide" experience="agents" detail="Active agents shared with everyone" />
            </> },
        agentEvaluator: { title: "Agent quality", size: 3, keys: ["Evaluated Sessions", "Error Rate", "Positive Rate"],
            note: "Parsed agent transcripts.", metrics: <>
                <Metric value={number("Evaluated Sessions")} title="Evaluated sessions" experience="agents" detail="Sessions started in these dates" />
                <Metric value={number("Error Rate")} unit="percent" title="Session error rate" experience="agents" detail="At least one error" />
                <Metric value={number("Positive Rate")} unit="percent" title="Positive feedback rate" experience="agents" detail="Of sessions with feedback" />
            </> },
    };
    return <>{installed.filter(name => groups[name].keys.some(key => number(key))).map(name => {
        const { title, size, note, metrics } = groups[name];
        return <section key={name} className="dh-enrich" aria-label={title}>
            <h2>{title}</h2>
            <div className="dh-band" data-size={size}>{metrics}</div>
            <small>{note} {ENRICH_FILTERS}</small>
        </section>;
    })}</>;
}

const stagesSource = {
    ...a365Stages(), filters: withRules(A365_DASHBOARD, { dateRange: notApplied("adoption stages use the last full month in the source model.") }),
};
const spendCapSource = { ...a365SpendCap(), filters: A365_DASHBOARD };
const dailyCostSource = { ...a365DailyCost(), filters: A365_DASHBOARD };
const weekly = { ...a365Weekly(), filters: A365_DASHBOARD };

function weeklyPeople(result: TableResult, product: Product) {
    return observations(result.table?.rows.filter(row => row[1] === weeklyNames[product]) ?? [], 2);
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
    return <section className="dh-trend" data-experience={productAudiences[product]}>
        <div className="dh-line"><h2>Is it growing?</h2>
            {locked ? <ExperienceTag experience={productAudiences[product]} /> : <label className="dh-pick">
                <ExperienceDot experience={productAudiences[product]} />
                <select aria-label="Trend experience" value={product} onChange={e => setProduct(e.target.value as Product)}>
                    {productKeys.map(key => <option key={key} value={key}>{products[key]}</option>)}
                </select>
            </label>}
        </div>
        <Timeline key={product} title={`Weekly people using ${products[product]}`} points={points} compare={!filtered && product === "copilot"}
            experience={productAudiences[product]}
            unit={product === "github" ? "people, week of" : "active users, week of"} />
        <small>Weekly {product === "github" ? "people" : "active users"}. Weeks start Monday. Missing weeks aren’t zero.</small>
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
        autopilot: `${n("Autopilot sessions")} sessions`,
    };
    const fields = { copilot: "Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub", autopilot: "Autopilot" };
    const data = productKeys.map(key => ({
        key, people: number(fields[key]), through: readText(row, `[${fields[key]} through]`)?.slice(0, 10),
    })).sort((a, b) => (b.people ?? -1) - (a.people ?? -1));
    const max = data[0].people || 1;
    const dates = number("Cost dates");
    const summary: DataTable = {
        columns: ["Experience", "People", "Activity", "Latest reporting date"].map(name => ({ name })),
        rows: data.map(({ key, people, through }) => [products[key], people ?? null, people == null ? null : actions[key], through ?? null]),
    };
    const attention = (key: Page, title: string, detail: string, stage = "") => <a href={dashboardLink(key, filters, stage)}>
        <span><b>{title}</b><small>{detail}</small></span><ArrowRight size={17} aria-hidden />
    </a>;
    return <>
        <div className="dh-split">
            {trend}
            <section className="dh-attention"><h2>What needs attention</h2>
                {attention("health", dates ? `Cost reported on ${dates} dates` : "Daily cost unavailable", "Check coverage before comparing spend.")}
                {attention("value", number("Rate") ? "Review assisted value" : "No hourly rate configured", "See reported hours and model a scenario.", "estimated-value")}
                {readText(row, "[Cowork status]") === "missing"
                    ? attention("health", "Cowork missing from latest load", "Only earlier activity is available.")
                    : attention("opportunities", "Who to offer Cowork next", "Copilot users ranked by readiness.", "cowork-readiness")}
            </section>
        </div>
        <section className="dh-products">
            <div className="dh-line"><h2>Where it is landing</h2>
                <a href={dashboardLink("explore", filters)}>Explore data</a>
                <button onClick={() => downloadTableCsv(summary, "Experience overview")}><Download size={15} aria-hidden /> Export CSV</button>
            </div>
            <div className="dh-product-list">
                {data.map(({ key, people, through }) => <a key={key} href={dashboardLink("adoption", { ...filters, audience: productAudiences[key] })}
                    data-experience={productAudiences[key]} aria-current={key === product ? "true" : undefined}>
                    <span><ExperienceTag experience={productAudiences[key]} /><ChevronRight size={15} aria-hidden /></span>
                    <span><strong>{format(people)}</strong>{people != null && <ProductHistory result={result} product={key} />}</span>
                    <span className="dh-track" aria-hidden>{people != null && <i style={{ width: `${people / max * 100}%` }} />}</span>
                    <small>{people == null ? "Unavailable" : actions[key]}</small>
                    <small>Through {prettyDate(through)}</small>
                </a>)}
            </div>
            <small>People by experience. Bars compare reach. Lines show each experience’s own trend. People can use several. Autopilot users are also in Agents.</small>
        </section>
    </>;
}

function SourceTable() {
    const result = useTableQuery(a365Sources());
    return <section className="dh-sources">
        <h2>Business Analytics exports</h2>
        <DisplayTable result={result} title="Load history" />
    </section>;
}

const notes = [
    ["People", "Distinct export identifiers within an experience and selection. Organisational attributes do not establish a verified identity."],
    ["Coverage", "Filters select reporting dates, not individual events. A weekly record is not spread across its days. A dash means missing or withheld, not zero."],
    ["Activity", "Picks the experience a page shows: Copilot Chat, Agents, Cowork, Code or Autopilots. It doesn’t filter people. Autopilots are Microsoft-built Autopilot agents in the Agent 365 export, so they are also counted in Agents."],
    ["Credit cost", "Recorded daily USD cost only. Billing, session, Azure and entitlement views must not be added to it. Pay-as-you-go billed in Azure is part of it: reconcile, don’t add."],
    ["Assisted hours", "Copilot modelled hours + agent assisted hours + Cowork assisted hours. Copilot uses researched minutes per feature action. Agents and Cowork use Agent 365’s own minutes, completion and AI share per use case. Assumptions can change any minutes. Multiply by the hourly rate to estimate value."],
    ["Opportunities", "Idle licences counts enabled people with no Copilot activity. Model fit compares each agent session’s model tier with how heavy its work is; a lighter model isn’t proven equal. Licence readiness ranks people the Copilot export doesn’t show as Copilot-enabled by their agent, Cowork and Chat use. Cowork readiness ranks Copilot users with no Cowork activity. Cowork by group needs the same identifier in both exports. None of these proves eligibility or a missing licence."],
    ["Governance", "Configuration and activity have separate scopes. An inventory row does not prove usage, compliance or inactivity."],
    ["Optional modules", "Azure AI, Configuration, Defender and Agent quality tabs appear only when installed. Each is a module-wide snapshot that dashboard filters don’t reach. Installed modules also add figures to cost, adoption, licence readiness and agent views, where only dates apply. Azure AI cost stays in its billing currency and is never added to credit cost."],
];

function Notes({ items }: { items: readonly (readonly [string, string])[] }) {
    return <section>{items.map(([title, text]) => <div key={title} className="dh-note"><h2>{title}</h2><p>{text}</p></div>)}</section>;
}

function Tabs({ page, stage, filters }: { page: Page; stage: string; filters: FilterState }) {
    const buttons = useRef(new Map<string, HTMLButtonElement>());
    const list = stageList(page);
    const open = useCallback((id: string) => {
        location.hash = dashboardLink(page, filters, id);
        buttons.current.get(id)?.focus();
    }, [page, filters]);
    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
        const index = list.findIndex(([id]) => id === stage);
        const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: list.length - 1 };
        if (!(event.key in moves)) return;
        event.preventDefault();
        open(list[(moves[event.key] + list.length) % list.length][0]);
    };
    return <div className="dh-tabs" role="tablist" aria-label={`${pages[page]} stages`}>
        {list.map(([id, label]) => <button key={id} type="button" role="tab" id={`dh-tab-${id}`} aria-selected={id === stage}
            aria-controls="dh-stage" tabIndex={id === stage ? 0 : -1} onClick={() => open(id)} onKeyDown={onKeyDown}
            ref={element => { if (element) buttons.current.set(id, element); else buttons.current.delete(id); }}>{label}</button>)}
    </div>;
}

function Activity({ page, stage, product }: { page: Page; stage: string; product?: Product }) {
    const { filters, setFilters } = useFilterContext();
    const result = useSummaryQuery(exportSummary);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    const row = result.row;
    if (!row && result.loaded) return <p role="status">No activity summary returned for this selection.</p>;
    const band = (view: View) => row ? <Band row={row} view={view} /> : <QueryLoading className="min-h-[96px]" />;
    const breakdown = (analysis: Analysis, options: { group?: Dimension; metric?: string; choices?: readonly Analysis[]; page?: string; plain?: boolean } = {}) =>
        <Breakdown key={`${page}/${stage}/${analysis}/${product ?? "all"}`} initial={analysis}
            group={options.group ?? analyses[analysis].groups[0]} page={options.page ?? (stage || page)}
            metric={options.metric} choices={options.choices} plain={options.plain} threshold={readNumber(row, "[Threshold]")}
            onGroup={(value, column) => setFilters(current => ({ ...current, orgAttribute: column, organizations: [value] }))} />;
    const value = product && valueAnalyses[product];
    const loadingBand = <QueryLoading className="min-h-[96px]" />;
    const taskBreakdown = (): [ReactNode, ReactNode] => {
        if (filters.audience === "code") {
            return [null, <p role="status">The Code (GitHub Copilot) export has no task or use case data.</p>];
        }
        if (product === "copilot" || product === "cowork") return [row ? <ProductTasks product={product} row={row} /> : loadingBand, null];
        return [row ? <UseCaseBand row={row} /> : loadingBand, <>
            {!product && <p className="dh-aside">Showing agent use cases. Pick Copilot Chat or Cowork under Activity for theirs.</p>}
            {product === "autopilot" && <p className="dh-aside">Use cases for all agents. Autopilot rows are listed by agent name.</p>}
            {breakdown("cases", product === "autopilot" ? { group: "Agent" } : {})}</>];
    };
    const content: Record<string, () => [ReactNode, ReactNode]> = {
        overview: () => [band("overview"), <Overview row={row} product={product} />],
        "adoption/adoption": () => [band(product ?? "products"), <>
            {breakdown(product ?? "copilot", { choices: product ? undefined : productKeys, page: "adoption" })}
            {(!product || product === "copilot") && <Enrichment view="reach" />}</>],
        "adoption/activation": () => [band("activation"), breakdown("licences", { metric: "Active people" })],
        "adoption/habit-formation": () => [null, <div className="dh-pair">
            <SpecChart source={stagesSource} tone="activity" title="Adoption stages" empty="No adoption stages for this selection."
                note="Copilot-enabled people by active days in the last full month: Beginner 1–5, Developing 6–10, Habitual 11–15, Power 16 or more." />
            <Concentration />
        </div>],
        "adoption/trend-heatmap": () => [null, <Heatmap column={heatColumns[product ?? "copilot"]} />],
        "consumption/consumption-overview": () => [band("cost"), <>{breakdown("cost", { group: "Service" })}<Enrichment view="cost" /></>],
        "consumption/budget-runway": () => [band("cost"), <>
            <SpecChart source={spendCapSource} tone="spend" title="Spending cap what-if" empty="No Consumption Insights cost for this selection."
                note="Consumption Insights cost above a monthly cap per person, in the months loaded: what each cap would have held back, before any change in behaviour." />
            {breakdown("cost", { group: "Policy" })}</>],
        "consumption/chargeback": () => [band("cost"), <>{breakdown("cost", { group: "Organisation" })}<Enrichment view="cost" /></>],
        "consumption/forecast": () => [<InsightBand view="forecast" />,
            <SpecChart source={dailyCostSource} tone="spend" title="Credit run rate" empty="No daily Consumption Insights cost for this selection."
                note="Daily Consumption Insights cost in USD. The figures above project the month from the last seven days with data." />],
        "consumption/a365-credits": () => [<InsightBand view="sessions" />, breakdown("sessions", { metric: "Cost USD" })],
        "adoption/groups": () => [band("leaders"), breakdown("leaders")],
        "use-cases/cases": () => taskBreakdown(),
        "use-cases/agents": () => [band("agents"), <>{breakdown("agents", { group: "Agent" })}<Enrichment view="agents" /></>],
        "use-cases/assets": () => [null, <AgentAssets cowork={breakdown("cowork", { group: "Organisation", metric: "Skill use", plain: true })} />],
        "value/estimated-value": () => [band("value"),
            breakdown(value || "copilot", { choices: value ? undefined : ["copilot", "cowork"], page: "value", metric: "Assisted hours" })],
        "value/cost-vs-value": () => [band("costValue"), <>{breakdown("costValue")}<Enrichment view="cost" /></>],
        "opportunities/idle-licenses": () => [band("activation"), breakdown("licences", { metric: "Idle licences" })],
        "opportunities/model-fit": () => [<InsightBand view="fit" />, breakdown("fit")],
        "opportunities/licence-readiness": () => [null, <><ExpandReadiness stage="licence-readiness" /><Enrichment view="reach" /></>],
        "opportunities/cowork-readiness": () => [null, <ExpandReadiness stage="cowork-readiness" />],
        "opportunities/overlap": () => [band("expand"), breakdown("readiness")],
        governance: () => [band("governance"), <>{breakdown("agents", { group: "Publisher" })}<Enrichment view="agents" /></>],
        "governance/agents": () => [band("governance"), <>{breakdown("agents", { group: "Publisher" })}<Enrichment view="agents" /></>],
        "governance/configuration": () => [<ModuleBand view="configuration" />, <ModuleTable view="configuration" />],
        "governance/defender": () => [<ModuleBand view="defender" />, <ModuleTable view="defender" />],
        "governance/agent-quality": () => [<ModuleBand view="quality" />, <ModuleTable view="quality" />],
        "consumption/azure-ai": () => [<ModuleBand view="azure" />, <ModuleTable view="azure" />],
        explore: () => [null, breakdown("copilot", { page: "explore" })],
    };
    const [top, main] = content[stage ? `${page}/${stage}` : page]?.() ?? [null, null];
    return <>
        {top}
        <KeyInsights page={page} stage={stage} product={product} row={row} />
        {main}
        {row && <footer>
            <span>{prettyDate(row["[Data From]"])} – {prettyDate(row["[Data To]"])}. Groups of {format(row["[Threshold]"])}+. — means <TermLink term="Unavailable or withheld">unavailable or withheld</TermLink>.</span>
            <a href={dashboardLink("health", filters)}>Last load: {prettyDate(row["[Loaded]"])}</a>
        </footer>}
    </>;
}

export default function Dashboard({ hash }: { hash: string }) {
    const { isDark, toggleTheme } = useThemeContext();
    const { page, stage, term, filters } = dashboardLocation(hash);
    const product = audienceProducts[filters.audience];
    const shown = page === "adoption" || page === "overview" || page === "value" || page === "use-cases" ? product : undefined;
    const global = page === "health" || page === "assumptions" || page === "help";
    const applicable = global ? NONE : dashboardFilters(page, filters.audience, stage);
    const tabs = stageList(page).length > 1;
    const nav = (items: Partial<Record<Page, string>>) => Object.keys(items).map(id => {
        const target = id as Page;
        return <a key={target} href={dashboardLink(target, filters)} aria-current={page === target ? "page" : undefined}>{pages[target]}</a>;
    });
    const next = sectionOrder[sectionOrder.indexOf(page) + 1];
    const [question, caveat] = descriptions[page];
    const body = page === "help" ? stage === "glossary" ? <GlossaryStage target={term ?? ""} /> : <Notes items={notes as [string, string][]} />
        : page === "assumptions" ? <AssumptionsPage stage={stage} />
        : global ? <SourceTable />
        : <Activity page={page} stage={stage} product={shown} />;
    return <DashboardFilters page={page} stage={stage} state={filters} applicable={applicable}>
        <ValueSettingsProvider>
        <div className="dh-dashboard">
            <aside>
                <div className="dh-brand"><i aria-hidden /><b>DataHub App</b>
                    <button onClick={toggleTheme} aria-label={isDark ? "Light mode" : "Dark mode"}>{isDark ? <Sun size={16} /> : <Moon size={16} />}</button>
                </div>
                <nav aria-label="Analytics">{nav(sections)}<hr />
                    {nav(resources)}<a href={`#/a365/a365-${detailAnchor(page, stage, shown)}?${filterParams(filters)}`}>Detailed reports</a>
                </nav>
            </aside>
            <main key={page} data-page={page} data-stage={stage || undefined}>
                <header><div><h1>{pages[page]}</h1>
                    <p>{page === "adoption" && stage === "adoption" && product ? productDescriptions[product]
                        : <>{question && <b>{question} </b>}{caveat}</>}
                        {hasSection(page) && <> <SectionLink page={page}>Definitions</SectionLink></>}</p></div>
                    {applicable.includes("audience") && <div className="dh-filters"><ActivityFilter labels={experienceLabels} /></div>}</header>
                {applicable.length > 0 && <div className="dh-filters">
                    <FilterBar destinationLabel={pages[page]} omit={["audience"]} />
                </div>}
                {tabs && <Tabs page={page} stage={stage} filters={filters} />}
                {page === "governance" && !tabs && <div className="dh-notice">
                    <p>No governance module is installed. Only export activity is shown.</p></div>}
                {tabs ? <div role="tabpanel" id="dh-stage" aria-labelledby={`dh-tab-${stage}`}>{body}</div> : body}
                {next && next !== "overview" && <div className="dh-next">
                    <a href={dashboardLink(next, filters)} aria-label={`Next: ${pages[next]}`}><span><small>Next</small><b>{pages[next]}</b></span><ArrowRight size={18} aria-hidden /></a>
                </div>}
            </main>
        </div>
        </ValueSettingsProvider>
    </DashboardFilters>;
}
