//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import type { Note } from "@/components/report-panels";
import { coworkCountingNotes, type CoworkCounting } from "./cowork-counting";

const TODAY = new Date("2026-07-20T12:00:00Z");

const COUNTING: CoworkCounting = {
    source: "api",
    asOf: "2026-07-19",
    completeTo: "2026-07-18",
    credits: { kind: "weeks", viva: { from: "2026-05-03", to: "2026-06-27" }, api: undefined },
};

function texts(notes: readonly Note[]): Record<string, string> {
    return Object.fromEntries(notes.flatMap((note) => (note.text ? [[note.term, note.text]] : [])));
}

describe("coworkCountingNotes", () => {
    it("names where the policy members come from and when", () => {
        const notes = texts(coworkCountingNotes(COUNTING, TODAY));
        expect(notes["Policy members"]).toBe(
            "Members of the spending policies with Cowork on, from Copilot Cost Management (beta), as of 19 Jul.",
        );
        expect(Object.keys(notes)).toEqual([
            "Policy members",
            "Active",
            "Inactive",
            "Outside a policy",
            "Activity",
            "Credits",
            "Admin center",
        ]);
        expect(notes["Credits"]).toBe("Viva Insights' export, by person and service, for 3 May – 27 Jun 2026.");
        expect(notes["Admin center"]).toContain("compare it with Active plus Outside a policy.");

        const groups = texts(coworkCountingNotes({ ...COUNTING, source: "groups" }, TODAY));
        expect(groups["Policy members"]).toBe("Members of the Cowork groups set in the installer, as of 19 Jul.");
    });

    it("explains Used Cowork alone without a population", () => {
        const notes = texts(coworkCountingNotes({ ...COUNTING, asOf: undefined, credits: { kind: "unknown" } }, TODAY));
        expect(Object.keys(notes)).toEqual(["Used Cowork", "Activity", "Admin center"]);
        expect(notes["Admin center"]).toContain("compare it with Used Cowork.");
    });

    it("dates the audit log only when its loads are known", () => {
        expect(texts(coworkCountingNotes(COUNTING, TODAY))["Activity"]).toMatch(/^The audit log, complete to 18 Jul\. Purview /);
        expect(texts(coworkCountingNotes({ ...COUNTING, completeTo: undefined }, TODAY))["Activity"]).toMatch(
            /^The audit log\. Purview /,
        );
    });
});
