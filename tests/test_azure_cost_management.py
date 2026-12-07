from datetime import date, datetime, timezone
from pathlib import Path
import re
from urllib.parse import parse_qs, unquote, urlsplit

import duckdb
import pytest

from valuelens_core.cost_management import OUTSIDE_POLICY
from valuelens_jobs.collect.cost_management import (BALANCE, FUNDING, MEMBERS, POLICY, SERVICE, WEEKLY,
                                                    collect_cost_management)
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
    """routes: {path: collection} for the Cowork reads; any other Cowork read is an empty collection."""

    def __init__(self, fail_on=None, status=503, routes=None):
        self.fail_on = fail_on
        self.status = status
        self.routes = routes or {}
        self.calls = []

    def get(self, url):
        self.calls.append(url)
        if self.fail_on and self.fail_on in url:
            return Response({}, self.status)
        path = urlsplit(url).path.removeprefix("/beta/copilot/costManagement").removeprefix("/v1.0")
        if path in self.routes:
            return Response({"value": self.routes[path]})
        if "getTenantCreditBalance" in url:
            return Response({"billingMethodBalances": [
                {"billingMethod": "prepaidCredits", "consumedQuantity": 10, "remainingQuantity": 90,
                 "unit": "copilotCredit", "dataStatus": {"lastModifiedDateTime": "2026-11-23T00:00:00Z"}}
            ]})
        if "serviceUsageRecords" in url:
            return Response({"value": [{"serviceId": "cowork", "consumedQuantity": 3, "unit": "copilotCredit"}]})
        if "fundingUsageRecords" in url:
            assert "month" in parse_qs(urlsplit(url).query)
            return Response({"value": [{"fundingClass": "prepaid", "consumedQuantity": 12,
                                        "unit": "copilotCredit", "dataStatus": None}]})
        return Response({"value": []})

    def request(self, method, url, json):
        """Graph $batch for the UPN lookup of users with usage who aren't Cowork members."""
        self.calls.append(url)
        ids = re.findall(r"'([^']+)'", unquote(json["requests"][0]["url"]))
        users = [{"id": user, "userPrincipalName": f"Other.{user[:8]}@Example.com"} for user in ids]
        return Response({"responses": [{"id": "0", "status": 200, "body": {"value": users}}]})


G1 = "00000101-1111-2222-3333-444444444444"
U1, U2, U3, U9 = (f"0000000{n}-1111-2222-3333-444444444444" for n in (1, 2, 3, 9))


def cowork_routes(*members):
    limit = {"@odata.type": "#microsoft.graph.limitedCostManagementQuantity", "value": 1000, "unit": "copilotCredit"}
    unlimited = {"@odata.type": "#microsoft.graph.unlimitedCostManagementQuantity", "unit": "copilotCredit"}
    return {
        "/spendingPolicies": [{"@odata.type": "#microsoft.graph.selectedGroupsSpendingPolicy", "id": "p1",
                               "displayName": "Policy one", "status": "enabled", "billingMethods": "prepaidCredits",
                               "periodLimit": limit, "perUserLimit": unlimited}],
        "/spendingPolicies/p1/serviceSettings": [{"serviceId": "cowork", "state": "enabled"}],
        "/spendingPolicies/p1/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups": [{"id": G1}],
        f"/groups/{G1}/transitiveMembers": [{"id": user, "userPrincipalName": f"User.{user[:8]}@Example.com",
                                             "accountEnabled": True} for user in members or (U1, U3)],
        "/usageReports/userUsageRecords": [{"userId": user, "consumedQuantity": 4, "unit": "copilotCredit",
                                            "sessionCount": 2} for user in (U1, U9)],
    }


def rows(store, table):
    path = store.path(f"raw/{table}/part-0.parquet").as_posix()
    return duckdb.sql(f"SELECT * FROM read_parquet('{path}') ORDER BY ALL").fetchall()


