//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TableSource } from "@/hooks/use-table-query";
import type { QueryTable } from "@microsoft/fabric-app-data";
import { toDataTable } from "@/lib/to-data-table";
import summaryRows from "@/queries/a365/credits-summary.rows.json";
import protectedRows from "@/queries/a365/credits-protected.rows.json";
import weeklyRows from "@/queries/a365/credits-weekly.rows.json";
import serviceRows from "@/queries/a365/credits-services.rows.json";
import groupRows from "@/queries/a365/credits-by-group.rows.json";
import { A365CreditsStage } from "./a365-credits-stage";

const { useSummaryQuery, useTableQuery } = vi.hoisted(() => ({ useSummaryQuery: vi.fn(), useTableQuery: vi.fn() }));
vi.mock("@/hooks/use-table-query", () => ({ useSummaryQuery, useTableQuery }));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: {} }) }));
vi.mock("@/hooks/stage-filter.context", () => ({ useStageFilter: () => ({ page: "consumption" }) }));
vi.mock("@microsoft/fabric-datagrid", () => ({ DataGrid: ({ header }: { header: { title: string } }) => <h3>{header.title}</h3> }));
vi.mock("@/components/report-panels", async (importOriginal) => {
    const original = await importOriginal<typeof import("@/components/report-panels")>();
    return {
        ...original,
        ChartPanel: ({ title }: { title: string }) => <h3>{title}</h3>,
        NoteCard: () => null,
    };
});
vi.mock("@/components/choice-menu", () => ({
    ChoiceMenu: ({ label, allLabel, choices, value, onChange }: {
        label: string; allLabel: string; choices: { value: string; label: string }[];
        value?: string; onChange: (value: string | undefined) => void;
    }) => <label>{label}<select aria-label={label} value={value ?? ""} onChange={(event) => onChange(event.target.value || undefined)}>
        <option value="">{allLabel}</option>
        {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select></label>,
}));
vi.mock("@/components/not-filtered-hint", () => ({ NotFilteredHint: () => null }));

beforeEach(() => {
    vi.clearAllMocks();
    useSummaryQuery.mockReturnValue({ row: summaryRows[0], loaded: true, error: undefined, refetch: vi.fn() });
    useTableQuery.mockImplementation((source: TableSource) => {
        const rows: Record<string, unknown>[] = "[Week Start]" in source.columnMetadata ? weeklyRows
            : "[Group]" in source.columnMetadata ? groupRows : serviceRows;
        const names = Object.keys(rows[0]);
        const table = toDataTable({
            columns: names.map((name) => ({ name, dataType: "string" })),
            rows: rows.map((row) => names.map((name) => row[name])),
        } as QueryTable, source.columnMetadata);
        return { table, error: undefined, isLoading: false, refetch: vi.fn() };
    });
});

describe("A365 credits", () => {
    it("uses only dh, offers all export services, and labels costs and limits honestly", () => {
        render(<A365CreditsStage />);
        expect(screen.getByText("Export cost (USD)")).toBeTruthy();
        expect(screen.getByRole("option", { name: "All services" })).toBeTruthy();
        expect(screen.getByRole("option", { name: "Cowork / WorkIQ" })).toBeTruthy();
        expect(screen.getByRole("option", { name: "Service 1" })).toBeTruthy();
        expect(screen.getByText(/Policy reset cadence and historical limits are not supplied/)).toBeTruthy();
        expect(screen.queryByText("Allowance used")).toBeNull();
        for (const [source] of [...useTableQuery.mock.calls, ...useSummaryQuery.mock.calls]) expect(source.connection).toBe("dh");
    });

    it("applies service and group choices to the queries without changing the source", () => {
        render(<A365CreditsStage />);
        fireEvent.change(screen.getByLabelText("Service"), { target: { value: "cowork-workiq" } });
        expect(useSummaryQuery.mock.lastCall?.[0].query).toContain('"Cowork", "WorkIQ"');
        fireEvent.change(screen.getByLabelText("Group by"), { target: { value: "function" } });
        expect(useTableQuery.mock.calls.at(-1)?.[0].query).toContain("'a365_person_map'[FunctionType]");
        fireEvent.change(screen.getByLabelText("Service"), { target: { value: "" } });
        expect(useSummaryQuery.mock.lastCall?.[0].query).not.toContain("TREATAS(");
    });

    it("defaults the Cowork destination to Cowork and WorkIQ rather than all credits", () => {
        render(<A365CreditsStage focus="cowork" />);
        expect(useSummaryQuery.mock.lastCall?.[0].query).toContain('"Cowork", "WorkIQ"');
    });

    it("treats a suppressed or empty summary as unavailable rather than a zero", () => {
        useSummaryQuery.mockReturnValue({ row: protectedRows[0], loaded: true, refetch: vi.fn() });
        render(<A365CreditsStage />);
        expect(screen.getByText("No visible credits")).toBeTruthy();
        expect(screen.queryByText("Credits used")).toBeNull();
    });

    it("does not show stale results or another source after a query error", () => {
        useSummaryQuery.mockReturnValue({ row: summaryRows[0], loaded: true, error: "Cannot find measure", refetch: vi.fn() });
        render(<A365CreditsStage />);
        expect(screen.getByText(/A365 Core didn't answer/)).toBeTruthy();
        expect(screen.queryByText("Credits used")).toBeNull();
    });
});
