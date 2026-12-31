import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { QueryTable } from "@microsoft/fabric-app-data";
import { StageFilterContext, pageStages } from "@/hooks/stage-filter.context";
import { useSummaryQuery, useTableQuery } from "@/hooks/use-table-query";
import { runtimeConfig } from "@/lib/runtime-config";
import { parseBusinessOutcomes } from "@/lib/business-outcomes";
import { toSummaryRow } from "@/lib/summary-row";
import { toDataTable } from "@/lib/to-data-table";
import { outcomeScorecard } from "@/queries/business-outcomes";
import study from "@/queries/business-outcomes/__fixtures__/study.json";
import scorecard from "@/queries/business-outcomes/__fixtures__/scorecard.json";
import { BusinessOutcomesScreen } from "./outcomes";

vi.mock("@/lib/runtime-config", () => ({ runtimeConfig: vi.fn() }));
vi.mock("@/hooks/use-table-query", () => ({ useSummaryQuery: vi.fn(), useTableQuery: vi.fn() }));
vi.mock("@/components/report-panels", () => ({ ChartPanel: ({ title }: { title: string }) => <div>{title}</div> }));
vi.mock("@/components/kpi-card", () => ({ KpiCard: ({ label }: { label: string }) => <div>{label}</div> }));
const model = { workspaceId: "00000000-0000-4000-8000-000000000001", itemId: "00000000-0000-4000-8000-000000000002" };
const plan = {
    version: 1, enabled: true, preset: "sales", processName: "Sales outcomes", sourceSystem: "CRM",
    ownerRole: "Process owner", kpiId: "opps_created", agentIds: [], unitMapping: "aggregate",
    method: "comparison", rolloutDate: "2026-06-01", baselineMonths: 12, followupMonths: 6, minGroupSize: 5, model,
};
beforeEach(() => {
    vi.mocked(runtimeConfig).mockReturnValue({ host: "fabric", rayfin: {}, semanticModels: { bo: model }, businessOutcomes: parseBusinessOutcomes(plan) });
    vi.mocked(useSummaryQuery).mockReturnValue({ loaded: true, row: toSummaryRow(study as QueryTable), error: undefined, refetch: vi.fn() });
    vi.mocked(useTableQuery).mockReturnValue({ table: toDataTable(scorecard as QueryTable, outcomeScorecard(5).columnMetadata), isLoading: false, error: undefined, refetch: vi.fn() });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const showOverview = () => render(<StageFilterContext.Provider value={pageStages("outcomes-overview")}><BusinessOutcomesScreen /></StageFilterContext.Provider>);

describe("business outcome evidence gates", () => {
    it("does not query an unconnected plan or substitute demo numbers", () => {
        vi.mocked(runtimeConfig).mockReturnValue({ host: "fabric", rayfin: {}, semanticModels: {}, businessOutcomes: parseBusinessOutcomes(plan) });
        showOverview();
        expect(screen.getByText("Connect agents to business outcomes")).toBeTruthy();
        expect(useSummaryQuery).not.toHaveBeenCalled();
        expect(useTableQuery).not.toHaveBeenCalled();
    });
    it("labels the source sample and only enables comparison when the saved window aligns", () => {
        showOverview();
        expect(screen.getByText("Sample / unverified source")).toBeTruthy();
        expect(vi.mocked(useTableQuery).mock.calls[0][0].query).toContain("VAR Compare = TRUE()");
    });
    it("withholds comparison after a plan change without pretending the source study changed", () => {
        vi.mocked(runtimeConfig).mockReturnValue({ host: "fabric", rayfin: {}, semanticModels: { bo: model }, businessOutcomes: parseBusinessOutcomes({ ...plan, baselineMonths: 6 }) });
        showOverview();
        expect(screen.getByRole("status").textContent).toContain("Comparison estimates are withheld");
        expect(vi.mocked(useTableQuery).mock.calls[0][0].query).toContain("VAR Compare = FALSE()");
    });
});
