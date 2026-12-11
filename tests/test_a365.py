from datetime import date

import pytest

from valuelens_core.a365 import (
    EXPORTS, OUTPUTS, PERSON_MAP_COLUMNS, apply_plan, build_person_map, column_plan, merge_history, norm,
    raw_tables, reconcile_kinds, sanitise, to_number,
)

# Headers as the Viva Insights connector returns them for a large tenant's exports.
COWORK_HEADERS = ['PersonId', 'MetricDate', 'Cowork AI credits consumed (Cowork value)', 'Cowork scheduled tasks',
                  'Cowork tasks completed', 'Cowork total cost', 'Cowork user-initiated tasks',
                  'Is active in Microsoft 365 Copilot Cowork', 'PeopleHistoricalId']


def test_sanitise_matches_dataflow_rules_and_is_idempotent():
    assert sanitise('Copilot Chat "Ask and find" prompts') == 'Copilot_Chat_Ask_and_find_prompts'
    assert sanitise('Cowork AI credits consumed (Cowork value)') == 'Cowork_AI_credits_consumed_Cowork_value'
    assert sanitise(sanitise('Returning user (prior 7 days)')) == sanitise('Returning user (prior 7 days)')
    # Names the Lakehouse writer produced differ only in punctuation, so they still match.
    assert norm('Returning_user__prior_7_days_') == norm('Returning user (prior 7 days)')


def test_raw_tables_follow_exports_and_have_unique_names():
    tables = raw_tables()
    assert len({t[0] for t in tables}) == len(tables)
    assert raw_tables({'m365'}) == [('a365_raw_m365_person', None, 'm365')]
    assert all(EXPORTS[k]['required'] for k in ('m365', 'agent365'))
    assert {o['source'] for o in OUTPUTS.values()} <= {t[0] for t in tables}


def test_plan_declares_aliases_and_infers_the_rest():
    raw = [sanitise(h) for h in COWORK_HEADERS]
    plan = column_plan('a365_cowork_person_day', raw)
    by_name = {p['name']: p for p in plan}
    assert by_name['Cowork_AI_credits_consumed']['source'] == 'Cowork_AI_credits_consumed_Cowork_value'
    assert by_name['MetricDate']['kind'] == 'date'
    assert by_name['Cowork_tasks_with_output']['source'] is None  # declared but absent: null column
    assert by_name['Cowork_tasks_completed']['kind'] == 'number'
    extra = [p for p in plan if p['kind'] == 'infer']
    assert [p['name'] for p in extra] == []
    plan = column_plan('a365_cowork_person_day', raw + ['Cowork tasks (new)', 'Cowork_tasks_new'])
    assert [p['name'] for p in plan if p['kind'] == 'infer'] == ['Cowork_tasks_new', 'Cowork_tasks_new_2']


def test_single_table_cowork_export_keys_people_by_entra_id():
    plan = column_plan('a365_cowork_person_day', ['UPN', 'EntraId', 'MetricDate', 'Cowork_tasks_completed'])
    assert {p['name']: p['source'] for p in plan}['PersonId'] == 'EntraId'
    _, out = apply_plan('a365_cowork_person_day', plan,
                        [{'UPN': 'a@x', 'EntraId': 'e1', 'MetricDate': '2026-01-05', 'Cowork_tasks_completed': '2'}])
    assert [r['PersonId'] for r in out] == ['e1']


def test_apply_plan_types_values_dedupes_and_drops_undated_rows():
    raw = ['PersonId', 'MetricDate', 'Cowork_tasks_completed', 'Phase', 'Flag', 'PeopleHistoricalId']
    rows = [
        {'PersonId': 'p1', 'MetricDate': '2026-01-05', 'Cowork_tasks_completed': '3', 'Phase': 'Habitual', 'Flag': 'true'},
        {'PersonId': 'p1', 'MetricDate': '2026-01-05T00:00:00', 'Cowork_tasks_completed': '4', 'Phase': 'Novice', 'Flag': 'False'},
        {'PersonId': 'p2', 'MetricDate': '', 'Cowork_tasks_completed': '1', 'Phase': 'x', 'Flag': '1'},
        {'PersonId': ' ', 'MetricDate': '2026-01-05', 'Cowork_tasks_completed': '1', 'Phase': 'x', 'Flag': '1'},
    ]
    plan, out = apply_plan('a365_cowork_person_day', column_plan('a365_cowork_person_day', raw), rows)
    kinds = {p['name']: p['kind'] for p in plan}
    assert kinds['Phase'] == 'text' and kinds['Flag'] == 'number'
    assert out == [{**{p['name']: None for p in plan}, 'PersonId': 'p1', 'MetricDate': date(2026, 1, 5),
                    'Cowork_tasks_completed': 4.0, 'Phase': 'Novice', 'Flag': 0.0}]


