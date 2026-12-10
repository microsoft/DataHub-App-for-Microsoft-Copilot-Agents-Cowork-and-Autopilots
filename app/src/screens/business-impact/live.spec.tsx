import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { CachedQueryResult } from "@microsoft/fabric-app-data";
import { StageFilterContext, onlyStages, pageStages } from "@/hooks/stage-filter.context";
import type { StageId } from "@/components/destinations";
import { impactMetrics } from "@/queries/business-impact";
import { LiveBusinessImpactScreen } from "./live";

const query = vi.hoisted(() => ({ run: vi.fn(), retry: vi.fn() }));
vi.mock("@/hooks/use-semantic-model-query", () => ({ useSemanticModelQuery: (...args: unknown[]) => query.run(...args) }));
vi.mock("@/components/vega-visual", () => ({ VegaVisual: ({ header }: { header?: { title?: string } }) => <figure aria-label={header?.title} /> }));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: {} }) }));

const fixtures = process.env.DATAHUB_IMPACT_FIXTURES;
function capture(name: string): CachedQueryResult & { selectionYear?: number } {
    if (!fixtures) throw new Error("Private SDK captures are required.");
    return JSON.parse(readFileSync(join(fixtures, name), "utf8"));
}

function show(stage: StageId) {
    return render(<StageFilterContext.Provider value={pageStages(stage)}><LiveBusinessImpactScreen /></StageFilterContext.Provider>);
}

const success = (names: string[], rows: unknown[][]) => ({ status: "success", table: { columns: names.map(name => ({ name: `[${name}]` })), rows } });
// Synthetic result shapes for UI tests only; no captured or customer values.
const scorecard = success(["Id", "Value", "Eligible", "Population", "Exceptions", "FirstDate", "LastDate"], impactMetrics.map(metric => [metric.id, null, 0, 1, null, null, null]));
const distributions = success(["Process", "Band", "Sort", "Items", "Kind"], [
    ["ar", "on-time", 1, 8, "band"], ["ar", "late-1-7", 2, 1, "band"], ["ar", "late-8-30", 3, 2, "band"], ["ar", "late-over-30", 4, 3, "band"], ["ar", "no-due-date", 5, 4, "excluded"],
    ["ap", "no-block", 1, 5, "band"], ["ap", "block:R", 2, 7, "band"],
    ["r2r", "not-flagged", 1, 9, "band"], ["r2r", "flagged", 2, 1, "band"],
    ["category", "with-contract", 1, 2, "band"], ["category", "no-contract", 2, 6, "band"],
]);
const isDistribution = (dax: string) => dax.includes("Item distributions");

function connected(distribution: { error?: Error } = {}) {
    query.run.mockImplementation(({ query: dax, columnMetadata }: { query: string; columnMetadata: unknown }) => {
        if (dax.includes("SUMMARIZECOLUMNS")) return { data: undefined, isLoading: true, error: undefined, refetch: query.retry };
        if (!isDistribution(dax)) return { data: scorecard, columnMetadata, isLoading: false, error: undefined, refetch: query.retry };
        return { data: distribution.error ? undefined : distributions, columnMetadata, isLoading: false, error: distribution.error, refetch: query.retry };
    });
}

beforeEach(() => {
    query.retry.mockReset();
    query.run.mockReset();
    query.run.mockReturnValue({ data: undefined, isLoading: true, error: undefined, refetch: query.retry });
});

