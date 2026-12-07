"""PBIT export-default repair must not alter connections, labels or report content."""
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SPEC = importlib.util.spec_from_file_location(
    "restore_datahub_defaults",
    Path(__file__).resolve().parents[1] / "scripts" / "Restore-DataHub-PowerBI-Defaults.py",
)
RESTORE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RESTORE)


def fixture(pending=True, override=None):
    expressions = [
        {"name": name, "expression": 'null meta [IsParameterQuery=true, Type="Number"]'}
        for name in RESTORE.DEFAULTS
    ]
    expressions += [
        {"name": name, "expression": 'null meta [IsParameterQuery=true, Type="Text"]'}
        for name in ("Fabric SQL Endpoint", "Lakehouse Name")
    ]
    if override:
        expressions[0]["expression"] = override
    members = {
        "DataModelSchema": {"model": {"expressions": expressions}},
        "Report/definition/report.json": {"unchanged": True},
        "Connections": {"Version": 3},
    }
    if pending:
        members["UnappliedChanges"] = {
            "queries": [{"name": e["name"], "text": [e["expression"]]} for e in expressions]
        }
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.comment = b"keep this"
        for name, document in members.items():
            archive.writestr(name, json.dumps(document, indent=2).encode("utf-16-le"))
        archive.writestr(
            "docProps/custom.xml",
            b'<?xml version="1.0"?><Properties xmlns="urn:custom" xmlns:vt="urn:vt">'
            b'<property name="MSIP_Label_test_Name"><vt:lpwstr>Internal</vt:lpwstr></property>'
            b'<property name="Unrelated"><vt:lpwstr>retain</vt:lpwstr></property></Properties>',
        )
        archive.writestr("SecurityBindings", b"unchanged-security-metadata")
    return out.getvalue()


