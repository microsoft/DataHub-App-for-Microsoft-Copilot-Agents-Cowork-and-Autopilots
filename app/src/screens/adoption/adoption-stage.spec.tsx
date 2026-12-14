import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SummaryRow } from "@/lib/summary-row";
import { defaultFilters, type FilterState } from "@/lib/filters";
import { AdoptionStage } from "./adoption-stage";
import type { CoworkHours } from "./use-cowork-hours";
import type { TrendWeeks } from "./use-trend-weeks";

interface QueryTable {
    columns: { name: string }[];
    rows: unknown[][];
}

const state = vi.hoisted(() => ({
    row: undefined as SummaryRow | undefined,
    filters: {} as FilterState,
    loaded: true,
    error: undefined as string | undefined,
    hours: undefined as unknown as CoworkHours,
    weeks: undefined as unknown as TrendWeeks,
    /** Each query's answer, by a name only its DAX holds. */
    tables: [] as [string, QueryTable][],
}));

vi.mock("@/hooks/filter.context", () => ({
    useFilterContext: () => ({ filters: state.filters, applicable: ["licence", "audience"] }),
}));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: {} }) }));
vi.mock("./use-adoption-summary", () => ({
    useAdoptionSummary: () => ({ row: state.row, loaded: state.loaded, error: state.error }),
}));
vi.mock("./use-cowork-hours", () => ({ useCoworkHours: () => state.hours }));
vi.mock("./use-trend-weeks", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./use-trend-weeks")>()),
    useTrendWeeks: () => state.weeks,
}));
vi.mock("@/hooks/use-filtered-query", () => ({
    useFilteredQuery: (config: { query: string; columnMetadata?: unknown }) => ({
        data: {
            status: "success",
            table: state.tables.find(([name]) => config.query.includes(name))?.[1] ?? { columns: [], rows: [] },
        },
        columnMetadata: config.columnMetadata,
        isLoading: false,
    }),
}));
vi.mock("@/components/vega-visual", () => ({
    VegaVisual: ({ label, header, data }: { label: string; header?: { subtitle?: string }; data: QueryTable }) => (
        <figure
            aria-label={label}
            data-subtitle={header?.subtitle}
            data-weeks={data.rows.length}
            data-columns={data.columns.map((column) => column.name).join("|")}
        />
    ),
}));
vi.mock("@/components/filter-note", () => ({
    FilterNote: ({ reason }: { reason: string }) => <p>{reason}</p>,
}));

beforeEach(() => {
    state.filters = { ...defaultFilters, audience: "cowork" };
    state.loaded = true;
    state.error = undefined;
    state.tables = [];
    state.row = {
        "[Overall Users]": 30, "[Overall SPUW]": 4, "[Overall Hours Wk]": 318,
        "[Chat Users]": 20, "[Chat SPUW]": 5,
        "[Agent Users]": 8, "[Agent SPUW]": 3,
        "[Code Users]": 10, "[Code SPUW]": 2,
        "[Autopilot Users]": null, "[Autopilot SPUW]": null,
        "[Cowork Users]": 6, "[Cowork SPUW]": 1.25, "[Cowork Hours Wk]": 12,
        "[Overall Top Outcome]": "Faster drafting", "[Cowork Top Outcome]": "Email workflows",
    };
    state.hours = {
        perWeek: 3.75,
        weeks: { from: "2026-06-07", to: "2026-08-01" },
        weekCount: 8,
        loaded: true,
        error: undefined,
        refetch: () => undefined,
    };
    state.weeks = {
        weeks: { from: "2026-06-08", to: "2026-06-21" },
        completeTo: "2026-06-23",
        loadedTo: "2026-06-24",
        loaded: true,
        error: undefined,
        refetch: () => undefined,
    };
});
afterEach(cleanup);

function card(label: string) {
    const found = screen.getByText(label).parentElement;
    if (!found) throw new Error(`${label} card missing`);
    return found;
}

