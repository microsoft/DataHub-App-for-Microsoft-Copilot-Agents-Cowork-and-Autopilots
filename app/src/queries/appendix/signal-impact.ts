//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { DataTable } from "@microsoft/fabric-visuals-core";
import { vivaUsageOn } from "@/lib/optional-modules";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection } from "../shared";
import query from "./signal-impact.dax?raw";
import taskDescriptions from "./task-descriptions.json";
import a365TaskDescriptions from "./a365-task-descriptions.json";

const columnMetadata: ColumnMetadataMap = {
    "[Signal]": { name: "Signal", displayName: "Signal" },
    "[AI Tasks]": { name: "AI Tasks", displayName: "Task Breakdown" },
    "[Use Case]": { name: "Use Case", displayName: "Use case" },
    "[Value Outcome]": { name: "Value Outcome", displayName: "Value outcome" },
    "[Human Equivalent (Minutes)]": {
        name: "Human Equivalent (Minutes)",
        displayName: "Human minutes",
        format: "0",
    },
    "[Research Source]": { name: "Research Source", displayName: "Research source" },
    "[Source URL]": { name: "Source URL", displayName: "Source URL" },
    "[Confidence]": { name: "Confidence", displayName: "Confidence" },
    "[Category]": { name: "Category", displayName: "Task Category" },
};

const descriptions = new Map<string, string>(Object.entries(taskDescriptions));
// Audit-log tasks match the Fabric templates' Behavior Value Map; A365 tasks are added by the A365 builders.
const a365Descriptions = new Map<string, string>([...descriptions, ...Object.entries(a365TaskDescriptions)]);

/**
 * Adds a plain-language Description of each Task Breakdown. The text ships with
 * the app, as in the templates, so models deployed before the column existed
 * show it too; a task with no entry is left blank.
 */
export function withTaskDescriptions(table: DataTable): DataTable {
    const index = table.columns.findIndex((column) => column.name === "AI Tasks");
    const known = vivaUsageOn() ? a365Descriptions : descriptions;
    return {
        ...table,
        columns: [...table.columns, { name: "Description", displayName: "Description" }],
        rows: table.rows.map((row) => {
            const task = index < 0 ? undefined : row[index];
            return [...row, (typeof task === "string" && known.get(task)) || null];
        }),
    };
}

/**
 * The app's Signal → Impact reference: each audit-log signal, the Task
 * Breakdown it maps to, and the model's human-time baseline and research source.
 *
 * `Behavior Value Map` holds the signals and `Human Time Estimates` the
 * editable minutes; they are joined on Behavior with LOOKUPVALUE so the query
 * does not depend on which way the model's relationship filters.
 */
export function signalImpact() {
    return { connection, query, columnMetadata };
}
