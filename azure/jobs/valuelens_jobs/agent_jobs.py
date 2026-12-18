"""Agent job types and units of work: `agent_job_types` and `agent_output_day`, as the Fabric
DataHub_Agent_Output_Builder notebook builds them.

DuckDB aggregates the curated interactions, the autonomous and workflow runs the processor drops from the
parsed audit rows, and the Agent Evaluator transcript tables to per-agent and per-agent, per-day rows. The
rules in `valuelens_core.agent_job` then run on those small aggregates. Azure has no Viva (A365) source and no
agent_job_overrides table, so no row comes from either.
"""
from __future__ import annotations

import logging

import duckdb

from valuelens_core.agent_job import agent_job_rows, output_rows

from .tables import ident, parquet_glob, write_rows

log = logging.getLogger("valuelens_jobs.agent_jobs")

CURATED = "curated/copilot_interactions_curated"
PARSED = "raw/copilot_interactions_parsed"
PERFORMANCE = "raw/agent_performance"
SESSIONS = "raw/agent_sessions"
JOB_TYPES = "curated/agent_job_types"
OUTPUT_DAY = "curated/agent_output_day"
JOB_COLUMNS = [("Agent_Key", "VARCHAR"), ("Agent_Name", "VARCHAR"), ("Job_Type", "VARCHAR"),
               ("Job_Group", "VARCHAR"), ("Unit", "VARCHAR"), ("Job_Basis", "VARCHAR"), ("Is_Primary", "BOOLEAN"),
               ("Evidence", "DOUBLE"), ("Source", "VARCHAR")]
OUTPUT_COLUMNS = [("Date", "DATE"), ("Agent_Key", "VARCHAR"), ("Job_Type", "VARCHAR"), ("Unit", "VARCHAR"),
                  ("Source", "VARCHAR"), ("Units", "DOUBLE"), ("Evaluated_Units", "DOUBLE"),
                  ("Good_Units", "DOUBLE")]
AUTONOMOUS_HOSTS = ("autonomous", "workflow-agents")


def _columns(con, source) -> set[str]:
    return set(con.sql(f"SELECT * FROM {source} LIMIT 0").columns) if source else set()


def _clean(cols, *names) -> str:
    """coalesce of the trimmed, non-blank values of the columns present; NULL when none is."""
    parts = [f"nullif(trim(CAST({ident(n)} AS VARCHAR)), '')" for n in names if n in cols]
    return f"coalesce({', '.join(parts)})" if parts else "CAST(NULL AS VARCHAR)"


def _agent(agents, key, source, name=None):
    agent = agents.get(key)
    if agent is None:
        agent = agents[key] = {"Agent_Key": key, "Agent_Name": name, "Consolidated_Name": None, "Override_Keys": [],
                               "Behaviour_Sessions": {}, "Handoffs": 0.0, "Escalations": 0.0,
                               "Autonomous_Runs": 0.0, "Action_Successes": 0.0, "Source": source}
    if not agent["Agent_Name"] and name:
        agent["Agent_Name"] = name
    return agent


def _audit(con, curated, agents, activity):
    cols = _columns(con, curated)
    if "Agent_Key" not in cols:
        return
    day = "InteractionDate" if "InteractionDate" in cols else "CAST(NULL AS DATE)"
    behaviour = ident("Behavior_Enriched_Full") if "Behavior_Enriched_Full" in cols else "CAST(NULL AS VARCHAR)"
    thread = next((c for c in ("ThreadId", "Thread_Key") if c in cols), None)
    session = _clean(cols, thread) if thread else "CAST(NULL AS VARCHAR)"
    con.execute(f"""CREATE OR REPLACE TEMP TABLE __aj_audit AS
        SELECT {_clean(cols, 'Agent_Key')} AS k, {_clean(cols, 'AgentName')} AS name,
               {_clean(cols, 'Agent_Consolidated_Name')} AS consolidated, {_clean(cols, 'Agent_BotId')} AS bot,
               {_clean(cols, 'Agent_LinkID')} AS link, {_clean(cols, 'Agent_TitleID')} AS title,
               {day} AS d, {behaviour} AS b, {session} AS s
        FROM {curated} WHERE {_clean(cols, 'Agent_Key')} IS NOT NULL""")
    # Each agent's most common name, consolidated name and identifiers (ties by value, for a stable result).
    for field in ("name", "consolidated", "bot", "link", "title"):
        for key, value in con.execute(
                f"SELECT k, {field} FROM (SELECT k, {field}, row_number() OVER (PARTITION BY k "
                f"ORDER BY count(*) DESC, {field}) AS r FROM __aj_audit WHERE {field} IS NOT NULL "
                f"GROUP BY k, {field}) WHERE r = 1 ORDER BY k").fetchall():
            agent = _agent(agents, key, "Audit")
            if field == "name":
                agent["Agent_Name"] = value
            elif field == "consolidated":
                agent["Consolidated_Name"] = value
            elif value not in agent["Override_Keys"]:
                agent["Override_Keys"].append(value)
    # Sessions are distinct threads; without a thread column, rows.
    count = "count(DISTINCT s)" if thread else "count(*)"
    for key, b, n in con.execute(f"SELECT k, b, {count} FROM __aj_audit GROUP BY k, b ORDER BY k, b").fetchall():
        agent = _agent(agents, key, "Audit")
        if b is not None:
            agent["Behaviour_Sessions"][b] = float(n)
    for d, key, b, n in con.execute(f"SELECT d, k, b, {count} FROM __aj_audit WHERE d IS NOT NULL "
                                    "GROUP BY d, k, b ORDER BY d, k, b").fetchall():
        activity.append({"Date": d, "Agent_Key": key, "Source": "Audit", "Behaviour": b, "Sessions": float(n)})