class DataHubPowerBIDefaultTests(unittest.TestCase):
    def test_distributed_template_loads_audit_query_in_desktop(self):
        template = Path(__file__).resolve().parents[1] / "DataHub PowerBI" / "DataHub PowerBI Template.pbit"
        name = "Chat + Agent Interactions (Audit Logs)"
        with zipfile.ZipFile(template) as archive:
            model = json.loads(archive.read("DataModelSchema"))["model"]
            table, = (t for t in model["tables"] if t["name"] == name)
            partition, = table["partitions"]
            self.assertEqual(partition["source"]["type"], "m")
            order, = (a["value"] for a in model["annotations"] if a["name"] == "PBI_QueryOrder")
            self.assertIn(name, json.loads(order))
            if "UnappliedChanges" in archive.namelist():
                queries = json.loads(archive.read("UnappliedChanges"))["queries"]
                query, = (q for q in queries if q["name"] == name)
                self.assertFalse(query["loadAsTableDisabled"])
                self.assertEqual(query["lineageTag"], table["lineageTag"])
                self.assertEqual(RESTORE.text(query["text"]), RESTORE.text(partition["source"]["expression"]))

    def test_distributed_template_prewires_incremental_refresh(self):
        template = Path(__file__).resolve().parents[1] / "DataHub PowerBI" / "DataHub PowerBI Template.pbit"
        audit = "Chat + Agent Interactions (Audit Logs)"
        with zipfile.ZipFile(template) as archive:
            model = json.loads(archive.read("DataModelSchema"))["model"]
            pending = {}
            if "UnappliedChanges" in archive.namelist():
                queries = json.loads(archive.read("UnappliedChanges"))["queries"]
                pending = {q["name"]: RESTORE.text(q["text"]) for q in queries}
        applied = {e["name"]: RESTORE.text(e["expression"]) for e in model["expressions"]}
        table, = (t for t in model["tables"] if t["name"] == audit)
        partition, = table["partitions"]
        applied[audit] = RESTORE.text(partition["source"]["expression"])
        self.assertIn("[CreationDate] >= RangeStart and [CreationDate] < RangeEnd", applied[audit])
        for name in ("RangeStart", "RangeEnd"):
            self.assertTrue(applied[name].startswith(RESTORE.DEFAULTS[name] + " meta ["), name)
            self.assertIn('Type="DateTime"', applied[name])
        if pending:
            for name in ("RangeStart", "RangeEnd", audit):
                self.assertEqual(pending[name], applied[name], name)
        order, = (json.loads(a["value"]) for a in model["annotations"] if a["name"] == "PBI_QueryOrder")
        prompted = [n for n in order if "IsParameterQuery=true" in applied.get(n, "").replace(" ", "")]
        self.assertEqual(prompted[-2:], ["RangeStart", "RangeEnd"])
        self.assertEqual([t["name"] for t in model["tables"] if "refreshPolicy" in t], [])

    def test_distributed_template_treats_every_source_as_optional(self):
        template = Path(__file__).resolve().parents[1] / "DataHub PowerBI" / "DataHub PowerBI Template.pbit"
        core = {
            "Chat + Agent Interactions (Audit Logs)": "copilot_interactions_curated",
            "Copilot Licensed": "copilot_licensed_users",
            "Chat + Agent Org Data": "copilot_org_data",
            "Org Attribute Source": "copilot_org_data",
        }
        with zipfile.ZipFile(template) as archive:
            model = json.loads(archive.read("DataModelSchema"))["model"]
            pending = {}
            if "UnappliedChanges" in archive.namelist():
                queries = json.loads(archive.read("UnappliedChanges"))["queries"]
                pending = {q["name"]: RESTORE.text(q["text"]) for q in queries}
        guarded = 0
        for table in model["tables"]:
            partition, = table["partitions"]
            if partition["source"]["type"] != "m":
                continue
            guarded += 1
            name, text = table["name"], RESTORE.text(partition["source"]["expression"])
            self.assertTrue(text.rstrip().endswith("in\n    EnsureColumns"), name)
            for column in table["columns"]:
                if column.get("type", "data") == "data":
                    self.assertIn('{"%s", ' % column["sourceColumn"], text, f"{name}: {column['name']}")
            if name in core:
                self.assertIn("__dboTables", text, name)
                self.assertIn('List.Contains(__dboTables, "%s")' % core[name], text, name)
            if pending:
                self.assertEqual(pending[name], text, name)
        self.assertGreater(guarded, 20)
        agents, = (t for t in model["tables"] if t["name"] == "Agents 365")
        self.assertIn("__withCreatorId", RESTORE.text(agents["partitions"][0]["source"]["expression"]))

    def test_distributed_template_fills_cowork_credits_from_cost_management_api(self):
        template = Path(__file__).resolve().parents[1] / "DataHub PowerBI" / "DataHub PowerBI Template.pbit"
        visual = "Report/definition/pages/credits/visuals/b9aecd672763c9756457/visual.json"
        with zipfile.ZipFile(template) as archive:
            model = json.loads(archive.read("DataModelSchema"))["model"]
            pending = {}
            if "UnappliedChanges" in archive.namelist():
                queries = json.loads(archive.read("UnappliedChanges"))["queries"]
                pending = {q["name"]: RESTORE.text(q["text"]) for q in queries}
            self.assertIn("Credits Chart Subtitle", archive.read(visual).decode("utf-8"))
        applied = {e["name"]: RESTORE.text(e["expression"]) for e in model["expressions"]}
        credits = applied["VivaCreditMetrics"]
        self.assertIn('GetTable("cowork_credits_api_weekly")', credits)
        self.assertIn("Number.From([DaysCovered]) < 7", credits)
        policies = applied["VivaPolicyLookup"]
        self.assertIn('GetTable("copilot_cost_policy")', policies)
        # Disabled API policies keep their row but add no allowance.
        self.assertIn('Table.HasColumns(ApiTable, "status")', policies)
        self.assertIn('<> "enabled"', policies)
        self.assertIn('{"PlanLimit", "UserLimit"})', policies)
        # The replace drops column types; without re-typing, Desktop loads PlanLimit as text.
        self.assertIn("Api = Table.TransformColumnTypes(", policies)
        for column in ("isestimate", "dayscovered", "loadedat"):
            self.assertIn('"%s"' % column, applied["VivaOrgFromMetrics"])
        if pending:
            for name in ("VivaCreditMetrics", "VivaPolicyLookup", "VivaOrgFromMetrics"):
                self.assertEqual(pending[name].rstrip(), applied[name].rstrip(), name)
        table, = (t for t in model["tables"] if t["name"] == "CreditsWeekly")
        column, = (c for c in table["columns"] if c["name"] == "IsEstimate")
        self.assertEqual(column["dataType"], "boolean")
        measure, = (m for m in table["measures"] if m["name"] == "Credits Chart Subtitle")
        self.assertIn("CreditsWeekly[IsEstimate]", RESTORE.text(measure["expression"]))

    def test_distributed_template_saves_only_tenant_independent_slicer_values(self):
        # Org attributes and "All history (N weeks)" depend on the tenant's data. A saved
        # value the tenant lacks filters every visual on the page to nothing.
        template = Path(__file__).resolve().parents[1] / "DataHub PowerBI" / "DataHub PowerBI Template.pbit"
        allowed = {("Group By", "Attribute"): "'All users'",
                   ("Cowork Period", "Period"): "'Current period (4 weeks)'"}
        found = {key: 0 for key in allowed}
        with zipfile.ZipFile(template) as archive:
            for name in archive.namelist():
                if not name.endswith("/visual.json"):
                    continue
                for general in json.loads(archive.read(name))["visual"].get("objects", {}).get("general", []):
                    saved = general.get("properties", {}).get("filter", {}).get("filter")
                    if not saved:
                        continue
                    entity = saved["From"][0]["Entity"]
                    for where in saved["Where"]:
                        condition = where["Condition"]["In"]
                        column = condition["Expressions"][0]["Column"]["Property"]
                        if (entity, column) not in allowed:
                            continue
                        found[(entity, column)] += 1
                        values = [v[0]["Literal"]["Value"] for v in condition["Values"]]
                        self.assertEqual(values, [allowed[(entity, column)]], name)
        self.assertEqual(found, {("Group By", "Attribute"): 3, ("Cowork Period", "Period"): 2})

    def test_distributed_template_never_counts_the_latest_day_loaded_as_complete(self):
        # Each load reads up to the minute it starts, so a week ending on the latest day
        # loaded is a part week and would read as a fall. Same rule as the app's trends.
        template = Path(__file__).resolve().parents[1] / "DataHub PowerBI" / "DataHub PowerBI Template.pbit"
        expected = {
            **{("Settings", f"Complete Week ({s})"): "VAR _ThroughDate = MIN(_DataEnd, TODAY()) - 1"
               for s in ("Audit", "Feedback", "GitHub", "Studio", "Foundry")},
            **{("CoworkBilling", m): "VAR _Cap = MIN( _AuditMax, TODAY() ) - 1"
               for m in ("Cowork Value Hours per Week", "Cowork Value Strip Note")},
        }
        with zipfile.ZipFile(template) as archive:
            model = json.loads(archive.read("DataModelSchema"))["model"]
        measures = {(t["name"], m["name"]): RESTORE.text(m["expression"])
                    for t in model["tables"] for m in t.get("measures", [])}
        for key, line in expected.items():
            self.assertIn(line, measures[key], key)

    def test_restores_both_query_copies_preserving_everything_else(self):
        original = fixture()
        rebuilt, changed, label_removed = RESTORE.build(original)
        self.assertEqual(set(changed), set(RESTORE.DEFAULTS))
        self.assertFalse(label_removed)
        with zipfile.ZipFile(io.BytesIO(original)) as before, zipfile.ZipFile(io.BytesIO(rebuilt)) as after:
            self.assertEqual(before.namelist(), after.namelist())
            self.assertEqual(before.comment, after.comment)
            for name in before.namelist():
                if name not in ("DataModelSchema", "UnappliedChanges"):
                    self.assertEqual(before.read(name), after.read(name), name)
            model = json.loads(after.read("DataModelSchema"))["model"]["expressions"]
            queries = json.loads(after.read("UnappliedChanges"))["queries"]
            for expression, query in zip(model, queries):
                self.assertEqual(expression["expression"], "\n".join(query["text"]))
                expected = RESTORE.DEFAULTS.get(expression["name"], "null")
                self.assertEqual(expression["expression"].split(" meta ")[0], expected)
        self.assertEqual(RESTORE.build(rebuilt), (rebuilt, [], False))

    def test_optional_pending_part_and_existing_values(self):
        original = fixture(pending=False, override='"Exclude" meta [IsParameterQuery=true, Type="Text"]')
        rebuilt, changed, label_removed = RESTORE.build(original)
        self.assertNotIn("Enable_ProductFeedback", changed)
        self.assertFalse(label_removed)
        with zipfile.ZipFile(io.BytesIO(rebuilt)) as archive:
            self.assertNotIn("UnappliedChanges", archive.namelist())
            parameter = json.loads(archive.read("DataModelSchema"))["model"]["expressions"][0]
            self.assertTrue(parameter["expression"].startswith('"Exclude"'))

    def test_refuses_conflicting_pending_parameter(self):
        source = fixture()
        with zipfile.ZipFile(io.BytesIO(source)) as archive:
            members = {n: archive.read(n) for n in archive.namelist()}
        pending = json.loads(members["UnappliedChanges"])
        pending["queries"][0]["text"] = ['"Exclude" meta [IsParameterQuery=true, Type="Text"]']
        members["UnappliedChanges"] = json.dumps(pending, indent=2).encode("utf-16-le")
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w") as archive:
            for name, payload in members.items():
                archive.writestr(name, payload)
        with self.assertRaisesRegex(ValueError, "differs between applied and pending"):
            RESTORE.build(out.getvalue())

    def test_removes_only_sensitivity_label_properties(self):
        original, _, _ = RESTORE.build(fixture())
        rebuilt, changed, label_removed = RESTORE.build(original, remove_label=True)
        self.assertEqual(changed, [])
        self.assertTrue(label_removed)
        with zipfile.ZipFile(io.BytesIO(original)) as before, zipfile.ZipFile(io.BytesIO(rebuilt)) as after:
            self.assertEqual(before.namelist(), after.namelist())
            for name in before.namelist():
                if name != "docProps/custom.xml":
                    self.assertEqual(before.read(name), after.read(name), name)
            custom = after.read("docProps/custom.xml")
            self.assertNotIn(b"MSIP_Label_", custom)
            self.assertIn(b"Unrelated", custom)
        self.assertEqual(RESTORE.build(rebuilt, remove_label=True), (rebuilt, [], False))

    def test_requires_complete_parameter_contract(self):
        original = fixture()
        with patch.dict(RESTORE.DEFAULTS, {"MissingParameter": "1"}):
            with self.assertRaisesRegex(ValueError, "MissingParameter"):
                RESTORE.build(original)

    def test_backup_is_exact_and_never_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            path, backup = Path(directory) / "report.pbit", Path(directory) / "backup.pbit"
            original = fixture()
            path.write_bytes(original)
            changed, label_removed = RESTORE.restore_file(path, backup)
            self.assertEqual(set(changed), set(RESTORE.DEFAULTS))
            self.assertFalse(label_removed)
            self.assertEqual(backup.read_bytes(), original)
            self.assertNotEqual(path.read_bytes(), original)
            path.write_bytes(original)
            with self.assertRaises(FileExistsError):
                RESTORE.restore_file(path, backup)
            self.assertEqual(path.read_bytes(), original)
