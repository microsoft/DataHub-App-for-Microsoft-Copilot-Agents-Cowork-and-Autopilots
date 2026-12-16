"""Give the Consumption Central model the SpendingPolicy columns Consumption Central's app reads.

The installer can deploy Consumption Central's Fabric App on this model. Its Chargeback view
queries SpendingPolicy[CostCentre], [Department], [BillingOwner] and [ChargeCode]. DataHub App
doesn't load those billing fields, so they're "(Not assigned)" and blank, not missing.

    python scripts/Update-Chargeback-Columns.py
    python scripts/Update-Chargeback-Columns.py --check
"""
import argparse
import copy
import importlib.util
import io
from pathlib import Path
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("org_rename", ROOT / "scripts" / "Update-Org-Department-Rename.py")
ZIP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ZIP)
TEMPLATE = Path("fabric") / "Add Credit Consumption" / "Consumption Central - Fabric.pbit"
TABLE = "SpendingPolicy"
COLUMNS = (("CostCentre", '"(Not assigned)"'), ("Department", '"(Not assigned)"'), ("BillingOwner", "null"), ("ChargeCode", "null"))
OLD_END = "in\n\tTyped"
NEW_END = "\n".join((
    "\t// Consumption Central's Chargeback view reads these. DataHub App doesn't load them.",
    "\tBilled = " + "".join("Table.AddColumn(" for _ in COLUMNS) + "Typed"
    + "".join(f', "{name}", each {value}, type text)' for name, value in COLUMNS),
    "in",
    "\tBilled",
))


def tag(name):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "datahub/chargeback-columns/" + name))


def new_source(text):
    if text.endswith("\tBilled"):
        return text
    if not text.endswith(OLD_END) or text.count(OLD_END) != 1:
        raise ValueError(f"{TABLE}: unexpected partition source")
    return text[: -len(OLD_END)].rstrip("\n") + ",\n" + NEW_END


def edit_model(document):
    table = ZIP.one(document["model"]["tables"], TABLE, "DataModelSchema tables")
    before = copy.deepcopy(table)
    partitions = table.get("partitions", [])
    if len(partitions) != 1 or partitions[0]["source"].get("type") != "m":
        raise ValueError(f"{TABLE}: expected one M partition")
    source = partitions[0]["source"]
    source["expression"] = ZIP.lines(new_source(ZIP.joined(source["expression"])))
    have = {c["name"] for c in table["columns"]}
    for name, _ in COLUMNS:
        if name not in have:
            table["columns"].append({"name": name, "dataType": "string", "sourceColumn": name, "lineageTag": tag(name), "summarizeBy": "none"})
    return before != table


def edit_pending(document):
    query = next((q for q in document.get("queries", []) if q.get("name") == TABLE), None)
    if query is None:
        return False
    old = ZIP.joined(query["text"])
    text = new_source(old)
    if text == old:
        return False
    query["text"] = ZIP.lines(text)
    ZIP.set_last_loaded(query, old, text)
    return True


def build(original):
    infos, payloads, comment = ZIP.read_archive(original)
    changed = []
    document, encode = ZIP.codec(payloads["DataModelSchema"], "DataModelSchema")
    if edit_model(document):
        payloads["DataModelSchema"] = encode(document)
        changed.append("DataModelSchema")
    if "UnappliedChanges" in payloads:
        pending, encode_pending = ZIP.codec(payloads["UnappliedChanges"], "UnappliedChanges")
        if edit_pending(pending):
            payloads["UnappliedChanges"] = encode_pending(pending)
            changed.append("UnappliedChanges")
    if not changed:
        return original, []
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
    return output.getvalue(), changed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    path = ROOT / TEMPLATE
    rebuilt, changes = build(path.read_bytes())
    print(("stale" if args.check else "updated") if changes else "current", TEMPLATE)
    if changes and not args.check:
        path.write_bytes(rebuilt)
    return int(bool(changes) and args.check)


if __name__ == "__main__":
    raise SystemExit(main())
