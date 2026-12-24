from datetime import date
import json
import pytest

from valuelens_core.a365 import (
    BEHAVIOURS, EXPORTS, OUTPUTS, PERSON_MAP_COLUMNS, apply_plan, build_person_map, column_plan, merge_history,
    norm, raw_tables, reconcile_kinds, sanitise, to_number,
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


def test_session_export_rolls_up_sessions_and_keeps_declared_columns_only():
    raw = ['PersonId', 'SessionId', 'MetricDate', 'ServiceId', 'ServiceName', 'SpendingPolicyId', 'TenantCurrencyCode',
           'ResourceId', 'AgentEntraId', 'AgentBlueprintId', 'EnvironmentId', 'UserGroupId', 'UserLimit',
           'TotalCreditsConsumed', 'BillableCreditsConsumed', 'NonBillableCreditsConsumed', 'OverageCreditsConsumed',
           'CostInUSD']
    base = {'PersonId': 'p1', 'MetricDate': '2026-12-01', 'ServiceId': 's1', 'ServiceName': 'Cowork',
            'SpendingPolicyId': 'pol', 'TenantCurrencyCode': 'USD', 'AgentEntraId': 'a1', 'EnvironmentId': None,
            'ResourceId': None, 'TotalCreditsConsumed': '10', 'BillableCreditsConsumed': '8',
            'NonBillableCreditsConsumed': '2', 'OverageCreditsConsumed': '0', 'CostInUSD': '0.08'}
    rows = [dict(base, SessionId='x1'), dict(base, SessionId='x1', CostInUSD='0.02'), dict(base, SessionId='x2'),
            dict(base, SessionId='x3', AgentEntraId='a2'), dict(base, SessionId='x4', MetricDate='')]
    plan = column_plan('a365_session_cost_day', raw)
    assert {p['name']: p['source'] for p in plan}['AgentId'] == 'AgentEntraId'
    assert 'TenantCurrencyCode' not in {p['name'] for p in plan}
    _, out = apply_plan('a365_session_cost_day', plan, rows)
    names = [c['name'] for c in OUTPUTS['a365_session_cost_day']['columns']]
    assert all(list(r) == names for r in out)
    by_agent = {r['AgentId']: r for r in out}
    assert (by_agent['a1']['Sessions'], by_agent['a1']['TotalCreditsConsumed']) == (2.0, 30.0)
    assert round(by_agent['a1']['CostInUSD'], 2) == 0.18 and by_agent['a1']['ServiceName'] == 'Cowork'
    assert by_agent['a2']['Sessions'] == 1.0 and len(out) == 2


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
    assert ("a365_agent_usecase_person_day", "UseCaseId", "a365_usecase_dim", "UseCaseId") in {
        (r["fromTable"], r["fromColumn"], r["toTable"], r["toColumn"]) for r in model["relationships"]}
    assert not {"a365_task_taxonomy_dim", "a365_usecase_activity_day", "a365_agent_impact_session",
                "a365_cowork_usecase_day"} & tables.keys()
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

def test_m365_interactions_emit_one_row_per_activity_with_stable_keys():
    from valuelens_core.a365 import INTERACTION_COLUMNS, m365_interactions
    row = {'PersonId': 'p1', 'MetricDate': '2026-11-02', 'Total_Copilot_active_days': 2, 'Copilot_Enabled_User': 1,
           'Copilot_Chat_prompts_submitted': 5, 'Copilot_Chat_prompts_submitted_in_Microsoft_365_Copilot_app': 5,
           'Copilot_Chat_Ask_and_find_prompts': 2, 'Copilot_actions_taken_in_Teams': 3, 'Total_Copilot_actions_taken': 8,
           'Intelligent_recap_actions_taken': 1, 'Compose_chat_message_actions_taken_using_Copilot_in_Teams': 1,
           'Total_Meeting_hours_summarized_or_recapped_by_Copilot': 0.5,
           'Copilot_Chat_prompts_submitted_in_Edge_without_Copilot_license': 1}
    rows = m365_interactions(row)
    assert len(rows) == 8 + 1
    assert {r['InteractionDate'] for r in rows} == {date(2026, 11, 2), date(2026, 11, 3)}
    assert all(set(r) == {c for c, _ in INTERACTION_COLUMNS} for r in rows)
    assert len({r['Message_Key'] for r in rows}) == len(rows)
    assert [r['Message_Key'] for r in m365_interactions(row)] == [r['Message_Key'] for r in rows]
    chat = sorted(r['Behavior_Enriched_Full'] for r in rows if r['AppHost'] == 'Microsoft365Chat')
    assert chat == ['Chat: Ask and find'] * 2 + ['Chat: Other prompts'] * 3
    teams = {r['Behavior_Enriched_Full']: r['Meeting_Hours'] for r in rows if r['AppHost'] == 'Microsoft Teams'}
    assert teams == {'Other Copilot actions': None, 'Teams: Compose a message': None, 'Teams: Meeting recap': 0.5}
    assert [r['License_Status'] for r in rows if r['AppHost'] == 'Microsoft Edge'] == ['Unlicensed']


def test_m365_rows_reproduce_copilot_assisted_hours():
    from valuelens_core.a365 import COPILOT_MINUTES, OTHER_ACTIONS, m365_plan
    # Copilot assisted hours: meeting hours recapped + 6 minutes per chat prompt and named feature action.
    row = {'PersonId': 'p1', 'MetricDate': '2026-11-02', 'Copilot_Enabled_User': 1, 'Total_Copilot_actions_taken': 20,
           'Copilot_Chat_prompts_submitted': 10, 'Copilot_Chat_prompts_submitted_in_Teams': 4,
           'Copilot_Chat_prompts_submitted_in_Microsoft_365_Copilot_app': 6, 'Copilot_Chat_Draft_and_brainstorm_prompts': 3,
           'Chat_Copilot_in_Word_prompts_submitted': 2, 'Draft_Word_document_actions_taken_using_Copilot': 1,
           'Intelligent_recap_actions_taken': 2, 'Summarize_meeting_actions_taken_using_Copilot_in_Teams': 1,
           'Total_Meeting_hours_summarized_or_recapped_by_Copilot': 1.5, 'Copilot_assisted_hours': 2.8}
    plan = m365_plan(row)
    hours = sum(n * (h if h is not None else 0 if b == OTHER_ACTIONS else COPILOT_MINUTES / 60)
                for _, b, _, _, n, h in plan)
    assert hours == pytest.approx(row['Copilot_assisted_hours'])
    assert sum(n for *_, n, _ in plan) == 20
    # Meeting hours with no recap actions still count, on one recap row.
    lone = m365_plan({'Total_Meeting_hours_summarized_or_recapped_by_Copilot': 2})
    assert [(b, n, h) for _, b, _, _, n, h in lone] == [('Teams: Meeting recap', 1, 2)]


def test_value_rows_time_copilot_by_band_and_leave_agents_to_agent_365():
    from valuelens_core.a365 import (AGENT_NO_USE_CASE, AGENT_USE_CASE, BEHAVIOURS, COPILOT_BANDS, COWORK_TASK,
                                     MEETING_RECAPS, OTHER_ACTIONS, TIME_BANDS, value_rows)
    rows = {r['Behavior']: r for r in value_rows()}
    unbanded = {AGENT_USE_CASE, AGENT_NO_USE_CASE, COWORK_TASK, OTHER_ACTIONS, 'Code Writing'} | {b for _, b in MEETING_RECAPS}
    assert set(COPILOT_BANDS) == set(BEHAVIOURS) - unbanded
    assert set(COPILOT_BANDS.values()) <= set(TIME_BANDS)
    ask = rows['Chat: Ask and find']
    assert (ask['Min Low'], ask['Min Typical'], ask['Min High']) == (8, 18, 25)
    assert ask['Primary Source'].startswith('Enterprise Searching: McKinsey')
    assert rows['Word: Draft a document']['Min Typical'] == 42 and rows['Outlook: Draft an email']['Min Typical'] == 8
    assert 'Teams: Meeting recap' not in rows and 'Code Writing' not in rows
    for behaviour in (AGENT_USE_CASE, AGENT_NO_USE_CASE, COWORK_TASK, OTHER_ACTIONS):
        assert (rows[behaviour]['Min Low'], rows[behaviour]['Min Typical'], rows[behaviour]['Min High']) == (0, 0, 0)
    assert rows['Cowork task']['Category'] == 'Cowork tasks' and rows['Agent use case']['Category'] == 'Agent use cases'
    assert all(r['Category'] == BEHAVIOURS[b][3] for b, r in rows.items())


def test_usecase_value_rows_apply_agent_365_per_use_case():
    from valuelens_core.a365 import USECASE_VALUE_COLUMNS, cowork_rate, usecase_value_rows
    meta = [{'UseCaseId': 'u1', 'UseCaseName': 'Triage', 'Domain': 'IT', 'HumanMinutes': 240, 'AIMaxAgents': 0.5,
             'AIMaxCowork': 0.75, 'HourlyWage': 40},
            {'UseCaseId': 'u2', 'UseCaseName': 'Draft', 'Domain': 'Sales', 'HumanMinutes': '120', 'AIMaxAgents': 0.25,
             'AIMaxCowork': 0.5, 'HourlyWage': 60},
            {'UseCaseId': '00.00.00.00', 'UseCaseName': 'Other', 'HumanMinutes': 0, 'AIMaxAgents': 0,
             'AIMaxCowork': 0, 'HourlyWage': 0}]
    agents = [{'UseCaseId': 'u1', 'Sessions': 10, 'Completions': 4}, {'UseCaseId': 'u2', 'Sessions': 5, 'Completions': None},
              {'UseCaseId': '00.00.00.00', 'Sessions': 2, 'Completions': 3}]
    rows = {r['UseCaseId']: r for r in usecase_value_rows(meta, agents, {'Sessions': 22, 'Completions': 8},
                                                          [{'UseCaseId': 'u1', 'Tasks': 3}, {'UseCaseId': 'u2', 'Tasks': 1}])}
    assert all(set(r) == {c for c, _ in USECASE_VALUE_COLUMNS} for r in rows.values())
    u1, u2 = rows['u1'], rows['u2']
    # Hours = completion x minutes / 60 x AI contribution. Completions can exceed sessions, as in Agent 365.
    assert (u1['CompletionRate'], u1['CompletionSource']) == (0.4, 'Measured')
    assert rows['00.00.00.00']['CompletionRate'] == 1.5
    assert u1['AgentHoursPerSession'] == pytest.approx(0.4 * 4 * 0.5)
    assert u1['AgentValuePerSession'] == pytest.approx(0.8 * 40)
    # A suppressed use case takes the rate of the suppressed rest: (8 - 4 - 3) / (22 - 10 - 2).
    assert (u2['CompletionRate'], u2['CompletionSource']) == (pytest.approx(0.1), 'Smaller use cases')
    assert u2['AgentHoursPerSession'] == pytest.approx(0.1 * 2 * 0.25)
    # With nothing suppressed, it falls back to the tenant's rate.
    tenant = usecase_value_rows(meta[:2], agents[:1], {'Sessions': 10, 'Completions': 4}, [])
    assert (tenant[1]['CompletionRate'], tenant[1]['CompletionSource']) == (0.4, 'Tenant')
    assert u1['CoworkHoursPerTask'] == pytest.approx(3.0) and u2['CoworkValuePerTask'] == pytest.approx(60.0)
    assert rows['00.00.00.00']['AgentHoursPerSession'] == 0 and rows['00.00.00.00']['CoworkHoursPerTask'] == 0
    hours, value = cowork_rate(list(rows.values()))
    assert hours == pytest.approx((3 * 3.0 + 1 * 1.0) / 4) and value == pytest.approx((3 * 120 + 60) / 4)
    assert cowork_rate([]) == (None, None)
    # Without a tenant total, a use case with no measured rate has no hours rather than a guessed one.
    lone = usecase_value_rows(meta[:1], [], None, [])
    assert (lone[0]['CompletionRate'], lone[0]['AgentHoursPerSession'], lone[0]['CompletionSource']) == (None, None, None)


def test_copilot_feature_rows_carry_band_minutes_and_meeting_hours():
    from valuelens_core.a365 import COPILOT_FEATURE_COLUMNS, copilot_feature_rows
    row = {'PersonId': 'p1', 'MetricDate': '2026-11-02', 'Copilot_Enabled_User': 1, 'Total_Copilot_actions_taken': 6,
           'Copilot_Chat_prompts_submitted': 3, 'Copilot_Chat_prompts_submitted_in_Microsoft_365_Copilot_app': 3,
           'Copilot_Chat_Ask_and_find_prompts': 2, 'Draft_Word_document_actions_taken_using_Copilot': 1,
           'Intelligent_recap_actions_taken': 2, 'Total_Meeting_hours_summarized_or_recapped_by_Copilot': 1.5,
           'Copilot_Chat_prompts_submitted_in_Edge_without_Copilot_license': 2}
    rows = copilot_feature_rows(row)
    assert all(set(r) == {c for c, _ in COPILOT_FEATURE_COLUMNS} for r in rows)
    got = {(r['Feature'], r['Licensed']): (r['Actions'], r['MinutesTypical'], r['MeetingHours'], r['Band']) for r in rows}
    assert got[('Chat: Ask and find', True)] == (2, 18, None, 'Enterprise Searching')
    assert got[('Chat: Other prompts', True)] == (1, 8, None, 'General Chat & Q&A')
    assert got[('Chat: Other prompts', False)] == (2, 8, None, 'General Chat & Q&A')
    assert got[('Word: Draft a document', True)] == (1, 42, None, 'Document Drafting')
    assert got[('Teams: Meeting recap', True)] == (2, 0, pytest.approx(1.5), 'Meeting hours')
    assert copilot_feature_rows({'MetricDate': '2026-11-02'}) == []


def test_build_interactions_caps_agent_sessions_and_splits_cowork_tasks():
    from valuelens_core.a365 import build_interactions
    billed = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': '2026-12-02', 'ServiceName': 'Scout',
               'Model': 'claude-opus', 'AgentSessions': 80}]
    convo = [{'PersonId': 'p1', 'AgentId': 'a2', 'MetricDate': '2026-12-02', 'Conversational_agent_sessions': 2}]
    cowork = [{'PersonId': 'p1', 'MetricDate': '2026-12-03', 'Cowork_tasks_completed': 5,
               'Cowork_tasks_with_output': 1, 'Cowork_tasks_with_plugin_usage': 1, 'Cowork_tasks_with_skill_usage': 1}]
    dim = [{'AgentId': 'a2', 'AgentName': 'Sales helper', 'CreatorType': 'User', 'PublishingSource': 'Copilot Studio'}]
    rows = list(build_interactions([], convo, billed, cowork, dim, [{'PersonId': 'p1', 'Organization': 'Org A'}],
                                   max_agent_sessions=10))
    scout = [r for r in rows if r['AgentId'] == 'a1']
    assert len(scout) == 10 and scout[0]['AppHost'] == 'Microsoft Scout'
    assert scout[0]['Session_Model_Tier'] == 'Frontier (premium cost)'
    studio = [r for r in rows if r['AgentId'] == 'a2']
    assert [(r['AppHost'], r['Behavior_Enriched_Full'], r['Task_Breakdown_Category'], r['Agent_Type']) for r in studio] == \
        [('Copilot Studio', 'Agent session (no use case)', 'No use case attributed', 'Published by your organisation')] * 2
    # Sessions with no use case aren't judged for model fit.
    assert {r['Work_Weight_Grade'] for r in scout + studio} == {'Unclassified'}
    cw = [r for r in rows if r['Is_Cowork']]
    assert [r['Cowork_Task_Category'] for r in cw] == ['Document & content creation', 'Analysis & Research',
                                                        'Specialized workflows', 'General assistance / Other',
                                                        'General assistance / Other']
    assert {r['Behavior_Enriched_Full'] for r in cw} == {'Cowork task'}
    assert {r['Agent_Filter_Normalized'] for r in cw} == {'Cowork'} and cw[0]['Organization'] == 'Org A'
    assert {r['License_Status'] for r in rows} == {'Unlicensed'}
    licensed = build_interactions([], [], [], cowork, [], [{'PersonId': 'p1', 'IsCopilotLicensed': 'true'}])
    assert {r['License_Status'] for r in licensed} == {'M365 Copilot Licensed'}


