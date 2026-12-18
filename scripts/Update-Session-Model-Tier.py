"""Make Session Model Tier skip unlogged turns and keep Unclassified sessions.

Session Model Tier is the session's lowest Model Cost Tier Sort (0 Frontier, 1 Workhorse, 8 no model
logged, 9 unrecognised model). A session whose models were all unrecognised (9), or that mixed one
with an unlogged turn (8), read "Not attributed" although a model was logged. The MIN now skips
unlogged turns, and 9 reads "Unclassified" (sort 3); "Not attributed" (sort 4) is left for sessions
with no model logged anywhere. The processor and notebook make the same change for the Fabric,
OneLake and Azure paths, which read the column as written.

  * DataHub PowerBI: the DerivedColumnsSql thread subquery and its two CASEs, in DataModelSchema and
    the UnappliedChanges copy.
  * ValueLens - SharePoint: the two DAX calculated columns. The copy in sharepoint/ is pinned to
    ValueLens (see sharepoint/README.md), so it isn't patched here: apply build(data, SHAREPOINT)
    upstream, then copy and re-pin it.
  * Every template: the two column descriptions.

Only these fields change; every other ZIP member is left untouched. The A365 Full template is generated
from the DataHub PowerBI template, so run scripts/Build-A365-Full-Template.py afterwards. The script is
idempotent.

    python scripts/Update-Session-Model-Tier.py           # patch the templates in place
    python scripts/Update-Session-Model-Tier.py --check   # exit 1 if a template is stale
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

DATAHUB = Path("DataHub PowerBI") / "DataHub PowerBI Template.pbit"
SHAREPOINT = Path("sharepoint") / "ValueLens - SharePoint.pbit"
TEMPLATES = (
    DATAHUB,
    Path("fabric") / "ValueLens - Fabric.pbit",
    Path("fabric") / "ValueLens - Fabric OneLake.pbit",
)
FACT = "Chat + Agent Interactions (Audit Logs)"
TIER = "Session Model Tier"
SORT = "Session Model Tier Sort"
DERIVED = "DerivedColumnsSql"

SQL_EDITS = (
    ("MIN(h.mts) AS mint", "MIN(CASE WHEN h.mts <> 8 THEN h.mts END) AS mint"),
    ("CASE t.mint WHEN 0 THEN 'Frontier (premium cost)' WHEN 1 THEN 'Workhorse (mid cost)' ELSE 'Not attributed' END",
     "CASE t.mint WHEN 0 THEN 'Frontier (premium cost)' WHEN 1 THEN 'Workhorse (mid cost)' "
     "WHEN 9 THEN 'Unclassified' ELSE 'Not attributed' END"),
    ("CAST(CASE t.mint WHEN 0 THEN 1 WHEN 1 THEN 2 ELSE 3 END AS BIGINT)",
     "CAST(CASE t.mint WHEN 0 THEN 1 WHEN 1 THEN 2 WHEN 9 THEN 3 ELSE 4 END AS BIGINT)"),
)

_MIN_OLD = ("VAR _mn = CALCULATE(MIN('Chat + Agent Interactions (Audit Logs)'[Model Cost Tier Sort]), "
            "ALLEXCEPT('Chat + Agent Interactions (Audit Logs)', 'Chat + Agent Interactions (Audit Logs)'[ThreadId]))")
_MIN_NEW = "\n".join((
    "// Unlogged turns (8) are skipped, so a logged model anywhere in the session sets its tier.",
    "VAR _mn = COALESCE(CALCULATE(MIN('Chat + Agent Interactions (Audit Logs)'[Model Cost Tier Sort]),",
    "    ALLEXCEPT('Chat + Agent Interactions (Audit Logs)', 'Chat + Agent Interactions (Audit Logs)'[ThreadId]),",
    "    'Chat + Agent Interactions (Audit Logs)'[Model Cost Tier Sort] <> 8), 8)",
))
DAX_EDITS = {
    TIER: ((_MIN_OLD, _MIN_NEW),
           ('        _mn = 1, "Workhorse (mid cost)",\n        "Not attributed"',
            '        _mn = 1, "Workhorse (mid cost)",\n        _mn = 9, "Unclassified",\n        "Not attributed"')),
    SORT: ((_MIN_OLD, _MIN_NEW),
           ("        _mn = 1, 2,\n        3\n", "        _mn = 1, 2,\n        _mn = 9, 3,\n        4\n")),
}

_ESTATE = [
    "ESTATE FACT. Frontier occurs only in Cowork here: Copilot logs GPT-5 (Next Gen) or no model,",
    "agents the same, so outside Cowork a session is Workhorse or Not attributed. GPT-5 (Next Gen)",
    'names the model family, not its reasoning mode, so "mid cost" may understate what ran.',
]
_INTRO = [
    "The most capable model tier a session ran on - one value per session, every tool.",
    "Row-level 'Model Cost Tier' changes within a session (235 of 1,930 Cowork sessions carry",
    "a Frontier row next to an unlogged one), so counting sessions by it double-counts them.",
    "Here any Frontier row makes the session Frontier, else any mid-cost row makes it",
]
_SORT_TAIL = [
    "Derived from the same session lookup as the tier, never from the tier column itself:",
    "reading 'Session Model Tier' here creates a circular dependency (the tier's context",
    "transition depends on this column). Same pattern as Session Turn Band Sort.",
]
DESCRIPTIONS = {
    TIER: (
        _INTRO + [
            "Workhorse, else it is Not attributed (no model name logged anywhere in the session).",
            "",
            "Read as the session's lowest Model Cost Tier Sort (0 Frontier, 1 Workhorse, 8/9 unlogged or",
            "unknown) - one storage-engine MIN per thread instead of a table scan per row. Proven identical",
            "to the earlier CONTAINS lookup on all 1,930 Cowork sessions.",
            "",
        ] + _ESTATE,
        _INTRO + [
            "Workhorse, else an unrecognised model makes it Unclassified, else it is Not attributed",
            "(no model name logged anywhere in the session).",
            "",
            "Read as the session's lowest Model Cost Tier Sort over its logged turns (0 Frontier,",
            "1 Workhorse, 9 unrecognised; 8, no model logged, is skipped) - one storage-engine MIN per",
            "thread instead of a table scan per row.",
            "",
        ] + _ESTATE,
    ),
    SORT: (
        ["Sort key for Session Model Tier: Frontier 1, Workhorse 2, Not attributed 3."] + _SORT_TAIL,
        ["Sort key for Session Model Tier: Frontier 1, Workhorse 2, Unclassified 3, Not attributed 4."] + _SORT_TAIL,
    ),
}


def edit_description(column):
    old, new = DESCRIPTIONS[column["name"]]
    if column.get("description") == new:
        return []
    if column.get("description") != old:
        raise ValueError(f"{column['name']}: description is not the expected original")
    column["description"] = list(new)
    return [f"{column['name']} description"]


def edit_dax(column):
    old = FIXES.joined(column.get("expression", ""))
    new = FIXES.replace_snippets(column["name"], old, DAX_EDITS[column["name"]])
    if new == old:
        return []
    column["expression"] = FIXES.lines(new)
    return [f"{column['name']} DAX"]


def edit_model(document, template):
    model = document["model"]
    columns = FIXES.one(model["tables"], FACT, "tables")["columns"]
    changed = []
    for name in (TIER, SORT):
        column = FIXES.one(columns, name, FACT)
        changed += edit_description(column)
        if template == SHAREPOINT:
            changed += edit_dax(column)
    if template == DATAHUB:
        expression = FIXES.one(model["expressions"], DERIVED, "expressions")
        old = FIXES.joined(expression["expression"])
        new = FIXES.replace_snippets(DERIVED, old, SQL_EDITS)
        if new != old:
            expression["expression"] = FIXES.lines(new)
            changed.append(DERIVED)
    return changed


def owned_model(document, template):
    result = copy.deepcopy(document)
    model = result["model"]
    columns = FIXES.one(model["tables"], FACT, "tables")["columns"]
    for name in (TIER, SORT):
        column = FIXES.one(columns, name, FACT)
        column["description"] = "<owned>"
        if template == SHAREPOINT:
            column["expression"] = "<owned>"
    if template == DATAHUB:
        FIXES.one(model["expressions"], DERIVED, "expressions")["expression"] = "<owned>"
    return result


def owned_pending(document):
    result = copy.deepcopy(document)
    query = FIXES.one(result["queries"], DERIVED, "UnappliedChanges queries")
    query["text"] = "<owned>"
    query.pop("lastLoadedAsTableFormulaText", None)
    return result


def read_archive(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        if len(names) != len(set(names)) or "DataModelSchema" not in names:
            raise ValueError("expected unique ZIP members including DataModelSchema")
        return infos, {info.filename: archive.read(info) for info in infos}, archive.comment


def build(original, template):
    infos, payloads, comment = read_archive(original)
    changed, edited = [], {}

    model, encode = FIXES.codec(payloads["DataModelSchema"], "DataModelSchema")
    before = copy.deepcopy(model)
    edits = edit_model(model, template)
    if edits:
        if owned_model(before, template) != owned_model(model, template):
            raise ValueError("unrelated DataModelSchema fields changed")
        edited["DataModelSchema"] = encode(model)
        changed += [f"DataModelSchema {e}" for e in edits]

    if template == DATAHUB:
        pending, encode_pending = FIXES.codec(payloads["UnappliedChanges"], "UnappliedChanges")
        before = copy.deepcopy(pending)
        edits = FIXES.edit_queries_pending(pending, {DERIVED: SQL_EDITS})
        if edits:
            if owned_pending(before) != owned_pending(pending):
                raise ValueError("unrelated UnappliedChanges fields changed")
            edited["UnappliedChanges"] = encode_pending(pending)
            changed += [f"UnappliedChanges {e}" for e in edits]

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
        rebuilt, changed = build(original, template)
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
        print(f"Session Model Tier update failed: {error}", file=sys.stderr)
        sys.exit(1)