def test_numbers_accept_flags_and_reject_text():
    assert to_number(' 2.5 ') == 2.5 and to_number('TRUE') == 1.0 and to_number('') is None
    with pytest.raises(ValueError):
        to_number('Habitual')


def test_existing_table_types_win_over_inference():
    plan = [{'name': 'Extra', 'source': 'Extra', 'kind': 'infer'}, {'name': 'Cost', 'source': 'Cost', 'kind': 'number'}]
    assert reconcile_kinds(plan, {'extra': 'text'})[0]['kind'] == 'text'
    assert reconcile_kinds(plan, {})[0]['kind'] == 'infer'


def test_creator_identity_is_dropped_unless_identified():
    raw = ['AgentId', 'AgentName', 'CreatorName', 'CreatorType', 'StartDate']
    assert 'CreatorName' not in [p['name'] for p in column_plan('a365_agent_dim', raw)]
    assert 'CreatorName' in [p['name'] for p in column_plan('a365_agent_dim', raw, identified=True)]


def test_merge_replaces_snapshot_dates_and_keeps_older_history():
    old = [{'PersonId': 'p1', 'MetricDate': date(2026, 1, 1), 'v': 1}, {'PersonId': 'p1', 'MetricDate': date(2026, 1, 8), 'v': 1}]
    new = [{'PersonId': 'p2', 'MetricDate': date(2026, 1, 8), 'v': 2}]
    assert merge_history(old, new) == [old[0], new[0]]


def test_person_map_deidentified_uses_export_attributes():
    sightings = [
        {'PersonId': 'abc', 'PeopleHistoricalId': 'h1', 'FirstSeen': '2026-01-01', 'LastSeen': '2026-01-08'},
        {'PersonId': 'abc', 'PeopleHistoricalId': 'h2', 'FirstSeen': '2026-01-15', 'LastSeen': '2026-01-22', 'FunctionType': 'Sales'},
    ]
    people = [{'PeopleHistoricalId': 'h2', 'Organization': 'Finance', 'FunctionType': 'Ignored', 'IsCopilotLicensed': 'True'}]
    [row] = build_person_map(sightings, people)
    assert list(row) == PERSON_MAP_COLUMNS
    assert row == {'PersonId': 'abc', 'PeopleHistoricalId': 'h2', 'UPN_Normalized': None, 'MatchMethod': 'export_attributes',
                   'Organization': 'Finance', 'FunctionType': 'Sales', 'IsCopilotLicensed': 'True',
                   'FirstSeen': date(2026, 1, 1), 'LastSeen': date(2026, 1, 22)}


def test_person_map_takes_licence_from_m365_sightings_when_metadata_lacks_it():
    rows = build_person_map([
        {'PersonId': 'a', 'FirstSeen': '2026-01-01', 'LastSeen': '2026-01-01', 'IsCopilotLicensed': True},
        {'PersonId': 'b', 'FirstSeen': '2026-01-01', 'LastSeen': '2026-01-01', 'IsCopilotLicensed': None},
    ])
    assert [(r['PersonId'], r['IsCopilotLicensed']) for r in rows] == [('a', 'true'), ('b', None)]


