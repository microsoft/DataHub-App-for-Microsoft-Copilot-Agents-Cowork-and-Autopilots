"""Fill Consumption Central's Org[Department] from the ValueLens org table.

copilot_org_data, the ValueLens-aligned org table that the installer and the Cost Management API
route write, keeps the Entra department in a column called Organization. OrgNormalised reads that
as Organisation, so Org[Department] stayed blank without a Viva department: views by department
and department-scoped access showed nothing.

VivaOrgFromPeople now copies Organization to Department when the org data comes from
copilot_org_data and has no department column of its own. Organisation keeps its values, and a
real department column (a Workday export, say) is left as it is. Entra values already win over
Viva's in OrgNormalised, so department scopes match the DataHub App model's.

Each change lands in DataModelSchema and in the UnappliedChanges copy of the query. Every other
model field and ZIP member is left untouched, and the script is idempotent.

    python scripts/Update-Entra-Department.py           # patch the template in place
    python scripts/Update-Entra-Department.py --check   # exit 1 if the template is stale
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
TEMPLATE = FIXES.CONSUMPTION
QUERY = "VivaOrgFromPeople"

SOURCE = (
    """    Tbl = List.First(
        List.Select(
            List.RemoveNulls(List.Transform(OrgTableNames, GetTable)),
            each not Table.IsEmpty(_)),
        null),
""",
    """    Sources = List.Select(
        List.Transform(OrgTableNames, (n) => [Name = n, Table = GetTable(n)]),
        each [Table] <> null and not Table.IsEmpty([Table])),
    Tbl = if List.IsEmpty(Sources) then null else Sources{0}[Table],
    // copilot_org_data keeps the Entra department in Organization, which OrgNormalised reads as
    // Organisation. Without a copy, Org[Department] is blank for department views and scopes.
    FromValueLens = not List.IsEmpty(Sources) and Sources{0}[Name] = "copilot_org_data",
""",
)
DEPARTMENT = (
    """                Final = if Table.IsEmpty(Scoped) then Trimmed else Scoped
            in
                Final
""",
    """                Kept = if Table.IsEmpty(Scoped) then Trimmed else Scoped,
                Names = Table.ColumnNames(Kept),
                OrgColumn = List.First(List.Select(Names, each Key(_) = "organization"), null),
                HasDepartment = List.AnyTrue(List.Transform(Names, each List.Contains({"department", "dept"}, Key(_)))),
                // Copied, not renamed: Organisation keeps its values for existing views.
                Final =
                    if FromValueLens and OrgColumn <> null and not HasDepartment
                    then Table.DuplicateColumn(Kept, OrgColumn, "Department", type nullable text)
                    else Kept
            in
                Final
""",
)
EDITS = (SOURCE, DEPARTMENT)


def update(text):
    """Apply each edit once: the original text becomes the update, and an applied update is kept."""
    for old, new in EDITS:
        found_old, found_new = text.count(old), text.count(new)
        if found_old == 0 and found_new == 1:
            continue
        if found_old != 1 or found_new != 0:
            raise ValueError(f"{QUERY}: expected the original text once (found {found_old}) "
                             f"or the update once (found {found_new})")
        text = text.replace(old, new)
    return text


def edit_model(document):
    holder = FIXES.one(document["model"]["expressions"], QUERY, "DataModelSchema expressions")
    old = FIXES.joined(holder["expression"])
    new = update(old)
    if new == old:
        return []
    holder["expression"] = FIXES.lines(new)
    return [QUERY]


def edit_pending(document):
    query = FIXES.one(document["queries"], QUERY, "UnappliedChanges queries")
    old = FIXES.joined(query["text"])
    new = update(old)
    if new == old:
        return []
    query["text"] = new.split("\n")
    FIXES.set_last_loaded(query, old, new)
    return [QUERY]


def owned_mask_model(document):
    result = copy.deepcopy(document)
    FIXES.one(result["model"]["expressions"], QUERY, "expressions")["expression"] = "<owned>"
    return result


def owned_mask_pending(document):
    result = copy.deepcopy(document)
    for query in result["queries"]:
        if query["name"] == QUERY:
            query["text"] = "<owned>"
            query.pop("lastLoadedAsTableFormulaText", None)
    return result


def build(original):
    infos, payloads, comment = FIXES.read_archive(original)
    changed = []

    model, encode_model = FIXES.codec(payloads["DataModelSchema"], "DataModelSchema")
    before = copy.deepcopy(model)
    if edit_model(model):
        if owned_mask_model(before) != owned_mask_model(model):
            raise ValueError("unrelated DataModelSchema fields changed")
        payloads["DataModelSchema"] = encode_model(model)
        changed.append(f"DataModelSchema {QUERY}")

    pending, encode_pending = FIXES.codec(payloads["UnappliedChanges"], "UnappliedChanges")
    before = copy.deepcopy(pending)
    if edit_pending(pending):
        if owned_mask_pending(before) != owned_mask_pending(pending):
            raise ValueError("unrelated UnappliedChanges fields changed")
        payloads["UnappliedChanges"] = encode_pending(pending)
        changed.append(f"UnappliedChanges {QUERY}")

    if not changed:
        return original, changed
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
    rebuilt = output.getvalue()
    after_infos, after_payloads, after_comment = FIXES.read_archive(rebuilt)
    if after_comment != comment or [i.filename for i in after_infos] != [i.filename for i in infos]:
        raise ValueError("ZIP members, order or comment changed")
    for old, new in zip(infos, after_infos):
        if any(getattr(old, key) != getattr(new, key) for key in FIXES.ZIP_METADATA):
            raise ValueError(f"ZIP metadata changed: {old.filename}")
        if old.filename not in FIXES.MEMBERS and payloads[old.filename] != after_payloads[new.filename]:
            raise ValueError(f"unrelated ZIP member changed: {old.filename}")
    return rebuilt, changed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="report a stale template without writing")
    args = parser.parse_args(argv)
    path = ROOT / TEMPLATE
    original = path.read_bytes()
    rebuilt, changed = build(original)
    if not changed:
        print(f"current  {TEMPLATE}")
        return 0
    if args.check:
        print(f"stale    {TEMPLATE}: {', '.join(changed)}", file=sys.stderr)
        return 1
    if path.read_bytes() != original:
        raise ValueError(f"{TEMPLATE} changed during rebuild; refusing to overwrite")
    path.write_bytes(rebuilt)
    print(f"updated  {TEMPLATE}: {', '.join(changed)}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print(f"Entra department update failed: {error}", file=sys.stderr)
        sys.exit(1)
