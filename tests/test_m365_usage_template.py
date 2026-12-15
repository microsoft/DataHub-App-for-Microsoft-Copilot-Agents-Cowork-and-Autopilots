"""Portable source-contract checks; Fabric T-SQL and Desktop still need runtime QA."""
import importlib.util
import json
import re
from pathlib import Path

import duckdb
import pytest

from valuelens_core.m365_usage import COUNT_FIELDS, EVENT_FIELDS, normalize_record
from test_core_templates import field_refs

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("m365_template", ROOT / "scripts" / "Update-M365-Usage-Template.py")
generator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generator)


@pytest.fixture
def package():
    parts = generator.load_parts(generator.TEMPLATE)
    return parts, json.loads(parts["DataModelSchema"].decode("utf-16-le"))


def test_generated_sources_match_package(package):
    parts, model = package
    assert model == generator.adapt_model(json.loads(generator.MODEL.read_text(encoding="utf-8-sig")))
    assert generator.extract_queries(model) == generator.queries()
    assert generator.adapt_report(dict(parts)) == parts


def test_separate_eight_page_template_is_portable(package):
    parts, model = package
    assert not {"DataModel", "SecurityBindings", "UnappliedChanges"} & parts.keys()
    assert len(model["model"]["tables"]) == 31
    pages = [json.loads(data) for name, data in parts.items() if name.endswith("/page.json")]
    assert len(pages) == 8
    assert {p["displayName"] for p in pages} == {
        "Overview", "Copilot License Allocation", "Copilot Benefit Signals", "Department Readiness",
        "Copilot Enablement", "Appendix: M365 Usage Trends", "Appendix: M365 Usage Activity", "Metric Glossary",
    }
    assert all(p["width"] == 1280 and p["height"] == 720 for p in pages)
    page_names = {p["name"] for p in pages}
    assert not re.search(r"[a-z]:\\\\?users\\", json.dumps(model), re.I)
    parameters = [e for e in model["model"]["expressions"] if "IsParameterQuery" in generator.expression(e["expression"])]
    assert {e["name"] for e in parameters} == {"Fabric SQL Endpoint", "Lakehouse Name"}
    assert all(generator.expression(e["expression"]).startswith("null meta") for e in parameters)
    tables = model["model"]["tables"]
    columns = {(t["name"], c["name"]) for t in tables for c in t.get("columns", [])}
    measures = {(t["name"], m["name"]) for t in tables for m in t.get("measures", [])}
    for name, data in parts.items():
        if name.startswith("Report/definition/") and name.endswith(".json"):
            value = json.loads(data)
            for kind, table, field in field_refs(value):
                assert (table, field) in (columns if kind == "Column" else measures), (name, table, field)
            for tooltip in value.get("visual", {}).get("visualContainerObjects", {}).get("visualTooltip", []):
                section = tooltip.get("properties", {}).get("section", {}).get("expr", {}).get("Literal", {}).get("Value", "").strip("'")
                assert not section or section in page_names, (name, section)


