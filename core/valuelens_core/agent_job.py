"""Agent job types and units of work, copied verbatim into DataHub_Agent_Output_Builder.ipynb (cell 2).

tests/test_agent_job.py checks every definition here against the notebook.
Change the notebook and this module together.
"""
from __future__ import annotations

import re


# ---------------------------------------------------------------------------
# Agent job types: what job an agent does, and the unit of work each job produces.
# Six types from the Agent ROI framework. One agent can do several jobs; each job
# counts its own unit. Pure Python over small per-agent, per-day aggregates, so the
# Fabric notebook runs it on the driver and the Azure jobs run it as is.
# Job_Basis says how firm each job type is:
#   override  = set by the optional agent_job_overrides table
#   observed  = seen in the agent's own events (hand-offs, autonomous runs, actions)
#   behaviour = the mix of what people used the agent for (audit or Viva use cases)
#   name      = the agent's name (Microsoft agent catalogue or keywords)
# ---------------------------------------------------------------------------
JOB_ANSWER = "Answer"
JOB_SELF_SERVICE = "Self-service"
JOB_HAND_OVER = "Hand-over"
JOB_ASSIST = "Assist"
JOB_PROCESS = "Process"
JOB_INSIGHT = "Insight"
JOB_UNCLASSIFIED = "Unclassified"
JOB_TYPES = (JOB_ANSWER, JOB_SELF_SERVICE, JOB_HAND_OVER, JOB_ASSIST, JOB_PROCESS, JOB_INSIGHT)

# Job type -> (Unit, Microsoft agent group).
JOB_INFO = {
    JOB_ANSWER: ("Question answered", "Retrieval"),
    JOB_SELF_SERVICE: ("Request completed", "Task"),
    JOB_HAND_OVER: ("Hand-over with context", "Task"),
    JOB_ASSIST: ("Draft or summary used", "Task"),
    JOB_PROCESS: ("Item processed", "Autonomous"),
    JOB_INSIGHT: ("Insight delivered", "Retrieval"),
    JOB_UNCLASSIFIED: ("Session", None),
}
JOB_BASIS_ORDER = ("override", "observed", "behaviour", "name")

# A behaviour job counts for an agent when it holds at least this share of the agent's sessions.
MIN_BEHAVIOUR_SHARE = 0.2

# Behaviour (audit Behavior_Enriched_Full, or the A365 use-case behaviour) -> job type.
# Domain behaviours (Sales & Customer, Domain-Specific Agent, ...) say what an agent is about,
# not the job it does, so they carry no job.
BEHAVIOUR_JOBS = {
    "General Chat": JOB_ANSWER, "Enterprise Searching": JOB_ANSWER, "Web Searching": JOB_ANSWER,
    "People Lookup": JOB_ANSWER, "File Retrieval": JOB_ANSWER, "Knowledge Base": JOB_ANSWER,
    "SharePoint Access": JOB_ANSWER, "PDF Analysis": JOB_ANSWER, "Teams Q&A": JOB_ANSWER,
    "M365 Chat Q&A": JOB_ANSWER, "Browser Q&A": JOB_ANSWER, "IT & Service Desk": JOB_ANSWER,
    "HR & People": JOB_ANSWER, "Compliance & Policy": JOB_ANSWER,
    "Research & Analysis": JOB_INSIGHT, "Data & Reporting": JOB_INSIGHT, "Data Querying": JOB_INSIGHT,
    "Spreadsheet Analysis": JOB_INSIGHT,
    "Email Summarising": JOB_ASSIST, "Email Triage": JOB_ASSIST, "Email Thread Summary": JOB_ASSIST,
    "Email Drafting": JOB_ASSIST, "Document Summarising": JOB_ASSIST, "Document Drafting": JOB_ASSIST,
    "Note Taking": JOB_ASSIST, "Content Generation": JOB_ASSIST, "Presentation Summarising": JOB_ASSIST,
    "Presentation Creation": JOB_ASSIST, "Meeting Prep": JOB_ASSIST, "Video Summarising": JOB_ASSIST,
    "Spreadsheet Review": JOB_ASSIST, "Excel Assistance": JOB_ASSIST, "Image Generation": JOB_ASSIST,
    "Image / Media Analysis": JOB_ASSIST, "Ideation & Creative": JOB_ASSIST, "Code Writing": JOB_ASSIST,
    "Code Analysis": JOB_ASSIST, "Teams Messaging": JOB_ASSIST, "Coaching": JOB_ASSIST,
    "Translation": JOB_ASSIST,
    "Running a Workflow": JOB_PROCESS, "Task Management": JOB_PROCESS, "Meeting Scheduling": JOB_PROCESS,
}

