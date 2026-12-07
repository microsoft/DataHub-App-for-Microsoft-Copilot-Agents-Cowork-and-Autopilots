"""Generate the DataHub App A365 Full Power BI template.

Writes `DataHub PowerBI/DataHub A365 Full Template.pbit`: the main DataHub template with its audit-log,
org, licence and Cowork credit tables read from the A365 Core Lakehouse instead. Every page, measure and
optional module table is unchanged.

    python scripts/Build-A365-Full-Template.py [--check]

Only the model's expressions change. A new `A365 Lakehouse Name` parameter names the A365 Core Lakehouse;
`FabricTable` and `GetTable` route the tables in ROUTES there with cross-database SQL on the main
Lakehouse's SQL endpoint, so both Lakehouses must be in the same workspace. Leave the parameter blank to
read everything from `Lakehouse Name`, as the main template does.
"""
from __future__ import annotations

import argparse
import copy
import io
import json
import sys
import uuid
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'DataHub PowerBI' / 'DataHub PowerBI Template.pbit'
OUT = ROOT / 'DataHub PowerBI' / 'DataHub A365 Full Template.pbit'
PARAMETER = 'A365 Lakehouse Name'
TAG = uuid.UUID('6f1e2a3b-0a36-4c5e-9d1f-a365f0110000')

# a365_copilot_interactions column -> the audit table column the template reads. Unlisted columns keep their name.
AUDIT_RENAMES = {
    'License_Status': 'License Status',
    'Agent_Filter_Normalized': 'Agent Filter (Normalized)',
    'Work_Weight_Grade': 'Work Weight Grade',
    'Work_Weight_Grade_Sort': 'Work Weight Grade Sort',
    'Cowork_Task_Category': 'Cowork Task Category',
    'Task_Breakdown_Category': 'Task Breakdown Category',
    'Task_Breakdown_Group': 'Task Breakdown Group',
    'Is_Prompt_Row': 'Is Prompt Row',
    'Is_Observed_Prompt': 'Is Observed Prompt',
    'Is_Usage_Row': 'Is Usage Row',
    'Task_Engagement_Mode': 'Task Engagement Mode',
    'Session_Model_Tier': 'Session Model Tier',
    'Session_Model_Tier_Sort': 'Session Model Tier Sort',
    'Expertise_Role_All_Cohorts': 'Expertise Role (All Cohorts)',
}
AUDIT_COLUMNS = (
    'Audit_UserId', 'CreationDate', 'InteractionDate', 'ActivityDate', 'WeekStart', 'MonthStart', 'AppHost',
    'AppHost_Norm', 'Thread_Key', 'Message_Key', 'Message_isPrompt', 'AgentId', 'AgentName', 'Agent_LinkID',
    'Agent_Type', 'Is_Agent_Activity', 'AccessedResource_Type', 'Behavior_Enriched_Full', 'Value_Outcome',
    'Usage_Mode', 'Environment', 'AI_Model', 'Is_Cowork', *AUDIT_RENAMES,
)


def select(columns, renames=None):
    renames = renames or {}
    return ', '.join(f'[{c}] AS [{renames[c]}]' if c in renames else f'[{c}]' for c in columns)


