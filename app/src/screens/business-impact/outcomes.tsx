import { useState } from "react";
import { ArrowRight, CheckCircle2, CircleDashed } from "lucide-react";
import { stageAnchor } from "@/components/destinations";
import { KpiCard } from "@/components/kpi-card";
import { ChartPanel } from "@/components/report-panels";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { Section } from "@/components/section";
import { useStageFilter } from "@/hooks/stage-filter.context";
import { useSummaryQuery, useTableQuery } from "@/hooks/use-table-query";
import { comparisonPlanned, outcomesConnected, studyWindowMatches, type BusinessOutcomesConfig } from "@/lib/business-outcomes";
import { runtimeConfig } from "@/lib/runtime-config";
import { BODY, SMALL } from "@/lib/type-scale";
import { outcomeCosts, outcomeKpis, outcomeScorecard, outcomeStudy, outcomeTrend, type OutcomeKpi } from "@/queries/business-outcomes";
import { ImpactTable } from "./impact-table";

const panel = "rounded-xl border border-border bg-card p-500";
const link = "font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring";
const number = (value: number | null) => value === null ? "Not available" : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const steps = [
    { title: "Choose an outcome", detail: "Start with IT service, Sales, Customer service, Finance or HR. Custom keeps your own KPI, unit and business definition." },
    { title: "Connect the evidence", detail: "Prepare the business source with the shared outcome contract. Connect its Fabric model; A365 usage and costs stay in their existing source." },
    { title: "Agree the links", detail: "Map scoped agent IDs to a process and approved business units. Pseudonymous people stay separate without an authorised identity bridge." },
    { title: "Strengthen the measurement", detail: "Start with observations. Add a rollout date, aligned baseline and comparison groups, then review quality and uncertainty with the process owner." },
];

export function OutcomeSetup({ config }: { config?: BusinessOutcomesConfig }) {
    const connected = config && outcomesConnected(config, runtimeConfig().semanticModels);
    return <Section id={stageAnchor("outcomes-setup")} title="Connect agents to business outcomes"
        description="A guided, optional measurement plan. Choose the business question first; connect only the evidence needed to answer it.">
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-500">
            <p className="text-400 font-semibold">Your process. A consistent evidence standard.</p>
            <p className={`${BODY} mt-200`}>The installer suggests a starting point, not a financial claim. A saved plan does not create source data, prove a mapping or establish causality.</p>
        </div>
        <ol className="grid gap-300 md:grid-cols-2 xl:grid-cols-4">
            {steps.map((step, index) => <li className={panel} key={step.title}>
                <p className="mb-300 text-500 font-numeric font-semibold text-primary">{index + 1}</p>
                <h3 className="text-300 font-semibold">{step.title}</h3>
                <p className={`${SMALL} mt-200 text-muted-foreground`}>{step.detail}</p>
            </li>)}
        </ol>
        <div className="grid gap-400 lg:grid-cols-2">
            <div className={panel}>
                <h3 className="text-300 font-semibold">{config ? config.processName : "Start in the installer"}</h3>
                <p className={`${BODY} mt-200`}>Open <strong>Repair or change set-up → Business outcomes</strong>. Select a template or custom KPI, record the owner and mapping plan, and connect an existing outcome model now or later.</p>
                <p className={`${SMALL} mt-300 text-muted-foreground`}>One study per install. Source adapters must supply the agreed contract; selecting a system does not automatically connect its API. The source model owns the actual study window and cohort definitions.</p>
            </div>
            <div className={panel}>
                <h3 className="text-300 font-semibold">What is configured</h3>
                <ul className="mt-300 flex flex-col gap-300">
                    {[
                        ["Measurement plan", !!config],
                        ["Outcome model reference", !!connected],
                        ["Agent scope recorded", !!config?.agentIds.length],
                        ["Business unit mapping approach", !!config && config.unitMapping !== "not-mapped"],
                        ["Comparison plan", !!config && comparisonPlanned(config)],
                    ].map(([label, ready]) => <li key={String(label)} className={`flex items-center gap-200 ${SMALL}`}>
                        {ready ? <CheckCircle2 className="icon-size-200 text-primary" aria-hidden="true" /> : <CircleDashed className="icon-size-200 text-muted-foreground" aria-hidden="true" />}
                        <span>{label}: {ready ? "Recorded" : "Not configured"}</span>
                    </li>)}
                </ul>
                <p className={`${SMALL} mt-300 text-muted-foreground`}>Recorded settings are not verified case links. Review source coverage and permissions before sharing results.</p>
            </div>
        </div>
        {config && <ImpactTable caption="Saved measurement plan" headers={["Setting", "Plan"]} rows={[
            ["Process owner", config.ownerRole], ["Business source", config.sourceSystem], ["KPI ID", config.kpiId || "Choose from the connected model"],
            ["Method", config.method === "comparison" ? "Comparison-adjusted estimate" : "Observed outcomes"],
            ["Rollout", config.rolloutDate ?? "Not set"],
            ["Planned window", `${config.baselineMonths} months before / ${config.followupMonths} months after`],
            ["Minimum group", `${config.minGroupSize} contributing measurement units; source must also enforce person-level privacy`],
            ["Agent IDs", config.agentIds.join(", ") || "Not mapped"],
        ]} />}
        <EvidenceBoundary />
    </Section>;
}

