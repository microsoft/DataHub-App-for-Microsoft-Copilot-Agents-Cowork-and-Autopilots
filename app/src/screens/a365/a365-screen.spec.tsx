//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { A365Screen } from "./index";

const { useSummaryQuery, useTableQuery, stage, lite } = vi.hoisted(() => ({
    useSummaryQuery: vi.fn(),
    useTableQuery: vi.fn(),
    stage: { id: "a365-overview" },
    lite: { on: false },
}));
vi.mock("@/hooks/use-table-query", () => ({ useSummaryQuery, useTableQuery }));
vi.mock("@/lib/optional-modules", async (original) => ({
    ...(await original<typeof import("@/lib/optional-modules")>()),
    liteOn: () => lite.on,
}));
vi.mock("@/hooks/stage-filter.context", () => ({ useStageFilter: () => ({ show: (id: string) => id === stage.id, inPack: false }) }));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: "light" }) }));
vi.mock("@/components/report-panels", () => ({
    ChartPanel: ({ title }: { title: string }) => <div>{title}</div>,
    KpiRowState: ({ children }: { children: unknown }) => <div>{children as never}</div>,
    Panel: () => null,
}));

const summary = (row: Record<string, unknown> | undefined, error?: string) => ({ row, loaded: true, error, refetch: vi.fn() });

afterEach(() => {
    vi.clearAllMocks();
    stage.id = "a365-overview";
    lite.on = false;
});

describe("A365Screen", () => {
    it("says why nobody is linked to org data when the exports are de-identified", () => {
        useSummaryQuery.mockReturnValue(summary({ "[Copilot Active Users]": 120, "[People Linked]": null }));
        render(<A365Screen />);
        expect(screen.getByText(/exports are de-identified/)).toBeTruthy();
    });

    it("drops the note once people are linked", () => {
        useSummaryQuery.mockReturnValue(summary({ "[Copilot Active Users]": 120, "[People Linked]": 95 }));
        render(<A365Screen />);
        expect(screen.queryByText(/exports are de-identified/)).toBeNull();
    });

    it("names the Viva Insights exports as the source and when they last loaded", () => {
        useSummaryQuery.mockReturnValue(summary({ "[Copilot Active Users]": 120, "[Last Loaded]": "2026-05-04T09:30:00Z" }));
        render(<A365Screen />);
        expect(screen.getByText(/From the Viva Insights exports, last loaded 4 May 2026/)).toBeTruthy();
    });

    it("says the model didn't answer when the summary fails", () => {
        useSummaryQuery.mockReturnValue(summary(undefined, "Cannot find table 'a365_m365_person_week'."));
        render(<A365Screen />);
        expect(screen.getByText(/didn't answer/)).toBeTruthy();
    });

    it("shows use cases by taxonomy domain once the use-case exports load", () => {
        stage.id = "a365-value";
        useSummaryQuery.mockReturnValue(summary({ "[Copilot Active Users]": 120 }));
        useTableQuery.mockReturnValue({ table: { rows: [{ Domain: "Sales" }] }, error: undefined, isLoading: false, refetch: vi.fn() });
        render(<A365Screen />);
        expect(screen.getByText("Use-case sessions by domain")).toBeTruthy();
    });

    it("falls back to the agent use-case table when the taxonomy isn't in the model", () => {
        stage.id = "a365-value";
        useSummaryQuery.mockReturnValue(summary({ "[Copilot Active Users]": 120 }));
        useTableQuery.mockReturnValue({ table: undefined, error: "Cannot find table 'a365_task_taxonomy_dim'.", isLoading: false, refetch: vi.fn() });
        render(<A365Screen />);
        expect(screen.getByText("Sessions by use case")).toBeTruthy();
        expect(screen.queryByText("Use-case sessions by domain")).toBeNull();
    });

    it("on Lite, says use cases need Fabric or Azure without asking the model", () => {
        lite.on = true;
        stage.id = "a365-value";
        useSummaryQuery.mockReturnValue(summary({ "[Copilot Active Users]": 120 }));
        render(<A365Screen />);
        expect(screen.getByText("Needs Fabric or Azure")).toBeTruthy();
        expect(useTableQuery).not.toHaveBeenCalled();
    });
});
