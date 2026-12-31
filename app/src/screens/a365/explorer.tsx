// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import { Fragment, useState } from "react";
import { Download, X } from "lucide-react";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { QueryError, QueryLoading } from "@/components/query-states";
import { SegmentedControl } from "@/components/segmented-control";
import { useTableQuery, type TableResult } from "@/hooks/use-table-query";
import { downloadTableCsv } from "@/lib/table-csv";
import { analyses, breakdownGroups, exploreQuery, PERSON_LIMIT, type Analysis, type Dimension } from "@/queries/a365";
import { cell } from "./dashboard-format";
import { Comparison } from "./dashboard-visuals";

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const FIRST_ROWS = 10, MORE_ROWS = 25;
export function orderRows(table: DataTable, sort: number, desc: boolean, search: string) {
    const term = search.trim().toLowerCase();
    return table.rows.filter(row => !term || cell(row[0], table.columns[0]).toLowerCase().includes(term)).sort((a, b) => {
        const x = a[sort], y = b[sort];
        if (x == null || y == null) return Number(x == null) - Number(y == null);
        const comparison = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
        return (desc ? -1 : 1) * comparison;
    });
}

interface TableProps {
    result: TableResult;
    title: string;
    onGroup?: (org: string) => void;
    /** Filters to the group and lists its people. */
    onPeople?: (org: string) => void;
    initialSort?: number;
    empty?: string;
}

const EMPTY = "No publishable rows. Check the source, reporting dates or group size in Data health.";

export function DisplayTable({ result, title, onGroup, onPeople, initialSort = 0, empty = EMPTY }: TableProps) {
    const [sort, setSort] = useState(initialSort);
    const [desc, setDesc] = useState(initialSort > 0);
    const [search, setSearch] = useState("");
    const [shown, setShown] = useState(FIRST_ROWS);
    const [selected, setSelected] = useState<number>();
    const { error, refetch, table } = result;
    if (error) return <QueryError message={error} onRetry={refetch} />;
    if (!table) return <QueryLoading />;
    if (!table.rows.length) return <p role="status">{empty}</p>;
    const rows = orderRows(table, sort, desc, search);
    const more = Math.min(MORE_ROWS, rows.length - shown);
    // Words read from the left; figures and dates line up on the right.
    const textual = table.columns.map((column, j) => {
        const sample = j > 0 && table.rows.find(row => row[j] != null && row[j] !== "")?.[j];
        return typeof sample === "string" && cell(sample, column) === sample ? "" : undefined;
    });
    function reset() { setShown(FIRST_ROWS); setSelected(undefined); }
    return <>
        <div className="dh-line dh-search">
            <input type="search" aria-label="Search rows" placeholder={`Find ${table.columns[0].displayName?.toLowerCase() ?? "a row"}`}
                value={search} onChange={e => { setSearch(e.target.value); reset(); }} />
            <small aria-live="polite">{rows.length ? `Showing ${Math.min(shown, rows.length)} of ${rows.length}` : "No matching rows"}</small>
            <button disabled={!rows.length} onClick={() => downloadTableCsv({ ...table, rows }, title)}>
                <Download size={15} aria-hidden /> Export CSV
            </button>
        </div>
        <div className="dh-scroll"><table aria-label={title}>
            <thead><tr>{table.columns.map(({ name, displayName }, index) =>
                <th key={name} data-text={textual[index]} aria-sort={sort !== index ? undefined : desc ? "descending" : "ascending"}>
                    <button onClick={() => { setSort(index); setDesc(sort === index ? !desc : index !== 0); reset(); }}>
                        {displayName ?? name}{sort === index && (desc ? " ↓" : " ↑")}
                    </button>
                </th>)}</tr></thead>
            <tbody>{rows.slice(0, shown).map((row, i) => {
                const expanded = selected === i;
                const group = row[0];
                return <Fragment key={i}>
                    <tr className={expanded ? "dh-selected" : undefined}>
                        {table.columns.map((column, j) => j === 0 ? <th key={column.name} scope="row">
                            <button aria-expanded={expanded} title={cell(group, column)} onClick={() => setSelected(expanded ? undefined : i)}>
                                {cell(group, column)}
                            </button>
                        </th> : <td key={column.name} data-text={textual[j]}>{cell(row[j], column)}</td>)}
                    </tr>
                    {expanded && <tr><td colSpan={table.columns.length}>
                        <div className="dh-detail" role="region" aria-label="Row detail">
                            <div className="dh-line"><h2>{cell(group, table.columns[0])}</h2>
                                {onGroup && typeof group === "string" && group &&
                                    <button onClick={() => onGroup(group)}>Filter dashboard to this group</button>}
                                {onPeople && typeof group === "string" && group &&
                                    <button onClick={() => onPeople(group)}>See people in this group</button>}
                                <button aria-label="Close detail" onClick={() => setSelected(undefined)}><X size={16} /></button>
                            </div>
                            <dl>{table.columns.slice(1).map((column, index) => <div key={column.name}>
                                <dt>{column.displayName ?? column.name}</dt><dd>{cell(row[index + 1], column)}</dd>
                            </div>)}</dl>
                        </div>
                    </td></tr>}
                </Fragment>;
            })}</tbody>
        </table></div>
        {rows.length > FIRST_ROWS && <div className="dh-line dh-pager">
            {more > 0
                ? <button onClick={() => setShown(shown + more)}>Show {more} more</button>
                : <button onClick={() => { setShown(FIRST_ROWS); setSelected(undefined); }}>Show fewer</button>}
        </div>}
    </>;
}

