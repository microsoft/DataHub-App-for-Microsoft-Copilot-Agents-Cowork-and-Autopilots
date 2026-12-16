"""Generate the DataHub App A365 Full Power BI template.

Writes `in-progress/a365-core/DataHub A365 Full Template.pbit`: the main DataHub template with its audit-log,
org, licence, Cowork credit, GitHub Copilot and Copilot Studio credit tables read from the A365 Core Lakehouse
instead. The export dashboard opens on Overview; existing pages remain available as detail views.

    python scripts/Build-A365-Full-Template.py [--check]

A new `A365 Lakehouse Name` parameter names the A365 Core Lakehouse;
`FabricTable` and `GetTable` route the tables in ROUTES there with cross-database SQL on the main
Lakehouse's SQL endpoint, so both Lakehouses must be in the same workspace. GitHub always comes from A365;
Copilot Studio credits come from the optional Copilot Studio ingest when Lakehouse Name has them
(LAKEHOUSE_FIRST). Leave the parameter blank to read everything from `Lakehouse Name`, as the main template
does. The complete-week measures in MEASURES switch to Viva Insights weeks (Sunday to Saturday), and
`value_method` values A365 activity as Microsoft does. `insights` adds A365-only tables (session-level cost,
daily credits) with run-rate, spending-cap and concentration measures on Credit scenarios. Dashboard
measures and the embedded Report/definition pages are generated only for Full, not the app model.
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

# GitHub Copilot from the A365 GitHub export, in the columns the GitHub billing ingest wrote. Days with no
# activity are dropped. The export has no model, cost centre, plan, included credits or allowance discount, so
# those stay blank; `Cost` is the export's cost.
GITHUB_ACTIVE = ' OR '.join(f'COALESCE([{c}], 0) <> 0' for c in (
    'Total_GitHub_AI_Credits_used', 'Cost', 'Code_completions_suggested', 'User_initiated_chat_requests',
    'Agent_adoption'))
GITHUB_USAGE = (
    'SELECT [MetricDate] AS [usage_date], [PersonId] AS [username], [Total_GitHub_AI_Credits_used] AS [quantity], '
    f'[Cost] AS [net_amount] FROM {{t}}.[a365_github_person_day] WHERE {GITHUB_ACTIVE}')
# Everyone in the export, keyed by PersonId like the org data. Named by UPN when the export is identifiable.
GITHUB_USERS = (
    'SELECT g.[PersonId] AS [username], g.[PersonId] AS [user_principal_name], '
    'COALESCE(m.[upn], g.[PersonId]) AS [display_name] '
    'FROM (SELECT DISTINCT [PersonId] FROM {t}.[a365_github_person_day] WHERE [PersonId] IS NOT NULL) g '
    'LEFT JOIN (SELECT [PersonId], MAX([UPN_Normalized]) AS [upn] FROM {t}.[a365_person_map] GROUP BY [PersonId]) m '
    'ON m.[PersonId] = g.[PersonId]')


def month(column):
    return f'DATEFROMPARTS(YEAR({column}), MONTH({column}), 1)'


# Copilot Studio credits from A365, in the columns of the PPAC exports the optional Copilot Studio ingest
# loads. Days and people come from Consumption Insights, agents from Agent 365 billing. A365 credits are
# pay-as-you-go: there is no prepaid capacity, entitlement or environment. Agent and user rows carry their
# month, and the queries keep the latest, as they do for monthly PPAC exports.
STUDIO_SERVICE = 'Copilot Studio'
STUDIO_TENANT = (
    'SELECT [MetricDate] AS [Usage_Date], CAST(NULL AS float) AS [Prepaid_Consumed_Quantity], '
    'SUM([Total_Copilot_Credits_used]) AS [Pay_as_you_go_Consumed_Quantity] '
    f"FROM {{t}}.[a365_consumption_person_day] WHERE [ServiceName] = '{STUDIO_SERVICE}' GROUP BY [MetricDate]")
STUDIO_AGENTS = (
    'SELECT b.[AgentId] AS [Agent_Id], COALESCE(MAX(d.[AgentName]), b.[AgentId]) AS [Agent_Name], '
    f'SUM(b.[CreditsUsed]) AS [Billed_credit], {month("b.[MetricDate]")} AS [snapshot_month] '
    'FROM {t}.[a365_agent_billed_day] b '
    'LEFT JOIN (SELECT [AgentId], MAX([AgentName]) AS [AgentName] FROM {t}.[a365_agent_dim] GROUP BY [AgentId]) d '
    f"ON d.[AgentId] = b.[AgentId] WHERE b.[ServiceName] = '{STUDIO_SERVICE}' AND b.[AgentId] IS NOT NULL "
    f'GROUP BY b.[AgentId], {month("b.[MetricDate]")}')
STUDIO_USERS = (
    'SELECT [PersonId] AS [User_Id], [PersonId] AS [User_Email], '
    'SUM([Total_Copilot_Credits_used]) AS [Billable_credit_used], SUM([Total_Copilot_Credits_used]) AS [Credits_used], '
    f'{month("[MetricDate]")} AS [snapshot_month] FROM {{t}}.[a365_consumption_person_day] '
    f"WHERE [ServiceName] = '{STUDIO_SERVICE}' AND [PersonId] IS NOT NULL "
    f'GROUP BY [PersonId], {month("[MetricDate]")}')
# GitHub and Copilot Studio tables, read through GetTable. The app model has neither.
CREDIT_ROUTES = {
    'github_ai_usage': (['a365_github_person_day'], GITHUB_USAGE),
    'github_user_map': (['a365_github_person_day', 'a365_person_map'], GITHUB_USERS),
    'studio_tenant_daily': (['a365_consumption_person_day'], STUDIO_TENANT),
    'studio_agent': (['a365_agent_billed_day', 'a365_agent_dim'], STUDIO_AGENTS),
    'studio_user': (['a365_consumption_person_day'], STUDIO_USERS),
}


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
    **CREDIT_ROUTES,
}
# Routed tables read from Lakehouse Name when it has rows there: the optional Copilot Studio ingest wins.
LAKEHOUSE_FIRST = ('studio_tenant_daily', 'studio_agent', 'studio_user')

# A365 insights: tables only the A365 exports have, read straight from the A365 Lakehouse (not through
# FabricTable or GetTable), with the measures and report page built on them. People are keyed by PersonId,
# as Org is on A365 data.
SESSION_TABLE, DAILY_TABLE = 'A365 Session Cost', 'A365 Credits Daily'
SERVICE_TABLE, SERVICE_COLUMN = 'A365 Service', 'Service'
CAP_TABLE, CAP_COLUMN, CAP_VALUES = 'Spend Cap', 'Monthly Cap (USD)', (10, 25, 50, 100, 250, 500, 1000)
SHARE_TABLE, SHARE_COLUMN, SHARE_VALUES = 'Top People', 'Top %', (10, 25, 50)
SESSION_COST = (
    "SELECT s.[PersonId] AS [UserPrincipalName], CAST(s.[MetricDate] AS date) AS [MetricDate], "
    "COALESCE(NULLIF(s.[ServiceName], ''), 'Other') AS [ServiceName], "
    "s.[SpendingPolicyId], s.[AgentId], CASE WHEN COALESCE(s.[AgentId], '') = '' THEN 'No agent' "
    "ELSE COALESCE(NULLIF(d.[AgentName], ''), COALESCE(s.[ServiceName], 'Other') + ' (not in registry)') END AS [AgentName], "
    'CAST(s.[Sessions] AS float) AS [Sessions], s.[TotalCreditsConsumed] AS [Credits], '
    's.[BillableCreditsConsumed] AS [BillableCredits], s.[NonBillableCreditsConsumed] AS [IncludedCredits], '
    's.[OverageCreditsConsumed] AS [OverageCredits], s.[CostInUSD] AS [CostUSD] '
    'FROM {t}.[a365_session_cost_day] s '
    'LEFT JOIN (SELECT [AgentId], MAX([AgentName]) AS [AgentName] FROM {t}.[a365_agent_dim] GROUP BY [AgentId]) d '
    'ON d.[AgentId] = s.[AgentId]')
CREDITS_DAILY = (
    "SELECT [PersonId] AS [UserPrincipalName], CAST([MetricDate] AS date) AS [MetricDate], "
    "COALESCE(NULLIF([ServiceName], ''), 'Other') AS [ServiceName], "
    '[SpendingPolicyId], [Total_Copilot_Credits_used] AS [Credits], [Cost_in_USD] AS [CostUSD] '
    'FROM {t}.[a365_consumption_person_day]')
INSIGHT_ROUTES = {
    'a365_session_cost': (['a365_session_cost_day', 'a365_agent_dim'], SESSION_COST),
    'a365_credits_daily': (['a365_consumption_person_day'], CREDITS_DAILY),
}
# Table -> (route, [(column, dataType, M type, format)]).
INSIGHT_TABLES = {
    SESSION_TABLE: ('a365_session_cost', [
        ('UserPrincipalName', 'string', 'type text', None), ('MetricDate', 'dateTime', 'type date', 'd mmm yyyy'),
        ('ServiceName', 'string', 'type text', None), ('SpendingPolicyId', 'string', 'type text', None),
        ('AgentId', 'string', 'type text', None), ('AgentName', 'string', 'type text', None),
        ('Sessions', 'double', 'type number', '#,0'), ('Credits', 'double', 'type number', '#,0'),
        ('BillableCredits', 'double', 'type number', '#,0'), ('IncludedCredits', 'double', 'type number', '#,0'),
        ('OverageCredits', 'double', 'type number', '#,0'), ('CostUSD', 'double', 'type number', '#,0.00')]),
    DAILY_TABLE: ('a365_credits_daily', [
        ('UserPrincipalName', 'string', 'type text', None), ('MetricDate', 'dateTime', 'type date', 'd mmm yyyy'),
        ('ServiceName', 'string', 'type text', None), ('SpendingPolicyId', 'string', 'type text', None),
        ('Credits', 'double', 'type number', '#,0'), ('CostUSD', 'double', 'type number', '#,0.00')]),
}
INSIGHT_LINKS = [(t, c, to, to_c) for t in INSIGHT_TABLES for c, to, to_c in (
    ('UserPrincipalName', 'Org', 'UserPrincipalName'), ('MetricDate', 'Date', 'Date'),
    ('SpendingPolicyId', 'SpendingPolicy', 'SpendingPolicyId'), ('ServiceName', SERVICE_TABLE, SERVICE_COLUMN))]
DATE_ANCHOR = """SELECTCOLUMNS('AzureAiTokens', "D", 'AzureAiTokens'[Date])"""
MONEY, WHOLE, PERCENT = '\\$#,0;(\\$#,0);\\$#,0', '#,0', '0.0%'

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
# The A365 GitHub export has no allowance split: say "AI credits" and skip the allowance sentence without it.
GHCP_HEADLINE = '''
VAR Seats = [GHCP Seat Cost (Monthly)]
VAR Over  = [GHCP Overage Cost]
VAR Months = MAX( 1, [GHCP Months Observed] )
VAR AbsorbedMonthly = DIVIDE( [GHCP Allowance Absorbed], Months )
VAR Split = NOT ISBLANK( AbsorbedMonthly )
RETURN
    IF(
        ISBLANK( Seats ) || Seats = 0,
        "No GitHub Copilot seats in this selection.",
        "Seats cost " & FORMAT( Seats, "$#,0" ) & " a month, "
            & IF( Split, "pay-as-you-go credits ", "AI credits " ) & FORMAT( Over, "$#,0" ) & "."
            & IF( Split, " The allowance absorbs about " & FORMAT( AbsorbedMonthly, "$#,0" ) & " of consumption a month." )
    )'''
# (table, measure) -> new expression, or (old text, new text) to replace within it.
MEASURES = {
    ('Settings', 'Complete Week (Audit)'): COMPLETE_WEEK,
    (AUDIT_TABLE, 'Audit Data Through Note'): THROUGH_NOTE,
    (AUDIT_TABLE, 'Activity per User per Week'): (WEEKS, COMPLETE_WEEKS),
    (AUDIT_TABLE, 'Observed Sessions per User per Week'): (WEEKS, COMPLETE_WEEKS),
    (AUDIT_TABLE, 'Observed Unlicensed Sessions per User per Week'): (WEEKS, COMPLETE_WEEKS),
    ('Settings', 'Studio Snapshot Note'): (
        'from the Copilot Studio credits flow or a PPAC export.',
        'from A365 Consumption Insights or, where your install adds the Copilot Studio ingest, the Copilot '
        'Studio credits flow or a PPAC export.'),
    ('GitHub Usage', 'GHCP Cost Headline'): GHCP_HEADLINE,
}
# (table, calculated column) -> (old text, new text). The A365 GitHub export has no model, so a blank model
# is "Not available" rather than a guessed tier.
COLUMNS = {
    ('GitHub Usage', 'Model Tier'): ('TRUE(),', 'TRUE(),\n        m = "", "Not available",'),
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


def a365_source(extra=None):
    rows = ',\n'.join(
        f'\t\t\t{{{m_text(name)}, {m_list(needs)}, {m_text(sql)}}}'
        for name, (needs, sql) in {**ROUTES, **(extra or {})}.items())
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
\t\t),
\t\tKey = Text.Lower(name),
\t\tRouted = A365Enabled and List.Contains(A365Routed, Key),
\t\tOwn = if Routed and List.Contains(LakehouseFirst, Key) then Base(name) else null
\tin
\t\tif not Routed then Base(name)
\t\telse if Own <> null and not Table.IsEmpty(Own) then Own
\t\telse A365Source(name)'''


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
        expression('LakehouseFirst', m_list(LAKEHOUSE_FIRST),
                   'Routed tables read from Lakehouse Name when it has rows there (the optional Copilot Studio '
                   'ingest), and from the A365 Lakehouse otherwise.', 'List'),
        expression('A365Source', a365_source(INSIGHT_ROUTES),
                   'Helper: a main-template table rebuilt from A365 Core tables, or null when they are missing.',
                   'Function'),
    ]
    at = names.index('Lakehouse Name') + 1
    model['expressions'] = expressions[:at] + added[:1] + expressions[at:] + added[1:]
    open_guards(model)
    patch_measures(model)
    patch_columns(model)
    value_method(model)
    insights(model)
    return True


def patch_columns(model):
    """Calculated-column fixes for routed data."""
    found = {(t['name'], c['name']): c for t in model['tables'] for c in t['columns'] if c.get('type') == 'calculated'}
    for key, (old, new) in COLUMNS.items():
        if key not in found or old not in text_of(found[key]['expression']):
            raise ValueError(f'the base template has no calculated column {key[1]!r} containing {old!r}')
        column = found[key]
        text = text_of(column['expression']).replace(old, new, 1)
        column['expression'] = lines(text) if isinstance(column['expression'], list) else text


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


def insight_measures():
    """(table, name, format, expression, description). Credit measures use Consumption Insights cost, the export
    that covers every service; session measures use the session-level export."""
    d, s = f"'{DAILY_TABLE}'", f"'{SESSION_TABLE}'"
    window = "KEEPFILTERS('Date'[Date] >= last - 6 && 'Date'[Date] <= last)"
    prior = "KEEPFILTERS('Date'[Date] >= last - 13 && 'Date'[Date] <= last - 7)"
    daily = lambda w: (f"DIVIDE(CALCULATE([Credit Cost (USD)], {w}), "
                       f"CALCULATE(COUNTROWS(FILTER(VALUES('Date'[Date]), NOT ISBLANK([Credit Cost (USD)]))), {w}))")
    monthly = (f"FILTER(ADDCOLUMNS(SUMMARIZE({d}, {d}[UserPrincipalName], 'Date'[Month Year Sort]),\n"
               f"    \"@c\", CALCULATE(SUM({d}[CostUSD]))), NOT ISBLANK({d}[UserPrincipalName]))")
    cap = f"VAR cap = SELECTEDVALUE('{CAP_TABLE}'[{CAP_COLUMN}])\nVAR monthly = {monthly}\n"
    people = (f"VAR pct = SELECTEDVALUE('{SHARE_TABLE}'[{SHARE_COLUMN}], 10) / 100\n"
              f"VAR people = FILTER(ADDCOLUMNS(VALUES({d}[UserPrincipalName]), \"@v\", CALCULATE(SUM({d}[CostUSD]))),\n"
              f"    NOT ISBLANK({d}[UserPrincipalName]) && [@v] > 0)\n"
              "VAR k = MAX(1, ROUNDUP(COUNTROWS(people) * pct, 0))\n"
              "RETURN DIVIDE(SUMX(TOPN(k, people, [@v], DESC), [@v]), SUMX(people, [@v]))")
    return [
        (DAILY_TABLE, 'Credit Cost (USD)', MONEY, f'SUM({d}[CostUSD])', 'Consumption Insights cost.'),
        (DAILY_TABLE, 'Credit Users', WHOLE,
         f'CALCULATE(DISTINCTCOUNTNOBLANK({d}[UserPrincipalName]), {d}[Credits] > 0)', 'People using credits.'),
        (DAILY_TABLE, 'Credits Data Through', 'd mmm yyyy',
         f'CALCULATE(MAX({d}[MetricDate]), NOT ISBLANK({d}[CostUSD]))',
         'The latest day with Consumption Insights cost in the selection. The exports run about three days behind.'),
        (DAILY_TABLE, 'Daily Credit Run Rate', MONEY, f'VAR last = [Credits Data Through]\nRETURN {daily(window)}',
         'Average daily cost over the last seven days, counting only days with data.'),
        (DAILY_TABLE, 'Projected Month Credit Cost', MONEY,
         "VAR last = [Credits Data Through]\nVAR monthStart = EOMONTH(last, -1) + 1\n"
         "VAR remaining = INT(EOMONTH(last, 0) - last)\n"
         "VAR mtd = CALCULATE([Credit Cost (USD)], REMOVEFILTERS('Date'), 'Date'[Date] >= monthStart, 'Date'[Date] <= last)\n"
         "RETURN IF(ISBLANK(last) || ISBLANK(mtd), BLANK(), mtd + [Daily Credit Run Rate] * remaining)",
         "Month-to-date cost plus the daily run rate for the month's remaining days."),
        (DAILY_TABLE, 'Credit Cost Change (7 Days)', PERCENT,
         f"VAR last = [Credits Data Through]\nVAR thisWeek = {daily(window)}\nVAR lastWeek = {daily(prior)}\n"
         "RETURN IF(ISBLANK(thisWeek) || ISBLANK(lastWeek), BLANK(), DIVIDE(thisWeek - lastWeek, lastWeek))",
         'Average daily cost over the last seven days against the seven before, counting only days with data.'),
        (DAILY_TABLE, 'Cost Above Cap', MONEY, cap + "RETURN IF(NOT ISBLANK(cap), SUMX(monthly, MAX(0, [@c] - cap)))",
         f'Cost above a monthly per-person cap ({CAP_TABLE}): what the cap would have saved, before any change in '
         'behaviour.'),
        (DAILY_TABLE, 'People Above Cap', WHOLE,
         cap + f"RETURN IF(NOT ISBLANK(cap), COUNTROWS(DISTINCT(SELECTCOLUMNS(FILTER(monthly, [@c] > cap), "
               f"\"@p\", {d}[UserPrincipalName]))))",
         'People whose monthly cost passes the cap in at least one month.'),
        (DAILY_TABLE, 'Cost Above Cap Share', PERCENT, 'DIVIDE([Cost Above Cap], [Credit Cost (USD)])',
         'Cost above the cap as a share of all credit cost.'),
        (DAILY_TABLE, 'Top People Share of Credit Cost', PERCENT, people,
         f'The share of credit cost from the top {SHARE_COLUMN} of people by cost (10% unless one is chosen).'),
        (SESSION_TABLE, 'Session Cost (USD)', MONEY, f'SUM({s}[CostUSD])', 'Cost from the session-level export.'),
        (SESSION_TABLE, 'Session Credits', WHOLE, f'SUM({s}[Credits])', 'Credits from the session-level export.'),
        (SESSION_TABLE, 'Included Credits', WHOLE, f'SUM({s}[IncludedCredits])',
         'Credits a licence or plan already covers.'),
        (SESSION_TABLE, 'Overage Credits', WHOLE, f'SUM({s}[OverageCredits])', 'Credits above a spending limit.'),
        (SESSION_TABLE, 'Costed Sessions', WHOLE, f'SUM({s}[Sessions])', 'Sessions with credits.'),
        (SESSION_TABLE, 'Costed Session Users', WHOLE, f'DISTINCTCOUNTNOBLANK({s}[UserPrincipalName])',
         'People with costed sessions.'),
        (SESSION_TABLE, 'Agent Instances', WHOLE, f'DISTINCTCOUNTNOBLANK({s}[AgentId])',
         'Agent instances with costed sessions. Per-person agents count once per person.'),
        (SESSION_TABLE, 'Included Credit Share', PERCENT, 'DIVIDE([Included Credits], [Session Credits])',
         'The share of session credits a licence or plan already covers.'),
    ]


ORG_TABLE = 'Chat + Agent Org Data'
PRODUCT_COLUMN = 'Agent Filter (Normalized)'
DASHBOARD_FOLDER = 'Export dashboard'


def dashboard_measures():
    """Full-only metrics: (home table, name, format, DAX, definition). No new import or model link."""
    result = []

    # The export spreads person-week activity over synthetic days. Never slice those assignments
    # as daily observations, or use the reconstructed threads, licence flags or model assignments.
    weeks = f"""VAR _dates = VALUES('Reporting Date'[Date])
