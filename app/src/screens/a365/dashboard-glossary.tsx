// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFilterContext } from "@/hooks/filter.context";
import { highlightParts, searchGlossary, type GlossaryPage } from "@/lib/glossary";
import { prefersReducedMotion } from "@/lib/scroll-to-anchor";
import { dashboardLink, glossaryLink, glossarySectionLink, termId } from "./dashboard-links";

type Group = { key: string; title: string; entries: readonly (readonly [term: string, text: string])[] };

// One entry per term shown on the dashboard. Keys are the dashboard pages each group opens.
const groups: readonly Group[] = [
    { key: "general", title: "Reading the numbers", entries: [
        ["People", "Distinct export identifiers within an experience and selection. Organisational attributes don’t establish a verified identity."],
        ["Experiences", "Copilot Chat: Microsoft 365 Copilot export, Chat and in-app. Agents: Agent 365 export. Cowork: Cowork export. Code: GitHub Copilot export. Autopilots: Microsoft-built Autopilot agents in the Agent 365 export, also counted in Agents. Each has its own colour."],
        ["Activity filter", "Picks the experience a page shows. It doesn’t filter people."],
        ["Coverage", "Filters select reporting dates, not individual events. A weekly record isn’t spread across its days."],
        ["Unavailable or withheld", "A dash (—) means missing or withheld, not zero."],
        ["Minimum group size", "Groups with fewer people than the minimum group size are withheld. The floor is 5 people."],
    ] },
    { key: "overview", title: "Overview", entries: [
        ["Weekly people", "People active in an experience each week. Weeks start Monday. Missing weeks aren’t zero."],
        ["Latest reporting date", "The last date the export holds for that experience."],
    ] },
    { key: "adoption", title: "Adoption", entries: [
        ["Active Copilot users", "People with at least one day of Microsoft 365 Copilot use in the period. Can include unlicensed Chat use."],
        ["Active people", "People with at least one active day in the period."],
        ["Agent users", "Distinct people with agent sessions linked to a person ID."],
        ["Autopilot users", "Distinct people with sessions on Microsoft-built Autopilot agents. Also counted in Agent users."],
        ["Active Cowork users", "People with Cowork activity in the period."],
        ["Code people", "People represented in the GitHub Copilot export."],
        ["Copilot actions", "Counted Microsoft 365 Copilot actions. Chat prompts are part of actions."],
        ["Actions", "Microsoft 365 Copilot actions in the group."],
        ["Chat prompts", "Prompts sent in Copilot Chat. They are part of actions."],
        ["Enabled people", "People with Copilot enabled in the period."],
        ["Activation rate", "Active Copilot users ÷ enabled people. Withheld above 100%, because active use can include unlicensed people."],
        ["Adoption stages", "Copilot-enabled people by active days in the last full month: Beginner 1–5, Developing 6–10, Habitual 11–15, Power 16 or more."],
        ["Concentration", "How much of each export’s total comes from its heaviest users. A high share means a few people drive the cost or use."],
        ["Trend heatmap", "Weekly active people for the top organisations by peak week. Darker means more people. A blank cell is withheld or missing."],
        ["Chat requests", "User-initiated GitHub Copilot Chat requests."],
        ["Code acceptance", "The share of suggested code completions accepted. Not a measure of quality."],
        ["Acceptance", "Accepted ÷ suggested code completions."],
        ["Accepted completions", "Accepted GitHub Copilot code completions."],
        ["AI credits", "Credits recorded in the GitHub export. Not additional daily credit cost."],
        ["M365 active people", "People active in any Microsoft 365 app, from Graph usage reports. M365 activity module."],
        ["Copilot share of M365 active", "Copilot active people ÷ M365 active people. Matched by UPN when the export is identifiable; otherwise the counts are compared, capped at 100%."],
    ] },
    { key: "consumption", title: "Cost & consumption", entries: [
        ["Recorded credit cost", "Recorded daily USD cost. Billing, session, Azure and entitlement views must not be added to it."],
        ["Credits used", "Copilot credits consumed each day, summed over the period."],
        ["Consuming people", "People with positive credit use in the period."],
        ["Cost (USD)", "Recorded cost in US dollars."],
        ["Credits", "Copilot credits used."],
        ["People with a limit", "People with a recorded user credit limit."],
        ["People above a limit", "People whose daily person-policy credits went above their recorded limit. Not a monthly allowance."],
        ["Spending cap what-if", "Cost above a monthly cap per person, in the months loaded: what each cap would have held back, before any change in behaviour."],
        ["Credit run rate", "Consumption Insights cost each day."],
        ["Daily run rate", "Average daily cost over the last 7 days with data."],
        ["Projected month", "Month-to-date cost plus the daily run rate."],
        ["Change", "Average daily cost against the prior 7 days."],
        ["Session-level cost", "Cost attributed to agent sessions. Attribution, not extra spend."],
        ["Included share", "The share of session credits included in a licence or plan."],
        ["Overage credits", "Session credits above included credits. Can overlap with included and billable."],
        ["Costed sessions", "Agent sessions with a recorded cost."],
        ["Included credits", "Session credits included in a licence or plan. Can overlap with billable and overage."],
        ["Billable credits", "Session credits that are billable. Can overlap with included and overage."],
       ["Azure AI cost", "Azure AI resource cost from Cost Management, in its billing currency. Blank when currencies are mixed. Never added to credit cost. Azure AI module."],
        ["Azure AI tokens", "Input and output tokens Azure Monitor recorded for Azure AI resources. Azure AI module."],
        ["Foundry resources", "Azure AI Foundry and OpenAI resources in the latest Resource Graph snapshot."],
        ["Azure AI build cost", "Azure AI cost without the Copilot Studio meter: model and build spend the exports don’t hold. Billing currency. Never added to credit cost. Azure AI module."],
        ["Pay-as-you-go billed in Azure", "Copilot Studio and Cowork pay-as-you-go as Azure billed it. The same money as part of credit cost: reconcile, don’t add."],
        ["Credits billed in Azure", "Credits on the Azure pay-as-you-go Copilot Credit meter. Compare with export credits; timing and rates can differ."],
    ] },
    { key: "value", title: "Value", entries: [
        ["Copilot assisted hours", "Assisted hours reported by the Microsoft 365 Copilot export. Shown for comparison; value uses Copilot modelled hours."],
        ["Copilot modelled hours", "Copilot actions × researched minutes per feature ÷ 60, plus the meeting hours recapped. Typical band by default."],
        ["Assisted hours", "Copilot modelled hours + agent assisted hours + Cowork assisted hours. An estimate of human effort, not measured savings."],
        ["Value scenario", "Assisted hours × the hourly rate. Not realised ROI."],
        ["Use case sessions", "Agent sessions attributed to any use case, including unclassified ones. Attribution, not completions."],
        ["Attributed sessions", "Agent sessions attributed to the use case."],
        ["Agent assisted hours", "Per use case: sessions × completion rate × AI share × minutes ÷ 60, using Agent 365’s own values."],
        ["Agent assisted value", "Agent assisted hours × hourly rate. An estimate, not realised ROI."],
        ["Copilot modelled value", "Copilot modelled hours × hourly rate. An estimate, not realised ROI."],
        ["Cowork assisted hours", "Completed Cowork tasks × hours per task."],
        ["Cowork assisted value", "Cowork assisted hours × hourly rate. An estimate, not realised ROI."],
        ["Hours per task", "Agent 365’s Cowork use cases: AI share × minutes ÷ 60, weighted by tasks. The Cowork export has no use cases."],
        ["Cost per assisted hour", "Recorded daily credit cost ÷ assisted hours. Not a return on investment."],
    ] },
    { key: "optimise", title: "Optimise", entries: [
        ["Idle licences", "People enabled for Copilot with no Copilot activity in the period. Not an unassigned licence."],
        ["Idle share", "Idle licences ÷ enabled people."],
        ["Completed tasks", "Completed Cowork tasks. Counts tasks, not distinct people."],
        ["Scheduled share", "Scheduled tasks ÷ scheduled and user-initiated Cowork tasks."],
        ["Scheduled", "Scheduled tasks ÷ scheduled and user-initiated Cowork tasks."],
        ["Plugin use", "The share of completed Cowork tasks that used a plugin."],
        ["Skill use", "The share of completed Cowork tasks that used a skill."],
        ["Output rate", "The share of completed Cowork tasks with an output. An output doesn’t establish quality."],
        ["Billed sessions", "Agent sessions with a billing record."],
        ["Cost per session (USD)", "Recorded agent cost ÷ billed sessions. There is no observed link to quality."],
        ["Model", "The AI model as logged in billing."],
        ["Judged sessions", "Agent sessions with both a known model tier and a work grade. Fit shares use only these; Not attributed models and Unclassified work are left out."],
        ["Good match", "Judged sessions where the model tier suits the work grade."],
        ["Lighter model may do", "Judged sessions where a cheaper tier would likely suit the work: Frontier on Fair or lighter work, Workhorse on Worth a look work. A saving prompt, not a quality finding."],
        ["Try stronger", "Judged sessions on a Light model with Strong-fit work only. A prompt to test a stronger model."],
    ] },
    { key: "leaderboards", title: "Leaderboards", entries: [
        ["Actions per person", "A group’s Copilot actions ÷ its active people."],
        ["Assisted hours per person", "A group’s Copilot assisted hours ÷ its active people."],
        ["Cowork people", "People in the group with Cowork activity."],
        ["Sessions per person", "Agent sessions ÷ people."],
        ["Sessions", "Agent sessions linked to a person ID."],
        ["Agent sessions", "Agent sessions linked to a person ID. Billed sessions are a separate measure."],
        ["Autopilot sessions", "Sessions on Microsoft-built Autopilot agents. Also counted in Agent sessions."],
        ["Autopilot agents", "Microsoft-built Autopilot agents used in the period. Each person has their own copy."],
        ["Agents in use", "Named agents, not Autopilots, with at least the minimum group size of people in the period."],
        ["Possible duplicates", "Agent names with more than one copy. Same name doesn’t prove same agent: the export has no version."],
        ["Autopilot people", "People using a Microsoft-built Autopilot. Each person has their own copy, so copies aren’t duplicates."],
        ["Not in the agent list", "People with agent sessions whose agent the export can’t name, and their share of agent sessions."],
        ["Built by", "Who created the agent, as the export records it: Microsoft, your organisation or a user."],
        ["Published from", "Where the agent was published from, as the export records it."],
        ["Copies", "Agent IDs that share this name."],
        ["Copies used", "Copies with at least one session in the period."],
        ["People trend", "Change in people from the earlier half of the period to the later half. Blank when either half is below the minimum group size."],
        ["Share of use case", "The agent’s attributed sessions ÷ all attributed sessions for that use case."],
    ] },
    { key: "expand", title: "Expand", entries: [
        ["Active unlicensed people", "People with agent, Cowork or Chat use whom the Copilot export doesn’t show as Copilot-enabled. A blank flag means missing from the export, not a confirmed missing licence."],
        ["Priority score", "Licence readiness, 0–100: 60% activity a week (agent sessions, Cowork tasks and Chat prompts, full marks at 30) and 40% active days a week (full marks at 5)."],
        ["People yet to try Cowork", "People active in Microsoft 365 Copilot with no Cowork activity in the period."],
        ["Readiness score", "Cowork readiness, 0–100: 45% Copilot apps a week, 35% actions per active day and 20% agent use, relative to the readiest person."],
        ["Already using agents", "The share of people yet to try Cowork who had agent sessions in the period."],
        ["Also active in Cowork", "People active in both Copilot and Cowork, matched on the same export identifier. Different identifiers can understate it."],
    ] },
    { key: "governance", title: "Governance", entries: [
        ["Agent configuration", "Copilot Studio agents in the latest Resource Graph snapshot. A row doesn’t prove usage, compliance or inactivity."],
        ["Agent", "The agent label in the export. Several agents can share a label. Unmatched activity stays under Not mapped."],
        ["Publisher", "Where the agent was published from, as the export records it."],
        ["Configured agents", "Copilot Studio agents in the latest Resource Graph snapshot. Resource Graph module."],
        ["Quarantined agents", "Configured agents an admin quarantined, in the latest snapshot."],
        ["Shared tenant-wide", "Configured agents shared with the whole organisation, in the latest snapshot."],
        ["Configured, no activity", "Configured agents whose name matches no agent active in the period. A name is not a verified identity."],
        ["In use without sign-in", "Agents active in the period whose configuration needs no authentication, matched by name."],
        ["In use, shared tenant-wide", "Agents active in the period that are shared with the whole organisation, matched by name."],
        ["Shadow AI tools", "AI tools not marked Sanctioned that ran or were reached on a device in the last 30 days of Defender data. Defender module."],
        ["Shadow AI users", "People who ran or reached an AI tool not marked Sanctioned in the last 30 days. A floor, not a census."],
        ["Agents without sign-in", "AI agents in the latest Defender snapshot whose authentication needs no sign-in."],
        ["Evaluated sessions", "Agent sessions parsed from transcripts. Agent Evaluator module."],
        ["Session error rate", "Evaluated sessions with at least one error ÷ evaluated sessions."],
        ["Positive feedback rate", "Thumbs up ÷ evaluated sessions with a thumbs up or down."],
    ] },
    { key: "explore", title: "Explore data", entries: [
        ["Organisation", "The Organization attribute from the org data."],
        ["Function", "The FunctionType attribute from the org data."],
        ["Week", "The reporting week, starting Monday."],
        ["Use case", "The use case an agent session is attributed to."],
        ["Domain", "The use case’s domain."],
        ["Category", "The use case’s category."],
        ["Service", "The service that consumed the credits."],
        ["Policy", "The spending policy behind the credits."],
        ["Billing service", "The service on the agent billing record."],
        ["Session service", "The service on the session cost record."],
        ["Model tier", "The session model’s tier: Frontier, Workhorse or Light. Models the map doesn’t know are Not attributed."],
        ["AI model", "The model the agent session logged."],
        ["Work grade", "How heavy the work is: Strong fit, Fair fit or Worth a look, from use case minutes or, for coding, credits per session."],
    ] },
    { key: "health", title: "Data health", entries: [
        ["Freshness", "Business Analytics exports run about three days behind."],
        ["Last load", "When the latest snapshot of the exports loaded."],
    ] },
    { key: "assumptions", title: "Assumptions", entries: [
        ["Minutes per use case", "Human minutes one task in the use case stands for, set by Agent 365. Agents and Cowork share them. Adjustable on Assumptions."],
        ["Completion rate", "The share of a use case’s agent sessions Agent 365 measured as completed. Cowork tasks are already completed."],
        ["AI share", "The share of the human minutes Agent 365 attributes to AI, per use case."],
        ["Minutes per feature", "Researched human minutes one Copilot action stands for, in low, typical and high bands. Adjustable on Assumptions."],
        ["Hourly rate", "USD per assisted hour: set in the model, else Agent 365’s wage. Assumptions can try another rate."],
        ["Smaller use cases", "Use cases below the minimum group size, combined into one row with Agent 365’s own values."],
        ["Smaller features", "Copilot features below the minimum group size, combined into one row at the band’s average minutes."],
    ] },
];