# Main-template table -> (A365 tables it needs, SQL). {t} is replaced by the A365 Lakehouse's dbo schema.
ROUTES = {
    'copilot_interactions_curated': (
        ['a365_copilot_interactions'],
        f'SELECT {select(AUDIT_COLUMNS, AUDIT_RENAMES)} FROM {{t}}.[a365_copilot_interactions]'),
    'copilot_org_data': (
        ['a365_person_map'],
        'SELECT [PersonId], [Organization], [FunctionType] FROM {t}.[a365_person_map]'),
    'copilot_licensed_users': (
        ['a365_person_map'],
        "SELECT [PersonId] AS [User Principal Name], CASE WHEN LOWER(CAST([IsCopilotLicensed] AS varchar(10))) "
        "IN ('true', '1', 'yes') THEN 'Yes' ELSE 'No' END AS [Has license] FROM {t}.[a365_person_map]"),
    'viva_credits_weekly': (
        ['a365_consumption_person_day', 'a365_spending_policy_dim'],
        'SELECT c.[PersonId] AS [person_id], c.[PeopleHistoricalId] AS [people_historical_id], '
        'c.[ServiceId] AS [service_id], c.[ServiceName] AS [service_name], '
        'c.[SpendingPolicyId] AS [spending_policy_id], c.[MetricDate] AS [metric_date], '
        'CAST(c.[Session_count] AS bigint) AS [session_count], c.[Total_Copilot_Credits_used] AS [credits_used], '
        'CAST(p.[PlanLimit] AS bigint) AS [spending_policy_limit], CAST(p.[UserLimit] AS bigint) AS [user_limit] '
        'FROM {t}.[a365_consumption_person_day] c '
        'LEFT JOIN {t}.[a365_spending_policy_dim] p ON p.[SpendingPolicyId] = c.[SpendingPolicyId]'),
    'viva_spending_policy': (
        ['a365_spending_policy_dim'],
        'SELECT [SpendingPolicyId] AS [spending_policy_id], [SpendingPolicyName] AS [name], '
        'CAST([PlanLimit] AS bigint) AS [plan_limit], CAST([UserLimit] AS bigint) AS [user_limit], '
        '[IncludedServices] AS [included_services] FROM {t}.[a365_spending_policy_dim]'),
}


def m_text(value):
    return '"' + value.replace('"', '""') + '"'


def m_list(values):
    return '{' + ', '.join(m_text(v) for v in values) + '}'


def lines(text):
    return text.split('\n')


def text_of(expression):
    return '\n'.join(expression) if isinstance(expression, list) else expression


def indent(text, tabs):
    return '\n'.join(('\t' * tabs + line) if line else line for line in text.split('\n'))


def a365_source():
    rows = ',\n'.join(
        f'\t\t\t{{{m_text(name)}, {m_list(needs)}, {m_text(sql)}}}' for name, (needs, sql) in ROUTES.items())
    return f'''(name as text) as nullable table =>
\tlet
\t\tDb = Sql.Database(#"Fabric SQL Endpoint", #"Lakehouse Name"),
\t\tQuery = (sql as text) as table => Value.NativeQuery(Db, sql, null, [EnableFolding = true]),
\t\tLake = "[" & Text.Replace(Text.Trim(#"{PARAMETER}"), "]", "]]") & "]",
\t\tPresent = List.Buffer(Query("SELECT LOWER(TABLE_NAME) AS t FROM " & Lake & ".INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'dbo'")[t]),
\t\t// Main-template table, the A365 tables it needs, and the SQL that shapes them like it.
\t\tRoutes = #table({{"name", "needs", "sql"}}, {{
{rows}
\t\t}}),
\t\tRoute = Table.SelectRows(Routes, each [name] = Text.Lower(name)),
\t\tResult =
\t\t\tif Table.IsEmpty(Route) or not List.ContainsAll(Present, Route{{0}}[needs]) then null
\t\t\telse Query(Text.Replace(Route{{0}}[sql], "{{t}}", Lake & ".dbo"))
\tin
\t\tResult'''


def fabric_table(original):
    return f'''(tableName as text) as table =>
\tlet
\t\tBase = (
{indent(original, 3)}
\t\t),
\t\tRouted = A365Enabled and List.Contains(A365Routed, Text.Lower(tableName)),
\t\tA365 = if Routed then A365Source(tableName) else null
\tin
\t\tif not Routed then Base(tableName)
\t\telse if A365 <> null then A365
\t\telse error "Table '" & tableName & "' needs A365 Core tables that are not in Lakehouse '" & #"{PARAMETER}" & "'. Run the DataHub App A365 Core processor notebook, wait a minute for the SQL endpoint to sync, then refresh."'''


def get_table(original):
    return f'''(name as text) as nullable table =>
\tlet
\t\tBase = (
{indent(original, 3)}
\t\t)
\tin
\t\tif A365Enabled and List.Contains(A365Routed, Text.Lower(name)) then A365Source(name) else Base(name)'''