function EvidenceBoundary() {
    return <div className="grid gap-300 md:grid-cols-3">
        {[
            ["Modelled assistance", "A365 use-case hours and value. Estimated effort, never automatically added to business benefits."],
            ["Observed outcomes", "Source-backed operational KPIs. An agent session is not a verified resolved case."],
            ["Comparison-adjusted estimate", "Change in the rollout group minus change in the comparison group. Requires credible cohorts and uncertainty review; not proof of causality."],
        ].map(([label, detail]) => <div className={panel} key={label}>
            <h3 className="text-300 font-semibold">{label}</h3><p className={`${SMALL} mt-200 text-muted-foreground`}>{detail}</p>
        </div>)}
    </div>;
}

function Trend({ kpi, minimum }: { kpi: OutcomeKpi; minimum: number }) {
    const request = outcomeTrend(kpi.id, minimum);
    const result = useTableQuery(request);
    return <ChartPanel result={result} spec={request.vegaLiteSpec} height={420}
        title={`${kpi.name}: before and after rollout`} subtitle={`${kpi.unit} • Source model's saved study window. Gaps include protected groups.`}
        emptyTitle="No publishable trend" emptyDescription="The source has no eligible observations, or the groups are below the minimum size." />;
}

function StudyCosts({ minimum }: { minimum: number }) {
    const request = outcomeCosts(minimum);
    const result = useTableQuery(request);
    return <ChartPanel result={result} spec={request.vegaLiteSpec} height={300}
        title="Recorded study costs" subtitle="Actual and assumed costs, USD. Whole study; not allocated to the selected KPI or agent."
        emptyTitle="No publishable costs" emptyDescription="Connect approved costs to the outcome model and check minimum group coverage. No A365 cost is added a second time." />;
}

