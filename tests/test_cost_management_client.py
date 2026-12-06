from datetime import date, datetime, timezone
from urllib.parse import parse_qs, urlsplit

import pytest

from valuelens_core import cost_management as cost


class Response:
    def __init__(self, body, status=200):
        self.body = body
        self.status_code = status

    def json(self):
        return self.body


def test_service_usage_requests_a_completed_day_and_follows_next_link():
    next_link = "https://graph.microsoft.com/beta/copilot/costManagement/usageReports/serviceUsageRecords?$skiptoken=abc"
    urls = []

    def get(url):
        urls.append(url)
        if len(urls) == 1:
            return Response({"value": [{"serviceId": "one", "consumedQuantity": 1, "unit": "copilotCredit"}], "@odata.nextLink": next_link})
        return Response({"value": [{"serviceId": "two", "consumedQuantity": 2, "unit": "copilotCredit"}]})

    rows = cost.service_usage(get, date(2026, 11, 22), now=datetime(2026, 11, 23, tzinfo=timezone.utc))
    assert [row["serviceId"] for row in rows] == ["one", "two"]
    assert parse_qs(urlsplit(urls[0]).query) == {
        "startDate": ["2026-11-22"], "endDate": ["2026-11-23"], "$top": ["100"]
    }
    assert urls[1] == next_link


@pytest.mark.parametrize("link", ["https://example.com/next", "http://graph.microsoft.com/next"])
def test_service_usage_rejects_untrusted_paging_links(link):
    with pytest.raises(ValueError, match="unsafe continuation"):
        cost.service_usage(lambda _: Response({"value": [], "@odata.nextLink": link}),
                           date(2026, 11, 22), now=datetime(2026, 11, 23, tzinfo=timezone.utc))


def test_service_usage_rejects_repeated_link_and_incomplete_day():
    link = "https://graph.microsoft.com/beta/next"
    with pytest.raises(ValueError, match="repeated"):
        cost.service_usage(lambda _: Response({"value": [], "@odata.nextLink": link}),
                           date(2026, 11, 22), now=datetime(2026, 11, 23, tzinfo=timezone.utc))
    with pytest.raises(ValueError, match="completed UTC day"):
        cost.service_usage(lambda _: pytest.fail("must not call Graph"), date(2026, 11, 23),
                           now=datetime(2026, 11, 23, tzinfo=timezone.utc))


def test_funding_and_balance_keep_source_data_and_surface_failures():
    balance = {"billingMethod": "prepaidCredits", "consumedQuantity": 10, "remainingQuantity": 50, "unit": "copilotCredit"}
    assert cost.tenant_balance(lambda _: Response({"billingMethodBalances": [balance]})) == [balance]
    with pytest.raises(RuntimeError, match="HTTP 503"):
        cost.funding_usage(lambda _: Response({}, 503), "2026-11")
    with pytest.raises(ValueError, match="expected a collection"):
        cost.funding_usage(lambda _: Response({"value": None}), "2026-11")
    with pytest.raises(ValueError, match="YYYY-MM"):
        cost.funding_usage(lambda _: pytest.fail("must not call Graph"), "2026-1")


def test_invalid_or_duplicate_quantities_are_not_returned():
    duplicate = {"serviceId": "one", "consumedQuantity": 1, "unit": "copilotCredit"}
    with pytest.raises(ValueError, match="duplicate serviceId"):
        cost.service_usage(lambda _: Response({"value": [duplicate, duplicate]}), date(2026, 11, 22),
                           now=datetime(2026, 11, 23, tzinfo=timezone.utc))
    with pytest.raises(ValueError, match="invalid consumedQuantity"):
        cost.funding_usage(lambda _: Response({"value": [{"fundingClass": "prepaid",
                                                          "consumedQuantity": None, "unit": "copilotCredit"}]}),
                           "2026-11")


# Cowork population and credits. NOW is a Wednesday: incremental runs read 2026-11-15 (Sunday) to 2026-11-24.
NOW = datetime(2026, 11, 25, 6, 30, tzinfo=timezone.utc)
TODAY = date(2026, 11, 25)
LOADED = datetime(2026, 11, 25, 6, 30)
WEEK1, WEEK2 = date(2026, 11, 15), date(2026, 11, 22)


def guid(n):
    return f"{n:08x}-1111-2222-3333-444444444444"


G1, G2, G3 = guid(0x101), guid(0x102), guid(0x103)


def assigned(policy_id):
    return f"/spendingPolicies/{policy_id}/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups"