def _number(column) -> str:
    # Transcript counts are text; null, blank or non-numeric counts as 0.
    return f"coalesce(TRY_CAST(trim(CAST({column} AS VARCHAR)) AS DOUBLE), 0)"


def _transcripts(con, performance, sessions, curated, agents, activity):
    cols = _columns(con, performance)
    if not {"ConversationTranscriptId", "BotId"} <= cols:
        return
    bots = {}
    ccols = _columns(con, curated)
    if {"Agent_BotId", "Agent_Key"} <= ccols:
        bots = dict(con.execute(
            f"SELECT lower({_clean(ccols, 'Agent_BotId')}) AS bot, min({_clean(ccols, 'Agent_Key')}) "
            f"FROM {curated} WHERE {_clean(ccols, 'Agent_BotId')} IS NOT NULL "
            f"AND {_clean(ccols, 'Agent_Key')} IS NOT NULL GROUP BY bot").fetchall())
    scols = _columns(con, sessions) if sessions else set()

    def p(c):
        return f"p.{ident(c)}" if c in cols else "NULL"

    def s(c):
        return f"s.{ident(c)}" if c in scols else "NULL"

    join = ""
    if "conversation_id" in scols:
        join = (f"LEFT JOIN (SELECT * FROM {sessions} QUALIFY row_number() OVER (PARTITION BY conversation_id) = 1)"
                " s ON s.conversation_id = p.ConversationTranscriptId")
    else:
        scols = set()

    def text(column):
        return f"trim(coalesce(CAST({column} AS VARCHAR), ''))"

    rows = con.execute(f"""
        SELECT coalesce(CAST(TRY_CAST({p('SessionStartTimeUtc')} AS TIMESTAMP) AS DATE),
                        TRY_CAST({p('transcript_date')} AS DATE)) AS d,
               nullif(lower({text('p.BotId')}), '') AS bot,
               nullif({text(s('primary_agent_schema'))}, '') AS schema,
               coalesce(nullif({text(p('BotName'))}, ''), nullif({text(s('agent_name'))}, '')) AS name,
               sum(CASE WHEN lower({text(p('SessionType'))}) = 'engaged' THEN 1 ELSE 0 END) AS sessions,
               sum(CASE WHEN lower({text(p('SessionType'))}) = 'engaged'
                         AND lower({text(p('SessionOutcome'))}) = 'resolved' THEN 1 ELSE 0 END) AS resolved,
               sum(CASE WHEN lower({text(p('SessionOutcome'))}) = 'escalated' THEN 1 ELSE 0 END) AS escalated,
               sum({_number(s('handoff_count'))}) AS handoffs,
               sum({_number(p('PluginCallCount'))}) AS calls,
               sum({_number(p('PluginSuccessCount'))}) AS successes
        FROM {performance} p {join}
        GROUP BY ALL ORDER BY ALL""").fetchall()
    for d, bot, schema, name, n, resolved, escalated, handoffs, calls, successes in rows:
        key = bots.get(bot or "") or schema or name or bot
        if not key:
            continue
        agent = _agent(agents, key, "Transcripts", name)
        for extra in (bot, schema):
            if extra and extra not in agent["Override_Keys"]:
                agent["Override_Keys"].append(extra)
        agent["Handoffs"] += float(handoffs or 0)
        agent["Escalations"] += float(escalated or 0)
        agent["Action_Successes"] += float(successes or 0)
        if d is not None:
            activity.append({"Date": d, "Agent_Key": key, "Source": "Transcripts", "Sessions": float(n or 0),
                             "Resolved": float(resolved or 0), "Handoffs": float(handoffs or 0),
                             "Escalations": float(escalated or 0), "Action_Calls": float(calls or 0),
                             "Action_Successes": float(successes or 0)})

