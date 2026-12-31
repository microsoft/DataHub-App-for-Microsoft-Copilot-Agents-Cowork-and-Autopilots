// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import * as queries from "@/hooks/use-table-query";
import type { SummaryRow } from "@/lib/summary-row";
import type { Observation } from "@/queries/a365";
import { FORMAT_PERCENT, FORMAT_WHOLE } from "@/queries/shared";
import { KeyInsights } from "./dashboard-insights";
import { gaps, groupLine, headline, pageInsights, weekChange } from "./dashboard-insights-rules";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const day = (text: string) => Date.parse(text);
const week = (text: string, value: number, segment = 0): Observation => ({ time: day(text), value, segment });
const people = (rows: DataTable["rows"]): DataTable => ({
    columns: [{ name: "Group", displayName: "Organisation" }, { name: "Active people", displayName: "Active people", format: FORMAT_WHOLE }],
    rows,
});
const rates = (rows: DataTable["rows"]): DataTable => ({
    columns: [{ name: "Group", displayName: "Organisation" }, { name: "Enabled people", format: FORMAT_WHOLE },
        { name: "Activation rate", displayName: "Activation rate", format: FORMAT_PERCENT }],
    rows,
});
const additive = { analysis: "copilot", group: "Organisation", metric: "Active people", additive: true } as const;

describe("Key insights rules", () => {
    it("names the leader and its share, skipping unmapped and small groups", () => {
        const table = people([["Sales", 60], ["Finance", 30], [null, 200], ["", 90], ["Tiny", 3]]);
        expect(groupLine(table, additive, 5)).toBe("Sales leads on active people with 60, 67% of the total for the 2 groups listed.");
        expect(groupLine(people([["Sales", 60], [null, 30]]), additive, 5)).toBeUndefined();
        expect(groupLine(people([["Other", 100], ["Sales", 60], ["Finance", 40]]), additive, 5))
            .toBe("Sales leads the named groups on active people with 60, 30% of the total for the 3 groups listed.");
    });

    it("adds the top-three share only when a few of many groups dominate", () => {
        const table = people([["A", 50], ["B", 20], ["C", 10], ["D", 8], ["E", 7], ["F", 5]]);
        expect(groupLine(table, additive, 5)).toMatch(/for the 6 groups listed\. The top three hold 80%\.$/);
        expect(groupLine(people([["A", 20], ["B", 19], ["C", 18], ["D", 17], ["E", 16], ["F", 15]]), additive, 5)).not.toMatch(/top three/);
    });

    it("gives the range of a rate and stays silent when every group is equal", () => {
        const rate = { analysis: "licences", group: "Organisation", metric: "Activation rate", additive: false } as const;
        expect(groupLine(rates([["Sales", 40, .8], ["Finance", 20, .45], ["Legal", 4, .1]]), rate, 5))
            .toBe("Activation rate is highest for Sales (80%) and lowest for Finance (45%), across 2 groups.");
        expect(groupLine(rates([["Sales", 40, .5], ["Finance", 20, .5]]), rate, 5)).toBeUndefined();
    });

    it("compares full weeks only, never across a gap or from zero", () => {
        const points = [week("2026-10-26", 80), week("2026-11-02", 100), week("2026-11-09", 10)];
        expect(weekChange(points, "copilot", day("2026-11-11")))
            .toBe("People using Copilot Chat each week rose 25% to 100 in the week of 2 Nov 2026.");
        expect(weekChange(points.slice(0, 2), "agents", day("2026-11-08"))).toMatch(/^People using Agents each week rose 25%/);
        expect(weekChange([week("2026-10-26", 100), week("2026-11-02", 101)], "cowork")).toBe("People using Cowork each week held steady at 101 in the week of 2 Nov 2026.");
        expect(weekChange([week("2026-10-26", 100), week("2026-11-09", 50, 1)], "copilot")).toBeUndefined();
        expect(weekChange([week("2026-10-26", 0), week("2026-11-02", 50)], "copilot")).toBeUndefined();
        expect(weekChange([week("2026-11-02", 50)], "copilot")).toBeUndefined();
    });

    it("reads activation as a share of enabled people and flags unlicensed use", () => {
        expect(headline("adoption", "activation", { "[Enabled]": 200, "[Copilot]": 150 } as SummaryRow))
            .toBe("75% of enabled people used Copilot (150 of 200), leaving 50 licences idle.");
        expect(headline("opportunities", "idle-licenses", { "[Enabled]": 100, "[Copilot]": 150 } as SummaryRow)).toMatch(/unlicensed/);
        expect(headline("adoption", "activation", { "[Copilot]": 150 } as SummaryRow)).toBeUndefined();
    });

    it("flags thin cost coverage and a missing Cowork load", () => {
        expect(gaps("consumption", "chargeback", { "[Cost dates]": 3 } as SummaryRow)).toEqual(["Cost is reported on only 3 dates, so totals may be partial."]);
        expect(gaps("consumption", "chargeback", {} as SummaryRow)).toEqual(["No daily cost is reported for this selection."]);
        expect(gaps("adoption", "adoption", { "[Cowork status]": "missing" } as SummaryRow, "cowork")).toHaveLength(1);
        expect(gaps("adoption", "adoption", { "[Cowork status]": "missing" } as SummaryRow, "copilot")).toEqual([]);
    });

    it("says nothing on module pages and names experiences with no reportable activity", () => {
        const row = { "[Copilot]": 100, "[Agents]": 40, "[Cowork]": 10, "[GitHub]": 5 } as SummaryRow;
        expect(pageInsights({ page: "governance", stage: "configuration", row })).toEqual([]);
        expect(pageInsights({ page: "consumption", stage: "chargeback", row: { "[Cost]": 900, "[Consumers]": 30, "[Cost dates]": 2 } as SummaryRow,
            groups: people([["A", 1]]) })).toEqual(["Recorded credit cost averaged $30.00 per consuming person.", "Cost is reported on only 2 dates, so totals may be partial."]);
        expect(pageInsights({ page: "overview", stage: "", row })).toEqual([
            "Copilot Chat reaches the most people (100), then Agents (40).",
            "No reportable Autopilots activity in this selection.",
        ]);
    });
});