describe("connected Business impact", () => {
    it("shows loading instead of the synthetic scorecard", () => {
        show("impact-summary");
        expect(screen.getByText("Loading source-backed process measures...")).toBeInTheDocument();
        expect(screen.queryAllByRole("article", { name: / outcome$/ })).toHaveLength(0);
    });

    it("exposes source failures and never falls back to demonstration values", () => {
        query.run.mockImplementation(({ query: dax }: { query: string }) => ({
            isLoading: false, error: dax.includes("SUMMARIZECOLUMNS") ? undefined : new Error("Source unavailable"),
            refetch: query.retry,
        }));
        show("impact-summary");
        expect(screen.getByRole("alert")).toHaveTextContent("Source unavailable");
        expect(screen.getByRole("alert")).toHaveTextContent("No demonstration values have been substituted");
        expect(screen.queryAllByRole("article", { name: / outcome$/ })).toHaveLength(0);
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(query.retry).toHaveBeenCalledOnce();
    });

    it("reads connected process items against a previewed team scope", () => {
        connected();
        show("impact-personas");
        expect(screen.getByRole("heading", { name: "Finance / Collect customer payments on time" })).toBeInTheDocument();
        expect(screen.getByText("All source history · connected process records")).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "6 of 14 clearings were late; 3 were over a month late." })).toBeInTheDocument();
        expect(screen.getByText(/4 more lacked a usable due date/)).toBeInTheDocument();
        expect(screen.getByText("Process baseline only. No team link to this scope.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Preview team link to this scope" }));
        expect(screen.getByText("Scope linked in preview")).toBeInTheDocument();
        fireEvent.change(screen.getByRole("combobox", { name: "Business function" }), { target: { value: "Operations" } });
        expect(screen.getByText("No Requisition to order items in the connected source history. Choose another source year above.")).toBeInTheDocument();
        fireEvent.change(screen.getByRole("combobox", { name: "Business function" }), { target: { value: "Marketing" } });
        expect(screen.getByRole("heading", { name: "Marketing: outcome source needed" })).toBeInTheDocument();
    });

    it("shows candidate agents without inventing their usage", () => {
        connected();
        show("impact-agents");
        expect(screen.getByRole("combobox", { name: "Candidate agent" })).toHaveDisplayValue("Invoice exception agent");
        expect(screen.getByRole("heading", { name: "7 of 12 open supplier items are payment-blocked; code R covers 7." })).toBeInTheDocument();
        expect(screen.queryByRole("option", { name: "Pipeline health agent" })).not.toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/\d sessions/);
        fireEvent.click(screen.getByRole("button", { name: "Preview agent link to this scope" }));
        expect(screen.getByText(/Invoice exception agent → Investigate invoice exceptions/)).toBeInTheDocument();
    });

    it("reports a distribution failure without substituting sample bands", () => {
        connected({ error: new Error("Distribution unavailable") });
        show("impact-personas");
        expect(screen.getByRole("alert")).toHaveTextContent("Distribution unavailable");
        expect(screen.getByRole("alert")).toHaveTextContent("No demonstration values have been substituted");
        expect(screen.queryByRole("heading", { name: "Finance / Collect customer payments on time" })).not.toBeInTheDocument();
    });
});

describe.runIf(Boolean(fixtures))("connected Business impact with private SDK captures", () => {
    beforeEach(() => {
        query.run.mockImplementation(({ query: dax, columnMetadata }: { query: string; columnMetadata: unknown }) => ({
            data: isDistribution(dax) ? distributions : capture(dax.includes("SUMMARIZECOLUMNS") ? "history.json" : "scorecard.json"),
            columnMetadata, isLoading: false, error: undefined, refetch: query.retry,
        }));
    });

    it.each([
        ["impact-summary", "From usage to business outcomes"],
        ["impact-personas", "Team impact by business function"],
        ["impact-processes", "Process outcomes with their denominators"],
        ["impact-connect", "Connect personas to processes"],
        ["impact-agents", "Agent impact & automation"],
        ["impact-cost", "Cost per transaction: define the denominator first"],
        ["impact-opportunities", "Where to investigate next"],
        ["impact-method", "Data, joins and evidence boundaries"],
    ] as const)("renders %s without synthetic attribution", (stage, title) => {
        render(<StageFilterContext.Provider value={onlyStages([stage])}><LiveBusinessImpactScreen /></StageFilterContext.Provider>);
        expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
        expect(screen.getByText("Connected business process history")).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/\bBPS\b|Business Process Solutions/);
        expect(screen.queryByText(/90% interval:|beyond comparison|Opportunity win rate/)).not.toBeInTheDocument();
        if (stage === "impact-summary") expect(screen.getAllByRole("article", { name: / outcome$/ })).toHaveLength(8);
    });

    it("does not show an old answer under a newly selected source year", () => {
        const selected = capture("scorecard-year.json").selectionYear!;
        query.run.mockImplementation(({ query: dax, columnMetadata }: { query: string; columnMetadata: unknown }) => ({
            data: capture(dax.includes("SUMMARIZECOLUMNS") ? "history.json" : "scorecard.json"),
            columnMetadata, isLoading: dax.includes("TREATAS"), error: undefined, refetch: query.retry,
        }));
        show("impact-summary");
        expect(screen.getAllByRole("article", { name: / outcome$/ })).toHaveLength(8);
        fireEvent.change(screen.getByRole("combobox", { name: "Business impact source year" }), { target: { value: String(selected) } });
        expect(screen.getByText("Loading source-backed process measures...")).toBeInTheDocument();
        expect(screen.queryAllByRole("article", { name: / outcome$/ })).toHaveLength(0);
    });
});
