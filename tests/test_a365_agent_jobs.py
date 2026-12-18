"""Agent job types and units of work from the Viva (A365 Core) tables."""
import ast
import json
from datetime import date
from pathlib import Path

from valuelens_core.a365 import agent_job_inputs
from valuelens_core.agent_job import (JOB_ANSWER, JOB_ASSIST, JOB_INSIGHT, JOB_UNCLASSIFIED, agent_job_rows,
                                      output_rows)

ROOT = Path(__file__).resolve().parents[1]
D1, D2 = date(2026, 12, 1), date(2026, 12, 2)
TAXONOMY = [
    {'SubSubCategoryID': 'kb', 'UseCaseName': 'Find policy knowledge', 'Category': 'Knowledge'},
    {'SubSubCategoryID': 'rep', 'UseCaseName': 'Build a sales report', 'Category': 'Reporting'},
    {'SubSubCategoryID': 'other', 'UseCaseName': 'Other', 'Category': 'Other'},
]


def _units(rows):
    return {(r['Date'], r['Agent_Key'], r['Job_Type']): (r['Units'], r['Evaluated_Units'], r['Good_Units'])
            for r in rows}


def test_viva_use_cases_give_jobs_and_units_without_double_counting():
    impact = [
        {'AgentId': 'a1', 'MetricDate': D1, 'PersonId': 'p1', 'SubSubCategoryID': 'kb', 'AgentSessions': 1,
         'AgentTaskEvaluations': 1, 'AgentTaskCompletions': 1},
        {'AgentId': 'a1', 'MetricDate': D1, 'PersonId': 'p2', 'SubSubCategoryID': 'kb', 'AgentSessions': 1,
         'AgentTaskEvaluations': 1, 'AgentTaskCompletions': 0},
        {'AgentId': 'a1', 'MetricDate': D1, 'PersonId': 'p2', 'SubSubCategoryID': 'other', 'AgentSessions': 1},
    ]
    view = [  # a1 on D1 is covered by the session-level rows; Cowork rows aren't agent use cases
        {'AgentId': 'a1', 'MetricDate': D1, 'SourceDataset': 'A365CategoryImpact', 'SubSubCategoryID': 'kb',
         'Sessions': 50, 'TaskEvaluations': 50, 'TaskCompletions': 50},
        {'AgentId': 'a1', 'MetricDate': D2, 'SourceDataset': 'A365CategoryImpact', 'SubSubCategoryID': 'rep',
         'Sessions': 4, 'TaskEvaluations': 3, 'TaskCompletions': 2},
        {'AgentId': 'a1', 'MetricDate': D2, 'SourceDataset': 'CoworkValue', 'SubSubCategoryID': 'kb', 'Sessions': 9},
    ]
    export = [  # replaced by the view on a1-D2; the only use-case source for a2
        {'AgentId': 'a1', 'MetricDate': D2, 'PersonId': 'p1', 'UseCaseId': 'kb', 'UseCaseAttributedSessions': 7},
        {'AgentId': 'a2', 'MetricDate': D1, 'PersonId': 'p1', 'UseCaseId': 'draft', 'UseCaseAttributedSessions': 2},
    ]
    usecase_dim = [{'UseCaseId': 'draft', 'UseCaseName': 'Draft a document'}]
    # a1-D1 has use cases, so its agent sessions aren't added; a3 has none, so its sessions count:
    # per person, the larger of billed and conversational sessions.
    agent_day = [{'AgentId': 'a1', 'MetricDate': D1, 'PersonId': 'p1', 'Conversational_agent_sessions': 30},
                 {'AgentId': 'a3', 'MetricDate': D2, 'PersonId': 'p1', 'Conversational_agent_sessions': 2},
                 {'AgentId': 'a3', 'MetricDate': D2, 'PersonId': 'p2', 'Conversational_agent_sessions': 1}]
    billed = [{'AgentId': 'a3', 'MetricDate': D2, 'PersonId': 'p2', 'AgentSessions': 4}]
    dim = [{'AgentId': 'a1', 'AgentName': 'Contoso Helper'}, {'AgentId': 'a3', 'AgentName': 'Sales report bot'},
           {'AgentId': 'a4', 'AgentName': 'Idle bot'}]

    agents, activity = agent_job_inputs(dim, TAXONOMY, view, impact, agent_day, billed, usecase_dim, export)
    jobs = agent_job_rows(agents)
    assert [(r['Agent_Key'], r['Job_Type'], r['Job_Basis'], r['Is_Primary'], r['Source']) for r in jobs] == [
        ('a1', JOB_INSIGHT, 'behaviour', True, 'A365'), ('a1', JOB_ANSWER, 'behaviour', False, 'A365'),
        ('a2', JOB_ASSIST, 'behaviour', True, 'A365'), ('a3', JOB_INSIGHT, 'name', True, 'A365'),
        ('a4', JOB_UNCLASSIFIED, None, True, 'A365')]
    assert _units(output_rows(activity, jobs)) == {
        (D1, 'a1', JOB_ANSWER): (2.0, 2.0, 1.0),
        # The Other use case has no behaviour but its session still counts, under the first conversational job.
        (D1, 'a1', JOB_INSIGHT): (1.0, None, None),
        (D2, 'a1', JOB_INSIGHT): (4.0, 3.0, 2.0),
        (D1, 'a2', JOB_ASSIST): (2.0, None, None),
        (D2, 'a3', JOB_INSIGHT): (6.0, None, None),
    }


def test_empty_tables_give_no_rows():
    assert agent_job_inputs() == ([], [])


def _definitions(path):
    text = path.read_text(encoding='utf-8')
    for node in ast.parse(text).body:
        if isinstance(node, (ast.Assign, ast.AnnAssign, ast.FunctionDef, ast.ClassDef)):
            yield ast.get_source_segment(text, node)


def test_notebook_embeds_agent_job_and_writes_its_tables():
    notebook = json.loads((ROOT / 'fabric' / 'notebooks' / 'DataHub_A365_Core_Processor.ipynb').read_text('utf-8'))
    code = '\n'.join(''.join(c['source']) for c in notebook['cells'] if c['cell_type'] == 'code')
    missing = [d.splitlines()[0] for d in _definitions(ROOT / 'core' / 'valuelens_core' / 'agent_job.py')
               if d not in code]
    assert not missing, f'agent_job.py drifted from the A365 notebook: {missing}'
    assert 'agent_job_inputs(' in code and 'output_rows(job_activity, job_rows)' in code
