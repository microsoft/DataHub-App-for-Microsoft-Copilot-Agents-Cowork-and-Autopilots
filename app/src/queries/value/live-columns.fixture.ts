//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

/**
 * Column names as returned by the live semantic model, captured from the
 * published `ValueLens - Fabric` model with the Hourly Value and Effort
 * Scenario filters applied.
 */
export const liveColumns = {
    // Recovered valueByHabit aggregates are authored contracts, not live validation.
    valueSummary: [
        "[Expert Equivalent Hours Per Week]",
        "[AI Assisted Value]",
        "[Projected Annualised Value]",
        "[AI Assisted Value Per Week]",
        "[Currency Symbol]",
    ],
    valueByTask: [
        "Chat + Agent Interactions (Audit Logs)[Task Breakdown Group]",
        "Chat + Agent Interactions (Audit Logs)[Task Breakdown Category]",
        "[Is Grand Total]",
        "[Is Group Total]",
        "[Activity Share]",
        "[Expert Equivalent Hours Per Week]",
        "[AI Assisted Value Per Week]",
    ],
    agentValue: [
        "Chat + Agent Interactions (Audit Logs)[AgentName]",
        "[Active Agent Users]",
        "[Observed Agent Sessions]",
        "[Expert Equivalent Hours]",
        "[AI Assisted Value]",
    ],
    organizationValue: [
        "Chat + Agent Org Data[Organization]",
        "[Active Users]",
        "[Expert Equivalent Hours Per Week]",
        "[AI Assisted Value]",
    ],
    costValueWindow: ["[First Date]", "[Last Date]", "[Licensed Users]", "[Currency Symbol]"],
    costValueBySource: ["[Source]", "[Licence]", "[Scenario]", "[Hours]", "[Value]"],
    costValueAgents: ["[Agent]", "[Sessions]", "[Hours]", "[Value]"],
    // Authored from the model's measure definitions, not captured live: no published model was
    // reachable when these were written.
    valueByHabit: ["[Month]", "[Cohort]", "[People]", "[Hours]", "[Count]", "[Cumulative]", "[Total]"],
    // Cowork reads totals, for the page to divide by whole weeks. Authored from the base queries'
    // columns and measures, not captured live: no published model had Cowork data.
    valueSummaryCowork: ["[Expert Equivalent Hours]", "[AI Assisted Value]", "[Currency Symbol]"],
    valueByTaskCowork: [
        "Chat + Agent Interactions (Audit Logs)[Cowork Task Category]",
        "[Is Grand Total]",
        "[Activity Share]",
        "[Expert Equivalent Hours]",
        "[AI Assisted Value]",
    ],
    organizationValueCowork: [
        "Chat + Agent Org Data[Organization]",
        "[Active Users]",
        "[Expert Equivalent Hours]",
        "[AI Assisted Value]",
    ],
} as const;
