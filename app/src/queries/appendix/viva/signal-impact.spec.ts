//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as modules from "@/lib/optional-modules";
import { toDataTable } from "@/lib/to-data-table";
import { signalImpact, withTaskDescriptions } from "../index";
import { liveColumns } from "../live-columns.fixture";
import signalRows from "./__fixtures__/signal-impact.rows.json";
import auditTaskDescriptions from "../task-descriptions.json";
import a365TaskDescriptions from "../a365-task-descriptions.json";

const taskDescriptions: Record<string, string> = { ...auditTaskDescriptions, ...a365TaskDescriptions };
const rows = signalRows as Record<string, unknown>[];

beforeEach(() => {
    vi.spyOn(modules, "vivaUsageOn").mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

describe("A365 signal impact fixture", () => {
    it("carries exactly the columns the model returns", () => {
        for (const row of rows) {
            expect(Object.keys(row).sort()).toEqual([...liveColumns.signalImpact].sort());
        }
    });

    it("gives every signal a positive human estimate, unless its description says how it is valued", () => {
        for (const row of rows) {
            const minutes = row["[Human Equivalent (Minutes)]"];
            if (typeof minutes === "number" && minutes > 0) continue;
            expect(taskDescriptions[String(row["[AI Tasks]"])]).toMatch(/valued at|no value|don't count/i);
        }
    });

    it("links every sourced estimate over https and marks the rest provisional", () => {
        for (const row of rows) {
            if (row["[Human Equivalent (Minutes)]"] == null) continue;
            const url = String(row["[Source URL]"] ?? "");
            if (url) expect(url).toMatch(/^https:\/\//);
            else {
                expect(String(row["[Research Source]"])).toMatch(/^Provisional/);
                expect(row["[Confidence]"]).toBe("Low");
            }
        }
    });
});

describe("A365 signal impact task descriptions", () => {
    const { columnMetadata } = signalImpact();
    const table = toDataTable(
        {
            columns: liveColumns.signalImpact.map((name) => ({ name })),
            rows: rows.map((row) => liveColumns.signalImpact.map((name) => row[name])),
        } as never,
        columnMetadata,
    );

    it("describes exactly the Task Breakdown the A365 model holds", () => {
        const tasks = new Set(rows.map((row) => String(row["[AI Tasks]"])));
        expect([...tasks].sort()).toEqual(Object.keys(taskDescriptions).sort());
    });

    it("gives every signal, A365 tasks included, a plain-language description", () => {
        const described = withTaskDescriptions(table);
        const last = described.columns.length - 1;
        for (const row of described.rows) {
            expect(typeof row[last]).toBe("string");
            expect(String(row[last]).trim()).not.toBe("");
        }
    });

    it("leaves A365 tasks undescribed in the audit log version", () => {
        vi.mocked(modules.vivaUsageOn).mockReturnValue(false);
        const task = Object.keys(a365TaskDescriptions)[0];
        expect(withTaskDescriptions({ columns: [{ name: "AI Tasks" }], rows: [[task]] }).rows[0][1]).toBeNull();
    });
});
