//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import taskRows from "./__fixtures__/value-by-task.rows.json";

type CapturedRow = Record<string, string | number | boolean | null>;

/**
 * No Cowork capture exists yet: the captured task rows, reshaped to the Cowork
 * query's columns, each weekly figure turned back into a total over `weeks`.
 * Only the grand total and task rows: the Cowork query has no category subtotals.
 */
export function coworkTaskRows(weeks: number): CapturedRow[] {
    return (taskRows as CapturedRow[])
        .filter((row) => row["[Is Grand Total]"] === true || row["[Is Group Total]"] === false)
        .map((row) => ({
            "Chat + Agent Interactions (Audit Logs)[Cowork Task Category]":
                row["Chat + Agent Interactions (Audit Logs)[Task Breakdown Category]"],
            "[Is Grand Total]": row["[Is Grand Total]"],
            "[Activity Share]": row["[Activity Share]"],
            "[Expert Equivalent Hours]": (row["[Expert Equivalent Hours Per Week]"] as number) * weeks,
            "[AI Assisted Value]": (row["[AI Assisted Value Per Week]"] as number) * weeks,
        }));
}
