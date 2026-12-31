//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { Note } from "@/components/report-panels";
import { creditSourcesText, type CreditSources } from "@/hooks/use-cowork-credit-sources";
import { formatFreshnessDate } from "@/lib/freshness";
import { vivaUsageOn } from "@/lib/optional-modules";

export interface CoworkCounting {
    /** Where the population came from: "api" (spending policies) or "groups" (the installer's Cowork groups). */
    source: string | undefined;
    /** The population's snapshot date; undefined when the model holds none. */
    asOf: string | undefined;
    /** The last complete day of audit log loaded. */
    completeTo: string | undefined;
    credits: CreditSources;
}

function populationText(source: string | undefined, asOf: string): string {
    if (source === "api") return `Members of the spending policies with Cowork on, from Copilot Cost Management (beta), as of ${asOf}.`;
    if (source === "groups") return `Members of the Cowork groups set in the installer, as of ${asOf}.`;
    return `The people Cowork is turned on for, as of ${asOf}.`;
}

/**
 * How the Cowork view counts its people, where its data comes from and how
 * complete it is, and how that lines up with the Microsoft 365 admin center's
 * Cowork report. Without a population, it explains Used Cowork alone.
 */
export function coworkCountingNotes(
    { source, asOf, completeTo, credits }: CoworkCounting,
    today: Date = new Date(),
): Note[] {
    const snapshot = formatFreshnessDate(asOf, today);
    const complete = formatFreshnessDate(completeTo, today);
    const compareWith = snapshot ? "Active plus Outside a policy" : "Used Cowork";
    return [
        { term: "Policy members", text: snapshot && populationText(source, snapshot) },
        snapshot
            ? { term: "Active", text: "Policy members with Cowork activity in the dates selected." }
            : { term: "Used Cowork", text: "People with Cowork activity in the dates selected." },
        {
            term: "Inactive",
            text: snapshot && "Policy members with none. Members without a sign-in name can't be matched, so count here too.",
        },
        {
            term: "Outside a policy",
            text: snapshot && "Cowork users who aren't current policy members, such as anyone since removed.",
        },
        {
            term: "Activity",
            text: vivaUsageOn()
                ? `The Viva Insights exports${complete ? `, complete to ${complete}` : ""}. They refresh when their queries do, so recent days may not be in yet.`
                : `The audit log${complete ? `, complete to ${complete}` : ""}. Purview can take up to 24 hours to log activity, so recent days can still fill in.`,
        },
        { term: "Credits", text: creditSourcesText(credits) },
        {
            term: "Admin center",
            text: `Copilot > Cowork > Usage opens on the last 28 days, so set the same dates here. Its Active Cowork users counts anyone who sent a prompt or had a scheduled task run: compare it with ${compareWith}.${vivaUsageOn() ? "" : " The Value tab's assisted hours are a different estimate from expert-equivalent hours."}`,
        },
    ];
}
