"""Agent job types and units of work (core/valuelens_core/agent_job.py)."""
import ast
import json
from datetime import date
from pathlib import Path

import pytest

from valuelens_core.agent_job import (JOB_ANSWER, JOB_ASSIST, JOB_HAND_OVER, JOB_INSIGHT, JOB_PROCESS,
                                      JOB_SELF_SERVICE, JOB_UNCLASSIFIED, agent_job_rows, assign_jobs,
                                      build_job_overrides, output_rows)

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "core" / "valuelens_core" / "agent_job.py"
NOTEBOOK = ROOT / "fabric" / "notebooks" / "DataHub_Agent_Output_Builder.ipynb"
D1, D2 = date(2026, 12, 1), date(2026, 12, 2)


def jobs(agent, overrides=None):
    return [(job, basis) for job, basis, _ in assign_jobs(agent, overrides)]


def test_override_replaces_rules_and_allows_several_jobs():
    overrides = build_job_overrides([("T_hr", "answer"), ("t_HR", "Self service"), ("T_hr", "nonsense"),
                                     ("", "Assist")])
    agent = {"Agent_Key": "T_hr", "Agent_Name": "HR Helper", "Handoffs": 3}
    assert jobs(agent, overrides) == [(JOB_ANSWER, "override"), (JOB_SELF_SERVICE, "override")]


def test_override_matches_extra_keys():
    overrides = build_job_overrides([("cr123_itdesk", "Hand-over")])
    agent = {"Agent_Key": "T_it", "Agent_Name": "IT desk", "Override_Keys": ["cr123_itdesk"]}
    assert jobs(agent, overrides) == [(JOB_HAND_OVER, "override")]


def test_observed_jobs_lead_then_behaviours_above_the_share():
    agent = {"Agent_Key": "a", "Escalations": 2, "Autonomous_Runs": 0,
             "Behaviour_Sessions": {"Knowledge Base": 70, "Document Drafting": 25, "Data & Reporting": 5,
                                    "Sales & Customer": 900}}
    # Domain behaviours carry no job but still count towards the share.
    assert jobs(agent) == [(JOB_HAND_OVER, "observed")]
    agent["Behaviour_Sessions"]["Sales & Customer"] = 0
    assert jobs(agent) == [(JOB_HAND_OVER, "observed"), (JOB_ANSWER, "behaviour"), (JOB_ASSIST, "behaviour")]


def test_name_rules_only_when_nothing_firmer():
    assert jobs({"Agent_Key": "P_r", "Consolidated_Name": "Researcher"}) == [(JOB_INSIGHT, "name")]
    assert jobs({"Agent_Key": "x", "Agent_Name": "Password reset bot"}) == [(JOB_SELF_SERVICE, "name")]
    assert jobs({"Agent_Key": "y", "Agent_Name": "Policy FAQ"}) == [(JOB_ANSWER, "name")]
    assert jobs({"Agent_Key": "z", "Agent_Name": "Contoso Bot"}) == [(JOB_UNCLASSIFIED, None)]
    assert jobs({"Agent_Key": "w", "Agent_Name": "Policy FAQ", "Autonomous_Runs": 1}) == [(JOB_PROCESS, "observed")]


def test_job_rows_mark_the_primary_job():
    rows = agent_job_rows([{"Agent_Key": "a", "Agent_Name": "Desk", "Handoffs": 1,
                            "Behaviour_Sessions": {"Knowledge Base": 4}}, {"Agent_Key": ""}])
    assert [(r["Job_Type"], r["Is_Primary"], r["Unit"]) for r in rows] == [
        (JOB_HAND_OVER, True, "Hand-over with context"), (JOB_ANSWER, False, "Question answered")]


def _units(rows):
    return {(r["Date"], r["Agent_Key"], r["Job_Type"], r["Source"]): (r["Units"], r["Evaluated_Units"], r["Good_Units"])
            for r in rows}


