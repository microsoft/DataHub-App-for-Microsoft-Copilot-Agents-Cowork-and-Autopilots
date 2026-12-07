import ast
import json
import math
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest


NOTEBOOK = Path("fabric/notebooks/credit-consumption/Ingest_Studio.ipynb")
RUN_NOW = datetime(2026, 11, 23, tzinfo=timezone.utc)
LOADED = datetime(2026, 11, 23)
G1 = "00000101-1111-2222-3333-444444444444"
U1, U9 = (f"0000000{n}-1111-2222-3333-444444444444" for n in (1, 9))
PYTHON_TYPES = {"StringType": str, "DoubleType": float, "BooleanType": bool, "LongType": int,
                "IntegerType": int, "DateType": date, "TimestampType": datetime}


def source():
    notebook = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
    return next("".join(cell["source"]) for cell in notebook["cells"]
                if "if ENABLE_COST_MANAGEMENT:" in "".join(cell.get("source", [])))


def test_notebook_uses_the_shared_client_contract():
    core = Path("core/valuelens_core/cost_management.py").read_text(encoding="utf-8")
    assert source().startswith(core.replace("from __future__ import annotations\n", "", 1))


def test_api_failure_leaves_existing_tables_untouched():
    pytest.importorskip("pyspark")
    writes = []

    class Response:
        status_code = 403

        def json(self):
            return {}

    spark = SimpleNamespace(catalog=SimpleNamespace(tableExists=lambda _: True),
                            createDataFrame=lambda *args: writes.append(args))
    scope = {"ENABLE_COST_MANAGEMENT": True, "_graph_token": lambda: "token", "spark": spark,
             "requests": SimpleNamespace(get=lambda *args, **kwargs: Response()),
             "RUN_NOW": datetime(2026, 11, 23, tzinfo=timezone.utc)}
    with pytest.raises(RuntimeError, match="HTTP 403"):
        exec(compile(source(), str(NOTEBOOK), "exec"), scope)
    assert writes == []


def delta_table(writes):
    """A fake DeltaTable whose MERGEs are added to writes as ("merge", table, source frame, condition, steps)."""

    class DeltaTable:
        def __init__(self, table):
            self.table, self.steps = table, []

        @classmethod
        def forName(cls, session, table):
            return cls(table)

        def alias(self, name):
            return self

        def merge(self, frame, condition):
            self.frame, self.condition = frame, condition
            return self

        def whenMatchedUpdate(self, set):
            self.steps.append(set)
            return self

        def whenNotMatchedInsertAll(self):
            self.steps.append("insert all")
            return self

        def whenNotMatchedBySourceUpdate(self, set):
            self.steps.append(("not matched by source", set))
            return self

        def execute(self):
            writes.append(("merge", self.table, self.frame, self.condition, self.steps))

    return DeltaTable


def test_notebook_retries_throttling_using_server_delay():
    node = next(n for n in ast.walk(ast.parse(source()))
                if isinstance(n, ast.FunctionDef) and n.name == "cost_get")
    responses = iter([SimpleNamespace(status_code=429, headers={"Retry-After": "4"}),
                      SimpleNamespace(status_code=200, headers={})])
    waits = []
    scope = {"requests": SimpleNamespace(get=lambda *args, **kwargs: next(responses)),
             "time": SimpleNamespace(sleep=waits.append), "math": math, "cost_headers": {}}
    exec(compile(ast.Module(body=[node], type_ignores=[]), str(NOTEBOOK), "exec"), scope)
    assert scope["cost_get"]("https://graph.microsoft.com").status_code == 200
    assert waits == [4]