def test_inactivity_and_readiness_cannot_treat_missing_coverage_as_zero(package):
    _, root = package
    tables = {t["name"]: t for t in root["model"]["tables"]}
    measures = {m["name"]: generator.expression(m["expression"]) for t in tables.values() for m in t.get("measures", [])}
    for name in ("OPT Inactive Licensed Count", "OPT Inactive Licensed Count Display",
                 "OPT Monthly Reclaim Value Display", "OPT Is Inactive Licensed", "OPT Suggested Action",
                 "DR Recommended Action", "RS Score", "RS Assign Now Count", "BS Top Benefit", "CE Quadrant", "LU Last Copilot"):
        assert measures[name].startswith("// DataHub coverage guard\nIF([M365 Coverage Ready]")
    ready = measures["M365 Coverage Ready"]
    assert "CopilotCoverageDays" in ready and "UTCNOW() - 2" in ready and "OPT Selected Inactivity Days" in ready
    assert "OPT Selected Lookback Days" in ready
    for name in ("OPT Days Since Last Copilot", "OPT Copilot Actions (Lookback)", "RS Active Days", "BS Meetings Attended", "LU Copilot Days"):
        assert "[M365 Last Complete Date]" in measures[name] and "REMOVEFILTERS(EntraUsers)" not in measures[name]
    for name in ("DR Active Copilot Users", "DR Copilot Prompts"):
        assert "M365CopilotSessions[CreationDate] <= MaxSessionDate" in measures[name]
    assert "Unmatched M365 Audit Identities" in measures["M365 Coverage Status"]
    assert measures["RS Gate Message"].endswith("), [M365 Coverage Status])")
    assert 'if [hasLicense] = null then "Unknown"' in generator.expression(tables["M365 ActiveDaysSummary"]["partitions"][0]["source"]["expression"])
    people = generator.expression(tables["EntraUsers"]["partitions"][0]["source"]["expression"])
    assert "CopilotSkus" not in people and "Json.Document" not in people
    assert "Duplicate normalized org identities" in people
    accessors = {e["name"]: generator.expression(e["expression"]) for e in root["model"]["expressions"]}
    assert "DemoteHeaders" not in accessors["FabricTable"]
    assert 'if not Complete then error' in accessors["M365Table"]


def test_aggregations_take_columns_not_measures(package):
    # The service flags MAX([Measure]) as a refresh warning, which the refresh notebook fails on.
    _, root = package
    bad = [m["name"] for t in root["model"]["tables"] for m in t.get("measures", [])
           if re.search(r"\b(MAX|MIN|SUM|AVERAGE|COUNT)\(\s*\[[^\]]+\]\s*\)", generator.expression(m["expression"]))]
    assert bad == []


def test_tier_label_measures_are_not_used_in_arithmetic(package):
    _, root = package
    measures = {m["name"]: generator.expression(m["expression"])
                for t in root["model"]["tables"] for m in t.get("measures", [])}
    labels = [name for name, text in measures.items() if '"Top 10%"' in text]
    bad = [name for name, text in measures.items() for label in labels
           if re.search(r"\[" + re.escape(label) + r"\]\s*[*+/-]", text)]
    assert labels and bad == []


def portable_sql(sql):
    """Translate only date/identifier syntax, leaving the relational calculation intact."""
    sql = sql.replace("CONVERT(VARCHAR(23), MIN(CreationDate), 126)", "strftime(MIN(CreationDate), '%Y-%m-%dT%H:%M:%S')")
    sql = re.sub(r"DATEADD\(day, -(\d+), CAST\(maxd AS DATE\)\)", r"(CAST(maxd AS DATE) - INTERVAL \1 DAY)", sql)
    sql = sql.replace("DATEADD(day, -days, CAST(maxd AS DATE))", "(CAST(maxd AS DATE) - days * INTERVAL 1 DAY)")
    return sql.replace("[Through]", '"Through"')


@pytest.fixture
def database():
    db = duckdb.connect()
    db.execute("CREATE SCHEMA dbo")
    db.execute("""CREATE TABLE dbo.Copilot_Interactions_Parsed (
        Audit_UserId VARCHAR, InteractionDate DATE, CreationDate TIMESTAMP, Workload VARCHAR,
        AppHost VARCHAR, AgentId VARCHAR, AgentName VARCHAR, Context_Type VARCHAR, ThreadId VARCHAR,
        Message_isPrompt VARCHAR, Source_MessageKey VARCHAR, Source_RecordKey VARCHAR, Exclude_Reason VARCHAR
    )""")
    schema = ", ".join(f'"{c}" {"BIGINT" if c in COUNT_FIELDS else "VARCHAR"}' for c in EVENT_FIELDS)
    for table in ("m365_usage_rollup", "ai_app_interactions", "connected_ai_app_interactions"):
        db.execute(f"CREATE TABLE dbo.{table} ({schema})")
    db.execute('CREATE TABLE dbo.m365_usage_source_status (Source VARCHAR, Status VARCHAR, CoverageDays BIGINT, CopilotCoverageDays BIGINT, "Through" VARCHAR)')
    for source in ("Audit.General", "Audit.Exchange", "Audit.SharePoint"):
        db.execute("INSERT INTO dbo.m365_usage_source_status VALUES (?, 'complete', 60, 60, '2026-03-01T00:00:00.000Z')", [source])
    yield db
    db.close()


