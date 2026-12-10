import { useState } from "react";
import { useVisualGuide } from "@/components/visual-guide";
import { BODY, SMALL } from "@/lib/type-scale";
import { cn } from "@/lib/utils";
import { outcomeSamplesOn } from "@/lib/optional-modules";
import { Chart } from "../cross-vendor/insights";
import { focusControl, functions } from "./focus-controls";
import { pct, whole } from "./format";
import { personas, type Persona, type ProcessAgent } from "./scenario";
import { panel } from "./visuals";

// Independent, synthetic September snapshots. No customer counts or tenant keys.
const profiles = {
    ar: {
        outcome: "Collect customer payments on time", title: "How late were customer clearings?",
        unit: "cleared items", series: [["On time", 390], ["1–7 days late", 18], ["8–30 days late", 28], ["Over 30 days late", 64]],
        read: "64 of the 110 late clearings were over a month late.", source: "Receivables · clearing date against net due date",
        basis: "500 customer items had both dates; 20 more lacked a due date. Open items are excluded. This measures lateness, not DSO.",
        scope: "Company A · collections", join: "Confirm which team supports collections for this company. A company code alone does not identify a team.",
    },
    ap: {
        outcome: "Unblock supplier payments", title: "What is holding up supplier items?",
        unit: "open supplier items", series: [["No block", 382], ["Approval pending", 21], ["Invoice query", 14], ["Other block", 8]],
        read: "Approval accounts for 21 of 43 blocked items.", source: "Payables · open status and payment-block reason",
        basis: "425 open supplier items at month end. Each item is counted once by its block reason. A block is not proof that a payment is overdue.",
        scope: "Company A · supplier payments", join: "Confirm the company and payables scope; use a cost centre only where populated and matched.",
    },
    r2r: {
        outcome: "Review journal reversals", title: "Which journal lines need a closer look?",
        unit: "ledger lines", series: [["No reversal flag", 960], ["Reversal or reversed", 40]],
        read: "40 of 1,000 lines carry a reversal flag; the flag does not mean an error.", source: "Financial reporting · journal reversal indicators",
        basis: "One count per ledger line in the selected ledger and fiscal period. This is not a count of manual journals or days to close.",
        scope: "Company A · general ledger", join: "Map the team to a ledger and company, with the fiscal period aligned.",
    },
    buyer: {
        outcome: "Release purchase requests promptly", title: "How long did requisition release take?",
        unit: "released items", series: [["Same day", 88], ["1–3 days", 185], ["4–7 days", 81], ["Over a week", 26]],
        read: "26 of 380 released items took more than a week.", source: "Procurement · requisition creation and release dates",
        basis: "Non-deleted items with both dates in sequence. Release is not purchase order creation; open requisitions are excluded.",
        scope: "Buying group A · requisitions", join: "Confirm the purchasing group served by the team; do not match buyers by name.",
    },
    category: {
        outcome: "Find orders missing a contract reference", title: "Which orders reference a contract?",
        unit: "PO items", series: [["With reference", 216], ["No reference", 184]],
        read: "184 of 400 items have no contract reference; check which categories require one.", source: "Spend · non-deleted purchase order items",
        basis: "Item counts, not monetary spend. To report spend under contract, validate eligible categories, amounts and currency conversion.",
        scope: "Buying group A · sourcing", join: "Map the responsible purchasing group and its eligible categories.",
    },
    salesops: {
        outcome: "Move accepted quotes into orders", title: "How quickly did quotes become orders?",
        unit: "converted quotes", series: [["Within a week", 215], ["8–14 days", 174], ["15–30 days", 69], ["Over 30 days", 32]],
        read: "101 of 490 converted quotes took more than two weeks.", source: "Sales · quotation and follow-on order dates",
        basis: "One record per converted quote, ending at its first valid order. Quotes without an order are excluded. This is not win rate. A separate fulfilment measure could link a billing line to one delivery item and count days from goods movement to billing, after checking reversals and split items.",
        scope: "Sales area A · quote desk", join: "Confirm the sales organisation and document scope. Pipeline outcomes would need CRM.",
    },
} as const;
type FocusKey = keyof typeof profiles;
const profile = (p: Persona) => {
    if (!Object.hasOwn(profiles, p.id)) throw new Error(`No Business impact profile for ${p.id}`);
    return profiles[p.id as FocusKey];
};
const impactFunction = (p: Persona) => p.domain === "Procurement" ? "Operations" : p.domain;
const needs: Record<string, string> = {
    Marketing: "Campaign response needs a campaign source, dated responses and campaign ownership. Receivables and sales orders cannot supply it.",
    Service: "Time to resolve a case needs service-case history, resolution events and a queue linked to the support team.",
    Workforce: "Time to hire needs approved requisition, offer and hire dates. Entra describes the organisation, not hiring outcomes.",
};

