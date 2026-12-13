import json
import re
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest


NOTEBOOK = Path("fabric/notebooks/credit-consumption/Ingest_Studio.ipynb")
NAME = "StudioReportsPreview_202611230101010000000_12345678-1234-1234-1234-123456789abc.json"


def preflight(payload):
    notebook = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
    source = next("".join(cell["source"]) for cell in notebook["cells"]
                  if "def latest_report_pair(" in "".join(cell.get("source", [])))
    content = json.dumps(payload)
    fs = SimpleNamespace(exists=lambda _: True,
                         ls=lambda _: [SimpleNamespace(isDir=False, name=NAME, size=len(content))],
                         head=lambda _, max_bytes=65536: content[:min(max_bytes, 65536)])
    path = f"Files/landing/studio/{NAME}"
    text = lambda p, wholetext=False: SimpleNamespace(first=lambda: (content,)) if p == path and wholetext else None
    spark = SimpleNamespace(read=SimpleNamespace(text=text))
    scope = {"notebookutils": SimpleNamespace(fs=fs), "spark": spark, "LANDING": "Files/landing/studio",
             "RUN_NOW": datetime(2026, 11, 23, tzinfo=timezone.utc), "REPORT_SOURCE_PREFIX": "ppac-reports:",
             "date": date, "datetime": datetime, "re": re}
    exec(compile(source, str(NOTEBOOK), "exec"), scope)
    return scope["pair"]


def payload():
    return {
        "startDate": "2026-11-20", "endDate": "2026-11-21",
        "feature": ("ConsumptionDate,Product,ResourceType,BilledCredits,NonBilledCredits\n"
                    "2026-11-20,Copilot Studio,Agent,1,2\n"),
        "billing": ("BilledDate,EnvironmentID,EntitlementID,AllocatedCapacityPackCredits,"
                    "CapacityPackCreditsConsumed,PayGoConsumedQuantity\n"
                    "2026-11-20,env,plan,100,10,2\n"),
    }


def test_notebook_preflights_valid_report_pair():
    pair = preflight(payload())
    assert pair[1:3] == (date(2026, 11, 20), date(2026, 11, 21))


def test_notebook_reads_report_pairs_larger_than_fs_head_returns():
    data = payload()
    data["feature"] += "2026-11-20,Copilot Studio,Agent,1,2\n" * 4000
    assert len(json.dumps(data)) > 65536
    assert len(preflight(data)[3]) == 4001


def test_notebook_rejects_bad_rows_before_existing_writes():
    data = payload()
    data["billing"] += "2026-11-20,env,plan,101,10,2\n"
    with pytest.raises(ValueError, match="inconsistent allocated capacity"):
        preflight(data)


@pytest.mark.parametrize("report", ["feature", "billing"])
def test_empty_report_uses_existing_source(report):
    data = payload()
    data[report] = data[report].splitlines()[0] + "\n"
    assert preflight(data) is None