@pytest.mark.parametrize("existing, expected_days", [(False, 30), (True, 7)])
def test_notebook_writes_empty_results_for_each_completed_window(existing, expected_days):
    pytest.importorskip("pyspark")
    calls = []
    writes = []

    class Writer:
        def format(self, value):
            assert value == "delta"
            return self

        def mode(self, value):
            assert value == "overwrite"
            return self

        def saveAsTable(self, table):
            writes.append(table)

    class Response:
        status_code = 200

        def __init__(self, url):
            self.url = url

        def json(self):
            return {"billingMethodBalances": []} if "getTenantCreditBalance" in self.url else {"value": []}

    def get(url, **kwargs):
        calls.append(url)
        return Response(url)

    def frame(rows, schema):
        made = SimpleNamespace(rows=rows, schema=schema, write=Writer())
        made.alias = lambda _: made
        return made

    spark = SimpleNamespace(
        catalog=SimpleNamespace(tableExists=lambda _: existing),
        table=lambda _: SimpleNamespace(isEmpty=lambda: False),
        createDataFrame=frame,
    )
    scope = {
        "ENABLE_COST_MANAGEMENT": True, "_graph_token": lambda: "token", "spark": spark,
        "requests": SimpleNamespace(get=get), "RUN_NOW": RUN_NOW,
        "COWORK_GROUP_IDS": "", "RESOLVE_UPNS": True, "resolve_upns": lambda ids: {},
        "replace_rows": lambda df, table, where: writes.append((table, len(df.rows), where)),
        "date_in": lambda column, days: (column, tuple(days)),
        "same": tuple, "DeltaTable": delta_table(writes),
    }
    exec(compile(source(), str(NOTEBOOK), "exec"), scope)
    assert sum("serviceUsageRecords" in url for url in calls) == expected_days
    assert sum("fundingUsageRecords" in url for url in calls) == 2
    assert [entry[0] for entry in writes[:2]] == ["copilot_cost_service_daily", "copilot_cost_funding_monthly"]
    assert all(entry[1] == 0 for entry in writes[:2])
    assert writes[2] == "copilot_cost_balance"
    # The Cowork credits backfill 26 whole weeks on the first run, then recompute the weeks of the last 8 days.
    weeks = ((date(2026, 11, 15), date(2026, 11, 22)) if existing
             else tuple(date(2026, 5, 31) + timedelta(weeks=n) for n in range(26)))
    assert sum("userUsageRecords" in url for url in calls) == (8 if existing else 176)
    if existing:
        # An empty population is still merged, so no earlier member stays current.
        merge = writes.pop(4)
        assert merge[:2] == ("merge", "cowork_policy_members") and merge[2].rows == []
        assert merge[4][-1] == ("not matched by source", {"is_current": "false"})
    assert writes[3:] == ["copilot_cost_policy", *([] if existing else ["cowork_policy_members"]),
                          ("cowork_credits_api_weekly", 0, ("metric_date", weeks))]


def cowork_routes():
    limit = {"@odata.type": "#microsoft.graph.limitedCostManagementQuantity", "value": 1000, "unit": "copilotCredit"}
    unlimited = {"@odata.type": "#microsoft.graph.unlimitedCostManagementQuantity", "unit": "copilotCredit"}
    return {
        "/spendingPolicies": [{"@odata.type": "#microsoft.graph.selectedGroupsSpendingPolicy", "id": "p1",
                               "displayName": "Policy one", "status": "enabled", "billingMethods": "prepaidCredits",
                               "periodLimit": limit, "perUserLimit": unlimited}],
        "/spendingPolicies/p1/serviceSettings": [{"serviceId": "cowork", "state": "enabled"}],
        "/spendingPolicies/p1/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups": [{"id": G1}],
        f"/groups/{G1}/transitiveMembers": [{"id": U1, "userPrincipalName": "User.One@Example.com",
                                             "accountEnabled": True}],
        "/usageReports/serviceUsageRecords": [{"serviceId": "cowork", "consumedQuantity": 6, "unit": "copilotCredit"}],
        "/usageReports/userUsageRecords": [{"userId": user, "consumedQuantity": 3, "unit": "copilotCredit",
                                            "sessionCount": 1} for user in (U1, U9)],
    }


def run_cost_cell(writes, routes, *, fail_on=None, status=503):
    """Runs the cost cell with its tables in place, against fake Spark, Delta and Microsoft Graph. writes gets
    each table write; returns the URLs read."""
    calls = []

    class Response:
        headers = {}

        def __init__(self, body, status_code=200):
            self.body, self.status_code = body, status_code

        def json(self):
            return self.body

    def get(url, **kwargs):
        calls.append(url)
        if fail_on and fail_on in url:
            return Response({}, status)
        if "getTenantCreditBalance" in url:
            return Response({"billingMethodBalances": []})
        path = urlsplit(url).path.removeprefix("/beta/copilot/costManagement").removeprefix("/v1.0")
        return Response({"value": routes.get(path, [])})

    class Writer:
        def __init__(self, frame):
            self.frame, self.how = frame, "create"

        def format(self, kind):
            assert kind == "delta"
            return self

        def mode(self, how):
            self.how = how
            return self

        def saveAsTable(self, table):
            writes.append((self.how, table, self.frame))

    class Frame:
        def __init__(self, rows, schema):
            self.rows, self.schema, self.write = list(rows), schema, Writer(self)

        def alias(self, name):
            return self

    spark = SimpleNamespace(catalog=SimpleNamespace(tableExists=lambda _: True),
                            table=lambda _: SimpleNamespace(isEmpty=lambda: False), createDataFrame=Frame)
    scope = {
        "ENABLE_COST_MANAGEMENT": True, "_graph_token": lambda: "token", "spark": spark, "RUN_NOW": RUN_NOW,
        "requests": SimpleNamespace(get=get), "time": SimpleNamespace(sleep=lambda _: None),
        "COWORK_GROUP_IDS": "", "RESOLVE_UPNS": True,
        "resolve_upns": lambda ids: {user: "Other.Nine@Example.com" for user in ids if user == U9},
        "replace_rows": lambda frame, table, where: writes.append(("replace", table, frame, where)),
        "date_in": lambda column, days: (column, tuple(days)),
        "same": lambda columns: tuple(columns), "DeltaTable": delta_table(writes),
    }
    exec(compile(source(), str(NOTEBOOK), "exec"), scope)
    return calls


