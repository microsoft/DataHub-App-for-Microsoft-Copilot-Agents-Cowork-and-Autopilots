"""Checks the Session Model Tier fix in every template that computes or describes it."""
import importlib.util
import io
import json
from pathlib import Path
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "Update-Session-Model-Tier.py"
A365_FULL = Path("in-progress") / "a365-core" / "DataHub A365 Full Template.pbit"


def load_script():
    spec = importlib.util.spec_from_file_location("update_session_model_tier", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def model(path):
    with zipfile.ZipFile(io.BytesIO((ROOT / path).read_bytes())) as archive:
        return json.loads(archive.read("DataModelSchema").decode("utf-16-le").lstrip("\ufeff"))["model"]


class SessionModelTier(unittest.TestCase):
    script = load_script()

    def test_templates_are_current(self):
        for template in self.script.TEMPLATES:
            with self.subTest(template=str(template)):
                original = (ROOT / template).read_bytes()
                rebuilt, changed = self.script.build(original, template)
                self.assertEqual(changed, [])
                self.assertEqual(rebuilt, original)

    def test_sql_skips_unlogged_turns_and_keeps_unclassified(self):
        fix = self.script.FIXES
        for template in (self.script.DATAHUB, A365_FULL):
            with self.subTest(template=str(template)):
                sql = fix.joined(fix.one(model(template)["expressions"], self.script.DERIVED, "expressions")["expression"])
                for _, new in self.script.SQL_EDITS:
                    self.assertIn(new, sql)
                self.assertNotIn("MIN(h.mts) AS mint", sql)

    def test_sharepoint_dax_skips_unlogged_turns_and_keeps_unclassified(self):
        # The pinned copy is fixed upstream, so check the DAX the script would give it.
        fix = self.script.FIXES
        rebuilt, _ = self.script.build((ROOT / self.script.SHAREPOINT).read_bytes(), self.script.SHAREPOINT)
        with zipfile.ZipFile(io.BytesIO(rebuilt)) as archive:
            schema = json.loads(archive.read("DataModelSchema").decode("utf-16-le").lstrip("\ufeff"))["model"]
        columns = fix.one(schema["tables"], self.script.FACT, "tables")["columns"]
        tier = fix.joined(fix.one(columns, self.script.TIER, "columns")["expression"])
        sort = fix.joined(fix.one(columns, self.script.SORT, "columns")["expression"])
        for dax in (tier, sort):
            self.assertIn("[Model Cost Tier Sort] <> 8), 8)", dax)
        self.assertIn('_mn = 9, "Unclassified"', tier)
        self.assertIn("_mn = 9, 3,\n        4\n", sort)

    def test_edit_rejects_an_unexpected_description(self):
        column = {"name": self.script.SORT, "description": ["Something else."]}
        with self.assertRaises(ValueError):
            self.script.edit_description(column)


if __name__ == "__main__":
    unittest.main()
