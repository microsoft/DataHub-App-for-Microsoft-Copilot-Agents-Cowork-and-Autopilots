// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as queries from "@/hooks/use-table-query";
import type { TableSource } from "@/hooks/use-table-query";
import { defaultFilters } from "@/lib/filters";
import { formatKpi } from "@/lib/format-kpi";
import { exportCopilotFeatureValue, exportCoworkValue, exportUseCaseValue } from "@/queries/a365";
import { AssumptionsPage, effectiveRate, hourlyRate, parseMinutes, ProductTasks, rateInput, ValueSettingsProvider } from "./dashboard-assumptions";
import { format } from "./dashboard-format";
import { glossaryTerms, hasTerm } from "./dashboard-glossary";
import { glossaryLink, termId } from "./dashboard-links";
import { dashboardLocation } from "./dashboard";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const sources = import.meta.glob(["./*.tsx", "!./*.spec.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

// Agent hours = sessions × completion × AI share × minutes ÷ 60: 100 + 24 + 6 (smaller use cases) = 130.
const CASES = [
    ["uc1", "Draft email", "Sales", "Comms", 10, 100, 240, 0.5, 0.5, 40, 100, "case"],
    ["uc2", "Summarise", "Ops", "Docs", 8, 60, 120, 0.5, 0.4, 40, 24, "case"],
    [null, null, null, null, null, 30, null, null, null, null, 6, "rest"],
];
// Hours per task = AI share × minutes ÷ 60, weighted by tasks: (300 × 2 + 100 × 0.5 + 100 × 1) ÷ 500 = 1.5.
const COWORK = [
    ["uc1", "Draft email", "Sales", 300, 240, 0.5, 2, "case"],
    ["uc3", "Plan", "Ops", 100, 60, 0.5, 0.5, "case"],
    [null, null, null, 100, null, null, 1, "rest"],
];
// Copilot hours = actions × band minutes ÷ 60 + meeting hours: Typical 10 + 12 + 4 = 26, High 20 + 12 + 6 = 38.
const FEATURES = [
    ["Draft document", "Word", "Drafting", 20, 60, null, 5, 10, 20, "case"],
    ["Recap", "Teams", "Meeting hours", 15, 40, 12, null, null, null, "case"],
    [null, null, null, null, 120, null, 1, 2, 3, "rest"],
];
const SUMMARY = {
    "[Hours]": 999, "[Copilot modelled]": 26, "[Agent hours]": 130, "[Cowork hours]": 30, "[Cowork per task]": 1.5,
    "[Tasks]": 20, "[A365 rate]": 40, "[Threshold]": 5,
};

beforeEach(() => {
    const data = new Map<string, unknown[][]>([
        [exportUseCaseValue.query, CASES], [exportCoworkValue.query, COWORK], [exportCopilotFeatureValue.query, FEATURES],
    ]);
    vi.spyOn(queries, "useTableQuery").mockImplementation((source: TableSource) => {
        const rows = source.query ? data.get(source.query) : undefined;
        return {
            table: rows && { columns: Object.values(source.columnMetadata!), rows } as never,
            error: undefined, isLoading: !rows, refetch: vi.fn(),
        };
    });
    vi.spyOn(queries, "useSummaryQuery").mockReturnValue({ row: SUMMARY, loaded: true, error: undefined, refetch: vi.fn() });
});

const figure = (name: string) => screen.getByRole("link", { name }).closest("span")!.querySelector("strong")!.textContent;
const hours = (value: number) => format(value);
const typeIn = (name: string | RegExp, value: string) => fireEvent.change(screen.getByRole("spinbutton", { name }), { target: { value } });
const renderStage = (stage: string) => render(<ValueSettingsProvider><AssumptionsPage stage={stage} /></ValueSettingsProvider>);

describe("Value assumptions", () => {
    it("accepts only 0–480 minutes and a positive hourly rate, preferring a typed rate, then the model's, then Agent 365's wage", () => {
        expect(["", " ", "abc", "-1", "481"].map(parseMinutes)).toEqual([undefined, undefined, undefined, undefined, undefined]);
        expect(["0", " 30 ", "480"].map(parseMinutes)).toEqual([0, 30, 480]);
        expect(effectiveRate(undefined, 50)).toBe(50);
        expect(effectiveRate(undefined, 0)).toBeUndefined();
        expect(effectiveRate("", 50)).toBeUndefined();
        expect(effectiveRate("75", 50)).toBe(75);
        const row = { "[Rate]": 50, "[A365 rate]": 40 };
        expect(hourlyRate(undefined, row)).toEqual({ rate: 50, source: "model" });
        expect(hourlyRate(undefined, { "[A365 rate]": 40 })).toEqual({ rate: 40, source: "a365" });
        expect(hourlyRate(undefined, {})).toEqual({ source: "none" });
        expect(hourlyRate("75", row)).toEqual({ rate: 75, source: "typed" });
        expect(hourlyRate("", row)).toEqual({ rate: undefined, source: "typed" });
        expect([rateInput(undefined, 40.456), rateInput("", 40), rateInput(undefined)]).toEqual(["40.46", "", ""]);
    });

    it("values agents and Cowork at Agent 365's minutes, recalculates both from one override, and resets", () => {
        renderStage("time-per-use-case");
        expect([figure("Copilot modelled hours"), figure("Agent assisted hours"), figure("Cowork assisted hours"), figure("Assisted hours")])
            .toEqual([hours(26), hours(130), hours(30), hours(186)]);
        expect(screen.getByText("Agent 365’s wage")).toBeTruthy();
        expect(figure("Estimated value")).toBe(formatKpi(186 * 40, "money", { prefix: "$" }));
        expect(screen.getByRole("button", { name: "Reset" })).toHaveProperty("disabled", true);
        expect(screen.getByRole("spinbutton", { name: "Minutes for Draft email" })).toHaveProperty("placeholder", "240");

        // 120 minutes halves Draft email: agents 50 + 24 + 6; Cowork (300 × 1 + 50 + 100) ÷ 500 = 0.9 h × 20 tasks.
        typeIn("Minutes for Draft email", "120");
        expect(screen.getByRole("spinbutton", { name: "Minutes for Draft email (Cowork)" })).toHaveProperty("value", "120");
        expect([figure("Agent assisted hours"), figure("Cowork assisted hours"), figure("Assisted hours")])
            .toEqual([hours(80), hours(18), hours(124)]);
        expect(screen.getByRole("button", { name: "Reset" })).toHaveProperty("disabled", false);

        typeIn(/Hourly rate/, "50");
        expect(screen.getByText("Your rate")).toBeTruthy();
        expect(figure("Estimated value")).toBe(formatKpi(124 * 50, "money", { prefix: "$" }));

        typeIn("Minutes for Summarise", "500");
        expect(screen.getByRole("spinbutton", { name: "Minutes for Summarise" }).getAttribute("aria-invalid")).toBe("true");
        expect([figure("Agent assisted hours"), figure("Assisted hours")]).toEqual(["—", "—"]);

        fireEvent.click(screen.getByRole("button", { name: "Reset" }));
        expect([figure("Agent assisted hours"), figure("Cowork assisted hours")]).toEqual([hours(130), hours(30)]);
        expect(screen.getByRole("spinbutton", { name: "Minutes for Draft email" })).toHaveProperty("value", "");
        expect(screen.getByText("Agent 365’s wage")).toBeTruthy();

        fireEvent.change(screen.getByRole("searchbox", { name: "Search agent use cases" }), { target: { value: "ops" } });
        expect(screen.queryByRole("spinbutton", { name: "Minutes for Draft email" })).toBeNull();
        expect(screen.getByText("1 of 3")).toBeTruthy();
    });

    it("values Copilot features at the researched band, takes per-feature minutes, and keeps meeting recaps at meeting hours", () => {
        renderStage("copilot-minutes");
        const band = within(screen.getByRole("group", { name: "Copilot minute band" }));
        expect(figure("Copilot modelled hours")).toBe(hours(26));
        expect(band.getByRole("button", { name: "Typical" }).getAttribute("aria-pressed")).toBe("true");
        expect(screen.queryByRole("spinbutton", { name: "Minutes for Recap" })).toBeNull();
        expect(screen.getByText(new RegExp(`: ${hours(999)}, reported by the`))).toBeTruthy();

        fireEvent.click(band.getByRole("button", { name: "High" }));
        expect([figure("Copilot modelled hours"), figure("Assisted hours")]).toEqual([hours(38), hours(198)]);
        fireEvent.click(band.getByRole("button", { name: "Low" }));
        expect(figure("Copilot modelled hours")).toBe(hours(19));

        typeIn("Minutes for Draft document", "30");
        expect(figure("Copilot modelled hours")).toBe(hours(30 + 12 + 2));

        fireEvent.click(screen.getByRole("button", { name: "Reset" }));
        expect(figure("Copilot modelled hours")).toBe(hours(26));
        expect(band.getByRole("button", { name: "Typical" }).getAttribute("aria-pressed")).toBe("true");
    });

    it("breaks Task breakdown down by Copilot feature or Cowork use case when Activity picks one", () => {
        const metric = (name: string) => {
            const strong = screen.getByRole("link", { name }).closest("div")!.querySelector("strong")!;
            return (strong.querySelector("[aria-hidden]") ?? strong).textContent;
        };
        const show = (product: "copilot" | "cowork") => render(<ValueSettingsProvider><ProductTasks product={product} row={SUMMARY} /></ValueSettingsProvider>);
        const { unmount } = show("cowork");
        expect(metric("Cowork assisted hours")).toBe(formatKpi(30, "hours", { compact: true }));
        expect(metric("Cowork assisted value")).toBe(formatKpi(30 * 40, "money", { compact: true, prefix: "$" }));
        expect(screen.getByRole("table", { name: "Cowork use cases" })).toBeTruthy();
        expect(screen.queryByRole("table", { name: "Agent use cases" })).toBeNull();
        unmount();
        show("copilot");
        expect(metric("Copilot modelled hours")).toBe(formatKpi(26, "hours", { compact: true }));
        expect(screen.getByRole("table", { name: "Copilot features" })).toBeTruthy();
        expect(screen.queryByRole("table", { name: "Cowork use cases" })).toBeNull();
    });
});

describe("Glossary", () => {
    it("gives every term a unique anchor and opens it from a link", () => {
        const ids = glossaryTerms.map(termId);
        expect(new Set(ids).size).toBe(ids.length);
        expect(dashboardLocation(glossaryLink("Activation rate", defaultFilters))).toEqual({
            page: "appendix", stage: "glossary", term: "activation-rate", filters: defaultFilters,
        });
        expect(dashboardLocation("#/dashboard/value/task-breakdown/activation-rate").term).toBeUndefined();
    });

    it("defines every figure title and linked term on the dashboard", () => {
        const source = Object.values(sources).join("\n");
        const used = [...source.matchAll(/<Metric\b[^>]*?\btitle="([^"]+)"/g), ...source.matchAll(/\bterm="([^"]+)"/g)].map(match => match[1]);
        expect(used.length).toBeGreaterThan(20);
        expect(used.filter(term => !hasTerm(term))).toEqual([]);
    });
});
