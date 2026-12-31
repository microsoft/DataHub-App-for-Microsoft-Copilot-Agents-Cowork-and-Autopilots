// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { readNumber, readText, type SummaryRow } from "@/lib/summary-row";
import { isCatchAll, type Analysis, type Dimension, type Observation } from "@/queries/a365";
import { experiences } from "./dashboard-experience";
import { cell, format, prettyDate } from "./dashboard-format";

export type InsightProduct = "copilot" | "agents" | "cowork" | "github" | "autopilot";

/** The breakdown a page opens with. Key insights read the same query, so it costs no extra request. */
export interface InsightGroups { analysis: Analysis; group: Dimension; metric: string; additive: boolean }
export interface InsightSpec { weekly?: InsightProduct; groups?: InsightGroups }

const DAY = 86_400_000;
const MAX_SENTENCES = 4;
const STEADY = 0.02;
const one = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const either = new Intl.ListFormat("en-GB", { type: "disjunction" });
// Shares and changes read better as whole percentages in a sentence.
const whole = new Intl.NumberFormat("en-GB", { style: "percent", maximumFractionDigits: 0 });

const label = (product: InsightProduct) => experiences[product === "github" ? "code" : product].label;
// Summary keys for each product's people and latest date.
const fields: Record<InsightProduct, string> = { copilot: "Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub", autopilot: "Autopilot" };
// Weekly rows name each export, not its experience.
export const weeklyNames: Record<InsightProduct, string> = {
    copilot: "Microsoft 365 Copilot", agents: "Agents", cowork: "Cowork", github: "GitHub Copilot", autopilot: "Autopilots",
};
const nouns: Partial<Record<Dimension, string>> = {
    Organisation: "groups", Function: "functions", Agent: "agents", Publisher: "publishers", Service: "services",
    Policy: "policies", "Session service": "services", "Use case": "use cases", "Model tier": "model tiers",
};
const productMetric: Record<InsightProduct, [string, boolean]> = {
    copilot: ["Active people", true], agents: ["Sessions", true], autopilot: ["Sessions", true],
    cowork: ["Completed tasks", true], github: ["Acceptance", false],
};
const by = (analysis: Analysis, group: Dimension, metric: string, additive = true): InsightGroups => ({ analysis, group, metric, additive });

/** What each page reads, mirroring the breakdown it shows. Pages without one get no group sentence. */
export function insightSpec(page: string, stage: string, product?: InsightProduct): InsightSpec | undefined {
    const key = stage ? `${page}/${stage}` : page;
    const main = product ?? "copilot";
    const [metric, additive] = productMetric[main];
    const value = product === "cowork" ? "cowork" : "copilot";
    const specs: Record<string, InsightSpec> = {
        overview: { weekly: main },
        "adoption/adoption": { weekly: main, groups: by(main, "Organisation", metric, additive) },
        "adoption/activation": { weekly: "copilot", groups: by("licences", "Organisation", "Activation rate", false) },
        "adoption/habit-formation": { weekly: "copilot" },
        "adoption/trend-heatmap": { weekly: main },
        "adoption/groups": { groups: by("leaders", "Organisation", "Active people") },
        "use-cases/cases": product === "copilot" || product === "cowork" || product === "github" ? {}
            : { groups: by("cases", product === "autopilot" ? "Agent" : "Use case", "Attributed sessions") },
        "use-cases/agents": { weekly: "agents", groups: by("agents", "Agent", "Sessions") },
        "use-cases/assets": {},
        "consumption/consumption-overview": { groups: by("cost", "Service", "Cost USD") },
        "consumption/budget-runway": { groups: by("cost", "Policy", "Cost USD") },
        "consumption/chargeback": { groups: by("cost", "Organisation", "Cost USD") },
        "consumption/forecast": {},
        "consumption/a365-credits": { groups: by("sessions", "Session service", "Cost USD") },
        "value/estimated-value": { groups: by(value, "Organisation", value === "cowork" ? "Completed tasks" : "Assisted hours") },
        "value/cost-vs-value": { groups: by("costValue", "Organisation", "Cost per hour", false) },
        "opportunities/idle-licenses": { groups: by("licences", "Organisation", "Idle licences") },
        "opportunities/model-fit": { groups: by("fit", "Model tier", "Lighter model may do", false) },
        "opportunities/licence-readiness": {},
        "opportunities/cowork-readiness": {},
        "opportunities/overlap": { groups: by("readiness", "Organisation", "Also active in Cowork") },
        governance: { groups: by("agents", "Publisher", "Sessions") },
        "governance/agents": { groups: by("agents", "Publisher", "Sessions") },
    };
    return specs[key];
}

const midSentence = (text: string) => /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
const date = (time: number) => prettyDate(new Date(time).toISOString());

