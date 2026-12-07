//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useId, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useStageFilter } from "@/hooks/stage-filter.context";
import { useFoldOpen } from "@/hooks/use-fold-open";
import { cn } from "@/lib/utils";

interface OnDemandProps {
    /** Stable for the list, such as "leaderboard-ranking". */
    id: string;
    /** The button: "Show the ranking". Closing it again says "Hide the ranking". */
    label: string;
    /** One line on what the list holds. */
    note: string;
    children: ReactNode;
    className?: string;
}

const BUTTON =
    "inline-flex items-center gap-100 rounded-md border border-border px-300 py-200-nudge text-[length:var(--text-300)] font-semibold text-foreground transition-colors hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * Holds back a long list or slow detail on a live page until it is asked for,
 * so the page's headline figures load first. Its queries start only when the
 * children mount. Once open it can be closed again, and this browser
 * remembers which way it was left. A download or report pack shows the
 * children at once.
 */
export function OnDemand({ id, label, note, children, className }: OnDemandProps) {
    const { deferDetail } = useStageFilter();
    const contentId = useId();
    const [open, setOpen] = useFoldOpen(deferDetail ? `list.${id}` : undefined);
    if (!deferDetail) return <>{children}</>;

    if (open) {
        return (
            <div className={cn("flex min-w-0 flex-col gap-200", className)}>
                <div className="flex justify-end print:hidden">
                    <button
                        type="button"
                        aria-expanded="true"
                        aria-controls={contentId}
                        onClick={() => setOpen(false)}
                        className={BUTTON}
                    >
                        {label.replace(/^Show\b/, "Hide")}
                        <ChevronUp className="icon-size-200" aria-hidden="true" />
                    </button>
                </div>
                <div id={contentId} className="min-w-0">
                    {children}
                </div>
            </div>
        );
    }

    return (
        <div
            className={cn(
                "flex flex-wrap items-center justify-between gap-300 rounded-xl border border-dashed border-border bg-card px-500 py-400 print:hidden",
                className,
            )}
        >
            <p className="max-w-[68ch] text-[length:var(--text-300)] leading-300 text-muted-foreground">{note}</p>
            <button type="button" aria-expanded="false" onClick={() => setOpen(true)} className={BUTTON}>
                {label}
                <ChevronDown className="icon-size-200" aria-hidden="true" />
            </button>
        </div>
    );
}
