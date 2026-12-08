"""Checks that Consumption Central fills Org[Department] from the ValueLens org table."""
import importlib.util
import unittest

from test_model_refresh_fixes import CONSUMPTION, ROOT, both_copies

SCRIPT = ROOT / "scripts" / "Update-Entra-Department.py"


def load_script():
    spec = importlib.util.spec_from_file_location("update_entra_department", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class EntraDepartment(unittest.TestCase):
    def test_template_is_current(self):
        original = CONSUMPTION.read_bytes()
        rebuilt, changed = load_script().build(original)
        self.assertEqual(changed, [])
        self.assertEqual(rebuilt, original)

    def test_only_copilot_org_data_without_a_department_is_copied(self):
        for member, queries in both_copies(CONSUMPTION):
            with self.subTest(member=member):
                text = queries["VivaOrgFromPeople"]
                self.assertIn('FromValueLens = not List.IsEmpty(Sources) and Sources{0}[Name] = "copilot_org_data"', text)
                self.assertIn("if FromValueLens and OrgColumn <> null and not HasDepartment", text)
                self.assertIn('Table.DuplicateColumn(Kept, OrgColumn, "Department", type nullable text)', text)
                self.assertIn('{"Department", {"department", "dept"}}', queries["OrgNormalised"])


if __name__ == "__main__":
    unittest.main()
