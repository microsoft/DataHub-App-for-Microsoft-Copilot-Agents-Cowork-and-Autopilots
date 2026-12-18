import { describe, expect, it } from "vitest";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { toDataTable } from "@/lib/to-data-table";
import { copilotCostAggregates, studioAzureBilling, studioAzureDaily } from "@/queries/consumption";
import { rightSizing, rightSizingPeople, summarizeRightSizing } from "@/queries/efficiency/right-sizing";
import { samples, sum } from "./sample-data";
import { syntheticQueryResult } from "./synthetic-model";

function rows(source: { query: string; columnMetadata: ColumnMetadataMap }, declared = true) {
    const result = syntheticQueryResult(source.query, declared ? source.columnMetadata : undefined);
    if (result.status !== "success") throw new Error(result.error.message);
    return toDataTable(result.table, source.columnMetadata);
}
const column = (table: ReturnType<typeof rows>, name: string) => {
    const index = table.columns.findIndex(entry => entry.name === name);
    return table.rows.map(row => row[index]);
};
const coworkCredits = sum(samples.consumption.PersonServiceCreditsMetrics, row => Number(row["Total Copilot Credits used"]));

describe("Cost Management sample", () => {
    it("reports service, funding and balance parts that reconcile with the Cowork credits", () => {
        const source = copilotCostAggregates();
        const result = syntheticQueryResult(source.query, source.columnMetadata);
        if (result.status !== "success") throw new Error(result.error.message);
        const index = (name: string) => result.table.columns.findIndex(entry => entry.name === `[${name}]`);
        const part = (name: string) => result.table.rows.filter(row => row[index("Part")] === name);
        const total = (name: string) => sum(part(name), row => row[index("Consumed")] as number);
        expect(total("Service")).toBeCloseTo(coworkCredits, 0);
        expect(total("Funding")).toBeCloseTo(coworkCredits, 0);
        const [latest] = part("Balance");
        expect(latest[index("Consumed")]).toBeCloseTo(coworkCredits, 0);
        expect(latest[index("Remaining")]).toBeCloseTo(samples.terms.prepaid_credit_balance - coworkCredits, 0);
    });

    it("bills the Studio export's pay-as-you-go credits in Azure at the PAYG rate", () => {
        // The screen reads the summary without declaring its columns, as the live model would return them.
        const billed = rows(studioAzureBilling(), false);
        const payg = sum(samples.consumption.StudioTenantDaily, row => Number(row["Pay as you go Consumed Quantity"] || 0));
        expect(column(billed, "Studio Credits")[0]).toBe(payg);
        expect(column(billed, "Total Cost")[0]).toBeCloseTo(payg * samples.terms.credit_rate, 0);
        expect(sum(column(rows(studioAzureDaily()), "Credits") as number[], value => value)).toBe(payg);
    });
});

describe("CoworkBilling sample", () => {
    it("summarizes complete action and cohort groups that match the people drill", () => {
        const summary = summarizeRightSizing(rows(rightSizing()));
        const people = rows(rightSizingPeople());
        expect(summary?.people).toBe(people.rows.length);
        expect(summary?.delta).toBe(sum(column(people, "Allowance Delta") as number[], value => value));
        const hold = rows(rightSizingPeople("Hold"));
        expect(hold.rows.length).toBeGreaterThan(0);
        expect(new Set(column(hold, "Seat Action"))).toEqual(new Set(["Hold"]));
        expect(rows(rightSizingPeople("(No recommendation)")).rows).toEqual([]);
    });
});