/** One process distribution, already scoped to a period, ready to read against a team or agent. */
export interface FocusProfile {
    heading: string;
    period: string;
    /** How the unlinked state names this scope, such as "this September scope". */
    unlinked: string;
    title: string;
    unit: string;
    scope: string;
    rows: readonly { Band: string; Items: number }[];
    read: string;
    source: string;
    basis: string;
    join: string;
}

/** The DataHub App team or agent an owner could link to the process scope. */
export interface FocusSubject {
    kind: "team" | "agent";
    key: string;
    name: string;
    detail: string;
    step: string;
    owned: boolean;
}

export function FocusPanel({ profile: p, subject }: { profile: FocusProfile; subject: FocusSubject }) {
    const total = p.rows.reduce((n, r) => n + r.Items, 0);
    const [links, setLinks] = useState<ReadonlySet<string>>(() => new Set());
    const key = `${subject.kind}:${subject.key}:${p.scope}`;
    const linked = links.has(key);
    const target = subject.kind;
    useVisualGuide({
        kind: "Scope comparison", title: "How AI activity connects to this scope",
        what: `The ${target} in DataHub App and the business records in ${p.scope} use different identifiers.`,
        how: "Preview the owner's scope choice. The process totals stay the same: a scope link changes what you can compare, not which records AI completed.",
    });
    return <div className="flex flex-col gap-300">
        <div className="flex flex-wrap items-baseline justify-between gap-200">
            <h3 className={cn(BODY, "font-semibold")}>{p.heading}</h3>
            <span className={cn(SMALL, "text-muted-foreground")}>{p.period}</span>
        </div>
        <div className="grid gap-400 lg:grid-cols-[3fr_2fr]">
            <Chart title={p.title} subtitle={`${whole(total)} ${p.unit} · ${p.scope}`} about={`${p.source}. ${p.basis}`} rows={p.rows} height={170}
                spec={{ mark: { type: "bar", cornerRadiusEnd: 3 }, encoding: {
                    y: { field: "Band", type: "nominal", sort: null, title: null, axis: { labelLimit: 160 } },
                    x: { field: "Items", type: "quantitative", title: p.unit, scale: { zero: true }, axis: { tickCount: 4, format: ",d" } },
                    tooltip: [{ field: "Band" }, { field: "Items", type: "quantitative", format: ",d" }],
                } }} />
            <section aria-label="Reading the selected process" className={cn(panel, "flex min-w-0 flex-col gap-300")}>
                <h4 className={cn(BODY, "font-semibold")}>{p.read}</h4>
                <div className="border-t border-border pt-300">
                    <p className={cn(BODY, "font-semibold")}>{subject.name}</p>
                    <p className={cn(SMALL, "text-muted-foreground")}>{subject.detail}</p>
                </div>
                <div aria-live="polite" className={cn(SMALL, "text-muted-foreground")}>{linked ? <>
                    <p className="font-semibold text-foreground">Scope linked in preview</p>
                    <p>{subject.name} → {subject.step} → {p.scope} → {whole(total)} {p.unit}.</p>
                    <p className="mt-100">Align the reporting periods before comparing. The link does not identify which records AI touched.</p>
                </> : `Process baseline only. No ${target} link to ${p.unlinked}.`}</div>
                {!subject.owned ? <p className={SMALL}>A process owner is needed before linking this scope.</p> :
                    <button type="button" className={cn(focusControl, "w-fit hover:bg-muted")} aria-pressed={linked} onClick={() => setLinks(previous => {
                        const next = new Set(previous);
                        if (next.has(key)) next.delete(key); else next.add(key);
                        return next;
                    })}>{linked ? "Remove preview link" : `Preview ${target} link to this scope`}</button>}
                <details className={SMALL}><summary className="w-fit cursor-pointer font-semibold">Source, scope and exact counts</summary>
                    <p className="mt-200">{p.source}. {p.basis}</p><p className="mt-200">{target === "agent" ? `The process owner links the DataHub App agent ID (Agent 365 identity when resolved) to the step “${subject.step}” in this scope. Enterprise Insights has no agent ID. A record trace also needs an action and document key.` : p.join} Preview choices are not saved. A rollout date is only needed to compare changes over time.</p>
                    <dl className="mt-200">{p.rows.map(r => <div className="flex justify-between gap-300" key={r.Band}><dt>{r.Band}</dt><dd className="tabular-nums">{whole(r.Items)}</dd></div>)}</dl>
                </details>
            </section>
        </div>
    </div>;
}