VAR _weeks =
    FILTER(
        VALUES({T}[WeekStart]),
        VAR _start = {T}[WeekStart]
        RETURN NOT ISBLANK(_start) &&
            COUNTROWS(FILTER(_dates, 'Reporting Date'[Date] >= _start && 'Reporting Date'[Date] < _start + 7)) = 7
    )
RETURN """

    def activity(name, expression, description, product=None, predicate=None, fmt=WHOLE):
        filters = ['KEEPFILTERS(_weeks)']
        if product:
            filters.append(f'KEEPFILTERS({T}[{PRODUCT_COLUMN}] = "{product}")')
        if predicate:
            filters.append(f'KEEPFILTERS({predicate})')
            # The Value page also breaks these additive inputs down by activity and week.
            expression = f"""CALCULATE({expression},
        KEEPFILTERS(FILTER(
            SUMMARIZE({T}, '{ORG_TABLE}'[Organization], {T}[WeekStart], {T}[Behavior_Enriched_Full]),
            [All Active Users] >= [Minimum Group Size]
        )))"""
        dax = (weeks + 'CALCULATE(\n    IF([Disclosure Group Visible - All] = 1 && '
               f'[All Active Users] >= [Minimum Group Size], {expression}),\n    ' + ',\n    '.join(filters) + '\n)')
        result.append((AUDIT_TABLE, name, fmt, dax, description + ' Whole selected Sun–Sat weeks; small groups hidden.'))

    activity('Dashboard People', '[All Active Users]', 'Distinct people represented in product activity.')
    activity('Dashboard Weeks', f'COUNTROWS(FILTER(VALUES({T}[WeekStart]), [All Active Users] >= [Minimum Group Size]))',
             'Weeks with visible activity, not weeks of coverage.')
    activity('Dashboard Copilot People', '[All Active Users]', 'People with Microsoft 365 Copilot activity.', 'Copilot')
    activity('Dashboard Cowork People', '[All Active Users]', 'People with Cowork task activity.', 'Cowork')
    activity('Dashboard Agent People', '[All Active Users]', 'People with agent activity.', 'Agents')
    activity('Dashboard Agents', f'DISTINCTCOUNTNOBLANK({T}[AgentId])',
             'Distinct agent IDs in activity, not a registry or configuration match.', 'Agents')
    actions = [name for name, _ in a365.CHAT_INTENTS] + [a365.CHAT_OTHER]
    actions += [name for _, name, *_ in a365.COPILOT_FEATURES]
    names = ', '.join('"' + name.replace('"', '""') + '"' for name in actions)
    activity('Dashboard Counted Actions', '[Usage Rows]', 'Reconstructed Copilot Chat and named feature counts. '
             'Excludes recaps and other actions. Not time saved.', 'Copilot', f'{T}[Behavior_Enriched_Full] IN {{{names}}}')
    activity('Dashboard Recapped Hours', '[Meeting Recap Hours]', 'Meeting duration recapped, not assisted hours.',
             'Copilot', f'NOT ISBLANK({T}[Meeting Hours Recapped])', '#,0.0')
    result.append(('Reporting Date', 'Dashboard Selected Days', WHOLE,
                   "COUNTROWS(VALUES('Reporting Date'[Date]))", 'Calendar days selected, not confirmed export days.'))

    # Keep the same safe, additive grain in cards, charts, drills and exports. A suppressed
    # service/day/group must not reappear inside a parent total that can be subtracted.
    usd = r'\$#,0.00;(\$#,0.00);\$0.00'
    for table, metrics in (
        (DAILY_TABLE, [
            ('Dashboard Credit Cost', usd, '[Credit Cost (USD)]', 'Recorded daily credit cost in USD, not an invoice.'),
            ('Dashboard Cost Days', WHOLE, f"DISTINCTCOUNTNOBLANK('{DAILY_TABLE}'[MetricDate])",
             'Dates with a disclosed amount, including recorded zero. Not proof of complete data.'),
            ('Dashboard Cost Through', 'd mmm yyyy', '[Credits Data Through]', 'Latest date with visible daily cost.'),
        ]),
        (SESSION_TABLE, [
            ('Dashboard Costed Sessions', WHOLE, '[Costed Sessions]', 'Sessions in the credit export, not agent usage.'),
            ('Dashboard Session Credits', WHOLE, '[Session Credits]', 'Session credits; included and overage are subsets.'),
            ('Dashboard Session Cost', usd, '[Session Cost (USD)]', 'Attribution only. Never add to daily credit cost.'),
            ('Dashboard Session Agents', WHOLE, '[Agent Instances]', 'Distinct nonblank agent IDs in session billing.'),
        ]),
    ):
        fact = f"'{table}'"
        # A blank amount is missing, not a zero. Count contributors on the same rows as the amount.
        valid = f'NOT ISBLANK({fact}[{"CostUSD" if table == DAILY_TABLE else "Sessions"}])'
        cells = f"""VAR _minimum = [Minimum Group Size]