def test_collect_restates_recent_days_and_preserves_history(tmp_path):
    store = LocalStore(tmp_path)
    api = Api()
    now = datetime(2026, 11, 23, tzinfo=timezone.utc)
    result = collect_cost_management(api, store, Settings(), now=now)
    assert result == {BALANCE: 1, FUNDING: 2, SERVICE: 30, POLICY: 0, MEMBERS: 0, WEEKLY: 0}
    assert len([url for url in api.calls if "serviceUsageRecords" in url]) == 30
    api = Api()
    collect_cost_management(api, store, Settings(), now=now)
    assert len([url for url in api.calls if "serviceUsageRecords" in url]) == 7
    assert len(rows(store, SERVICE)) == 30
    assert len(rows(store, FUNDING)) == 2
    assert rows(store, BALANCE)[0][2] is None


def test_failed_report_does_not_replace_previous_data(tmp_path, caplog):
    store = LocalStore(tmp_path)
    now = datetime(2026, 11, 23, tzinfo=timezone.utc)
    collect_cost_management(Api(routes=cowork_routes()), store, Settings(), now=now)
    names = (SERVICE, FUNDING, BALANCE, POLICY, MEMBERS, WEEKLY)
    before = {name: store.path(f"raw/{name}/part-0.parquet").read_bytes() for name in names}
    with pytest.raises(RuntimeError, match="HTTP 503"):
        collect_cost_management(Api("fundingUsageRecords", routes=cowork_routes()), store, Settings(), now=now)
    assert before == {name: store.path(f"raw/{name}/part-0.parquet").read_bytes() for name in before}
    # A failed Cowork read leaves only the Cowork tables as they were.
    for part in ("transitiveMembers", "userUsageRecords"):
        result = collect_cost_management(Api(part, routes=cowork_routes()), store, Settings(), now=now)
        assert set(result) == {SERVICE, FUNDING, BALANCE}
        assert all(store.path(f"raw/{name}/part-0.parquet").read_bytes() == before[name]
                   for name in (POLICY, MEMBERS, WEEKLY))
    assert "Cowork reads failed" in caplog.text and "HTTP 503" in caplog.text
    # Without permission to read per-user usage, only the credits table is left as it was.
    result = collect_cost_management(Api("userUsageRecords", 403, routes=cowork_routes()), store, Settings(), now=now)
    assert set(result) == {SERVICE, FUNDING, BALANCE, POLICY, MEMBERS}
    assert store.path(f"raw/{WEEKLY}/part-0.parquet").read_bytes() == before[WEEKLY]


