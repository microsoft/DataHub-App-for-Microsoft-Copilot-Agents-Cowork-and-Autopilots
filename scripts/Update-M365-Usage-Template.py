"""Rebuild the optional PBIT from reviewable SQL and the existing template.

Use --extract <pbit> once to import a supplied template. Subsequent runs use the
packaged PBIT and SQL sources; no source lakehouse or credentials are required.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "core"))
from valuelens_core.m365_usage import EXCHANGE_OPERATIONS, FILE_OPERATIONS, TEAMS_OPERATIONS

FOLDER = ROOT / "fabric" / "Add M365 Usage"
TEMPLATE = FOLDER / "M365 Usage Analytics - Fabric.pbit"
MODEL = FOLDER / "model.bim"
SQL = FOLDER / "sql"
QUERY_PATTERN = re.compile(r'(m365_usage_\w+)\s*=\s*"((?:[^"]|"")*)"')
GROUPS = {"TEAMS_OPERATIONS": TEAMS_OPERATIONS, "EXCHANGE_OPERATIONS": EXCHANGE_OPERATIONS,
          "FILE_OPERATIONS": FILE_OPERATIONS}


def queries():
    common = (SQL / "interactions.sql").read_text(encoding="utf-8")
    result = {}
    for file in sorted(SQL.glob("m365_usage_*.sql")):
        text = file.read_text(encoding="utf-8").replace("-- @interactions", common)
        for name, values in GROUPS.items():
            text = text.replace("/*" + name + "*/", ", ".join("'" + v + "'" for v in values))
        result[file.stem] = text.replace("dbo.Copilot_Interactions_Parsed", "dbo.copilot_interactions_parsed")
    return result


def accessor():
    derived = ",\n".join('        ' + key + ' = "' + value.replace('"', '""') + '"'
                         for key, value in queries().items())
    return '''(tableName as text) as table =>
let
    Db = Sql.Database(#"Fabric SQL Endpoint", #"Lakehouse Name", [CreateNavigationProperties=false]),
    Derived = [
''' + derived + '''
    ],
    Key = Text.Lower(tableName),
    Required = {"copilot_interactions_parsed", "copilot_org_data", "copilot_licensed_users", "m365_usage_rollup", "ai_app_interactions", "connected_ai_app_interactions", "m365_usage_source_status"},
    Tables = Table.SelectRows(Db, each Text.Lower([Schema]) = "dbo"),
    Missing = List.Difference(Required, List.Transform(Tables[Item], Text.Lower)),
    Checked = if not List.IsEmpty(Missing) then error "Run the DataHub App core, org and M365 usage loads, then wait for SQL synchronization. Missing tables: " & Text.Combine(Missing, ", ") else Tables,
    State = FabricTable("m365_usage_source_status"),
    Streams = Table.SelectRows(State, each List.Contains({"Audit.General", "Audit.Exchange", "Audit.SharePoint"}, [Source])),
    Complete = Table.RowCount(Streams) = 3 and List.Count(List.Distinct(Streams[Source])) = 3 and List.AllTrue(List.Transform(Streams[Status], each List.Contains({"complete", "empty"}, _))),
    RawSql = if Table.RowCount(Checked) > 0 then Record.Field(Derived, Key) else error "No dbo tables are visible.",
    ResolvedSql = List.Accumulate(Required, RawSql, (sql, key) =>
        let Found = Table.SelectRows(Checked, each Text.Lower([Item]) = key),
            Actual = if Table.RowCount(Found) = 1 then Found{0}[Item] else error "Ambiguous dbo table: " & key
        in Text.Replace(sql, "dbo." & key, "[dbo].[" & Text.Replace(Actual, "]", "]]") & "]")),
    Data = if not Complete then error "M365 usage collection is incomplete. Rerun the failed load before refreshing this report."
           else Value.NativeQuery(Db, ResolvedSql, null, [EnableFolding=false]),
    AsText = Table.TransformColumns(Data, List.Transform(Table.ColumnNames(Data), (c) => {c, each if _ = null or _ = "" then null else Text.From(_, "en-US"), type nullable text})),
    CsvShape = Table.DemoteHeaders(AsText)
in
    CsvShape'''


def adapt_model(model):
    model["name"] = "M365 Usage Analytics"
    expressions = model["model"]["expressions"]
    next(e for e in expressions if e["name"] == "M365Table")["expression"] = accessor()
    for parameter in ("Fabric SQL Endpoint", "Lakehouse Name"):
        next(e for e in expressions if e["name"] == parameter)["expression"] = \
            'null meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=true]'
    tables = model["model"]["tables"]
    for table in tables:
        for part in table.get("partitions", []):
            source = part.get("source", {})
            if "expression" not in source:
                continue
            text = expression(source["expression"])
            if table["name"] == "EntraUsers":
                text = re.sub(r'    // === Copilot SKU GUIDs.*?    Source =', '    Source =', text, flags=re.S)
                text = re.sub(r'    #"Compute hasLicense" = .*?\n', '    #"Compute hasLicense" = Table.AddColumn(#"Ensure Columns", "__hl_new", each List.Contains({"true", "1"}, Text.Lower(Text.Trim(Text.From([hasLicense] ?? "")))), type logical),\n', text)
                text = text.replace('Table.Distinct(#"Filtered Rows", {"userPrincipalName"})',
                                    'if Table.RowCount(#"Filtered Rows") = Table.RowCount(Table.Distinct(#"Filtered Rows", {"userPrincipalName"})) then #"Filtered Rows" else error "Duplicate normalized org identities. Repair the org-data load before refreshing."')
            if table["name"] == "M365Usage":
                for mname, values in (("TeamsOps", TEAMS_OPERATIONS), ("FileOps", FILE_OPERATIONS), ("OutlookOps", EXCHANGE_OPERATIONS)):
                    text = re.sub(r"(" + mname + r"\s*=\s*)\{[^}]*\}", lambda m: m[1] + "{" + ",".join(json.dumps(v) for v in values) + "}", text)
                text = re.sub(r'else if wl = "Copilot"\s+then "Copilot"',
                              'else if op = "CopilotInteraction" then "Copilot"\n            else if List.Contains({"AIAppInteraction", "ConnectedAIAppInteraction"}, op) then "Other AI"', text)
            if table["name"] == "M365 ActiveDaysSummary":
                text = text.replace('if [hasLicense] = true then "Licensed" else "Unlicensed"',
                                    'if [hasLicense] = null then "Unknown" else if [hasLicense] then "Licensed" else "Unlicensed"')
            if table["name"] == "Coverage":
                text = text.replace('Complete = Table.RowCount(Rows) = 3 and', 'Complete = Table.RowCount(Rows) = 3 and List.Count(List.Distinct(Rows[Source])) = 3 and')
            if source["type"] == "calculated" and table["name"].startswith("LocalDateTable"):
                text = text.replace("MIN('M365Usage'[CreationDate])", "COALESCE(MIN('M365Usage'[CreationDate]), TODAY())")
                text = text.replace("MAX('M365Usage'[CreationDate])", "COALESCE(MAX('M365Usage'[CreationDate]), TODAY())")
            # Remove dataset-size comments from the supplied template, keeping the query itself.
            text = re.sub(r",?\s*~(?:884|4K) rows", "", text)
            source["expression"] = text
        for measure in table.get("measures", []):
            text = expression(measure["expression"])
            text = re.sub(r"M365Usage\[Workload\]\s*=\s*\"Copilot\"", 'M365Usage[Operation] = "CopilotInteraction"', text)
            text = text.replace('M365Usage[Operation] IN {"CopilotInteraction", "AIAppInteraction"}',
                                'M365Usage[Operation] = "CopilotInteraction"')
            name = measure["name"]
            # A quiet tenant (or an RLS viewer with no recent events) still has a source watermark.
            for fact in ("M365Usage", "M365CopilotSessions"):
                for alias in (fact, "'" + fact + "'"):
                    text = text.replace(f"CALCULATE(MAX({alias}[CreationDate]), ALL({alias}), REMOVEFILTERS(EntraUsers))",
                                        "[M365 Last Complete Date]")
            if name == "OPT Last Copilot Date":
                text = """VAR EndDay = [M365 Last Complete Date]
