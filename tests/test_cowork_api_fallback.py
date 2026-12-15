"""Checks for the Cost Management API fallback in the Consumption Central template."""
import importlib.util
import unittest

from test_model_refresh_fixes import CONSUMPTION, ROOT, both_copies, members

SCRIPT = ROOT / "scripts" / "Update-Cowork-Api-Fallback.py"


def load_script():
    spec = importlib.util.spec_from_file_location("update_cowork_api_fallback", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class CoworkApiFallback(unittest.TestCase):
    def test_template_is_current(self):
        original = CONSUMPTION.read_bytes()
        rebuilt, changed = load_script().build(original)
        self.assertEqual(changed, [])
        self.assertEqual(rebuilt, original)

    def test_queries_read_the_api_tables(self):
        for member, queries in both_copies(CONSUMPTION):
            with self.subTest(member=member):
                self.assertIn('GetTable("cowork_credits_api_weekly")', queries["VivaCreditMetrics"])
                self.assertIn('"Cost Management API"', queries["VivaCreditMetrics"])
                # The API fills every week the export lacks, not just the weeks after it.
                self.assertIn("not List.Contains(VivaWeeks, [MetricDate])", queries["VivaCreditMetrics"])
                self.assertNotIn("VivaLast", queries["VivaCreditMetrics"])
                self.assertIn('Read("copilot_cost_policy")', queries["VivaPolicyLookup"])
                self.assertIn("VivaPolicyLookup", queries["SpendingPolicy"])
                self.assertIn('GetTable("cowork_policy_members")', queries["VivaSeatRosterFromMetrics"])
                for name in ("OrgNormalised", "VivaOrgFromMetrics"):
                    self.assertIn('"isestimate", "creditssource"', queries[name], name)

    def test_split_by_nothing_is_called(self):
        # Table.FromList calls its splitter on each item: passing Splitter.SplitByNothing itself
        # fails the refresh with "1 arguments were passed to a function which expects 0".
        for member, queries in both_copies(CONSUMPTION):
            for name, text in queries.items():
                self.assertNotRegex(text, r"Splitter\.SplitByNothing(?!\s*\()", (member, name))

    def test_credits_weekly_says_where_each_row_came_from(self):
        model, _ = members(CONSUMPTION)
        table = next(t for t in model["tables"] if t["name"] == "CreditsWeekly")
        types = {column["name"]: column.get("dataType") for column in table["columns"]}
        self.assertEqual(types.get("IsEstimate"), "boolean")
        self.assertEqual(types.get("CreditsSource"), "string")
        for member, queries in both_copies(CONSUMPTION):
            self.assertIn('{"IsEstimate", type logical},{"CreditsSource", type text}', queries["CreditsWeekly"], member)


if __name__ == "__main__":
    unittest.main()
