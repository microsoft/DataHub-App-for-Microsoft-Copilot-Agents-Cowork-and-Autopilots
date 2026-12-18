import { nativeDate } from "./sample-consumption";
import { samples, type Activity, firstDate, type RecordRow, groups, hourlyRate, hours, nameOf, peopleById, project, ratio, sessions, sum, unique } from "./sample-data";

/**
 * The A365 Core model (the `dh` connection) over the same synthetic samples as the other pages: Microsoft 365
 * Copilot, agents and Cowork from the activity sample, credits and spending policies from the consumption
 * exports, and GitHub Copilot from the GitHub usage export. Only licensed (Copilot-enabled) people count as
 * Microsoft 365 Copilot users, as in the Viva Insights person query.
 */
const consumption = samples.consumption;
const activity = samples.activity;
const licensed = activity.filter(row => row.licensed);
const copilot = licensed.filter(row => row.audience === "Copilot");
const agents = activity.filter(row => row.audience === "Agents");
const cowork = activity.filter(row => row.cowork);
const credits = consumption.PersonServiceCreditsMetrics;
const creditsOf = (row: Record<string, string>) => Number(row["Total Copilot Credits used"] || 0);
const github = consumption.GitHubAiUsage;
const stable = (text: string) => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7);
const distinct = (rows: readonly Activity[]) => unique(rows, row => row.user);
const sessionKey = (row: Activity) => `${row.user}|${row.app}|${row.thread}`;

/** The demo's credit cost: the Cowork page's prepaid balance first, then pay-as-you-go. */
const totalCredits = sum(credits, creditsOf);
const prepaid = Math.min(samples.terms.prepaid_credit_balance, totalCredits);
const totalCost = prepaid * samples.terms.prepaid_credit_rate + (totalCredits - prepaid) * samples.terms.credit_rate;
const costOf = (value: number) => ratio(value, totalCredits) * totalCost;
const creditUsers = (rows: typeof credits) => unique(rows.filter(row => creditsOf(row) > 0), row => row.PersonId);

/** Monday of the week, as the activity sample's weeks start. */
const weekOf = (date: string) => {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
    return day.toISOString().slice(0, 10);
};
/** GitHub's export has no completion counts, so each developer gets a stable synthetic acceptance rate of 22–38%. */
const accepted = (username: string) => 0.22 + (stable(username) % 17) / 100;