const definitions = new Map(groups.flatMap(group => group.entries.map(([term, text]) => [termId(term), text] as const)));
const pages: GlossaryPage[] = groups.map(group => ({ page: group.title, entries: group.entries.map(([metric, description]) => ({ metric, description })) }));
const keys = new Map(groups.map(group => [group.title, group.key]));

export const glossaryTerms: readonly string[] = groups.flatMap(group => group.entries.map(([term]) => term));
export const hasTerm = (term: string) => definitions.has(termId(term));
export const termText = (term: string) => definitions.get(termId(term));
export const hasSection = (page: string) => groups.some(group => group.key === page);

/** A term on the dashboard that opens its glossary entry. Unknown terms stay plain text. */
export function TermLink({ term, children }: { term: string; children?: ReactNode }) {
    const { filters } = useFilterContext();
    const text = termText(term);
    if (!text) return <>{children ?? term}</>;
    return <a className="dh-term" href={glossaryLink(term, filters)} title={text}>{children ?? term}</a>;
}

/** The glossary section for a page. */
export function SectionLink({ page, children }: { page: string; children: ReactNode }) {
    const { filters } = useFilterContext();
    return <a href={glossarySectionLink(page, filters)}>{children}</a>;
}

function Highlight({ text, search }: { text: string; search: string }) {
    return <>{highlightParts(text, search).map((part, i) => part.match ? <mark key={i}>{part.text}</mark> : part.text)}</>;
}

