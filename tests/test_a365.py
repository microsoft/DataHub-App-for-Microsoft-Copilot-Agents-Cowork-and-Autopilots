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
    found = re.findall(r"\['(a365_raw_\w+)', (?:'(\w+)'|null)\]", js)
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
        assert [c["name"] for c in tables[name]["columns"]] == [c["name"] for c in out["columns"]]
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
