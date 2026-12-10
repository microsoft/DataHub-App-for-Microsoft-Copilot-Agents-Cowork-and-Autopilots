//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useState } from "react";
import { SMALL } from "@/lib/type-scale";
import { cn } from "@/lib/utils";
import type { DistributionProcess, ProcessDistribution } from "@/queries/business-impact";
import { focusControl, functions } from "./focus-controls";
import { whole } from "./format";
import { FocusPanel, SourceNeeded, type FocusProfile } from "./process-focus";
import { processAgents } from "./scenario";
import { panel } from "./visuals";

type Distributions = Record<DistributionProcess, ProcessDistribution>;
type Band = ProcessDistribution["bands"][number];

interface LiveProcess {
    fn: string;
    process: string;
    outcome: string;
    title: string;
    unit: string;
    scope: string;
    source: string;
    join: string;
    basis: (d: ProcessDistribution, total: number) => string;
    read: (bands: readonly Band[], total: number) => string;
}

const sum = (bands: readonly Band[]) => bands.reduce((n, b) => n + b.items, 0);
const items = (bands: readonly Band[], label: string) => bands.find(b => b.label === label)?.items ?? 0;

/** Connected processes, in the order each function lists them. Copy describes the source fields, never inferred reasons. */
const liveProcesses: Record<DistributionProcess, LiveProcess> = {
    ar: {
        fn: "Finance", process: "Order to cash", outcome: "Collect customer payments on time", title: "How late were customer clearings?",
        unit: "cleared customer items", scope: "Customer accounts", source: "Receivables · clearing date against net due date",
        join: "Confirm which team supports collections for each company. A company code alone does not identify a team.",
        basis: (d, total) => `${whole(total)} cleared customer items had both dates${d.excluded > 0 ? `; ${whole(d.excluded)} more lacked a usable due date` : ""}. Open items are excluded. This measures lateness, not DSO.`,
        read: (bands, total) => {
            const late = total - items(bands, "On or before due date");
            return late === 0 ? `All ${whole(total)} clearings were on or before their due date.`
                : `${whole(late)} of ${whole(total)} clearings were late; ${whole(items(bands, "Over 30 days late"))} were over a month late.`;
        },
    },
    ap: {
        fn: "Finance", process: "Invoice to pay", outcome: "Unblock supplier payments", title: "What is holding up open supplier items?",
        unit: "open supplier items", scope: "Supplier accounts", source: "Payables · open status and payment-block code",
        join: "Confirm the company and payables scope; use a cost centre only where populated and matched.",
        basis: () => "Uncleared supplier items in the copied snapshot, each counted once by its source payment-block code. A code's meaning depends on the source system's configuration. A block is not proof that a payment is overdue.",
        read: (bands, total) => {
            const blocked = total - items(bands, "No payment block");
            const top = bands.filter(b => b.label.startsWith("Payment block code ")).sort((a, b) => b.items - a.items)[0];
            if (blocked === 0 || !top) return `None of the ${whole(total)} open supplier items carry a payment block.`;
            return `${whole(blocked)} of ${whole(total)} open supplier items are payment-blocked; code ${top.label.slice(19)} covers ${whole(top.items)}.`;
        },
    },
    r2r: {
        fn: "Finance", process: "Record to report", outcome: "Review journal reversals", title: "Which journal lines carry a reversal flag?",
        unit: "ledger lines", scope: "General ledger", source: "Financial reporting · journal reversal indicators",
        join: "Map the team to a ledger and company, with the fiscal period aligned.",
        basis: () => "One count per general ledger line, not per journal document. This is not a count of manual journals or days to close.",
        read: (bands, total) => `${whole(items(bands, "Reversal or reversed"))} of ${whole(total)} lines carry a reversal flag; the flag does not mean an error.`,
    },
    buyer: {
        fn: "Operations", process: "Requisition to order", outcome: "Release purchase requests promptly", title: "How long did requisition release take?",
        unit: "released requisition items", scope: "Purchase requisitions", source: "Procurement · requisition creation and release dates",
        join: "Confirm the purchasing group served by the team; do not match buyers by name.",
        basis: d => `Non-deleted items with both dates in sequence${d.excluded > 0 ? `; ${whole(d.excluded)} more were not released or had dates out of sequence` : ""}. Release is not purchase order creation.`,
        read: (bands, total) => `${whole(items(bands, "Over a week"))} of ${whole(total)} released items took more than a week.`,
    },
    category: {
        fn: "Operations", process: "Source to contract", outcome: "Find orders missing a contract reference", title: "Which order items reference a contract?",
        unit: "PO items", scope: "Purchase orders", source: "Spend · non-deleted purchase order items",
        join: "Map the responsible purchasing group and its eligible categories.",
        basis: () => "Item counts, not monetary spend. To report spend under contract, validate eligible categories, amounts and currency conversion.",
        read: (bands, total) => `${whole(items(bands, "No contract reference"))} of ${whole(total)} items have no contract reference; check which categories require one.`,
    },
    sales: {
        fn: "Sales", process: "Order fulfilment", outcome: "Clear blocked sales orders", title: "Which sales items are blocked?",
        unit: "sales items", scope: "Sales documents", source: "Sales · delivery and billing block reasons",
        join: "Confirm the sales organisation and document scope. Pipeline outcomes would need CRM.",
        basis: () => "Sales document items. An item with both blocks counts once, as a delivery block. Quote-to-order timing needs quotation history that this source does not include.",
        read: (bands, total) => {
            const blocked = total - items(bands, "No block");
            return blocked === 0 ? `None of the ${whole(total)} sales items are blocked.`
                : `${whole(blocked)} of ${whole(total)} sales items are blocked; ${whole(items(bands, "Delivery block"))} by a delivery block.`;
        },
    },
};
const order: readonly DistributionProcess[] = ["ar", "ap", "r2r", "buyer", "category", "sales"];