/** The page's own ratio from the summary figures. Undefined when an input is missing, so a dash never reads as zero. */
export function headline(page: string, stage: string, row: SummaryRow, product?: InsightProduct): string | undefined {
    const number = (key: string) => readNumber(row, `[${key}]`);
    const per = (top: string, bottom: string) => {
        const a = number(top), b = number(bottom);
        return a != null && b ? a / b : undefined;
    };
    const key = stage ? `${page}/${stage}` : page;
    const reach = () => {
        const ranked = (Object.keys(fields) as InsightProduct[]).filter(p => p !== "autopilot")
            .flatMap(p => { const people = number(fields[p]); return people ? [{ p, people }] : []; })
            .sort((a, b) => b.people - a.people);
        const [first, second] = ranked;
        if (!first || !second) return;
        return `${label(first.p)} reaches the most people (${format(first.people)}), then ${label(second.p)} (${format(second.people)}).`;
    };
    const activation = () => {
        const enabled = number("Enabled"), active = number("Copilot");
        if (!enabled || active == null) return;
        if (active > enabled) return "Active Copilot users outnumber enabled people, so activity includes unlicensed Chat use.";
        return `${format(active / enabled, "percent")} of enabled people used Copilot (${format(active)} of ${format(enabled)}), leaving ${format(enabled - active)} licences idle.`;
    };
    const perConsumer = () => {
        const cost = per("Cost", "Consumers");
        return cost == null ? undefined : `Recorded credit cost averaged ${format(cost, "usd")} per consuming person.`;
    };
    const productLine = () => {
        switch (product) {
            case "copilot": { const r = per("Actions", "Copilot"); return r == null ? undefined : `Active Copilot users averaged ${one.format(r)} actions each.`; }
            case "agents": {
                const r = per("Sessions", "Agents"), tools = number("Tools");
                if (r == null) return;
                return `Agent users averaged ${one.format(r)} sessions each${tools ? `, across ${format(tools)} agents` : ""}.`;
            }
            case "cowork": { const r = per("Tasks", "Cowork"); return r == null ? undefined : `Active Cowork users completed ${one.format(r)} tasks each on average.`; }
            case "github": { const r = number("Acceptance"); return r == null ? undefined : `${format(r, "percent")} of suggested code completions were accepted.`; }
            case "autopilot": {
                const r = per("Autopilot sessions", "Sessions");
                return r == null || r > 1 ? undefined : `Autopilots account for ${format(r, "percent")} of agent sessions.`;
            }
            default: return reach();
        }
    };
    switch (key) {
        case "overview": return product ? productLine() : reach();
        case "adoption/adoption": case "adoption/trend-heatmap": return productLine();
        case "adoption/activation": case "opportunities/idle-licenses": return activation();
        case "use-cases/cases": {
            if (product && product !== "agents" && product !== "autopilot") return;
            const r = per("Attributed", "Sessions");
            return r == null || r > 1 ? undefined : `${format(r, "percent")} of agent sessions have a use case.`;
        }
        case "use-cases/agents": case "governance": case "governance/agents": {
            const r = per("Sessions", "Agents"), tools = number("Tools");
            return r == null || !tools ? undefined : `${format(tools)} agents had activity, averaging ${one.format(r)} sessions per agent user.`;
        }
        case "use-cases/assets": { const tools = number("Tools"); return tools == null ? undefined : `${format(tools)} agents had linked activity.`; }
        case "consumption/consumption-overview": case "consumption/budget-runway": case "consumption/chargeback": case "consumption/forecast":
            return perConsumer();
        case "value/estimated-value": {
            if (product === "cowork") return;
            const r = per("Hours", "Copilot");
            return r == null ? undefined : `Microsoft’s own export puts Copilot at ${format(number("Hours"))} assisted hours, about ${one.format(r)} per active user. The value here uses this app’s modelled hours instead.`;
        }
        case "opportunities/cowork-readiness": case "opportunities/overlap": {
            const cowork = number("Cowork"), copilot = number("Copilot");
            return cowork == null || copilot == null ? undefined : `Cowork reaches ${format(cowork)} people, against ${format(copilot)} active Copilot users.`;
        }
    }
}

/**
 * Latest week against the week before, for one product. A week the data doesn't fully cover is dropped,
 * and nothing is said across a gap or from a zero base.
 */
export function weekChange(points: readonly Observation[], product: InsightProduct, through?: number): string | undefined {
    let list = points;
    const last = list.at(-1);
    if (last && through != null && Number.isFinite(through) && through < last.time + 6 * DAY) list = list.slice(0, -1);
    if (list.length < 2) return;
    const [before, after] = list.slice(-2);
    if (after.segment !== before.segment || before.value <= 0) return;
    const change = after.value / before.value - 1;
    const lead = `People using ${label(product)} each week`;
    return Math.abs(change) < STEADY
        ? `${lead} held steady at ${format(after.value)} in the week of ${date(after.time)}.`
        : `${lead} ${change > 0 ? "rose" : "fell"} ${whole.format(Math.abs(change))} to ${format(after.value)} in the week of ${date(after.time)}.`;
}