def test_person_map_identified_links_by_upn():
    rows = build_person_map([
        {'PersonId': ' Ann@Contoso.test ', 'FirstSeen': '2026-01-01', 'LastSeen': '2026-01-01'},
        {'PersonId': 'b1', 'UserPrincipalName': 'Bob@contoso.test', 'FirstSeen': '2026-01-01', 'LastSeen': '2026-01-01'},
    ], identified=True)
    assert [(r['PersonId'], r['UPN_Normalized'], r['MatchMethod']) for r in rows] == [
        ('Ann@Contoso.test', 'ann@contoso.test', 'identified'), ('b1', 'bob@contoso.test', 'identified')]
    # A de-identified export never treats an id as a UPN.
    [row] = build_person_map([{'PersonId': 'x@y.test', 'FirstSeen': '2026-01-01', 'LastSeen': '2026-01-01'}])
    assert row['UPN_Normalized'] is None


def test_notebook_matches_generator_and_parses():
    import ast
    import importlib.util
    import json
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("a365_generator", root / "scripts" / "Update-A365-Core-Notebook.py")
    generator = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(generator)
    notebook = json.loads((root / "fabric" / "notebooks" / "DataHub_A365_Core_Processor.ipynb").read_text(encoding="utf-8"))
    assert notebook == generator.build_notebook()
    code = "".join("".join(c["source"]) + "\n" for c in notebook["cells"] if c["cell_type"] == "code")
    ast.parse(code)
    assert notebook["cells"][1]["metadata"]["tags"] == ["parameters"]
    # Fabric's RunNotebook job rejects a notebook without a language name.
    assert notebook["metadata"]["language_info"]["name"] == "python"

def test_installer_dataflow_lists_the_same_exports():
    import pathlib, re
    js = (pathlib.Path(__file__).resolve().parents[1] / 'installer' / 'src' / 'transform' / 'a365-dataflow.js').read_text('utf-8')
    exports = js.split('export const A365_EXPORTS')[1].split('\n};')[0]
    found = re.findall(r"\['(a365_raw_\w+)', (?:'(\w+)'|null)\]", exports)
    expected = [(t, c or '') for spec in EXPORTS.values() for t, c in spec['tables']]
    assert found == expected


def test_model_matches_generator_and_outputs():
    import importlib.util
    import json
    import re
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("a365_model", root / "scripts" / "Build-A365-Core-Model.py")
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    bim = json.loads((root / "fabric" / "Add A365 Core" / "model.bim").read_text(encoding="utf-8"))
    assert bim == builder.build_model()
    model = bim["model"]
    tables = {t["name"]: t for t in model["tables"]}
    for name, out in OUTPUTS.items():
        sourced = [c["name"] for c in tables[name]["columns"] if c.get("type") != "calculated"]
        assert sourced == [c["name"] for c in out["columns"]]
    assert ("a365_cowork_usecase_day", "SubSubCategoryID", "a365_task_taxonomy_dim", "SubSubCategoryID") in {
        (r["fromTable"], r["fromColumn"], r["toTable"], r["toColumn"]) for r in model["relationships"]}
    assert [c["name"] for c in tables["a365_person_map"]["columns"]] == PERSON_MAP_COLUMNS
    rels = {(r["fromTable"], r["fromColumn"], r["toTable"], r["toColumn"]) for r in model["relationships"]}
    assert ("a365_person_map", "UPN_Normalized", "Org Data", "PersonId_Normalized") in rels
    assert all((n, "PersonId", "a365_person_map", "PersonId") in rels for n, o in OUTPUTS.items() if o["kind"] == "fact")
    assert {e["name"] for e in model["expressions"]} == {"Fabric SQL Endpoint", "Lakehouse Name", "Min Group Size", "Hourly Rate"}
    # Row-type fields take bare type names; `type table [A = type text]` fails to parse in the M engine.
    m_sources = [p["source"]["expression"] for t in model["tables"] for p in t.get("partitions", []) if p["source"]["type"] == "m"]
    for src in m_sources:
        text = src if isinstance(src, str) else "\n".join(src)
        assert not re.search(r"type table \[[^\]]*= type ", text)
    # Every person-level measure is blanked below the minimum group size. Ratios of guarded measures
    # (no direct fact-column reads) and hidden helpers wrapped by a guarded measure inherit it.
    measures = [m for m in tables["A365 Measures"]["measures"]
                if m.get("displayFolder") not in (None, "Data quality") and not m["displayFolder"].startswith("Optional")
                and not m.get("isHidden") and re.search(r"'a365_\w+'\[", m["expression"])]
    assert len(measures) > 20 and all("[Min Group Size Value]" in m["expression"] for m in measures)
    # Optional-module tables load empty when absent, and ISO text dates become real dates.
    for name in builder.OPTIONAL:
        assert "otherwise #table(" in tables[name]["partitions"][0]["source"]["expression"]
    assert "Date.From(Text.Start(" in tables["agent_sessions"]["partitions"][0]["source"]["expression"]


