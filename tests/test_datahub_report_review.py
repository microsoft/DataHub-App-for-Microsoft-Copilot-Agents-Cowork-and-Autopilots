"""Checks the DataHub report review fixes (scripts/Update-DataHub-Report-Review.py).

Structural checks only: Desktop rendering still needs live QA.
"""
import importlib.util
import json
from pathlib import Path
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "Update-DataHub-Report-Review.py"
A365_FULL = Path("in-progress") / "a365-core" / "DataHub A365 Full Template.pbit"


def load_script():
    spec = importlib.util.spec_from_file_location("datahub_report_review", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def member(relative, name):
    with zipfile.ZipFile(ROOT / relative) as archive:
        return archive.read(name).decode("utf-8")


class DataHubReportReview(unittest.TestCase):
    script = load_script()

    def test_templates_are_current(self):
        for relative in (self.script.DATAHUB, self.script.CONSUMPTION):
            with self.subTest(template=str(relative)):
                original = (ROOT / relative).read_bytes()
                self.assertEqual(self.script.patch(original, relative), original)

    def test_studio_agent_tables_read_agent_measures(self):
        for relative, members in self.script.SUBSTRING_EDITS.items():
            name = next(n for n, edits in members.items() if edits[0] == self.script.AGENT_TABLE[0])
            for template in (relative, A365_FULL) if relative == self.script.DATAHUB else (relative,):
                with self.subTest(template=str(template)):
                    query = json.dumps(json.loads(member(template, name))["visual"]["query"])
                    self.assertIn('"Property": "Studio Agent Table Credits"', query)
                    self.assertIn('"Property": "Studio Agent Table Share %"', query)
                    self.assertNotIn("Credit Consumption (User)", query)

    def test_every_toggle_has_a_press_state(self):
        with zipfile.ZipFile(ROOT / self.script.DATAHUB) as archive:
            names = archive.namelist()
            for name in self.script.json_edits(names):
                if "/modelfit/" in name or "/adoption/" in name:
                    continue
                objects = json.loads(archive.read(name))["visual"]["objects"]
                with self.subTest(visual=name):
                    for key in ("fill", "text"):
                        press = [e for e in objects[key] if e.get("selector", {}).get("id") == "press"]
                        self.assertEqual(len(press), 1)
                        self.assertNotIn("#20294F", json.dumps(press))


if __name__ == "__main__":
    unittest.main()
