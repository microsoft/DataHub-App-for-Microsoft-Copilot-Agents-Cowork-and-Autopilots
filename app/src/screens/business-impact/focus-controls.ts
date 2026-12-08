//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { SMALL } from "@/lib/type-scale";
import { cn } from "@/lib/utils";

export const focusControl = cn(SMALL, "max-w-full rounded-md border border-border bg-card px-300 py-200 font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-primary");
export const functions = ["Finance", "Marketing", "Sales", "Service", "Operations", "Workforce"] as const;
