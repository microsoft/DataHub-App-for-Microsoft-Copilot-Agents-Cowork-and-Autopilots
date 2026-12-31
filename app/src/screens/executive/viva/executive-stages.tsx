//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useStageFilter } from "@/hooks/stage-filter.context";
import { QueryEmpty, QueryError } from "@/components/query-states";
import { useFilterContext } from "@/hooks/filter.context";
import { isBusyMessage } from "@/lib/query-scheduler";
import { CrossVendorPanel } from "@/screens/cross-vendor/page-panel-gate";
import { AttentionStage } from "./attention-stage";
import { BottomLineStage } from "./bottom-line-stage";
import { GrowingStage } from "./growing-stage";
import { LandingStage } from "./landing-stage";
import { useExecutiveData } from "./use-executive-data";

/** The Executive summary for the A365 exports version: AI tasks and outcomes rather than hours. */
export function VivaExecutiveStages() {
    const data = useExecutiveData();
    const { optionsError, retryOptions } = useFilterContext();
    const { show } = useStageFilter();

    // Every stage here is held to the dates with activity, so without them there is nothing to show yet.
    if (optionsError) {
        return (
            <QueryError
                message={
                    isBusyMessage(optionsError.message)
                        ? optionsError.message
                        : `The dates with Copilot activity couldn't be read: ${optionsError.message}`
                }
                onRetry={retryOptions}
            />
        );
    }
    if (data.range.settled && !data.range.range) {
        return (
            <QueryEmpty
                title="No Copilot activity in this date range"
                description="Choose a date range that overlaps the days with Copilot activity. The summary covers only those days."
            />
        );
    }
    return (
        <div className="flex flex-col gap-800">
            {show("the-bottom-line") && <BottomLineStage data={data} />}
            {show("the-bottom-line") && <CrossVendorPanel page="executive" />}
            {show("is-it-growing") && <GrowingStage data={data} />}
            {show("where-it-is-landing") && <LandingStage data={data} />}
            {show("what-needs-attention") && <AttentionStage data={data} />}
        </div>
    );
}