# Microsoft agents by catalogue name (agent_type.MICROSOFT_AGENT_NAMES) -> job type.
MICROSOFT_AGENT_JOBS = {
    "Researcher": JOB_INSIGHT, "Analyst": JOB_INSIGHT, "Facilitator": JOB_ASSIST,
    "Word Drafting Agent": JOB_ASSIST, "Draft as 1P Agent": JOB_ASSIST, "Prompt Coach": JOB_ASSIST,
    "Writing Coach": JOB_ASSIST, "Idea Coach": JOB_ASSIST, "Career Coach": JOB_ASSIST,
    "Learning Coach": JOB_ASSIST, "Surveys": JOB_ASSIST, "Skills Agent": JOB_ANSWER,
    "Employee Self-Service": JOB_SELF_SERVICE, "Visual Creator": JOB_ASSIST, "Project Manager": JOB_PROCESS,
    "Knowledge Agent": JOB_ANSWER, "Interpreter": JOB_ASSIST, "Sales Agent": JOB_ASSIST,
    "Service Agent": JOB_HAND_OVER, "People": JOB_ANSWER, "Photos": JOB_ASSIST,
}

# Agent name keywords, first match wins. Used only when nothing firmer is known.
JOB_NAME_KEYWORDS = [
    (JOB_HAND_OVER, r"triage|routing|router|escalat|hand-?off|hand-?over|live agent"),
    (JOB_SELF_SERVICE, r"self[- ]?service|booking|\bbook\b|\border|\breset|\brequest|expense|\bleave\b|password"),
    (JOB_PROCESS, r"workflow|automat|process|monitor|scheduler|autonomous|\bbatch"),
    (JOB_INSIGHT, r"insight|analy|report|dashboard|metric|\bdata\b|\bkpi"),
    (JOB_ASSIST, r"draft|summar|writ|translat|coach|editor|assistant|copilot for"),
    (JOB_ANSWER, r"faq|knowledge|policy|policies|wiki|helpdesk|help desk|\bhelp\b|buddy|guide|\bask\b|q&a"),
]


def _job_text(value) -> str:
    return "" if value is None else str(value).strip()


def _job_name_key(value) -> str:
    return re.sub(r"[^a-z0-9]", "", _job_text(value).lower())


MICROSOFT_AGENT_JOB_KEYS = {_job_name_key(name): job for name, job in MICROSOFT_AGENT_JOBS.items()}
JOB_TYPE_KEYS = {_job_name_key(job): job for job in JOB_TYPES + (JOB_UNCLASSIFIED,)}


def _job_number(value) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return 0.0 if number != number else number


def canonical_job_type(value):
    """'self service', 'Self-Service' and 'SELF_SERVICE' -> 'Self-service'; None when not a job type."""
    return JOB_TYPE_KEYS.get(_job_name_key(value))


def behaviour_job(behaviour):
    """Job type for one behaviour label, or None when the behaviour says nothing about the job."""
    text = _job_text(behaviour)
    if not text:
        return None
    job = BEHAVIOUR_JOBS.get(text) or BEHAVIOUR_JOBS.get(re.sub(r"\s*\(url\)\s*$", "", text, flags=re.I))
    if job:
        return job
    return JOB_PROCESS if "workflow" in text.lower() else None