def test_agent_sessions_take_the_export_use_cases():
    from valuelens_core.a365 import build_interactions
    day = date(2026, 12, 2)
    agent = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': day, 'Conversational_agent_sessions': 4}]
    export = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': day, 'UseCaseId': 'u9', 'UseCaseAttributedSessions': 2},
              {'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': day, 'UseCaseId': 'u0', 'UseCaseAttributedSessions': 1}]
    dim = [{'UseCaseId': 'u9', 'UseCaseName': 'Triage tickets', 'Domain': 'IT', 'Category': 'Service desk',
            'Subcategory': 'Tickets'},
           {'UseCaseId': 'u0', 'UseCaseName': 'Other', 'Domain': 'Other', 'Category': 'Other', 'Subcategory': 'Other'}]
    rows = list(build_interactions([], agent, [], [], [], [], agent_usecase_rows=export, usecase_dim_rows=dim))
    got = [(r['Behavior_Enriched_Full'], r['Task_Breakdown_Category'], r['UseCase_Name'], r['UseCase_Domain'])
           for r in rows]
    assert got == [('Agent use case', 'IT', 'Triage tickets', 'IT')] * 2 + [
        ('Agent session (no use case)', 'No use case attributed', 'Other', 'Other'),
        ('Agent session (no use case)', 'No use case attributed', None, None)]
    assert {r['Task_Breakdown_Group'] for r in rows} == {'Agent use cases'}
    # Every session the export attributes to a use case is kept, beyond the cap, as Agent 365 values each one.
    more = [{**export[0], 'UseCaseAttributedSessions': 6}]
    capped = list(build_interactions([], agent, [], [], [], [], max_agent_sessions=5, agent_usecase_rows=more,
                                     usecase_dim_rows=dim))
    assert [r['Behavior_Enriched_Full'] for r in capped] == ['Agent use case'] * 6
    only = list(build_interactions([], [], [], [], [], [], agent_usecase_rows=export, usecase_dim_rows=dim))
    assert len(only) == 3 and {r['Meeting_Hours'] for r in only} == {None}
    assert {r['A365_Assisted_Hours'] for r in rows} == {None}
    # With Agent 365's per-use-case value, each session carries its use case's hours; the rest carry none.
    value = [{'UseCaseId': 'u9', 'AgentHoursPerSession': 1.25, 'CoworkTasks': 4, 'CoworkHoursPerTask': 2.0},
             {'UseCaseId': 'u0', 'AgentHoursPerSession': 0.0}]
    cowork = [{'PersonId': 'p1', 'MetricDate': day, 'Cowork_tasks_completed': 2}]
    valued = list(build_interactions([], agent, [], cowork, [], [], agent_usecase_rows=export, usecase_dim_rows=dim,
                                     usecase_value_rows=value))
    assert [r['A365_Assisted_Hours'] for r in valued if r['Source'] == 'agent'] == [1.25, 1.25, 0.0, 0.0]
    assert [r['A365_Assisted_Hours'] for r in valued if r['Source'] == 'cowork'] == [2.0, 2.0]


