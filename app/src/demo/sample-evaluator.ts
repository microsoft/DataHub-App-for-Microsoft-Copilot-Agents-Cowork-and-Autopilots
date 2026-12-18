import { dateRange, groups, literals, nameOf, peopleById, project, ratio, samples, sum, type Person, type RecordRow } from "./sample-data";

/** One Copilot Studio conversation from samples/agent-evaluator, as the Agent Evaluator model reads it. */
interface Conversation {
    date: string; agent: string; environment: string; user: string; person: Person | undefined; theme: string; topic: string;
    outcome: string; implied: boolean; turns: number; botMessages: number; latency: number; slow: number;
    searched: boolean; answered: boolean; sources: string[]; citations: number; archetype: string;
    errors: number; errorCode: string; errorSource: string; verdict: string; comment: string;
}

const OUTCOME_LABELS: Record<string, [string, number]> = {
    Resolved: ["Resolved", 1], "Escalated - Intended": ["Escalated by design", 2],
    "Escalated - Unintended": ["Escalated after an error", 3], Abandoned: ["Abandoned", 4],
};
const EVALUATOR_QUERY = /'(?:Agent Performance|Agent Sessions|Agent Turns|Agent Errors|Knowledge Citations|Evaluator Status)'|"Kind",\s*"Group by"|\[(?:Total Conversations|Distinct Topics)\]/;
const MINUTES_LOST_PER_FAILURE = 15;
const LOOKBACK_DAYS = 90;
const PERSON_FIELDS: Record<string, keyof Person> = { Organization: "org", country: "country", JobTitle: "job", PersonId_Normalized: "user" };

let parsed: Conversation[] | undefined;
function conversations(): Conversation[] {
    parsed ??= (samples.evaluator ?? []).map(row => ({
        date: row.transcript_date, agent: row.agent_name, environment: row.source_environment, user: row.user_upn,
        person: peopleById.get(row.user_upn), theme: row.topic_theme, topic: row.topic, outcome: row.session_outcome,
        implied: row.implied_success === "1", turns: Number(row.turn_count), botMessages: Number(row.bot_msg_count),
        latency: Number(row.avg_latency_ms), slow: Number(row.slow_reply_count), searched: row.knowledge_searched === "1",
        answered: row.knowledge_answered === "1", sources: row.knowledge_sources ? row.knowledge_sources.split(";") : [],
        citations: Number(row.citation_count), archetype: row.conversation_archetype, errors: Number(row.error_count),
        errorCode: row.error_code, errorSource: row.error_source, verdict: row.feedback_verdict, comment: row.feedback_comment,
    }));
    return parsed;
}

