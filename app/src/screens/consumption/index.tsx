//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useStageFilter } from "@/hooks/stage-filter.context";
import { useMemo } from "react";
import { CommercialTermsProvider } from "@/components/commercial-terms-provider";
import { consumptionCreditsLegacy, stageAnchor } from "@/components/destinations";
import { QueryError } from "@/components/query-states";
import { SourceEmpty, SourceError } from "@/components/source-states";
import { isBusyMessage } from "@/lib/query-scheduler";
import { isConnectionConfigured } from "@/lib/connections";
import { runtimeConfig } from "@/lib/runtime-config";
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
import { a365Connection, consumptionConnection } from "@/queries/shared";
import { AzureStage } from "./azure-stage";
import { BudgetRunwayStage } from "./budget-runway-stage";
import { A365CreditsStage } from "./a365-credits-stage";
import { CoworkStage } from "./cowork-stage";
import { CopilotCostStage } from "./copilot-cost-stage";
import { OverviewStage } from "./overview-stage";
import { CrossVendorPanel } from "@/screens/cross-vendor/page-panel-gate";
import { useConsumptionSummary, useConsumptionTable } from "./data";
import { RatesBar } from "./rates-bar";
import { StudioStage } from "./studio-stage";
import { ForecastStage } from "./forecast-stage";
import { ChargebackStage } from "./chargeback-stage";

const DETAIL_STAGES = ["budget-runway", "chargeback", "forecast", "studio-credits", "azure-spend"] as const;

/**
 * The A365 exports version reads credits from A365. The audit log version
 * keeps Consumption Central's views; A365 add-on credits follow as their own
 * stage, or lead when Consumption Central isn't connected.
 */
export function ConsumptionScreen() {
    const { show } = useStageFilter();
    const models = runtimeConfig().semanticModels;
    const a365 = isConnectionConfigured(models, a365Connection);
    const cc = isConnectionConfigured(models, consumptionConnection);
    const legacyCredits = consumptionCreditsLegacy();
    const details = DETAIL_STAGES.find((stage) => show(stage));
    const legacyStage = legacyCredits
        ? show("consumption-overview") ? "consumption-overview" : show("cowork-credits") ? "cowork-credits" : undefined
        : undefined;
    const ccStage = legacyStage ?? details;
    return (
        <div className="flex flex-col gap-600">
            {!legacyCredits && show("consumption-overview") && (a365 ? <A365CreditsStage /> : (
                <SourceEmpty anchor={stageAnchor("consumption-overview")} page="Copilot credits" model="A365 Core"
                    title="A365 credits unavailable"
                    description="Connect the A365 Core model (dh) and load Consumption Insights. Other usage and billing sources are not substitutes for this export." />
            ))}
            {!legacyCredits && show("cowork-credits") && (a365 ? <A365CreditsStage focus="cowork" /> : (
                <SourceEmpty anchor={stageAnchor("cowork-credits")} page="Cowork / WorkIQ credits" model="A365 Core"
                    title="A365 credits unavailable"
                    description="Connect A365 Core (dh) to read Cowork and WorkIQ from Consumption Insights. No other credits source is substituted." />
            ))}
            {ccStage && (cc ? (
                <CommercialTermsProvider><ConsumptionDetails legacyCredits={legacyCredits} /></CommercialTermsProvider>
            ) : (
                <SourceEmpty anchor={stageAnchor(ccStage)} page="Billing details" model="DataHub App consumption"
                    title="Billing details unavailable"
                    description="The optional DataHub App consumption model (cc) is not configured. Connect it for Studio tenant billing, Azure and commercial-term scenarios. A365 credits are not tenant billing." />
            ))}
            {legacyCredits && a365 && show("a365-credits") && <A365CreditsStage stage="a365-credits" />}
        </div>
    );
}

function ConsumptionDetails({ legacyCredits }: { legacyCredits: boolean }) {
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
    const anchor = stageAnchor(legacyCredits && show("consumption-overview") ? "consumption-overview"
        : legacyCredits && show("cowork-credits") ? "cowork-credits"
        : DETAIL_STAGES.find((stage) => show(stage)) ?? "studio-credits");
    const source = { anchor, page: legacyCredits ? "Consumption" : "Billing details", model: "DataHub App consumption" };
    const azureCurrency =
        azure.kind === "solution" ? azure.currencies[0] : azure.kind === "foundry" ? azure.currency : undefined;

    const optionsBusy = isBusyMessage(optionsResult.error);
    if (optionsResult.error !== undefined && !optionsBusy) {
        return (
            <SourceError
                {...source}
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
                    {...source}
                    title="No consumption yet"
                    description="DataHub App's consumption model is connected, but holds no Cowork, Copilot Studio or Azure usage. Once its lakehouse is loaded and the model refreshes, this page fills in."
                />
                {legacyCredits && show("consumption-overview") && <CopilotCostStage />}
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-800">
            {/* Throttled slicer choices only cost the slicers: each stage still loads, or fails, on its own. */}
            {optionsBusy && optionsResult.error && <QueryError message={optionsResult.error} onRetry={optionsResult.refetch} />}
            {!inPack && !show("forecast") && <RatesBar azureCurrency={azureCurrency} />}
            {legacyCredits && show("consumption-overview") && <OverviewStage />}
            {legacyCredits && show("consumption-overview") && <CopilotCostStage />}
            {legacyCredits && show("consumption-overview") && <CrossVendorPanel page="consumption" />}
            {show("budget-runway") && <BudgetRunwayStage options={options} azure={azure} sources={sources.row} />}
            {show("chargeback") && <ChargebackStage />}
            {show("forecast") && <ForecastStage />}
            {legacyCredits && show("cowork-credits") && <CoworkStage options={options} rates={rates} />}
            {show("studio-credits") && <StudioStage options={options} rates={rates} />}
            {show("azure-spend") && <AzureStage options={options} />}
        </div>
    );
}
