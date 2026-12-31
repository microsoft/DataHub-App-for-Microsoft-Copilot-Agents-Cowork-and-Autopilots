"""Stop false "licences don't match" warnings, and read TRUE as well as Yes licence flags.

License Inventory Usable compared every user the audit log ever stamped as licensed with the
people licensed today. Anyone whose licence was later removed, or who left, pushed the first
count past the second, so Readiness and Optimise said licences didn't match even when the
data was fine. The check now passes when licences are loaded, at least half of the licensed
users are in the org data, and some Copilot activity matches a licence (or no activity is
loaded yet). It ignores report filters, so a small slicer selection can't trip it.

License Evidence Notice now says why the check failed: no licences loaded, too few licensed
users in the org data (usually concealed names), or no activity matching a licence.

The Power BI templates' User License History table and the org data's License Status column
compared Has license with "Yes" only. The licensed-users ingester writes TRUE, so everyone
read as unlicensed. Both now accept Yes, TRUE, Y and 1, as the other licence measures do, and
User License History[Has license] is written as Yes or No.

Only these DAX expressions and descriptions change in DataModelSchema. Every other model
field and ZIP member is left untouched, and the script is idempotent.

    python scripts/Update-License-Readiness.py           # patch the templates in place
    python scripts/Update-License-Readiness.py --check   # exit 1 if a template is stale
"""
import argparse
import copy
import importlib.util
import io
from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("model_refresh_fixes", ROOT / "scripts" / "Update-Model-Refresh-Fixes.py")
FIXES = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(FIXES)

TEMPLATES = (
    Path("fabric") / "ValueLens - Fabric.pbit",
    Path("fabric") / "ValueLens - Fabric OneLake.pbit",
    Path("DataHub PowerBI") / "DataHub PowerBI Template.pbit",
    Path("in-progress") / "a365-core" / "DataHub A365 App Model.pbit",
    Path("in-progress") / "a365-core" / "DataHub A365 Full Template.pbit",
)
LICENSED = "Copilot Licensed"
# Build-A365-Full-Template.py rewrites the updated notice for the exports; its --check owns that text.
A365_NOTICE_MARK = "Dormancy is measured against the export window"
ORG = "Chat + Agent Org Data"
HISTORY = "User License History"

LICENSED_VARS = "\n".join((
    "VAR _Licensed =",
    "    CALCULATETABLE(",
    "        VALUES('Copilot Licensed'[UPN_Normalized]),",
    "        UPPER(TRIM('Copilot Licensed'[Has license])) IN {\"YES\",\"TRUE\",\"Y\",\"1\"},",
    "        LEN(TRIM('Copilot Licensed'[UPN_Normalized])) > 0,",
    "        REMOVEFILTERS()",
    "    )",
    "VAR _Total = COALESCE(COUNTROWS(_Licensed), 0)",
    "VAR _Matched =",
    "    COALESCE(COUNTROWS(INTERSECT(_Licensed,",
    "        CALCULATETABLE(VALUES('Chat + Agent Org Data'[PersonId_Normalized]), REMOVEFILTERS()))), 0)",
))

USABLE_OLD = "\n".join((
    "VAR _Inventory = CALCULATE([Licensed Users (Filter-Aware)], REMOVEFILTERS('Copilot Licensed'))",
    "VAR _Active = CALCULATE([Active Licensed Users], REMOVEFILTERS('Copilot Licensed'))",
    "RETURN IF(_Inventory > 0 && _Active <= _Inventory, 1, 0)",
))
USABLE_NEW = "\n".join((
    "// Audit history isn't compared with today's licences: people whose licence was removed",
    "// since, or who left, are expected and don't make the inventory unusable.",
    LICENSED_VARS,
    "VAR _Usage = COALESCE(CALCULATE([Usage Rows], REMOVEFILTERS()), 0)",
    "VAR _Active = COALESCE(CALCULATE([Active Licensed Users], REMOVEFILTERS()), 0)",
    "RETURN IF(_Total > 0 && _Matched >= 0.5 * _Total && (_Usage = 0 || _Active > 0), 1, 0)",
))
USABLE_DESCRIPTION = (
    "One when Copilot licences are loaded, at least half of the licensed users are in the org data, "
    "and some Copilot activity matches a licence (or none is loaded yet). Ignores report filters. "
    "Audit history isn't compared with today's licences, so licences removed since don't make it zero."
)

