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
