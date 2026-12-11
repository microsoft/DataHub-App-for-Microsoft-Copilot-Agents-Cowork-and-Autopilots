"""Generate the DataHub App A365 Full Power BI template.

Writes `in-progress/a365-core/DataHub A365 Full Template.pbit`: the main DataHub template with its audit-log,
org, licence and Cowork credit tables read from the A365 Core Lakehouse instead. Every page, measure and
optional module table is unchanged.

    python scripts/Build-A365-Full-Template.py [--check]

Only the model changes. A new `A365 Lakehouse Name` parameter names the A365 Core Lakehouse;
`FabricTable` and `GetTable` route the tables in ROUTES there with cross-database SQL on the main
Lakehouse's SQL endpoint, so both Lakehouses must be in the same workspace. Leave the parameter blank to
read everything from `Lakehouse Name`, as the main template does. The complete-week measures in MEASURES
switch to Viva Insights weeks (Sunday to Saturday), and `value_method` values A365 activity as Microsoft does.
"""
from __future__ import annotations

import argparse
import copy
import io
import json
import re
import sys
import uuid
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'core'))
from valuelens_core import a365  # noqa: E402

BASE = ROOT / 'DataHub PowerBI' / 'DataHub PowerBI Template.pbit'
OUT = ROOT / 'in-progress' / 'a365-core' / 'DataHub A365 Full Template.pbit'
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
    'Meeting_Hours': 'Meeting Hours Recapped',
}
AUDIT_COLUMNS = (
    'Audit_UserId', 'CreationDate', 'InteractionDate', 'ActivityDate', 'WeekStart', 'MonthStart', 'AppHost',
    'AppHost_Norm', 'Thread_Key', 'Message_Key', 'Message_isPrompt', 'AgentId', 'AgentName', 'Agent_LinkID',
    'Agent_Type', 'Is_Agent_Activity', 'AccessedResource_Type', 'Behavior_Enriched_Full', 'Value_Outcome',
    'Usage_Mode', 'Environment', 'AI_Model', 'Is_Cowork', *AUDIT_RENAMES,
)


def sunday(column):
    """T-SQL for the Sunday starting the Viva Insights week (Sunday to Saturday) holding `column`.

    1900-01-07 was a Sunday, so this does not depend on the endpoint's DATEFIRST setting.
    """
    return f"DATEADD(day, -(DATEDIFF(day, '19000107', {column}) % 7), CAST({column} AS date))"


# Audit columns computed in SQL. Weeks follow Viva Insights (Sunday to Saturday), not ISO weeks.
AUDIT_EXPRESSIONS = {'WeekStart': sunday('[InteractionDate]')}


def select(columns, renames=None, expressions=None):
    renames, expressions = renames or {}, expressions or {}

    def one(c):
        if c in expressions:
            return f'{expressions[c]} AS [{renames.get(c, c)}]'
        return f'[{c}] AS [{renames[c]}]' if c in renames else f'[{c}]'
    return ', '.join(one(c) for c in columns)


# Daily Copilot credit rows rolled up to Viva weeks. Only weeks the data fully covers are kept, as in the
# weekly Viva export the template was built for; when no week is complete, the latest week is kept instead.
CREDIT_WEEK = sunday('c.[MetricDate]')
CREDITS_WEEKLY = (
    'SELECT w.[person_id], w.[people_historical_id], w.[service_id], w.[service_name], w.[spending_policy_id], '
    'w.[metric_date], w.[session_count], w.[credits_used], '
    'CAST(p.[PlanLimit] AS bigint) AS [spending_policy_limit], CAST(p.[UserLimit] AS bigint) AS [user_limit] '
    'FROM (SELECT c.[PersonId] AS [person_id], MAX(c.[PeopleHistoricalId]) AS [people_historical_id], '
    'c.[ServiceId] AS [service_id], MAX(c.[ServiceName]) AS [service_name], '
    f'c.[SpendingPolicyId] AS [spending_policy_id], {CREDIT_WEEK} AS [metric_date], '
    'CAST(SUM(c.[Session_count]) AS bigint) AS [session_count], SUM(c.[Total_Copilot_Credits_used]) AS [credits_used] '
    'FROM {t}.[a365_consumption_person_day] c '
    f'GROUP BY c.[PersonId], c.[ServiceId], c.[SpendingPolicyId], {CREDIT_WEEK}) w '
    'CROSS JOIN (SELECT CAST(MIN([MetricDate]) AS date) AS [lo], CAST(MAX([MetricDate]) AS date) AS [hi] '
    'FROM {t}.[a365_consumption_person_day]) r '
    'LEFT JOIN {t}.[a365_spending_policy_dim] p ON p.[SpendingPolicyId] = w.[spending_policy_id] '
    'WHERE (w.[metric_date] >= r.[lo] AND DATEADD(day, 6, w.[metric_date]) <= r.[hi]) '
    "OR (DATEADD(day, 6 + (7 - DATEDIFF(day, '19000107', r.[lo]) % 7) % 7, r.[lo]) > r.[hi] "
    f"AND w.[metric_date] = {sunday('r.[hi]')})")