/** Every term on the dashboard, grouped by page. `target` is a term id or `page-<key>`. */
export function GlossaryStage({ target }: { target: string }) {
    const { filters } = useFilterContext();
    const [search, setSearch] = useState("");
    const shown = useMemo(() => searchGlossary(pages, search), [search]);
    const count = shown.reduce((sum, page) => sum + page.entries.length, 0);
    const section = target.startsWith("page-") ? target.slice(5) : "";
    useEffect(() => {
        if (!target) return;
        const element = document.getElementById(section ? `glossary-section-${section}` : `glossary-${target}`);
        element?.scrollIntoView?.({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
        element?.focus({ preventScroll: true });
    }, [target, section]);
    return <>
        <section className="dh-glossary-tools">
            <div className="dh-line">
                <input type="search" placeholder="Search terms" aria-label="Search the glossary" value={search}
                    onChange={e => setSearch(e.target.value)} />
                <small role="status" aria-live="polite">{count} {count === 1 ? "term" : "terms"}</small>
            </div>
            <div className="dh-jump" role="navigation" aria-label="Glossary sections">
                {shown.map(page => <a key={page.page} href={dashboardLink("appendix", filters, "glossary", `page-${keys.get(page.page)}`)}>{page.page}</a>)}
            </div>
        </section>
        {shown.length ? shown.map(page => {
            const key = keys.get(page.page)!;
            return <section key={key} id={`glossary-section-${key}`} tabIndex={-1} aria-labelledby={`glossary-title-${key}`}
                data-target={section === key || undefined}>
                <div className="dh-line"><h2 id={`glossary-title-${key}`}><Highlight text={page.page} search={search} /></h2>
                    {key !== "general" && <a href={dashboardLink(key, filters)}>Open {page.page}</a>}</div>
                <dl className="dh-glossary">{page.entries.map(entry => {
                    const id = termId(entry.metric);
                    return <div key={id} id={`glossary-${id}`} tabIndex={-1} data-target={target === id || undefined}>
                        <dt><Highlight text={entry.metric} search={search} /></dt>
                        <dd><Highlight text={entry.description} search={search} /></dd>
                    </div>;
                })}</dl>
            </section>;
        }) : <section><p role="status">No terms match “{search}”.</p></section>}
    </>;
}
