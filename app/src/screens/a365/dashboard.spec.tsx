// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as queries from "@/hooks/use-table-query";
import * as modelQueries from "@/hooks/use-semantic-model-query";
import * as runtime from "@/lib/runtime-config";
import { ThemeContext } from "@/hooks/theme.context";
import { useCssTheme } from "@microsoft/fabric-visuals";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { breakdownGroups, exploreQuery, exportTrendHeatmap } from "@/queries/a365/explore";
import { creditsServices } from "@/queries/a365/credits-services";
import sourceRows from "@/queries/a365/credits-services.rows.json";
import groups from "@/queries/a365/credits-by-group.rows.json";
import weekly from "@/queries/a365/credits-weekly.rows.json";
import activity from "@/queries/consumption/__fixtures__/cowork-weekly.rows.json";
import { a365DailyCost, a365OptionalEnrichment, assetInventory, observations } from "@/queries/a365";
import Dashboard, { dashboardFilters, dashboardLink, dashboardLocation } from "./dashboard";
import { AgentAssets } from "./dashboard-assets";
import { Heatmap, Timeline } from "./dashboard-visuals";
import { Breakdown, DisplayTable } from "./explorer";
import { personTable } from "./dashboard-expand";

vi.mock("@/components/vega-visual", () => ({
    VegaVisual: ({ label, data, chromeless }: { label: string; data: DataTable; chromeless?: boolean }) => (
        <figure aria-label={label} data-chromeless={chromeless}>{data.rows.length}</figure>
    ),
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Themed({ children }: { children: React.ReactNode }) {
    const theme = useCssTheme();
    return <ThemeContext.Provider value={{ theme, isDark: false, toggleTheme: vi.fn() }}>{children}</ThemeContext.Provider>;
}

function CostView({ onGroup, threshold }: { onGroup: (name: string, column: string) => void; threshold: number }) {
    return <Themed><Breakdown initial="cost" group="Organisation" page="consumption-overview" onGroup={onGroup} threshold={threshold} /></Themed>;
}

describe("Export dashboard", () => {
    it("keeps the filters across pages, quotes org labels and opens old product pages on Adoption", () => {
        const { page, filters } = dashboardLocation('#/dashboard/overview?org=A%22B%26C&from=2026-11-01&to=2026-11-28&licence=licensed');
        expect(page).toBe("overview");
        const drill = dashboardLocation(dashboardLink("value", filters));
        expect(drill).toEqual({ page: "value", stage: "estimated-value", filters });
        expect(dashboardLocation(dashboardLink("value", filters, "cost-vs-value"))).toEqual({ page: "value", stage: "cost-vs-value", filters });
        expect(dashboardLocation("#/dashboard/value/unknown").stage).toBe("estimated-value");
        expect(dashboardLocation("#/dashboard/cost")).toMatchObject({ page: "consumption", stage: "consumption-overview" });
        expect(dashboardLocation("#/dashboard/fit")).toMatchObject({ page: "opportunities", stage: "model-fit" });
        expect(dashboardLocation("#/dashboard/readiness")).toMatchObject({ page: "opportunities", stage: "licence-readiness" });
        expect(dashboardLocation("#/dashboard/definitions")).toMatchObject({ page: "help", stage: "glossary" });
        expect(dashboardLocation("#/dashboard/appendix/glossary/idle-share")).toMatchObject({ page: "help", stage: "glossary", term: "idle-share" });
        expect(dashboardLocation("#/dashboard/value/task-breakdown")).toMatchObject({ page: "use-cases", stage: "cases" });
        expect(dashboardLocation("#/dashboard/leaderboards/leaderboard")).toMatchObject({ page: "adoption", stage: "groups" });
        expect(dashboardLocation("#/dashboard/leaderboards/agents")).toMatchObject({ page: "use-cases", stage: "agents" });
        expect(dashboardLocation("#/dashboard/optimise/idle-licenses")).toMatchObject({ page: "opportunities", stage: "idle-licenses" });
        expect(dashboardLocation("#/dashboard/optimise/cowork-fit?org=Sales")).toMatchObject({
            page: "adoption", stage: "adoption", filters: { audience: "cowork", organizations: ["Sales"] },
        });
        expect(dashboardLocation("#/dashboard/expand/overlap")).toMatchObject({ page: "opportunities", stage: "overlap" });
        expect(drill.filters.organizations).toEqual(['A"B&C']);
        expect(dashboardLocation("#/dashboard/github?org=Sales")).toMatchObject({
            page: "adoption", stage: "adoption", filters: { audience: "code", organizations: ["Sales"] },
        });
        expect(dashboardLocation("#/dashboard/unknown").page).toBe("overview");
    });

    it("keeps extra org filters across the dashboard's links", () => {
        const filters = { ...dashboardLocation("#/dashboard/overview?org=Sales").filters, orgFilters: { FunctionType: ["R&D", "Ops"] } };
        const hash = dashboardLink("use-cases", filters, "cases");
        expect(dashboardLocation(hash)).toEqual({ page: "use-cases", stage: "cases", filters });
        expect(dashboardLocation("#/dashboard/overview?of.FunctionType=").filters).not.toHaveProperty("orgFilters");
    });

    it("offers Activity only where it picks a product, and agent filters only on agent views", () => {
        expect(dashboardFilters("adoption", "all")).toContain("audience");
        expect(dashboardFilters("adoption", "all")).not.toContain("agentTypes");
        expect(dashboardFilters("adoption", "agents")).toEqual(expect.arrayContaining(["audience", "agentTypes", "agentNames"]));
        expect(dashboardFilters("consumption", "all")).toEqual(["dateRange", "organizations", "licence"]);
        expect(dashboardFilters("adoption", "agents", "activation")).toEqual(["dateRange", "organizations", "licence"]);
        expect(dashboardFilters("value", "all", "estimated-value")).toContain("audience");
        expect(dashboardFilters("use-cases", "all", "cases")).toContain("audience");
        expect(dashboardFilters("use-cases", "all", "cases")).not.toContain("agentNames");
        expect(dashboardFilters("use-cases", "agents", "cases")).toContain("agentNames");
        expect(dashboardFilters("adoption", "all", "groups")).toEqual(["dateRange", "organizations", "licence"]);
        expect(dashboardFilters("value", "all", "cost-vs-value")).not.toContain("audience");
        expect(dashboardFilters("opportunities", "all", "model-fit")).toContain("agentTypes");
        expect(dashboardFilters("opportunities", "all", "idle-licenses")).not.toContain("agentTypes");
        expect(dashboardFilters("help", "all")).toEqual([]);
        expect(dashboardFilters("governance", "all")).not.toContain("audience");
        expect(dashboardFilters("health", "all")).toEqual([]);
        expect(dashboardFilters("opportunities", "all", "licence-readiness")).toEqual(["dateRange", "organizations"]);
        expect(dashboardFilters("opportunities", "all", "cowork-readiness")).toEqual(["dateRange", "organizations", "licence"]);
        expect(dashboardLocation("#/dashboard/leaderboards/assets")).toMatchObject({ page: "use-cases", stage: "assets" });
        expect(dashboardFilters("use-cases", "all", "assets")).toEqual(["dateRange", "organizations", "licence", "agentTypes", "agentNames"]);
    });

    it("counts same-name agent copies as possible duplicates, not Autopilot copies, and shows the agents behind a use case", () => {
        const names = (list: string[]) => list.map(name => ({ name }));
        const inventory: DataTable = {
            columns: names(["Asset", "Type", "Built by", "Published from", "Copies", "Copies used", "People", "Sessions"]),
            rows: [["Autopilot (Frontier)", "Autopilot", "Microsoft", "", 386, 386, 736, 6016],
                ["Learning", "Agent", "Microsoft", "Store", 2, 2, 79, 300], ["Researcher", "Agent", "Microsoft", "Store", 1, 1, 400, 900]],
        };
        const useCases: DataTable = {
            columns: names(["Use case", "Agent", "People", "Attributed sessions", "Share of use case"]),
            rows: [["Summarising", "Researcher", 40, 120, 0.6], ["Summarising", "Learning", 10, 30, 0.15], ["Drafting", "Learning", 8, 400, 0.9]],
        };
        vi.spyOn(queries, "useTableQuery").mockImplementation(source => ({
            table: source.query === assetInventory.query ? inventory : useCases, error: undefined, isLoading: false, refetch: vi.fn(),
        }));
        vi.spyOn(queries, "useSummaryQuery").mockReturnValue({
            row: { "[First]": "2026-12-02", "[Earlier To]": "2026-12-06", "[Later From]": "2026-12-07", "[Last]": "2026-12-12",
                "[Autopilot People]": 736, "[Unlisted People]": 149, "[Unlisted Share]": 0.0073 },
            loaded: true, error: undefined, refetch: vi.fn(),
        });
        render(<AgentAssets cowork={<p>Cowork skill use</p>} />);
        const figures = within(screen.getByRole("region", { name: "Key figures" }));
        expect(figures.getByText("Agents in use").closest("div")?.querySelector("strong")?.textContent).toBe("2");
        expect(figures.getByText("Possible duplicates").closest("div")?.querySelector("strong")?.textContent).toBe("1");
        expect(figures.getByText("0.7% of agent sessions")).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: "Possible duplicates" }));
        const listed = within(screen.getByRole("table", { name: "Agent and Autopilot inventory" })).getAllByRole("rowheader");
        expect(listed.map(row => row.textContent)).toEqual(["Learning"]);

        expect(screen.getAllByRole("option").slice(1).map(option => option.textContent)).toEqual(["Drafting", "Summarising"]);
        fireEvent.change(screen.getByRole("combobox", { name: "Use case" }), { target: { value: "Summarising" } });
        const behind = within(screen.getByRole("table", { name: "Agents behind Summarising" }));
        expect(behind.queryByRole("button", { name: /^Use case/ })).toBeNull();
        expect(behind.getAllByRole("rowheader").map(row => row.textContent)).toEqual(["Researcher", "Learning"]);
        expect(screen.getByText(/account for 75% of this use case/)).toBeTruthy();
        expect(screen.getByText("Cowork skill use")).toBeTruthy();
    });

    it("sorts the asset tables by reach once their data loads", () => {
        const names = (list: string[]) => list.map(name => ({ name }));
        const tables: Record<string, DataTable | undefined> = {};
        vi.spyOn(queries, "useTableQuery").mockImplementation(source => ({
            table: tables[source.query === assetInventory.query ? "inventory" : "cases"], error: undefined, isLoading: false, refetch: vi.fn(),
        }));
        vi.spyOn(queries, "useSummaryQuery").mockReturnValue({ row: undefined, loaded: false, error: undefined, refetch: vi.fn() });
        const view = render(<AgentAssets cowork={null} />);
        tables.inventory = { columns: names(["Asset", "Type", "Copies", "People"]), rows: [["Analyst", "Agent", 1, 22], ["Researcher", "Agent", 1, 400]] };
        tables.cases = { columns: names(["Use case", "Agent", "People", "Attributed sessions"]), rows: [["Drafting", "Analyst", 8, 40], ["Summarising", "Researcher", 9, 400]] };
        view.rerender(<AgentAssets cowork={null} />);
        const rowsOf = (name: string) => within(screen.getByRole("table", { name })).getAllByRole("rowheader").map(row => row.textContent);
        expect(rowsOf("Agent and Autopilot inventory")).toEqual(["Researcher", "Analyst"]);
        expect(rowsOf("Agents behind each use case")).toEqual(["Summarising", "Drafting"]);
    });

    it("lists ranked people first with the whole-list count dropped", () => {
        const table = personTable({ columns: ["Rank", "User", "Priority Score", "Total"].map(name => ({ name })), rows: [[1, "p1", 80, 1200]] });
        expect(table.columns.map(column => column.name)).toEqual(["User", "Rank", "Priority Score"]);
        expect(table.rows).toEqual([["p1", 1, 80]]);
    });

    it("adds a stage for each installed optional module and keeps dashboard filters off it", () => {
        expect(dashboardLocation("#/dashboard/governance/defender").stage).toBe("");
        expect(dashboardLocation("#/dashboard/consumption/azure-ai").stage).toBe("consumption-overview");
        const config = runtime.runtimeConfig();
        const modules = { m365Activity: false, agent365: true, productFeedback: false, consumption: false, agentEvaluator: false, azureAi: true, defender: true };
        vi.spyOn(runtime, "runtimeConfig").mockReturnValue({ ...config, modules });
        expect(dashboardLocation("#/dashboard/governance").stage).toBe("agents");
        expect(dashboardLocation("#/dashboard/governance/defender").stage).toBe("defender");
        expect(dashboardLocation("#/dashboard/governance/configuration").stage).toBe("agents");
        expect(dashboardLocation("#/dashboard/consumption/azure-ai").stage).toBe("azure-ai");
        expect(dashboardFilters("governance", "all", "agents")).toContain("agentNames");
        expect(dashboardFilters("governance", "all", "defender")).toEqual([]);
        expect(dashboardFilters("consumption", "all", "azure-ai")).toEqual([]);
    });
    it("adds installed-module figures to export views only when the module is installed and holds data", () => {
        vi.spyOn(modelQueries, "useSemanticModelQuery").mockReturnValue({ data: undefined, error: undefined, isLoading: false, refetch: vi.fn() } as never);
        vi.spyOn(queries, "useTableQuery").mockReturnValue({ table: undefined, error: undefined, isLoading: true, refetch: vi.fn() });
        const enrichmentQuery = a365OptionalEnrichment().query;
        let enrichment: Record<string, unknown> = {};
        vi.spyOn(queries, "useSummaryQuery").mockImplementation(source => ({
            row: source.query === enrichmentQuery ? enrichment : { "[Threshold]": 5 }, loaded: true, error: undefined, refetch: vi.fn(),
        }));
        const config = runtime.runtimeConfig();
        const install = (modules: Record<string, boolean>) => vi.spyOn(runtime, "runtimeConfig").mockReturnValue({ ...config, modules: modules as never });
        function Page({ hash }: { hash: string }) {
            const theme = useCssTheme();
            return <ThemeContext.Provider value={{ theme, isDark: false, toggleTheme: vi.fn() }}><Dashboard hash={hash} /></ThemeContext.Provider>;
        }
        const cost = "#/dashboard/consumption/consumption-overview";
        enrichment = { "[Azure Build Cost]": 1200, "[Azure Currency]": "USD", "[Azure Rows]": 40, "[PAYG Rows]": 0, "[Export Credits]": 900 };
        install({ azureAi: false, m365Activity: false });
        const { rerender } = render(<Page hash={cost} />);
        expect(screen.queryByRole("region", { name: "Azure billing" })).toBeNull();

        install({ azureAi: true, m365Activity: false });
        rerender(<Page hash={`${cost}?org=Sales`} />);
        const azure = screen.getByRole("region", { name: "Azure billing" });
        expect(within(azure).getByText(/^USD\. Model and build spend/)).toBeTruthy();
        expect(within(azure).getByText(/^None in these dates\. Already in the export cost/)).toBeTruthy();
        expect(azure.textContent).toContain("Organisation, licence and agent filters don’t.");

        enrichment = { "[Azure Rows]": 40, "[PAYG Rows]": 0 };
        rerender(<Page hash={cost} />);
        expect(within(screen.getByRole("region", { name: "Azure billing" })).getByText(/^Mixed currencies/)).toBeTruthy();

        enrichment = { "[Azure Rows]": 0, "[PAYG Rows]": 0 };
        rerender(<Page hash={cost} />);
        expect(screen.queryByRole("region", { name: "Azure billing" })).toBeNull();

        enrichment = { "[M365 People]": 500, "[Copilot Share]": 0.4 };
        install({ azureAi: true, m365Activity: true });
        rerender(<Page hash="#/dashboard/adoption/adoption" />);
        expect(screen.getByRole("region", { name: "Microsoft 365 reach" })).toBeTruthy();
        expect(screen.queryByRole("region", { name: "Azure billing" })).toBeNull();
        location.hash = "";
    });

    it("moves between stage tabs with the arrow, Home and End keys and keeps the filters", () => {
        vi.spyOn(modelQueries, "useSemanticModelQuery").mockReturnValue({ data: undefined, error: undefined, isLoading: false, refetch: vi.fn() } as never);
        vi.spyOn(queries, "useSummaryQuery").mockReturnValue({ row: undefined, loaded: true, error: undefined, refetch: vi.fn() });
        function Page({ hash }: { hash: string }) {
            const theme = useCssTheme();
            return <ThemeContext.Provider value={{ theme, isDark: false, toggleTheme: vi.fn() }}><Dashboard hash={hash} /></ThemeContext.Provider>;
        }
        const at = () => dashboardLocation(location.hash);
        const { rerender } = render(<Page hash="#/dashboard/adoption/activation?org=Sales" />);
        const tabs = screen.getByRole("tablist", { name: "Adoption stages" });
        expect(within(tabs).getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Reach", "Activation", "Habits", "Weekly trend", "By group"]);
        const selected = within(tabs).getByRole("tab", { selected: true });
        expect(selected.textContent).toBe("Activation");
        expect(within(tabs).getAllByRole("tab").map(tab => tab.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
        expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(selected.id);
        expect(screen.getByRole("link", { name: "Next: Use cases" }).getAttribute("href")).toMatch(/^#\/dashboard\/use-cases\?.*org=Sales/);
        fireEvent.keyDown(selected, { key: "ArrowRight" });
        expect(at()).toMatchObject({ page: "adoption", stage: "habit-formation", filters: { organizations: ["Sales"] } });
        expect(document.activeElement?.textContent).toBe("Habits");
        rerender(<Page hash={location.hash} />);
        fireEvent.keyDown(screen.getByRole("tab", { selected: true }), { key: "End" });
        expect(at().stage).toBe("groups");
        rerender(<Page hash={location.hash} />);
        fireEvent.keyDown(screen.getByRole("tab", { selected: true }), { key: "ArrowRight" });
        expect(at().stage).toBe("adoption");
        rerender(<Page hash={location.hash} />);
        fireEvent.keyDown(screen.getByRole("tab", { selected: true }), { key: "ArrowLeft" });
        expect(at().stage).toBe("groups");
        fireEvent.keyDown(screen.getByRole("tab", { selected: true }), { key: "Home" });
        expect(at()).toMatchObject({ stage: "adoption", filters: { organizations: ["Sales"] } });
        location.hash = "";
    });

    it("withholds an activation rate above 100% because active use includes unlicensed people", () => {
        vi.spyOn(modelQueries, "useSemanticModelQuery").mockReturnValue({ data: undefined, error: undefined, isLoading: false, refetch: vi.fn() } as never);
        vi.spyOn(queries, "useTableQuery").mockReturnValue({ table: undefined, error: undefined, isLoading: true, refetch: vi.fn() });
        const summary = vi.spyOn(queries, "useSummaryQuery");
        function Page() {
            const theme = useCssTheme();
            return <ThemeContext.Provider value={{ theme, isDark: false, toggleTheme: vi.fn() }}><Dashboard hash="#/dashboard/adoption/activation" /></ThemeContext.Provider>;
        }
        const rate = () => screen.getByText("Activation rate").closest("div")!;
        summary.mockReturnValue({ row: { "[Enabled]": 100, "[Copilot]": 120 }, loaded: true, error: undefined, refetch: vi.fn() });
        const { rerender } = render(<Page />);
        expect(within(rate()).getByRole("link", { name: "Activation rate" }).getAttribute("href")).toMatch(/^#\/dashboard\/help\/glossary\/activation-rate/);
        expect(within(rate()).getByText("Active includes unlicensed use")).toBeTruthy();
        expect(within(rate()).queryByText(/%/)).toBeNull();
        summary.mockReturnValue({ row: { "[Enabled]": 100, "[Copilot]": 80 }, loaded: true, error: undefined, refetch: vi.fn() });
        rerender(<Page />);
        expect(within(rate()).getByText("Active ÷ enabled people")).toBeTruthy();
        expect(rate().querySelector("strong")!.textContent).toContain("80");
    });

    it("shades heatmap cells by their share of the busiest week and keeps the latest twelve weeks", () => {
        const weeks = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(2026, 8, 7 + i * 7)).toISOString().slice(0, 19));
        const row = (org: string | null, week: string, agents: number | null) => [org, week, 1, agents, null, null, null];
        const rows = [
            ...weeks.map((week, i) => row("Sales", week, i === 12 ? 40 : 20)),
            row("Ops", weeks[12], 10), row(null, weeks[12], 20), row("Ops", weeks[11], null), row("Old", weeks[0], 90),
        ];
        vi.spyOn(queries, "useTableQuery").mockReturnValue({
            table: { columns: Object.values(exportTrendHeatmap.columnMetadata!), rows }, error: undefined, isLoading: false, refetch: vi.fn(),
        });
        render(<Heatmap column="Agents" />);
        const table = screen.getByRole("table");
        expect(within(table).getAllByRole("columnheader")).toHaveLength(13);
        expect(within(table).getAllByRole("rowheader").map(cell => cell.textContent)).toEqual(["Sales", "Not mapped", "Ops"]);
        expect(table.closest("section")!.dataset.experience).toBe("agents");
        const [sales, , ops] = within(table).getAllByRole("row").slice(1).map(tr => [...tr.querySelectorAll("td")]);
        const shade = (cell: HTMLElement) => cell.getAttribute("style") ?? "";
        expect(shade(sales.at(-1)!)).toContain("--heat: 1");
        expect(shade(sales[0])).toContain("--heat: 0.5");
        expect(shade(ops.at(-1)!)).toContain("--heat: 0.25");
        expect(ops.at(-2)!.textContent).toBe("—");
        expect(shade(ops.at(-2)!)).toBe("");
    });

    it("allows only compatible dimensions and substitutes the projected key too", () => {
        expect(() => exploreQuery("copilot", "Model")).toThrow();
        const query = exploreQuery("models", "Week").query;
        expect(query).toContain(`"Group", 'Calendar'[Week Start]`);
        expect(query).not.toContain("'a365_agent_billed_day'[Model]");
        const fit = exploreQuery("fit", "AI model").query;
        expect(fit).toContain(`"Group", 'a365_model_fit_day'[AI_Model]`);
        expect(fit).not.toContain("'a365_model_fit_day'[Session_Model_Tier]");
        expect(exploreQuery("fit", "Organisation").query).toContain(`"Group", 'a365_person_map'[Organization]`);
        const autopilot = exploreQuery("autopilot", "Agent").query;
        expect(autopilot).toContain(`SEARCH ( "Autopilot"`);
        expect(autopilot).toContain(`'a365_agent_dim'[CreatorType] = "Microsoft"`);
        expect(autopilot).toContain(`'a365_agent_dim'[AgentName]`);
        expect(autopilot).not.toContain("'a365_person_map'[Organization]");
    });

    it("lists people only when the install allows it, from export columns, withheld whole below the group size", () => {
        const config = runtime.runtimeConfig();
        expect(breakdownGroups("copilot")).not.toContain("Person");
        expect(() => exploreQuery("copilot", "Person")).toThrow();
        vi.spyOn(runtime, "runtimeConfig").mockReturnValue({ ...config, modules: { ...config.modules, personDetail: true } } as never);
        expect(breakdownGroups("copilot")).toContain("Person");
        expect(breakdownGroups("cost")).not.toContain("Person");
        expect(() => exploreQuery("cost", "Person")).toThrow();
        const { query, columnMetadata } = exploreQuery("copilot", "Person");
        expect(query).toContain("VAR __all =");
        expect(query).toContain("TOPN ( 1000");
        expect(query).toContain("COUNTROWS ( __all ) >= __threshold");
        expect(query).toContain(`"Group", 'a365_person_map'[PersonId]`);
        expect(query).not.toContain("[Copilot Actions]");
        expect(columnMetadata?.["[Group]"]?.displayName).toBe("Person");
        expect(exploreQuery("autopilot", "Person").query).toContain("KEEPFILTERS ( __autopilots )");
    });

    it("filters to a group and lists its people from the row detail", () => {
        const config = runtime.runtimeConfig();
        vi.spyOn(runtime, "runtimeConfig").mockReturnValue({ ...config, modules: { ...config.modules, personDetail: true } } as never);
        const table = (group: "Organisation" | "Person", rows: unknown[][]) =>
            ({ columns: Object.values(exploreQuery("copilot", group).columnMetadata!), rows }) as DataTable;
        const orgs = table("Organisation", [["Sales", 20, 500, 200, 80], ["Ops", 10, 300, 100, 40]]);
        const people = table("Person", [["p1", 50, 20, 4], ["p2", 30, 10, 2]]);
        vi.spyOn(queries, "useTableQuery").mockImplementation(source => ({
            table: source.query.includes("VAR __all") ? people : orgs, error: undefined, isLoading: false, refetch: vi.fn(),
        }));
        const choose = vi.fn();
        render(<Themed><Breakdown initial="copilot" group="Organisation" page="explore" onGroup={choose} /></Themed>);
        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        fireEvent.click(screen.getByRole("button", { name: "Sales" }));
        fireEvent.click(screen.getByRole("button", { name: "See people in this group" }));
        expect(choose).toHaveBeenCalledWith("Sales", "Organization");
        expect((screen.getByRole("combobox", { name: "Break down by" }) as HTMLSelectElement).value).toBe("Person");
        expect(screen.queryByRole("button", { name: "Table" })).toBeNull();
        expect(screen.getByRole("table", { name: "Copilot Chat by Person" }).textContent).toContain("p1");
        expect(screen.getByText(/Listed only when the selection holds at least the minimum group size/)).toBeTruthy();
    });

    it("opens with chart rankings, keeps the whole table available and only plots publishable dates", () => {
        const many = [...groups, ...groups.map(row => ({ ...row, "[Group]": `${row["[Group]"]} East`, "[Total Cost]": row["[Total Cost]"] / 1000 }))];
        const groupsTable = {
            columns: Object.values(exploreQuery("cost", "Organisation").columnMetadata),
            rows: many.map(row => [row["[Group]"], row["[Users]"], row["[Total Cost]"], row["[Credits]"],
                row["[Limited Users]"], row["[Observed Exceedance Users]"] || null]),
        };
        const dates = {
            columns: Object.values(a365DailyCost().columnMetadata),
            rows: weekly.map(row => [row["[Week Start]"], row["[Cost]"], row["[Active Users]"]]),
        };
        vi.spyOn(queries, "useTableQuery").mockImplementation(source => ({
            table: source.query === a365DailyCost().query ? dates : groupsTable,
            error: undefined, isLoading: false, refetch: vi.fn(),
        }));
        const choose = vi.fn();
        const count = weekly[0]["[Active Users]"];
        const { rerender } = render(<CostView onGroup={choose} threshold={count + 1} />);
        expect(screen.queryByRole("table")).toBeNull();
        expect(screen.queryByRole("figure")).toBeNull();
        expect(screen.getByText(/No dates meet/)).toBeTruthy();
        rerender(<CostView onGroup={choose} threshold={count} />);
        const plot = screen.getByRole("figure", { name: "Daily credit cost" });
        expect(plot.textContent).toBe(String(dates.rows.length));
        expect(plot.getAttribute("data-chromeless")).toBe("true");
        const ranks = screen.getByRole("group", { name: "Cost (USD) by organisation" });
        const target = within(ranks).getAllByRole("button")[1];
        fireEvent.click(target);
        const details = screen.getByRole("region", { name: "Selected breakdown" });
        const label = target.firstElementChild?.textContent;
        expect(details.textContent).toContain(label);
        const credits = groupsTable.rows.find(row => row[0] === label)![3] as number;
        expect(within(details).getByText("Credits").nextElementSibling?.textContent)
            .toBe(new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(credits));
        fireEvent.click(within(details).getByRole("button", { name: "Filter to group" }));
        expect(choose).toHaveBeenCalledWith(label, "Organization");
        expect(within(ranks).getAllByRole("button")).toHaveLength(many.length);
        expect(screen.getByText(`Scroll to see all ${many.length}`)).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Next results" })).toBeNull();
        fireEvent.change(screen.getByLabelText("Compare metric"), { target: { value: "People" } });
        expect(screen.getByRole("group", { name: "People by organisation" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(11);
        expect(screen.getByRole("button", { name: "Export CSV" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Charts" }));
        expect(screen.queryByRole("table")).toBeNull();
    });

    it("does not substitute another week's reading for a withheld selection", () => {
        const [withheld, ...published] = observations(activity.map(row => [row["[Week Start]"], row["[Active Users]"]]), 1);
        function Trend() {
            const theme = useCssTheme();
            return <ThemeContext.Provider value={{ theme, isDark: false, toggleTheme: vi.fn() }}>
                <Timeline title="Active people" points={published} selected={withheld.time} />
            </ThemeContext.Provider>;
        }
        render(<Trend />);
        expect(screen.getByText("—")).toBeTruthy();
        expect(screen.getByRole("option", { selected: true }).textContent).toContain("unavailable");
    });

    it("keeps the selected detail tied to a visible aggregate and clears it on search", () => {
        const metadata = creditsServices({ lens: "cost" }).columnMetadata;
        const table = { columns: Object.keys(sourceRows[0]).map(key => metadata[key]), rows: sourceRows.map(row => Object.values(row)) };
        render(<DisplayTable title="Services" result={{ table, refetch: vi.fn(), isLoading: false, error: undefined }} />);
        const service = screen.getByRole("button", { name: sourceRows[0]["[Service]"] });
        fireEvent.click(service);
        const detail = screen.getByRole("region", { name: "Row detail" });
        expect(service.closest("tr")?.nextElementSibling).toBe(detail.closest("tr"));
        expect(detail.textContent).toContain(sourceRows[0]["[Cost]"].toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }));
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: sourceRows[1]["[Service]"] } });
        expect(screen.queryByRole("region", { name: "Row detail" })).toBeNull();
        expect(screen.queryByRole("button", { name: sourceRows[0]["[Service]"] })).toBeNull();
    });

    it("reveals rows in steps and collapses back to the first ten", () => {
        const metadata = creditsServices({ lens: "cost" }).columnMetadata;
        const columns = Object.keys(sourceRows[0]).map(key => metadata[key]);
        const rows = Array.from({ length: 40 }, (_, i) => Object.values({ ...sourceRows[0], "[Service]": `Service ${i + 1}` }));
        render(<DisplayTable title="Services" result={{ table: { columns, rows }, refetch: vi.fn(), isLoading: false, error: undefined }} />);
        const bodyRows = () => screen.getByRole("table").querySelectorAll("tbody tr").length;
        expect(bodyRows()).toBe(10);
        fireEvent.click(screen.getByRole("button", { name: "Show 25 more" }));
        expect(bodyRows()).toBe(35);
        expect(screen.getByText("Showing 35 of 40")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Show 5 more" }));
        expect(bodyRows()).toBe(40);
        fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
        expect(bodyRows()).toBe(10);
    });
});