function Scorecard({ config, comparison, valueView }: { config: BusinessOutcomesConfig; comparison: boolean; valueView: boolean }) {
    const result = useTableQuery(outcomeScorecard(config.minGroupSize, comparison));
    const [selected, setSelected] = useState(config.kpiId);
    if (result.error) return <QueryError message={result.error} onRetry={result.refetch} />;
    if (result.isLoading || !result.table) return <QueryLoading />;
    const kpis = outcomeKpis(result.table);
    if (!kpis.length) return <QueryEmpty title="No business KPIs in this model" description="A use-case-only model supplies assisted-value estimates, not independent business outcomes. Connect a business outcome source." />;
    const kpi = kpis.find(item => item.id === selected) ?? (!selected ? kpis[0] : undefined);
    return <div className="flex flex-col gap-400">
        <div className="flex flex-wrap items-end justify-between gap-300">
            <label className={`flex flex-col gap-100 ${SMALL}`} htmlFor="outcome-kpi">Business measure
                <select id="outcome-kpi" value={kpi?.id ?? ""} onChange={event => setSelected(event.target.value)}
                    className="rounded-md border border-input bg-card p-200 font-semibold focus-visible:outline-2 focus-visible:outline-ring">
                    {!kpi && <option value="">Select a KPI from this model</option>}
                    {kpis.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
                </select>
            </label>
            <a className={`${SMALL} ${link}`} href="#/business-impact/outcomes-setup">Review measurement plan <ArrowRight className="inline icon-size-100" aria-hidden="true" /></a>
        </div>
        {!kpi ? <p role="alert" className={BODY}>The planned KPI is not in this model. Select an available KPI or update the source mapping in the installer.</p> : <>
            <div className="grid gap-300 md:grid-cols-3">
                <KpiCard label="Agent group after rollout" value={kpi.agentRate ?? undefined} detail={kpi.unit} emphasis />
                <KpiCard label="Comparison group after rollout" value={kpi.peerRate ?? undefined} detail="Observed rate; not a counterfactual on its own" />
                <KpiCard label="Comparison-adjusted change" value={kpi.uplift ?? undefined}
                    detail={comparison ? `${kpi.unit}; ${kpi.direction === "lower" ? "lower" : "higher"} is better` : "Configure and align a comparison plan first"} />
            </div>
            {kpi.protected && <p role="status" className={`${SMALL} text-muted-foreground`}>Some figures are unavailable: the source has missing observations or fewer than {config.minGroupSize} contributing units. Blank is not zero.</p>}
            {kpi.scope === "traced" && <p className={`${SMALL} text-muted-foreground`}>This KPI is traced outside the comparison study. It is not attributed to an individual agent here; verified case and agent links are required.</p>}
            {valueView ? <>
                <div className={panel}>
                    <p className="text-300 font-semibold">Estimated value of this KPI</p>
                    <p className="mt-200 text-hero-600 font-numeric font-semibold">{kpi.value === null ? "Not estimated" : `$${number(kpi.value)}`}</p>
                    <p className={`${BODY} mt-200`}>{kpi.basis}</p>
                    <p className={`${SMALL} mt-300 text-muted-foreground`}>USD from the source model, not realised savings. Benefits are not summed across KPIs, added to A365 assisted value, or used to claim per-agent ROI. Negative estimates remain visible.</p>
                </div>
                <StudyCosts minimum={config.minGroupSize} />
                <p className={SMALL}>Cost per successful case needs distinct verified case IDs, completion evidence and same-period cost allocation. This aggregate contract does not establish those links.</p>
            </> : <Trend kpi={kpi} minimum={config.minGroupSize} />}
            <details className={SMALL}><summary className="cursor-pointer font-semibold">All outcome measures and evidence</summary>
                <ImpactTable caption="Post-rollout rates use each KPI's own units. Do not compare unlike units or sum benefit estimates." headers={["KPI", "Unit", "Agent group", "Comparison", "Adjusted change", "Valuation basis"]}
                    rows={kpis.map(item => [item.name, item.unit, number(item.agentRate), number(item.peerRate), number(item.uplift), item.basis])} />
            </details>
        </>}
    </div>;
}

function ConnectedStudy({ config }: { config: BusinessOutcomesConfig }) {
    const summary = useSummaryQuery(outcomeStudy());
    const { show } = useStageFilter();
    const valueView = show("outcomes-value");
    if (summary.error) return <QueryError message={summary.error} onRetry={summary.refetch} />;
    if (!summary.loaded) return <QueryLoading />;
    if (!summary.row || summary.row["[Studies]"] !== 1) return <QueryEmpty title="A single outcome study is required" description="Check the connected model's params table. No demonstration values have been substituted." />;
    const row = summary.row;
    const aligned = studyWindowMatches(config, row);
    const comparison = comparisonPlanned(config) && aligned;
    const kind = row["[Data Kind]"] === "live" ? "Source labelled live" : "Sample / unverified source";
    return <Section id={stageAnchor(valueView ? "outcomes-value" : "outcomes-overview")}
        title={valueView ? "What is the outcome worth?" : "Are business outcomes improving?"}
        description={`${String(row["[Study]"] ?? config.processName)} • ${String(row["[Source]"] ?? config.sourceSystem)}`}>
        <div className="flex flex-wrap gap-200">
            {[kind, `Rollout: ${String(row["[Go Live]"])}`, `${String(row["[Baseline Months]"])} months before / ${String(row["[Observed Months]"])} observed after`].map(label =>
                <span key={label} className={`rounded-full border border-border bg-muted px-300 py-100 ${SMALL}`}>{label}</span>)}
        </div>
        <p className={`${SMALL} text-muted-foreground`}>This is a process/cohort study, not per-agent attribution. Saved agent IDs describe the intended scope; they do not filter these outcome totals. Source labels are supplied by the model, not an assurance of data quality.</p>
        {config.method === "comparison" && !comparison && <p role="status" className={`${BODY} rounded-lg border border-border bg-muted p-400`}>
            Comparison estimates are withheld. Complete the mapping and rollout plan, then align it with the source model's saved study window. Editing the plan does not rebuild source cohorts.
        </p>}
        <Scorecard config={config} comparison={comparison} valueView={valueView} />
        <EvidenceBoundary />
    </Section>;
}

export function BusinessOutcomesScreen() {
    const { businessOutcomes: config, semanticModels } = runtimeConfig();
    const { show } = useStageFilter();
    if (!config || !outcomesConnected(config, semanticModels)) return <OutcomeSetup config={config} />;
    return <>
        {(show("outcomes-overview") || show("outcomes-value")) && <ConnectedStudy config={config} />}
        {show("outcomes-setup") && <OutcomeSetup config={config} />}
    </>;
}