def test_credit_limits_count_people_not_policy_pairs_and_do_not_imply_a_reset_cadence():
    import json
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    model = json.loads((root / "fabric" / "Add A365 Core" / "model.bim").read_text(encoding="utf-8"))["model"]
    measures = {m["name"]: m for t in model["tables"] for m in t.get("measures", [])}
    for name in ("Credit Users With a Limit", "Credit Users With Observed Exceedance"):
        expression = measures[name]["expression"]
        assert "DISTINCT(SELECTCOLUMNS(" in expression
        assert "\"@Person\", 'a365_consumption_person_day'[PersonId]" in expression
        assert "[Min Group Size Value]" in expression
        assert "NOT ISBLANK([@l]) && [@l] > 0" in expression
        assert "NOT ISBLANK('a365_consumption_person_day'[PersonId])" in expression
    exceedance = measures["Credit Users With Observed Exceedance"]
    assert "'a365_consumption_person_day'[MetricDate]" in exceedance["expression"]
    assert "IF(COUNTROWS(observations) > 0," in exceedance["expression"]
    assert "reset cadence is not supplied" in exceedance["description"]
    assert not {"Credit Allowance Used", "Credit Limit Breach Rate", "People Under a Credit Limit", "People Over a Credit Limit"} & measures.keys()
    assert measures["Blended Credit Rate"]["expression"] == "DIVIDE([Credits Cost (USD)], [Credits Used])"
    assert "SUM('a365_consumption_person_day'[Cost_in_USD])" in measures["Credits Cost (USD)"]["expression"]

def test_template_matches_generator_and_model():
    import importlib.util
    import json
    import zipfile
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("a365_template", root / "scripts" / "Build-A365-Core-Template.py")
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    with zipfile.ZipFile(builder.OUT_PBIT) as committed:
        files = {n[len("Report/"):]: committed.read(n) for n in committed.namelist() if n.startswith("Report/")}
        schema = json.loads(committed.read("DataModelSchema").decode("utf-16-le"))
    with zipfile.ZipFile(builder.BASE_PBIT) as base:
        assert files == builder.report_files(base)
    expressions = {e["name"]: e["expression"] for e in schema["model"]["expressions"]}
    assert all(str(expressions[p]).startswith("null meta") for p in builder.PROMPTED)
    pages = json.loads(files["definition/pages/pages.json"])["pageOrder"]
    assert pages == [p["name"] for p in builder.PAGES] and pages[0] == "overview" and pages[-1] == "guide"
    assert {"adoption", "value", "agents", "policies"} <= set(pages)
    fields = {(t["name"], o["name"]) for t in schema["model"]["tables"] for o in t.get("columns", []) + t.get("measures", [])}
    def refs(node):
        if isinstance(node, dict):
            for kind in ("Measure", "Column"):
                if isinstance(node.get(kind), dict) and "Property" in node[kind]:
                    yield node[kind]["Expression"]["SourceRef"]["Entity"], node[kind]["Property"]
            for v in node.values():
                yield from refs(v)
        elif isinstance(node, list):
            for v in node:
                yield from refs(v)
    used = {r for n, d in files.items() if n.endswith("visual.json") for r in refs(json.loads(d))}
    assert len(used) > 40 and used <= fields, used - fields