NOTICE_OLD = (
    'IF([License Inventory Usable] = 0, "License inventory does not reconcile to the organizational roster '
    'and observed licensed users. Dormancy and reclaim estimates are unavailable until identity/license '
    'mapping is corrected.",'
)
NOTICE_NEW = "\n".join((
    LICENSED_VARS,
    "RETURN",
    "IF([License Inventory Usable] = 0,",
    "    SWITCH(TRUE(),",
    "        _Total = 0,",
    "            \"No Copilot licences are loaded, so idle seats can't be counted. Check that the licensed-users feed ran, then run the pipeline again.\",",
    "        _Matched < 0.5 * _Total,",
    "            \"Only \" & FORMAT(_Matched, \"#,0\") & \" of \" & FORMAT(_Total, \"#,0\") & \" licensed users are in the org data, so licences can't be matched to people. \"",
    "                & \"Microsoft 365 reports may be hiding user names: in the Microsoft 365 admin center, go to Settings > Org settings > Reports, \"",
    "                & \"untick \"\"Display concealed user, group, and site names in all reports\"\", then run the pipeline again.\",",
    "        \"No Copilot activity matches a licensed user, so idle seats can't be counted. Check that the audit log and the licence data use the same user IDs (UPNs), then run the pipeline again.\"",
    "    ),",
))
NOTICE_DESCRIPTION_LINE = "When the licence inventory isn't usable, says why instead."

FLAG = "UPPER(TRIM(LOOKUPVALUE('Copilot Licensed'[Has license],'Copilot Licensed'[UPN_Normalized],{key},\"No\"))) IN {{\"YES\",\"TRUE\",\"Y\",\"1\"}}"
ORG_STATUS_OLD = (
    "IF(LOOKUPVALUE('Copilot Licensed'[Has license],'Copilot Licensed'[UPN_Normalized],"
    "'Chat + Agent Org Data'[PersonId],\"No\")=\"Yes\",\"Licensed\",\"Unlicensed\")"
)
ORG_STATUS_NEW = "IF(" + FLAG.format(key="'Chat + Agent Org Data'[PersonId]") + ",\"Licensed\",\"Unlicensed\")"

HISTORY_OLD = (
    (
        "VAR _People = FILTER(_Ids, NOT ISBLANK([K]) && [K] <> \"\")\n"
        "RETURN SELECTCOLUMNS(_People,"
    ),
    (
        "    \"License Status\",IF(LOOKUPVALUE('Copilot Licensed'[Has license],'Copilot Licensed'[UPN_Normalized],[K],\"No\")=\"Yes\","
        "\"M365 Copilot Licensed\",\"Unlicensed\"),\n"
        "    \"Has license\",COALESCE(LOOKUPVALUE('Copilot Licensed'[Has license],'Copilot Licensed'[UPN_Normalized],[K],\"No\"),\"No\"),"
    ),
)
HISTORY_NEW = (
    (
        "VAR _People = FILTER(_Ids, NOT ISBLANK([K]) && [K] <> \"\")\n"
        "// The licensed-users feed writes TRUE or Yes, so read both.\n"
        "VAR _Flagged = ADDCOLUMNS(_People, \"__Licensed\", " + FLAG.format(key="[K]") + ")\n"
        "RETURN SELECTCOLUMNS(_Flagged,"
    ),
    (
        "    \"License Status\",IF([__Licensed],\"M365 Copilot Licensed\",\"Unlicensed\"),\n"
        "    \"Has license\",IF([__Licensed],\"Yes\",\"No\"),"
    ),
)