def typed(frame):
    """The frame's rows, once each value is checked to have the Python type Spark takes for its column."""
    for row in frame.rows:
        assert len(row) == len(frame.schema.fields)
        for value, field in zip(row, frame.schema.fields):
            assert value is None or type(value) is PYTHON_TYPES[type(field.dataType).__name__], (field.name, value)
    return frame.rows


def test_notebook_writes_the_cowork_tables():
    pytest.importorskip("pyspark")
    writes = []
    calls = run_cost_cell(writes, cowork_routes())
    # The service report's 7 days are reused; the credits' first day, a Sunday, is read for its service split.
    assert sum("serviceUsageRecords" in url for url in calls) == 8
    tables = {entry[1]: entry for entry in writes}

    how, _, policy = tables["copilot_cost_policy"]
    assert how == "overwrite"
    assert typed(policy) == [("p1", "Policy one", 1000.0, None, "Cowork", "selectedGroups", "enabled",
                              "prepaidCredits", True, False, 1, LOADED, LOADED)]

    how, _, members, condition, steps = tables["cowork_policy_members"]
    assert (how, condition) == ("merge", ("user_id", "spending_policy_id", "source"))
    assert steps[0]["first_seen_date"] == "coalesce(t.first_seen_date, s.first_seen_date)"
    assert steps[0]["last_seen_date"] == "s.last_seen_date"
    assert steps[1:] == ["insert all", ("not matched by source", {"is_current": "false"})]
    assert typed(members) == [(U1, "user.one@example.com", "p1", G1, "api", True, date(2026, 11, 23),
                               date(2026, 11, 23), True, LOADED)]

    how, _, weekly, where = tables["cowork_credits_api_weekly"]
    assert (how, where) == ("replace", ("metric_date", (date(2026, 11, 15), date(2026, 11, 22))))
    assert [field.name for field in weekly.schema.fields] == [
        "person_id", "user_principal_name", "entra_id", "people_historical_id", "service_id", "service_name",
        "spending_policy_id", "metric_date", "session_count", "spending_policy_limit", "credits_used", "user_limit",
        "is_estimate", "days_covered", "_loaded_at"]
    one, nine = ("user.one@example.com",) * 2, ("other.nine@example.com",) * 2
    outside = "00000000-0000-0000-0000-000000000000"
    assert typed(weekly) == [
        (*one, U1, None, "cowork", "Cowork", "p1", date(2026, 11, 15), 7, 1000, 21.0, None, False, 7, LOADED),
        (*one, U1, None, "cowork", "Cowork", "p1", date(2026, 11, 22), 1, 1000, 3.0, None, False, 1, LOADED),
        (*nine, U9, None, "cowork", "Cowork", outside, date(2026, 11, 15), 7, None, 21.0, None, False, 7, LOADED),
        (*nine, U9, None, "cowork", "Cowork", outside, date(2026, 11, 22), 1, None, 3.0, None, False, 1, LOADED),
    ]


@pytest.mark.parametrize("part", ["serviceSettings", "transitiveMembers", "userUsageRecords"])
def test_cowork_read_failure_leaves_the_cowork_tables_as_they_are(part, capsys):
    pytest.importorskip("pyspark")
    writes = []
    run_cost_cell(writes, cowork_routes(), fail_on=part)
    assert [entry[1] for entry in writes] == ["copilot_cost_service_daily", "copilot_cost_funding_monthly",
                                              "copilot_cost_balance"]
    out = capsys.readouterr().out
    assert "Cowork reads failed" in out and "HTTP 503" in out


@pytest.mark.parametrize("part, kept, permission", [
    ("userUsageRecords", "cowork_policy_members", "CopilotCostManagement-UserData.Read.All"),
    ("transitiveMembers", "cowork_credits_api_weekly", "GroupMember.Read.All"),
])
def test_missing_cowork_permission_leaves_only_that_table(part, kept, permission, capsys):
    pytest.importorskip("pyspark")
    writes = []
    run_cost_cell(writes, cowork_routes(), fail_on=part, status=403)
    assert [entry[1] for entry in writes] == ["copilot_cost_service_daily", "copilot_cost_funding_monthly",
                                              "copilot_cost_balance", "copilot_cost_policy", kept]
    assert permission in capsys.readouterr().out
