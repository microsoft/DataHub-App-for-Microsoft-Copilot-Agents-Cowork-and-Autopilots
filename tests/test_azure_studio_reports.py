import json
from datetime import date, datetime, timezone

import duckdb
import pytest

from valuelens_jobs.collect import studio
from valuelens_jobs.storage import LocalStore


TODAY = date(2026, 11, 23)
NAME = "StudioReportsPreview_202611230101010000000_12345678-1234-1234-1234-123456789abc.json"


def report(path):
    path.write_text(json.dumps({
        "startDate": "2026-11-20", "endDate": "2026-11-21",
        "feature": ("ConsumptionDate,ResourceID,ResourceName,ResourceType,Product,ScenarioName,Feature,Channel,"
                    "EnvironmentID,EnvironmentName,BilledCredits,NonBilledCredits\n"
                    "2026-11-20,agent,Agent,Agent,Copilot Studio,one,chat,web,env,Environment,5,1\n"
                    "2026-11-20,agent,Agent,Agent,Copilot Studio,two,chat,web,env,Environment,7,2\n"),
        "billing": ("BilledDate,EnvironmentID,EnvironmentName,EntitlementID,BillingPolicyId,"
                    "AllocatedCapacityPackCredits,CapacityPackCreditsConsumed,PayGoConsumedQuantity\n"
                    "2026-11-20,env,Environment,plan,payg,100,10,2\n")
    }), encoding="utf-8")
    return path


def licensing_agent(path):
    path.write_text(
        "Usage Date,Agent Id,Agent Name,Environment Id,Environment Name,Feature,Channel,LLM Model,"
        "Tool Used,Knowledge Sources,Billed credit,Non-billed credit,Users\n"
        "2026-11-20,agent,Agent,env,Environment,chat,web,gpt-4o,search,site,100,0,1\n"
        "2026-11-20,agent,Agent,env2,Environment 2,chat,web,gpt-4o,search,site,200,0,1\n",
        encoding="utf-8")
    return path


def rows(store, table, columns):
    path = store.path(f"curated/{table}/part-0.parquet").as_posix()
    return duckdb.sql(f"SELECT {columns} FROM read_parquet('{path}') ORDER BY ALL").fetchall()


def test_preview_pair_restates_daily_and_preserves_scenarios_on_repeat(tmp_path):
    store = LocalStore(tmp_path / "store")
    files = {NAME: report(tmp_path / NAME)}
    for _ in range(2):
        studio.ingest(store, files, today=TODAY)
    assert rows(store, studio.TBL_AGENT_DAILY, "billed_credit, non_billed_credit") == [(12.0, 3.0)]
    assert rows(store, studio.TBL_AGENT, "scenario_name, billed_credit") == [("one", 5.0), ("two", 7.0)]
    assert rows(store, studio.TBL_TENANT, "prepaid_consumed, payg_consumed") == [(0.0, 2.0), (10.0, 0.0)]


def test_preview_replaces_overlapping_licensing_days_without_double_counting(tmp_path):
    store = LocalStore(tmp_path / "store")
    licensing = tmp_path / "StudioApiAgentDaily_1.csv"
    licensing.write_text(
        "Usage Date,Agent Id,Agent Name,Environment Id,Environment Name,Feature,Channel,"
        "Billed credit,Non-billed credit\n"
        "2026-11-20,agent,Agent,env,Environment,chat,web,100,10\n"
        "2026-11-19,agent,Agent,env,Environment,chat,web,3,1\n", encoding="utf-8")
    files = {NAME: report(tmp_path / NAME), licensing.name: licensing}
    for _ in range(2):
        studio.ingest(store, files, today=TODAY)
    assert rows(store, studio.TBL_AGENT_DAILY, "usage_date, billed_credit, non_billed_credit") == [
        (date(2026, 11, 19), 3.0, 1.0), (date(2026, 11, 20), 12.0, 3.0),
    ]
    assert sum(row[0] for row in rows(store, studio.TBL_AGENT, "billed_credit")) == 15.0


