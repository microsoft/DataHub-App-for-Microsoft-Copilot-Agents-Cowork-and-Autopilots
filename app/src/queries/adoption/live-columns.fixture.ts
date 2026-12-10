//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

/**
 * Column names as returned by the live semantic model, captured from
 * `npx fabric-app-data query vl --file <query>.dax` against the
 * `ValueLens - Fabric` model.
 *
 * These exist so the query modules fail loudly if a measure is renamed. The
 * published model already diverges from the shipped `.pbit` — it carries 198
 * measures against the template's 176, with `Net ROI` and
 * `Expert Equivalent Hours` renamed — so drift between a customer's model and
 * this app is the expected failure mode, not an edge case.
 */
export const liveColumns = {
    activationSummary: [
        "[All Active]",
        "[All Inactive]",
        "[All Total]",
        "[All Active Pct]",
        // Authored: per-product splits of the model's active-user measure.
        "[Chat Active]",
        "[Chat NotUsing]",
        "[Chat Active Pct]",
        "[Agent Active]",
        "[Agent NotUsing]",
        "[Agent Active Pct]",
        // Authored additions using the model's existing Cowork user measure.
        "[Cowork Active]",
        "[Cowork NotUsing]",
        "[Cowork Active Pct]",
        "[Code Active]",
        "[Code NotUsing]",
        "[Code Active Pct]",
        "[Autopilot Active]",
        "[Autopilot NotUsing]",
        "[Autopilot Active Pct]",
    ],
    activationByOrg: [
        "Chat + Agent Org Data[Organization]",
        "[All Active]",
        "[All Inactive]",
        "[Chat Active]",
        "[Chat NotUsing]",
        "[Agent Active]",
        "[Agent NotUsing]",
        "[Cowork Active]",
        "[Cowork NotUsing]",
        "[Code Active]",
        "[Code NotUsing]",
        "[Autopilot Active]",
        "[Autopilot NotUsing]",
    ],
    // Authored, not captured: 'Cowork Policy Members' is new to the model, and
    // ROW and SUMMARIZECOLUMNS name these columns exactly as the query does.
    activationSummaryCowork: [
        "[Cowork Population]",
        "[Cowork Active]",
        "[Cowork Inactive]",
        "[Cowork Active Pct]",
        "[Cowork Users]",
        "[Cowork Outside]",
        "[Population As Of]",
        "[Population Source]",
    ],
    activationByOrgCowork: [
        "Chat + Agent Org Data[Organization]",
        "[Cowork Active]",
        "[Cowork Inactive]",
    ],
    adoptionSummary: [
        "[Overall Users]",
        "[Overall Sessions]",
        "[Overall Hours Wk]",
        "[Overall Top Outcome]",
        "[Chat Users]",
        "[Agent Users]",
        "[Cowork Users]",
        "[Cowork Hours Wk]",
        "[Cowork Top Outcome]",
        "[Code Users]",
        "[Autopilot Users]",
    ],
    adoptionSummarySpuw: [
        "[Overall SPUW]",
        "[Chat SPUW]",
        "[Agent SPUW]",
        "[Cowork SPUW]",
        "[Code SPUW]",
        "[Autopilot SPUW]",
    ],
    adoptionCoworkHours: ["[Cowork Hours]"],
    adoptionTrend: [
        "Chat + Agent Interactions (Audit Logs)[WeekStart]",
        "[Copilot Chat]",
        "[Agents]",
        "[Cowork]",
        "[Code]",
        "[Autopilot]",
        "[All Sessions]",
        "[Hours]",
    ],
    // Authored, not captured: SUMMARIZECOLUMNS and ROW name these columns
    // exactly as the query does, and 'Cowork Policy Members' is new to the model.
    adoptionTrendCowork: [
        "Chat + Agent Interactions (Audit Logs)[WeekStart]",
        "[Used Cowork]",
        "[Cowork]",
        "[All Sessions]",
        "[Hours]",
    ],
    adoptionTrendPopulation: [
        "Chat + Agent Interactions (Audit Logs)[WeekStart]",
        "[Policy members]",
    ],
    adoptionTrendWindow: ["[First Date]", "[Loaded To]"],
    habitSummary: [
        "[Month]",
        "[Power]",
        "[Power Pct]",
        "[Habitual]",
        "[Habitual Pct]",
        "[Developing]",
        "[Developing Pct]",
        "[Beginner]",
        "[Beginner Pct]",
        "[Inactive]",
        "[Inactive Pct]",
    ],
    habitTrend: [
        "Chat + Agent Interactions (Audit Logs)[MonthStart]",
        "Stage Legend[Stage]",
        "[Users]",
    ],
    trendHeatmap: [
        "Chat + Agent Org Data[Organization]",
        "Chat + Agent Interactions (Audit Logs)[WeekStart]",
        "[Active Users]",
        "[Active Days Per User]",
        "[Expert Hours Per User]",
        "[Sessions Per User]",
    ],
    trendHeatmapHeadline: [
        "[Active Users Headline]",
        "[Active Days Headline]",
        "[Expert Hours Headline]",
        "[Sessions Headline]",
    ],
} as const;