# The agent registry from the A365 agent dimension, in the columns the Agents 365 query reads. A365 has no
# availability, owner or block status, so those stay blank. Microsoft and third-party agents are catalogue
# listings; agents a user built (or your organisation built with a known tool) are tenant-built.
AGENTS = (
    "SELECT [AgentId] AS [Title ID], [AgentName] AS [Agent name], [Description] AS [Agent description], "
    "[Version], [CreatorType] AS [Publisher], "
    "CASE [CreatorType] WHEN 'Microsoft' THEN 'firstparty' WHEN 'ThirdParty' THEN 'thirdparty' "
    "WHEN 'Your Org' THEN 'lob' WHEN 'User' THEN 'shared' END AS [Agent type (A365)], "
    "CASE WHEN [CreatorType] IN ('User', 'Your Org') AND COALESCE([PublishingSource], 'Other') <> 'Other' "
    "THEN [PublishingSource] WHEN [CreatorType] = 'User' THEN 'Other' ELSE 'Not available' END AS [Created in], "
    "CASE WHEN [CreatorType] = 'User' THEN 'ownerId' END AS [Agent creator source] "
    "FROM {t}.[a365_agent_dim] WHERE [AgentId] IS NOT NULL")


# Main-template table -> (A365 tables it needs, SQL). {t} is replaced by the A365 Lakehouse's dbo schema.
ROUTES = {
    'copilot_interactions_curated': (
        ['a365_copilot_interactions'],
        f'SELECT {select(AUDIT_COLUMNS, AUDIT_RENAMES, AUDIT_EXPRESSIONS)} FROM {{t}}.[a365_copilot_interactions]'),
    'copilot_org_data': (
        ['a365_person_map'],
        'SELECT [PersonId], [Organization], [FunctionType] FROM {t}.[a365_person_map]'),
    'copilot_licensed_users': (
        ['a365_person_map'],
        "SELECT [PersonId] AS [User Principal Name], CASE WHEN LOWER(CAST([IsCopilotLicensed] AS varchar(10))) "
        "IN ('true', '1', 'yes') THEN 'Yes' ELSE 'No' END AS [Has license] FROM {t}.[a365_person_map]"),
    'viva_credits_weekly': (['a365_consumption_person_day', 'a365_spending_policy_dim'], CREDITS_WEEKLY),
    'viva_spending_policy': (
        ['a365_spending_policy_dim'],
        'SELECT [SpendingPolicyId] AS [spending_policy_id], [SpendingPolicyName] AS [name], '
        'CAST([PlanLimit] AS bigint) AS [plan_limit], CAST([UserLimit] AS bigint) AS [user_limit], '
        '[IncludedServices] AS [included_services] FROM {t}.[a365_spending_policy_dim]'),
    'agents_365': (['a365_agent_dim'], AGENTS),
}

AUDIT = "'Chat + Agent Interactions (Audit Logs)'"
# A week counts once every A365 feed (Copilot, agents, Cowork) covers it in full, so a week holding only one
# feed's latest days isn't charted as a drop. Weeks run Sunday to Saturday, as in Viva Insights.
COMPLETE_WEEK = f'''VAR _Ends =
    CALCULATETABLE(
        ADDCOLUMNS(
            SUMMARIZE({AUDIT}, {AUDIT}[Is_Agent_Activity], {AUDIT}[Is_Cowork]),
            "@End", CALCULATE(MAX({AUDIT}[InteractionDate]))
        ),
        REMOVEFILTERS()
    )
VAR _DataStart = INT(CALCULATE(MIN({AUDIT}[InteractionDate]), REMOVEFILTERS()))
VAR _DataEnd = INT(MINX(_Ends, [@End]))
VAR _ThroughDate = MIN(_DataEnd, TODAY())
VAR _FirstFullSunday = _DataStart + MOD(8 - WEEKDAY(_DataStart, 1), 7)
VAR _LatestFullSaturday = _ThroughDate - MOD(WEEKDAY(_ThroughDate, 1), 7)
VAR _Week = MAX({AUDIT}[WeekStart])
RETURN IF(NOT ISBLANK(_DataEnd) && _Week >= _FirstFullSunday && _Week + 6 <= _LatestFullSaturday, 1)'''
THROUGH_NOTE = f'''VAR _AuditMax = CALCULATE( MAX( {AUDIT}[ActivityDate] ), REMOVEFILTERS() )
RETURN
    "Complete Sun–Sat weeks only. Data runs to " & FORMAT( _AuditMax, "d mmm yyyy" ) & "."'''
