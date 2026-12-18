import { describe, expect, it } from "vitest";
import { applyDaxFilters, treatAs } from "@/lib/dax-filters";
import { toDataTable, type ColumnMetadataMap } from "@/lib/to-data-table";
import { conversationsSummary, topicHealth } from "@/queries/agent-evaluation/conversations";
import { evaluationOptions, GROUP_BY_COLUMNS, readEvaluationOptions } from "@/queries/agent-evaluation/options";
import { performanceByGroup, performanceSummary } from "@/queries/agent-evaluation/performance";
import { syntheticQueryResult } from "./synthetic-model";
import { samples } from "./sample-data";

type Query = { query: string; columnMetadata?: ColumnMetadataMap };
function objects(source: Query, filters: string[] = []) {
    const result = syntheticQueryResult(applyDaxFilters(source.query, filters), source.columnMetadata);
    if (result.status !== "success") throw Error(result.error.message);
    const { columns, rows } = result.table;
    return rows.map(row => Object.fromEntries(columns.map((column, index) => [column.name.replace(/^.*\[/, "").replace(/\]$/, ""), row[index]])));
}

describe("synthetic Agent Evaluator conversations", () => {
    it("offers the sample window, Studio agents and every group-by column with data", () => {
        const options = evaluationOptions();
        const result = syntheticQueryResult(options.query, options.columnMetadata);
        if (result.status !== "success") throw Error(result.error.message);
        const read = readEvaluationOptions(toDataTable(result.table, options.columnMetadata));
        expect(read.firstDate).toBe(samples.evaluator.map(row => row.transcript_date).sort()[0]);
        expect(read.agents.map(agent => agent.value)).toContain("Workday Absence Agent");
        for (const group of GROUP_BY_COLUMNS) expect(read.groupCounts[group.id], group.id).toBe(2);
    });

    it("summarises every conversation and narrows to one agent", () => {
        const all = objects(performanceSummary())[0];
        expect(all.Conversations).toBe(samples.evaluator.length);
        expect(String(all["Verdict Performance"])).toMatch(/% resolved · /);
        const agents = objects(performanceByGroup(GROUP_BY_COLUMNS[0]));
        expect(agents.length).toBe(new Set(samples.evaluator.map(row => row.agent_name)).size);
        const one = objects(performanceSummary(), [treatAs("'Agent Performance'[BotFriendlyName]", ["Workday Absence Agent"])])[0];
        expect(one.Conversations).toBe(samples.evaluator.filter(row => row.agent_name === "Workday Absence Agent").length);
    });

    it("answers the Conversations stage with a grand total over every theme", () => {
        expect(Number(objects(conversationsSummary())[0].Friction)).toBeGreaterThan(0);
        const health = objects(topicHealth());
        expect(health[0]["Is Grand Total"]).toBe(true);
        expect(health[0].Conversations).toBe(samples.evaluator.length);
    });
});