def expression(name, text, description, result):
    entry = {'name': name, 'description': description, 'kind': 'm', 'expression': lines(text),
             'lineageTag': str(uuid.uuid5(TAG, name)), 'annotations': [{'name': 'PBI_ResultType', 'value': result}]}
    if len(entry['expression']) == 1:
        entry['expression'] = entry['expression'][0]
    return entry


def apply(model):
    """Routes the A365 tables. Returns False when the model already has them."""
    expressions = model['expressions']
    names = [e['name'] for e in expressions]
    if PARAMETER in names:
        return False
    by_name = {e['name']: e for e in expressions}
    for name in ('Fabric SQL Endpoint', 'Lakehouse Name', 'FabricTable', 'GetTable'):
        if name not in by_name:
            raise ValueError(f'the base template has no {name} expression')
    by_name['FabricTable']['expression'] = lines(fabric_table(text_of(by_name['FabricTable']['expression'])))
    by_name['GetTable']['expression'] = lines(get_table(text_of(by_name['GetTable']['expression'])))
    added = [
        expression(PARAMETER, 'null meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=false]',
                   'Required for A365 data. The Lakehouse DataHub App A365 Core loads (for example DataHub_A365_Core). '
                   'It must be in the same workspace as Lakehouse Name. Leave blank to read audit logs from Lakehouse Name.',
                   'Text'),
        expression('A365Enabled',
                   f'#"{PARAMETER}" <> null and Text.Trim(Text.From(#"{PARAMETER}")) <> ""',
                   'True when the A365 Lakehouse Name parameter is set.', 'Logical'),
        expression('A365Routed', m_list(ROUTES),
                   'Main-template tables read from the A365 Lakehouse when A365Enabled.', 'List'),
        expression('A365Source', a365_source(),
                   'Helper: a main-template table rebuilt from A365 Core tables, or null when they are missing.',
                   'Function'),
    ]
    at = names.index('Lakehouse Name') + 1
    model['expressions'] = expressions[:at] + added[:1] + expressions[at:] + added[1:]
    open_guards(model)
    return True


def open_guards(model):
    """Partitions that load empty when their table is not in Lakehouse Name also accept the A365 route."""
    patched = 0
    for table in model['tables']:
        for partition in table.get('partitions', []):
            source = partition.get('source', {})
            if 'expression' not in source:
                continue
            text = text_of(source['expression'])
            for name in ROUTES:
                guard = f'List.Contains(__dboTables, "{name}")'
                if guard in text:
                    text = text.replace(guard, f'(A365Enabled or {guard})')
                    patched += 1
            source['expression'] = lines(text) if isinstance(source['expression'], list) else text
    if patched == 0:
        raise ValueError('the base template has no optional-source guards for the routed tables')


def read_archive(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        infos = archive.infolist()
        names = [i.filename for i in infos]
        if len(names) != len(set(names)) or 'DataModelSchema' not in names:
            raise ValueError('expected unique ZIP members including DataModelSchema')
        return infos, {i.filename: archive.read(i) for i in infos}, archive.comment


def dump(document, newline):
    return json.dumps(document, ensure_ascii=False, indent=2).replace('\n', newline).encode('utf-16-le')


def build(base):
    infos, payloads, comment = read_archive(base)
    raw = payloads['DataModelSchema'].decode('utf-16-le')
    newline = '\r\n' if '\r\n' in raw else '\n'
    document = json.loads(raw)
    if not apply(document['model']):
        raise ValueError('the base template already routes A365 tables')
    payloads['DataModelSchema'] = dump(document, newline)
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
    return output.getvalue()


def model_of(pbit):
    _, payloads, _ = read_archive(pbit)
    return json.loads(payloads['DataModelSchema'].decode('utf-16-le').lstrip('\ufeff'))['model']


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--check', action='store_true', help='fail when the committed template is stale')
    args = parser.parse_args(argv)
    rebuilt = build(BASE.read_bytes())
    if args.check:
        if not OUT.exists() or model_of(OUT.read_bytes()) != model_of(rebuilt):
            print(f'stale    {OUT.relative_to(ROOT)}', file=sys.stderr)
            return 1
        print(f'current  {OUT.relative_to(ROOT)}')
        return 0
    OUT.write_bytes(rebuilt)
    print(f'wrote    {OUT.relative_to(ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