/** Offline answers for the Agent Evaluator model's queries, from the synthetic Copilot Studio conversations. */
export function sampleEvaluatorRows(query: string, columns: readonly string[]): unknown[][] | undefined {
    if (!EVALUATOR_QUERY.test(query)) return undefined;
    const names = columns.map(nameOf);
    const has = (...wanted: string[]) => wanted.every(name => names.includes(name));
    const output = (...records: RecordRow[]) => project(columns, records);
    const all = conversations();
    const dates = all.map(row => row.date).sort();

    if (has("Environment", "Lookback Days", "Transcripts")) return output(...groups(all, row => row.environment)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([Environment, rows]) => ({ Environment, "Lookback Days": LOOKBACK_DAYS, Transcripts: rows.length, Status: "ok" })));
    if (has("Last Date") && names.length === 1) return output({ "Last Date": dates.at(-1) ?? null });
    if (/"Kind",\s*"Group by"/.test(query)) return output(...options(query, all, dates));

    const rows = filtered(query, all);
    if (has("Conversations", "Resolution Rate", "Verdict Performance")) return output({ ...measures(rows), ...performanceReads(rows) });
    if (has("Group", "Conversations", "Resolution Rate")) {
        const value = groupValue(query, /SUMMARIZECOLUMNS\(\s*('[^']+'\[[^\]]+\])/.exec(query)?.[1] ?? "",
            literals(query, "Org Attribute Source", "Attribute")?.[0]);
        return output(...groups(rows, value).map(([Group, values]) => ({ Group: Group || null, ...measures(values) }))
            .sort((a, b) => b.Conversations - a.Conversations || String(a.Group).localeCompare(String(b.Group))));
    }
    if (has("Week Start", "Outcome", "Conversations")) return output(...groups(rows, row => `${monday(row.date)}|${row.outcome}`)
        .map(([key, values]) => ({ "Week Start": key.split("|")[0], ...outcome(values[0].outcome), Conversations: values.length }))
        .sort((a, b) => a["Week Start"].localeCompare(b["Week Start"]) || a["Outcome Order"] - b["Outcome Order"]));
    if (has("Theme", "Outcome", "Conversations")) return output(...groups(rows, row => `${row.theme}|${row.outcome}`)
        .map(([, values]) => ({ Theme: values[0].theme, ...outcome(values[0].outcome), Conversations: values.length }))
        .sort((a, b) => a.Theme.localeCompare(b.Theme) || a["Outcome Order"] - b["Outcome Order"]));
    if (has("Error Code", "Source", "Errors")) return output(...groups(rows.filter(row => row.errors > 0), row => `${row.errorCode}|${row.errorSource}`)
        .map(([, values]) => ({ "Error Code": values[0].errorCode, Source: values[0].errorSource, Errors: sum(values, row => row.errors) }))
        .sort((a, b) => b.Errors - a.Errors || a["Error Code"].localeCompare(b["Error Code"])).slice(0, 10));
    if (has("Topics", "Grounded Rate", "Friction Read")) return output({ ...conversationMeasures(rows), ...conversationReads(rows) });
    if (has("Is Grand Total", "Is Group Total", "Failing")) return output(...topicHealth(rows));
    if (has("Source", "Citations")) return output(...citedSources(rows).slice(0, 10));
    if (has("Archetype", "Conversations")) return output(...groups(rows, row => row.archetype)
        .map(([Archetype, values]) => ({ Archetype, Conversations: values.length })).sort((a, b) => b.Conversations - a.Conversations));
    if (has("Comment", "Verdict", "Times")) return output(...groups(rows.filter(row => row.comment), row => `${row.comment}|${row.verdict}`)
        .map(([, values]) => ({ Comment: values[0].comment, Verdict: values[0].verdict, Times: values.length }))
        .sort((a, b) => b.Times - a.Times || a.Comment.localeCompare(b.Comment)).slice(0, 25));
    return undefined;
}

/** The page's own slicers and the filter bar's date and org membership, as the model applies them. */
function filtered(query: string, rows: readonly Conversation[]): Conversation[] {
    const range = dateRange(query);
    const agents = literals(query, "Agent Performance", "BotFriendlyName");
    const departments = literals(query, "Chat + Agent Org Data", "Organization");
    const membership = /'Org Attribute Source'\[Attribute\]\s*=\s*"((?:[^"]|"")*)"\s*,\s*'Org Attribute Source'\[Value\]\s+IN\s*\{([^}]*)\}/i.exec(query);
    const field = membership ? PERSON_FIELDS[membership[1]] : undefined;
    const members = membership ? [...membership[2].matchAll(/"((?:[^"]|"")*)"/g)].map(value => value[1].replace(/""/g, '"')) : undefined;
    return rows.filter(row => (!range || row.date >= range.from && row.date <= range.to)
        && (!agents || agents.includes(row.agent))
        && (!departments || departments.includes(row.person?.org ?? ""))
        && (!members || members.includes(field && row.person ? String(row.person[field]) : "")));
}

function groupValue(query: string, column: string, attribute: string | undefined): (row: Conversation) => string {
    if (column === "'Agent Performance'[BotFriendlyName]") return row => row.agent;
    if (column === "'Agent Performance'[Topic Theme]") return row => row.theme;
    if (column === "'Agent Performance'[Topic (resolved)]") return row => row.topic;
    if (column === "'Chat + Agent Org Data'[Organization]") return row => row.person?.org ?? "";
    const field = attribute === undefined ? undefined : PERSON_FIELDS[attribute];
    return row => field && row.person ? String(row.person[field]) : "";
}