def test_model_tier_keeps_light_models_out_of_frontier():
    from valuelens_core.a365 import model_tier
    tiers = {m: model_tier(m)[0] for m in ('gpt-6-luna', 'gpt-5-chat-mini', 'claude-haiku-5-5', 'gpt-5-nano',
                                           'claude-opus-5-5', 'gpt-6-astra', 'prod-gpt-61-sol', 'gpt-6.2-sol-substrate',
                                           'anthropic-claude-fable-5-1', 'gpt-5-5-reasoning', 'claude-sonnet-5',
                                           'gemini-pro', None)}
    frontier, mid, light = 'Frontier (premium cost)', 'Workhorse (mid cost)', 'Light (low cost)'
    assert tiers == {'gpt-6-luna': light, 'gpt-5-chat-mini': light, 'claude-haiku-5-5': light, 'gpt-5-nano': light,
                     'claude-opus-5-5': frontier, 'gpt-6-astra': frontier, 'prod-gpt-61-sol': frontier,
                     'gpt-6.2-sol-substrate': frontier, 'anthropic-claude-fable-5-1': frontier,
                     'gpt-5-5-reasoning': frontier, 'claude-sonnet-5': mid, 'gemini-pro': 'Not attributed',
                     None: 'Not attributed'}


def test_agent_sessions_are_graded_by_use_case_minutes_or_coding_credits():
    from valuelens_core.a365 import agent_grade, build_interactions
    assert [agent_grade(m) for m in (480, 240, 239, 60, 59, 0, None)] == \
        ['Strong fit', 'Strong fit', 'Fair fit', 'Fair fit', 'Worth a look', 'Unclassified', 'Unclassified']
    assert [agent_grade(None, True, c) for c in (None, 50, 49, 10, 9.9, 0)] == \
        ['Unclassified', 'Strong fit', 'Fair fit', 'Fair fit', 'Worth a look', 'Worth a look']
    day = date(2026, 12, 2)
    agent = [{'PersonId': 'p1', 'AgentId': a, 'MetricDate': day, 'Conversational_agent_sessions': 1}
             for a in ('a1', 'a2', 'a3')]
    export = [{'PersonId': 'p1', 'AgentId': 'a1', 'MetricDate': day, 'UseCaseId': u, 'UseCaseAttributedSessions': 1}
              for u in ('u1', 'u2')]
    dim = [{'UseCaseId': u, 'UseCaseName': n, 'Domain': 'IT', 'Category': 'C', 'Subcategory': 'S'}
           for u, n in (('u1', 'Build a report'), ('u2', 'Look up a fact'))]
    value = [{'UseCaseId': 'u1', 'HumanMinutes': 300}, {'UseCaseId': 'u2', 'HumanMinutes': 30}]
    # Coding sessions take their credits per session: 2 sessions on 120 credits is 60 each.
    billed = [{'PersonId': 'p1', 'AgentId': 'a3', 'MetricDate': day, 'ServiceName': 'Copilot Code',
               'Model': 'claude-opus-5-5', 'AgentSessions': 2, 'CreditsUsed': 120},
              {'PersonId': 'p1', 'AgentId': 'a3', 'MetricDate': day, 'ServiceName': 'Copilot Code',
               'Model': 'claude-haiku-5-5', 'AgentSessions': 1, 'CreditsUsed': 0}]
    rows = list(build_interactions([], agent, billed, [], [{'AgentId': 'a2', 'AgentName': 'Copilot Code'}], [],
                                   agent_usecase_rows=export, usecase_dim_rows=dim, usecase_value_rows=value))
    got = [(r['AgentId'], r['UseCase_Id'], r['Work_Weight_Grade']) for r in rows]
    assert got == [('a3', None, 'Strong fit'), ('a3', None, 'Strong fit'), ('a3', None, 'Worth a look'),
                   ('a1', 'u1', 'Strong fit'), ('a1', 'u2', 'Worth a look'), ('a2', None, 'Unclassified')]
    # Without Agent 365's minutes, use cases stay ungraded rather than taking a default.
    bare = list(build_interactions([], agent[:1], [], [], [], [], agent_usecase_rows=export, usecase_dim_rows=dim))
    assert {r['Work_Weight_Grade'] for r in bare} == {'Unclassified'}