WEEKS = f'VALUES({AUDIT}[WeekStart])'
# Complete weeks only; falls back to every week when the selection has no complete week.
COMPLETE_WEEKS = (f'FILTER({WEEKS}, [Complete Week (Audit)] = 1 || '
                  f'ISEMPTY(FILTER({WEEKS}, [Complete Week (Audit)] = 1)))')
AUDIT_TABLE = 'Chat + Agent Interactions (Audit Logs)'
# (table, measure) -> new expression, or (old text, new text) to replace within it.
MEASURES = {
    ('Settings', 'Complete Week (Audit)'): COMPLETE_WEEK,
    (AUDIT_TABLE, 'Audit Data Through Note'): THROUGH_NOTE,
    (AUDIT_TABLE, 'Activity per User per Week'): (WEEKS, COMPLETE_WEEKS),
    (AUDIT_TABLE, 'Observed Sessions per User per Week'): (WEEKS, COMPLETE_WEEKS),
    (AUDIT_TABLE, 'Observed Unlicensed Sessions per User per Week'): (WEEKS, COMPLETE_WEEKS),
}


T = AUDIT
# The A365 value method (valuelens_core.a365). Copilot activity is timed per row at Microsoft's 6 minutes;
# meeting recaps carry the meeting hours they recapped. Agent use cases and Cowork tasks are timed per row
# and scaled, in the behaviour basis, by Agent 365's AI contribution (and, for agents, completion rate).
# A365 Cowork rows are valued there too; audit-log Cowork rows keep the task-category basis, so audit-log
# data values as before. Mirrored in `app/src/queries/assumptions/hours-measures.ts`.
RECAP_HOURS = 'Meeting Recap Hours'
COWORK_TASK = a365.COWORK_TASK
EXPERT_HOURS = f'''CALCULATE(
    [Human Equivalent Hours (Behaviour Basis)],
    KEEPFILTERS({T}[Agent Filter (Normalized)] <> "Cowork" || {T}[Behavior_Enriched_Full] = "{COWORK_TASK}")
) + CALCULATE(
    [Cowork Hours (Task Category Basis)],
    KEEPFILTERS({T}[Behavior_Enriched_Full] <> "{COWORK_TASK}")
) + [{RECAP_HOURS}]'''
ROOT_MEASURE = 'Human Equivalent Hours (Behaviour Basis)'
FACTOR_ANCHOR = '"General Chat & Q&A", [Adj Agents],'
A365_FACTORS = (f'\n                "{a365.AGENT_GROUP}", [AI Contribution] * [Agent Completion Rate] * [Adj Agents],'
                f'\n                "{a365.COWORK_GROUP}", [AI Contribution] * [Adj Agents],')
ASSUMPTIONS = [
    ('AI Contribution', a365.AI_CONTRIBUTION,
     "Share of a use case's time AI contributes, scaling Agent use cases and Cowork tasks. Agent 365 white paper "
     'median; change it to your own.'),
    ('Agent Completion Rate', a365.AGENT_COMPLETION,
     'Share of agent use-case sessions that complete, scaling Agent use cases. The A365 export does not carry '
     "completion, so the Agent 365 white paper's imputed rate applies."),
]
# (name, data type, M type, summarize by, description)
VALUE_COLUMNS = [
    ('Meeting Hours Recapped', 'double', 'type number', 'sum',
     'Meeting hours Copilot recapped or summarised, on meeting recap and summary rows. Valued 1:1, as '
     'Copilot assisted hours count them.'),
]
PROCESSED_ANCHOR = '{"Message_Key", Int64.Type}'


def tag(table, name):
    return str(uuid.uuid5(TAG, f'{table}|{name}'))