function options(query: string, all: readonly Conversation[], dates: readonly string[]): RecordRow[] {
    const records: RecordRow[] = [];
    if (query.includes('"First date"')) {
        records.push({ Kind: "First date", Value: dates[0] ?? null, Sort: 0 }, { Kind: "Last date", Value: dates.at(-1) ?? null, Sort: 0 });
        for (const [Value, rows] of groups(all, row => row.person?.org ?? "")) if (Value) records.push({ Kind: "Department", Value, Sort: rows.length });
        for (const [Value, rows] of groups(all, row => row.agent)) records.push({ Kind: "Agent", Value, Sort: rows.length });
    }
    const starts = [...query.matchAll(/ROW\(\s*"Kind",\s*"Group by"/g)].map(match => match.index);
    starts.forEach((start, index) => {
        const chunk = query.slice(start, starts[index + 1]);
        const id = /"Value",\s*"((?:[^"]|"")*)"/.exec(chunk)?.[1];
        const column = /SUMMARIZECOLUMNS\(\s*('[^']+'\[[^\]]+\])/.exec(chunk)?.[1];
        if (!id || !column) return;
        const attribute = /TREATAS\(\s*\{\s*"((?:[^"]|"")*)"\s*\}\s*,\s*'Org Attribute Source'\[Attribute\]/.exec(chunk)?.[1];
        const value = groupValue(query, column, attribute);
        records.push({ Kind: "Group by", Value: id, Sort: Math.min(2, new Set(all.map(value).filter(text => text.trim())).size) });
    });
    return records.sort((a, b) => String(a.Kind).localeCompare(String(b.Kind)) || Number(b.Sort) - Number(a.Sort)
        || String(a.Value).localeCompare(String(b.Value)));
}

function outcome(name: string) {
    const [Outcome, order] = OUTCOME_LABELS[name] ?? [name, 5];
    return { Outcome, "Outcome Order": order };
}

