import { consumptionLast, nativeDate } from "./sample-consumption";
import { groups, literals, nameOf, orgAttribute, project, round, samples, sum, type RecordRow } from "./sample-data";

/**
 * Copilot Cost Management, the Azure-billed pay-as-you-go and the CoworkBilling
 * recommendation snapshot, derived from the published Cowork and Studio CSVs so
 * every figure reconciles with the credits the other consumption pages show.
 */
const source = samples.consumption;
const terms = samples.terms;
const DAY = 86400000;
const UNIT = "copilotCredit";
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const credits = (row: Record<string, string>) => Number(row["Total Copilot Credits used"] || 0);

// Cowork's weekly credits spread over the days of each week the export covers, busier mid-week.
const WEEKDAY_WEIGHTS = [0.3, 1.2, 1.3, 1.3, 1.2, 1, 0.4];
const serviceIds: Record<string, string> = { Cowork: "cowork", WorkIQ: "workIQ" };
const serviceDaily = groups(source.PersonServiceCreditsMetrics, row => `${row.MetricDate}|${row.ServiceName}`).flatMap(([key, rows]) => {
    const [week, service] = key.split("|");
    const days = WEEKDAY_WEIGHTS.map((weight, offset) => ({ date: addDays(week, offset), weight })).filter(day => day.date <= consumptionLast);
    const weight = sum(days, day => day.weight);
    const total = sum(rows, credits);
    return days.map(day => ({ date: day.date, service: serviceIds[service] ?? service, consumed: total * day.weight / weight }));
});

function copilotCostRows(columns: readonly string[]) {
    const balance = terms.prepaid_credit_balance;
    const service = groups(serviceDaily, row => `${row.date}|${row.service}`)
        .map(([key, rows]) => { const [date, category] = key.split("|"); return { date, category, consumed: sum(rows, row => row.consumed) }; })
        .sort((a, b) => b.date.localeCompare(a.date) || a.category.localeCompare(b.category))
        .slice(0, 250)
        .map(row => ({ Part: "Service", "As Of": row.date, Category: row.category, Unit: UNIT, Consumed: round(row.consumed) }));
    // Every credit so far falls inside the Capacity Pack, so pay-as-you-go funds none of them.
    const funding = groups(serviceDaily, row => `${row.date.slice(0, 7)}-01`)
        .map(([month, rows]) => ({ Part: "Funding", "As Of": month, Category: "prepaid", Unit: UNIT, Consumed: round(sum(rows, row => row.consumed)) }))
        .sort((a, b) => b["As Of"].localeCompare(a["As Of"]));
    const weekEnds = [...new Set(serviceDaily.map(row => row.date))].filter(date => new Date(date).getUTCDay() === 6 || date === consumptionLast).sort();
    const snapshots = weekEnds.map(date => {
        const used = Math.min(balance, sum(serviceDaily.filter(row => row.date <= date), row => row.consumed));
        return { Part: "Balance", "As Of": date, Category: "prepaidCredits", Unit: UNIT, Consumed: round(used), Purchased: balance, Remaining: round(balance - used) };
    }).reverse();
    return project(columns, [...service, ...funding, ...snapshots]);
}

