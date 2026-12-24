import { afterEach, describe, expect, it, vi } from "vitest";
import { availableDestinations, destinations, hasOwnTab, openStage, type DestinationId } from "@/components/destinations";
import { pageStages } from "@/hooks/stage-filter.context";
import { availableChapters, chapterFor, sectionStages } from "./narrative";
import { cleanStages } from "./report-pack";
import * as modules from "./optional-modules";
import * as config from "./runtime-config";

const available = (...ids: DestinationId[]) => destinations.filter((destination) => ids.includes(destination.id));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("question-led navigation", () => {
    it("keeps Core-only costs usable without billing-only tabs or unsupported right-sizing", () => {
        const semanticModels = { dh: {
            workspaceId: "00000000-0000-4000-8000-000000000001",
            itemId: "00000000-0000-4000-8000-000000000002",
        } };
        vi.spyOn(config, "runtimeConfig").mockReturnValue({ ...config.buildTimeConfig(), semanticModels, modules: config.parseModules({ core: false, vivaUsage: true }) });
        const installed = availableDestinations(semanticModels);
        expect(installed.some(destination => destination.id === "consumption")).toBe(true);
        expect(installed.some(destination => destination.id === "optimization")).toBe(false);
        expect(sectionStages({ destination: "consumption", label: "Costs" }).map(stage => stage.id))
            .toEqual(["consumption-overview", "cowork-credits"]);
    });
    it("places existing deep links under the new chapters without changing their query destination", () => {
        expect(chapterFor("feedback", "feedback")?.id).toBe("adoption");
        expect(chapterFor("work-patterns", "m365-suite")?.id).toBe("readiness");
        expect(chapterFor("agent-evaluation", "agent-performance")?.id).toBe("governance");
        expect(chapterFor("business-impact", "impact-opportunities")?.id).toBe("readiness");
        expect(chapterFor("business-impact", "impact-processes")?.id).toBe("business-impact");
    });

    it("keeps optional-only installations usable without exposing ValueLens stages", () => {
        const result = availableChapters(available("consumption", "optimization", "agent-evaluation"), "microsoft");
        expect(result.map(({ label }) => label)).toEqual(["Cost & consumption", "Optimise", "Governance"]);
        expect(result[2].sections.map(({ destination }) => destination)).toEqual(["agent-evaluation"]);
    });

    it("adds vendor views to relevant chapters only in the all-vendor scope", () => {
        const installed = available("executive", "adoption", "consumption", "cross-vendor");
        expect(availableChapters(installed, "microsoft").flatMap(({ sections }) => sections).some(({ destination }) => destination === "cross-vendor")).toBe(false);
        const sections = availableChapters(installed, "all").flatMap(({ sections }) => sections);
        expect(sections.filter(({ destination }) => destination === "cross-vendor").flatMap(sectionStages).map(({ id }) => id).sort())
            .toEqual(destinations.find(({ id }) => id === "cross-vendor")!.stages.map(({ id }) => id).sort());
    });

    it("shows the Cloud & AI spend mock-up only in the all-vendor scope, with every stage in a chapter", () => {
        const installed = available("executive", "finops");
        expect(availableChapters(installed, "microsoft").flatMap(({ sections }) => sections).some(({ destination }) => destination === "finops")).toBe(false);
        const placed = availableChapters(installed, "all").flatMap(({ sections }) => sections.filter(({ destination }) => destination === "finops").flatMap(sectionStages));
        expect(placed.map(({ id }) => id).sort()).toEqual(destinations.find(({ id }) => id === "finops")!.stages.filter(hasOwnTab).map(({ id }) => id).sort());
        expect(chapterFor("finops", "fin-unit")?.id).toBe("value");
        expect(chapterFor("finops", "fin-forecast")?.id).toBe("readiness");
    });

    it("opens a merged stage on its parent tab, below the headline stage", () => {
        const finops = destinations.find(({ id }) => id === "finops")!;
        expect(openStage(finops, "fin-models")).toBe("fin-portfolio");
        expect(pageStages("fin-portfolio").show("fin-models")).toBe(true);
        expect(pageStages("fin-portfolio").show("fin-unit")).toBe(false);
        const impact = availableChapters(available("business-impact"), "microsoft");
        expect(sectionStages(impact[0].sections[0]).map(({ id }) => id)).not.toContain("impact-connect");
    });

    it("moves opportunities out of impact topics and removes retired heavy-users packs", () => {
        const impact = availableChapters(available("business-impact"), "microsoft");
        expect(impact.map(({ id }) => id)).toEqual(["business-impact", "readiness"]);
        expect(sectionStages(impact[0].sections[0]).map(({ id }) => id)).not.toContain("impact-opportunities");
        expect(cleanStages(["habit-licence", "adoption", "idle-licenses"])).toEqual(["adoption", "idle-licenses"]);
    });

    it("integrates exports into the narrative instead of adding a competing A365 chapter", () => {
        const result = availableChapters(available("a365"), "microsoft");
        expect(result.map(chapter => chapter.id)).toEqual(["executive", "adoption", "consumption", "value", "efficiency", "governance"]);
        expect(chapterFor("a365", "a365-value")?.id).toBe("value");
        expect(chapterFor("a365", "a365-sources")?.id).toBe("governance");
        expect(chapterFor("a365", "a365-session-cost")?.id).toBe("consumption");
        expect(chapterFor("a365", "a365-spend-cap")?.id).toBe("efficiency");
    });

    it("shows a real setup path without exposing unconnected process or outcome metrics", () => {
        vi.stubEnv("VITE_BUSINESS_IMPACT_DEMO", "false");
        vi.spyOn(modules, "vivaUsageOn").mockReturnValue(true);
        const result = availableChapters(available("business-impact"), "microsoft");
        expect(result.map(chapter => chapter.id)).toEqual(["business-impact"]);
        expect(result.flatMap(chapter => chapter.sections.flatMap(sectionStages)).map(stage => stage.id)).toEqual(["outcomes-setup"]);
    });
});