/** A synthetic Agent 365 task taxonomy over the sample's agent and Cowork task categories: [Domain, Category, Use case]. */
const TAXONOMY: Record<string, readonly [string, string, string]> = {
    "IT & Service Desk": ["IT", "Service desk", "Resolve IT service requests"],
    "HR & People": ["Human resources", "HR policy", "Answer HR policy questions"],
    Coaching: ["Human resources", "Coaching", "Coach on skills and feedback"],
    "Sales & Customer": ["Sales", "Account insight", "Prepare customer account briefs"],
    "Compliance & Policy": ["Legal & compliance", "Policy guidance", "Check work against policy"],
    "Domain-Specific Agent": ["Line of business", "Specialist tasks", "Complete line-of-business tasks"],
    "Knowledge Base": ["Knowledge & research", "Knowledge lookup", "Find answers in the knowledge base"],
    "Research & Analysis": ["Knowledge & research", "Research", "Research a topic across sources"],
    "Analysis & Research": ["Knowledge & research", "Research", "Research a topic across sources"],
    "Web Searching": ["Knowledge & research", "Search", "Search the web for current information"],
    "Enterprise Searching": ["Knowledge & research", "Search", "Search organisation content"],
    "File Retrieval": ["Knowledge & research", "Search", "Find and open files"],
    "SharePoint Access": ["Knowledge & research", "Search", "Find SharePoint content"],
    "Content Generation": ["Content creation", "Drafting", "Draft documents and content"],
    "Document & content creation": ["Content creation", "Drafting", "Draft documents and content"],
    "PDF Analysis": ["Content creation", "Summarising", "Summarise PDF documents"],
    "Ideation & Creative": ["Content creation", "Ideation", "Brainstorm ideas"],
    "Image / Media Analysis": ["Content creation", "Media", "Analyse images and media"],
    "Spreadsheet Review": ["Data & analytics", "Spreadsheet analysis", "Review and analyse spreadsheets"],
    "Data & Reporting": ["Data & analytics", "Reporting", "Build reports from data"],
    "Teams Messaging": ["Communication", "Messaging", "Draft and summarise Teams messages"],
    "Communication workflows": ["Communication", "Messaging", "Coordinate team communications"],
    "Email Summarising": ["Communication", "Email", "Summarise email threads"],
    "Email workflows": ["Communication", "Email", "Triage and reply to email"],
    "Meeting Prep": ["Communication", "Meetings", "Prepare for meetings"],
    "General Workflow": ["Operations", "Workflow", "Run multi-step workflows"],
    "Code Analysis": ["Software development", "Code", "Explain and review code"],
    "General assistance / Other": ["Other", "Other", "Other"],
};
const OTHER: readonly [string, string, string] = ["Other", "Other", "Other"];
const taxonomyOf = (row: Activity) => TAXONOMY[row.cowork ? row.coworkCategory : row.category] ?? OTHER;
/** Session x use-case occurrences, each judged by its first row: anything not graded "Worth a look" counts as completed. */
const taskSessions = (rows: readonly Activity[]) => groups(rows, row => `${sessionKey(row)}|${taxonomyOf(row)[2]}`).map(([, values]) => values[0]);
const completed = (rows: readonly Activity[]) => {
    const graded = rows.filter(row => ["Strong fit", "Fair fit", "Worth a look"].includes(row.grade));
    return graded.length ? ratio(graded.filter(row => row.grade !== "Worth a look").length, graded.length) : null;
};
const coworkCredits = sum(credits.filter(row => row.ServiceName === "Cowork"), creditsOf);
const coworkUseCaseSessions = taskSessions(cowork).length;

function taskRows(query: string) {
    const rate = hourlyRate(query);
    const keyed = [...agents, ...cowork];
    return groups(keyed, row => taxonomyOf(row)[2]).map(([name, rows]) => {
        const [Domain, Category] = taxonomyOf(rows[0]);
        const agentSessions = taskSessions(rows.filter(row => !row.cowork));
        const coworkRows = rows.filter(row => row.cowork);
        const coworkSessions = taskSessions(coworkRows);
        const valued = Domain !== "Other";
        const coworkHours = valued ? hours(coworkRows, query) : null;
        return {
            "Use Case": name, Domain, Category,
            "Agent Sessions": agentSessions.length || null, "Agent Completion": completed(agentSessions),
            "Cowork Sessions": coworkSessions.length, "Cowork Success": completed(coworkSessions),
            "Cowork Cost": costOf(coworkCredits * ratio(coworkSessions.length, coworkUseCaseSessions)),
            Hours: coworkHours, Value: coworkHours === null ? null : coworkHours * rate,
        };
    });
}

function stages() {
    const lastMonth = [...new Set(licensed.map(row => row.month))].sort().at(-1);
    const days = groups(licensed.filter(row => row.month === lastMonth), row => row.user).map(([, rows]) => unique(rows, row => row.date));
    const counts = [["Beginner", 1, 5], ["Developing", 6, 10], ["Habitual", 11, 15], ["Power", 16, Infinity]] as const;
    const staged = counts.map(([Stage, from, to], i) => ({ Stage, Order: i + 1, Users: days.filter(value => value >= from && value <= to).length }));
    const total = sum(staged, row => row.Users);
    return staged.filter(row => row.Users > 0).map(row => ({ ...row, Share: ratio(row.Users, total) }));
}

function weekly() {
    const byWeek = (rows: readonly Activity[], Product: string) => groups(rows, row => row.week).map(([week, values]) => ({
        "Week Start": week, Product, Users: distinct(values),
    }));
    // The GitHub export starts mid-week before the activity window; keep to the shared Calendar weeks so no partial week dips.
    const githubWeeks = groups(github.filter(row => nativeDate(row.date) >= firstDate), row => weekOf(nativeDate(row.date))).map(([week, values]) => ({
        "Week Start": week, Product: "GitHub Copilot", Users: unique(values, row => row.username),
    }));
    return [...byWeek(licensed, "Microsoft 365 Copilot"), ...byWeek(agents, "Agents"), ...byWeek(cowork, "Cowork"), ...githubWeeks]
        .sort((a, b) => a["Week Start"].localeCompare(b["Week Start"]) || a.Product.localeCompare(b.Product));
}

