"""Make the DataHub template's Cowork readiness measure safe to group by an org attribute.

"Cowork Readiness: Surfaces Per Day" built a user x day x app table per group. By Function Type on a
large tenant that ran past the 1 GB query memory limit. The new form sums distinct users per day and
app over distinct users per day: the same result, counted by the storage engine.

Usage:
    python scripts/Update-DataHub-Readiness.py           # patch the template in place
    python scripts/Update-DataHub-Readiness.py --check   # exit 1 if the template is stale
"""

import argparse
import copy
import io
import json
import sys
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = Path("DataHub PowerBI") / "DataHub PowerBI Template.pbit"
TABLE = "Chat + Agent Interactions (Audit Logs)"
MEASURE = "Cowork Readiness: Surfaces Per Day"
AUDIT = f"'{TABLE}'"
FILTERS = f"""KEEPFILTERS({AUDIT}[Is Prompt Row] = TRUE()),
        KEEPFILTERS({AUDIT}[Is_Cowork] = FALSE()),
        KEEPFILTERS(NOT ISBLANK({AUDIT}[InteractionDate])),
        KEEPFILTERS(
            FILTER(
                VALUES({AUDIT}[AppHost_Norm]),
                LEN(TRIM({AUDIT}[AppHost_Norm])) > 0
            )
        )"""
EXPRESSION = f"""VAR _UserDaySurfaces =
    CALCULATE(
        SUMX(
            VALUES({AUDIT}[InteractionDate]),
            SUMX(
                VALUES({AUDIT}[AppHost_Norm]),
                CALCULATE(DISTINCTCOUNT({AUDIT}[Audit_UserId]))
            )
        ),
        {FILTERS}
    )
VAR _UserDays =
    CALCULATE(
        SUMX(
            VALUES({AUDIT}[InteractionDate]),
            CALCULATE(DISTINCTCOUNT({AUDIT}[Audit_UserId]))
        ),
        {FILTERS}
    )
RETURN
    DIVIDE(_UserDaySurfaces, _UserDays)""".split("\n")
DESCRIPTION = [
    "Average number of distinct apps (normalized hosts) a user prompted in per active day,",
    "excluding Cowork. Counted as distinct users per day and app over distinct users per day,",
    "which equals user-day-app / user-day combinations without building that table per group;",
    "the table form ran past the 1 GB query memory limit when grouped by an org attribute.",
]


def dump(document, newline):
    return json.dumps(document, ensure_ascii=False, indent=2).replace("\n", newline).encode("utf-16-le")


def patch(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        comment = archive.comment
        payloads = {info.filename: archive.read(info) for info in infos}
    raw = payloads["DataModelSchema"].decode("utf-16-le")
    newline = "\r\n" if "\r\n" in raw else "\n"
    document = json.loads(raw)
    if dump(document, newline) != payloads["DataModelSchema"]:
        raise ValueError("DataModelSchema does not round-trip; refusing to rewrite it")
    table = next((t for t in document["model"]["tables"] if t["name"] == TABLE), None)
    measure = next((m for m in (table or {}).get("measures", []) if m["name"] == MEASURE), None)
    if measure is None:
        raise ValueError(f"no measure {MEASURE!r} in {TABLE!r}")
    if measure["expression"] == EXPRESSION and measure.get("description") == DESCRIPTION:
        return data
    measure["expression"] = EXPRESSION
    measure["description"] = DESCRIPTION
    payloads["DataModelSchema"] = dump(document, newline)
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
    path = ROOT / TEMPLATE
    try:
        before = path.read_bytes()
        after = patch(before)
    except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
        print(f"Readiness update failed: {TEMPLATE}: {error}", file=sys.stderr)
        return 1
    if after == before:
        print(f"{TEMPLATE}: current")
        return 0
    if args.check:
        print(f"{TEMPLATE}: stale; run python scripts/Update-DataHub-Readiness.py")
        return 1
    path.write_bytes(after)
    print(f"{TEMPLATE}: updated")
    return 0


if __name__ == "__main__":
    sys.exit(main())