def test_m365_interactions_emit_one_row_per_action_with_stable_keys():
    from valuelens_core.a365 import INTERACTION_COLUMNS, m365_interactions
    row = {'PersonId': 'p1', 'MetricDate': '2026-11-02', 'Total_Copilot_active_days': 2, 'Copilot_Enabled_User': 1,
           'Copilot_Chat_prompts_submitted': 5, 'Copilot_Chat_prompts_submitted_in_Microsoft_365_Copilot_app': 5,
           'Copilot_Chat_Ask_and_find_prompts': 2, 'Copilot_actions_taken_in_Teams': 3,
           'Intelligent_recap_actions_taken': 1, 'Copilot_Chat_prompts_submitted_in_Edge_without_Copilot_license': 1}
    rows = m365_interactions(row)
    assert len(rows) == 5 + 3 + 1
    assert {r['InteractionDate'] for r in rows} == {date(2026, 11, 2), date(2026, 11, 3)}
    assert all(set(r) == {c for c, _ in INTERACTION_COLUMNS} for r in rows)
    assert len({r['Message_Key'] for r in rows}) == len(rows)
    assert [r['Message_Key'] for r in m365_interactions(row)] == [r['Message_Key'] for r in rows]
    teams = [r['Behavior_Enriched_Full'] for r in rows if r['AppHost'] == 'Microsoft Teams']
    assert sorted(teams) == ['Meeting Prep', 'Teams Messaging', 'Teams Messaging']
    assert [r['License_Status'] for r in rows if r['AppHost'] == 'Microsoft Edge'] == ['Unlicensed']


def test_build_interactions_caps_agent_sessions_and_splits_cowork_tasks():
    from valuelens_core.a365 import build_interactions
    billed = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': '2026-12-02', 'ServiceName': 'Scout',
               'Model': 'claude-opus', 'AgentSessions': 80}]
    convo = [{'PersonId': 'p1', 'AgentId': 'a2', 'MetricDate': '2026-12-02', 'Conversational_agent_sessions': 2}]
    cowork = [{'PersonId': 'p1', 'MetricDate': '2026-12-03', 'Cowork_tasks_completed': 4,
               'Cowork_tasks_with_output': 1, 'Cowork_tasks_with_plugin_usage': 1}]
    dim = [{'AgentId': 'a2', 'AgentName': 'Sales helper', 'CreatorType': 'User', 'PublishingSource': 'Copilot Studio'}]
    rows = list(build_interactions([], convo, billed, cowork, dim, [{'PersonId': 'p1', 'Organization': 'Org A'}],
                                   max_agent_sessions=10))
    scout = [r for r in rows if r['AgentId'] == 'a1']
    assert len(scout) == 10 and scout[0]['AppHost'] == 'Microsoft Scout'
    assert scout[0]['Session_Model_Tier'] == 'Frontier (premium cost)'
    studio = [r for r in rows if r['AgentId'] == 'a2']
    assert [(r['AppHost'], r['Behavior_Enriched_Full'], r['Agent_Type']) for r in studio] == \
        [('Copilot Studio', 'Sales & Customer', 'Published by your organisation')] * 2
    cw = [r for r in rows if r['Is_Cowork']]
    assert [r['Cowork_Task_Category'] for r in cw] == ['Document & content creation', 'Analysis & Research',
                                                        'General assistance / Other', 'General assistance / Other']
    assert {r['Agent_Filter_Normalized'] for r in cw} == {'Cowork'} and cw[0]['Organization'] == 'Org A'
    assert {r['License_Status'] for r in rows} == {'Unlicensed'}
    licensed = build_interactions([], [], [], cowork, [], [{'PersonId': 'p1', 'IsCopilotLicensed': 'true'}])
    assert {r['License_Status'] for r in licensed} == {'M365 Copilot Licensed'}


def test_build_interactions_adds_one_code_session_per_active_github_day():
    from valuelens_core.a365 import build_interactions
    github = [{'PersonId': 'p1', 'MetricDate': '2026-12-02', 'User_initiated_chat_requests': 900,
               'Code_completions_accepted': 40},
              {'PersonId': 'p1', 'MetricDate': '2026-12-03', 'Code_completions_suggested': 5},
              {'PersonId': 'p2', 'MetricDate': '2026-12-02', 'Agent_adoption': 1}]
    rows = list(build_interactions([], [], [], [], [], [{'PersonId': 'p1', 'Organization': 'Org A'}],
                                   github_rows=github))
    assert [(r['Audit_UserId'], r['Agent_Filter_Normalized'], r['AppHost'], r['Behavior_Enriched_Full'])
            for r in rows] == [('p1', 'Code', 'GitHub Copilot', 'Code Writing'),
                               ('p2', 'Code', 'GitHub Copilot', 'Code Writing')]
    assert not any(r['Is_Agent_Activity'] or r['Is_Cowork'] for r in rows) and rows[0]['Organization'] == 'Org A'