def test_fit_verdict_leans_to_lighter_models():
    from valuelens_core.a365 import fit_verdict
    tiers = ('Frontier (premium cost)', 'Workhorse (mid cost)', 'Light (low cost)')
    grades = ('Strong fit', 'Fair fit', 'Worth a look')
    good, lighter, stronger = 'Good match', 'Lighter model may do', 'Try stronger'
    assert [[fit_verdict(t, g) for g in grades] for t in tiers] == [
        [good, lighter, lighter], [good, good, lighter], [stronger, good, good]]
    assert fit_verdict('Not attributed', 'Strong fit') is None and fit_verdict(tiers[0], 'Unclassified') is None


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

@pytest.fixture(scope='module')
def full_template():
    import importlib.util
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location('build_full', root / 'scripts' / 'Build-A365-Full-Template.py')
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    base = builder.BASE.read_bytes()
    return builder, base, builder.build(base)


def test_full_template_builder_routes_a365_tables_and_is_current(full_template):
    import zipfile
    builder, base, rebuilt = full_template
    model = builder.model_of(rebuilt)
    names = {e['name']: builder.text_of(e['expression']) for e in model['expressions']}
    assert builder.PARAMETER in names and 'A365Source' in names
    assert 'A365Source' in names['FabricTable'] and 'A365Source' in names['GetTable']
    partitions = [builder.text_of(p['source'].get('expression', '')) for t in model['tables'] for p in t['partitions']]
    assert sum(text.count('(A365Enabled or List.Contains') for text in partitions) >= 4
    with zipfile.ZipFile(builder.io.BytesIO(base)) as old, zipfile.ZipFile(builder.io.BytesIO(rebuilt)) as new:
        page = f'{builder.PAGES}{builder.PAGE}/'
        assert new.namelist()[:len(old.namelist())] == old.namelist()
        additions = new.namelist()[len(old.namelist()):]
        assert {n.split('/')[3] for n in additions} == {builder.PAGE, builder.COVERAGE}
        assert all(n.startswith(builder.PAGES) for n in additions)
        changed = {'DataModelSchema', f'{builder.PAGES}pages.json'}
        feedback = f'{builder.PAGES}{builder.FEEDBACK}/page.json'
        assert json.loads(new.read(feedback)) == {**json.loads(old.read(feedback)), 'visibility': 'HiddenInViewMode'}
        changed.add(feedback)
        dropdown = f'{builder.PAGES}adoption/visuals/0ec5247b8deb34f99294/visual.json'
        expected = json.loads(old.read(dropdown))
        expected['position']['height'] = 48
        assert json.loads(new.read(dropdown)) == expected
        changed.add(dropdown)
        # The GitHub appendix charts split by adoption phase; the export has no model or cost centre.
        github_refs = set()
        for key in builder.GITHUB_CHARTS:
            path = f'{builder.PAGES}{builder.GITHUB_PAGE}/visuals/{key}/visual.json'
            chart = new.read(path).decode()
            assert 'AI Adoption Phase' in chart and not any(f'"{c}"' in chart for c in ('Model', 'Model Tier', 'Cost_Centre'))
            github_refs |= {p['queryRef'] for s in json.loads(chart)['visual']['query']['queryState'].values()
                            for p in s['projections']}
            changed.add(path)
        # Model Fit counts judged sessions only, and the model chart splits by model.
        fit = {}
        for key in (builder.FIT_CARD, builder.FIT_BY_MODEL, builder.FIT_BY_GROUP, builder.FIT_TABLE):
            path = f'{builder.PAGES}{builder.FIT_PAGE}/visuals/{key}/visual.json'
            fit[key] = new.read(path).decode()
            assert 'Model: Not Judged Sessions' not in fit[key] and '"Model: Sessions"' not in fit[key]
            github_refs |= {p['queryRef'] for s in json.loads(fit[key])['visual']['query']['queryState'].values()
                            for p in s['projections']}
            changed.add(path)
        assert 'Agent Filter' not in fit[builder.FIT_BY_MODEL] and '"AI_Model"' in fit[builder.FIT_BY_MODEL]
        assert '"ComparisonKind": 1' in fit[builder.FIT_TABLE]
        guide = json.loads(new.read(builder.FIT_GUIDE))['visual']['objects']['general'][0]['properties']['paragraphs']
        assert [p['textRuns'][0]['value'] for p in guide[2:]] == builder.FIT_GUIDE_TEXT
        changed.add(builder.FIT_GUIDE)
        # Cowork readiness hides small groups and Unassigned, and labels what each axis counts.
        path = f'{builder.PAGES}{builder.READINESS_PAGE}/visuals/{builder.READINESS_SCATTER}/visual.json'
        scatter = json.loads(new.read(path))
        conditions = [f['filter']['Where'][0]['Condition'] for f in scatter['filterConfig']['filters']]
        assert [[{'Literal': {'Value': 'null'}}], [{'Literal': {'Value': "'Unassigned'"}}]] in [
            c['Not']['Expression']['In']['Values'] for c in conditions if 'Not' in c]
        assert {'ComparisonKind': 2, 'Value': '5L', 'Property': 'Cowork Fit: Eligible Users'} in [
            {'ComparisonKind': c['Comparison']['ComparisonKind'], 'Value': c['Comparison']['Right']['Literal']['Value'],
             'Property': c['Comparison']['Left']['Measure']['Property']} for c in conditions if 'Comparison' in c]
        assert 'excl. Cowork' in json.dumps(scatter['visual']['query']['queryState']['X'])
        changed |= {path, path.replace(builder.READINESS_SCATTER, builder.READINESS_CARD)}
        # Inherited headers keep their design; only alt text that no longer matches the header changes.
        textboxes = [n for n in old.namelist() if n.startswith(builder.PAGES) and n.endswith('/visual.json')
                     and json.loads(old.read(n).decode('utf-8-sig')).get('visual', {}).get('visualType') == 'textbox']
        stale = {n for n in textboxes if builder.stale_alt_text(json.loads(old.read(n).decode('utf-8-sig')))}
        assert len(stale) == 2 and not any(builder.stale_alt_text(json.loads(new.read(n))) for n in textboxes)
        for n in stale:
            before, after = json.loads(old.read(n).decode('utf-8-sig')), json.loads(new.read(n))
            after['visual']['visualContainerObjects']['general'][0]['properties'].pop('altText')
            before['visual']['visualContainerObjects']['general'][0]['properties'].pop('altText')
            assert before == after
        changed |= stale
        # Group By slicers share one sync group and default; selections filter rather than highlight.
        for n in old.namelist():
            if n.startswith(builder.PAGES) and n.endswith('/visual.json'):
                expected = json.loads(old.read(n).decode('utf-8-sig'))
                if builder.group_slicer(expected):
                    assert json.loads(new.read(n)) == expected
                    changed.add(n)
        # Inherited visuals on the audit experience column read the Experience table instead.
        rebound = set()
        for n in old.namelist():
            if n.startswith(builder.PAGES) and n.endswith('/visual.json') and n not in changed:
                expected = json.loads(old.read(n).decode('utf-8-sig'))
                if builder.experience_visual(expected):
                    assert json.loads(new.read(n)) == expected
                    rebound.add(n)
        assert len(rebound) == builder.EXPERIENCE_VISUALS
        changed |= rebound
        report_json = 'Report/definition/report.json'
        expected = json.loads(old.read(report_json).decode('utf-8-sig'))
        expected['settings']['defaultFilterActionIsDataFilter'] = True
        assert json.loads(new.read(report_json)) == expected
        changed.add(report_json)
        assert all(old.read(n) == new.read(n) for n in old.namelist() if n not in changed)
        order = json.loads(new.read(f'{builder.PAGES}pages.json'))['pageOrder']
        assert [k for k in order if k not in {builder.PAGE, builder.COVERAGE}] == (
            json.loads(old.read(f'{builder.PAGES}pages.json'))['pageOrder'])
        assert order[order.index('credits') + 1] == builder.PAGE
        assert order[order.index(builder.COVERAGE_BEFORE) - 1] == builder.COVERAGE
        fields = {p['queryRef'] for n in new.namelist() if n.startswith(page) and n.endswith('visual.json')
                  for s in json.loads(new.read(n))['visual'].get('query', {}).get('queryState', {}).values()
                  for p in s['projections']}
    # Every field the page shows is in the model, and nothing on it still points at the prototype's fields.
    columns = {f"{t['name']}.{c['name']}" for t in model['tables'] for c in t['columns']}
    measure_refs = {f"{t['name']}.{m['name']}" for t in model['tables'] for m in t.get('measures', [])}
    assert fields and fields <= columns | measure_refs
    assert 'GitHub Usage.AI Adoption Phase' in github_refs and github_refs <= columns | measure_refs
    assert not any(f.split('.')[0] in ('CoworkBilling', 'CreditsWeekly', 'Group By', 'Org') for f in fields)
    tables = {t['name'] for t in model['tables']}
    assert {builder.SESSION_TABLE, builder.DAILY_TABLE, builder.SERVICE_TABLE, builder.CAP_TABLE, builder.SHARE_TABLE} <= tables
    assert 'a365_session_cost_day' in names['A365Source'] and 'a365_session_cost_day' not in builder.a365_source()
    date = next(t for t in model['tables'] if t['name'] == 'Date')
    assert builder.text_of(date['partitions'][0]['source']['expression']).count(f"'{builder.SESSION_TABLE}'[MetricDate]") == 2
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
    # Readiness counts per day and surface, never a user x day x surface table per group (memory limit).
    surfaces = measures['Cowork Readiness: Surfaces Per Day']
    assert 'SUMMARIZE' not in surfaces and surfaces.count('DISTINCTCOUNT') == 2
    # GitHub and Copilot Studio tables read A365 through GetTable, in the columns their queries read.
    assert 'LakehouseFirst' in names['GetTable'] and set(builder.LAKEHOUSE_FIRST) <= set(builder.CREDIT_ROUTES)
    assert set(builder.CREDIT_ROUTES) <= set(builder.ROUTES)
    for name, (_, sql) in builder.CREDIT_ROUTES.items():
        query = next(text for text in partitions if f'GetTable("{name}")' in text)
        outer = sql[:sql.index(' FROM ')]
        assert all(f'"{column}"' in query for column in builder.re.findall(r'AS \[(\w+)\]', outer)), name
    tier = next(c for t in model['tables'] if t['name'] == 'GitHub Usage' for c in t['columns'] if c['name'] == 'Model Tier')
    assert 'm = "", "Not available",' in builder.text_of(tier['expression'])
    github = next(t for t in model['tables'] if t['name'] == 'GitHub Usage')
    phase = {c['name']: c for c in github['columns']}
    assert phase['AI Adoption Phase']['sortByColumn'] == 'AI Adoption Phase Sort' and phase['AI Adoption Phase Sort']['isHidden']
    query = builder.text_of(github['partitions'][0]['source']['expression'])
    assert '"Not available"' in query and query.rstrip().endswith('in\n    Phased')
    assert "'Phase ' + NULLIF(CAST([AI_adoption_phase]" in builder.CREDIT_ROUTES['github_ai_usage'][1]
    assert 'IF( Split, "pay-as-you-go credits ", "AI credits " )' in measures['GHCP Cost Headline']
    assert '"Light (low cost)"' in measures['Model: Judged Sessions']
    assert '= "Light (low cost)"' in measures['Model: Under-specified Sessions']
    assert 'IN {"Fair fit", "Worth a look"}' in measures['Model: Over-specified Sessions']
    assert 'export window' in measures['License Evidence Notice'] and 'audit' not in measures['License Evidence Notice']