def test_cowork_tables_keep_history_and_the_day_members_were_first_seen(tmp_path):
    store = LocalStore(tmp_path)
    first, second = datetime(2026, 11, 23, tzinfo=timezone.utc), datetime(2026, 11, 30, tzinfo=timezone.utc)
    api = Api(routes=cowork_routes())
    result = collect_cost_management(api, store, Settings(), now=first)
    assert (result[POLICY], result[MEMBERS], result[WEEKLY]) == (1, 2, 52)
    assert len([url for url in api.calls if "userUsageRecords" in url]) == 176
    # The 30 days the service report read are reused for the credits' service split.
    assert len([url for url in api.calls if "serviceUsageRecords" in url]) == 176

    api = Api(routes=cowork_routes(U1, U2))
    collect_cost_management(api, store, Settings(), now=second)
    assert len([url for url in api.calls if "userUsageRecords" in url]) == 8
    assert [row[:8] for row in rows(store, MEMBERS)] == [
        (U1, "user.00000001@example.com", "p1", G1, "api", True, date(2026, 11, 23), date(2026, 11, 30)),
        (U2, "user.00000002@example.com", "p1", G1, "api", True, date(2026, 11, 30), date(2026, 11, 30)),
        (U3, "user.00000003@example.com", "p1", G1, "api", True, date(2026, 11, 23), date(2026, 11, 23)),
    ]
    assert [row[8] for row in rows(store, MEMBERS)] == [True, True, False]
    assert rows(store, POLICY)[0][:11] == ("p1", "Policy one", 1000.0, None, "Cowork", "selectedGroups", "enabled",
                                           "prepaidCredits", True, False, 2)
    weekly = {(row[2], row[7]): row for row in rows(store, WEEKLY)}
    assert len(weekly) == 54
    assert weekly[U1, date(2026, 5, 31)][:14] == (
        "user.00000001@example.com", "user.00000001@example.com", U1, None, "cowork", "Cowork", "p1",
        date(2026, 5, 31), 14, 1000, 28.0, None, False, 7)
    assert [weekly[U1, week][13] for week in (date(2026, 11, 22), date(2026, 11, 29))] == [7, 1]
    assert weekly[U9, date(2026, 11, 29)][:7] == ("other.00000009@example.com", "other.00000009@example.com", U9,
                                                  None, "cowork", "Cowork", OUTSIDE_POLICY)

    # Only the latest run's members are current; a skipped read leaves them as they were.
    collect_cost_management(Api("transitiveMembers", 403, routes=cowork_routes()), store, Settings(), now=second)
    assert [row[8] for row in rows(store, MEMBERS)] == [True, True, False]
    empty = {**cowork_routes(), f"/groups/{G1}/transitiveMembers": []}
    collect_cost_management(Api(routes=empty), store, Settings(), now=second)
    assert [row[8] for row in rows(store, MEMBERS)] == [False, False, False]


def test_cowork_population_falls_back_to_the_configured_groups(tmp_path):
    store = LocalStore(tmp_path)
    now = datetime(2026, 11, 23, tzinfo=timezone.utc)
    settings = Settings(cowork_group_ids=f" {G1.upper()} ;")
    result = collect_cost_management(Api("/spendingPolicies", 403, routes=cowork_routes()), store, settings, now=now)
    assert result[POLICY] == 0
    assert [row[:8] for row in rows(store, MEMBERS)] == [
        (U1, "user.00000001@example.com", None, G1, "groups", True, date(2026, 11, 23), date(2026, 11, 23)),
        (U3, "user.00000003@example.com", None, G1, "groups", True, date(2026, 11, 23), date(2026, 11, 23)),
    ]
    assert {row[6] for row in rows(store, WEEKLY)} == {None}
    with pytest.raises(ValueError, match="Cowork group IDs"):
        collect_cost_management(Api(), store, Settings(cowork_group_ids="not-a-group"), now=now)


def test_collection_is_explicitly_opt_in():
    assert not Settings.from_env({}).cost_management
    assert Settings.from_env({"VALUELENS_COST_MANAGEMENT": "true"}).cost_management
    assert Settings.from_env({"VALUELENS_COWORK_GROUP_IDS": f" {G1} "}).cowork_group_ids == G1
    enabled = Settings(modules=frozenset({"consumption"}), cost_management=True)
    assert set(publish.COST_MANAGEMENT).issubset(jobs_main.publish_targets(enabled))
    assert not set(publish.COST_MANAGEMENT).intersection(jobs_main.publish_targets(Settings()))


def test_migration_matches_collector_schema():
    migrations = Path(__file__).parents[1] / "azure" / "sql" / "migrations"
    sql = "".join((migrations / name).read_text(encoding="utf-8")
                  for name in ("V012__copilot_cost_management.sql", "V013__cowork_policy_members.sql"))
    tables = dict(re.findall(r"CREATE TABLE dbo\.(\w+) \((.*?)\n\);", sql, re.S))
    assert set(tables) == set(SCHEMAS)
    for name, columns in SCHEMAS.items():
        actual = re.findall(r"\[(\w+)\] ([A-Z0-9]+(?:\(\d+\))?) NULL", tables[name])
        assert actual == [(column, publish.sql_type(kind)) for column, kind in columns]