def test_full_template_builder_routes_a365_tables_and_is_current():
    import importlib.util
    import zipfile
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location('build_full', root / 'scripts' / 'Build-A365-Full-Template.py')
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    base = builder.BASE.read_bytes()
    rebuilt = builder.build(base)
    model = builder.model_of(rebuilt)
    names = {e['name']: builder.text_of(e['expression']) for e in model['expressions']}
    assert builder.PARAMETER in names and 'A365Source' in names
    assert 'A365Source' in names['FabricTable'] and 'A365Source' in names['GetTable']
    partitions = [builder.text_of(p['source'].get('expression', '')) for t in model['tables'] for p in t['partitions']]
    assert sum(text.count('(A365Enabled or List.Contains') for text in partitions) >= 4
    with zipfile.ZipFile(builder.io.BytesIO(base)) as old, zipfile.ZipFile(builder.io.BytesIO(rebuilt)) as new:
        assert old.namelist() == new.namelist()
        assert all(old.read(n) == new.read(n) for n in old.namelist() if n != 'DataModelSchema')
    with pytest.raises(ValueError):
        builder.build(rebuilt)
    assert builder.main(['--check']) == 0
    assert "'19000107', [InteractionDate]" in builder.ROUTES['copilot_interactions_curated'][1]
    assert 'GROUP BY' in builder.ROUTES['viva_credits_weekly'][1]
    assert builder.ROUTES['agents_365'][0] == ['a365_agent_dim']
    measures = {m['name']: builder.text_of(m['expression']) for t in model['tables'] for m in t.get('measures', [])}
    assert '_LatestFullSaturday' in measures['Complete Week (Audit)']
    assert '[Complete Week (Audit)] = 1' in measures['Activity per User per Week']
    assert 'Sun–Sat' in measures['Audit Data Through Note']


def test_a365_weeks_start_on_sunday_and_m365_days_fill_weekdays_first():
    from valuelens_core.a365 import _week_start, m365_interactions
    assert _week_start(date(2026, 11, 1)) == date(2026, 11, 1)
    assert _week_start(date(2026, 11, 7)) == date(2026, 11, 1)
    assert _week_start(date(2026, 11, 8)) == date(2026, 11, 8)
    row = {'PersonId': 'p1', 'MetricDate': '2026-11-01', 'Total_Copilot_active_days': 2,
           'Copilot_Chat_prompts_submitted': 4, 'Copilot_Chat_prompts_submitted_in_Microsoft_365_Copilot_app': 4}
    rows = m365_interactions(row)
    assert {r['InteractionDate'] for r in rows} == {date(2026, 11, 2), date(2026, 11, 3)}
    assert {r['WeekStart'] for r in rows} == {date(2026, 11, 1)}


def test_usecase_csv_files_pick_row_level_files_only():
    from valuelens_core.a365 import usecase_csv_files
    names = ['A365TaskCategoryMetadata.csv', 'A365CategoryImpact_sessions_2026-10-13_2026-12-10.csv',
             'A365CategoryImpact_daily_totals_2026-10-13.csv', 'CoworkUseCaseActivityView_2026-10-23_2026-12-08.csv',
             'CoworkUseCaseActivityView_assisted_by_usecase_day_2026-10-23.csv', 'README.md',
             'CoworkAndAgentUseCaseActivityView_2026-10-13_2026-12-10.csv']
    assert usecase_csv_files(names) == {
        'a365_raw_usecase_activity': ['CoworkAndAgentUseCaseActivityView_2026-10-13_2026-12-10.csv'],
        'a365_raw_agent_impact': ['A365CategoryImpact_sessions_2026-10-13_2026-12-10.csv'],
        'a365_raw_cowork_usecase': ['CoworkUseCaseActivityView_2026-10-23_2026-12-08.csv'],
        'a365_raw_task_taxonomy': ['A365TaskCategoryMetadata.csv']}


