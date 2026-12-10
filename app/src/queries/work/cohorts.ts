//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { AUDIENCE_LABELS, PRODUCTS, type Product } from "@/lib/filters";

/** Everyone, or one product's activity. Products partition the activity, but a person can use several. */
export type WorkCohort = "all" | Product;

/** Prefixes each cohort's columns in every Work query: `[Chat Tasks]`, `[Chat Users]`… */
const prefixes: Record<WorkCohort, string> = {
    all: "All",
    copilot: "Chat",
    agents: "Agent",
    cowork: "Cowork",
    code: "Code",
    autopilot: "Autopilot",
};

/** The Work cohorts, in reading order. */
export const workCohorts: { id: WorkCohort; label: string }[] = [
    { id: "all", label: "Everyone" },
    ...PRODUCTS.map((id) => ({ id, label: AUDIENCE_LABELS[id] })),
];

/** The column prefix a cohort's figures carry, shared by every Work query. */
export function cohortPrefix(cohort: WorkCohort): string {
    return prefixes[cohort];
}

/** The task-count column a cohort binds to, shared by every Work query. */
export function cohortTaskField(cohort: WorkCohort): string {
    return `${prefixes[cohort]} Tasks`;
}