function loads() {
    const span = (dates: readonly string[]) => {
        const sorted = [...dates].sort();
        return { "Data From": sorted[0] ?? null, "Data To": sorted.at(-1) ?? null };
    };
    const activityDates = span(activity.map(row => row.date));
    const creditDates = span(credits.map(row => nativeDate(row.MetricDate)));
    const keyCount = <T>(rows: readonly T[], key: (row: T) => string) => new Set(rows.map(key)).size;
    const tables = [
        ["a365_agent_dim", "AgentMetadata", samples.agents.length, activityDates],
        ["a365_agent_person_day", "PersonAgentActivityMetrics", keyCount(agents, row => `${row.user}|${row.agent}|${row.date}`), span(agents.map(row => row.date))],
        ["a365_consumption_person_day", "PersonServiceCreditsMetrics", credits.length, creditDates],
        ["a365_cowork_person_day", "PersonCoworkActivityMetrics", keyCount(cowork, row => `${row.user}|${row.date}`), span(cowork.map(row => row.date))],
        ["a365_cowork_usecase_day", "CoworkUseCaseActivityView", keyCount(cowork, row => `${row.date}|${taxonomyOf(row)[2]}`), span(cowork.map(row => row.date))],
        ["a365_github_person_day", "GitHubCopilotDailyExportData_GitHubCopilotActivity", keyCount(github, row => `${row.username}|${row.date}`),
            span(github.map(row => nativeDate(row.date)))],
        ["a365_m365_person_week", "Microsoft 365 Copilot person query", keyCount(licensed, row => `${row.user}|${row.week}`), span(licensed.map(row => row.date))],
        ["a365_spending_policy_dim", "SpendingPolicyMetadata", consumption.SpendingPolicyMetadata.length, creditDates],
        ["a365_task_taxonomy_dim", "A365TaskCategoryMetadata", new Set(Object.values(TAXONOMY).map(value => value[2])).size, activityDates],
    ] as const;
    const loadDay = new Date(`${activityDates["Data To"]}T00:00:00Z`);
    loadDay.setUTCDate(loadDay.getUTCDate() + 1);
    return tables.map(([Table, Source, Rows, dates], i) => ({
        Table, Source, Status: "Succeeded", Rows, ...dates,
        Loaded: new Date(loadDay.getTime() + (6 * 60 + 5 + i * 2) * 60000).toISOString(),
    }));
}