def records(db, query):
    cursor = db.execute(portable_sql(generator.queries()[query]))
    names = [c[0] for c in cursor.description]
    return [dict(zip(names, row)) for row in cursor.fetchall()]


def add_event(db, table, **changes):
    row = normalize_record({"Id": "record-1", "UserId": "person@example.test", "CreationTime": "2026-02-28T12:00:00Z",
                            "Operation": "FileAccessed", "Workload": "SharePoint", "SourceFileExtension": "docx", **changes})
    db.execute(f"INSERT INTO dbo.{table} VALUES ({','.join('?' for _ in EVENT_FIELDS)})", [row[c] for c in EVENT_FIELDS])


def test_empty_available_sources_return_typed_empty_results(database):
    for query in ("m365_usage_rollup", "m365_usage_sessionstats", "m365_usage_sessioncohort", "m365_usage_userstats"):
        assert records(database, query) == []


def test_prompt_fanout_does_not_inflate_events_sessions_or_invent_responses(database):
    for key in ("prompt-1", "prompt-1", "prompt-2", "prompt-2"):
        database.execute("""INSERT INTO dbo.Copilot_Interactions_Parsed VALUES
            (' PERSON@example.test ', '2026-02-28', '2026-02-28 12:00:00', 'Copilot', 'Teams',
             '', '', '', 'thread-1', 'true', ?, 'record-1', NULL)""", [key])
    sessions = records(database, "m365_usage_sessionstats")
    assert len(sessions) == 1
    assert sessions[0]["UserId"] == "person@example.test"
    assert sessions[0]["PromptCount"] == 2
    assert sessions[0]["SessionCount"] == 1
    assert sessions[0]["ResponseCount"] is None
    assert records(database, "m365_usage_rollup")[0]["EventCount"] == 1


def test_other_ai_never_becomes_copilot_licence_usage(database):
    add_event(database, "connected_ai_app_interactions", Operation="ConnectedAIAppInteraction", Workload="Copilot",
              CopilotEventData={"Messages": [{"Id": "p1", "isPrompt": True}], "ThreadId": "other-thread"})
    assert records(database, "m365_usage_rollup")[0]["Operation"] == "ConnectedAIAppInteraction"
    assert records(database, "m365_usage_sessionstats") == []
    assert records(database, "m365_usage_userstats") == []


def test_active_day_cohort_and_canonical_operation_classification(database):
    add_event(database, "m365_usage_rollup", Operation="MeetingParticipantJoined", Workload="MicrosoftTeams")
    add_event(database, "m365_usage_rollup", Id="second", Operation="ChatCreated", Workload="MicrosoftTeams")
    cohorts = records(database, "m365_usage_sessioncohort")
    assert cohorts == [{"UserId": "person@example.test", "AppColumn": "Teams", "SessionCohort": "1-5 active days"}]
    stats = records(database, "m365_usage_userstats")[0]
    assert stats["TeamsActiveDays"] == 1 and stats["TeamsRaw_L30"] == 2
    assert stats["CopilotEC"] == 0


