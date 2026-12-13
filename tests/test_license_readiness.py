"""Checks the licence-readiness fixes in every template that carries the licence measures."""
import importlib.util
import io
import json
from pathlib import Path
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "Update-License-Readiness.py"


def load_script():
    spec = importlib.util.spec_from_file_location("update_license_readiness", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def model(path):
    with zipfile.ZipFile(io.BytesIO(path.read_bytes())) as archive:
        return json.loads(archive.read("DataModelSchema").decode("utf-16-le").lstrip("\ufeff"))["model"]


class LicenseReadiness(unittest.TestCase):
    script = load_script()

    def test_templates_are_current(self):
        for template in self.script.TEMPLATES:
            with self.subTest(template=str(template)):
                original = (ROOT / template).read_bytes()
                rebuilt, changed = self.script.build(original)
                self.assertEqual(changed, [])
                self.assertEqual(rebuilt, original)

    def test_usable_ignores_licences_removed_since(self):
        for template in self.script.TEMPLATES:
            with self.subTest(template=str(template)):
                usable = self.script.FIXES.joined(
                    self.script.measure(model(ROOT / template), "Copilot Licensed", "License Inventory Usable")["expression"])
                self.assertNotIn("_Active <= _Inventory", usable)
                self.assertIn("_Matched >= 0.5 * _Total", usable)
                self.assertIn('IN {"YES","TRUE","Y","1"}', usable)

    def test_licence_history_reads_true_and_yes(self):
        for template in self.script.TEMPLATES:
            tables = {table["name"]: table for table in model(ROOT / template)["tables"]}
            if "User License History" not in tables:
                continue
            with self.subTest(template=str(template)):
                history = self.script.FIXES.joined(tables["User License History"]["partitions"][0]["source"]["expression"])
                status = self.script.FIXES.joined(
                    self.script.FIXES.one(tables["Chat + Agent Org Data"]["columns"], "License Status", "columns")["expression"])
                for text in (history, status):
                    self.assertNotIn('"No")="Yes"', text)
                    self.assertIn('IN {"YES","TRUE","Y","1"}', text)


if __name__ == "__main__":
    unittest.main()