def add_columns(table, columns):
    """Adds processed columns to the usage table and to every query that types them."""
    names = {c['name'] for c in table['columns']}
    for name, kind, _, summarize, description in columns:
        if name in names:
            raise ValueError(f'the model already has {name!r}')
        table['columns'].append({'name': name, 'dataType': kind, 'sourceColumn': name, 'description': description,
                                 'lineageTag': tag(table['name'], name), 'summarizeBy': summarize,
                                 'annotations': [{'name': 'SummarizationSetBy', 'value': 'Automatic'}]})
    added = ''.join(f',\n        {{"{name}", {m_type}}}' for name, _, m_type, _, _ in columns)
    holders = [(p['source'], 'expression') for p in table.get('partitions', []) if 'expression' in p.get('source', {})]
    if 'refreshPolicy' in table:
        holders.append((table['refreshPolicy'], 'sourceExpression'))
    # The last entry of the query's Processed list, which adds any column the source lacks as nulls.
    last = re.compile(re.escape(PROCESSED_ANCHOR) + r'(?=\s*\})')
    for holder, key in holders:
        text = text_of(holder[key])
        if len(last.findall(text)) != 1:
            raise ValueError(f"the {table['name']!r} query no longer lists processed columns as expected")
        holder[key] = lines(last.sub(lambda m: m.group(0) + added, text))


def _m(value):
    if value is None:
        return 'null'
    return m_text(value) if isinstance(value, str) else str(value)


def append_rows(table, columns, rows):
    """Appends rows to a static `#table`; rows naming a Behavior it already has are skipped."""
    source = table['partitions'][0]['source']
    text = text_of(source['expression'])
    end = re.search(r'\}(\s*\n\s*\}\s*\n\s*\),\s*\n\s*#"Changed Type")', text)
    if not end:
        raise ValueError(f"the {table['name']!r} query is no longer a static #table")
    at = columns.index('Behavior')
    have = {m.group(1) for m in re.finditer(r'\{(?:"(?:[^"]|"")*",\s*){%d}"((?:[^"]|"")*)"' % at, text)}
    new = [r for r in rows if r['Behavior'] not in have]
    added = ''.join(',\n            {' + ', '.join(_m(r[c]) for c in columns) + '}' for r in new)
    source['expression'] = lines(text[:end.start() + 1] + added + text[end.start() + 1:])


def value_method(model, columns=()):
    """Values A365 activity as Microsoft does: adds the meeting-hours column (and `columns`), the A365
    behaviours and their times, Agent 365's factors and the measures that apply them."""
    tables = {t['name']: t for t in model['tables']}
    table = tables[AUDIT_TABLE]
    add_columns(table, [*VALUE_COLUMNS, *columns])
    measures = {m['name']: m for m in table['measures']}
    expert = measures['Expert Equivalent Hours']
    expert['expression'] = lines(EXPERT_HOURS)
    root = measures[ROOT_MEASURE]
    root_text = text_of(root['expression'])
    if root_text.count(FACTOR_ANCHOR) != 1:
        raise ValueError(f'[{ROOT_MEASURE}] no longer scales Human Time Estimates categories as expected')
    root['expression'] = lines(root_text.replace(FACTOR_ANCHOR, FACTOR_ANCHOR + A365_FACTORS))
    table['measures'].append({
        'name': RECAP_HOURS, 'expression': f'SUM({T}[Meeting Hours Recapped])', 'formatString': '#,##0.0',
        'displayFolder': expert.get('displayFolder'),
        'description': 'Meeting hours Copilot recapped or summarised, counted 1:1 as Copilot assisted hours do.',
        'lineageTag': tag(AUDIT_TABLE, RECAP_HOURS)})
    assumptions = tables['Assumptions']
    for name, value, description in ASSUMPTIONS:
        assumptions['measures'].append({'name': name, 'expression': str(value), 'formatString': '0%',
                                        'description': description, 'lineageTag': tag('Assumptions', name)})
    behaviours = [{'Signal': f'Viva Insights export: {spec[3]}', 'Behavior': b, 'Use Case': spec[3],
                   'Value Outcome': spec[0], 'Description': spec[4]} for b, spec in a365.BEHAVIOURS.items()]
    append_rows(tables['Behavior Value Map'], ['Signal', 'Behavior', 'Use Case', 'Value Outcome', 'Description'],
                behaviours)
    times = a365.value_rows()
    append_rows(tables['Human Time Estimates'], list(times[0]), times)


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
    patch_measures(model)
    value_method(model)
    return True


def patch_measures(model):
    """Viva-week versions of the template's complete-week measures."""
    found = {(t['name'], m['name']): m for t in model['tables'] for m in t.get('measures', [])}
    for key, change in MEASURES.items():
        if key not in found:
            raise ValueError(f'the base template has no measure {key[1]!r} in {key[0]!r}')
        measure = found[key]
        text = text_of(measure['expression'])
        if isinstance(change, tuple):
            old, new = change
            if old not in text:
                raise ValueError(f'measure {key[1]!r} no longer contains {old!r}')
            text = text.replace(old, new)
        else:
            text = change
        measure['expression'] = lines(text) if '\n' in text else text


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
