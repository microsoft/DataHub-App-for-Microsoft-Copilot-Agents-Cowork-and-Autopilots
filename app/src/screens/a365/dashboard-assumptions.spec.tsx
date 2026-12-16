// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as queries from "@/hooks/use-table-query";
import { defaultFilters } from "@/lib/filters";
import { exportUseCaseValue } from "@/queries/a365";
import { AssumptionsPage, assistedHours, effectiveRate, parseMinutes, ValueSettingsProvider } from "./dashboard-assumptions";
import { glossaryTerms, hasTerm } from "./dashboard-glossary";
import { glossaryLink, termId } from "./dashboard-links";
import { dashboardLocation } from "./dashboard";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const sources = import.meta.glob(["./*.tsx", "!./*.spec.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("Value assumptions", () => {
    it("estimates agent hours with Agent 365's completion and AI contribution rates", () => {
        expect(assistedHours(12048, 195)).toBeCloseTo(15310, 0);
        expect(assistedHours(100, 0)).toBe(0);
    });

    it("accepts only 0–480 minutes and a positive hourly rate", () => {
        expect(["", " ", "abc", "-1", "481"].map(parseMinutes)).toEqual([undefined, undefined, undefined, undefined, undefined]);
        expect(["0", " 30 ", "480"].map(parseMinutes)).toEqual([0, 30, 480]);
        expect(effectiveRate(undefined, 50)).toBe(50);
        expect(effectiveRate(undefined, 0)).toBeUndefined();
        expect(effectiveRate("", 50)).toBeUndefined();
        expect(effectiveRate("0", 50)).toBeUndefined();
        expect(effectiveRate("75", 50)).toBe(75);
    });

    it("recalculates hours from the default and per-use-case minutes, and resets both", () => {
        const rows = [["Draft email", "Sales", "Comms", 10, 100, "case"], ["Summarise", "Ops", "Docs", 8, 200, "case"], [null, null, null, null, 50, "rest"]];
        vi.spyOn(queries, "useTableQuery").mockReturnValue({
            table: { columns: Object.values(exportUseCaseValue.columnMetadata!), rows }, error: undefined, isLoading: false, refetch: vi.fn(),
        });
        vi.spyOn(queries, "useSummaryQuery").mockReturnValue({ row: { "[Hours]": 900 }, loaded: true, error: undefined, refetch: vi.fn() });
        render(<ValueSettingsProvider><AssumptionsPage stage="time-per-use-case" /></ValueSettingsProvider>);
        const hours = () => screen.getByRole("link", { name: "Agent assisted hours" }).closest("span")!.querySelector("strong")!.textContent;
        const minutes = screen.getByRole("spinbutton", { name: /Minutes per use case/ });
        expect(hours()).toBe(String(Math.round(assistedHours(350, 195))));
        expect(screen.getByRole("button", { name: "Reset" })).toHaveProperty("disabled", true);
        fireEvent.change(minutes, { target: { value: "60" } });
        expect(hours()).toBe(String(Math.round(assistedHours(350, 60))));
        fireEvent.change(screen.getByRole("spinbutton", { name: "Minutes for Draft email" }), { target: { value: "0" } });
        expect(hours()).toBe(String(Math.round(assistedHours(250, 60))));
        fireEvent.change(minutes, { target: { value: "500" } });
        expect(minutes.getAttribute("aria-invalid")).toBe("true");
        expect(hours()).toBe("—");
        fireEvent.click(screen.getByRole("button", { name: "Reset" }));
        expect(hours()).toBe(String(Math.round(assistedHours(350, 195))));
        expect(screen.getByRole("spinbutton", { name: "Minutes for Draft email" })).toHaveProperty("value", "");
        fireEvent.click(screen.getByRole("button", { name: "High · 240 min" }));
        expect(hours()).toBe(String(Math.round(assistedHours(350, 240))));
        fireEvent.change(screen.getByRole("searchbox", { name: "Search use cases" }), { target: { value: "ops" } });
        expect(screen.queryByRole("spinbutton", { name: "Minutes for Draft email" })).toBeNull();
        expect(screen.getByText("1 of 3")).toBeTruthy();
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
