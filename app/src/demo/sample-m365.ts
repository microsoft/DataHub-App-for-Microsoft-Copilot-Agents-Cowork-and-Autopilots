import { sampleQueryRows } from "./sample-model";
import {
    dateRange, firstDate, groups, lastDate, nameOf, orgAttribute, project, ratio, samples, selectedActivity, selectedPeople, sum,
    type Person, type RecordRow,
} from "./sample-data";

/** One person's day in the Microsoft 365 usage reports, as the model's 'M365 Activity' table holds it. */
export interface M365Day {
    user: string; date: string; week: string;
    teams: number; email: number; sharePoint: number; oneDrive: number; apps: number; viva: number; workloads: number;
    outlook: number; teamsApp: number; word: number; excel: number; powerPoint: number; oneNote: number;
    windows: number; mac: number; web: number; mobile: number;
    meetings: number; audioSeconds: number; emailSent: number; chats: number; privateChats: number;
    sharePointFiles: number; oneDriveFiles: number;
}

const APPS = ["Outlook", "Teams", "Word", "Excel", "PowerPoint", "OneNote"] as const;
const APP_FIELDS = ["outlook", "teamsApp", "word", "excel", "powerPoint", "oneNote"] as const;
const WORKLOADS = ["Teams", "Email", "SharePoint", "OneDrive", "Office apps", "Viva Engage"] as const;
const WORKLOAD_FIELDS = ["teams", "email", "sharePoint", "oneDrive", "apps", "viva"] as const;
const PLATFORMS = ["Windows", "Mac", "Web", "Mobile"] as const;
const PLATFORM_FIELDS = ["windows", "mac", "web", "mobile"] as const;
/** Share of people who use each app at all, before their persona weights it. */
const APP_TAKE_UP = [0.93, 0.95, 0.72, 0.64, 0.48, 0.22];
/** Word, Excel and PowerPoint weights, as in fabric/Add M365 Usage/seed_sample_data.py. */
const PERSONAS = [[1.6, 0.6, 0.6], [0.6, 1.8, 0.4], [0.7, 0.6, 1.6], [1, 1, 1]];

function hash(text: string) {
    let value = 2166136261;
    for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619) >>> 0;
    return value;
}

/** mulberry32: a small seeded generator, so every build gives the same activity. */
function generator(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function poisson(random: () => number, mean: number) {
    if (mean <= 0) return 0;
    const limit = Math.exp(-mean);
    let count = 0;
    let product = random();
    while (product > limit) { count++; product *= random(); }
    return count;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);
function mondayOf(day: string) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    return iso(date);
}

function build(): M365Day[] {
    const days: string[] = [];
    for (const date = new Date(`${firstDate}T00:00:00Z`); iso(date) <= lastDate; date.setUTCDate(date.getUTCDate() + 1)) days.push(iso(date));
    const copilotDays = new Set(samples.activity.map(row => `${row.user}|${row.date}`));
    const copilotUsers = new Set(samples.activity.map(row => row.user));
    const result: M365Day[] = [];
    for (const person of samples.people) {
        const random = generator(hash(`${person.user}|m365`));
        const level = Math.min(2.2, Math.exp((random() + random() + random() - 1.5) * 0.6))
            * (person.licensed ? 1.1 : 0.92) * (copilotUsers.has(person.user) ? 1.15 : 0.95);
        const persona = PERSONAS[Math.floor(random() * PERSONAS.length)];
        const noApps = random() < 0.04;
        const uses = APP_TAKE_UP.map(share => !noApps && random() < share);
        const mac = random() < 0.16;
        const webShare = random() < 0.55 ? 0.2 + random() * 0.4 : 0;
        const mobileShare = random() < 0.65 ? 0.25 + random() * 0.5 : 0;
        const sharePointShare = 0.35 + random() * 0.45;
        const vivaShare = random() < 0.3 ? 0.1 + random() * 0.25 : 0;
        const joined = random() < 0.06 ? days[14 + Math.floor(random() * 30)] : days[0];
        for (const date of days) {
            const weekend = new Date(`${date}T00:00:00Z`).getUTCDay() % 6 === 0;
            const copilot = copilotDays.has(`${person.user}|${date}`);
            const active = random() < (weekend ? 0.07 : 0.87);
            if (!copilot && (date < joined || !active)) continue;
            const scale = level * (weekend ? 0.35 : 1);
            const teams = Number(random() < 0.94);
            const email = Number(random() < 0.96);
            const sharePoint = Number(random() < sharePointShare);
            const oneDrive = Number(random() < 0.45);
            const viva = Number(random() < vivaShare);
            const weights = [1, 1, persona[0], persona[1], persona[2], 0.5];
            const used = uses.map((app, i) => Number(app && random() < Math.min(0.95, [email ? 0.9 : 0, teams ? 0.92 : 0, 0.42, 0.38, 0.28, 0.25][i] * weights[i])));
            const apps = Number(used.some(Boolean));
            const meetings = teams ? poisson(random, 2.4 * scale) : 0;
            const day: M365Day = {
                user: person.user, date, week: mondayOf(date),
                teams, email, sharePoint, oneDrive, apps, viva, workloads: teams + email + sharePoint + oneDrive + apps + viva,
                outlook: used[0], teamsApp: used[1], word: used[2], excel: used[3], powerPoint: used[4], oneNote: used[5],
                windows: Number(apps === 1 && !mac), mac: Number(apps === 1 && mac),
                web: Number(random() < webShare), mobile: Number(random() < mobileShare),
                meetings, audioSeconds: meetings * (1500 + Math.floor(random() * 1800)) + (teams ? poisson(random, 1.2 * scale) * 420 : 0),
                emailSent: email ? poisson(random, 8 * scale) : 0,
                chats: teams ? poisson(random, 4 * scale) : 0, privateChats: teams ? poisson(random, 11 * scale) : 0,
                sharePointFiles: sharePoint ? 1 + poisson(random, 5 * scale) : 0, oneDriveFiles: oneDrive ? 1 + poisson(random, 3 * scale) : 0,
            };
            if (day.workloads > 0) result.push(day);
        }
    }
    return result;
}