def name_job(*names):
    """Job type from a Microsoft agent name, then from name keywords; None when nothing matches."""
    for name in names:
        job = MICROSOFT_AGENT_JOB_KEYS.get(_job_name_key(name))
        if job:
            return job
    for name in names:
        text = _job_text(name).lower()
        if not text:
            continue
        for job, pattern in JOB_NAME_KEYWORDS:
            if re.search(pattern, text):
                return job
    return None


def build_job_overrides(rows):
    """{lower-cased key: [job types]} from (key, Job_Type) pairs. Blank pairs and unknown job types are skipped."""
    result = {}
    for key, job in rows:
        key, job = _job_text(key).lower(), canonical_job_type(job)
        if key and job and job not in result.setdefault(key, []):
            result[key].append(job)
    return {k: v for k, v in result.items() if v}


def job_override(overrides, *keys):
    # Agent key first, then the other identifiers (name, bot ID, schema), as given.
    for key in keys:
        key = _job_text(key).lower()
        if key and overrides and key in overrides:
            return overrides[key]
    return None


def assign_jobs(agent, overrides=None, min_share=MIN_BEHAVIOUR_SHARE):
    """[(Job_Type, Job_Basis, Evidence)] for one agent, strongest first; the first is the primary job.

    `agent` holds Agent_Key, Agent_Name, Consolidated_Name, Override_Keys (extra identifiers), the
    observed counts Handoffs, Escalations, Autonomous_Runs and Action_Successes, and Behaviour_Sessions
    ({behaviour: sessions}). An override replaces every other rule.
    """
    keys = [agent.get("Agent_Key"), agent.get("Agent_Name")] + list(agent.get("Override_Keys") or [])
    forced = job_override(overrides, *keys)
    if forced:
        return [(job, "override", None) for job in forced]
    found = {}

    def add(job, basis, evidence):
        if job and job not in found:
            found[job] = (basis, evidence)

    add(JOB_HAND_OVER if _job_number(agent.get("Handoffs")) + _job_number(agent.get("Escalations")) > 0
        else None, "observed", _job_number(agent.get("Handoffs")) + _job_number(agent.get("Escalations")))
    add(JOB_PROCESS if _job_number(agent.get("Autonomous_Runs")) > 0 else None, "observed",
        _job_number(agent.get("Autonomous_Runs")))
    add(JOB_SELF_SERVICE if _job_number(agent.get("Action_Successes")) > 0 else None, "observed",
        _job_number(agent.get("Action_Successes")))
    by_job = {}
    for behaviour, sessions in (agent.get("Behaviour_Sessions") or {}).items():
        job = behaviour_job(behaviour)
        if job:
            by_job[job] = by_job.get(job, 0.0) + _job_number(sessions)
    total = sum(_job_number(s) for s in (agent.get("Behaviour_Sessions") or {}).values())
    for job, sessions in sorted(by_job.items(), key=lambda x: (-x[1], JOB_TYPES.index(x[0]))):
        if total and sessions / total >= min_share:
            add(job, "behaviour", sessions)
    if not found:
        add(name_job(agent.get("Consolidated_Name"), agent.get("Agent_Name")), "name", None)
    if not found:
        return [(JOB_UNCLASSIFIED, None, None)]
    return sorted(((job, basis, evidence) for job, (basis, evidence) in found.items()),
                  key=lambda x: (JOB_BASIS_ORDER.index(x[1]), -(x[2] or 0), JOB_TYPES.index(x[0])))


def agent_job_rows(agents, overrides=None, min_share=MIN_BEHAVIOUR_SHARE):
    """agent_job_types rows: one per agent and job type, with Is_Primary on the first."""
    rows = []
    for agent in agents:
        key = _job_text(agent.get("Agent_Key"))
        if not key:
            continue
        for i, (job, basis, evidence) in enumerate(assign_jobs(agent, overrides, min_share)):
            unit, group = JOB_INFO[job]
            rows.append({"Agent_Key": key, "Agent_Name": _job_text(agent.get("Agent_Name")) or None,
                         "Job_Type": job, "Job_Group": group, "Unit": unit, "Job_Basis": basis,
                         "Is_Primary": i == 0, "Evidence": evidence, "Source": agent.get("Source")})
    return rows


