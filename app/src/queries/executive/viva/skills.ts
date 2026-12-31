//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

/**
 * Kinds of work that say nothing about what Copilot was used for, so they
 * never count: general chat and assistance in the audit log, and their
 * Viva Insights export counterparts. The executive `.dax` files list the same
 * names; a test keeps the two in step.
 */
export const EXCLUDED_KINDS = [
    "General Chat",
    "General Assistance",
    "General assistance / Other",
    "Chat: Other prompts",
    "Other Copilot actions",
    "Agent session (no use case)",
    "No use case attributed",
] as const;