VAR _visible =
    FILTER(
        SUMMARIZE({fact}, '{ORG_TABLE}'[Organization], {fact}[MetricDate], {fact}[ServiceName]),
        CALCULATE(DISTINCTCOUNTNOBLANK({fact}[UserPrincipalName]), KEEPFILTERS({valid})) >= _minimum
    )
RETURN IF([Disclosure Group Visible - All] = 1,
    CALCULATE("""
        for name, fmt, expr, description in metrics:
            dax = cells + expr + f', KEEPFILTERS(_visible), KEEPFILTERS({valid})))'
            result.append((table, name, fmt, dax, description +
                           ' Excludes service-days below the minimum group size within each organisation.'))
    return result


def insight_table(name, route, columns):
    empty = ', '.join(f'{c} = {m.removeprefix("type ")}' for c, _, m, _ in columns)
    types = ', '.join(f'{{"{c}", {m}}}' for c, _, m, _ in columns)
    text = (f'let\n    Source = if A365Enabled then A365Source("{route}") else null,\n'
            f'    Empty = #table(type table [{empty}], {{}}),\n'
            f'    Result = if Source = null then Empty else Table.SelectColumns(Source, List.Transform({{{types}}}, '
            'each _{0})),\n'
            f'    Typed = Table.TransformColumnTypes(Result, {{{types}}})\nin\n    Typed')
    return {'name': name, 'lineageTag': tag(name, ''),
            'description': f'A365 exports only: {route.replace("_", " ")} from the A365 Lakehouse.',
            'columns': [{'name': c, 'dataType': kind, 'sourceColumn': c, 'lineageTag': tag(name, c),
                         'summarizeBy': 'none', **({'formatString': f} if f else {})} for c, kind, _, f in columns],
            'partitions': [{'name': name, 'mode': 'import', 'source': {'type': 'm', 'expression': lines(text)}}],
            'measures': []}


def what_if_table(name, column, values):
    return calculated_table(name, column, 'int64', '#,0',
                            'SELECTCOLUMNS({' + ', '.join(map(str, values)) + f'}}, "{column}", [Value])')


def calculated_table(name, column, kind, fmt, expression):
    return {'name': name, 'lineageTag': tag(name, ''),
            'columns': [{'type': 'calculatedTableColumn', 'name': column, 'dataType': kind, 'isNameInferred': True,
                         'isDataTypeInferred': True, 'sourceColumn': f'[{column}]',
                         **({'formatString': fmt} if fmt else {}),
                         'lineageTag': tag(name, column), 'summarizeBy': 'none'}],
            'partitions': [{'name': name, 'mode': 'import', 'source': {'type': 'calculated', 'expression': expression}}]}


def service_table():
    """Services from both A365 tables, so one Service slicer filters the whole page."""
    parts = ', '.join(f"SELECTCOLUMNS('{t}', \"{SERVICE_COLUMN}\", '{t}'[ServiceName])" for t in INSIGHT_TABLES)
    return calculated_table(SERVICE_TABLE, SERVICE_COLUMN, 'string', None,
                            f'FILTER(DISTINCT(UNION({parts})), NOT ISBLANK([{SERVICE_COLUMN}]))')


def insights(model):
    """The A365-only tables, links and measures the A365 insights page reads."""
    tables = {t['name']: t for t in model['tables']}
    taken = {m['name'] for t in model['tables'] for m in t.get('measures', [])}
    for name in (*INSIGHT_TABLES, SERVICE_TABLE, CAP_TABLE, SHARE_TABLE):
        if name in tables:
            raise ValueError(f'the base template already has a {name!r} table')
    for name, (route, columns) in INSIGHT_TABLES.items():
        model['tables'].append(insight_table(name, route, columns))
    model['tables'] += [service_table(), what_if_table(CAP_TABLE, CAP_COLUMN, CAP_VALUES),
                        what_if_table(SHARE_TABLE, SHARE_COLUMN, SHARE_VALUES)]
    tables = {t['name']: t for t in model['tables']}
    for table, name, fmt, text, description in insight_measures() + dashboard_measures():
        if name in taken:
            raise ValueError(f'the base template already has a measure {name!r}')
        taken.add(name)
        folder = DASHBOARD_FOLDER if name.startswith('Dashboard ') else 'A365 insights'
        tables[table].setdefault('measures', []).append({
            'name': name, 'expression': lines(text) if '\n' in text else text,
            'formatString': fmt, 'displayFolder': folder, 'description': description, 'lineageTag': tag(table, name)})
    for table, column, to, to_column in INSIGHT_LINKS:
        model['relationships'].append({'name': tag(f'{table}.{column}', f'{to}.{to_column}'), 'fromTable': table,
                                       'fromColumn': column, 'toTable': to, 'toColumn': to_column})
    # The credits Date table spans the A365 days too.
    date = tables['Date']['partitions'][0]['source']
    text = text_of(date['expression'])
    if text.count(DATE_ANCHOR) != 2:
        raise ValueError('the Date table no longer lists its date sources as expected')
    extra = ''.join(f",\n        SELECTCOLUMNS('{t}', \"D\", '{t}'[MetricDate])" for t in INSIGHT_TABLES)
    date['expression'] = lines(text.replace(DATE_ANCHOR, DATE_ANCHOR + extra))


# The A365 insights report page, built from the Credits page's visuals so it keeps the report's design.
PAGE = 'a365insights'
PAGES = 'Report/definition/pages/'
PROTO_PAGE = 'credits'
PROTOS = {'bar': '30379a22c8', 'title': 'e5b1583bc2', 'cards': '0bfb529356', 'line': 'b9aecd6727',
          'columns': 'ee917aab78', 'pivot': 'c67206d5fd', 'panel': 'ddd17fa302', 'filters': 'c3c5be6a1c',
          'slicer': '55ecb2a9ef'}


def literal(text):
    return {'expr': {'Literal': {'Value': "'" + text.replace("'", "''") + "'"}}}


def field(table, name, label, kind='Measure'):
    entry = {'field': {kind: {'Expression': {'SourceRef': {'Entity': table}}, 'Property': name}},
             'queryRef': f'{table}.{name}', 'nativeQueryRef': name, 'displayName': label}
    if kind == 'Column':
        entry['active'] = True
    return entry


def visual(prototype, key, box, z, state=None, sort=None, title=None, subtitle=None):
    """A copy of a prototype visual on new fields. Formatting tied to the prototype's fields is dropped."""
    v = copy.deepcopy(prototype)
    x, y, w, h = box
    v['name'] = uuid.uuid5(TAG, f'{PAGE}/{key}').hex[:20]
    v['position'] = {'x': x, 'y': y, 'z': z, 'height': h, 'width': w, 'tabOrder': z}
    v.pop('filterConfig', None)
    body = v['visual']
    body.pop('expansionStates', None)
    body.pop('syncGroup', None)
    if state is not None:
        query = {'queryState': state}
        if sort:
            query['sortDefinition'] = {'sort': [{'field': sort['field'], 'direction': 'Descending'}],
                                       'isDefaultSort': False}
        body['query'] = query
    objects = body.get('objects', {})
    for group in list(objects):
        objects[group] = [e for e in objects[group]
                          if 'metadata' not in e.get('selector', {}) and 'SourceRef' not in json.dumps(e)]
        if not objects[group]:
            del objects[group]
    container = body.setdefault('visualContainerObjects', {})
    if title is not None:
        container['title'] = [{'properties': {
            **container.get('title', [{}])[0].get('properties', {}), 'show': literal_bool(True), 'text': literal(title)}}]
    if 'subTitle' in container or subtitle:
        if subtitle:
            props = container.get('subTitle', [{}])[0].get('properties', {})
            container['subTitle'] = [{'properties': {**props, 'show': literal_bool(True), 'text': literal(subtitle)}}]
        else:
            del container['subTitle']
    return v


def literal_bool(value):
    return {'expr': {'Literal': {'Value': 'true' if value else 'false'}}}


def text_box(prototype, key, box, z, runs):
    v = visual(prototype, key, box, z)
    paragraphs = v['visual']['objects']['general'][0]['properties']['paragraphs']
    styles = [p['textRuns'][0]['textStyle'] for p in paragraphs]
    v['visual']['objects']['general'][0]['properties']['paragraphs'] = [
        {'textRuns': [{'value': text, 'textStyle': styles[min(i, len(styles) - 1)]}]} for i, text in enumerate(runs)]
    v['visual']['visualContainerObjects']['general'] = props(altText=literal('. '.join(runs)))
    return v


def slicer(prototype, key, box, z, column, header, single=False):
    v = visual(prototype, key, box, z, {'Values': {'projections': [field(*column, header.capitalize(), kind='Column')]}})
    objects = v['visual']['objects']
    objects['header'][0]['properties']['text'] = literal(header)
    if single:
        objects['selection'][0]['properties']['singleSelect'] = literal_bool(True)
    return v


def insight_visuals(protos):
    d, s = DAILY_TABLE, SESSION_TABLE
    cards = [field(d, 'Credit Cost (USD)', 'Credit cost'), field(d, 'Daily Credit Run Rate', 'Daily run rate'),
             field(d, 'Projected Month Credit Cost', 'Projected month'),
             field(d, 'Credit Cost Change (7 Days)', 'Change, last 7 days'),
             field(d, 'Top People Share of Credit Cost', 'Top people share of cost'),
             field(s, 'Included Credit Share', 'Covered by licences')]
    return [
        visual(protos['bar'], 'bar', (0, 0, 1280, 4), 1000),
        text_box(protos['title'], 'title', (16, 12, 1084, 46), 2000,
                 ['Credit scenarios', 'Illustrative projections and caps. Check coverage first. Never add session cost to daily cost.']),
        visual(protos['cards'], 'cards', (16, 69, 1084, 72), 3000, {'Data': {'projections': cards}}),
        visual(protos['line'], 'daily', (16, 149, 540, 254), 4000,
               {'Category': {'projections': [field('Date', 'Date', 'Day', 'Column')]},
                'Y': {'projections': [field(d, 'Credit Cost (USD)', 'Credit cost')]},
                'Tooltips': {'projections': [field(d, 'Credit Users', 'People using credits')]}},
               title='DAILY CREDIT COST',
               subtitle="Consumption Insights cost per day. Gaps are days the exports don't cover."),
        visual(protos['columns'], 'services', (564, 149, 536, 254), 5000,
               {'Category': {'projections': [field(SERVICE_TABLE, SERVICE_COLUMN, 'Service', 'Column')]},
                'Y': {'projections': [field(s, 'Session Cost (USD)', 'Cost')]}},
               sort=field(s, 'Session Cost (USD)', 'Cost'), title='SESSION COST BY SERVICE'),
        visual(protos['pivot'], 'caps', (16, 411, 540, 301), 6000,
               {'Rows': {'projections': [field(CAP_TABLE, CAP_COLUMN, 'Monthly cap (USD)', 'Column')]},
                'Values': {'projections': [field(d, 'Cost Above Cap', 'Cost above cap'),
                                           field(d, 'People Above Cap', 'People above cap'),
                                           field(d, 'Cost Above Cap Share', 'Share of cost')]}},
               title='SPENDING CAP WHAT-IF'),
        visual(protos['pivot'], 'agents', (564, 411, 536, 301), 7000,
               {'Rows': {'projections': [field(s, 'AgentName', 'Agent', 'Column')]},
                'Values': {'projections': [field(s, 'Agent Instances', 'Instances'),
                                           field(s, 'Costed Sessions', 'Sessions'),
                                           field(s, 'Costed Session Users', 'People'),
                                           field(s, 'Session Cost (USD)', 'Cost')]}},
               sort=field(s, 'Session Cost (USD)', 'Cost'), title='AGENT COST (SESSION LEVEL)'),
        visual(protos['panel'], 'panel', (1108, 12, 164, 700), 8000),
        text_box(protos['filters'], 'filters', (1116, 20, 148, 20), 9000, ['FILTERS (Editable)']),
        slicer(protos['slicer'], 'top', (1116, 48, 148, 110), 10000, (SHARE_TABLE, SHARE_COLUMN), 'TOP % OF PEOPLE',
               single=True),
        slicer(protos['slicer'], 'service', (1116, 166, 148, 240), 11000, (SERVICE_TABLE, SERVICE_COLUMN), 'SERVICE'),
    ]


PRIMARY = {
    'dhOverview': 'Overview', 'dhAdoption': 'Adoption', 'dhCost': 'Cost & limits', 'dhValue': 'Value',
    'dhFit': 'Model & tool fit', 'dhReadiness': 'Readiness', 'dhGovernance': 'Governance', 'dhExplore': 'Explore data',
}
DETAIL_LABELS = {
    'overview': 'Overview detail', 'adoption': 'Adoption detail', 'readiness': 'Readiness scenarios',
    'estimatedvalue': 'Tasks & value scenarios', 'modelfit': 'Investment scenarios',
}
PRODUCT = (AUDIT_TABLE, PRODUCT_COLUMN, 'Product')
WEEK = (AUDIT_TABLE, 'WeekStart', 'Week starting Sunday')
ORG = (ORG_TABLE, 'Organization', 'Organisation')
SERVICE = (SERVICE_TABLE, SERVICE_COLUMN, 'Service')
AGENT_TYPE = ('Agents 365', 'Agent Type Label', 'Agent type')
DAY = ('Date', 'Date', 'Day')
DRILLS = {
    'dhBreakdown': ('Breakdown', PRODUCT),
    'dhEvidence': ('Agent evidence', AGENT_TYPE),
    'dhHealth': ('Data health', SERVICE),
}
PURPLE, TEAL, INK, MUTED = '#5B5FC7', '#0B6F79', '#20212D', '#505569'
WHITE, CANVAS, LILAC, AMBER = '#FFFFFF', '#F5F5F8', '#EEEFFC', '#85430C'


def number(n, suffix='D'):
    return {'expr': {'Literal': {'Value': f'{n}{suffix}'}}}


def color(hex_code):
    return {'solid': {'color': literal(hex_code)}}


def props(**values):
    return [{'properties': values}]


def styled(show=True, **values):
    return [*props(show=literal_bool(show)), {'properties': values, 'selector': {'id': 'default'}}]


def column(spec):
    return field(*spec, kind='Column')


def metric(name, label, table=AUDIT_TABLE):
    return field(table, 'Dashboard ' + name, label)


PEOPLE = metric('People', 'Active people')
WEEKS_ACTIVE = metric('Weeks', 'Weeks with activity')
COPILOT = metric('Copilot People', 'Microsoft 365 Copilot users')
COWORK = metric('Cowork People', 'Cowork users')
AGENT_PEOPLE = metric('Agent People', 'Agent users')
AGENT_COUNT = metric('Agents', 'Active agents')
ACTIONS = metric('Counted Actions', 'Chat & feature actions')
RECAPS = metric('Recapped Hours', 'Meeting hours recapped')
DAILY_COST = metric('Credit Cost', 'Visible credit cost (USD)', DAILY_TABLE)
COST_DAYS = metric('Cost Days', 'Days with visible cost', DAILY_TABLE)
COST_THROUGH = metric('Cost Through', 'Latest cost date', DAILY_TABLE)
DATE_COUNT = metric('Selected Days', 'Calendar days selected', 'Reporting Date')
SESSIONS = metric('Costed Sessions', 'Costed sessions', SESSION_TABLE)
SESSION_SPEND = metric('Session Cost', 'Session cost (USD)', SESSION_TABLE)
SESSION_CREDITS = metric('Session Credits', 'Session credits', SESSION_TABLE)
SESSION_AGENTS = metric('Session Agents', 'Distinct agent instances', SESSION_TABLE)


class DashboardPage:
    """Native visuals in the existing PBIT's report definition. No copied prototype filters or drill state."""

    def __init__(self, page, schema, key, question, note):
        self.key, self.schema, self.visuals = key, schema, []
        self.page = {**page, 'name': key, 'displayName': PRIMARY.get(key),
                     'objects': {'background': props(color=color(CANVAS), transparency=number(0))}}
        if key in DRILLS:
            label, target = DRILLS[key]
            binding = column(target)['field']
            name = 'Filter' + uuid.uuid5(TAG, key).hex[:24]
            self.page.update(displayName=label, visibility='HiddenInViewMode',
                             filterConfig={'filters': [{'name': name, 'field': binding, 'type': 'Categorical',
                                                        'howCreated': 'Drillthrough'}]},
                             pageBinding={'name': 'Pod_' + key, 'type': 'Drillthrough', 'parameters': [
                                 {'name': 'Param_' + name, 'boundFilter': name, 'fieldExpr': binding}]})
        self.text((24, 80, 704, 96), question, note, heading=True)
        self.slicer((744, 80, 280, 88), ('Reporting Date', 'Date', 'Reporting dates'), 'DataHub reporting window')
        self.slicer((1040, 80, 216, 88), ORG, 'DataHub organization')

    def add(self, kind, box, alt, objects, *, roles=None, sort=None, title=None, surface=WHITE, pad=8, **container):
        x, y, w, h = box
        z = (len(self.visuals) + 1) * 1000
        name = uuid.uuid5(TAG, f'{self.key}/{kind}/{x}/{y}').hex[:20]
        chrome = {
            'general': props(altText=literal(alt)),
            'padding': props(**{side: number(pad) for side in ('top', 'bottom', 'left', 'right')}),
            'background': props(show=literal_bool(bool(surface)), color=color(surface or WHITE), transparency=number(0)),
            'border': props(show=literal_bool(bool(surface)), color=color(surface or WHITE), radius=number(8)),
            'dropShadow': props(show=literal_bool(False)),
            **container,
        }
        if title:
            chrome['title'] = props(show=literal_bool(True), text=literal(title), fontSize=number(14),
                                    fontColor=color(INK), fontFamily=literal('Segoe UI Semibold'), titleWrap=literal_bool(True))
        body = {'visualType': kind, 'objects': objects, 'visualContainerObjects': chrome}
        if roles:
            body['query'] = {'queryState': {role: {'projections': fields} for role, fields in roles.items()}}
            if sort:
                by, direction = sort
                body['query']['sortDefinition'] = {'sort': [{'field': by['field'], 'direction': direction}],
                                                   'isDefaultSort': False}
        v = {'$schema': self.schema, 'name': name, 'visual': body,
             'position': {'x': x, 'y': y, 'z': z, 'width': w, 'height': h, 'tabOrder': z}}
        self.visuals.append(v)
        return v

    def text(self, box, title, note, heading=False, caution=False):
        def run(text, size, ink, bold=False):
            return {'textRuns': [{'value': text, 'textStyle': {
                'fontFamily': 'Segoe UI', 'fontSize': f'{size}pt', 'color': ink, 'fontWeight': 'bold' if bold else 'normal'}}]}
        paragraphs = [run(title, 20 if heading else 14, AMBER if caution else INK, True), run(note, 12, MUTED)]
        self.add('textbox', box, f'{title} {note}', {'general': props(paragraphs=paragraphs)},
                 surface=None if heading else '#FFF2DF' if caution else LILAC, pad=0 if heading else 16)

    def button(self, box, label, target, action='PageNavigation', active=False, nav=False):
        link = {'show': literal_bool(True), 'type': literal(action)}
        if action == 'PageNavigation':
            link['navigationSection'] = literal(target)
        elif action == 'Drillthrough':
            link.update(drillthroughSection=literal(target),
                        disabledTooltip=literal('Select a row first: ' + DRILLS[target][1][2]))
        ink, fill = (WHITE, PURPLE) if active else (INK, WHITE) if nav else ('#383B99', LILAC)
        self.add('actionButton', box, ('Current section: ' if active else '') + label, {
            'shape': props(tileShape=literal('rectangleRounded'), roundEdge=number(8, 'L')),
            'icon': styled(False, placement=literal('left')),
            'text': styled(text=literal(label), bold=literal_bool(active or not nav), underline=literal_bool(active),
                           fontFamily=literal('Segoe UI'), fontSize=number(11), fontColor=color(ink),
                           horizontalAlignment=literal('center'), leftMargin=number(4, 'L'), rightMargin=number(4, 'L')),
            'fill': styled(fillColor=color(fill), transparency=number(0)),
            'outline': props(show=literal_bool(False)),
        }, surface=None, pad=0, visualLink=props(**link))

    def links(self, *links):
        # Actions follow the data in tab order. A page navigator would list all inherited detail pages too.
        for i, (target, label) in enumerate(PRIMARY.items()):
            self.button((24 + i * 155, 24, 147, 48), label, target, active=target == self.key, nav=True)
        if self.key in DRILLS:
            links = (('Back', None, 'Back'), *links)
        width = (1232 - 16 * (len(links) - 1)) / len(links)
        for i, link in enumerate(links):
            self.button((24 + i * (width + 16), 648, width, 48), *link)

    def slicer(self, box, spec, sync=None):
        dates = spec[0] == 'Reporting Date'
        style = {'textSize': number(11), 'fontColor': color(INK), 'fontFamily': literal('Segoe UI')}
        objects = {'data': props(mode=literal('Between' if dates else 'Dropdown')),
                   'header': props(show=literal_bool(True), text=literal(spec[2]), **style),
                   'items': props(**style), 'selection': props(singleSelect=literal_bool(False))}
        if dates:
            objects.update(date=props(**style), slider=props(show=literal_bool(False)))
        v = self.add('slicer', box, f'Filter by {spec[2]}', objects, roles={'Values': [column(spec)]})
        if sync:
            v['visual']['syncGroup'] = {'groupName': sync, 'fieldChanges': True, 'filterChanges': True}

    def cards(self, *metrics):
        # Individual tiles let the financial measure use teal without changing the report-wide theme.
        for i, m in enumerate(metrics):
            ink = TEAL if '(USD)' in m['displayName'] else PURPLE
            self.add('cardVisual', (24 + i * 416, 184, 400, 96),
                     m['displayName'] + ' in selection. Dash means unavailable or withheld.', {
                         'layout': props(rowCount=number(1, 'L'), columnCount=number(1, 'L'), cellPadding=number(0, 'L')),
                         'value': styled(fontSize=number(24), fontColor=color(ink), fontFamily=literal('Segoe UI Semibold'),
                                         showBlankAs=literal('—'), labelDisplayUnits=number(1)),
                         'label': styled(fontSize=number(12), fontColor=color(INK), position=literal('aboveValue')),
                         'outline': props(show=literal_bool(False)), 'accentBar': props(show=literal_bool(False)),
                         'fillCustom': styled(fillColor=color(WHITE), transparency=number(0)),
                     }, roles={'Data': [m]}, pad=4)

    def matrix(self, box, title, rows, *metrics, chronological=False):
        dims = [column(row) for row in rows]
        alt = title + '. ' + ', '.join(s['displayName'] for s in dims + list(metrics)) + '. Small groups withheld.'
        self.add('pivotTable', box, alt, {
            'columnHeaders': props(autoSizeColumnWidth=literal_bool(True), columnAdjustment=literal('growToFit'),
                                   fontSize=number(11), fontColor=color(INK), backColor=color(CANVAS)),
            'rowHeaders': props(fontSize=number(11), fontColor=color(INK), showExpandCollapseButtons=literal_bool(len(rows) > 1)),
            'values': props(fontSize=number(11), fontColorPrimary=color(INK), fontColorSecondary=color(INK)),
            'grid': props(rowPadding=number(4), gridVertical=literal_bool(False)),
            'subTotals': props(rowSubtotals=literal_bool(False), columnSubtotals=literal_bool(False)),
        }, title=title, roles={'Rows': dims, 'Values': list(metrics)}, stylePreset=props(name=literal('None')),
            sort=(dims[0], 'Ascending') if chronological else (metrics[0], 'Descending'))

    def chart(self, box, title, axis, measure, kind='lineChart'):
        category = column(axis)
        ink = TEAL if '(USD)' in measure['displayName'] else PURPLE
        axes = props(showAxisTitle=literal_bool(False), labelColor=color(MUTED), fontSize=number(11))
        objects = {'categoryAxis': axes, 'valueAxis': axes, 'legend': props(show=literal_bool(False)),
                   'dataPoint': props(defaultColor=color(ink))}
        if kind == 'lineChart':
            objects['lineStyles'] = props(strokeColor=color(ink), strokeWidth=number(3), lineChartType=literal('linear'),
                                          areaShow=literal_bool(False), showMarker=literal_bool(True))
        ranked = kind == 'clusteredBarChart'
        self.add(kind, box, f"{title}. {measure['displayName']} by {axis[2]}. Missing or withheld values are not zero.",
                 objects, title=title, roles={'Category': [category], 'Y': [measure]},
                 sort=(measure, 'Descending') if ranked else (category, 'Ascending'))


def dashboard_pages(page, schema):
    def start(key, question, note):
        return DashboardPage(page, schema, key, question, note)

    left, right = (24, 184, 712, 272), (752, 184, 504, 272)
    bottom = (24, 472, 1232, 160)
    upper, lower = (24, 184, 816, 216), (24, 416, 816, 216)
    upper_note, lower_note = (856, 184, 400, 216), (856, 416, 400, 216)
    detail = ('Break down product', 'dhBreakdown', 'Drillthrough')
    coverage = ('Data health', 'dhHealth')
    service_coverage = ('Check selected service', 'dhHealth', 'Drillthrough')
    reset = ('Clear all slicers', None, 'ClearAllSlicers')
    weekly = 'Activity uses whole Sun–Sat weeks. Small groups are hidden.'

    p = start('dhOverview', 'How is AI use changing across products?',
              'Activity uses whole Sun–Sat weeks. Billing uses selected days. A dash means unavailable or withheld.')
    p.cards(COPILOT, SESSIONS, DAILY_COST)
    p.chart((24, 296, 696, 216), 'Weekly Microsoft 365 Copilot users', WEEK, COPILOT)
    p.matrix((736, 296, 520, 216), 'People by product · select a row', [PRODUCT], PEOPLE, WEEKS_ACTIVE)
    p.text((24, 528, 1232, 104), 'Read these figures separately',
           'People can use several products. Code means GitHub Copilot. Sessions span services. '
           'Cost excludes small groups and missing days.')
    p.links(detail, coverage, ('Overview detail', 'overview'), ('Metric guide', 'guide'))
    yield p

    p = start('dhAdoption', 'Where is Copilot use strongest?',
              'Compare distinct users, not adoption rates. An enabled population is not verified. ' + weekly)
    p.matrix(left, 'Microsoft 365 Copilot users by group', [ORG, WEEK], COPILOT)
    p.chart(right, 'People by product · counts overlap', PRODUCT, PEOPLE, 'clusteredBarChart')
    p.matrix(bottom, 'Product activity · expand a product to see groups', [PRODUCT, ORG], PEOPLE, WEEKS_ACTIVE)
    p.links(detail, ('Adoption detail', 'adoption'), ('Feedback', 'feedback'), coverage)
    yield p

    p = start('dhCost', 'Which services account for credit cost?',
              'Daily export only. A day with cost may be partial. Missing or hidden amounts are not zero.')
    p.cards(DAILY_COST, COST_DAYS, DATE_COUNT)
    p.chart((24, 296, 696, 216), 'Daily credit cost · USD', DAY, DAILY_COST, 'clusteredColumnChart')
    p.matrix((736, 296, 520, 216), 'Recorded cost by service', [SERVICE], DAILY_COST, COST_DAYS)
    p.text((24, 528, 1232, 104), 'Check coverage before using a projection',
           'Small groups are excluded by service and day. Session attribution is a separate view of charges, '
           'not additional spend. Caps and projections are scenarios, not invoices.', caution=True)
    p.links(service_coverage, ('Session attribution', 'dhFit'), ('Caps & run rate', PAGE), ('Policies', 'policies'))
    yield p

    p = start('dhValue', 'What evidence supports a value estimate?',
              'Microsoft 365 Copilot only. Activity counts and meeting duration are not labour savings. ' + weekly)
    p.matrix(upper, 'Copilot inputs · expand an activity for weeks',
             [(AUDIT_TABLE, 'Behavior_Enriched_Full', 'Activity'), WEEK], ACTIONS, RECAPS)
    p.text(upper_note, 'What counts',
           'Chat and named feature actions are reconstructed from weekly exports. Meeting hours describe the '
           'meetings recapped, not time saved. Do not add the two columns.')
    p.matrix(lower, 'Inputs by organisation', [ORG], ACTIONS, RECAPS)
    p.text(lower_note, 'Value not calculated',
           'Assisted hours and applicable pay rates are not verified here. Agent and Cowork estimates also need '
           'matched use cases and completion evidence. The detail view uses assumptions.', caution=True)
    p.links(('Value scenarios', 'estimatedvalue'), ('Metric guide', 'guide'), coverage, reset)
    yield p

    p = start('dhFit', 'What do billing and tool use tell us?',
              'Session billing uses selected days. Product use counts people in whole Sun–Sat weeks. Small groups are hidden.')
    p.matrix(upper, 'Session attribution by service', [SERVICE], SESSIONS, SESSION_CREDITS, SESSION_SPEND)
    p.text(upper_note, 'Not a model comparison',
           'Do not add these amounts to daily cost. The billing table lacks a verified model and outcome link. '
           'Price cannot establish quality or fit.')
    p.matrix(lower, 'Tool use · expand a product for weeks', [PRODUCT, WEEK], PEOPLE, WEEKS_ACTIVE)
    p.text(lower_note, 'Independent activity',
           'Code means GitHub Copilot. A product can reach the same people as another. Activity does not identify '
           'the model billed for a task. Scenarios use assumptions.')
    p.links(service_coverage, ('Investment scenarios', 'modelfit'), ('GitHub Copilot', 'appendixghcp'), detail)
    yield p

    p = start('dhReadiness', 'Which groups merit a closer look?',
              'Activity is context, not a licence recommendation or a pilot score. ' + weekly)
    p.matrix(upper, 'Reach by group · populations can overlap', [ORG], COPILOT, COWORK, AGENT_PEOPLE)
    p.text(upper_note, 'Licence evidence needed',
           'Repeated Chat demand needs dated licence status and matched identities. Unknown status does not mean '
           'unlicensed. The comparison does not assign licences.', caution=True)
    p.matrix(lower, 'Weekly activity · expand a week for groups', [WEEK, ORG],
             COPILOT, COWORK, AGENT_PEOPLE, chronological=True)
    p.text(lower_note, 'Pilot evidence needed',
           'Missing Cowork use can reflect gaps or suppression. Verify overlap, eligibility and coverage before '
           'choosing a group. The scenario view is illustrative.', caution=True)
    p.links(('Readiness scenarios', 'readiness'), ('Adoption detail', 'adoption'), coverage, reset)
    yield p

    p = start('dhGovernance', 'Which agent groups need a review?',
              'Agent activity is grouped by export attributes, not verified configuration. ' + weekly)
    p.matrix(left, 'Active agents · select an agent type', [AGENT_TYPE], AGENT_COUNT, AGENT_PEOPLE)
    p.chart(right, 'Agent users by type · groups overlap', AGENT_TYPE, AGENT_PEOPLE, 'clusteredBarChart')
    p.text(bottom, 'Check the evidence before drawing conclusions',
           'These groups describe agents with activity, not the full inventory. Missing attributes do not establish '
           'inactivity or risk. Confirm identity, owner, sharing and sign-in settings against a dated configuration '
           'source before taking action.')
    p.links(('Review agent type', 'dhEvidence', 'Drillthrough'), ('Registry', 'agentregistry'), coverage, reset)
    yield p

    p = start('dhExplore', 'What explains the selected result?',
              'Choose a product, then expand a row to compare groups or weeks. ' + weekly)
    p.slicer((24, 184, 280, 88), PRODUCT)
    p.text((24, 288, 280, 232), 'Activity scope',
           'People are distinct within each row. Product counts overlap. Code means GitHub Copilot. '
           'Billing uses different records, so cost has its own view.')
    p.button((24, 536, 280, 44), 'Clear all slicers', None, 'ClearAllSlicers')
    p.button((24, 588, 280, 44), 'Explore credit cost', 'dhCost')
    p.matrix((320, 184, 936, 232), 'Product → organisation', [PRODUCT, ORG], PEOPLE, WEEKS_ACTIVE)
    p.matrix((320, 432, 936, 200), 'Organisation → week', [ORG, WEEK], PEOPLE, WEEKS_ACTIVE)
    p.links(detail, ('Metric guide', 'guide'), coverage, ('Credit detail', 'credits'), ('Cost detail', 'cost'))
    yield p

    p = start('dhBreakdown', 'Who uses the selected product?',
              'People can appear in more than one week. ' + weekly)
    p.matrix(left, 'Product → organisation', [PRODUCT, ORG], PEOPLE, WEEKS_ACTIVE)
    p.chart(right, 'Weekly active people', WEEK, PEOPLE)
    p.matrix(bottom, 'Group → week', [ORG, WEEK], PEOPLE, WEEKS_ACTIVE)
    p.links(('Agent groups', 'dhGovernance'), coverage, reset)
    yield p

    p = start('dhEvidence', 'What do we know about these agents?',
              'Agent IDs are counted, not displayed. The export does not verify ownership or safety. ' + weekly)
    p.matrix(left, 'Agent type → creation source', [AGENT_TYPE, ('Agents 365', 'Created in', 'Created in')],
             AGENT_COUNT, AGENT_PEOPLE)
    p.matrix(right, 'Publisher category', [('Agents 365', 'Publisher', 'Publisher')], AGENT_COUNT, AGENT_PEOPLE)
    p.text(bottom, 'Configuration and evaluations are separate evidence',
           'An export ID is not a verified match to an inventory record. Confirm the environment, identity and '
           'snapshot date before reviewing access, sharing or findings. No risk or outcome rating is inferred here.')
    p.links(('Registry', 'agentregistry'), coverage, reset)
    yield p

    p = start('dhHealth', 'Which days have reported credit cost?',
              'A visible zero is a recorded value. Missing or withheld amounts are not zero. The latest date is not a refresh time.')
    p.cards(COST_DAYS, DATE_COUNT, COST_THROUGH)
    p.matrix((24, 296, 704, 336), 'Visible cost by day → service', [DAY, SERVICE], DAILY_COST, chronological=True)
    p.matrix((744, 296, 512, 168), 'Separate session coverage', [SERVICE], SESSIONS, SESSION_AGENTS)
    p.text((744, 480, 512, 152), 'Coverage limits',
           'Small service-day groups are excluded within each organisation. A blank may also mean no export. '
           'Verify source loads before treating days as complete.', caution=True)
    p.links(('Credit scenarios', PAGE), ('Metric guide', 'guide'), reset)
    yield p


def report_page(payloads):
    """The export dashboard and linked detail views, leaving inherited visuals and bookmarks intact."""
    def load(name):
        return json.loads(payloads[name].decode('utf-8-sig'))

    def save(document):
        return json.dumps(document, ensure_ascii=False, indent=2).encode('utf-8')
    prefix = f'{PAGES}{PROTO_PAGE}/visuals/'
    protos = {}
    for key, start in PROTOS.items():
        found = [n for n in payloads if n.startswith(prefix + start) and n.endswith('/visual.json')]
        if len(found) != 1:
            raise ValueError(f'the {PROTO_PAGE} page no longer has its {key} visual')
        protos[key] = load(found[0])
    base = load(f'{PAGES}{PROTO_PAGE}/page.json')
    files = {}

    def add_page(page, visuals):
        prefix = f'{PAGES}{page["name"]}/'
        files[prefix + 'page.json'] = save(page)
        for v in visuals:
            path = f'{prefix}visuals/{v["name"]}/visual.json'
            if path in files:
                raise ValueError(f'duplicate visual {path}')
            files[path] = save(v)

    order = load(f'{PAGES}pages.json')
    if set(order['pageOrder']).intersection([PAGE, *PRIMARY, *DRILLS]):
        raise ValueError('the base template already has an export dashboard page')
    for key, label in DETAIL_LABELS.items():
        path = f'{PAGES}{key}/page.json'
        files[path] = save({**load(path), 'displayName': label})
    # This inherited bookmark overlay clips its dropdown at the old height.
    path = f'{PAGES}adoption/visuals/0ec5247b8deb34f99294/visual.json'
    if path in payloads:
        slicer = load(path)
        slicer['position']['height'] = max(48, slicer['position']['height'])
        files[path] = save(slicer)
    for dashboard in dashboard_pages(base, protos['title']['$schema']):
        add_page(dashboard.page, dashboard.visuals)
    add_page({**base, 'name': PAGE, 'displayName': 'Credit scenarios'}, insight_visuals(protos))
    at = order['pageOrder'].index(PROTO_PAGE) + 1
    order['pageOrder'] = [*PRIMARY, *DRILLS, *order['pageOrder'][:at], PAGE, *order['pageOrder'][at:]]
    order['activePageName'] = 'dhOverview'
    files[f'{PAGES}pages.json'] = save(order)
    return files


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
    added = []
    # The insights page reads tables only this template's apply() adds.
    if any(t['name'] == SESSION_TABLE for t in document['model']['tables']):
        for name, data in report_page(payloads).items():
            if name not in payloads:
                added.append(name)
            payloads[name] = data
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
        for name in added:
            info = zipfile.ZipInfo(name, date_time=infos[0].date_time)
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, payloads[name])
    return output.getvalue()


def model_of(pbit):
    _, payloads, _ = read_archive(pbit)
    return json.loads(payloads['DataModelSchema'].decode('utf-16-le').lstrip('\ufeff'))['model']


def report_of(pbit):
    _, payloads, _ = read_archive(pbit)
    return {name: data for name, data in payloads.items() if name.startswith('Report/')}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--check', action='store_true', help='fail when the committed template is stale')
    args = parser.parse_args(argv)
    rebuilt = build(BASE.read_bytes())
    if args.check:
        current = OUT.read_bytes() if OUT.exists() else None
        if current is None or model_of(current) != model_of(rebuilt) or report_of(current) != report_of(rebuilt):
            print(f'stale    {OUT.relative_to(ROOT)}', file=sys.stderr)
            return 1
        print(f'current  {OUT.relative_to(ROOT)}')
        return 0
    OUT.write_bytes(rebuilt)
    print(f'wrote    {OUT.relative_to(ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
