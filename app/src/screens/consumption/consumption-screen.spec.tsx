//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ConsumptionScreen } from "./index";

const { useConsumptionTable, useConsumptionSummary, state } = vi.hoisted(() => ({
    useConsumptionTable: vi.fn(),
    useConsumptionSummary: vi.fn(),
    state: {
        stage: "studio-credits",
        models: {} as Record<string, { workspaceId: string; itemId: string }>,
        modules: {} as { vivaUsage?: boolean },
    },
}));
vi.mock("./data", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./data")>()),
    useConsumptionTable,
    useConsumptionSummary,
}));
vi.mock("@/hooks/stage-filter.context", () => ({
    useStageFilter: () => ({ show: (stage: string) => stage === state.stage, inPack: true }),
}));
vi.mock("@/lib/runtime-config", () => ({ runtimeConfig: () => ({ semanticModels: state.models, modules: state.modules }) }));
vi.mock("@/components/commercial-terms-provider", () => ({
    CommercialTermsProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./studio-stage", () => ({ StudioStage: () => <h2>Studio billing</h2> }));
vi.mock("./a365-credits-stage", () => ({ A365CreditsStage: () => <h2>A365 credits</h2> }));
vi.mock("./overview-stage", () => ({ OverviewStage: () => <h2>Legacy consumption overview</h2> }));
vi.mock("./cowork-stage", () => ({ CoworkStage: () => <h2>Legacy Cowork credits</h2> }));
vi.mock("./copilot-cost-stage", () => ({ CopilotCostStage: () => null }));
vi.mock("@/screens/cross-vendor/page-panel-gate", () => ({ CrossVendorPanel: () => null }));

const MODEL = { workspaceId: "11111111-2222-3333-4444-555555555555", itemId: "66666666-7777-8888-9999-aaaaaaaaaaaa" };
beforeEach(() => {
    state.stage = "studio-credits";
    state.models = { cc: MODEL };
    state.modules = {};
    useConsumptionTable.mockReturnValue({ table: undefined, error: undefined, isLoading: true, refetch: vi.fn() });
    useConsumptionSummary.mockReturnValue({ row: undefined });
});

afterEach(() => {
    vi.clearAllMocks();
});

describe("ConsumptionScreen when its slicer choices fail", () => {
    it("keeps every stage when Power BI is only busy, with a retry for the choices", () => {
        const refetch = vi.fn();
        useConsumptionTable.mockReturnValue({ table: undefined, error: "Too many requests", isLoading: false, refetch });
        useConsumptionSummary.mockReturnValue({ row: undefined });
        render(<ConsumptionScreen />);

        expect(screen.getByText("Power BI is busy")).toBeTruthy();
        expect(screen.getByRole("heading", { name: "Studio billing" })).toBeTruthy();
        expect(screen.queryByText(/didn't answer/)).toBeNull();
        screen.getByRole("button", { name: "Try again" }).click();
        expect(refetch).toHaveBeenCalledOnce();
    });

    it("still says the model didn't answer when the error is something else", () => {
        useConsumptionTable.mockReturnValue({ table: undefined, error: "Cannot find table 'Credits'.", isLoading: false, refetch: vi.fn() });
        useConsumptionSummary.mockReturnValue({ row: undefined });
        render(<ConsumptionScreen />);

        expect(screen.getByText(/didn't answer/)).toBeTruthy();
        expect(screen.queryByText("Power BI is busy")).toBeNull();
        expect(screen.queryByRole("heading", { name: "Studio billing" })).toBeNull();
    });
});

describe("Consumption source boundaries", () => {
    it.each(["consumption-overview", "cowork-credits"])("renders %s from dh without querying Consumption Central", (stage) => {
        state.models = { dh: MODEL };
        state.stage = stage;
        render(<ConsumptionScreen />);
        expect(screen.getByRole("heading", { name: "A365 credits" })).toBeTruthy();
        expect(useConsumptionTable).not.toHaveBeenCalled();
        expect(useConsumptionSummary).not.toHaveBeenCalled();
    });

    it.each(["consumption-overview", "cowork-credits"])("never substitutes CC for missing A365 on selected %s", (stage) => {
        state.stage = stage;
        state.modules.vivaUsage = true;
        render(<ConsumptionScreen />);
        expect(screen.getByText("A365 credits unavailable")).toBeTruthy();
        expect(useConsumptionTable).not.toHaveBeenCalled();
        expect(useConsumptionSummary).not.toHaveBeenCalled();
    });

    it("keeps unavailable optional billing separate from a configured dh model", () => {
        state.models = { dh: MODEL };
        render(<ConsumptionScreen />);
        expect(screen.getByText("Billing details unavailable")).toBeTruthy();
        expect(useConsumptionTable).not.toHaveBeenCalled();
        expect(useConsumptionSummary).not.toHaveBeenCalled();
    });

    it.each(["consumption-overview", "cowork-credits"])("does not fetch CC options for %s on the A365 exports version with both models", (stage) => {
        state.models = { dh: MODEL, cc: MODEL };
        state.modules.vivaUsage = true;
        state.stage = stage;
        render(<ConsumptionScreen />);
        expect(screen.getByRole("heading", { name: "A365 credits" })).toBeTruthy();
        expect(useConsumptionTable).not.toHaveBeenCalled();
        expect(useConsumptionSummary).not.toHaveBeenCalled();
    });

    it.each([
        ["consumption-overview", "Legacy consumption overview"],
        ["cowork-credits", "Legacy Cowork credits"],
    ])("keeps %s from CC on the audit log version with the A365 add-on", (stage, heading) => {
        state.models = { dh: MODEL, cc: MODEL };
        state.stage = stage;
        render(<ConsumptionScreen />);
        expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
        expect(screen.queryByRole("heading", { name: "A365 credits" })).toBeNull();
    });

    it("shows the A365 add-on's credits as their own stage next to CC", () => {
        state.models = { dh: MODEL, cc: MODEL };
        state.stage = "a365-credits";
        render(<ConsumptionScreen />);
        expect(screen.getByRole("heading", { name: "A365 credits" })).toBeTruthy();
        expect(useConsumptionTable).not.toHaveBeenCalled();
    });

    it.each([
        ["consumption-overview", "Legacy consumption overview"],
        ["cowork-credits", "Legacy Cowork credits"],
    ])("preserves %s for an existing CC-only install", (stage, heading) => {
        state.stage = stage;
        render(<ConsumptionScreen />);
        expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
        expect(screen.queryByText("A365 credits unavailable")).toBeNull();
        expect(screen.queryByRole("heading", { name: "A365 credits" })).toBeNull();
        expect(useConsumptionTable).toHaveBeenCalledOnce();
        expect(useConsumptionSummary).toHaveBeenCalled();
    });
});
