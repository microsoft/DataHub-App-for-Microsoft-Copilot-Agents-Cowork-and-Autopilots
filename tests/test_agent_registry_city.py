"""Checks the Registry, CITY and Agents With Observed Activity fixes in every template."""
import importlib.util
import io
import json
from pathlib import Path
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "Update-Agent-Registry-City.py"
A365_FULL = Path("in-progress") / "a365-core" / "DataHub A365 Full Template.pbit"


def load_script():
    spec = importlib.util.spec_from_file_location("update_agent_registry_city", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def members(path):
    with zipfile.ZipFile(io.BytesIO(path.read_bytes())) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


class AgentRegistryCity(unittest.TestCase):
    script = load_script()

    def test_templates_are_current(self):
        for template in self.script.TEMPLATES:
            with self.subTest(template=str(template)):
                original = (ROOT / template).read_bytes()
                rebuilt, changed = self.script.build(original, report=template == self.script.DATAHUB)
                self.assertEqual(changed, [])
                self.assertEqual(rebuilt, original)

    def test_observed_activity_skips_unmatched_sessions(self):
        for template in self.script.TEMPLATES + (A365_FULL,):
            with self.subTest(template=str(template)):
                model = json.loads(members(ROOT / template)["DataModelSchema"].decode("utf-16-le").lstrip("\ufeff"))
                table = self.script.FIXES.one(model["model"]["tables"], "Agents 365", "tables")
                measure = self.script.FIXES.one(table["measures"], self.script.MEASURE, "measures")
                expression = self.script.FIXES.joined(measure["expression"])
                self.assertIn("'Agents 365'[Agent name] <> \"\"", expression)

    def test_registry_lists_every_named_agent_and_city_filters(self):
        for template in (self.script.DATAHUB, A365_FULL):
            payloads = members(ROOT / template)
            with self.subTest(template=str(template)):
                registry = json.loads(payloads[self.script.REGISTRY])
                self.assertTrue(registry["visual"]["query"]["queryState"]["Values"]["showAll"])
                self.assertIn(self.script.NAMED_FILTER, registry["filterConfig"]["filters"])
                for member in self.script.CITY_SLICERS:
                    projection = json.loads(payloads[member])["visual"]["query"]["queryState"]["Values"]["projections"][0]
                    self.assertEqual(projection["field"]["Column"]["Property"], "city")

    def test_visual_floats_keep_their_digits(self):
        payload = '{"position":{"height":456.59318637274549,"x":1e-05},"name":"é \\"2.0\\""}'.encode("utf-8")
        self.assertEqual(self.script.encode_visual(self.script.decode_visual(payload)), payload)


if __name__ == "__main__":
    unittest.main()
