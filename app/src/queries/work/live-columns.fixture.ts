//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

/**
 * Column names as returned by the live semantic model, captured by running
 * each `.dax` file against the published `ValueLens - Fabric` model.
 *
 * The Work queries lean on this harder than Adoption does. Several measures
 * the Power BI report binds to — `AI Tasks per Active User per Week`,
 * `UsersInteractingWithAgents`, `Agent AI Tasks Per User Per Week` — do not
 * exist in the published model at all, and `Agent AI Tasks` no longer matches
 * its definition in the shipped `.pbit`. Every measure used here was confirmed
 * live first; these fixtures are what stops that confirmation going stale.
 */
export const liveColumns = {
    // Recovery totals and concentration columns are authored contracts, not live validation.
    workSummary: [
        "[All Tasks]",
        "[Chat Tasks]",
        "[Agent Tasks]",
        "[Cowork Tasks]",
        "[Code Tasks]",
        "[Autopilot Tasks]",
        "[All Users]",
        "[Chat Users]",
        "[Agent Users]",
        "[Cowork Users]",
        "[Code Users]",
        "[Autopilot Users]",
        "[All Rate]",
        "[Chat Rate]",
        "[Agent Rate]",
        "[Cowork Rate]",
        "[Code Rate]",
        "[Autopilot Rate]",
    ],
    topOutcome: ["[Top Value Outcome]"],
    taskBreakdown: ["[Dimension]", "[Category]", "[Tasks]", "[Share]"],
    // Authored contract: the same columns as taskBreakdown, grouped by Cowork Task Category.
    taskBreakdownCowork: ["[Dimension]", "[Category]", "[Tasks]", "[Share]"],
    surfaceUsage: [
        "[Lens]",
        "[Category]",
        "[All Tasks]",
        "[Chat Tasks]",
        "[Agent Tasks]",
        "[Cowork Tasks]",
        "[Code Tasks]",
        "[Autopilot Tasks]",
    ],
    leaderboardSummary: {
        all: ["[All Users]", "[All Sessions]", "[All Per User]", "[All Per Week]"],
        copilot: ["[Chat Users]", "[Chat Sessions]", "[Chat Per User]", "[Chat Per Week]", "[Chat Tasks]"],
        agents: ["[Agent Users]", "[Agent Sessions]", "[Agent Per User]", "[Agent Per Week]", "[Agent Tasks]"],
        cowork: ["[Cowork Users]", "[Cowork Sessions]", "[Cowork Per User]", "[Cowork Per Week]", "[Cowork Tasks]"],
        code: ["[Code Users]", "[Code Sessions]", "[Code Per User]", "[Code Per Week]", "[Code Tasks]"],
        autopilot: [
            "[Autopilot Users]",
            "[Autopilot Sessions]",
            "[Autopilot Per User]",
            "[Autopilot Per Week]",
            "[Autopilot Tasks]",
        ],
    },
    leaderboardConcentration: ["[Count]", "[Cumulative]", "[People]", "[Total]"],
    leaderboardPeople: [
        "Chat + Agent Org Data[Organization]",
        "Chat + Agent Interactions (Audit Logs)[Audit_UserId]",
        "[Is Grand Total]",
        "[Is Group Total]",
        "[Active Users]",
        "[Sessions]",
        "[Sessions Per User Per Week]",
        "[Total]",
    ],
    leaderboardTasks: [
        "Chat + Agent Interactions (Audit Logs)[AppHost]",
        "Chat + Agent Interactions (Audit Logs)[Behavior_Enriched_Full]",
        "[Is Grand Total]",
        "[Is Group Total]",
        "[Active Users]",
        "[Sessions]",
        "[Sessions Per User Per Week]",
    ],
    // The demo tenant has no Cowork sessions, so these were captured by
    // running the same Task Category → Task Breakdown rollup with the Everyone
    // measures; the Cowork query itself was confirmed to run live.
    leaderboardCoworkTasks: [
        "Chat + Agent Interactions (Audit Logs)[Task Breakdown Group]",
        "Chat + Agent Interactions (Audit Logs)[Task Breakdown Category]",
        "[Is Grand Total]",
        "[Is Group Total]",
        "[Active Users]",
        "[Sessions]",
        "[Sessions Per User Per Week]",
    ],
} as const;