const descriptions: Record<Analysis, string> = {
    copilot: "Active means at least one day with Copilot use. Chat prompts are part of actions.",
    agents: "Activity by export label. Several agents can share a label. Unmatched activity stays under Not mapped.",
    autopilot: "Microsoft-built agents named Autopilot in the Agent 365 export. The same people and sessions are also in Agents.",
    cowork: "Scheduled share uses scheduled and user-initiated tasks. Output, plugin and skill rates use completed tasks.",
    github: "People represent the GitHub export population. AI credits are not additional daily credit cost.",
    cases: "Attribution, not completions. Agent and Cowork assisted hours use Agent 365's minutes per use case on Assumptions.",
    cost: "Limits compare daily person-policy credits with a recorded user limit, not a monthly allowance. A service split only includes that service.",
    sessions: "Attribution only. Included, billable and overage credits can overlap. Coverage may differ from daily consumption.",
    models: "USD per session divides recorded agent cost by billed sessions. There is no observed prompt-to-model quality link.",
    readiness: "Overlap counts the same export identifier active in both products in the selected period. Different identifiers can understate it.",
    licences: "Enabled and active people come from the Copilot export. Idle means enabled with no Copilot activity in the period, not an unassigned licence.",
    costValue: "Cost is recorded daily credit cost. Assisted hours come from the Copilot export. Cost per hour divides one by the other and is not a return on investment.",
    leaders: "Per-person rates divide each group’s Copilot actions and assisted hours by its active people. Small groups are withheld.",
    fit: "Judged sessions only: model tier and work grade both known. Unattributed models and Unclassified work are left out.",
};

interface BreakdownProps {
    initial: Analysis;
    group: Dimension;
    page: string;
    /** Filters the dashboard to one value of an org column. */
    onGroup: (value: string, column: string) => void;
    threshold?: number;
    /** The datasets on offer, when more than the initial one. */
    choices?: readonly Analysis[];
    /** The metric to rank by first. */
    metric?: string;
    /** Already inside a card, so it draws none of its own. */
    plain?: boolean;
}

const groupColumns: Partial<Record<Dimension, string>> = { Organisation: "Organization", Function: "FunctionType" };

const PEOPLE_GUIDANCE = `Individual people. Listed only when the selection holds at least the minimum group size; up to ${PERSON_LIMIT.toLocaleString("en")}.`;
const PEOPLE_EMPTY = "No people to list. The selection may hold fewer than the minimum group size.";

interface ResultsProps extends BreakdownProps {
    view: string;
    /** Switches the breakdown to Person, when the dataset can list people. */
    onPeople?: () => void;
}

// A different dataset or dimension must never display the previous query's columns during a refresh.
function Results({ initial: id, group, page, threshold, onGroup, onPeople, view, metric }: ResultsProps) {
    const result = useTableQuery(exploreQuery(id, group));
    const title = `${analyses[id].title} by ${group}`;
    if (group === "Person") return <DisplayTable title={title} result={result} initialSort={1} empty={PEOPLE_EMPTY} />;
    const column = groupColumns[group];
    const filter = column ? (value: string) => onGroup(value, column) : undefined;
    const people = column && onPeople ? (value: string) => { onGroup(value, column); onPeople(); } : undefined;
    if (view === "table" || result.error || !result.table?.rows.length) {
        return <DisplayTable title={title} result={result} initialSort={group === "Week" ? 0 : 2} onGroup={filter} onPeople={people} />;
    }
    return <Comparison id={id} group={group} table={result.table} page={page} onGroup={filter} onPeople={people} threshold={threshold} metric={metric} />;
}

const views = [{ id: "charts", label: "Charts" }, { id: "table", label: "Table" }] as const;

export function Breakdown(props: BreakdownProps) {
    const [id, setId] = useState(props.initial);
    const [group, setGroup] = useState(props.group);
    const [view, setView] = useState<(typeof views)[number]["id"]>("charts");
    const choices = props.choices ?? (props.page === "explore" ? Object.keys(analyses) as Analysis[] : [props.initial]);
    const groups = breakdownGroups(id);
    const people = group === "Person";
    const Frame = props.plain ? "div" : "section";
    return <Frame className="dh-analysis">
        <div className="dh-line">
            {!people && <SegmentedControl label="View" options={views} value={view} onChange={setView} className="dh-toggle" />}
            {choices.length > 1 && <select value={id} aria-label="Dataset" onChange={e => {
                const next = e.target.value as Analysis;
                setId(next);
                setGroup(analyses[next].groups[0]);
            }}>{choices.map(key => <option key={key} value={key}>{analyses[key].title}</option>)}</select>}
            <label>By<select aria-label="Break down by" value={group} onChange={e => setGroup(e.target.value as Dimension)}>
                {groups.map(key => <option key={key}>{key}</option>)}
            </select></label>
        </div>
        <Results key={`${id}-${group}`} {...props} initial={id} group={group} view={view}
            onPeople={groups.includes("Person") ? () => setGroup("Person") : undefined} />
        <small className="dh-guidance">{people ? PEOPLE_GUIDANCE : descriptions[id]}</small>
    </Frame>;
}