def swap(label, text, old, new):
    """Replace old with new once; an applied update is left as it is."""
    found_old, found_new = text.count(old), text.count(new)
    if found_old == 0 and found_new == 1:
        return text
    if found_old != 1 or found_new != 0:
        raise ValueError(f"{label}: expected the original text once (found {found_old}) "
                         f"or the update once (found {found_new})")
    return text.replace(old, new)


def measure(model, table_name, name):
    return FIXES.one(FIXES.one(model["tables"], table_name, "tables").get("measures", []), name, f"{table_name} measures")


def set_expression(holder, key, label, edits):
    old = FIXES.joined(holder[key])
    new = old
    for before, after in edits:
        new = swap(label, new, before, after)
    if new == old:
        return []
    holder[key] = FIXES.lines(new)
    return [label]


def edit_model(document):
    model = document["model"]
    changed = []

    usable = measure(model, LICENSED, "License Inventory Usable")
    changed += set_expression(usable, "expression", "License Inventory Usable", ((USABLE_OLD, USABLE_NEW),))
    if usable.get("description") != USABLE_DESCRIPTION:
        usable["description"] = USABLE_DESCRIPTION
        changed.append("License Inventory Usable description")

    notice = measure(model, LICENSED, "License Evidence Notice")
    if A365_NOTICE_MARK not in FIXES.joined(notice["expression"]):
        changed += set_expression(notice, "expression", "License Evidence Notice", ((NOTICE_OLD, NOTICE_NEW),))
    description = notice.get("description")
    if isinstance(description, list) and NOTICE_DESCRIPTION_LINE not in description:
        notice["description"] = description + [NOTICE_DESCRIPTION_LINE]
        changed.append("License Evidence Notice description")

    tables = {table["name"]: table for table in model["tables"]}
    if HISTORY in tables:
        org_status = FIXES.one(tables[ORG]["columns"], "License Status", f"{ORG} columns")
        changed += set_expression(org_status, "expression", f"{ORG}[License Status]", ((ORG_STATUS_OLD, ORG_STATUS_NEW),))
        partitions = tables[HISTORY]["partitions"]
        if len(partitions) != 1 or partitions[0]["source"].get("type") != "calculated":
            raise ValueError(f"{HISTORY} is not a single calculated partition")
        changed += set_expression(partitions[0]["source"], "expression", HISTORY, zip(HISTORY_OLD, HISTORY_NEW))
    return changed


def owned_mask(document):
    result = copy.deepcopy(document)
    model = result["model"]
    for name in ("License Inventory Usable", "License Evidence Notice"):
        owned = measure(model, LICENSED, name)
        owned["expression"] = owned["description"] = "<owned>"
    tables = {table["name"]: table for table in model["tables"]}
    if HISTORY in tables:
        FIXES.one(tables[ORG]["columns"], "License Status", "columns")["expression"] = "<owned>"
        tables[HISTORY]["partitions"][0]["source"]["expression"] = "<owned>"
    return result


def read_archive(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        if len(names) != len(set(names)) or "DataModelSchema" not in names:
            raise ValueError("expected unique ZIP members including DataModelSchema")
        return infos, {info.filename: archive.read(info) for info in infos}, archive.comment


def build(original):
    infos, payloads, comment = read_archive(original)
    model, encode = FIXES.codec(payloads["DataModelSchema"], "DataModelSchema")
    before = copy.deepcopy(model)
    changed = edit_model(model)
    if not changed:
        return original, changed
    if owned_mask(before) != owned_mask(model):
        raise ValueError("unrelated DataModelSchema fields changed")
    payloads["DataModelSchema"] = encode(model)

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
        if old.filename != "DataModelSchema" and payloads[old.filename] != after_payloads[new.filename]:
            raise ValueError(f"unrelated ZIP member changed: {old.filename}")
    return rebuilt, changed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="report a stale template without writing")
    args = parser.parse_args(argv)
    stale = False
    for template in TEMPLATES:
        path = ROOT / template
        original = path.read_bytes()
        rebuilt, changed = build(original)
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
        print(f"License readiness update failed: {error}", file=sys.stderr)
        sys.exit(1)
