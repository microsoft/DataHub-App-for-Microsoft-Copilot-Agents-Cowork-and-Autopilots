//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { productMeasure, type Product } from "@/lib/filters";

/**
 * The Leaderboard's cohorts: everyone, or one product. They count sessions
 * rather than tasks.
 */
export type LeaderboardCohort = "all" | Product;

/** The DAX expressions one cohort's tables and cards bind to. */
export interface LeaderboardMeasures {
    users: string;
    sessions: string;
    perUser: string;
    perWeek: string;
}

interface CohortDefinition {
    id: LeaderboardCohort;
    label: string;
    measures: LeaderboardMeasures;
    /** Prefixes this cohort's columns in the summary query: `[Chat Users]`, `[Chat Sessions]`… */
    summaryPrefix: string;
}

const EVERYONE: LeaderboardMeasures = {
    users: "[All Active Users]",
    sessions: "[Observed Sessions]",
    perUser: "[Observed Sessions per User]",
    perWeek: "[Observed Sessions per User per Week]",
};

/** Everyone's measures narrowed to one product's activity. */
function forProduct(product: Product): LeaderboardMeasures {
    return {
        users: productMeasure(EVERYONE.users, product),
        sessions: productMeasure(EVERYONE.sessions, product),
        perUser: productMeasure(EVERYONE.perUser, product),
        perWeek: productMeasure(EVERYONE.perWeek, product),
    };
}

const definitions: readonly CohortDefinition[] = [
    { id: "all", label: "Everyone", summaryPrefix: "All", measures: EVERYONE },
    { id: "copilot", label: "Copilot Chat", summaryPrefix: "Chat", measures: forProduct("copilot") },
    {
        id: "agents",
        label: "Agents",
        summaryPrefix: "Agent",
        measures: {
            users: "[Active Agent Users]",
            sessions: "[Observed Agent Sessions]",
            perUser: "[Observed Agent Sessions per User]",
            perWeek: "[Observed Agent Sessions per User per Week]",
        },
    },
    {
        id: "cowork",
        label: "Cowork",
        summaryPrefix: "Cowork",
        measures: {
            users: "[Cowork Users]",
            sessions: "[Observed Cowork Sessions]",
            perUser: "[Observed Cowork Sessions per User]",
            perWeek: "[Observed Cowork Sessions per User per Week]",
        },
    },
    { id: "code", label: "Code", summaryPrefix: "Code", measures: forProduct("code") },
    { id: "autopilot", label: "Autopilot", summaryPrefix: "Autopilot", measures: forProduct("autopilot") },
];

const byId = new Map(definitions.map((definition) => [definition.id, definition]));

function definition(cohort: LeaderboardCohort): CohortDefinition {
    const found = byId.get(cohort);
    if (!found) throw new Error(`Unknown leaderboard cohort "${cohort}".`);
    return found;
}

/** The leaderboard cohorts, in reading order. */
export const leaderboardCohorts: { id: LeaderboardCohort; label: string }[] = definitions.map(({ id, label }) => ({
    id,
    label,
}));

export function leaderboardMeasures(cohort: LeaderboardCohort): LeaderboardMeasures {
    return definition(cohort).measures;
}

/** The summary query's columns for one cohort. */
export function leaderboardSummaryColumns(cohort: LeaderboardCohort): LeaderboardMeasures {
    const prefix = definition(cohort).summaryPrefix;
    return {
        users: `[${prefix} Users]`,
        sessions: `[${prefix} Sessions]`,
        perUser: `[${prefix} Per User]`,
        perWeek: `[${prefix} Per Week]`,
    };
}

/**
 * Fills a leaderboard query template's measure placeholders with one
 * cohort's measure expressions.
 */
export function withCohortMeasures(template: string, cohort: LeaderboardCohort): string {
    const measures = leaderboardMeasures(cohort);
    return template
        .replaceAll("__USERS__", measures.users)
        .replaceAll("__SESSIONS__", measures.sessions)
        .replaceAll("__PER_WEEK__", measures.perWeek);
}