export function ProcessFocus({ person, agent }: { person: Persona; agent?: ProcessAgent }) {
    const p = profile(person);
    return <FocusPanel profile={{
        heading: `${impactFunction(person)} / ${p.outcome}`, period: "September 2026 · illustrative process records", unlinked: "this September scope",
        title: p.title, unit: p.unit, scope: p.scope, rows: p.series.map(([Band, Items]) => ({ Band, Items })),
        read: p.read, source: p.source, basis: p.basis, join: p.join,
    }} subject={agent ? {
        kind: "agent", key: agent.name, name: agent.name, step: agent.step, owned: Boolean(agent.owner),
        detail: `${whole(agent.sessions)} sessions · ${agent.linkedCases === undefined ? "no linked-case count" : `${whole(agent.linkedCases)} linked cases`} · last 30 days`,
    } : {
        kind: "team", key: person.id, name: `${person.process} pilot team`, step: person.process, owned: true,
        detail: `${person.people} people · ${pct(person.copilotActive)} active on Copilot · ${pct(person.agentUsers)} use agents · Cowork not measured`,
    }} />;
}

/** Shown for a function with no connected outcome source, instead of borrowing another function's data. */
export function SourceNeeded({ fn }: { fn: string }) {
    return <div role="status" className={cn(panel, "flex flex-col gap-200")}>
        <h3 className={cn(BODY, "font-semibold")}>{fn}: outcome source needed</h3><p className={SMALL}>{needs[fn]}</p>
        {outcomeSamplesOn() && <a className={cn(SMALL, "font-semibold text-primary hover:underline")} href="#/business-impact/impact-samples">Browse separate reference examples</a>}
    </div>;
}

export function TeamFocus() {
    const [fn, setFunction] = useState<string>("Finance");
    const [id, setId] = useState("ar");
    const options = personas.filter(p => impactFunction(p) === fn);
    const selected = options.find(p => p.id === id);
    return <>
        <div className="flex flex-wrap items-end gap-300">
            <label className={cn(SMALL, "flex flex-col gap-100")}>Business function<select className={focusControl} value={fn} onChange={e => {
                setFunction(e.target.value); setId(personas.find(p => impactFunction(p) === e.target.value)?.id ?? "");
            }}>
                {functions.map(f => <option key={f}>{f}</option>)}
            </select></label>
            {options.length > 0 && <label className={cn(SMALL, "flex flex-col gap-100")}>Process<select className={focusControl} value={id} onChange={e => setId(e.target.value)}>
                {options.map(p => <option key={p.id} value={p.id}>{p.process}</option>)}
            </select></label>}
        </div>
        {selected ? <ProcessFocus person={selected} /> : <SourceNeeded fn={fn} />}
    </>;
}
