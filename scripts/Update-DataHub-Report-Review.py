"""Visual fixes from a review of the DataHub report (and the matching Consumption Central table).

  * Studio by-agent table: reads Studio Agent Table Credits / Share % (Update-Template-Dax.py),
    so it is no longer empty when agent detail comes from the usage reports API.
  * Workload toggle buttons: an explicit press state, so a pressed button no longer shows navy
    text on the theme's navy fill.
  * Tasks & Value: hides a stray "FILTERS" label over the canvas.
  * Appendix · GitHub Copilot: the page title's alt text named another page.
  * Model fit: the work-type table's column widths now fit Main model and Sessions.
  * Adoption: the weekly line chart's value axis starts at zero.

Usage:
    python scripts/Update-DataHub-Report-Review.py           # patch the templates in place
    python scripts/Update-DataHub-Report-Review.py --check   # exit 1 if a template is stale

Then rebuild the A365 Full template: python scripts/Build-A365-Full-Template.py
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
DATAHUB = Path("DataHub PowerBI") / "DataHub PowerBI Template.pbit"
PAGES = "Report/definition/pages/"
AUDIT = "Chat + Agent Interactions (Audit Logs)"


def literal(value):
    return {"expr": {"Literal": {"Value": value}}}


def colour(hex_value):
    return {"solid": {"color": literal(f"'{hex_value}'")}}


# --- substring edits: (old, new[, OPTIONAL]), every occurrence replaced -------------------

OPTIONAL = "optional"  # the edit may have nothing to replace (e.g. a projection without nativeQueryRef)


def _measure_swap(old_table, old_name, new_table, new_name):
    return (
        (f'{{"Entity":"{old_table}"}}}},"Property":"{old_name}"}}',
         f'{{"Entity":"{new_table}"}}}},"Property":"{new_name}"}}'),
        (f'"{old_table}.{old_name}"', f'"{new_table}.{new_name}"'),
        (f'"nativeQueryRef":"{old_name}"', f'"nativeQueryRef":"{new_name}"', OPTIONAL),
    )


USER, AGENT = "Credit Consumption (User)", "Credit Consumption (Agent)"
AGENT_TABLE = (
    _measure_swap(USER, "Studio Total Credits Used", AGENT, "Studio Agent Table Credits")
    + _measure_swap(USER, "Group Credit Share %", AGENT, "Studio Agent Table Share %")
    + (("'AGENTS IN USER SNAPSHOT'", "'CREDITS BY AGENT (SNAPSHOT)'"),)
)
OLD_AGENT_TABLE_REFS = ("Studio Total Credits Used", "Group Credit Share %")

SUBSTRING_EDITS = {
    DATAHUB: {
        PAGES + "studio/visuals/29b4db8cfca3debd3489/visual.json": AGENT_TABLE,
        PAGES + "estimatedvalue/visuals/d036c974806305b2996f/visual.json": (
            ('"name":"d036c974806305b2996f","position"', '"name":"d036c974806305b2996f","isHidden":true,"position"'),
        ),
        PAGES + "appendixghcp/visuals/3fed0a89c74d7daa6c1b/visual.json": (
            ("'Optimise · Idle licences. Which licensed seats are idle?'",
             "'Appendix · GitHub Copilot. What do developers use, and what does it cost beyond seats?'"),
        ),
    },
    CONSUMPTION: {
        PAGES + "d0243621b324b4cb196a/visuals/af05167cf219dca3de7f/visual.json": AGENT_TABLE + (
            ("'User-attributed credits; full undated export'", "'Credits by agent; undated snapshot'"),
        ),
    },
}

# --- JSON edits on visuals that round-trip as compact JSON --------------------------------

SELECTED = {"fill": "#EEEBF8", "text": "#52448F"}
UNSELECTED_HOVER = {"fill": "#F5F3FB", "text": "#52448F"}
TOGGLES = {
    "azure": ("70e4c125", "3c778bf3", "e5008dcd"),
    "cost": ("7b4d8cba", "07dfaa00", "a3cc9e34"),
    "coststudio": ("a9a25f97", "05806f48", "c17699a4"),
    "credits": ("005a1ac7", "d095cafb"),
    "policies": ("3d34bf80", "f969d34f"),
    "policiesstudio": ("6abf6b1d", "b252e731"),
    "studio": ("8e0e0640", "4a3fd2b2"),
}  # the first id on each page is the selected toggle


def press_state(colours):
    """Without a press state Power BI fills a pressed button with the theme's navy foreground."""
    def edit(visual):
        objects = visual["visual"]["objects"]
        for key, prop in (("fill", "fillColor"), ("text", "fontColor")):
            entries = [e for e in objects[key] if e.get("selector", {}).get("id") != "press"]
            entries.append({"properties": {prop: colour(colours[key])}, "selector": {"id": "press"}})
            objects[key] = entries
    return edit


