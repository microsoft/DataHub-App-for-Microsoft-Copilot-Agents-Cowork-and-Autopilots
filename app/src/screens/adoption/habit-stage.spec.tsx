import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultFilters, type Audience, type FilterState } from "@/lib/filters";
import { HabitStage } from "./habit-stage";

const state = vi.hoisted(() => ({ filters: {} as FilterState }));

vi.mock("@/hooks/filter.context", () => ({
    useFilterContext: () => ({ filters: state.filters, applicable: ["licence", "audience"] }),
}));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: {} }) }));
vi.mock("@/hooks/use-filtered-query", () => ({
    useFilteredQuery: ({ query }: { query: string }) => ({
        data: {
            status: "success",
            table: query.includes("[Last Full Month Start]")
                ? {
                      columns: [{ name: "[Month]" }, { name: "[Power]" }, { name: "[Power Pct]" }],
                      rows: [["2026-07-01T00:00:00", 4, 0.4]],
                  }
                : { columns: [], rows: [] },
        },
        isLoading: false,
    }),
}));
vi.mock("@/components/vega-visual", () => ({ VegaVisual: () => null }));

function renderUnder(audience: Audience) {
    state.filters = { ...defaultFilters, audience };
    render(<HabitStage />);
}

afterEach(cleanup);

describe("HabitStage under Activity = Cowork", () => {
    it("counts Cowork days and sends Inactive to Activation", () => {
        renderUnder("cowork");
        expect(screen.getByText(/any day with at least one Cowork interaction/)).toBeInTheDocument();
        expect(screen.getByText(/judged by how many days they used Cowork/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Activation" })).toBeInTheDocument();
        expect(screen.queryByText(/Not measured for/)).not.toBeInTheDocument();
        expect(screen.getByText("4 users")).toBeInTheDocument();
        expect(screen.queryByText(/— users/)).not.toBeInTheDocument();
    });

    it("keeps the Copilot wording elsewhere", () => {
        renderUnder("all");
        expect(screen.getByText(/any day with at least one Copilot or agent interaction/)).toBeInTheDocument();
        expect(screen.getByText("Licensed, but no recorded use")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Activation" })).not.toBeInTheDocument();
    });

    it("still says Inactive isn't measured for agents", () => {
        renderUnder("agents");
        expect(screen.getByText("Not measured for Agents")).toBeInTheDocument();
    });
});