# Output sources, and whether each one's Good_Units is a real outcome or a proxy.
OUTPUT_SOURCES = {
    "Transcripts": "Copilot Studio transcripts: resolved sessions, hand-offs and connected-agent escalations",
    "Audit": "Purview audit log: agent sessions by behaviour; no quality signal",
    "Autonomous": "Purview audit log: autonomous and workflow runs; touchless share not known",
    "A365": "Viva Insights Agent 365 use cases: sessions, task evaluations and completions",
}


def output_rows(activity, jobs):
    """agent_output_day rows from per-agent, per-day activity and the agent_job_types rows.

    `activity` rows hold Date, Agent_Key, Source and, as they apply: Behaviour and Sessions (Audit, A365),
    Evaluated and Completed (A365), Resolved (Transcripts), Handoffs and Escalations (Transcripts),
    Runs (Autonomous), Action_Calls and Action_Successes (Transcripts). Conversational sessions go to the
    behaviour's job when the agent does that job, else to the agent's first Answer, Insight or Assist job.
    Transcript sessions of an agent with none of those are left out (its hand-offs and actions are its units);
    audit and A365 sessions go to its primary job instead.
    Returns rows of Date, Agent_Key, Job_Type, Unit, Source, Units, Evaluated_Units, Good_Units.
    """
    by_agent = {}
    for row in jobs:
        by_agent.setdefault(row["Agent_Key"], []).append(row["Job_Type"])
    talk = (JOB_ANSWER, JOB_INSIGHT, JOB_ASSIST)
    out = {}

    def add(day, key, job, source, units=0.0, evaluated=None, good=None):
        if not job or (not units and not evaluated):
            return
        slot = out.setdefault((day, key, job, source), [0.0, None, None])
        slot[0] += units
        if evaluated is not None:
            slot[1] = (slot[1] or 0.0) + evaluated
        if good is not None:
            slot[2] = (slot[2] or 0.0) + good

    for row in activity:
        key, day, source = _job_text(row.get("Agent_Key")), row.get("Date"), row.get("Source")
        if not key or day is None:
            continue
        agent_jobs = by_agent.get(key) or [JOB_UNCLASSIFIED]
        conversational = next((j for j in agent_jobs if j in talk), None)
        if source == "Autonomous":
            add(day, key, JOB_PROCESS, source, _job_number(row.get("Runs")))
            continue
        if source == "Transcripts":
            add(day, key, JOB_HAND_OVER, source,
                _job_number(row.get("Handoffs")) + _job_number(row.get("Escalations")))
            calls = _job_number(row.get("Action_Calls"))
            if calls:
                add(day, key, JOB_SELF_SERVICE, source, calls, calls, _job_number(row.get("Action_Successes")))
            job = conversational or (JOB_UNCLASSIFIED if agent_jobs == [JOB_UNCLASSIFIED] else None)
            sessions = _job_number(row.get("Sessions"))
            add(day, key, job, source, sessions, sessions, _job_number(row.get("Resolved")))
            continue
        job = behaviour_job(row.get("Behaviour"))
        if job not in agent_jobs or job not in talk:
            job = conversational or agent_jobs[0]
        evaluated = row.get("Evaluated")
        add(day, key, job, source, _job_number(row.get("Sessions")),
            None if evaluated is None else _job_number(evaluated),
            None if row.get("Completed") is None else _job_number(row.get("Completed")))
    return [{"Date": day, "Agent_Key": key, "Job_Type": job, "Unit": JOB_INFO[job][0], "Source": source,
             "Units": units, "Evaluated_Units": evaluated, "Good_Units": good}
            for (day, key, job, source), (units, evaluated, good) in sorted(
                out.items(), key=lambda x: (str(x[0][0]), x[0][1], x[0][2], x[0][3]))]
