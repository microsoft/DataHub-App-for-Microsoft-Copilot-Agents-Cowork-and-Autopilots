//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------
import { EyeOff } from "lucide-react";
import type { HiddenPage } from "@/components/destinations";
import { cn } from "@/lib/utils";

const TEXT = "text-[length:var(--text-200)] leading-200";

/** Says which pages this install leaves out, and what turns each one on. */
export function HiddenPagesNote({ pages }: { pages: readonly HiddenPage[] }) {
    if (pages.length === 0) return null;
    return (
        <details className="rounded-md border border-border px-300 py-200">
            <summary className={cn(TEXT, "flex cursor-pointer items-center gap-200 text-muted-foreground hover:text-foreground")}>
                <EyeOff className="icon-size-200 shrink-0" aria-hidden="true" />
                {pages.length === 1 ? "1 page not set up" : `${pages.length} pages not set up`}
            </summary>
            <ul aria-label="Pages not set up" className="mt-200 flex flex-col gap-200">
                {pages.map((page) => (
                    <li key={page.id} className={cn(TEXT, "flex flex-col")}>
                        <span className="font-semibold text-foreground">{page.label}</span>
                        <span className="text-muted-foreground">{page.reason}</span>
                    </li>
                ))}
            </ul>
            <p className={cn(TEXT, "mt-200 text-muted-foreground")}>An admin can add them by running the installer's Update.</p>
        </details>
    );
}