def test_usecase_rows_without_person_survive_and_taxonomy_ids_stay_text():
    plan = column_plan('a365_agent_impact_session', ['AgentId', 'StartTime', 'SessionId', 'SubSubCategoryID'])
    _, rows = apply_plan('a365_agent_impact_session', plan, [
        {'AgentId': 'a1', 'StartTime': '2026-10-13T11:45:07', 'SessionId': 's1', 'SubSubCategoryID': '25.06.01.06'},
        {'AgentId': 'a1', 'StartTime': '2026-10-13T11:45:07', 'SessionId': 's1', 'SubSubCategoryID': '25.06.01.06'},
        {'AgentId': 'a1', 'StartTime': '2026-10-13T12:00:00', 'SessionId': 's1', 'SubSubCategoryID': '25.06.01.06'}])
    assert len(rows) == 2 and rows[0]['PersonId'] is None and rows[0]['MetricDate'] == date(2026, 10, 13)
    tax = {c['name']: c['kind'] for c in OUTPUTS['a365_task_taxonomy_dim']['columns']}
    assert all(tax[c] == 'text' for c in ('SubSubCategoryID', 'DomainID', 'CategoryID', 'SubcategoryID'))


def test_split_counts_and_taxonomy_behaviour():
    from valuelens_core.a365 import is_classified, split_counts, taxonomy_behaviour
    assert split_counts(7, [('a', 3), ('b', 1), ('c', 0)]) == [('a', 5), ('b', 2)]
    assert split_counts(0, [('a', 1)]) == [] and split_counts(3, []) == []
    other = {'SubSubCategoryID': '00.00.00.00', 'Domain': 'Other', 'Category': 'Other', 'UseCaseName': 'Other'}
    assert not is_classified(other) and taxonomy_behaviour(other) == 'General Assistance'
    assert taxonomy_behaviour({'UseCaseName': 'Prepare meeting agenda', 'Domain': 'Productivity'}) == 'Meeting Prep'


def test_cowork_interactions_follow_use_case_mix():
    from valuelens_core.a365 import build_interactions
    taxonomy = [{'SubSubCategoryID': '01.01.01.01', 'Domain': 'Sales', 'Category': 'Pipeline reporting',
                 'UseCaseName': 'Build a sales dashboard'},
                {'SubSubCategoryID': '00.00.00.00', 'Domain': 'Other', 'Category': 'Other', 'UseCaseName': 'Other'}]
    cowork = [{'PersonId': 'p1', 'MetricDate': date(2026, 10, 23), 'Cowork_tasks_completed': 4}]
    usecases = [{'PersonId': 'p1', 'MetricDate': date(2026, 10, 23), 'SubSubCategoryID': '01.01.01.01', 'UseCaseSessions': 3},
                {'PersonId': 'p1', 'MetricDate': date(2026, 10, 23), 'SubSubCategoryID': '00.00.00.00', 'UseCaseSessions': 1}]
    rows = list(build_interactions([], [], [], cowork, [], [], taxonomy_rows=taxonomy, cowork_usecase_rows=usecases))
    cats = sorted((r['Cowork_Task_Category'], r['Work_Weight_Grade']) for r in rows)
    assert len(rows) == 4
    assert cats.count(('Pipeline reporting', 'Strong fit')) == 3
    assert sum(1 for c in cats if c[1] == 'Worth a look') == 1
    # Without the use-case export, Cowork tasks are still modelled.
    assert len(list(build_interactions([], [], [], cowork, [], []))) == 4