def test_export_wins_and_invalid_pair_does_not_write(tmp_path):
    store = LocalStore(tmp_path / "store")
    export = tmp_path / "Tenant.csv"
    export.write_text("Usage Date,Environment Id,Environment Name,BillingPlan Id,BillingPlan Name,Capacity Type,"
                      "Entitled Quantity,Prepaid Consumed Quantity,Pay as you go Consumed Quantity\n"
                      "2026-11-20,env,Environment,plan,Plan,MCSMessages,100,9,1\n", encoding="utf-8")
    report_file = report(tmp_path / NAME)
    files = {NAME: report_file, export.name: export}
    studio.ingest(store, files, today=TODAY)
    assert rows(store, studio.TBL_TENANT, "prepaid_consumed, payg_consumed") == [(9.0, 1.0)]
    before = {name: store.path(f"curated/{name}/part-0.parquet").read_bytes()
              for name in (studio.TBL_TENANT, studio.TBL_AGENT_DAILY, studio.TBL_AGENT)}
    report_file.write_text('{"startDate":"2026-11-20"}', encoding="utf-8")
    with pytest.raises(ValueError, match="complete pair"):
        studio.ingest(store, files, today=TODAY)
    assert before == {name: store.path(f"curated/{name}/part-0.parquet").read_bytes() for name in before}


@pytest.mark.parametrize("empty_report", ["feature", "billing"])
def test_empty_report_keeps_last_good_data(tmp_path, empty_report, caplog):
    store = LocalStore(tmp_path / "store")
    report_file = report(tmp_path / NAME)
    files = {NAME: report_file}
    studio.ingest(store, files, today=TODAY)
    before = {name: rows(store, name, "*") for name in (studio.TBL_TENANT, studio.TBL_AGENT_DAILY, studio.TBL_AGENT)}
    data = json.loads(report_file.read_text(encoding="utf-8"))
    data[empty_report] = data[empty_report].splitlines()[0] + "\n"
    report_file.write_text(json.dumps(data), encoding="utf-8")
    studio.ingest(store, files, today=TODAY)
    assert before == {name: rows(store, name, "*") for name in before}
    assert "empty report; using the existing sources" in caplog.text


def test_overlapping_report_restates_only_its_window(tmp_path):
    store = LocalStore(tmp_path / "store")
    first = report(tmp_path / NAME)
    studio.ingest(store, {NAME: first}, today=TODAY)
    second_name = "StudioReportsPreview_202611230202020000000_12345678-1234-1234-1234-123456789abc.json"
    second = report(tmp_path / second_name)
    data = json.loads(second.read_text(encoding="utf-8"))
    data["startDate"] = data["endDate"] = "2026-11-21"
    data["feature"] = data["feature"].replace("2026-11-20", "2026-11-21")
    data["billing"] = data["billing"].replace("2026-11-20", "2026-11-21")
    second.write_text(json.dumps(data), encoding="utf-8")
    studio.ingest(store, {NAME: first, second_name: second}, today=TODAY)
    assert rows(store, studio.TBL_AGENT_DAILY, "usage_date, billed_credit") == [
        (date(2026, 11, 20), 12.0), (date(2026, 11, 21), 12.0),
    ]
    assert rows(store, studio.TBL_AGENT, "scenario_name, billed_credit") == [("one", 10.0), ("two", 14.0)]