/** Synthetic Microsoft 365 app activity for the sample people, one row per person per active day. */
export const m365Activity = build();

const people = (rows: readonly M365Day[]) => new Set(rows.map(row => row.user));
const total = (rows: readonly M365Day[], pick: (row: M365Day) => number) => sum(rows, pick);

/** The filter bar's people and dates; `allPeople` drops the org filter, as `REMOVEFILTERS('Chat + Agent Org Data')` does. */
function selected(query: string, allPeople = false) {
    const range = dateRange(query);
    const users = allPeople ? undefined : new Set(selectedPeople(query).map(person => person.user));
    return m365Activity.filter(row => (!users || users.has(row.user)) && (!range || row.date >= range.from && row.date <= range.to));
}

/** Weeks of data in the selection: the days loaded over seven. */
const weeksLoaded = (query: string) => new Set(selected(query, true).map(row => row.date)).size / 7;

const METRICS: [string, (row: M365Day) => number][] = [
    ["Active days", () => 1],
    ["Meetings", row => row.meetings],
    ["Call and meeting hours", row => row.audioSeconds / 3600],
    ["Emails sent", row => row.emailSent],
    ["Chat messages", row => row.chats + row.privateChats],
    ["Files viewed or edited", row => row.sharePointFiles + row.oneDriveFiles],
];