def quantity(value):
    if value is None:
        return {"@odata.type": "#microsoft.graph.unlimitedCostManagementQuantity", "unit": "copilotCredit"}
    return {"@odata.type": "#microsoft.graph.limitedCostManagementQuantity", "value": value, "unit": "copilotCredit"}


def policy(policy_id, audience, status="enabled", limit=None, per_user=None):
    return {"@odata.type": f"#microsoft.graph.{audience}SpendingPolicy", "id": policy_id,
            "displayName": f"Policy {policy_id}", "status": status, "billingMethods": "prepaidCredits,payAsYouGo",
            "periodLimit": quantity(limit), "perUserLimit": quantity(per_user)}


def states(**services):
    return [{"serviceId": service, "state": state} for service, state in services.items()]


def member(n, enabled=True, user_type=None):
    row = {"@odata.type": "#microsoft.graph.user", "id": guid(n).upper(), "userPrincipalName": f"User{n}@Example.com",
           "accountEnabled": enabled}
    return row if user_type is None else {**row, "userType": user_type}


def usage(n, quantity, sessions=None):
    return {"userId": guid(n), "consumedQuantity": quantity, "unit": "copilotCredit", "sessionCount": sessions}


def service(service_id, quantity):
    return {"serviceId": service_id, "consumedQuantity": quantity, "unit": "copilotCredit"}


class Graph:
    """Answers by path (and startDate): a list is a collection, an int an HTTP status; unlisted reads are empty."""

    def __init__(self, routes):
        self.routes = routes
        self.urls = []

    def get(self, url):
        self.urls.append(url)
        parts = urlsplit(url)
        path = parts.path.removeprefix("/beta/copilot/costManagement").removeprefix("/v1.0")
        day = parse_qs(parts.query).get("startDate")
        answer = self.routes.get(path + (f"@{day[0]}" if day else ""), [])
        return Response({}, answer) if isinstance(answer, int) else Response({"value": answer})

    def paths(self, part):
        return [urlsplit(url).path.rsplit("/", 2)[-2] if "userBalances" in url else parse_qs(urlsplit(url).query)
                .get("startDate", [None])[0] for url in self.urls if part in url]


def test_population_comes_from_enabled_policies_with_cowork_enabled():
    graph = Graph({
        "/spendingPolicies": [policy("pa", "selectedGroups", limit=10000, per_user=500.4), policy("pb", "allUsers"),
                              policy("pc", "selectedGroups", status="disabled"), policy("pd", "selectedGroups")],
        "/spendingPolicies/pa/serviceSettings": states(cowork="enabled", workIQ="enabled"),
        "/spendingPolicies/pb/serviceSettings": states(cowork="enabled", workIQ="disabled"),
        "/spendingPolicies/pc/serviceSettings": states(cowork="enabled"),
        "/spendingPolicies/pd/serviceSettings": states(cowork="disabled", workIQ="enabled"),
        assigned("pa"): [{"id": G2}, {"id": G1.upper()}],
        assigned("pd"): [{"id": G3}],
        f"/groups/{G1}/transitiveMembers": [member(1), member(2, enabled=False),
                                            {"@odata.type": "#microsoft.graph.group", "id": G3}],
        f"/groups/{G2}/transitiveMembers": [member(1), member(3)],
        f"/groups/{G3}/transitiveMembers": [member(7)],
        "/users": [member(4, user_type="Member"), member(5, user_type="Guest"),
                   member(6, enabled=False, user_type="Member")],
        "/usageReports/userUsageRecords@2026-11-16": [usage(1, 4, 2), usage(7, 6, 3), usage(9, 1)],
        "/usageReports/serviceUsageRecords@2026-11-16": [service("cowork", 30), service("workIQ", 10)],
    })
    resolved = []

    def resolve(ids):
        resolved.extend(ids)
        return {i.upper(): "User9@Example.com" for i in ids}

    tables = cost.cowork_tables(graph.get, initial=False, now=NOW, resolve_upns=resolve)

    assert tables.members == [
        (guid(1), "user1@example.com", "pa", G1, "api", True, TODAY, TODAY, True, LOADED),
        (guid(3), "user3@example.com", "pa", G2, "api", True, TODAY, TODAY, True, LOADED),
        (guid(4), "user4@example.com", "pb", None, "api", True, TODAY, TODAY, True, LOADED),
    ]
    billing = "prepaidCredits,payAsYouGo"
    assert tables.policies == [
        ("pa", "Policy pa", 10000.0, 500.4, "Cowork;WorkIQ", "selectedGroups", "enabled", billing, True, True, 2,
         LOADED, LOADED),
        ("pb", "Policy pb", None, None, "Cowork", "allUsers", "enabled", billing, True, False, 1, LOADED, LOADED),
        ("pc", "Policy pc", None, None, "Cowork", "selectedGroups", "disabled", billing, True, False, None,
         LOADED, LOADED),
        ("pd", "Policy pd", None, None, "WorkIQ", "selectedGroups", "enabled", billing, False, True, 1,
         LOADED, LOADED),
    ]
    assert not [url for url in graph.urls if "/pc/microsoft.graph" in url]
    assert resolved == [guid(9)]
    attributed = {(row[0], row[4]): (row[6], row[9], row[11]) for row in tables.weekly}
    assert attributed == {
        ("user1@example.com", "cowork"): ("pa", 10000, 500), ("user1@example.com", "workIQ"): ("pa", 10000, 500),
        ("user7@example.com", "cowork"): (cost.OUTSIDE_POLICY, None, None),
        ("user7@example.com", "workIQ"): ("pd", None, None),
        ("user9@example.com", "cowork"): (cost.OUTSIDE_POLICY, None, None),
        ("user9@example.com", "workIQ"): (cost.OUTSIDE_POLICY, None, None),
    }
    assert tables.weeks == [WEEK1, WEEK2] and tables.warnings == []


