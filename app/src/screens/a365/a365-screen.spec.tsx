//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { A365Screen } from "./index";

const { useSummaryQuery } = vi.hoisted(() => ({ useSummaryQuery: vi.fn() }));
vi.mock("@/hooks/use-table-query", () => ({ useSummaryQuery, useTableQuery: vi.fn() }));
vi.mock("@/hooks/stage-filter.context", () => ({ useStageFilter: () => ({ show: (id: string) => id === "a365-overview", inPack: false }) }));

const summary = (row: Record<string, unknown> | undefined, error?: string) => ({ row, loaded: true, error, refetch: vi.fn() });

afterEach(() => {
    vi.clearAllMocks();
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
});