RETURN CALCULATE(MAX('M365CopilotSessions'[CreationDate]), VALUE('M365CopilotSessions'[PromptCount]) > 0,
    KEEPFILTERS('M365CopilotSessions'[CreationDate] <= EndDay))"""
            if name in ("DR Active Copilot Users", "DR Copilot Prompts"):
                window = 'ISBLANK(WindowDays) || M365CopilotSessions[CreationDate] >= MaxSessionDate - WindowDays + 1'
                text = text.replace(window, 'M365CopilotSessions[CreationDate] <= MaxSessionDate && (' + window + ')')
            if name == "LU Last Copilot":
                text = text.replace('"Never"', '"Not observed"').replace('"Today"', '"Last complete day"')
            guarded = (
                name.startswith(("RS ", "BS ", "DR ", "CE ", "LU "))
                or name.startswith("OPT ") and not name.startswith(("OPT Selected ", "OPT DIAG ", "OPT Total Licensed"))
                or any(word in name for word in ("Priority", "Next Action", "User Action", "Qualifying"))
                or name in ("Action", "Show User Based on Action", "Selected App Action Weighted")
            )
            selector = name in ("RS Window", "RS Window Days", "RS Focus", "DR Selected Window",
                                "BS Selected Signal", "BS Chart Title", "BS Table Title")
            if guarded and not selector and "// DataHub coverage guard" not in text:
                # The Overview banner explains why the page is empty instead of showing a blank card.
                fallback = "[M365 Coverage Status]" if name == "RS Gate Message" else "BLANK()"
                text = "// DataHub coverage guard\nIF([M365 Coverage Ready], (\n" + text + "\n), " + fallback + ")"
                measure["description"] = "Exploratory signal; unavailable without fresh completed source coverage. Review with business context before acting."
            measure["expression"] = text
        for column in table.get("columns", []):
            if column["name"] == "Session Cohort":
                column["description"] = "Active-day buckets, not conversation sessions."
    return model


def adapt_report(parts):
    # Reuse the glossary's existing annotation container; no new page/layout.
    suffix = "/visuals/9b240c2cb128bd2d4088/visual.json"
    for name in list(parts):
        if not name.startswith("Report/definition/") or not name.endswith(".json"):
            continue
        value = json.loads(parts[name])
        objects = value.get("visual", {}).get("objects", {})
        if "dataPoint" in objects:
            # The supplied report retained colour selectors for two deleted tables.
            objects["dataPoint"] = [
                entry for entry in objects["dataPoint"]
                if not any('"Entity": "' + entity + '"' in json.dumps(entry.get("selector", {}))
                           for entity in ("App Series", "User Threshold Latest Week"))
                and entry.get("selector", {}).get("metadata") != "CountNonNull(Table.PersonId)"
            ]
        if name.endswith("/visuals/9cddb62458adc8558dac/visual.json"):
            # This legacy tooltip page was removed from the supplied eight-page report.
            value["visual"].get("visualContainerObjects", {}).pop("visualTooltip", None)
        if name.endswith(suffix):
            visual = value["visual"]
            visual["objects"]["general"] = [{"properties": {"paragraphs": [
                {"textRuns": [{"value": "Source coverage", "textStyle": {"fontFamily": "Segoe UI", "fontSize": "11pt", "fontWeight": "bold", "color": "#32205F"}}]},
                {"textRuns": [{"value": {"propertyIdentifier": {"objectName": "values", "propertyName": "expr"}, "selector": {"id": "coverage"}},
                              "textStyle": {"fontFamily": "Segoe UI", "fontSize": "10pt", "color": "#1B1F27"}}]},
                {"textRuns": [{"value": "Audit events are signals, not time saved or unique files/meetings. Optional AI logging may be unavailable even when sources are empty.",
                              "textStyle": {"fontFamily": "Segoe UI", "fontSize": "10pt", "color": "#1B1F27"}}]},
            ]}}]
            visual["objects"]["values"] = [{"selector": {"id": "coverage"}, "properties": {
                "expr": {"expr": {"Measure": {"Expression": {"SourceRef": {"Entity": "Coverage"}}, "Property": "M365 Coverage Status"}}}}}]
        # Relabel only string values, leaving JSON structure and visual bindings intact.
        def labels(node):
            if isinstance(node, dict):
                return {k: labels(v) for k, v in node.items()}
            if isinstance(node, list):
                return [labels(v) for v in node]
            if isinstance(node, str):
                node = re.sub(r"(\d+(?:-\d+|\+)?) sessions", r"\1 active days", node)
                node = node.replace("Which departments to license and enable first, and why",
                                    "Exploratory signals. Check source coverage on Metric Glossary.")
            return node
        parts[name] = json.dumps(labels(value), ensure_ascii=False, indent=2).encode("utf-8")
    return parts


def expression(value):
    return "\n".join(value) if isinstance(value, list) else value


def extract_queries(model):
    helper = next(e for e in model["model"]["expressions"] if e["name"] == "M365Table")
    return {key: text.replace('""', '"') for key, text in QUERY_PATTERN.findall(expression(helper["expression"]))}


def load_parts(path):
    with zipfile.ZipFile(path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def save_parts(parts, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = path.with_suffix(".tmp")
    with zipfile.ZipFile(pending, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            info = zipfile.ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, content)
    pending.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extract", type=Path)
    args = parser.parse_args()
    parts = load_parts(args.extract or TEMPLATE)
    model = json.loads(parts["DataModelSchema"].decode("utf-16-le").lstrip("\ufeff"))
    if args.extract:
        SQL.mkdir(parents=True, exist_ok=True)
        queries = extract_queries(model)
        rollup = queries["m365_usage_rollup"]
        common = rollup[rollup.index("WITH\n"):rollup.index("\nSELECT UserId,")]
        (SQL / "interactions.sql").write_text(common, encoding="utf-8")
        for name, query in queries.items():
            if name != "m365_usage_entrausers":
                body = query[query.index("WITH\n"):]
                if not body.startswith(common):
                    raise ValueError("Shared interaction SQL differs in " + name)
                query = "-- @interactions" + body[len(common):]
            (SQL / (name + ".sql")).write_text(query, encoding="utf-8")
        save_parts(parts, TEMPLATE)
        print("Imported M365 Usage template and five SQL sources.")
        return
    model = adapt_model(json.loads(MODEL.read_text(encoding="utf-8-sig")))
    parts["DataModelSchema"] = json.dumps(model, ensure_ascii=False, indent=2).encode("utf-16-le")
    save_parts(adapt_report(parts), TEMPLATE)
    print("Rebuilt M365 Usage Analytics - Fabric.pbit.")


if __name__ == "__main__":
    main()