def test_a_user_in_several_cowork_policies_is_attributed_by_their_balance_or_preference():
    graph = Graph({
        "/spendingPolicies": [policy("p1", "allUsers"), policy("p2", "selectedGroups")],
        "/spendingPolicies/p1/serviceSettings": states(cowork="enabled"),
        "/spendingPolicies/p2/serviceSettings": states(cowork="enabled"),
        assigned("p2"): [{"id": G1}],
        f"/groups/{G1}/transitiveMembers": [member(1), member(2), member(3)],
        "/users": [member(n, user_type="Member") for n in (1, 2, 3, 4)],
        f"/userBalances/{guid(2)}/serviceBalances": [{"serviceId": "workIQ", "spendingPolicyId": "p2"},
                                                     {"serviceId": "cowork", "spendingPolicyId": "P1"}],
        f"/userBalances/{guid(1)}/serviceBalances": 404,
        "/usageReports/userUsageRecords@2026-11-16": [usage(2, 5)],
        "/usageReports/serviceUsageRecords@2026-11-16": [service("cowork", 5)],
    })

    tables = cost.cowork_tables(graph.get, initial=False, now=NOW, balance_lookup_limit=2)

    # With usage first, then by ID; the third user is past the limit.
    assert graph.paths("userBalances") == [guid(2), guid(1)]
    assert all("$filter=serviceId%20eq%20'cowork'" in url for url in graph.urls if "userBalances" in url)
    primary = {(row[0], row[2]): row[5] for row in tables.members}
    assert primary == {(guid(1), "p1"): False, (guid(1), "p2"): True, (guid(2), "p1"): True,
                       (guid(2), "p2"): False, (guid(3), "p1"): False, (guid(3), "p2"): True,
                       (guid(4), "p1"): True}
    assert [(row[0], row[6]) for row in tables.weekly] == [("user2@example.com", "p1")]
    assert any("1 user(s)" in warning for warning in tables.warnings)

    graph.routes[f"/userBalances/{guid(2)}/serviceBalances"] = 403
    tables = cost.cowork_tables(graph.get, initial=False, now=NOW)
    assert {row[0] for row in tables.members if row[5] and row[2] == "p2"} == {guid(1), guid(2), guid(3)}
    assert any("CopilotCostManagement-UserData.Read.All" in warning for warning in tables.warnings)


@pytest.mark.parametrize("policies", [403, 404, "no Cowork policy"])
def test_population_falls_back_to_the_cowork_group_ids(policies):
    routes = {
        "/spendingPolicies": policies,
        f"/groups/{G1}/transitiveMembers": [member(1), member(2)],
        f"/groups/{G2}/transitiveMembers": [member(2), member(3, enabled=False)],
        "/usageReports/userUsageRecords@2026-11-16": [usage(1, 2)],
        "/usageReports/serviceUsageRecords@2026-11-16": [service("cowork", 2)],
    }
    if policies == "no Cowork policy":
        routes["/spendingPolicies"] = [policy("p1", "allUsers"), policy("p2", "selectedGroups", status="disabled")]
        routes["/spendingPolicies/p1/serviceSettings"] = states(cowork="disabled", workIQ="enabled")
        routes["/spendingPolicies/p2/serviceSettings"] = states(cowork="enabled")
    graph = Graph(routes)

    tables = cost.cowork_tables(graph.get, initial=False, now=NOW,
                                group_ids=cost.parse_group_ids(f"{G2.upper()}; {G1},"))

    assert tables.members == [(guid(1), "user1@example.com", None, G1, "groups", True, TODAY, TODAY, True, LOADED),
                              (guid(2), "user2@example.com", None, G1, "groups", True, TODAY, TODAY, True, LOADED)]
    policy_id = None if isinstance(policies, int) else cost.OUTSIDE_POLICY
    assert [(row[0], row[6]) for row in tables.weekly] == [("user1@example.com", policy_id)]
    assert (tables.policies is None) == isinstance(policies, int)
    assert any("CopilotCostManagement-Policy.Read.All" in warning for warning in tables.warnings) == (policies == 403)


