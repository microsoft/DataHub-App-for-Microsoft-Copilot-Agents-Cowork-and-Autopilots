"""Restore blank non-connection parameters after a DataHub Power BI PBIT export.

    python scripts/Restore-DataHub-PowerBI-Defaults.py --template report.pbit --check
    python scripts/Restore-DataHub-PowerBI-Defaults.py --template report.pbit --backup backup.pbit

Only null defaults are filled. Existing values, connection parameters, report content,
and every other package member are preserved. No data is refreshed. Sensitivity-label
metadata is preserved unless --remove-sensitivity-label is explicitly supplied.
"""
import argparse
import copy
import importlib.util
import io
from pathlib import Path
import re
import uuid
import zipfile
import xml.etree.ElementTree as ET

SPEC = importlib.util.spec_from_file_location(
    "pbit_refresh_helpers", Path(__file__).with_name("Update-Model-Refresh-Fixes.py")
)
ZIP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ZIP)

DEFAULTS = {
    "Enable_ProductFeedback": '"Include"',
    "Enable_Agent365": '"Include"',
    "BillingPeriodWeeks": "4",
    "CreditRate": "0.01",
    "PrepaidCreditRate": "0.008",
    "PrepaidCreditBalance": "0",
    "GitHubBusinessSeatPrice": "19",
    "GitHubEnterpriseSeatPrice": "39",
    "GroupBy_MaxValues": "80",
    "GroupBy_AlwaysKeep": (
        '"Cost Centre; Cost Center; Department; Organisation; Organization; '
        'Business Unit; Business Area; Division"'
    ),
    "RangeStart": "#datetime(2000, 1, 1, 0, 0, 0)",
    "RangeEnd": "#datetime(2100, 1, 1, 0, 0, 0)",
}
LABEL_PREFIX = "MSIP_Label_"


def remove_sensitivity_label(payload):
    if "docProps/custom.xml" not in payload:
        return False
    raw = payload["docProps/custom.xml"]
    root = ET.fromstring(raw)
    removed = [
        prop for prop in list(root)
        if prop.attrib.get("name", "").startswith(LABEL_PREFIX)
    ]
    if not removed:
        return False
    for prop in removed:
        root.remove(prop)
    rebuilt = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    ET.fromstring(rebuilt)
    payload["docProps/custom.xml"] = rebuilt
    return True


def text(value):
    return "\n".join(value) if isinstance(value, list) else value


def parameters(nodes, member, key):
    result = {}
    for name in DEFAULTS:
        matches = [node for node in nodes if node.get("name") == name]
        if len(matches) != 1:
            raise ValueError(f"{member}: expected exactly one parameter {name!r}")
        expression = text(matches[0][key])
        if not re.search(r"\bIsParameterQuery\s*=\s*true\b", expression):
            raise ValueError(f"{member}: {name!r} is not a parameter")
        if not re.fullmatch(r"\s*.+?\s+meta\s+\[.*\]\s*", expression, re.S):
            raise ValueError(f"{member}: unsupported parameter expression for {name!r}")
        result[name] = matches[0]
    return result


def build(original, remove_label=False):
    with zipfile.ZipFile(io.BytesIO(original)) as archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        if len(names) != len(set(names)) or "DataModelSchema" not in names:
            raise ValueError("Expected unique ZIP members including DataModelSchema")
        if "DataModel" in names:
            raise ValueError("Expected a data-free PBIT, not a populated PBIX")
        if archive.testzip() is not None:
            raise ValueError("The source template archive is corrupt")
        payloads = {info.filename: archive.read(info) for info in infos}
        comment = archive.comment

    model, encode_model = ZIP.codec(payloads["DataModelSchema"], "DataModelSchema")
    applied = parameters(model["model"]["expressions"], "DataModelSchema", "expression")
    documents = [("DataModelSchema", model, applied, "expression", encode_model)]
    if "UnappliedChanges" in payloads:
        pending, encode_pending = ZIP.codec(payloads["UnappliedChanges"], "UnappliedChanges")
        queries = parameters(pending["queries"], "UnappliedChanges", "text")
        for name in DEFAULTS:
            if text(applied[name]["expression"]) != text(queries[name]["text"]):
                raise ValueError(f"{name!r} differs between applied and pending queries")
        documents.append(("UnappliedChanges", pending, queries, "text", encode_pending))

    changed = [
        name for name, node in applied.items()
        if re.match(r"^\s*null\s+meta\b", text(node["expression"]))
    ]
    label_removed = remove_sensitivity_label(payloads) if remove_label else False
    if not changed and not label_removed:
        return original, [], False

    for member, document, nodes, key, encode in documents:
        for name in changed:
            old = nodes[name][key]
            updated = re.sub(r"^(\s*)null(?=\s+meta\b)",
                             lambda match: match[1] + DEFAULTS[name], text(old), count=1)
            nodes[name][key] = updated.split("\n") if isinstance(old, list) else updated
        payloads[member] = encode(document)

    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
    rebuilt = output.getvalue()
    with zipfile.ZipFile(io.BytesIO(rebuilt)) as archive:
        if archive.testzip() is not None:
            raise ValueError("The rebuilt template archive is corrupt")
        if label_removed and "docProps/custom.xml" in archive.namelist():
            if LABEL_PREFIX.encode("ascii") in archive.read("docProps/custom.xml"):
                raise ValueError("Sensitivity-label properties remain in the rebuilt template")
        for info in infos:
            if archive.read(info.filename) != payloads[info.filename]:
                raise ValueError(f"Package member changed during serialization: {info.filename}")
    return rebuilt, changed, label_removed


def restore_file(path, backup, remove_label=False):
    path, backup = Path(path).resolve(), Path(backup).resolve()
    if path == backup:
        raise ValueError("The backup must be a different file")
    original = path.read_bytes()
    rebuilt, changed, label_removed = build(original, remove_label=remove_label)
    if not changed and not label_removed:
        return [], False
    with backup.open("xb") as stream:
        stream.write(original)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        with temporary.open("xb") as stream:
            stream.write(rebuilt)
        if path.read_bytes() != original:
            raise ValueError("The template changed during editing; no changes were written")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return changed, label_removed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--template", required=True, type=Path)
    parser.add_argument("--backup", type=Path, help="New backup file; never overwritten")
    parser.add_argument("--check", action="store_true", help="Exit 1 if defaults are missing")
    parser.add_argument(
        "--remove-sensitivity-label",
        action="store_true",
        help="Remove MSIP_Label_* metadata from docProps/custom.xml",
    )
    args = parser.parse_args(argv)
    if args.check:
        _, changed, label_present = build(
            args.template.read_bytes(), remove_label=args.remove_sensitivity_label
        )
        print("Missing defaults: " + ", ".join(changed) if changed else "Defaults are present")
        if args.remove_sensitivity_label:
            print("Sensitivity-label metadata is present" if label_present
                  else "Sensitivity-label metadata is absent")
        return int(bool(changed) or label_present)
    if args.backup is None:
        parser.error("--backup is required when changing a template")
    changed, label_removed = restore_file(
        args.template, args.backup, remove_label=args.remove_sensitivity_label
    )
    if changed:
        print("Restored defaults: " + ", ".join(changed))
    if label_removed:
        print("Removed sensitivity-label metadata")
    if not changed and not label_removed:
        print("Defaults and sensitivity-label metadata are already in the requested state")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