MODEL_FIT_WIDTHS = (
    ("Task Breakdown Group", "110D"),
    ("Model: Main Model", "92D"),
    ("Model: Sessions", "62D"),
    ("Model: Verdict Icon", "56D"),
)


def model_fit_widths(visual):
    visual["visual"]["objects"]["columnWidth"] = [
        {"properties": {"value": literal(width)}, "selector": {"metadata": f"{AUDIT}.{field}"}}
        for field, width in MODEL_FIT_WIDTHS
    ]


def axis_from_zero(visual):
    visual["visual"]["objects"]["valueAxis"] = [{"properties": {"start": literal("0D")}}]


def json_edits(names):
    edits = {
        PAGES + "modelfit/visuals/86e4194d8e10595e95cc/visual.json": model_fit_widths,
        PAGES + "adoption/visuals/f897dfd7242458718507/visual.json": axis_from_zero,
    }
    for page, prefixes in TOGGLES.items():
        for index, prefix in enumerate(prefixes):
            start = f"{PAGES}{page}/visuals/{prefix}"
            hits = [n for n in names if n.startswith(start) and n.endswith("/visual.json")]
            if len(hits) != 1:
                raise ValueError(f"expected one toggle {start}*, found {len(hits)}")
            edits[hits[0]] = press_state(SELECTED if index == 0 else UNSELECTED_HOVER)
    return edits


def encode(visual):
    return json.dumps(visual, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def replace_every(text, edits, label):
    for old, new, *flags in edits:
        if old not in text:
            if new not in text and OPTIONAL not in flags:
                raise ValueError(f"{label}: neither {old[:50]!r} nor its replacement found")
            continue
        text = text.replace(old, new)
    return text


def patch(data, relative):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        comment = archive.comment
        payloads = {info.filename: archive.read(info.filename) for info in infos}
    before = dict(payloads)
    for member, edits in SUBSTRING_EDITS.get(relative, {}).items():
        if member not in payloads:
            raise KeyError(f"missing {member}")
        text = replace_every(payloads[member].decode("utf-8"), edits, member)
        if edits[0] == AGENT_TABLE[0] and any(
                ref in text for name in OLD_AGENT_TABLE_REFS for ref in (f'"Property":"{name}"', f"{USER}.{name}")):
            raise ValueError(f"{member}: still references user-table measures")
        payloads[member] = text.encode("utf-8")
    if relative == DATAHUB:
        for member, edit in json_edits(list(payloads)).items():
            visual = json.loads(payloads[member])
            if encode(visual) != payloads[member]:
                raise ValueError(f"{member} does not round-trip; refusing to rewrite it")
            edit(visual)
            payloads[member] = encode(visual)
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
    for relative in (DATAHUB, CONSUMPTION):
        path = ROOT / relative
        try:
            before = path.read_bytes()
            after = patch(before, relative)
        except (OSError, ValueError, KeyError, zipfile.BadZipFile) as error:
            print(f"DataHub report review update failed: {relative}: {error}", file=sys.stderr)
            return 1
        if after == before:
            print(f"{relative}: current")
            continue
        stale += 1
        if args.check:
            print(f"{relative}: stale; run python scripts/Update-DataHub-Report-Review.py")
            continue
        path.write_bytes(after)
        print(f"{relative}: updated")
    return 1 if args.check and stale else 0


if __name__ == "__main__":
    sys.exit(main())