/** The Work patterns page's queries, and Microsoft 365 breadth for license candidates, over {@link m365Activity}. */
export function sampleM365Rows(query: string, columns: readonly string[]): unknown[][] | undefined {
    if (!query.includes("'M365 Activity'")) return undefined;
    const names = columns.map(nameOf);
    const has = (...keys: string[]) => keys.every(key => names.includes(key));
    const output = (...records: RecordRow[]) => project(columns, records);

    if (has("Priority Score", "User")) return licenseCandidates(query, columns);

    const rows = selected(query);
    const active = people(rows);
    const weeks = weeksLoaded(query);
    const dates = (values: readonly M365Day[]) => values.map(row => row.date).sort();

    if (names.length === 1 && has("Last Date")) return output({ "Last Date": dates(m365Activity).at(-1) ?? null });
    if (names.length === 1 && has("Rows")) return output({ Rows: m365Activity.length });
    if (has("Rows", "Concealed Share")) {
        const all = dates(m365Activity);
        return output({ Rows: m365Activity.length, People: people(m365Activity).size, "First Date": all[0] ?? null,
            "Last Date": all.at(-1) ?? null, "Concealed Share": 0 });
    }
    if (has("People Active", "Workloads Per Active Day")) {
        const loaded = dates(selected(query, true));
        const personWeeks = active.size * weeks;
        return output({
            "People Active": active.size, "Days Loaded": new Set(loaded).size, "First Date": loaded[0] ?? null, "Last Date": loaded.at(-1) ?? null,
            "Active Days Per Week": ratio(rows.length, personWeeks),
            "Workloads Per Active Day": ratio(total(rows, row => row.workloads), rows.length),
            "Meetings Per Week": ratio(total(rows, row => row.meetings), personWeeks),
            "Call Hours Per Week": ratio(total(rows, row => row.audioSeconds) / 3600, personWeeks),
            "Emails Sent Per Week": ratio(total(rows, row => row.emailSent), personWeeks),
            "Chats Per Week": ratio(total(rows, row => row.chats + row.privateChats), personWeeks),
        });
    }
    if (has("Week Start", "Workload", "Share")) {
        const daysInWeek = new Map(groups(selected(query, true), row => row.week).map(([week, values]) => [week, new Set(values.map(row => row.date)).size]));
        return output(...groups(rows, row => row.week).filter(([week]) => daysInWeek.get(week) === 7).sort(([a], [b]) => a.localeCompare(b))
            .flatMap(([week, values]) => WORKLOADS.map((Workload, i) => ({
                "Week Start": week, Workload, People: people(values.filter(row => row[WORKLOAD_FIELDS[i]])).size,
                Share: ratio(people(values.filter(row => row[WORKLOAD_FIELDS[i]])).size, people(values).size),
            })).filter(row => row.People > 0).sort((a, b) => a.Workload.localeCompare(b.Workload))));
    }
    const reach = (labels: readonly string[], fields: readonly (keyof M365Day)[], perWeek: boolean) => output(...labels.map((label, i) => {
        const using = rows.filter(row => row[fields[i]]);
        const count = people(using).size;
        return { Workload: label, App: label, Platform: label, People: count, Reach: ratio(count, active.size),
            ...perWeek ? { "Days Per Week": ratio(using.length, count * weeks) } : {} };
    }).filter(row => row.People > 0).sort((a, b) => b.Reach - a.Reach || a.Workload.localeCompare(b.Workload)));
    if (has("Workload", "Reach")) return reach(WORKLOADS, WORKLOAD_FIELDS, true);
    if (has("Platform", "Reach")) return reach(PLATFORMS, PLATFORM_FIELDS, true);
    if (has("App", "Reach")) return reach(APPS, APP_FIELDS, false);
    if (has("Apps Used", "Apps")) {
        const depth = groups(rows, row => row.user).map(([, values]) => APP_FIELDS.filter(field => values.some(row => row[field])).length);
        const labels = ["No app use reported", "1 app", "2 apps", "3 apps", "4 apps", "5 apps", "All 6 apps"];
        if (!depth.length) return [];
        return output(...labels.map((label, apps) => {
            const count = depth.filter(value => value === apps).length;
            return { "Apps Used": label, Apps: apps, People: count, Share: ratio(count, depth.length) };
        }));
    }

    const copilot = new Set(selectedActivity(query).map(row => row.user));
    if (has("M365 People", "Copilot People")) {
        const using = [...active].filter(user => copilot.has(user)).length;
        const licensed = samples.people.filter(person => person.licensed && active.has(person.user)).map(person => person.user);
        const idle = licensed.filter(user => !copilot.has(user)).length;
        return output({ "M365 People": active.size, "Copilot People": using, "Copilot Reach": ratio(using, active.size),
            "Not Using": active.size - using, "Licensed People": licensed.length, "Licensed Not Using": idle,
            "Licensed Idle Share": ratio(idle, licensed.length) });
    }
    if (has("Metric", "Index")) {
        const using = rows.filter(row => copilot.has(row.user));
        const rest = rows.filter(row => !copilot.has(row.user));
        const usingWeeks = people(using).size * weeks;
        const restWeeks = people(rest).size * weeks;
        return output(...METRICS.map(([Metric, pick]) => {
            const users = ratio(total(using, pick), usingWeeks);
            const others = ratio(total(rest, pick), restWeeks);
            return { Metric, "Copilot Users": users, Others: others, Index: ratio(users, others) };
        }).filter(row => row["Copilot Users"] > 0 && row.Others > 0).sort((a, b) => b.Index - a.Index || a.Metric.localeCompare(b.Metric)));
    }
    if (has("Pooled Groups", "People Active")) {
        const attribute = orgAttribute(query);
        const byUser = new Map(samples.people.map(person => [person.user, person]));
        const groupOf = (row: M365Day) => (byUser.get(row.user) as Person)[attribute];
        const orgs = groups(rows.filter(row => groupOf(row)), groupOf);
        const small = orgs.filter(([, values]) => people(values).size < 5);
        const measured = [
            ...orgs.filter(([, values]) => people(values).size >= 5).map(([org, values]) => ({ org, pooled: 0, values })),
            ...small.length ? [{ org: "Smaller groups", pooled: small.length, values: small.flatMap(([, values]) => values) }] : [],
        ].map(({ org, pooled, values }) => {
            const count = people(values).size;
            const users = [...people(values)].filter(user => copilot.has(user)).length;
            return { Organization: org, "Pooled Groups": pooled, "People Active": count, "Copilot Users": users,
                "Copilot Reach": ratio(users, count), "Active Days Per Week": ratio(values.length, count * weeks),
                "Meetings Per Week": ratio(total(values, row => row.meetings), count * weeks),
                "Emails Sent Per Week": ratio(total(values, row => row.emailSent), count * weeks) };
        });
        return output(...measured.sort((a, b) => a["Pooled Groups"] - b["Pooled Groups"]
            || b["People Active"] - a["People Active"] || a.Organization.localeCompare(b.Organization)));
    }
    return undefined;
}

/** The Copilot-only candidate ranking, with each person's Microsoft 365 workloads per active day. */
function licenseCandidates(query: string, columns: readonly string[]) {
    const ranked = sampleQueryRows(query, columns);
    const user = columns.findIndex(column => nameOf(column) === "User");
    const breadth = columns.findIndex(column => nameOf(column) === "Workloads Per Day");
    if (!ranked || user < 0 || breadth < 0) return ranked;
    const rows = selected(query);
    const byUser = new Map(groups(rows, row => row.user).map(([key, values]) => [key, ratio(total(values, row => row.workloads), values.length)]));
    return ranked.map(row => row.map((value, i) => i === breadth ? byUser.get(String(row[user])) ?? null : value));
}