/** Candidate workflows for connected processes; quote follow-up has no connected source, so its candidate is left out. */
const candidates = processAgents.flatMap(agent => {
    const process = order.find(key => key === agent.persona);
    return process ? [{ agent, process }] : [];
});

function liveProfile(key: DistributionProcess, d: ProcessDistribution, year?: number): FocusProfile | undefined {
    const p = liveProcesses[key];
    const total = sum(d.bands);
    if (total === 0) return undefined;
    return {
        heading: `${p.fn} / ${p.outcome}`, period: `${year ?? "All source history"} · connected process records`, unlinked: year ? `this ${year} scope` : "this scope",
        title: p.title, unit: p.unit, scope: p.scope, rows: d.bands.map(b => ({ Band: b.label, Items: b.items })),
        read: p.read(d.bands, total), source: p.source, basis: p.basis(d, total), join: p.join,
    };
}

function NoItems({ process, year }: { process: string; year?: number }) {
    return <p role="status" className={cn(panel, SMALL)}>No {process} items in {year ? `${year}` : "the connected source history"}. Choose another source year above.</p>;
}

export function LiveTeamFocus({ distributions, year }: { distributions: Distributions; year?: number }) {
    const [fn, setFunction] = useState<string>("Finance");
    const [key, setKey] = useState<DistributionProcess>("ar");
    const options = order.filter(k => liveProcesses[k].fn === fn);
    const selected = options.includes(key) ? key : undefined;
    const profile = selected && liveProfile(selected, distributions[selected], year);
    return <>
        <div className="flex flex-wrap items-end gap-300">
            <label className={cn(SMALL, "flex flex-col gap-100")}>Business function<select className={focusControl} value={fn} onChange={e => {
                setFunction(e.target.value);
                const first = order.find(k => liveProcesses[k].fn === e.target.value);
                if (first) setKey(first);
            }}>
                {functions.map(f => <option key={f}>{f}</option>)}
            </select></label>
            {options.length > 0 && <label className={cn(SMALL, "flex flex-col gap-100")}>Process<select className={focusControl} value={selected} onChange={e => setKey(e.target.value as DistributionProcess)}>
                {options.map(k => <option key={k} value={k}>{liveProcesses[k].process}</option>)}
            </select></label>}
        </div>
        {!selected ? <SourceNeeded fn={fn} /> : profile ? <FocusPanel profile={profile} subject={{
            kind: "team", key: selected, name: "DataHub App team chosen by the process owner", step: liveProcesses[selected].process, owned: true,
            detail: "Team size and Copilot, Cowork and agent use appear once an owner links a team to this scope.",
        }} /> : <NoItems process={liveProcesses[selected].process} year={year} />}
    </>;
}

export function LiveAgentFocus({ distributions, year }: { distributions: Distributions; year?: number }) {
    const [index, setIndex] = useState(0);
    const { agent, process } = candidates[index];
    const profile = liveProfile(process, distributions[process], year);
    return <>
        <div className="flex flex-col gap-100">
            <label className={cn(SMALL, "flex w-fit max-w-full flex-col gap-100")}>Candidate agent<select className={focusControl} value={index} onChange={e => setIndex(Number(e.target.value))}>
                {candidates.map((c, i) => <option key={c.agent.name} value={i}>{c.agent.name}</option>)}
            </select></label>
            <p className={cn(SMALL, "text-muted-foreground")}>Illustrative agent names for each connected process. No agent usage is shown until an owner links a real DataHub App agent.</p>
        </div>
        {profile ? <FocusPanel profile={profile} subject={{
            kind: "agent", key: agent.name, name: agent.name, step: agent.step, owned: Boolean(agent.owner),
            detail: `Candidate for ${liveProcesses[process].process} · sessions and linked cases appear once its DataHub App agent ID is linked`,
        }} /> : <NoItems process={liveProcesses[process].process} year={year} />}
    </>;
}