const coworkCard = () => card("Cowork");

describe("Cowork adoption card", () => {
    it("renders the rate and users and highlights Activity = Cowork", () => {
        render(<AdoptionStage />);
        expect(coworkCard()).toHaveClass("border-primary/40");
        expect(within(coworkCard()).getByText("1.25")).toBeInTheDocument();
        expect(within(coworkCard()).getByText("6")).toBeInTheDocument();
        expect(screen.queryByText(/has no card of its own/)).not.toBeInTheDocument();
    });

    it("shows only Cowork's own figures under Activity = Cowork, its hours over the whole weeks Cost vs value counts", () => {
        render(<AdoptionStage />);
        for (const label of ["Overall", "Copilot Chat", "Agents", "Code", "Autopilot", "Top value outcome"]) {
            expect(screen.queryByText(label)).not.toBeInTheDocument();
        }
        expect(screen.queryByText("318")).not.toBeInTheDocument();
        expect(screen.queryByText("12")).not.toBeInTheDocument();

        const hours = card("Hours per week");
        expect(within(hours).getByText("3.8")).toBeInTheDocument();
        expect(hours).toHaveTextContent("8 whole weeks");
        expect(hours).toHaveTextContent("Same weeks as Cost vs value.");
        expect(within(card("Top Cowork task")).getByText("Email workflows")).toBeInTheDocument();
    });

    it("says when no whole week fits rather than showing a part week's hours", () => {
        state.hours = { ...state.hours, perWeek: undefined, weeks: undefined, weekCount: undefined };
        render(<AdoptionStage />);
        const hours = card("Hours per week");
        expect(within(hours).getByText("No whole week")).toBeInTheDocument();
        expect(within(hours).queryByText("0")).not.toBeInTheDocument();
    });

    it("keeps the existing card metric when the weekly trend measure changes", () => {
        render(<AdoptionStage />);
        for (const label of ["Sessions", "Hours", "Per user"]) {
            fireEvent.click(screen.getByRole("button", { name: label }));
            expect(within(coworkCard()).getByText("1.25")).toBeInTheDocument();
            expect(coworkCard()).toHaveClass("border-primary/40");
        }
    });

    it("shows a named empty state for absent telemetry without fabricating a zero", () => {
        state.row = { ...state.row, "[Cowork Users]": null, "[Cowork SPUW]": null, "[Cowork Hours Wk]": null };
        render(<AdoptionStage />);
        expect(within(coworkCard()).getByText("No activity")).toBeInTheDocument();
        expect(within(coworkCard()).getByText("No Cowork activity in the selected period.")).toBeInTheDocument();
        expect(within(coworkCard()).queryByText("0")).not.toBeInTheDocument();
    });

    it("does not mistake an active user with no observed sessions for absent telemetry", () => {
        state.row = { ...state.row, "[Cowork SPUW]": null };
        render(<AdoptionStage />);
        expect(within(coworkCard()).queryByText("No activity")).not.toBeInTheDocument();
        expect(within(coworkCard()).getByText("6")).toBeInTheDocument();
    });

    it("keeps every product, and the Cowork card's own hours, when Cowork is not selected", () => {
        state.filters = { ...defaultFilters, audience: "code" };
        render(<AdoptionStage />);
        expect(coworkCard()).not.toHaveClass("border-primary/40");
        expect(card("Code")).toHaveClass("border-primary/40");
        expect(within(coworkCard()).getByText("12")).toBeInTheDocument();
        for (const label of ["Overall", "Copilot Chat", "Agents"]) expect(screen.getByText(label)).toBeInTheDocument();
        expect(within(card("Autopilot")).getByText("No Autopilot activity in the selected period.")).toBeInTheDocument();
        expect(within(card("Top value outcome")).getByText("Faster drafting")).toBeInTheDocument();
        expect(screen.queryByText("Top Cowork task")).not.toBeInTheDocument();
    });
});