def test_base_readiness_counts_per_day_and_the_full_template_inherits_it(full_template):
    import importlib.util
    from pathlib import Path
    builder, base, rebuilt = full_template
    spec = importlib.util.spec_from_file_location(
        'readiness', Path(__file__).resolve().parents[1] / 'scripts' / 'Update-DataHub-Readiness.py')
    readiness = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(readiness)
    assert readiness.main(['--check']) == 0
    name = readiness.MEASURE

    def expression(data):
        return next(builder.text_of(m['expression']) for t in builder.model_of(data)['tables']
                    for m in t.get('measures', []) if m['name'] == name)

    assert expression(base) == expression(rebuilt) == '\n'.join(readiness.EXPRESSION)
    assert 'SUMMARIZE' not in expression(base)


def test_full_report_keeps_the_base_design_and_lays_out_the_a365_pages(full_template):
    from itertools import combinations
    builder, base, rebuilt = full_template
    report, original = builder.report_of(rebuilt), builder.report_of(base)
    order = json.loads(report[builder.PAGES + 'pages.json'])
    pages = {p['name']: p for path, data in report.items() if path.endswith('/page.json') for p in [json.loads(data)]}
    assert order['activePageName'] == order['pageOrder'][0] == 'overview'
    for key, page in pages.items():
        path = f'{builder.PAGES}{key}/page.json'
        if path in original:
            assert page['displayName'] == json.loads(original[path])['displayName']
    assert pages[builder.FEEDBACK]['visibility'] == 'HiddenInViewMode'
    assert [pages[k]['displayName'] for k in (builder.PAGE, builder.COVERAGE)] == ['Credit scenarios', 'Data coverage']
    assert len(order['pageOrder']) == len(pages) == len({p['displayName'] for p in pages.values()})
    for key in (builder.PAGE, builder.COVERAGE):
        visuals = [json.loads(data) for path, data in report.items()
                   if path.startswith(f'{builder.PAGES}{key}/visuals/') and path.endswith('/visual.json')]
        assert len({v['name'] for v in visuals}) == len({v['position']['tabOrder'] for v in visuals}) == len(visuals)
        for v in visuals:
            p = v['position']
            assert p['x'] >= 0 and p['y'] >= 0 and p['x'] + p['width'] <= 1280 and p['y'] + p['height'] <= 720, (key, v['name'])
            # Titled visuals set their own subtitle and alt text rather than the theme's or the prototype's.
            box = v['visual'].get('visualContainerObjects', {})
            title = box.get('title', [{}])[0].get('properties', {})
            if title.get('show') == builder.literal_bool(True) and 'text' in title:
                text = title['text']['expr']['Literal']['Value'].strip("'")
                assert 'subTitle' in box, (key, text)
                assert box['general'][0]['properties']['altText']['expr']['Literal']['Value'].strip("'").startswith(
                    text.capitalize()), (key, text)
            # Tables size every column to fit inside the card, so nothing scrolls sideways.
            if v['visual']['visualType'] == 'pivotTable':
                refs = [q['queryRef'] for r in v['visual']['query']['queryState'].values() for q in r['projections']]
                widths = {w['selector']['metadata']: float(w['properties']['value']['expr']['Literal']['Value'][:-1])
                          for w in v['visual']['objects']['columnWidth']}
                assert set(widths) == set(refs) and sum(widths.values()) <= p['width'] - 40, (key, v['name'])
        # The filter panel is a backdrop; everything else sits apart.
        boxes = [v['position'] for v in visuals if v['visual']['visualType'] != 'shape']
        for a, b in combinations(boxes, 2):
            assert any(a[e] + a[s] <= b[e] + 0.001 or b[e] + b[s] <= a[e] + 0.001
                       for e, s in [('x', 'width'), ('y', 'height')]), (key, a, b)