def test_credits_are_split_by_the_days_service_shares():
    graph = Graph({
        "/spendingPolicies": [],
        "/usageReports/userUsageRecords@2026-11-16": [usage(1, 8, 4), usage(2, 32, 6)],
        "/usageReports/userUsageRecords@2026-11-22": [usage(1, 5, 3)],
        "/usageReports/userUsageRecords@2026-11-23": [usage(1, 2, 1)],
        "/usageReports/userUsageRecords@2026-11-24": 404,
        "/usageReports/serviceUsageRecords@2026-11-22": [service("cowork", 5), service("workIQ", 0)],
    })
    already_read = {date(2026, 11, 16): [service("cowork", 30), service("workIQ", 10)]}

    tables = cost.cowork_tables(graph.get, initial=False, now=NOW, service_days=already_read)

    u1, u2, outside = guid(1), guid(2), cost.OUTSIDE_POLICY
    assert tables.weekly == [
        (u1, None, u1, None, "cowork", "Cowork", outside, WEEK1, 3, None, 6.0, None, True, 7, LOADED),
        (u1, None, u1, None, "cowork", "Cowork", outside, WEEK2, 3, None, 5.0, None, False, 2, LOADED),
        (u1, None, u1, None, "unattributed", "Other", outside, WEEK2, 1, None, 2.0, None, True, 2, LOADED),
        (u1, None, u1, None, "workIQ", "WorkIQ", outside, WEEK1, 1, None, 2.0, None, True, 7, LOADED),
        (u2, None, u2, None, "cowork", "Cowork", outside, WEEK1, 5, None, 24.0, None, True, 7, LOADED),
        (u2, None, u2, None, "workIQ", "WorkIQ", outside, WEEK1, 2, None, 8.0, None, True, 7, LOADED),
    ]
    # Summed over users, the estimate reproduces the tenant's per-service totals.
    assert sum(row[10] for row in tables.weekly if row[7] == WEEK1 and row[4] == "cowork") == 30
    assert graph.paths("serviceUsageRecords") == ["2026-11-22", "2026-11-23"]
    assert tables.weeks == [WEEK1, WEEK2]
    assert tables.policies == [] and tables.members == []
    assert any("1 day(s) from 2026-11-24 to 2026-11-24" in warning for warning in tables.warnings)


def test_weeks_start_on_sunday_and_the_first_run_reads_26_weeks():
    monday = date(2026, 11, 23)
    assert [cost.week_start(day) for day in (date(2026, 11, 21), date(2026, 11, 22), monday)] == [
        date(2026, 11, 15), date(2026, 11, 22), date(2026, 11, 22)]
    first = cost.cowork_days(monday, initial=True)
    assert (first[0], first[-1], len(first)) == (date(2026, 5, 31), date(2026, 11, 22), 176)
    later = cost.cowork_days(monday, initial=False)
    assert (later[0], later[-1]) == (date(2026, 11, 15), date(2026, 11, 22))
    assert cost.cowork_days(date(2026, 11, 22), initial=False)[0] == date(2026, 11, 8)

    for initial, days, weeks in ((True, 176, 26), (False, 8, 2)):
        graph = Graph({"/spendingPolicies": []})
        tables = cost.cowork_tables(graph.get, initial=initial, now=datetime(2026, 11, 23, tzinfo=timezone.utc))
        assert len(graph.paths("userUsageRecords")) == days and len(tables.weeks) == weeks
        assert tables.weekly == []


