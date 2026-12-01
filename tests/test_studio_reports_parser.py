import base64
import gzip
import json
from datetime import date

import pytest

from valuelens_core.studio_reports import parse_pair


def pair(feature=None, billing=None):
    return json.dumps({
        "startDate": "2026-11-20", "endDate": "2026-11-21",
        "feature": feature if feature is not None else (
            "ConsumptionDate,Product,ResourceType,BilledCredits,NonBilledCredits\n"
            "2026-11-20,Copilot Studio,Agent,12,2\n"),
        "billing": billing if billing is not None else (
            "BilledDate,EnvironmentID,EntitlementID,AllocatedCapacityPackCredits,"
            "CapacityPackCreditsConsumed,PayGoConsumedQuantity\n"
            "2026-11-20,env,plan,100,10,2\n"),
    }).encode()


def test_complete_pair_accepts_compressed_connector_content():
    billing = ("BilledDate,CapacityPackCreditsConsumed,PayGoConsumedQuantity\n"
               "2026-11-21,10,2\n").encode()
    payload = {"$content": base64.b64encode(gzip.compress(billing)).decode()}
    start, end, features, bills = parse_pair(pair(billing=payload), today=date(2026, 11, 23))
    assert (start, end) == (date(2026, 11, 20), date(2026, 11, 21))
    assert features[0]["billedcredits"] == 12
    assert bills[0]["allocatedcapacitypackcredits"] is None


@pytest.mark.parametrize("feature", [
    "ConsumptionDate,Product,ResourceType,BilledCredits,NonBilledCredits\n2026-11-20,x,y,nan,2\n",
    "ConsumptionDate,Product,ResourceType,BilledCredits,NonBilledCredits\n2026-11-22,x,y,1,2\n",
    "ConsumptionDate,Product,ResourceType,BilledCredits\n2026-11-20,x,y,1\n",
])
def test_invalid_report_is_rejected_before_it_can_be_ingested(feature):
    with pytest.raises(ValueError):
        parse_pair(pair(feature=feature), today=date(2026, 11, 23))


def test_conflicting_allocations_are_rejected():
    billing = ("BilledDate,EnvironmentID,EntitlementID,AllocatedCapacityPackCredits,"
               "CapacityPackCreditsConsumed,PayGoConsumedQuantity\n"
               "2026-11-20,env,plan,100,10,2\n2026-11-20, env , plan ,200,10,2\n")
    with pytest.raises(ValueError, match="inconsistent allocated capacity"):
        parse_pair(pair(billing=billing), today=date(2026, 11, 23))


def test_future_or_incomplete_pair_is_rejected():
    with pytest.raises(ValueError, match="future"):
        parse_pair(pair(), today=date(2026, 11, 21))
    with pytest.raises(ValueError, match="complete pair"):
        parse_pair(b'{"startDate":"2026-11-20"}', today=date(2026, 11, 23))
