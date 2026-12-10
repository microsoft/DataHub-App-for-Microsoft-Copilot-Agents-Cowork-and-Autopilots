import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFilters, type Audience, type FilterState } from "@/lib/filters";
import { AgentRegistryStage } from "./agent-registry-stage";

const state = vi.hoisted(() => ({
    filters: {} as FilterState,
    /** Every query the stage asked, in order. */
    queries: [] as string[],
}));

vi.mock("@/hooks/filter.context", () => ({
    useFilterContext: () => ({ filters: state.filters, applicable: ["licence", "audience"] }),
}));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: {} }) }));
vi.mock("@/hooks/use-filtered-query", () => ({
    useFilteredQuery: ({ query }: { query: string }) => {
        state.queries.push(query);
        return query
            ? { data: { status: "success", table: { columns: [], rows: [] } }, isLoading: false }
            : { data: undefined, isLoading: false };
    },
}));
vi.mock("@/components/vega-visual", () => ({ VegaVisual: () => null }));
vi.mock("@microsoft/fabric-datagrid", () => ({ DataGrid: () => null }));

function renderUnder(audience: Audience) {
    state.filters = { ...defaultFilters, audience };
    render(<AgentRegistryStage />);
}

beforeEach(() => {
    state.queries = [];
});
afterEach(cleanup);

describe("AgentRegistryStage", () => {
    it.each([
        ["cowork", "Cowork"],
        ["copilot", "Copilot Chat"],
        ["code", "Code"],
    ] as const)("says Activity = %s has no agents, and asks nothing", (audience, label) => {
        renderUnder(audience);
        expect(screen.getByText(`No agents under Activity: ${label}`)).toBeInTheDocument();
        expect(screen.queryByText("Agent users")).not.toBeInTheDocument();
        expect(screen.queryByText("No agent sessions")).not.toBeInTheDocument();
        expect(state.queries.length).toBeGreaterThan(0);
        expect(state.queries.every((query) => query === "")).toBe(true);
    });

    it.each(["all", "agents"] as const)("shows agents under Activity = %s", (audience) => {
        renderUnder(audience);
        expect(screen.queryByText(/No agents under Activity/)).not.toBeInTheDocument();
        expect(screen.getByText("Agent users")).toBeInTheDocument();
        expect(screen.getByText("No agent sessions")).toBeInTheDocument();
        expect(new Set(state.queries.filter(Boolean)).size).toBe(3);
    });
});