def test_user_usage_keeps_the_later_row_of_a_user_repeated_across_pages():
    now = datetime(2026, 11, 23, tzinfo=timezone.utc)
    next_link = f"{cost.ROOT}/usageReports/userUsageRecords?$skiptoken=abc"
    pages = [{"value": [usage(1, 2, 1), usage(2, 3)], "@odata.nextLink": next_link},
             {"value": [{**usage(1, 5, 4), "userId": guid(1).upper()}]}]
    rows = cost.user_usage(lambda _: Response(pages.pop(0)), date(2026, 11, 22), now=now)
    assert {user: row["consumedQuantity"] for user, row in rows.items()} == {guid(1): 5, guid(2): 3}

    pages = [Response({"value": [usage(1, 2)], "@odata.nextLink": next_link}), Response({}, 404)]
    assert cost.user_usage(lambda _: pages.pop(0), date(2026, 11, 22), now=now) is None
    with pytest.raises(cost.GraphHTTPError, match="User usage: Microsoft Graph returned HTTP 503") as failure:
        cost.user_usage(lambda _: Response({}, 503), date(2026, 11, 22), now=now)
    assert failure.value.status == 503
    with pytest.raises(ValueError, match="missing or duplicate userId"):
        cost.user_usage(lambda _: Response({"value": [{"consumedQuantity": 1, "unit": "copilotCredit"}]}),
                        date(2026, 11, 22), now=now)
    with pytest.raises(ValueError, match="completed UTC day"):
        cost.user_usage(lambda _: pytest.fail("must not call Graph"), date(2026, 11, 23), now=now)


def two_policies():
    return {
        "/spendingPolicies": [policy("p1", "allUsers"), policy("p2", "selectedGroups")],
        "/spendingPolicies/p1/serviceSettings": states(cowork="enabled"),
        "/spendingPolicies/p2/serviceSettings": states(cowork="enabled", workIQ="enabled"),
        assigned("p2"): [{"id": G1}],
        f"/groups/{G1}/transitiveMembers": [member(1)],
        "/users": [member(2, user_type="Member")],
        "/usageReports/userUsageRecords@2026-11-16": [usage(1, 2)],
        "/usageReports/serviceUsageRecords@2026-11-16": [service("cowork", 2)],
    }


@pytest.mark.parametrize("path, permission, written", [
    ("/spendingPolicies/p2/serviceSettings", "CopilotCostManagement-Policy.Read.All", set()),
    (assigned("p2"), "CopilotCostManagement-Assignment.Read.All", {"policies", "weekly"}),
    (f"/groups/{G1}/transitiveMembers", "GroupMember.Read.All", {"policies", "weekly"}),
    ("/users", "User.Read.All", {"policies", "weekly"}),
    ("/usageReports/userUsageRecords@2026-11-20", "CopilotCostManagement-UserData.Read.All", {"policies", "members"}),
])
def test_a_missing_permission_skips_only_the_tables_that_need_the_read(path, permission, written):
    tables = cost.cowork_tables(Graph({**two_policies(), path: 403}).get, initial=False, now=NOW)
    assert {name for name in ("policies", "members", "weekly") if getattr(tables, name) is not None} == written
    assert any(permission in warning and "HTTP 403" in warning for warning in tables.warnings)
    if "policies" in written and "members" not in written:
        # Credits are still written, but without membership no policy is known.
        assert [row[10] for row in tables.policies] == [None, None]
        assert tables.weekly and {row[6] for row in tables.weekly} == {None}


@pytest.mark.parametrize("path, answer", [
    *((path, 503) for path in ("/spendingPolicies", "/spendingPolicies/p2/serviceSettings", assigned("p2"), "/users",
                               "/usageReports/userUsageRecords@2026-11-20",
                               "/usageReports/serviceUsageRecords@2026-11-16")),
    ("/usageReports/userUsageRecords@2026-11-20", [usage(1, "2")]),
])
def test_any_other_failure_leaves_every_cowork_table_as_it_is(path, answer):
    tables = cost.cowork_tables(Graph({**two_policies(), path: answer}).get, initial=False, now=NOW)
    assert (tables.policies, tables.members, tables.weekly, tables.weeks) == (None, None, None, [])
    [warning] = tables.warnings
    assert warning.startswith("Cowork reads failed (") and warning.endswith("the Cowork tables are left as they are")
    assert ("HTTP 503" if answer == 503 else "invalid consumedQuantity") in warning


def test_group_ids_and_limits_are_validated():
    assert cost.parse_group_ids(f" {G2.upper()};{G1}, ;{G2}\n") == [G2, G1]
    assert cost.parse_group_ids(None) == [] and cost.parse_group_ids(" , ") == []
    with pytest.raises(ValueError, match="'not-a-guid'"):
        cost.parse_group_ids(f"{G1},not-a-guid")
    assert cost.quantity_value(quantity(250)) == 250.0
    assert cost.quantity_value(quantity(None)) is None and cost.quantity_value(None) is None
    with pytest.raises(ValueError, match="invalid limit"):
        cost.quantity_value({"@odata.type": "#microsoft.graph.limitedCostManagementQuantity", "value": "10"})