/** Answers the A365 Core page's queries; anything else falls through to the other sample modules. */
export function sampleA365Rows(query: string, columns: readonly string[]): unknown[][] | undefined {
    if (!query.includes("'a365_") && !query.includes("'Adoption Stage'") && !query.includes("[Copilot Active Users]")) return undefined;
    const names = columns.map(nameOf);
    const has = (...keys: string[]) => keys.every(key => names.includes(key));
    const output = (...records: RecordRow[]) => project(columns, records);
    const top = <T extends RecordRow>(rows: T[], value: (row: T) => number, count: number) =>
        [...rows].sort((a, b) => value(b) - value(a)).slice(0, count);

    if (has("Copilot Active Users", "Code Acceptance Rate")) {
        const rate = sum(groups(github, row => row.username), ([user, rows]) => accepted(user) * sum(rows, row => Number(row.quantity)));
        return output({
            "Copilot Active Users": distinct(licensed),
            "Copilot Enabled Users": samples.people.filter(person => person.licensed).length,
            "Copilot Actions": licensed.filter(row => row.prompt).length,
            "Copilot Assisted Hours": hours(copilot, query),
            "Agent Users": distinct(agents),
            "Agents Used": unique(agents, row => row.agent),
            "Agent Sessions": sessions(agents).length,
            "Agent Credits Used": sum(consumption.StudioPerAgent, row => Number(row["Billed credit"] || 0) + Number(row["Non-billed credit"] || 0)),
            "Cowork Active Users": distinct(cowork),
            "Cowork Tasks Completed": sessions(cowork).length,
            "Cowork Credits Used": coworkCredits,
            "Credits Used": totalCredits,
            "Credits Cost": totalCost,
            "GitHub Copilot Users": unique(github, row => row.username),
            "Code Acceptance Rate": ratio(rate, sum(github, row => Number(row.quantity))),
            "GitHub Copilot Cost": sum(github, row => Number(row.net_amount)),
            "People Linked": unique(activity.filter(row => peopleById.has(row.user)), row => row.user),
            "Last Loaded": loads().map(row => row.Loaded).sort().at(-1),
        });
    }
    if (query.includes("'Calendar'[Week Start]") && has("Week Start", "Product", "Users")) return output(...weekly());
    if (query.includes("'a365_agent_dim'") && has("Agent", "Sessions", "Users")) return output(...top(
        groups(agents, row => row.agent).map(([Agent, rows]) => ({ Agent, Sessions: sessions(rows).length, Users: distinct(rows) })),
        row => row.Sessions, 15));
    if (query.includes("'a365_m365_person_week'[Organization]") && has("Organization", "Active Users")) return output(...top(
        groups(licensed, row => peopleById.get(row.user)?.org ?? "(Unassigned)").map(([Organization, rows]) => ({
            Organization, "Active Users": distinct(rows), Actions: rows.filter(row => row.prompt).length,
        })), row => row["Active Users"], 15));
    if (query.includes("'Adoption Stage'") && has("Stage", "Order", "Users", "Share")) return output(...stages());
    if (query.includes("'a365_usecase_dim'") && has("Use Case", "Sessions")) {
        const rate = hourlyRate(query);
        return output(...top(groups(agents, row => taxonomyOf(row)[2]).map(([name, rows]) => {
            const saved = hours(rows, query);
            return { "Use Case": name, Category: taxonomyOf(rows[0])[1], Sessions: taskSessions(rows).length, "Hours Saved": saved, Value: saved * rate };
        }), row => row.Sessions, 15));
    }
    if (query.includes("'a365_task_taxonomy_dim'") && has("Domain", "Source", "Sessions")) {
        return output(...groups(taskRows(query), row => row.Domain).flatMap(([Domain, rows]) => [
            { Domain, Source: "Agents", Sessions: sum(rows, row => row["Agent Sessions"] ?? 0) },
            { Domain, Source: "Cowork", Sessions: sum(rows, row => row["Cowork Sessions"]) },
        ]).filter(row => row.Sessions > 0).sort((a, b) => b.Sessions - a.Sessions));
    }
    if (query.includes("'a365_task_taxonomy_dim'") && has("Use Case", "Agent Sessions")) {
        return output(...top(taskRows(query), row => (row["Agent Sessions"] ?? 0) + row["Cowork Sessions"], 25));
    }
    if (query.includes("'a365_consumption_person_day'[ServiceName]") && has("Service", "Credits", "Cost")) {
        return output(...groups(credits, row => row.ServiceName).map(([Service, rows]) => ({
            Service, Credits: sum(rows, creditsOf), Cost: costOf(sum(rows, creditsOf)), Users: creditUsers(rows),
        })).sort((a, b) => b.Cost - a.Cost));
    }
    if (query.includes("'a365_spending_policy_dim'") && has("Policy", "Plan Limit")) {
        const byPolicy = new Map(groups(credits, row => row.SpendingPolicyId));
        return output(...consumption.SpendingPolicyMetadata.flatMap(policy => {
            const rows = byPolicy.get(policy.SpendingPolicyId);
            if (!rows) return [];
            const used = sum(rows, creditsOf);
            return [{ Policy: policy.Name, Status: "Active", "Plan Limit": Number(policy.PlanLimit), "User Limit": Number(policy.UserLimit),
                Credits: used, Cost: costOf(used), Users: creditUsers(rows) }];
        }).sort((a, b) => b.Credits - a.Credits));
    }
    if (query.includes("'a365_load_status'") && has("Table", "Rows", "Loaded")) return output(...loads());
    return undefined;
}
