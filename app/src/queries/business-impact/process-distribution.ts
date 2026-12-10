//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { DataTable } from "@microsoft/fabric-visuals-core";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { impactConnection, impactFilters, withImpactYear } from "./process-scorecard";
import baseQuery from "./process-distribution.dax?raw";

const columnMetadata: ColumnMetadataMap = {
    "[Process]": { name: "Process" },
    "[Band]": { name: "Band" },
    "[Sort]": { name: "Sort", format: "0" },
    "[Items]": { name: "Items", format: "#,##0" },
    "[Kind]": { name: "Kind" },
};

export function processDistribution(year?: number) {
    return { connection: impactConnection, filters: impactFilters, query: withImpactYear(baseQuery, year), columnMetadata };
}

export const distributionProcesses = ["ar", "ap", "r2r", "buyer", "category", "sales"] as const;
export type DistributionProcess = typeof distributionProcesses[number];

export interface DistributionBand { label: string; items: number }
export interface ProcessDistribution {
    bands: DistributionBand[];
    /** Items in the process that the chart cannot place, such as clearings without a due date. */
    excluded: number;
}

const labels: Record<DistributionProcess, Record<string, string>> = {
    ar: { "on-time": "On or before due date", "late-1-7": "1–7 days late", "late-8-30": "8–30 days late", "late-over-30": "Over 30 days late" },
    ap: { "no-block": "No payment block" },
    r2r: { "not-flagged": "No reversal flag", flagged: "Reversal or reversed" },
    buyer: { "same-day": "Same day", "days-1-3": "1–3 days", "days-4-7": "4–7 days", "over-week": "Over a week" },
    category: { "with-contract": "With contract reference", "no-contract": "No contract reference" },
    sales: { "no-block": "No block", "delivery-block": "Delivery block", "billing-block": "Billing block only" },
};
const excludedBands: Partial<Record<DistributionProcess, string>> = { ar: "no-due-date", buyer: "not-released" };
const SHOWN_BLOCK_CODES = 4;
const isProcess = (value: unknown): value is DistributionProcess => distributionProcesses.includes(value as DistributionProcess);

/** Reads the distribution query into one chart-ready distribution per process, keeping source block codes rather than inventing reasons. */
export function toProcessDistributions(table: DataTable): Record<DistributionProcess, ProcessDistribution> {
    const position = (name: string) => {
        const index = table.columns.findIndex(column => column.name === name);
        if (index < 0) throw new Error(`Business impact is missing the ${name} column. Check the connected model contract.`);
        return index;
    };
    const at = { process: position("Process"), band: position("Band"), sort: position("Sort"), items: position("Items"), kind: position("Kind") };
    const result = Object.fromEntries(distributionProcesses.map(p => [p, { bands: [] as DistributionBand[], excluded: 0 }])) as Record<string, ProcessDistribution> as Record<DistributionProcess, ProcessDistribution>;
    const blocks: DistributionBand[] = [];
    const rows = table.rows.map(row => ({ process: row[at.process], band: row[at.band], sort: row[at.sort], items: row[at.items], kind: row[at.kind] }))
        .sort((a, b) => Number(a.sort) - Number(b.sort) || Number(b.items) - Number(a.items));
    for (const { process, band, items, kind } of rows) {
        if (!isProcess(process) || typeof band !== "string" || typeof items !== "number" || !Number.isInteger(items) || items < 0) {
            throw new Error("Business impact returned an invalid process distribution. Check the connected model contract.");
        }
        if (kind === "excluded" && excludedBands[process] === band) {
            result[process].excluded += items;
        } else if (kind === "band" && process === "ap" && band.startsWith("block:") && band.length > 6) {
            blocks.push({ label: `Payment block code ${band.slice(6)}`, items });
        } else if (kind === "band" && Object.hasOwn(labels[process], band)) {
            result[process].bands.push({ label: labels[process][band], items });
        } else {
            throw new Error(`Business impact returned an unknown ${process} distribution band.`);
        }
    }
    const shown = blocks.slice(0, blocks.length > SHOWN_BLOCK_CODES ? SHOWN_BLOCK_CODES - 1 : SHOWN_BLOCK_CODES);
    const other = blocks.slice(shown.length).reduce((sum, block) => sum + block.items, 0);
    result.ap.bands.push(...shown, ...(other > 0 ? [{ label: "Other payment block codes", items: other }] : []));
    return result;
}