def test_partial_coverage_never_assigns_a_priority_or_non_copilot_label(database):
    add_event(database, "m365_usage_rollup", Operation="MessageSent", Workload="MicrosoftTeams")
    database.execute("UPDATE dbo.m365_usage_source_status SET CoverageDays=7, CopilotCoverageDays=0")
    stats = records(database, "m365_usage_userstats")[0]
    assert stats["TeamsRaw_L30"] == 1
    assert stats["IsCopilotUser"] == "Unknown"
    for field in ("CopilotTierColumn", "M365TierColumn", "PriorityScatterColumn", "ExcelPriority"):
        assert stats[field] == "Insufficient coverage"


def test_duplicate_status_row_cannot_substitute_for_a_missing_stream(database):
    add_event(database, "m365_usage_rollup", Operation="MessageSent", Workload="MicrosoftTeams")
    database.execute("UPDATE dbo.m365_usage_source_status SET Source='Audit.General' WHERE Source='Audit.Exchange'")
    assert records(database, "m365_usage_userstats") == []


def test_user_stats_exclude_retained_history_outside_continuous_coverage_and_partial_today(database):
    add_event(database, "m365_usage_rollup", Id="old", CreationTime="2025-01-01T12:00:00Z")
    add_event(database, "m365_usage_rollup", Id="current")
    add_event(database, "m365_usage_rollup", Id="partial-today", CreationTime="2026-03-01T00:00:00Z")
    stats = records(database, "m365_usage_userstats")[0]
    assert stats["M365EC"] == 1 and stats["WordActiveDays"] == 1


def test_office_active_days_are_not_summed_across_apps_and_rollup_counts_are_weighted(database):
    for day in range(1, 11):
        for extension in ("docx", "xlsx", "pptx"):
            add_event(database, "m365_usage_rollup", Id=f"{day}-{extension}",
                      CreationTime=f"2026-02-{day:02d}T12:00:00Z", SourceFileExtension=extension)
    database.execute("UPDATE dbo.m365_usage_rollup SET EventCount=5 WHERE SourceFileExtension='xlsx'")
    stats = records(database, "m365_usage_userstats")[0]
    assert stats["ExM365EC"] == 50
    assert stats["OfficeFilesActivitySegment"] == "2. 1-2 Days/Week (Moderate)"


def test_people_use_current_licence_flags_and_normalized_keys_without_synthetic_skus(database):
    database.execute("""CREATE TABLE dbo.copilot_org_data (
        PersonId_Normalized VARCHAR, displayName VARCHAR, PersonId VARCHAR, JobTitle VARCHAR,
        Organization VARCHAR, companyName VARCHAR, officeLocation VARCHAR, city VARCHAR, country VARCHAR,
        accountEnabled VARCHAR, usageLocation VARCHAR, state VARCHAR, employeeType VARCHAR,
        employeeHireDate VARCHAR, userType VARCHAR, costCenter VARCHAR, division VARCHAR, managerUPN VARCHAR
    )""")
    database.execute("CREATE TABLE dbo.copilot_licensed_users (UPN_Normalized VARCHAR, Has_license VARCHAR)")
    assert records(database, "m365_usage_entrausers") == []
    database.execute("""INSERT INTO dbo.copilot_org_data
        (PersonId_Normalized, PersonId, Organization, managerUPN)
        VALUES (' PERSON@example.test ', 'person@example.test', 'Engineering', ' MANAGER@example.test '),
               ('other@example.test', 'other@example.test', NULL, NULL)""")
    database.execute("""INSERT INTO dbo.copilot_licensed_users VALUES
        ('PERSON@example.test', 'False'), (' person@example.test ', 'True')""")
    rows = {r["userPrincipalName"]: r for r in records(database, "m365_usage_entrausers")}
    assert len(rows) == 2
    assert rows["person@example.test"]["hasLicense"] == "True"
    assert rows["person@example.test"]["department"] == "Engineering"
    assert rows["person@example.test"]["manager_userPrincipalName"] == "manager@example.test"
    assert rows["other@example.test"]["hasLicense"] == "False"
    assert all(r["assignedLicenses"] is None and r["employeeHireDate"] is None for r in rows.values())
