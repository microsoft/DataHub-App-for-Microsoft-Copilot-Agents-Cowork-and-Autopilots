//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SummaryRow } from "@/lib/summary-row";
import { creditSourcesText, readCreditSources, useCoworkCreditSources } from "./use-cowork-credit-sources";

const mocks = vi.hoisted(() => ({
    asked: [] as string[],
    result: { row: undefined as SummaryRow | undefined, loaded: true, error: undefined as string | undefined },
}));

vi.mock("@/hooks/use-cowork-weeks", () => ({ CONSUMPTION_CONFIGURED: true, SKIP: { connection: "", query: "" } }));
vi.mock("@/hooks/use-consumption-query", () => ({
    useConsumptionSummary: (source: { query: string }) => {
        mocks.asked.push(source.query);
        return mocks.result;
    },
}));

const BOTH: SummaryRow = {
    "[Viva First Week]": "2026-05-03T00:00:00",
    "[Viva Last Week]": "2026-06-21T00:00:00",
    "[API First Week]": "2026-06-28T00:00:00",
    "[API Last Week]": "2026-07-12T00:00:00",
};

const API_ONLY: SummaryRow = { ...BOTH, "[Viva First Week]": null, "[Viva Last Week]": null };

beforeEach(() => {
    mocks.asked.length = 0;
    mocks.result = { row: BOTH, loaded: true, error: undefined };
});

describe("readCreditSources", () => {
    it("reads each source's days, to the last day of its last week", () => {
        expect(readCreditSources(true, { row: BOTH, loaded: true })).toEqual({
            kind: "weeks",
            viva: { from: "2026-05-03", to: "2026-06-27" },
            api: { from: "2026-06-28", to: "2026-07-18" },
        });
        expect(readCreditSources(true, { row: API_ONLY, loaded: true })).toMatchObject({ kind: "weeks", viva: undefined });
    });

    it("reads Viva alone from a template without a credit source", () => {
        const error = "Column 'CreditsSource' in table 'CreditsWeekly' cannot be found or may not be used in this expression.";
        expect(readCreditSources(true, { row: undefined, loaded: false, error })).toEqual({ kind: "viva" });
    });

    it("is unknown without Consumption Central or a readable answer", () => {
        expect(readCreditSources(false, { row: BOTH, loaded: true })).toEqual({ kind: "unknown" });
        expect(readCreditSources(true, { row: undefined, loaded: false })).toEqual({ kind: "unknown" });
        expect(readCreditSources(true, { row: undefined, loaded: false, error: "The connection was closed." })).toEqual({
            kind: "unknown",
        });
    });
});

describe("creditSourcesText", () => {
    it("names each source and its dates, a line each", () => {
        expect(creditSourcesText(readCreditSources(true, { row: BOTH, loaded: true }))).toBe(
            "Viva Insights' export, by person and service, for 3 May – 27 Jun 2026.\n" +
                "Copilot Cost Management (beta), for 28 Jun – 18 Jul 2026: each person's daily total is split between Cowork and Work IQ by the tenant's mix that day, so it's an estimate on days both were used.",
        );
    });

    it("names one source alone, and nothing without one", () => {
        expect(creditSourcesText(readCreditSources(true, { row: API_ONLY, loaded: true }))).toMatch(
            /^Copilot Cost Management \(beta\), for 28 Jun – 18 Jul 2026: /,
        );
        expect(creditSourcesText({ kind: "viva" })).toBe("Viva Insights' export, by person and service.");
        expect(creditSourcesText({ kind: "weeks", viva: undefined, api: undefined })).toBeUndefined();
        expect(creditSourcesText({ kind: "unknown" })).toBeUndefined();
    });
});

describe("useCoworkCreditSources", () => {
    it("asks only while enabled", () => {
        expect(renderHook(() => useCoworkCreditSources(true)).result.current).toMatchObject({ kind: "weeks" });
        expect(mocks.asked.at(-1)).toContain('"Viva First Week"');

        expect(renderHook(() => useCoworkCreditSources(false)).result.current).toEqual({ kind: "unknown" });
        expect(mocks.asked.at(-1)).toBe("");
    });
});
