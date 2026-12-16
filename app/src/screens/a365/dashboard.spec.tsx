// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as queries from "@/hooks/use-table-query";
import { ThemeContext } from "@/hooks/theme.context";
import { useCssTheme } from "@microsoft/fabric-visuals";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { exploreQuery } from "@/queries/a365/explore";
import { creditsServices } from "@/queries/a365/credits-services";
import sourceRows from "@/queries/a365/credits-services.rows.json";
import groups from "@/queries/a365/credits-by-group.rows.json";
import weekly from "@/queries/a365/credits-weekly.rows.json";
import activity from "@/queries/consumption/__fixtures__/cowork-weekly.rows.json";
import { a365DailyCost, observations } from "@/queries/a365";
import { dashboardFilters, dashboardLink, dashboardLocation } from "./dashboard";
import { Timeline } from "./dashboard-visuals";
import { Breakdown, DisplayTable } from "./explorer";

vi.mock("@/components/vega-visual", () => ({
    VegaVisual: ({ label, data, chromeless }: { label: string; data: DataTable; chromeless?: boolean }) => (
        <figure aria-label={label} data-chromeless={chromeless}>{data.rows.length}</figure>
    ),
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function CostView({ onGroup, threshold }: { onGroup: (name: string, column: string) => void; threshold: number }) {
    const theme = useCssTheme();
    return <ThemeContext.Provider value={{ theme, isDark: false, toggleTheme: vi.fn() }}>
        <Breakdown initial="cost" group="Organisation" page="cost" onGroup={onGroup} threshold={threshold} />
    </ThemeContext.Provider>;
}

describe("Export dashboard", () => {
    it("keeps the filters across pages, quotes org labels and opens old product pages on Adoption", () => {
        const { page, filters } = dashboardLocation('#/dashboard/overview?org=A%22B%26C&from=2026-11-01&to=2026-11-28&licence=licensed');
        expect(page).toBe("overview");
        const drill = dashboardLocation(dashboardLink("value", filters));
        expect(drill).toEqual({ page: "value", filters });
        expect(drill.filters.organizations).toEqual(['A"B&C']);
        expect(dashboardLocation("#/dashboard/github?org=Sales")).toMatchObject({
            page: "adoption", filters: { audience: "code", organizations: ["Sales"] },
        });
        expect(dashboardLocation("#/dashboard/unknown").page).toBe("overview");
    });

    it("offers Activity only where it picks a product, and agent filters only on agent views", () => {
        expect(dashboardFilters("adoption", "all")).toContain("audience");
        expect(dashboardFilters("adoption", "all")).not.toContain("agentTypes");
        expect(dashboardFilters("adoption", "agents")).toEqual(expect.arrayContaining(["audience", "agentTypes", "agentNames"]));
        expect(dashboardFilters("cost", "all")).toEqual(["dateRange", "organizations", "licence"]);
        expect(dashboardFilters("governance", "all")).not.toContain("audience");
        expect(dashboardFilters("health", "all")).toEqual([]);
    });
    it("allows only compatible dimensions and substitutes the projected key too", () => {
        expect(() => exploreQuery("copilot", "Model")).toThrow();
        const query = exploreQuery("models", "Week").query;
        expect(query).toContain(`"Group", 'Calendar'[Week Start]`);
        expect(query).not.toContain("'a365_agent_billed_day'[Model]");
    });

    it("opens with chart rankings, keeps the whole table available and only plots publishable dates", () => {
        const groupsTable = {
            columns: Object.values(exploreQuery("cost", "Organisation").columnMetadata),
            rows: groups.map(row => [row["[Group]"], row["[Users]"], row["[Total Cost]"], row["[Credits]"],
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
        const ranks = screen.getByRole("group", { name: "Cost USD by organisation" });
        const target = within(ranks).getAllByRole("button")[1];
        fireEvent.click(target);
        const details = screen.getByRole("region", { name: "Selected breakdown" });
        const label = target.firstElementChild?.textContent;
        expect(details.textContent).toContain(label);
        fireEvent.click(within(details).getByRole("button", { name: "Filter to group" }));
        expect(choose).toHaveBeenCalledWith(label, "Organization");
        fireEvent.click(screen.getByRole("button", { name: "Next results" }));
        expect(within(ranks).getAllByRole("button")).toHaveLength(groups.length - 6);
        fireEvent.change(screen.getByLabelText("Compare metric"), { target: { value: "People" } });
        expect(screen.getByRole("group", { name: "People by organisation" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Table" }));
        expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(groups.length + 1);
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
        expect(detail.textContent).toContain(sourceRows[0]["[Cost]"].toLocaleString("en-US", { style: "currency", currency: "USD" }));
        fireEvent.change(screen.getByRole("searchbox"), { target: { value: sourceRows[1]["[Service]"] } });
        expect(screen.queryByRole("region", { name: "Row detail" })).toBeNull();
        expect(screen.queryByRole("button", { name: sourceRows[0]["[Service]"] })).toBeNull();
    });
});
