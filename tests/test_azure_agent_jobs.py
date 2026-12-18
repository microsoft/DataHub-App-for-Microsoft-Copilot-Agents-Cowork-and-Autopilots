"""Agent job types and units of work on Azure (valuelens_jobs.agent_jobs): the build from curated
interactions, autonomous audit runs and transcripts, the publish onto the V016 tables (sqlite3 stands in
for Azure SQL) and the wiring into the process and publish steps."""
from __future__ import annotations

import re
import sqlite3
from datetime import date

import duckdb

import notebook_source
from valuelens_jobs import __main__ as jobs_main
from valuelens_jobs import agent_jobs
from valuelens_jobs import publish as pub
from valuelens_jobs import sql as sql_mod
from valuelens_jobs.storage import LocalStore

V016 = notebook_source.ROOT / "azure" / "sql" / "migrations" / "V016__agent_job_outputs.sql"
D1, D2 = date(2026, 12, 1), date(2026, 12, 2)

CURATED = """SELECT * FROM (VALUES
    ('A1', 'IT Helpdesk', 'IT Helpdesk', 'bot-1', 'General Chat', 't1', DATE '2026-12-01'),
    ('A1', 'IT Helpdesk', 'IT Helpdesk', 'bot-1', 'General Chat', 't1', DATE '2026-12-01'),
    ('A1', 'IT Helpdesk', 'IT Helpdesk', 'bot-1', 'General Chat', 't2', DATE '2026-12-01'),
    ('A1', 'IT Helpdesk', 'IT Helpdesk', 'bot-1', 'Email Drafting', 't3', DATE '2026-12-02'),
    ('  ', 'Copilot', NULL, NULL, 'General Chat', 't4', DATE '2026-12-01'))
    t(Agent_Key, AgentName, Agent_Consolidated_Name, Agent_BotId, Behavior_Enriched_Full, ThreadId, InteractionDate)"""
PARSED = """SELECT * FROM (VALUES
    ('r1', 'Autonomous ', 'flow-1', 'Invoice Bot', DATE '2026-12-01'),
    ('r1', 'Autonomous ', 'flow-1', 'Invoice Bot', DATE '2026-12-01'),
    ('r2', 'autonomous', 'flow-1', 'Invoice Bot', DATE '2026-12-01'),
    ('r3', 'workflow-agents', NULL, 'Nightly', DATE '2026-12-01'),
    ('r4', 'Teams', 'A1', 'IT Helpdesk', DATE '2026-12-01'))
    t(ThreadId, AppHost, AgentId, AgentName, InteractionDate)"""
PERFORMANCE = """SELECT * FROM (VALUES
    ('c1', 'BOT-1', 'IT Helpdesk', 'Engaged', 'Resolved', '2026-12-01T09:00:00Z', '3', '2'),
    ('c2', 'bot-1', 'IT Helpdesk', 'Engaged', 'Escalated', '2026-12-01T10:00:00Z', '', NULL),
    ('c4', 'bot-1', 'IT Helpdesk', 'Unengaged', 'Resolved', '2026-12-01T11:00:00Z', NULL, NULL),
    ('c3', 'bot-9', 'Router', 'Engaged', 'Abandoned', '2026-12-02T10:00:00Z', 'x', NULL))
    t(ConversationTranscriptId, BotId, BotName, SessionType, SessionOutcome, SessionStartTimeUtc,
      PluginCallCount, PluginSuccessCount)"""
SESSIONS = """SELECT * FROM (VALUES ('c1', 'cr_help', 'IT Helpdesk', '0'), ('c3', 'cr_router', 'Router', '2'))
    t(conversation_id, primary_agent_schema, agent_name, handoff_count)"""


def _write(root, rel, sql):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    duckdb.sql(f"COPY ({sql}) TO '{path.as_posix()}' (FORMAT PARQUET)")


def _store(tmp_path, sessions=SESSIONS):
    _write(tmp_path, "curated/copilot_interactions_curated/month-202612.parquet", CURATED)
    _write(tmp_path, "raw/copilot_interactions_parsed/day-20261201.parquet", PARSED)
    _write(tmp_path, "raw/agent_performance/month-202612.parquet", PERFORMANCE)
    _write(tmp_path, "raw/agent_sessions/month-202612.parquet", sessions)
    return LocalStore(tmp_path)


def test_build_agent_jobs_from_audit_autonomous_and_transcripts(tmp_path):
    store = _store(tmp_path)
    assert agent_jobs.build_agent_jobs(store) == {"agent_job_types": 7, "agent_output_day": 8}
    con = duckdb.connect()
    jobs = con.sql(f"SELECT Agent_Key, Agent_Name, Job_Type, Job_Basis, Is_Primary, Evidence, Source FROM "
                   f"read_parquet('{store.path('curated/agent_job_types/part-0.parquet').as_posix()}')").fetchall()
    assert jobs == [
        # Action successes and an escalation are observed; the behaviours follow, by share of sessions.
        ("A1", "IT Helpdesk", "Self-service", "observed", True, 2.0, "Audit"),
        ("A1", "IT Helpdesk", "Hand-over", "observed", False, 1.0, "Audit"),
        ("A1", "IT Helpdesk", "Answer", "behaviour", False, 2.0, "Audit"),
        ("A1", "IT Helpdesk", "Assist", "behaviour", False, 1.0, "Audit"),
        # A transcript bot the audit log doesn't know is keyed by its schema.
        ("cr_router", "Router", "Hand-over", "observed", True, 2.0, "Transcripts"),
        ("Nightly", "Nightly", "Process", "observed", True, 1.0, "Autonomous"),
        ("flow-1", "Invoice Bot", "Process", "observed", True, 2.0, "Autonomous"),
    ]
    out = con.sql(f"SELECT * FROM read_parquet('{store.path('curated/agent_output_day/part-0.parquet').as_posix()}')"
                  ).fetchall()
    assert out == [
        (D1, "A1", "Answer", "Question answered", "Audit", 2.0, None, None),
        (D1, "A1", "Answer", "Question answered", "Transcripts", 2.0, 2.0, 1.0),
        (D1, "A1", "Hand-over", "Hand-over with context", "Transcripts", 1.0, None, None),
        (D1, "A1", "Self-service", "Request completed", "Transcripts", 3.0, 3.0, 2.0),
        (D1, "Nightly", "Process", "Item processed", "Autonomous", 1.0, None, None),
        (D1, "flow-1", "Process", "Item processed", "Autonomous", 2.0, None, None),
        (D2, "A1", "Assist", "Draft or summary used", "Audit", 1.0, None, None),
        (D2, "cr_router", "Hand-over", "Hand-over with context", "Transcripts", 2.0, None, None),
    ]


