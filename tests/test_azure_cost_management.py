from datetime import datetime, timezone
from pathlib import Path
import re
from urllib.parse import parse_qs, urlsplit

import duckdb
import pytest

from valuelens_jobs.collect.cost_management import BALANCE, FUNDING, SERVICE, collect_cost_management
from valuelens_jobs.config import Settings
from valuelens_jobs import __main__ as jobs_main, publish
from valuelens_jobs.collect.cost_management import SCHEMAS
from valuelens_jobs.storage import LocalStore


class Response:
    def __init__(self, value, status=200):
        self.value = value
        self.status_code = status

    def json(self):
        return self.value


class Api:
    def __init__(self, fail_on=None):
        self.fail_on = fail_on
        self.calls = []

    def get(self, url):
        self.calls.append(url)
        if self.fail_on and self.fail_on in url:
            return Response({}, 503)
        if "getTenantCreditBalance" in url:
            return Response({"billingMethodBalances": [
                {"billingMethod": "prepaidCredits", "consumedQuantity": 10, "remainingQuantity": 90,
                 "unit": "copilotCredit", "dataStatus": {"lastModifiedDateTime": "2026-11-23T00:00:00Z"}}
            ]})
        if "serviceUsageRecords" in url:
            return Response({"value": [{"serviceId": "cowork", "consumedQuantity": 3, "unit": "copilotCredit"}]})
        assert "month" in parse_qs(urlsplit(url).query)
        return Response({"value": [{"fundingClass": "prepaid", "consumedQuantity": 12,
                                    "unit": "copilotCredit", "dataStatus": None}]})


def rows(store, table):
    path = store.path(f"raw/{table}/part-0.parquet").as_posix()
    return duckdb.sql(f"SELECT * FROM read_parquet('{path}') ORDER BY ALL").fetchall()


def test_collect_restates_recent_days_and_preserves_history(tmp_path):
    store = LocalStore(tmp_path)
    api = Api()
    now = datetime(2026, 11, 23, tzinfo=timezone.utc)
    result = collect_cost_management(api, store, Settings(), now=now)
    assert result == {BALANCE: 1, FUNDING: 2, SERVICE: 30}
    assert len([url for url in api.calls if "serviceUsageRecords" in url]) == 30
    api = Api()
    collect_cost_management(api, store, Settings(), now=now)
    assert len([url for url in api.calls if "serviceUsageRecords" in url]) == 7
    assert len(rows(store, SERVICE)) == 30
    assert len(rows(store, FUNDING)) == 2
    assert rows(store, BALANCE)[0][2] is None


def test_failed_report_does_not_replace_previous_data(tmp_path):
    store = LocalStore(tmp_path)
    now = datetime(2026, 11, 23, tzinfo=timezone.utc)
    collect_cost_management(Api(), store, Settings(), now=now)
    before = {name: store.path(f"raw/{name}/part-0.parquet").read_bytes() for name in (SERVICE, FUNDING, BALANCE)}
    with pytest.raises(RuntimeError, match="HTTP 503"):
        collect_cost_management(Api("fundingUsageRecords"), store, Settings(), now=now)
    assert before == {name: store.path(f"raw/{name}/part-0.parquet").read_bytes() for name in before}


def test_collection_is_explicitly_opt_in():
    assert not Settings.from_env({}).cost_management
    assert Settings.from_env({"VALUELENS_COST_MANAGEMENT": "true"}).cost_management
    enabled = Settings(modules=frozenset({"consumption"}), cost_management=True)
    assert set(publish.COST_MANAGEMENT).issubset(jobs_main.publish_targets(enabled))
    assert not set(publish.COST_MANAGEMENT).intersection(jobs_main.publish_targets(Settings()))


def test_migration_matches_collector_schema():
    sql = (Path(__file__).parents[1] / "azure" / "sql" / "migrations" /
           "V012__copilot_cost_management.sql").read_text(encoding="utf-8")
    tables = dict(re.findall(r"CREATE TABLE dbo\.(\w+) \((.*?)\n\);", sql, re.S))
    assert set(tables) == set(SCHEMAS)
    for name, columns in SCHEMAS.items():
        actual = re.findall(r"\[(\w+)\] ([A-Z0-9]+(?:\(\d+\))?) NULL", tables[name])
        assert actual == [(column, publish.sql_type(kind)) for column, kind in columns]