def test_full_report_groups_every_page_by_one_synced_list_and_filters_on_click(full_template):
    builder, _, rebuilt = full_template
    model, report = builder.model_of(rebuilt), builder.report_of(rebuilt)
    tables = {t['name']: t for t in model['tables']}
    # Installed models load Org Attribute Source with Power Query, and a partition can't change type in place.
    (partition,) = tables[builder.ORG_SOURCE]['partitions']
    assert partition['source']['type'] == 'm' and partition['name'] == builder.ORG_SOURCE
    query = builder.text_of(partition['source']['expression'])
    assert all(f'"{c}"' in query for c in builder.COHORTS)
    assert 'Table.Combine({Rows, UsageCohorts})' in query
    group = builder.text_of(tables[builder.GROUP_TABLE]['partitions'][0]['source']['expression'])
    assert "FILTER(\n            'Org Attribute Source'," in group
    assert 'UNION( BaseOrgRows, FILTER( ConsumptionOrgRows, UseConsumptionOrg ) )' in group
    assert not builder.GROUP_ORG_RETURN.search(group)
    settings = json.loads(report['Report/definition/report.json'].decode('utf-8-sig'))['settings']
    assert settings['defaultFilterActionIsDataFilter'] is True
    slicers = [v for path, data in report.items() if path.endswith('/visual.json')
               for v in [json.loads(data.decode('utf-8-sig'))] if builder.group_slicer(json.loads(json.dumps(v)))]
    assert {p['queryRef'] for v in slicers for r in v['visual']['query']['queryState'].values()
            for p in r['projections']} == {'Org Attribute Source.Attribute', 'Group By.Attribute'}
    for v in slicers:
        assert v['visual']['syncGroup'] == {'groupName': 'DataHub group by', 'fieldChanges': False, 'filterChanges': True}
        (saved,) = [g['properties']['filter']['filter'] for g in v['visual']['objects']['general']
                    if 'filter' in g['properties']]
        assert saved['Where'][0]['Condition']['In']['Values'] == [[{'Literal': {'Value': "'Organization'"}}]]


