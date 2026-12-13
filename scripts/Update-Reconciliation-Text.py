"""Remove the sample-data wording from Consumption Central's Billing: Reconciliation page.

The page was built on sample data with a `FictionalEvidence` representation. Real installs write
only `UsageEstimate` and `AzureActual`, so the page's "Fictional evidence" card was always blank
and its note and subtitle told readers the evidence was fictional. This:

  * drops the "Fictional evidence" card from the KPI row (the measure stays: Unexplained
    residual still reads it, and the sample data still has those rows);
  * rewrites the page note and the `Recon Context` subtitle to describe list-price estimates;
  * rewrites the two measure descriptions that called the evidence synthetic.

Usage:
    python scripts/Update-Reconciliation-Text.py           # patch the template in place
    python scripts/Update-Reconciliation-Text.py --check   # exit 1 if the template is stale
"""

import argparse
import copy
import io
import json
import sys
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CONSUMPTION = Path("fabric") / "Add Credit Consumption" / "Consumption Central - Fabric.pbit"
PAGE = "Report/definition/pages/azure-billing-reconciliation/visuals/"
KPIS = PAGE + "rec_kpis/visual.json"
NOTE = PAGE + "rec_note/visual.json"
MODEL = "DataModelSchema"
FICTIONAL_MEASURE = "Recon Fictional Evidence"

# (old, new) in the page note, which is UTF-8 JSON.
NOTE_EDITS = (
    (
        "Evidence is fictional sample data. Supporting Azure solution costs",
        "Estimates use public list prices, so negotiated discounts show as a difference. Supporting Azure solution costs",
    ),
)
# (old, new) in the model, as they appear inside its JSON strings.
MODEL_EDITS = (
    (
        " | Synthetic evidence; estimates and actual are alternatives",
        " | Estimates use list prices; estimate and actual are alternatives",
    ),
    (
        "Signed synthetic evidence only; not actual billing or a verified explanation. Preserves evidence row filters and currency guard.",
        "Signed evidence rows (Representation FictionalEvidence), which only the sample data has; blank on a real install. Preserves evidence row filters and currency guard.",
    ),
    (
        "Estimate, actual and synthetic evidence are alternatives; their combined total is blank.",
        "Estimate, actual and evidence rows are alternatives; their combined total is blank.",
    ),
)


def replace_all(text, edits, label):
    for old, new in edits:
        if new in text and old not in text:
            continue
        if text.count(old) != 1:
            raise ValueError(f"{label}: expected one {old[:40]!r}, found {text.count(old)}")
        text = text.replace(old, new)
    return text


def drop_fictional_card(raw):
    visual = json.loads(raw)
    if json.dumps(visual, separators=(",", ":"), ensure_ascii=False) != raw:
        raise ValueError(f"{KPIS} does not round-trip; refusing to rewrite it")
    projections = visual["visual"]["query"]["queryState"]["Data"]["projections"]
    kept = [p for p in projections if p.get("field", {}).get("Measure", {}).get("Property") != FICTIONAL_MEASURE]
    if len(projections) - len(kept) > 1:
        raise ValueError(f"{KPIS}: more than one {FICTIONAL_MEASURE} card")
    visual["visual"]["query"]["queryState"]["Data"]["projections"] = kept
    out = json.dumps(visual, separators=(",", ":"), ensure_ascii=False)
    if "Fictional" in out:
        raise ValueError(f"{KPIS}: fictional wording left after the edit")
    return out


def patch_model(payload):
    raw = payload.decode("utf-16-le")
    return replace_all(raw, MODEL_EDITS, MODEL).encode("utf-16-le")


def patch(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        comment = archive.comment
        payloads = {info.filename: archive.read(info.filename) for info in infos}
    for member in (KPIS, NOTE, MODEL):
        if member not in payloads:
            raise KeyError(f"{CONSUMPTION}: missing {member}")
    before_payloads = dict(payloads)
    payloads[KPIS] = drop_fictional_card(payloads[KPIS].decode("utf-8")).encode("utf-8")
    payloads[NOTE] = replace_all(payloads[NOTE].decode("utf-8"), NOTE_EDITS, NOTE).encode("utf-8")
    payloads[MODEL] = patch_model(payloads[MODEL])
    if payloads == before_payloads:
        return data
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
    return output.getvalue()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="report a stale template without writing")
    args = parser.parse_args(argv)
    path = ROOT / CONSUMPTION
    try:
        before = path.read_bytes()
        after = patch(before)
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        print(f"Reconciliation text update failed: {error}", file=sys.stderr)
        sys.exit(1)
    if after == before:
        print(f"{CONSUMPTION}: current")
        return
    if args.check:
        print(f"{CONSUMPTION}: stale; run python scripts/Update-Reconciliation-Text.py")
        sys.exit(1)
    path.write_bytes(after)
    print(f"{CONSUMPTION}: updated")


if __name__ == "__main__":
    main()
