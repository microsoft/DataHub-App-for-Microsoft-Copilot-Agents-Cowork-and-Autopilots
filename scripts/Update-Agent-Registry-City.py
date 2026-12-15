"""Show every registered agent on Registry, count only matched agents, and make CITY filter.

Agents With Observed Activity counted the blank Agent name, which holds the audit sessions that matched
no registry agent, so it said 1 when no agent matched. It now skips the blank name, as the app does.

The DataHub PowerBI Registry table listed only agents with a last activity date, because its one measure
was blank for the rest. It now shows every agent (Show items with no data) and hides the blank name.

The CITY slicer on Overview, Adoption, Tasks & Value, Optimise and Readiness had no field. It now reads
Chat + Agent Org Data[city], as ORGANIZATION reads [Organization].

Only these measures and visuals change; every other ZIP member is left untouched. The A365 Full template
is generated from the DataHub PowerBI template, so run scripts/Build-A365-Full-Template.py afterwards.
The script is idempotent.

    python scripts/Update-Agent-Registry-City.py           # patch the templates in place
    python scripts/Update-Agent-Registry-City.py --check   # exit 1 if a template is stale
"""
import argparse
import copy
import importlib.util
import io
import json
from pathlib import Path
import re
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("model_refresh_fixes", ROOT / "scripts" / "Update-Model-Refresh-Fixes.py")
FIXES = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(FIXES)

DATAHUB = Path("DataHub PowerBI") / "DataHub PowerBI Template.pbit"
TEMPLATES = (
    DATAHUB,
    Path("fabric") / "ValueLens - Fabric.pbit",
    Path("fabric") / "ValueLens - Fabric OneLake.pbit",
    Path("in-progress") / "a365-core" / "DataHub A365 App Model.pbit",
)
AGENTS = "Agents 365"
ORG = "Chat + Agent Org Data"
MEASURE = "Agents With Observed Activity"
FLOAT_MARK = "\x00"
FLOAT_TEXT = re.compile(r'"\\u0000([-+.eE0-9]+)\\u0000"')

ACTIVE_OLD = "VAR _Active = COUNTROWS(FILTER(VALUES('Agents 365'[Agent name]), NOT ISBLANK([Observed Agent Sessions])))"
ACTIVE_NEW = "\n".join((
    "// The blank name holds sessions that matched no registry agent, so it isn't an agent.",
    "VAR _Active = COUNTROWS(FILTER(VALUES('Agents 365'[Agent name]),",
    "    'Agents 365'[Agent name] <> \"\" && NOT ISBLANK([Observed Agent Sessions])))",
))
DESCRIPTION_LINE = " Sessions that matched no registry agent aren't counted."

PAGES = "Report/definition/pages"
REGISTRY = f"{PAGES}/agentregistry/visuals/13da072d4def5c5eb0a4/visual.json"
CITY_SLICERS = tuple(f"{PAGES}/{page}/visuals/{visual}/visual.json" for page, visual in (
    ("overview", "a8043e0287a8316ff08d"),
    ("adoption", "54e2d00592455fc7968e"),
    ("estimatedvalue", "aa9d944bdc6c5b84b09f"),
    ("modelfit", "3d92c9a68321507a98a3"),
    ("readiness", "a68a7ac6189d52f194df"),
))
CITY_QUERY = {
    "queryState": {"Values": {"projections": [{
        "field": {"Column": {"Expression": {"SourceRef": {"Entity": ORG}}, "Property": "city"}},
        "queryRef": f"{ORG}.city",
        "nativeQueryRef": "city",
        "active": True,
    }]}},
    "sortDefinition": {"isDefaultSort": True},
}
NAMED_FILTER = {
    "name": "7e1a9c3b5d2f4a6081bc",
    "field": {"Column": {"Expression": {"SourceRef": {"Entity": AGENTS}}, "Property": "Agent name"}},
    "type": "Categorical",
    "filter": {
        "Version": 2,
        "From": [{"Name": "a", "Entity": AGENTS, "Type": 0}],
        "Where": [{"Condition": {"Not": {"Expression": {"In": {
            "Expressions": [{"Column": {"Expression": {"SourceRef": {"Source": "a"}}, "Property": "Agent name"}}],
            "Values": [[{"Literal": {"Value": "null"}}]],
        }}}}}],
    },
    "howCreated": "User",
}


def edit_model(document):
    model = document["model"]
    table = FIXES.one(model["tables"], AGENTS, "tables")
    measure = FIXES.one(table.get("measures", []), MEASURE, f"{AGENTS} measures")
    changed = []
    old = FIXES.joined(measure["expression"])
    if ACTIVE_NEW not in old:
        if old.count(ACTIVE_OLD) != 1:
            raise ValueError(f"{MEASURE}: expected the original _Active line once")
        measure["expression"] = FIXES.lines(old.replace(ACTIVE_OLD, ACTIVE_NEW))
        changed.append(MEASURE)
    description = measure.get("description", "")
    if isinstance(description, list) or DESCRIPTION_LINE.strip() not in description:
        if isinstance(description, list):
            raise ValueError(f"{MEASURE}: expected a one-line description")
        measure["description"] = description + DESCRIPTION_LINE
        changed.append(f"{MEASURE} description")
    return changed


