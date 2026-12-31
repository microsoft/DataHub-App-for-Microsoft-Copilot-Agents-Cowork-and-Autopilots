//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { runtimeConfig } from "@/lib/runtime-config";
import { vivaUsageOn } from "@/lib/optional-modules";

export const DEFAULT_APP_NAME = "DataHub App";
export const PREVIEW_APP_NAME = "DataHub App";
/** Edition titles: usage from the audit log and APIs, or from the Viva Insights (Agent 365) exports. */
export const API_EDITION_TITLE = "DataHub (API version)";
export const VIVA_EDITION_TITLE = "DataHub (Viva)";

export function appDisplayName(): string {
    return import.meta.env.VITE_APP_NAME?.trim() ||
        (import.meta.env.VITE_DATAHUB_PREVIEW === "true" ? PREVIEW_APP_NAME : DEFAULT_APP_NAME);
}

/** The app's title: a deployment-specific name, else its edition. The demo keeps the product name. */
export function appTitle(): string {
    if (import.meta.env.VITE_APP_NAME?.trim() || runtimeConfig().demo) return appDisplayName();
    return vivaUsageOn() ? VIVA_EDITION_TITLE : API_EDITION_TITLE;
}

export function appDisplayNameWithArticle(): string {
    return `a ${appDisplayName()}`;
}