def test_full_report_filters_every_page_by_the_apps_five_experiences(full_template):
    import re
    from pathlib import Path
    builder, _, rebuilt = full_template
    model, report = builder.model_of(rebuilt), builder.report_of(rebuilt)
    app = Path(__file__).resolve().parents[1] / 'app' / 'src' / 'screens' / 'a365'
    css = {}
    for name, colour in re.findall(r'--exp-(\w+): (#[0-9a-f]{6});', (app / 'dashboard.css').read_text()):
        css.setdefault(name, colour)  # Light theme first; dark mode overrides later.
    labels = re.findall(r'^\s+\w+: \{ label: "([^"]+)"', (app / 'dashboard-experience.ts').read_text(), re.M)
    assert [label for _, label, _ in builder.EXPERIENCES] == labels
    assert [c.lower() for _, _, c in builder.EXPERIENCES] == list(css.values())
    # A slicer on Experience lists all five, in the app's order, even before an export has data.
    table = next(t for t in model['tables'] if t['name'] == builder.EXPERIENCE_TABLE)
    columns = {c['name']: c for c in table['columns']}
    assert columns['Experience']['sortByColumn'] == 'Sort' and columns['Key']['isHidden'] and columns['Sort']['isHidden']
    rows = re.findall(r'\{ "(\w+)", "([^"]+)", (\d) \}', table['partitions'][0]['source']['expression'])
    assert rows == [(k, label, str(i)) for i, (k, label, _) in enumerate(builder.EXPERIENCES, 1)]
    (link,) = [r for r in model['relationships'] if builder.EXPERIENCE_TABLE in (r['fromTable'], r['toTable'])]
    assert (link['fromTable'], link['fromColumn'], link['toTable'], link['toColumn']) == (
        builder.AUDIT_TABLE, builder.PRODUCT_COLUMN, builder.EXPERIENCE_TABLE, 'Key')
    assert link.get('crossFilteringBehavior', 'oneDirection') == 'oneDirection'
    # Measures that read the selection itself see the Experience slicer too.
    measures = {m['name']: builder.text_of(m['expression']) for t in model['tables'] for m in t.get('measures', [])}
    assert {n for n, text in measures.items() if builder.EXPERIENCE_READS.search(text)} == set(builder.EXPERIENCE_MEASURES)
    for name in builder.EXPERIENCE_MEASURES:
        assert "ISFILTERED( 'Experience' ) ||" in measures[name] and "VALUES( 'Experience'[Key] )" in measures[name]
    assert 'VAR Measured = Activity IN {"", "Copilot"}' in measures['Inactive Users, Last Month']
    # Every page reads one synced Experience list; series keep the app's colours.
    visuals = [json.loads(data.decode('utf-8-sig')) for path, data in report.items() if path.endswith('/visual.json')]
    assert not any(builder.PRODUCT_COLUMN in json.dumps(v) for v in visuals)
    ref = f'{builder.EXPERIENCE_TABLE}.Experience'
    on = [v for v in visuals if any(p['queryRef'] == ref for r in v['visual'].get('query', {}).get('queryState', {}).values()
                                    for p in r['projections'])]
    slicers = [v for v in on if v['visual']['visualType'] == 'slicer']
    assert len(slicers) == 7 and all(v['visual']['syncGroup'] == builder.EXPERIENCE_SYNC for v in slicers)
    for v in slicers:
        assert v['visual']['objects']['selection'][0]['properties']['singleSelect'] == builder.literal_bool(True)
    charts = [v for v in on if v['visual']['visualType'] != 'slicer']
    assert len(charts) == 3
    for v in charts:
        points = [p for p in v['visual']['objects']['dataPoint'] if 'selector' in p]
        assert [(p['selector']['data'][0]['scopeId']['Comparison']['Right']['Literal']['Value'],
                 p['properties']['fill']['solid']['color']['expr']['Literal']['Value']) for p in points] == [
            (f"'{label}'", f"'{colour}'") for _, label, colour in builder.EXPERIENCES]