def owned_model(document):
    result = copy.deepcopy(document)
    table = FIXES.one(result["model"]["tables"], AGENTS, "tables")
    measure = FIXES.one(table["measures"], MEASURE, "measures")
    measure["expression"] = measure["description"] = "<owned>"
    return result


def edit_registry(visual):
    changed = []
    values = visual["visual"]["query"]["queryState"]["Values"]
    names = [p["field"].get("Column", {}).get("Property") for p in values["projections"]]
    if "Agent name" not in names:
        raise ValueError("Registry table no longer shows Agent name")
    if values.get("showAll") is not True:
        values["showAll"] = True
        changed.append("Registry show all agents")
    filters = visual.setdefault("filterConfig", {}).setdefault("filters", [])
    if not any(f.get("name") == NAMED_FILTER["name"] for f in filters):
        filters.append(copy.deepcopy(NAMED_FILTER))
        changed.append("Registry hide blank agent")
    return changed


def edit_city(visual, member):
    body = visual["visual"]
    if body.get("visualType") != "slicer" or body.get("syncGroup", {}).get("groupName") != "DataHub city":
        raise ValueError(f"{member} is not the CITY slicer")
    if body.get("query") == CITY_QUERY:
        return []
    if body.get("query"):
        raise ValueError(f"{member} already has a different field")
    body["query"] = copy.deepcopy(CITY_QUERY)
    return [f"CITY slicer ({member.split('/')[3]})"]


def read_archive(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        if len(names) != len(set(names)) or "DataModelSchema" not in names:
            raise ValueError("expected unique ZIP members including DataModelSchema")
        return infos, {info.filename: archive.read(info) for info in infos}, archive.comment


def decode_visual(payload):
    # Keep floats as written: Python would shorten 456.59318637274549 to 456.5931863727455.
    return json.loads(payload, parse_float=lambda text: FLOAT_MARK + text + FLOAT_MARK)


def encode_visual(document):
    text = json.dumps(document, ensure_ascii=False, separators=(",", ":"))
    return FLOAT_TEXT.sub(r"\1", text).encode("utf-8")


def build(original, report):
    infos, payloads, comment = read_archive(original)
    model, encode = FIXES.codec(payloads["DataModelSchema"], "DataModelSchema")
    before = copy.deepcopy(model)
    changed = edit_model(model)
    if owned_model(before) != owned_model(model):
        raise ValueError("unrelated DataModelSchema fields changed")
    edited = {}
    if changed:
        edited["DataModelSchema"] = encode(model)

    if report:
        visuals = [(REGISTRY, edit_registry)] + [(member, lambda v, m=member: edit_city(v, m)) for member in CITY_SLICERS]
        for member, edit in visuals:
            if member not in payloads:
                raise ValueError(f"missing {member}")
            visual = decode_visual(payloads[member])
            if encode_visual(visual) != payloads[member]:
                raise ValueError(f"{member} does not round-trip; refusing to rewrite it")
            done = edit(visual)
            if done:
                edited[member] = encode_visual(visual)
                changed += done

    if not edited:
        return original, changed
    payloads.update(edited)
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
    rebuilt = output.getvalue()
    after_infos, after_payloads, after_comment = read_archive(rebuilt)
    if after_comment != comment or [i.filename for i in after_infos] != [i.filename for i in infos]:
        raise ValueError("ZIP members, order or comment changed")
    for old, new in zip(infos, after_infos):
        if any(getattr(old, key) != getattr(new, key) for key in FIXES.ZIP_METADATA):
            raise ValueError(f"ZIP metadata changed: {old.filename}")
        if after_payloads[new.filename] != payloads[old.filename]:
            raise ValueError(f"ZIP member changed unexpectedly: {old.filename}")
    return rebuilt, changed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="report a stale template without writing")
    args = parser.parse_args(argv)
    stale = False
    for template in TEMPLATES:
        path = ROOT / template
        original = path.read_bytes()
        rebuilt, changed = build(original, report=template == DATAHUB)
        if not changed:
            print(f"current  {template}")
            continue
        if args.check:
            print(f"stale    {template}: {', '.join(changed)}", file=sys.stderr)
            stale = True
            continue
        if path.read_bytes() != original:
            raise ValueError(f"{template} changed during rebuild; refusing to overwrite")
        path.write_bytes(rebuilt)
        print(f"updated  {template}: {', '.join(changed)}")
    return 1 if stale else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print(f"Agent registry and CITY update failed: {error}", file=sys.stderr)
        sys.exit(1)
