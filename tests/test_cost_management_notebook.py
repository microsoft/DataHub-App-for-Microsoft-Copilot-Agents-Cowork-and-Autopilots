import ast
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest


NOTEBOOK = Path("fabric/notebooks/credit-consumption/Ingest_Studio.ipynb")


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

    spark = SimpleNamespace(
        catalog=SimpleNamespace(tableExists=lambda _: existing),
        createDataFrame=lambda rows, schema: SimpleNamespace(rows=rows, schema=schema, write=Writer()),
    )
    scope = {
        "ENABLE_COST_MANAGEMENT": True, "_graph_token": lambda: "token", "spark": spark,
        "requests": SimpleNamespace(get=get), "RUN_NOW": datetime(2026, 11, 23, tzinfo=timezone.utc),
        "replace_rows": lambda df, table, where: writes.append((table, len(df.rows), where)),
        "date_in": lambda column, days: (column, tuple(days)),
    }
    exec(compile(source(), str(NOTEBOOK), "exec"), scope)
    assert sum("serviceUsageRecords" in url for url in calls) == expected_days
    assert sum("fundingUsageRecords" in url for url in calls) == 2
    assert [entry[0] for entry in writes[:2]] == ["copilot_cost_service_daily", "copilot_cost_funding_monthly"]
    assert all(entry[1] == 0 for entry in writes[:2])
    assert writes[2] == "copilot_cost_balance"