describe("Cowork weekly trend", () => {
    const week = "Chat + Agent Interactions (Audit Logs)[WeekStart]";
    const trendChart = () => screen.getByRole("figure", { name: "Weekly adoption trend" });

    beforeEach(() => {
        state.tables = [
            [
                "Policy members",
                {
                    columns: [{ name: week }, { name: "[Policy members]" }],
                    rows: [
                        ["2026-06-08T00:00:00", 40],
                        ["2026-06-15T00:00:00", 44],
                    ],
                },
            ],
            [
                "Used Cowork",
                {
                    columns: [week, "[Used Cowork]", "[Cowork]", "[All Sessions]", "[Hours]"].map((name) => ({ name })),
                    rows: [
                        // Part weeks at either end: the dates start mid-week, and the last week is still loading.
                        ["2026-06-01T00:00:00", 5, 2, 10, 1],
                        ["2026-06-08T00:00:00", 9, 2.5, 22, 3],
                        ["2026-06-15T00:00:00", 12, 2.1, 25, 4],
                        ["2026-06-22T00:00:00", 3, 1, 3, 0.5],
                    ],
                },
            ],
        ];
    });

    it("opens on the people using Cowork, over whole weeks with policy members alongside", () => {
        render(<AdoptionStage />);
        expect(screen.getByRole("button", { name: "Users" })).toHaveAttribute("aria-pressed", "true");
        expect(trendChart()).toHaveAttribute("data-weeks", "2");
        expect(trendChart().getAttribute("data-columns")).toContain("Policy members");
        expect(trendChart().getAttribute("data-subtitle")).toMatch(
            /^Each point is a whole week, Monday to Sunday\. Data complete to 23 Jun/,
        );
    });

    it("leaves the policy members out when they can't be read", () => {
        state.tables = state.tables.filter(([name]) => name !== "Policy members");
        render(<AdoptionStage />);
        expect(trendChart()).toHaveAttribute("data-weeks", "2");
        expect(trendChart().getAttribute("data-columns")).not.toContain("Policy members");
    });

    it("says when no whole week fits rather than drawing a part week", () => {
        state.weeks = { ...state.weeks, weeks: undefined };
        render(<AdoptionStage />);
        expect(screen.getByText("No whole week to show")).toBeInTheDocument();
        expect(screen.queryByRole("figure", { name: "Weekly adoption trend" })).not.toBeInTheDocument();
    });

    it("shows why the weeks couldn't be read", () => {
        state.weeks = { ...state.weeks, weeks: undefined, error: "Couldn't read the weeks." };
        render(<AdoptionStage />);
        expect(screen.getByText("This didn't load")).toBeInTheDocument();
        expect(screen.getByText("Couldn't read the weeks.")).toBeInTheDocument();
    });

    it("keeps Users to Cowork and every week elsewhere", () => {
        state.filters = { ...defaultFilters };
        state.tables = [
            [
                "Copilot Chat",
                {
                    columns: [week, "[Copilot Chat]", "[Agents]", "[Cowork]", "[Code]", "[Autopilot]", "[All Sessions]", "[Hours]"].map((name) => ({ name })),
                    rows: [
                        ["2026-06-01T00:00:00", 3, 2, 1, null, null, 10, 1],
                        ["2026-06-08T00:00:00", 4, 2, 2, null, null, 22, 3],
                        ["2026-06-15T00:00:00", 5, 3, 2, null, null, 25, 4],
                        ["2026-06-22T00:00:00", 1, 1, 1, null, null, 3, 0.5],
                    ],
                },
            ],
        ];
        render(<AdoptionStage />);
        expect(screen.queryByRole("button", { name: "Users" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Per user" })).toHaveAttribute("aria-pressed", "true");
        expect(trendChart()).toHaveAttribute("data-weeks", "4");
        expect(trendChart()).toHaveAttribute("data-subtitle", "Each point is a calendar week");
    });
});