def test_reports_outlast_licensing_fallbacks_and_exports_keep_precedence(tmp_path):
    store = LocalStore(tmp_path / "store")
    report_file = report(tmp_path / NAME)
    package = json.loads(report_file.read_text(encoding="utf-8"))
    package["billing"] += "2026-11-20,env2,Environment 2,plan2,payg2,200,7,3\n"
    report_file.write_text(json.dumps(package), encoding="utf-8")
    api_file = licensing_agent(tmp_path / "StudioApiAgentDaily_1.csv")
    tenant_export = tmp_path / "Tenant.csv"
    tenant_export.write_text(
        "Usage Date,Environment Id,Environment Name,BillingPlan Id,BillingPlan Name,Capacity Type,"
        "Entitled Quantity,Prepaid Consumed Quantity,Pay as you go Consumed Quantity\n"
        "11/20/2026 0:00,env,Environment,plan,Plan,MCSMessages,100,9,1\n", encoding="utf-8")
    agent_export = tmp_path / "Agent.csv"
    agent_export.write_text(
        "Agent Name,Agent Id,Product,AI Feature/Billable Feature,Billed credit,Non-billed credit,Channel,"
        "Knowledge Sources,Tool Used,LLM Model,Scenario Name,Environment Id,Environment Name\n"
        "Agent,agent,Copilot Studio,chat,80,0,web,site,search,gpt-4o,exported,env,Environment\n",
        encoding="utf-8")
    files = {NAME: report_file, api_file.name: api_file, tenant_export.name: tenant_export,
             agent_export.name: agent_export}
    uploaded = {agent_export.name: datetime(2026, 11, 23, tzinfo=timezone.utc).timestamp()}

    studio.ingest(store, files, today=TODAY, uploaded=uploaded)
    valid_report = report_file.read_text(encoding="utf-8")

    def assert_precedence():
        assert rows(store, studio.TBL_AGENT_DAILY, "source_file, billed_credit") == [
        (f"{studio.REPORT_SOURCE_PREFIX}{NAME.removeprefix('StudioReportsPreview_').removesuffix('.json')}", 12.0),
        ]
        assert rows(store, studio.TBL_AGENT, "source_file, billed_credit") == [(agent_export.name, 80.0)]
        tenant_rows = rows(store, studio.TBL_TENANT, "source_file, prepaid_consumed, payg_consumed")
        report_rows = [row for row in tenant_rows if row[0] == studio.REPORT_TENANT_SOURCE]
        assert sum(row[1] for row in report_rows) == 7.0
        assert sum(row[2] for row in report_rows) == 3.0
        assert [row for row in tenant_rows if row[0] == tenant_export.name] == [(tenant_export.name, 9.0, 1.0)]
        assert {row[0] for row in tenant_rows} == {tenant_export.name, studio.REPORT_TENANT_SOURCE}

    assert_precedence()
    before_invalid = {name: store.path(f"curated/{name}/part-0.parquet").read_bytes()
                      for name in (studio.TBL_TENANT, studio.TBL_AGENT_DAILY, studio.TBL_AGENT)}
    report_file.write_text('{"startDate":"2026-11-20"}', encoding="utf-8")
    with pytest.raises(ValueError, match="complete pair"):
        studio.ingest(store, files, today=TODAY, uploaded=uploaded)
    assert before_invalid == {name: store.path(f"curated/{name}/part-0.parquet").read_bytes()
                              for name in before_invalid}
    report_file.write_text(valid_report, encoding="utf-8")

    # Missing and empty pairs fall back to licensing data without replacing last-good reports.
    studio.ingest(store, {name: path for name, path in files.items() if name != NAME},
                  today=TODAY, uploaded=uploaded)
    assert_precedence()
    package["feature"] = package["feature"].splitlines()[0] + "\n"
    report_file.write_text(json.dumps(package), encoding="utf-8")
    studio.ingest(store, files, today=TODAY, uploaded=uploaded)
    assert_precedence()


def test_agent_export_only_suppresses_api_for_its_upload_month(tmp_path):
    store = LocalStore(tmp_path / "store")
    report_file = report(tmp_path / NAME)
    agent_export = tmp_path / "Agent.csv"
    agent_export.write_text(
        "Agent Name,Agent Id,Product,AI Feature/Billable Feature,Billed credit,Non-billed credit,Channel,"
        "Knowledge Sources,Tool Used,LLM Model,Scenario Name,Environment Id,Environment Name\n"
        "Agent,agent,Copilot Studio,chat,80,0,web,site,search,gpt-4o,exported,env,Environment\n",
        encoding="utf-8")
    files = {NAME: report_file, agent_export.name: agent_export}
    uploaded = {agent_export.name: datetime(2026, 10, 23, tzinfo=timezone.utc).timestamp()}

    for _ in range(2):
        studio.ingest(store, files, today=TODAY, uploaded=uploaded)
        assert rows(store, studio.TBL_AGENT, "snapshot_month, source_file, billed_credit") == [
            (date(2026, 10, 1), agent_export.name, 80.0),
            (date(2026, 11, 1), studio.API_SOURCE, 5.0),
            (date(2026, 11, 1), studio.API_SOURCE, 7.0),
        ]