def test_use_case_hours_follow_taxonomy_and_completion():
    from valuelens_core.a365 import build_interactions
    day = date(2026, 10, 23)
    taxonomy = [{'SubSubCategoryID': '01.01.01.01', 'Domain': 'Sales', 'Category': 'Pipeline reporting',
                 'UseCaseName': 'Build a sales dashboard', 'HumanMinutesPerUseCase': 120,
                 'AIMaxPerUseCase_AllAgents': 0.5, 'AIMaxPerUseCase_Cowork': 0.25},
                {'SubSubCategoryID': '00.00.00.00', 'Domain': 'Other', 'Category': 'Other', 'UseCaseName': 'Other',
                 'HumanMinutesPerUseCase': 60}]
    # Cowork: 120 min x 0.25 Cowork share x 0.8 mean success rate = 0.4 h; Other is never valued.
    cowork = [{'PersonId': 'p1', 'MetricDate': day, 'Cowork_tasks_completed': 2}]
    cowork_uc = [{'PersonId': 'p1', 'MetricDate': day, 'SubSubCategoryID': '01.01.01.01', 'SuccessRate': 0.8},
                 {'PersonId': 'p1', 'MetricDate': day, 'SubSubCategoryID': '00.00.00.00', 'SuccessRate': 1}]
    rows = list(build_interactions([], [], [], cowork, [], [], taxonomy_rows=taxonomy, cowork_usecase_rows=cowork_uc))
    assert sorted(r['UseCase_Hours'] for r in rows) == [0.0, pytest.approx(0.4)]
    assert {r['UseCase_Name'] for r in rows} == {'Build a sales dashboard', 'Other'}
    # Agents: 120 min x 0.5 all-agents share x 1 of 2 sessions completed = 0.5 h.
    agent = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': day, 'Conversational_agent_sessions': 2}]
    impact = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': day, 'SubSubCategoryID': '01.01.01.01',
               'AgentSessions': 1, 'AgentTaskCompletions': c, 'AgentTaskEvaluations': 1} for c in (1, 0)]
    rows = list(build_interactions([], agent, [], [], [], [], taxonomy_rows=taxonomy, agent_impact_rows=impact))
    assert [r['UseCase_Hours'] for r in rows] == [pytest.approx(0.5)] * 2
    # The Agent 365 export's use cases, valued from its own use-case dimension: no rate, so all completed.
    export = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': day, 'UseCaseId': 'u9', 'UseCaseAttributedSessions': 2}]
    dim = [{'UseCaseId': 'u9', 'UseCaseName': 'Triage tickets', 'Category': 'Service desk', 'HumanMinutesPerUseCase': 30}]
    rows = list(build_interactions([], agent, [], [], [], [], agent_usecase_rows=export, usecase_dim_rows=dim))
    assert [(r['Task_Breakdown_Category'], r['UseCase_Hours']) for r in rows] == [('Service desk', 0.5)] * 2
    # No minutes for the use case, or no use-case data: hours stay blank, so the behaviour basis applies.
    rows = list(build_interactions([], agent, [], [], [], [], agent_usecase_rows=export))
    assert [r['UseCase_Hours'] for r in rows] == [None, None]
    assert {r['UseCase_Hours'] for r in build_interactions([], agent, [], cowork, [], [])} == {None}


def test_app_model_values_use_cases_and_the_app_mirrors_it():
    import importlib.util
    import json
    import zipfile
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location('app_model', root / 'scripts' / 'Build-A365-App-Model.py')
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    with zipfile.ZipFile(builder.OUT) as z:
        model = json.loads(z.read('DataModelSchema').decode('utf-16-le').lstrip('\ufeff'))['model']
    table = next(t for t in model['tables'] if t['name'] == builder.AUDIT_TABLE)
    measures = {m['name']: builder.full.text_of(m['expression']) for m in table['measures']}
    assert measures['Expert Equivalent Hours'] == builder.EXPERT_HOURS
    assert measures[builder.USECASE_HOURS].endswith('[Use Case Hours])')
    assert {'Use Case Id', 'Use Case Name', 'Use Case Hours'} <= {c['name'] for c in table['columns']}
    assert '{"Use Case Hours", type number}' in builder.full.text_of(table['partitions'][0]['source']['expression'])
    ts = (root / 'app' / 'src' / 'queries' / 'assumptions' / 'hours-measures.ts').read_text(encoding='utf-8')
    assert 'A365_EXPERT_EQUIVALENT_HOURS = String.raw`\n' + builder.EXPERT_HOURS + '\n`' in ts.replace('\r\n', '\n')
