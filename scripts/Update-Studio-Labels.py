"""Fix three misleading Copilot Studio labels in the Consumption Central and DataHub templates.

  * Consumption Central, Studio: Optimisation: the "Agents by recommended action" value axis
    was titled "Users"; it counts agents.
  * Consumption Central, Studio: Cost: the by-agent table shared the "User snapshot - estimated
    value" title with the by-user table next to it.
  * DataHub, Policies · Studio: the card labelled "Environments" counts only environments with
    an entitlement, so it read 0 beside a list of pay-as-you-go-only environments.

Usage:
    python scripts/Update-Studio-Labels.py           # patch the templates in place
    python scripts/Update-Studio-Labels.py --check   # exit 1 if a template is stale
"""

import argparse
import copy
import io
import sys
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CONSUMPTION = Path("fabric") / "Add Credit Consumption" / "Consumption Central - Fabric.pbit"
DATAHUB = Path("DataHub PowerBI") / "DataHub PowerBI Template.pbit"
PAGES = "Report/definition/pages/"

# template -> {member: ((old, new), ...)}, exact substrings of the UTF-8 visual JSON.
EDITS = {
    CONSUMPTION: {
        PAGES + "studio-optimisation/visuals/9940a4a40a2c44097822/visual.json": (
            ("\"titleText\":{\"expr\":{\"Literal\":{\"Value\":\"'Users'\"}}}",
             "\"titleText\":{\"expr\":{\"Literal\":{\"Value\":\"'Agents'\"}}}"),
        ),
        PAGES + "studio-credit-consumption/visuals/f69330eb0bde4a04b5cd/visual.json": (
            ("'USER SNAPSHOT - ESTIMATED VALUE'", "'AGENTS IN USER SNAPSHOT - ESTIMATED VALUE'"),
            ("'Who is driving Studio costs'", "'Which agents drive user-attributed cost'"),
        ),
    },
    DATAHUB: {
        PAGES + "policiesstudio/visuals/23b83ec2c0f606471011/visual.json": (
            ("\"displayName\":\"Environments\"", "\"displayName\":\"With entitlement\""),
        ),
    },
}


def replace_all(text, edits, label):
    for old, new in edits:
        if new in text and old not in text:
            continue
        if text.count(old) != 1:
            raise ValueError(f"{label}: expected one {old[:40]!r}, found {text.count(old)}")
        text = text.replace(old, new)
    return text


def patch(data, members):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        comment = archive.comment
        payloads = {info.filename: archive.read(info.filename) for info in infos}
    before = dict(payloads)
    for member, edits in members.items():
        if member not in payloads:
            raise KeyError(f"missing {member}")
        payloads[member] = replace_all(payloads[member].decode("utf-8"), edits, member).encode("utf-8")
    if payloads == before:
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
    stale = 0
    for relative, members in EDITS.items():
        path = ROOT / relative
        try:
            before = path.read_bytes()
            after = patch(before, members)
        except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
            print(f"Studio label update failed: {relative}: {error}", file=sys.stderr)
            return 1
        if after == before:
            print(f"{relative}: current")
            continue
        stale += 1
        if args.check:
            print(f"{relative}: stale; run python scripts/Update-Studio-Labels.py")
            continue
        path.write_bytes(after)
        print(f"{relative}: updated")
    return 1 if args.check and stale else 0


if __name__ == "__main__":
    sys.exit(main())
