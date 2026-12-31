import { describe, expect, it } from "vitest";
import { comparisonPlanned, outcomesConnected, parseBusinessOutcomes, studyWindowMatches } from "./business-outcomes";

const plan = {
    version: 1, enabled: true, preset: "it-service", processName: "Incident resolution", sourceSystem: "ITSM",
    ownerRole: "Service owner", kpiId: "handle-minutes", agentIds: ["support-agent"], unitMapping: "aggregate",
    method: "observed", baselineMonths: 6, followupMonths: 3, minGroupSize: 5,
};
describe("business outcomes measurement plans", () => {
    it("keeps older and disabled installs off", () => {
        expect(parseBusinessOutcomes(undefined)).toBeUndefined();
        expect(parseBusinessOutcomes({ version: 1, enabled: false })).toBeUndefined();
    });
    it("persists an incomplete plan without implying a connection or a comparison", () => {
        const config = parseBusinessOutcomes({ ...plan, kpiId: "", unitMapping: "not-mapped" })!;
        expect(outcomesConnected(config, {})).toBe(false);
        expect(comparisonPlanned(config)).toBe(false);
    });
    it.each([
        { minGroupSize: 0 }, { minGroupSize: 4 }, { followupMonths: 2.5 }, { baselineMonths: 0 },
        { rolloutDate: "2026-02-30" }, { rolloutDate: "not-a-date" }, { method: "causal" },
        { model: { itemId: "not-an-id" } }, { agentIds: [null] }, { ownerRole: "" },
        { kpiId: "SUM(cost)" }, { agentIds: ["same", "same"] }, { agentIds: ["person@example.com"] },
    ])("rejects unsafe configuration %j", (change) => {
        expect(() => parseBusinessOutcomes({ ...plan, ...change })).toThrow("Business outcomes configuration");
    });
    it("requires the configured connection and the exact study window", () => {
        const model = { workspaceId: "00000000-0000-4000-8000-000000000001", itemId: "00000000-0000-4000-8000-000000000002" };
        const config = parseBusinessOutcomes({ ...plan, method: "comparison", rolloutDate: "2026-06-01", model })!;
        expect(outcomesConnected(config, { bo: model })).toBe(true);
        expect(outcomesConnected(config, { bo: { ...model, itemId: "00000000-0000-4000-8000-000000000003" } })).toBe(false);
        expect(comparisonPlanned(config)).toBe(true);
        expect(studyWindowMatches(config, { "[Go Live]": "2026-06-01T00:00:00", "[Baseline Months]": 6, "[Followup Months]": 3 })).toBe(true);
        expect(studyWindowMatches(config, { "[Go Live]": "2026-07-01", "[Baseline Months]": 6, "[Followup Months]": 3 })).toBe(false);
    });
});