def test_output_counts_each_job_by_its_own_unit():
    job_rows = agent_job_rows([
        {"Agent_Key": "desk", "Handoffs": 1, "Behaviour_Sessions": {"Knowledge Base": 1}},
        {"Agent_Key": "router", "Escalations": 1},
        {"Agent_Key": "mix", "Behaviour_Sessions": {"Knowledge Base": 5, "Document Drafting": 5}},
        {"Agent_Key": "viva", "Behaviour_Sessions": {"Research & Analysis": 1}},
    ])
    activity = [
        {"Date": D1, "Agent_Key": "desk", "Source": "Transcripts", "Sessions": 10, "Resolved": 7, "Handoffs": 2},
        {"Date": D1, "Agent_Key": "router", "Source": "Transcripts", "Sessions": 4, "Resolved": 4, "Escalations": 3},
        {"Date": D1, "Agent_Key": "mix", "Source": "Audit", "Behaviour": "Document Drafting", "Sessions": 3},
        {"Date": D1, "Agent_Key": "mix", "Source": "Audit", "Behaviour": "Running a Workflow", "Sessions": 2},
        {"Date": D2, "Agent_Key": "viva", "Source": "A365", "Behaviour": "Research & Analysis", "Sessions": 6,
         "Evaluated": 5, "Completed": 4},
        {"Date": D2, "Agent_Key": "auto", "Source": "Autonomous", "Runs": 9},
        {"Date": D2, "Agent_Key": "new", "Source": "Transcripts", "Sessions": 2, "Resolved": 1},
        {"Date": None, "Agent_Key": "desk", "Source": "Transcripts", "Sessions": 99},
    ]
    assert _units(output_rows(activity, job_rows)) == {
        (D1, "desk", JOB_HAND_OVER, "Transcripts"): (2.0, None, None),
        (D1, "desk", JOB_ANSWER, "Transcripts"): (10.0, 10.0, 7.0),
        # A hand-over-only agent's transcript sessions aren't a unit of its job.
        (D1, "router", JOB_HAND_OVER, "Transcripts"): (3.0, None, None),
        # A behaviour the agent doesn't do goes to its first conversational job.
        (D1, "mix", JOB_ASSIST, "Audit"): (3.0, None, None),
        (D1, "mix", JOB_ANSWER, "Audit"): (2.0, None, None),
        (D2, "viva", JOB_INSIGHT, "A365"): (6.0, 5.0, 4.0),
        (D2, "auto", JOB_PROCESS, "Autonomous"): (9.0, None, None),
        (D2, "new", JOB_UNCLASSIFIED, "Transcripts"): (2.0, 2.0, 1.0),
    }


def test_action_calls_count_as_self_service():
    job_rows = agent_job_rows([{"Agent_Key": "s", "Action_Successes": 3}])
    rows = output_rows([{"Date": D1, "Agent_Key": "s", "Source": "Transcripts", "Sessions": 5, "Resolved": 5,
                         "Action_Calls": 4, "Action_Successes": 3}], job_rows)
    assert _units(rows) == {(D1, "s", JOB_SELF_SERVICE, "Transcripts"): (4.0, 4.0, 3.0)}


def _definitions(path):
    text = path.read_text(encoding="utf-8")
    for node in ast.parse(text).body:
        if isinstance(node, (ast.Assign, ast.AnnAssign, ast.FunctionDef, ast.ClassDef)):
            yield ast.get_source_segment(text, node)


def test_module_definitions_are_in_the_builder_notebook():
    cells = json.loads(NOTEBOOK.read_text(encoding="utf-8"))["cells"]
    code = "\n".join("".join(c["source"]) for c in cells if c["cell_type"] == "code")
    missing = [d.splitlines()[0] for d in _definitions(MODULE) if d not in code]
    assert not missing, f"agent_job.py drifted from the notebook: {missing}"
