//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SummaryRow } from "@/lib/summary-row";
import type { DateSpan } from "@/queries/value";
import { useCoworkHours } from "./use-cowork-hours";

const mocks = vi.hoisted(() => ({
    weeks: undefined as DateSpan | undefined,
    row: undefined as SummaryRow | undefined,
    asked: [] as { query: string; extra: readonly string[] }[],
}));

vi.mock("@/hooks/use-cowork-weeks", () => ({
    useCoworkWeeks: () => ({ weeks: mocks.weeks, loaded: true, error: undefined, refetch: () => undefined }),
}));
vi.mock("@/hooks/use-table-query", () => ({
    useSummaryQuery: (source: { query: string }, extra: readonly string[] = []) => {
        mocks.asked.push({ query: source.query, extra });
        return { row: mocks.row, loaded: true, error: undefined, refetch: () => undefined };
    },
}));

beforeEach(() => {
    mocks.weeks = { from: "2026-06-07", to: "2026-08-01" };
    mocks.row = { "[Cowork Hours]": 30 };
    mocks.asked.length = 0;
});

describe("useCoworkHours", () => {
    it("counts Cowork's hours at typical effort over the whole weeks, a week at a time", () => {
        const { result } = renderHook(() => useCoworkHours(true));
        expect(result.current).toMatchObject({ perWeek: 3.75, weekCount: 8, loaded: true });
        const asked = mocks.asked.at(-1);
        expect(asked?.query).toContain('"Cowork Hours"');
        expect(asked?.extra.join("\n")).toContain("DATE(2026, 6, 7)");
        expect(asked?.extra.join("\n")).toContain("DATE(2026, 8, 1)");
        expect(asked?.extra).toContain(`TREATAS({"Typical"}, 'Effort Scenario'[Scenario])`);
    });

    it("asks nothing, and shows no figure, without a whole week or outside Cowork", () => {
        mocks.weeks = undefined;
        const none = renderHook(() => useCoworkHours(true));
        expect(none.result.current).toMatchObject({ perWeek: undefined, weeks: undefined, loaded: true });
        expect(mocks.asked.at(-1)?.query).toBe("");

        mocks.weeks = { from: "2026-06-07", to: "2026-08-01" };
        const off = renderHook(() => useCoworkHours(false));
        expect(off.result.current).toMatchObject({ perWeek: undefined, weeks: undefined, loaded: true });
        expect(mocks.asked.at(-1)?.query).toBe("");
    });
});