def test_sessions_without_handoff_count_count_none(tmp_path):
    store = _store(tmp_path, sessions="SELECT * FROM (VALUES ('c3', 'cr_router', 'Router')) "
                                      "t(conversation_id, primary_agent_schema, agent_name)")
    agent_jobs.build_agent_jobs(store)
    rows = duckdb.sql(f"SELECT Agent_Key, Job_Type, Job_Basis FROM read_parquet("
                      f"'{store.path('curated/agent_job_types/part-0.parquet').as_posix()}') "
                      "WHERE Agent_Key = 'cr_router'").fetchall()
    # No hand-offs and no behaviour: the name decides.
    assert rows == [("cr_router", "Hand-over", "name")]


def test_no_inputs_writes_nothing(tmp_path):
    store = LocalStore(tmp_path)
    assert agent_jobs.build_agent_jobs(store) == {"skipped": True}
    assert not (tmp_path / "curated" / "agent_job_types").exists()


def _v016_tables() -> dict:
    sql = V016.read_text(encoding="utf-8")
    return {name: re.findall(r"\[([^\]]+)\] ([A-Z0-9]+(?:\(\d+\))?) NULL", body)
            for name, body in re.findall(r"CREATE TABLE dbo\.(\w+) \((.*?)\n\);", sql, re.S)}


def test_v016_matches_the_built_columns():
    sql = V016.read_text(encoding="utf-8")
    assert _v016_tables() == {
        "agent_job_types": [(c, pub.sql_type(t)) for c, t in agent_jobs.JOB_COLUMNS],
        "agent_output_day": [(c, pub.sql_type(t)) for c, t in agent_jobs.OUTPUT_COLUMNS]}
    assert [pub.TARGETS[n].table for n in pub.AGENT_JOBS] == list(_v016_tables())
    assert "IF OBJECT_ID(N'dbo.agent_output_day', N'U') IS NULL" in sql
    assert "WHERE version = 16)" in sql and "VALUES (16," in sql
    assert len(sql_mod.batches(sql)) == 3
    assert dict(sql_mod.migrations(V016.parent))[16] == V016


def test_publish_onto_v016_tables_in_sqlite(tmp_path):
    conn = sqlite3.connect(":memory:")
    for name, cols in _v016_tables().items():
        conn.execute(f"CREATE TABLE [{name}] ({', '.join(f'[{c}] {t} NULL' for c, t in cols)})")
    store = _store(tmp_path)
    agent_jobs.build_agent_jobs(store)
    results = pub.publish(conn, store, pub.AGENT_JOBS)
    assert [(r["table"], r["rows"], r["added_columns"]) for r in results] == [
        ("agent_job_types", 7, []), ("agent_output_day", 8, [])]
    assert conn.execute("SELECT count(*) FROM agent_output_day WHERE [Date] = '2026-12-02'").fetchone() == (2,)


def test_process_step_builds_and_publish_step_publishes(tmp_path, monkeypatch):
    built, published = [], []
    monkeypatch.setattr(agent_jobs, "build_agent_jobs", lambda store: built.append(store) or {})
    monkeypatch.setattr(jobs_main, "process", lambda *a, **k: 0)
    assert jobs_main.main(["process", "--data-dir", str(tmp_path)], env={}) == 0
    assert len(built) == 1

    class Conn:
        def close(self):
            pass

    monkeypatch.setattr("valuelens_jobs.publish.publish",
                        lambda conn, store, targets: published.append(targets) or [])
    monkeypatch.setattr("valuelens_jobs.access.sync_access", lambda conn, store: {})
    monkeypatch.setattr(jobs_main, "publish_targets", lambda s: ["curated", "licensed"])
    jobs_main.publish_step(LocalStore(tmp_path), None, Conn())
    monkeypatch.setattr(jobs_main, "publish_targets", lambda s: ["org"])
    jobs_main.publish_step(LocalStore(tmp_path), None, Conn())
    assert published == [["curated", "licensed", *pub.AGENT_JOBS], ["org"]]


def test_a_failed_build_is_reported_not_raised(tmp_path, monkeypatch):
    def boom(store):
        raise RuntimeError("bad")

    monkeypatch.setattr(agent_jobs, "build_agent_jobs", boom)
    assert jobs_main.agent_jobs_step(LocalStore(tmp_path)) == {"error": "RuntimeError: bad"}