def _autonomous(con, parsed, agents, activity):
    cols = _columns(con, parsed)
    if "AppHost" not in cols:
        return
    aid = _clean(cols, "Agent_TargetPlatformId", "AgentId", "PlatformAgentId")
    name = _clean(cols, "Agent_TargetName", "AgentName")
    app = _clean(cols, "AppIdentity_Text")
    day = ("InteractionDate" if "InteractionDate" in cols
           else "CAST(TRY_CAST(CreationDate AS TIMESTAMP) AS DATE)" if "CreationDate" in cols else "CAST(NULL AS DATE)")
    # One run per thread, as the Fabric builder counts them.
    record = "ThreadId" if "ThreadId" in cols else None
    runs = f"count(DISTINCT {ident(record)})" if record else "count(*)"
    hosts = ", ".join(f"'{h}'" for h in AUTONOMOUS_HOSTS)
    for d, key, agent_name, n in con.execute(f"""
            SELECT {day} AS d, coalesce({aid}, {name}, {app}) AS k, max({name}) AS name, {runs} AS n
            FROM {parsed} WHERE lower(trim(coalesce(CAST(AppHost AS VARCHAR), ''))) IN ({hosts})
              AND coalesce({aid}, {name}, {app}) IS NOT NULL
            GROUP BY d, k ORDER BY d, k""").fetchall():
        agent = _agent(agents, key, "Autonomous", agent_name)
        agent["Autonomous_Runs"] += float(n)
        if d is not None:
            activity.append({"Date": d, "Agent_Key": key, "Source": "Autonomous", "Runs": float(n)})


def build_tables(con, *, curated=None, parsed=None, performance=None, sessions=None, overrides=None):
    """(agent_job_types rows, agent_output_day rows) from DuckDB sources (read_parquet(...) expressions or
    table names; any may be None)."""
    agents, activity = {}, []
    if curated:
        _audit(con, curated, agents, activity)
    if performance:
        _transcripts(con, performance, sessions, curated, agents, activity)
    if parsed:
        _autonomous(con, parsed, agents, activity)
    jobs = agent_job_rows(list(agents.values()), overrides)
    return jobs, output_rows(activity, jobs)


def build_agent_jobs(store) -> dict:
    """Build agent_job_types and agent_output_day under curated/ from the store's curated, parsed and
    transcript files, and push them. Returns the row counts; nothing is written without any input."""
    for prefix in (CURATED, PERFORMANCE, SESSIONS):
        store.pull(prefix)
    if not parquet_glob(store.root, PARSED):
        # `process` has pulled the parsed days already in the same run; only a standalone run needs them.
        store.pull(PARSED)
    sources = {"curated": CURATED, "parsed": PARSED, "performance": PERFORMANCE, "sessions": SESSIONS}
    sources = {k: parquet_glob(store.root, v) for k, v in sources.items()}
    if not (sources["curated"] or sources["parsed"] or sources["performance"]):
        log.info("agent jobs: no curated interactions, audit rows or transcripts yet; skipped")
        return {"skipped": True}
    con = duckdb.connect()
    try:
        con.execute("SET TimeZone = 'UTC'")
        jobs, output = build_tables(con, **sources)
    finally:
        con.close()
    written = []
    for rel, columns, rows in ((f"{JOB_TYPES}/part-0.parquet", JOB_COLUMNS, jobs),
                               (f"{OUTPUT_DAY}/part-0.parquet", OUTPUT_COLUMNS, output)):
        write_rows(store.path(rel), [c for c, _ in columns], [[r[c] for c, _ in columns] for r in rows],
                   [t for _, t in columns])
        written.append(rel)
    store.push(written)
    log.info("agent jobs: %s agent job row(s), %s output row(s)", len(jobs), len(output))
    return {"agent_job_types": len(jobs), "agent_output_day": len(output)}