const peopleColumns = ["People", "Active people", "Enabled people"];

/**
 * Who leads a breakdown. Additive metrics give the leader's share of the groups listed; rates give the highest and
 * lowest. Unmapped groups, blanks, "Other" and groups below the minimum size are never named.
 */
export function groupLine(table: DataTable, spec: InsightGroups, threshold: number): string | undefined {
    const index = table.columns.findIndex(column => column.name === spec.metric);
    if (index < 1) return;
    const column = table.columns[index];
    const people = table.columns.findIndex(c => peopleColumns.includes(c.name));
    const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
    const rows = table.rows.flatMap(row => {
        const amount = num(row[index]), size = num(row[people]);
        const named = typeof row[0] === "string" && row[0] !== "";
        return named && amount != null && (people < 1 || (size != null && size >= threshold)) ? [{ name: String(row[0]), amount, row }] : [];
    }).sort((a, b) => b.amount - a.amount);
    const named = rows.filter(row => !isCatchAll(row.name));
    if (named.length < 2) return;
    const noun = nouns[spec.group] ?? "groups";
    const metric = midSentence(column.displayName ?? column.name);
    const [top] = named, bottom = named[named.length - 1];
    type Ranked = (typeof rows)[number];
    const name = (item: Ranked) => item.name;
    const value = (item: Ranked) => cell(item.amount, column);
    if (!spec.additive) {
        if (top.amount === bottom.amount) return;
        return `${column.displayName ?? column.name} is highest for ${name(top)} (${value(top)}) and lowest for ${name(bottom)} (${value(bottom)}), across ${named.length} ${noun}.`;
    }
    const total = rows.reduce((sum, item) => sum + Math.max(0, item.amount), 0);
    if (total <= 0) return;
    const share = (item: Ranked) => item.amount / total;
    const place = top === rows[0] ? "leads" : `leads the named ${noun}`;
    const lead = `${name(top)} ${place} on ${metric} with ${value(top)}, ${whole.format(share(top))} of the total for the ${rows.length} ${noun} listed.`;
    const topThree = named.slice(0, 3).reduce((sum, row) => sum + share(row), 0);
    return rows.length >= 6 && topThree >= 0.6 ? `${lead} The top three hold ${whole.format(topThree)}.` : lead;
}

/** Missing or thin data a reader should know before trusting the page. */
export function gaps(page: string, stage: string, row: SummaryRow, product?: InsightProduct): string[] {
    const key = stage ? `${page}/${stage}` : page;
    const list: string[] = [];
    // Overview already flags a missing Cowork load under "What needs attention".
    const cowork = page !== "overview" && (product === "cowork" || (!product && key === "adoption/adoption")
        || key === "opportunities/cowork-readiness" || key === "opportunities/overlap");
    if (cowork && readText(row, "[Cowork status]") === "missing") list.push("Cowork is missing from the latest load, so only earlier Cowork activity shows.");
    if (page === "consumption") {
        const dates = readNumber(row, "[Cost dates]");
        if (!dates) list.push("No daily cost is reported for this selection.");
        else if (dates < 7) list.push(`Cost is reported on only ${format(dates)} ${dates === 1 ? "date" : "dates"}, so totals may be partial.`);
    }
    if (page === "overview" && !product) {
        const missing = (Object.keys(fields) as InsightProduct[]).filter(p => readNumber(row, `[${fields[p]}]`) == null);
        if (missing.length) list.push(`No reportable ${either.format(missing.map(label))} activity in this selection.`);
    }
    return list;
}

export interface InsightInputs {
    page: string;
    stage: string;
    product?: InsightProduct;
    row: SummaryRow;
    weekly?: readonly Observation[];
    groups?: DataTable;
}

/** Up to four plain sentences for the page, all from data already on screen. No AI. */
export function pageInsights({ page, stage, product, row, weekly, groups }: InsightInputs): string[] {
    const spec = insightSpec(page, stage, product);
    if (!spec) return [];
    const threshold = Math.max(5, readNumber(row, "[Threshold]") ?? 5);
    const through = (p: InsightProduct) => Date.parse(String(readText(row, `[${fields[p]} through]`) ?? row["[Data To]"] ?? "").slice(0, 10));
    return [
        headline(page, stage, row, product),
        spec.weekly && weekly ? weekChange(weekly, spec.weekly, through(spec.weekly)) : undefined,
        spec.groups && groups ? groupLine(groups, spec.groups, threshold) : undefined,
        ...gaps(page, stage, row, product),
    ].filter((line): line is string => !!line).slice(0, MAX_SENTENCES);
}