function monday(iso: string) {
    const day = new Date(`${iso}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
    return day.toISOString().slice(0, 10);
}

function median(values: readonly number[]) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const count = (rows: readonly Conversation[], test: (row: Conversation) => boolean) => rows.filter(test).length;
const failing = (row: Conversation) => row.outcome === "Escalated - Unintended" || (row.outcome === "Abandoned" && !row.implied);
const gap = (row: Conversation) => row.searched && !row.answered;
const rate = (value: number, denominator: number) => denominator > 0 ? value / denominator : null;
const percent = (value: number | null) => value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;

/** The headline measures, named as both the summary and by-group queries return them. */
function measures(rows: readonly Conversation[]) {
    const conversations = rows.length;
    const people = new Set(rows.map(row => row.user)).size;
    const intended = count(rows, row => row.outcome === "Escalated - Intended");
    const unintended = count(rows, row => row.outcome === "Escalated - Unintended");
    const up = count(rows, row => row.verdict === "Positive");
    const down = count(rows, row => row.verdict === "Negative");
    const latency = median(rows.map(row => row.latency));
    return {
        Conversations: conversations, People: people, "Conversations Per Person": rate(conversations, people),
        "Resolution Rate": rate(count(rows, row => row.outcome === "Resolved"), conversations),
        "Implied Success": rate(count(rows, row => row.implied), conversations),
        "True Failure Rate": rate(count(rows, failing), conversations), "Failing Conversations": count(rows, failing),
        "Hours Lost": count(rows, failing) * MINUTES_LOST_PER_FAILURE / 60,
        "Unintended Escalation Rate": rate(unintended, conversations), "Intended Share": rate(intended, intended + unintended),
        "Abandonment Rate": rate(count(rows, row => row.outcome === "Abandoned"), conversations),
        CSAT: rate(up, up + down), "Thumbs Up": up, "Thumbs Down": down,
        "Error Rate": rate(count(rows, row => row.errors > 0), conversations),
        "Median Response": latency === null ? null : latency / 1000,
        "Slow Replies": rate(sum(rows, row => row.slow), sum(rows, row => row.botMessages)),
    };
}

/** A 0-100 score: failures weigh most, then knowledge gaps, then long conversations. */
function friction(rows: readonly Conversation[]) {
    if (rows.length === 0) return null;
    const turns = sum(rows, row => row.turns) / rows.length;
    return Math.round(100 * (0.6 * ratio(count(rows, failing), rows.length) + 0.4 * ratio(count(rows, gap), rows.length)
        + 0.35 * Math.min(1, turns / 10)));
}

function turnsToResolve(rows: readonly Conversation[]) {
    const resolved = rows.filter(row => row.outcome === "Resolved");
    return resolved.length ? sum(resolved, row => row.turns) / resolved.length : null;
}

function conversationMeasures(rows: readonly Conversation[]) {
    const searched = count(rows, row => row.searched);
    return {
        Topics: new Set(rows.map(row => row.topic)).size,
        "Grounded Rate": rate(count(rows, row => row.answered), rows.length),
        "Answered From Knowledge": count(rows, row => row.answered),
        Citations: sum(rows, row => row.citations),
        "Knowledge Gap Rate": rate(count(rows, gap), searched),
        "Knowledge Gap Conversations": count(rows, gap),
        "Turns Per Conversation": rate(sum(rows, row => row.turns), rows.length),
        "Single Turn Rate": rate(count(rows, row => row.turns === 1), rows.length),
        "Turns To Resolve": turnsToResolve(rows),
        Friction: friction(rows),
    };
}

function topicHealth(rows: readonly Conversation[]): RecordRow[] {
    const summarize = (values: readonly Conversation[]) => ({
        Conversations: values.length, Resolved: rate(count(values, row => row.outcome === "Resolved"), values.length),
        Failing: count(values, failing), Friction: friction(values), "Knowledge Gaps": count(values, gap),
        "Turns To Resolve": turnsToResolve(values), CSAT: measures(values).CSAT,
    });
    const byFailing = (a: RecordRow, b: RecordRow) => Number(b.Failing) - Number(a.Failing) || Number(b.Conversations) - Number(a.Conversations);
    const themes = groups(rows, row => row.theme).map(([theme, values]) => ({
        ...summarize(values), "Topic Theme": theme, "Topic (resolved)": null, "Is Grand Total": false, "Is Group Total": true,
    }));
    const topics = groups(rows, row => `${row.theme}|${row.topic}`).map(([, values]) => ({
        ...summarize(values), "Topic Theme": values[0].theme, "Topic (resolved)": values[0].topic, "Is Grand Total": false, "Is Group Total": false,
    }));
    const total = rows.length ? [{ ...summarize(rows), "Topic Theme": null, "Topic (resolved)": null, "Is Grand Total": true, "Is Group Total": true }] : [];
    return [...total, ...themes.sort(byFailing), ...topics.sort(byFailing)];
}

function citedSources(rows: readonly Conversation[]) {
    const citations = new Map<string, number>();
    for (const row of rows) row.sources.forEach((source, index) =>
        citations.set(source, (citations.get(source) ?? 0) + (index === 0 ? row.citations - row.sources.length + 1 : 1)));
    return [...citations].map(([Source, Citations]) => ({ Source, Citations }))
        .sort((a, b) => b.Citations - a.Citations || a.Source.localeCompare(b.Source));
}

function longDate(iso: string) {
    return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** The group with the lowest share of `test` among groups of at least `least` conversations. */
function weakest(rows: readonly Conversation[], key: (row: Conversation) => string, test: (row: Conversation) => boolean, least = 15) {
    const ranked = groups(rows, key).filter(([, values]) => values.length >= Math.min(least, rows.length))
        .map(([name, values]) => ({ name, values, share: ratio(count(values, test), values.length) }))
        .sort((a, b) => a.share - b.share || b.values.length - a.values.length);
    return { worst: ranked[0], best: ranked.at(-1) };
}

function most(rows: readonly Conversation[], key: (row: Conversation) => string, test: (row: Conversation) => boolean) {
    return groups(rows.filter(test), key).sort(([, a], [, b]) => b.length - a.length)[0];
}

/** The model's At a Glance verdicts, focus list and reads, written as its measures write them. */
function performanceReads(rows: readonly Conversation[]): RecordRow {
    if (rows.length === 0) return {};
    const figures = measures(rows);
    const resolution = figures["Resolution Rate"] ?? 0;
    const csat = figures.CSAT;
    const perPerson = figures["Conversations Per Person"] ?? 0;
    const dates = rows.map(row => row.date).sort();
    const days = Math.round((Date.parse(dates.at(-1)!) - Date.parse(dates[0])) / 86_400_000) + 1;
    const resolved = (row: Conversation) => row.outcome === "Resolved";
    const { worst } = weakest(rows, row => row.agent, resolved, 20);
    const worstTopic = worst && most(worst.values, row => row.topic, failing)?.[0];
    const knowledge = most(rows, row => row.topic, gap);
    const giveUp = most(rows, row => row.topic, row => row.outcome === "Abandoned");
    const intended = count(rows, row => row.outcome === "Escalated - Intended");
    const unintended = count(rows, row => row.outcome === "Escalated - Unintended");
    const errors = rows.filter(row => row.errors > 0);
    const topError = groups(errors, row => row.errorCode).map(([code, values]) => [code, sum(values, row => row.errors)] as const)
        .sort((a, b) => b[1] - a[1])[0];
    const systemShare = ratio(sum(errors.filter(row => row.errorSource === "System fault"), row => row.errors), sum(errors, row => row.errors));
    const slowest = groups(rows, row => row.agent).map(([name, values]) => ({ name, latency: median(values.map(row => row.latency)) ?? 0 }))
        .sort((a, b) => b.latency - a.latency)[0];
    return {
        "Reporting Window": `${longDate(dates[0])} – ${longDate(dates.at(-1)!)} · ${days} days`,
        "Verdict Performance": `${percent(resolution)} resolved · ${resolution >= 0.75 ? "🟢 On target" : resolution >= 0.6 ? "🟡 Below target" : "🔴 Well below target"}`,
        "Verdict Quality": csat === null ? "No ratings yet" : `${percent(csat)} satisfied · ${csat >= 0.8 ? "🟢 Healthy" : csat >= 0.6 ? "🟡 Mixed" : "🔴 Poor"}`,
        "Verdict Adoption": `${figures.People} people · ${perPerson.toFixed(1)} conversations each · ${perPerson >= 10 ? "🟢 Regular use" : perPerson >= 4 ? "🟡 Occasional use" : "🔴 Light use"}`,
        "Focus Agent": worst ? `🎯 ${worst.name}: ${percent(worst.share)} resolved across ${worst.values.length} conversations, ${Math.round((resolution - worst.share) * 100)} points under the average.${worstTopic ? ` Most failures come from ${worstTopic}.` : ""}` : null,
        "Focus Knowledge": knowledge ? `📚 ${knowledge[0]}: ${knowledge[1].length} conversations searched knowledge and found nothing. Add or refresh the source behind it.` : null,
        "Focus Give Up": giveUp ? `🚪 ${giveUp[0]}: ${giveUp[1].length} conversations abandoned, ${percent(ratio(giveUp[1].length, count(rows, row => row.topic === giveUp[0])))} of the topic.` : null,
        "Escalation Verdict": intended + unintended === 0 ? "No hand-offs to a person in this window." : `${percent(ratio(intended, intended + unintended))} of hand-offs to a person were by design (${intended}); ${unintended} came after an error.`,
        "Error Story": errors.length === 0 ? "No conversation hit an error." : `${percent(ratio(errors.length, rows.length))} of conversations hit an error. ${topError[0]} is the commonest (${topError[1]} errors); ${percent(systemShare)} of errors were system faults the team can fix.`,
        "Response Read": `Median reply ${((figures["Median Response"] ?? 0)).toFixed(1)}s; ${percent(figures["Slow Replies"])} of replies took over 10 seconds. Slowest: ${slowest.name} at ${(slowest.latency / 1000).toFixed(1)}s.`,
    };
}

function conversationReads(rows: readonly Conversation[]): RecordRow {
    if (rows.length === 0) return {};
    const figures = conversationMeasures(rows);
    const score = figures.Friction ?? 0;
    const resolved = (row: Conversation) => row.outcome === "Resolved";
    const themes = weakest(rows, row => row.theme, resolved);
    const topics = weakest(rows, row => row.topic, resolved);
    const themeSizes = groups(rows, row => row.theme).map(([, values]) => values.length).sort((a, b) => b - a);
    const topFix = most(rows, row => `${row.topic}|${row.theme}`, failing);
    const fixRows = topFix ? rows.filter(row => `${row.topic}|${row.theme}` === topFix[0]) : [];
    const backlog = groups(rows, row => row.topic).filter(([, values]) => ratio(count(values, resolved), values.length) < 0.6);
    const gapTopic = most(rows, row => row.topic, gap);
    const sources = citedSources(rows);
    const complaint = most(rows, row => row.comment, row => row.verdict === "Negative" && Boolean(row.comment));
    const ratedAgents = groups(rows.filter(row => row.verdict), row => row.agent).filter(([, values]) => values.length >= 10)
        .map(([name, values]) => ({ name, csat: ratio(count(values, row => row.verdict === "Positive"), values.length) }))
        .sort((a, b) => b.csat - a.csat);
    const up = count(rows, row => row.verdict === "Positive");
    const down = count(rows, row => row.verdict === "Negative");
    return {
        "Friction Read": `${score} / 100 · ${score < 30 ? "🟢 Low friction" : score < 45 ? "🟡 Some friction" : "🔴 High friction"}`,
        "Theme Verdict": themes.best && themes.worst && themes.best !== themes.worst
            ? `${themes.best.name} resolves best (${percent(themes.best.share)}); ${themes.worst.name} needs the most work (${percent(themes.worst.share)}).` : null,
        "Theme Coverage": `${themeSizes.length} themes and ${figures.Topics} topics; the top three themes hold ${percent(ratio(sum(themeSizes.slice(0, 3), size => size), rows.length))} of conversations.`,
        "Top Fix": topFix ? `🔧 ${topFix[0].split("|")[0]} in ${topFix[0].split("|")[1]}: ${topFix[1].length} failing conversations and ${percent(ratio(count(fixRows, resolved), fixRows.length))} resolved. Fixing it would win back about ${Math.round(topFix[1].length * MINUTES_LOST_PER_FAILURE / 60)} hours.` : null,
        "Backlog Summary": backlog.length ? `${backlog.length} topics resolve under 60%, with ${sum(backlog, ([, values]) => count(values, failing))} failing conversations between them.` : "Every topic resolves at least 60% of the time.",
        "Topic Insight": topics.best && topics.worst && topics.best !== topics.worst
            ? `${topics.best.name} resolves ${percent(topics.best.share)} of the time in ${(turnsToResolve(topics.best.values) ?? 0).toFixed(1)} turns; ${topics.worst.name} only ${percent(topics.worst.share)}.` : null,
        "Knowledge Story": `${percent(figures["Grounded Rate"])} of conversations were answered from your content, with ${figures.Citations} citations.${sources[0] ? ` ${sources[0].Source} is cited most.` : ""}`,
        "Knowledge Gap Read": gapTopic ? `${percent(figures["Knowledge Gap Rate"])} of knowledge searches found nothing (${figures["Knowledge Gap Conversations"]} conversations), most often in ${gapTopic[0]}.` : "Every knowledge search found an answer.",
        "Depth Read": `${(figures["Turns Per Conversation"] ?? 0).toFixed(1)} turns per conversation; ${percent(figures["Single Turn Rate"])} were answered in one turn, and resolved ones took ${(figures["Turns To Resolve"] ?? 0).toFixed(1)}.`,
        "Feedback Insight": up + down === 0 ? null : `${up} 👍 / ${down} 👎.${complaint ? ` The commonest complaint: "${complaint[0]}".` : ""}`,
        "CSAT Story": up + down === 0 ? null : `${percent(ratio(up, up + down))} of ratings were positive.${ratedAgents.length > 1 ? ` ${ratedAgents[0].name} rates highest (${percent(ratedAgents[0].csat)}); ${ratedAgents.at(-1)!.name} lowest (${percent(ratedAgents.at(-1)!.csat)}).` : ""}`,
    };
}