describe("Key insights box", () => {
    const row = { "[Copilot]": 100, "[Actions]": 450, "[Threshold]": 5, "[Copilot through]": "2026-11-08" } as SummaryRow;
    const weekly: DataTable = {
        columns: [{ name: "Week Start" }, { name: "Product" }, { name: "Users" }],
        rows: [["2026-10-26", "Microsoft 365 Copilot", 80], ["2026-11-02", "Microsoft 365 Copilot", 100], ["2026-11-02", "Agents", 400]],
    };
    const mock = (pending = false) => vi.spyOn(queries, "useTableQuery").mockImplementation(source => ({
        table: pending ? undefined : source.query.includes("Week Start") ? weekly : people([["Sales", 60], ["Finance", 30], ["Tiny", 2]]),
        error: undefined, isLoading: pending, refetch: vi.fn(),
    }));

    it("reads the page's own queries and follows the selected experience", () => {
        mock();
        render(<KeyInsights page="adoption" stage="adoption" product="copilot" row={row} />);
        const box = screen.getByRole("region", { name: "Key insights" });
        expect(box.dataset.experience).toBe("copilot");
        expect([...box.querySelectorAll("li")].map(li => li.textContent)).toEqual([
            "Active Copilot users averaged 4.5 actions each.",
            "People using Copilot Chat each week rose 25% to 100 in the week of 2 Nov 2026.",
            "Sales leads on active people with 60, 67% of the total for the 2 groups listed.",
        ]);
    });

    it("shows what it has while the breakdown loads, and nothing on pages without rules", () => {
        mock(true);
        const { rerender } = render(<KeyInsights page="adoption" stage="adoption" product="copilot" row={row} />);
        expect(screen.getByText("Active Copilot users averaged 4.5 actions each.")).toBeTruthy();
        expect(screen.getByRole("status").textContent).toBe("Reading the breakdown…");
        rerender(<KeyInsights page="governance" stage="defender" row={row} />);
        expect(screen.queryByRole("region", { name: "Key insights" })).toBeNull();
    });
});
