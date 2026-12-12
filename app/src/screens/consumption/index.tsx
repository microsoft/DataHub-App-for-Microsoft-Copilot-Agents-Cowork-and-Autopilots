//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useStageFilter } from "@/hooks/stage-filter.context";
import { useMemo } from "react";
import { CommercialTermsProvider } from "@/components/commercial-terms-provider";
import { stageAnchor } from "@/components/destinations";
import { QueryError } from "@/components/query-states";
import { SourceEmpty, SourceError } from "@/components/source-states";
import { isBusyMessage } from "@/lib/query-scheduler";
import { readText } from "@/lib/summary-row";
import {
    azureMode,
    azureSource,
    consumptionNotes,
    consumptionOptions,
    consumptionSources,
    hasConsumptionData,
    readConsumptionOptions,
} from "@/queries/consumption";
import { consumptionConnection } from "@/queries/shared";
import { AzureStage } from "./azure-stage";
import { BudgetRunwayStage } from "./budget-runway-stage";
import { CoworkStage } from "./cowork-stage";
import { CopilotCostStage } from "./copilot-cost-stage";
import { OverviewStage } from "./overview-stage";
import { useConsumptionSummary, useConsumptionTable } from "./data";
import { RatesBar } from "./rates-bar";
import { StudioStage } from "./studio-stage";
import { CrossVendorPanel } from "@/screens/cross-vendor/page-panel-gate";
import { ForecastStage } from "./forecast-stage";
import { ChargebackStage } from "./chargeback-stage";

const SOURCE = { anchor: stageAnchor("consumption-overview"), page: "Consumption", model: "DataHub App consumption" };

/**
 * Consumption Central's consumption and cost pages: every product side by
 * side, then Cowork / Work IQ, Copilot Studio and Azure in turn. The slicer
 * choices and credit rates are read once here and shared by every stage, and
 * every cost is priced at the rates and pack balance saved in the app.
 */
export function ConsumptionScreen() {
    return (
        <CommercialTermsProvider>
            <ConsumptionPage />
        </CommercialTermsProvider>
    );
}

function ConsumptionPage() {
    const optionsResult = useConsumptionTable(consumptionOptions());
    const options = useMemo(
        () => (optionsResult.table ? readConsumptionOptions(optionsResult.table) : undefined),
        [optionsResult.table],
    );
    const notes = useConsumptionSummary(consumptionNotes());
    const rates = readText(notes.row, "[Rates In Use]");
    const sources = useConsumptionSummary(consumptionSources());
    const azureSourceRow = useConsumptionSummary(azureSource()).row;
    const azure = useMemo(() => azureMode(azureSourceRow), [azureSourceRow]);
    const { show, inPack } = useStageFilter();
    const azureCurrency =
        azure.kind === "solution" ? azure.currencies[0] : azure.kind === "foundry" ? azure.currency : undefined;

    const optionsBusy = isBusyMessage(optionsResult.error);
    if (optionsResult.error !== undefined && !optionsBusy) {
        return (
            <SourceError
                {...SOURCE}
                alias={consumptionConnection}
                message={optionsResult.error}
                onRetry={optionsResult.refetch}
            />
        );
    }

    if (sources.row && !hasConsumptionData(sources.row)) {
        return (
            <div className="flex flex-col gap-800">
                <SourceEmpty
                    {...SOURCE}
                    title="No consumption yet"
                    description="DataHub App's consumption model is connected, but holds no Cowork, Copilot Studio or Azure usage. Once its lakehouse is loaded and the model refreshes, this page fills in."
                />
                {show("consumption-overview") && <CopilotCostStage />}
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-800">
            {/* Throttled slicer choices only cost the slicers: each stage still loads, or fails, on its own. */}
            {optionsBusy && optionsResult.error && <QueryError message={optionsResult.error} onRetry={optionsResult.refetch} />}
            {!inPack && !show("forecast") && <RatesBar azureCurrency={azureCurrency} />}
            {show("consumption-overview") && <OverviewStage />}
            {show("consumption-overview") && <CopilotCostStage />}
            {show("consumption-overview") && <CrossVendorPanel page="consumption" />}
            {show("budget-runway") && <BudgetRunwayStage options={options} azure={azure} sources={sources.row} />}
            {show("chargeback") && <ChargebackStage />}
            {show("forecast") && <ForecastStage />}
            {show("cowork-credits") && <CoworkStage options={options} rates={rates} />}
            {show("studio-credits") && <StudioStage options={options} rates={rates} />}
            {show("azure-spend") && <AzureStage options={options} />}
        </div>
    );
}
