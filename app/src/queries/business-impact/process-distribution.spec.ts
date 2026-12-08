// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { processDistribution, toProcessDistributions } from "./process-distribution";

const table = (rows: unknown[][]): DataTable => ({ columns: ["Process", "Band", "Sort", "Items", "Kind"].map(name => ({ name })), rows });

describe("Business impact item distributions", () => {
    it("applies the source-year scope through the validated year filter", () => {
        expect(processDistribution().query).toContain("REMOVEFILTERS('Date')");
        expect(processDistribution(2016).query).toContain("TREATAS({2016}, 'Date'[Year])");
        expect(() => processDistribution(2016.5)).toThrow("whole calendar year");
    });

    it("keeps excluded items out of the bands and groups smaller payment-block codes", () => {
        const result = toProcessDistributions(table([
            ["ar", "late-1-7", 2, 1, "band"], ["ar", "on-time", 1, 8, "band"], ["ar", "no-due-date", 5, 4, "excluded"],
            ["ap", "no-block", 1, 5, "band"],
            ...["A", "B", "C", "D", "E"].map((code, i) => ["ap", `block:${code}`, 2, 10 - i, "band"]),
        ]));
        expect(result.ar).toEqual({ excluded: 4, bands: [{ label: "On or before due date", items: 8 }, { label: "1–7 days late", items: 1 }] });
        expect(result.ap.bands.map(b => [b.label, b.items])).toEqual([
            ["No payment block", 5], ["Payment block code A", 10], ["Payment block code B", 9], ["Payment block code C", 8], ["Other payment block codes", 13],
        ]);
        expect(result.sales).toEqual({ bands: [], excluded: 0 });
    });

    it("rejects bands and columns outside the model contract", () => {
        expect(() => toProcessDistributions(table([["ar", "early", 1, 3, "band"]]))).toThrow("unknown ar distribution band");
        expect(() => toProcessDistributions(table([["ar", "on-time", 1, 1.5, "band"]]))).toThrow("invalid process distribution");
        expect(() => toProcessDistributions({ columns: [], rows: [] })).toThrow("missing the Process column");
    });
});
