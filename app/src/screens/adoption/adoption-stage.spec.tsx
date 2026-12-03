import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SummaryRow } from "@/lib/summary-row";
import { defaultFilters, type FilterState } from "@/lib/filters";
import { AdoptionStage } from "./adoption-stage";
import type { CoworkHours } from "./use-cowork-hours";

const state = vi.hoisted(() => ({
    row: undefined as SummaryRow | undefined,
    filters: {} as FilterState,
    loaded: true,
    error: undefined as string | undefined,
    hours: undefined as unknown as CoworkHours,
}));

vi.mock("@/hooks/filter.context", () => ({
    useFilterContext: () => ({ filters: state.filters, applicable: ["licence", "audience"] }),
}));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: {} }) }));
vi.mock("./use-adoption-summary", () => ({
    useAdoptionSummary: () => ({ row: state.row, loaded: state.loaded, error: state.error }),
}));
vi.mock("./use-cowork-hours", () => ({ useCoworkHours: () => state.hours }));
vi.mock("@/hooks/use-filtered-query", () => ({
    useFilteredQuery: () => ({ data: { status: "success", table: { columns: [], rows: [] } } }),
}));
vi.mock("@/components/vega-visual", () => ({ VegaVisual: () => null }));
vi.mock("@/components/filter-note", () => ({
    FilterNote: ({ reason }: { reason: string }) => <p>{reason}</p>,
}));

beforeEach(() => {
    state.filters = { ...defaultFilters, audience: "cowork" };
    state.loaded = true;
    state.error = undefined;
    state.row = {
        "[Overall Users]": 30, "[Overall SPUW]": 4, "[Overall Hours Wk]": 318,
        "[Licensed Users]": 20, "[Licensed SPUW]": 5,
        "[Unlicensed Users]": 10, "[Unlicensed SPUW]": 2,
        "[Agent Users]": 8, "[Agent SPUW]": 3,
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
        for (const label of ["Overall", "Licensed chat", "Unlicensed chat", "Agents", "Top value outcome"]) {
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

    it("keeps every surface, and the Cowork card's own hours, when Cowork is not selected", () => {
        state.filters = { ...defaultFilters, licence: "licensed" };
        render(<AdoptionStage />);
        expect(coworkCard()).not.toHaveClass("border-primary/40");
        expect(card("Licensed chat")).toHaveClass("border-primary/40");
        expect(within(coworkCard()).getByText("12")).toBeInTheDocument();
        expect(screen.getByText("Unlicensed chat")).toBeInTheDocument();
        expect(within(card("Top value outcome")).getByText("Faster drafting")).toBeInTheDocument();
        expect(screen.queryByText("Top Cowork task")).not.toBeInTheDocument();
    });
});
