//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

/**
 * Column names as returned by the live semantic models, captured with
 * `scripts/capture-query-fixture.mjs` against the `ValueLens - Fabric` model
 * and, for credits, `Consumption Central`. The rows sit in `__fixtures__`.
 * The task columns that replaced the modelled hours (`Agent Tasks`, the
 * monthly `Copilot/Agent/Cowork Tasks` and `Tasks Per Seat Month`) were
 * derived from the captured rows, not captured; recapture when a model is
 * to hand.
 */
export const liveColumns = {
    executiveSummary: [
        "[Tasks]",
        "[People]",
        "[Weeks]",
        "[Skills Available]",
        "[Licensed Seats]",
        "[Seats In Use]",
        "[Seats In Use Pct]",
        "[Unlicensed Users]",
        "[Habit Month]",
        "[Habitual Pct]",
        "[Power Pct]",
        "[Agent Users]",
        "[Agent Tasks]",
        "[Agents In Use]",
        "[Satisfaction]",
        "[Feedback]",
        "[People With Organization]",
    ],
    executiveMonths: [
        "[Month Start]",
        "[Copilot Tasks]",
        "[Agent Tasks]",
        "[Cowork Tasks]",
        "[Tasks]",
        "[Seats In Use Pct]",
        "[Habit Pct]",
        "[Satisfaction]",
        "[Feedback]",
    ],
    executiveDepartments: [
        "Chat + Agent Org Data[Organization]",
        "[Licensed Seats]",
        "[Seats In Use Pct]",
        "[Habit Pct]",
        "[Tasks]",
        "[People]",
        "[Tasks Per Seat Month]",
    ],
    executiveWorkKinds: [
        "Chat + Agent Interactions (Audit Logs)[Task Breakdown Category]",
        "[Tasks]",
        "[People]",
    ],
    executiveCredits: ["[Month Start]", "[Studio Credits]", "[Cowork Credits]"],
    executiveCreditDates: ["[Last Date]"],
} as const;