def test_full_dashboard_only_binds_protected_aggregates_and_compatible_fields(full_template):
    import re
    builder, _, rebuilt = full_template
    model = builder.model_of(rebuilt)
    columns = {(t['name'], c['name']) for t in model['tables'] for c in t['columns']}
    measures = {(t['name'], m['name']): m for t in model['tables'] for m in t.get('measures', [])}
    allowed = {'Date', 'Organization', 'WeekStart', 'Experience', 'Behavior_Enriched_Full',
               'Service', 'Agent Type Label', 'Publisher', 'Created in'}
    bound = set()
    for path, data in builder.report_of(rebuilt).items():
        if not path.startswith(f'{builder.PAGES}{builder.COVERAGE}/') or not path.endswith('/visual.json'):
            continue
        query = json.loads(data)['visual'].get('query', {})
        refs = [p for r in query.get('queryState', {}).values() for p in r['projections']]
        for sort in query.get('sortDefinition', {}).get('sort', []):
            assert sort['field'] in [p['field'] for p in refs]
        for p in refs:
            ((kind, ref),) = p['field'].items()
            table, name = ref['Expression']['SourceRef']['Entity'], ref['Property']
            assert p['queryRef'] == f'{table}.{name}' and p['nativeQueryRef'] == name
            assert 'A365' not in p['displayName']
            if kind == 'Column':
                assert (table, name) in columns and name in allowed
                continue
            assert kind == 'Measure'
            bound.add((table, name))
    dashboard = {key for key, m in measures.items() if m.get('displayFolder') == builder.DASHBOARD_FOLDER}
    # The rest stay for the Overview report on the export dashboard model.
    assert {name for _, name in dashboard - bound} == {
        'Dashboard Copilot People', 'Dashboard Cowork People', 'Dashboard Agent People', 'Dashboard Agents',
        'Dashboard Counted Actions', 'Dashboard Recapped Hours', 'Dashboard Session Credits', 'Dashboard Session Cost'}
    assert bound <= dashboard
    for table, name in dashboard:
        text = builder.text_of(measures[table, name]['expression'])
        for entity, prop in re.findall(r"(?:'([^']+)')?\[([^\]]+)\]", text):
            assert (entity, prop) in columns if entity else any(k[1] == prop for k in measures)
        if table == 'Reporting Date':
            continue
        assert '[Minimum Group Size]' in text and '[Disclosure Group Visible - All]' in text
        if table == builder.AUDIT_TABLE:
            assert 'KEEPFILTERS(_weeks)' in text and "'Reporting Date'[Date]" in text
            assert not re.search(r'Observed Sessions|License Status|ThreadId|AI_Model|Expert Equivalent', text)
        else:
            assert 'KEEPFILTERS(_visible)' in text
            assert '[Session Cost (USD)]' not in text if table == builder.DAILY_TABLE else '[Credit Cost (USD)]' not in text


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


def test_split_counts_and_unclassified_use_cases():
    from valuelens_core.a365 import is_classified, split_counts
    assert split_counts(7, [('a', 3), ('b', 1), ('c', 0)]) == [('a', 5), ('b', 2)]
    assert split_counts(0, [('a', 1)]) == [] and split_counts(3, []) == []
    assert not is_classified({'UseCaseId': 'u0', 'Domain': 'Other', 'Category': 'Other', 'UseCaseName': 'Other'})
    assert is_classified({'UseCaseId': 'u9', 'Domain': 'IT', 'UseCaseName': 'Triage tickets'})


def test_app_model_values_the_a365_method_and_the_app_mirrors_it():
    import importlib.util
    import json
    import zipfile
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location('app_model', root / 'scripts' / 'Build-A365-App-Model.py')
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    assert not set(builder.ROUTES) & set(builder.full.CREDIT_ROUTES)
    with zipfile.ZipFile(builder.OUT) as z:
        model = json.loads(z.read('DataModelSchema').decode('utf-16-le').lstrip('\ufeff'))['model']
    table = next(t for t in model['tables'] if t['name'] == builder.AUDIT_TABLE)
    measures = {m['name']: builder.full.text_of(m['expression']) for m in table['measures']}
    assert measures['Expert Equivalent Hours'] == builder.EXPERT_HOURS
    assert '[AI Contribution]' not in measures[builder.ROOT_MEASURE]
    assert measures[builder.RECAP_HOURS].endswith('[Meeting Hours Recapped])')
    assert measures[builder.A365_MEASURE] == builder.A365_HOURS_DAX
    assert {'Use Case Domain', 'Use Case Category', 'Meeting Hours Recapped', 'A365 Assisted Hours'} <= {
        c['name'] for c in table['columns']}
    assert 'Use Case Hours' not in {c['name'] for c in table['columns']}
    assert '{"Meeting Hours Recapped", type number}' in builder.full.text_of(table['partitions'][0]['source']['expression'])
    tables = {t['name']: t for t in model['tables']}
    assert not {'AI Contribution', 'Agent Completion Rate'} & {m['name'] for m in tables['Assumptions']['measures']}
    times = builder.full.text_of(tables['Human Time Estimates']['partitions'][0]['source']['expression'])
    assert '{"Agent use case", 0, "High", ' in times and times.count('{"Code Writing",') == 1
    behaviours = builder.full.text_of(tables['Behavior Value Map']['partitions'][0]['source']['expression'])
    assert '"Teams: Meeting recap"' in behaviours
    ts = (root / 'app' / 'src' / 'queries' / 'assumptions' / 'hours-measures.ts').read_text(encoding='utf-8')
    ts = ts.replace('\r\n', '\n')
    assert 'A365_EXPERT_EQUIVALENT_HOURS = String.raw`\n' + builder.EXPERT_HOURS + '\n`' in ts
    assert f'A365_ASSISTED_HOURS = String.raw`{builder.A365_HOURS_DAX}`' in ts
    assert f'A365_COWORK_TASK = "{builder.COWORK_TASK}"' in ts
    # The app's Signal -> Impact appendix describes each A365 behaviour as the Behavior Value Map does.
    described = json.loads((root / 'app' / 'src' / 'queries' / 'appendix' / 'a365-task-descriptions.json')
                           .read_text(encoding='utf-8'))
    assert described == {b: spec[4] for b, spec in BEHAVIOURS.items() if b != 'Code Writing'}
    # The full template values A365 activity the same way, and reads the meeting hours.
    full_model = builder.full.model_of(builder.full.OUT.read_bytes())
    full_table = next(t for t in full_model['tables'] if t['name'] == builder.AUDIT_TABLE)
    full_measures = {m['name']: builder.full.text_of(m['expression']) for m in full_table['measures']}
    assert full_measures['Expert Equivalent Hours'] == builder.EXPERT_HOURS
    assert full_measures[builder.A365_MEASURE] == builder.A365_HOURS_DAX
    assert '[Meeting_Hours] AS [Meeting Hours Recapped]' in builder.full.a365_source()
    assert '[A365_Assisted_Hours] AS [A365 Assisted Hours]' in builder.full.a365_source()
    full_times = next(t for t in full_model['tables'] if t['name'] == 'Human Time Estimates')
    assert '{"Chat: Ask and find", 18, "Medium", ' in builder.full.text_of(full_times['partitions'][0]['source']['expression'])