// Azure bills the Studio export's pay-as-you-go credits at the PAYG rate; Cowork stays inside its Capacity Pack.
function azureBilled(query: string) {
    const period = literals(query, "Studio Period", "Period")?.[0];
    const windowDays = period && /\d+/.test(period) ? Number(/\d+/.exec(period)![0]) : 0;
    const daily = groups(source.StudioTenantDaily, row => nativeDate(row["Usage Date"]))
        .map(([date, rows]) => ({ date, credits: sum(rows, row => Number(row["Pay as you go Consumed Quantity"] || 0)) }))
        .filter(day => day.credits > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
    const last = [...source.StudioTenantDaily.map(row => nativeDate(row["Usage Date"]))].sort().at(-1)!;
    const from = windowDays ? addDays(last, 1 - windowDays) : "";
    return daily.filter(day => day.date >= from && day.date <= last)
        .map(day => ({ ...day, cost: round(day.credits * terms.credit_rate) }));
}

const COHORT_LABELS = ["1. Light (Bottom 50%)", "2. Regular (Top 25–50%)", "3. Engaged (Top 10–25%)", "4. Native (Top 5–10%)", "5. Power (Top 1–5%)", "6. Frontier (Top 1%)"];
const COHORT_CUTS = [0.5, 0.75, 0.9, 0.95, 0.99];
const NO_USAGE_SEATS_PER_POLICY = 5;
const roundUp = (value: number, step = 500) => Math.ceil(value / step) * step;

/** The latest billing snapshot: July's credits against each person's monthly allowance, with a rule-based action. */
const billing = (() => {
    const usage = source.PersonServiceCreditsMetrics;
    const weeks = [...new Set(usage.map(row => row.MetricDate))].sort();
    const month = consumptionLast.slice(0, 7);
    const members = groups(source.PersonPolicyMap, row => row.PersonId).map(([, rows]) => rows[0]);
    const directory = new Map(members.map(row => [row.PersonId, row]));
    const limits = new Map(usage.map(row => [row.SpendingPolicyId, Number(row["User limit"])]));
    const active = new Set(usage.map(row => row.PersonId));
    const idle = [...limits.keys()].flatMap(policy => members
        .filter(row => row.SpendingPolicyId === policy && !active.has(row.PersonId))
        .sort((a, b) => a.PersonId.localeCompare(b.PersonId))
        .slice(0, NO_USAGE_SEATS_PER_POLICY)
        .map(row => ({ PersonId: row.PersonId, SpendingPolicyId: row.SpendingPolicyId })));
    const seats = [...groups(usage, row => row.PersonId).map(([id, rows]) => ({ PersonId: id, SpendingPolicyId: rows[0].SpendingPolicyId })), ...idle];
    const rows = seats.map(seat => {
        const own = usage.filter(row => row.PersonId === seat.PersonId);
        const limit = limits.get(seat.SpendingPolicyId) ?? 0;
        const weekly = groups(own, row => row.MetricDate).map(([week, values]) => ({ week, credits: sum(values, credits) })).filter(week => week.credits > 0);
        const used = round(sum(own.filter(row => row.MetricDate.startsWith(month)), credits));
        const weekLimit = limit * 12 / 52;
        const over = weekly.filter(week => week.credits > weekLimit).length;
        const persistence = weekly.length ? over / weekly.length : 0;
        const peak = Math.max(0, ...weekly.map(week => week.credits));
        const pct = limit ? used / limit : 0;
        const [action, recommended] =
            weekly.length === 0 ? ["Reclaim allowance", 0]
            : over >= 2 && persistence >= 0.5 ? ["Increase allowance", Math.max(limit, roundUp(peak * 52 / 12 * 1.2))]
            : over > 0 ? ["Monitor", limit]
            : pct < 0.25 ? ["Reduce allowance", Math.min(limit, Math.max(1000, roundUp(Math.max(used, peak * 52 / 12) * 1.25)))]
            : ["Hold", limit];
        const person = directory.get(seat.PersonId);
        return {
            UserID: seat.PersonId,
            DisplayName: person?.displayName,
            UserPrincipalName: person?.userPrincipalName,
            SpendingPolicyId: seat.SpendingPolicyId,
            MonthlyCreditLimit: limit,
            MonthlyCreditsUsed: used,
            "Recommended Limit": recommended,
            "Seat Delta": limit - (recommended as number),
            "Seat Action": action as string,
            PctUsed: pct,
            "Weeks Active": weekly.length,
            "Weeks Over Limit": over,
            "Breach Persistence": persistence,
            LastActivityDate: weekly.at(-1)?.week ?? weeks[0],
            UsageCohortRank: 0,
            "UsageCohort Label": "",
        };
    });
    // Cohorts are fixed at refresh over the whole roster: the cut is the m-th smallest value, m the largest with m / N <= k.
    const sorted = rows.map(row => row.MonthlyCreditsUsed).sort((a, b) => a - b);
    const cuts = COHORT_CUTS.map(k => { const m = Math.floor(k * sorted.length); return m >= 1 ? sorted[m - 1] : undefined; });
    for (const row of rows) {
        const cohort = cuts.findIndex(cut => cut !== undefined && row.MonthlyCreditsUsed <= cut);
        row.UsageCohortRank = cohort < 0 ? 6 : cohort + 1;
        row["UsageCohort Label"] = COHORT_LABELS[row.UsageCohortRank - 1];
    }
    return rows;
})();
export const coworkBillingSnapshot: readonly RecordRow[] = billing;

function rightSizingRows(query: string, columns: readonly string[]) {
    const orgs = literals(query, "Org Attribute Source", "Value");
    const attribute = orgAttribute(query);
    const orgByEmail = new Map(source.entra_org.map(row => [row.userPrincipalName.toLowerCase(),
        row[attribute === "country" ? "country" : attribute === "job" ? "jobTitle" : "department"]]));
    const actions = literals(query, "CoworkBilling", "Seat Action");
    const visible = billing.filter(row => (!orgs || orgs.includes(orgByEmail.get(row.UserPrincipalName?.toLowerCase() ?? "") ?? "(Unassigned)"))
        && (!actions || actions.includes(row["Seat Action"])));
    const names = columns.map(nameOf);
    if (names.includes("Person Key")) {
        const people = visible.map(row => ({
            Person: row.DisplayName ?? row.UserPrincipalName ?? "(Unnamed person)", "Sign-in": row.UserPrincipalName, "Person Key": row.UserID,
            "Seat Action": row["Seat Action"], "Usage Cohort": row["UsageCohort Label"], Policy: row.SpendingPolicyId,
            "Current Allowance": row.MonthlyCreditLimit, "Credits Used": row.MonthlyCreditsUsed, "Recommended Allowance": row["Recommended Limit"],
            "Allowance Delta": row["Seat Delta"], Utilization: row.PctUsed, "Weeks Active": row["Weeks Active"],
            "Weeks Over Limit": row["Weeks Over Limit"], "Breach Persistence": row["Breach Persistence"], "Last Activity": row.LastActivityDate,
        })).sort((a, b) => b["Allowance Delta"] - a["Allowance Delta"] || a["Person Key"].localeCompare(b["Person Key"]));
        return project(columns, people.map(row => ({ ...row, Total: people.length })));
    }
    const grouped = groups(visible, row => `${row["Seat Action"]}|${row.UsageCohortRank}`).map(([, rows]) => ({
        "Seat Action": rows[0]["Seat Action"], "Usage Cohort": rows[0]["UsageCohort Label"], "Cohort Rank": rows[0].UsageCohortRank,
        People: rows.length, "Current Allowance": sum(rows, row => row.MonthlyCreditLimit), "Credits Used": round(sum(rows, row => row.MonthlyCreditsUsed)),
        "Recommended Allowance": sum(rows, row => row["Recommended Limit"] as number), "Allowance Delta": sum(rows, row => row["Seat Delta"]),
    })).sort((a, b) => a["Seat Action"].localeCompare(b["Seat Action"]) || a["Cohort Rank"] - b["Cohort Rank"]);
    return project(columns, grouped.map(row => ({ ...row, Total: grouped.length })));
}

export function sampleCostmgmtRows(query: string, columns: readonly string[]): unknown[][] | undefined {
    if (query.includes("'Copilot Cost Service Usage'") && query.includes("'Copilot Cost Funding Usage'") && query.includes("'Copilot Cost Balance'")) {
        return copilotCostRows(columns);
    }
    if (query.includes("'CoworkBilling'[Seat Action]")) {
        if (query.includes("ISBLANK('CoworkBilling'[Seat Action])")) return [];
        return rightSizingRows(query, columns);
    }
    if (!query.includes("'CopilotPaygSpend'")) return undefined;
    const names = columns.map(nameOf);
    const days = azureBilled(query);
    if (names.includes("Subscriptions")) {
        const cost = round(sum(days, day => day.cost));
        return project(columns, [{
            "Studio Cost": cost, "Studio Credits": sum(days, day => day.credits), "Cowork Cost": null, "Cowork Credits": null, "Other Cost": null,
            "Total Cost": cost, Currency: "USD", Currencies: "USD", Subscriptions: days.length ? 2 : 0,
            "First Date": days[0]?.date ?? null, "Last Date": days.at(-1)?.date ?? null, Rows: days.length,
        }]);
    }
    if (names.includes("Usage Date")) {
        return project(columns, days.map(day => ({ "Usage Date": day.date, Product: "Copilot Studio", "Product Sort": 1, Cost: day.cost, Credits: day.credits })));
    }
    return undefined;
}
