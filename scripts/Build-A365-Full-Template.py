"""Generate the DataHub App A365 Full Power BI template.

Writes `in-progress/a365-core/DataHub A365 Full Template.pbit`: the main DataHub template with its audit-log,
org, licence, Cowork credit, GitHub Copilot and Copilot Studio credit tables read from the A365 Core Lakehouse
instead. The report keeps the main template's pages, names and design; Credit scenarios and Data coverage
add the A365-only figures, and Feedback (no A365 export) is hidden.

    python scripts/Build-A365-Full-Template.py [--check]

A new `A365 Lakehouse Name` parameter names the A365 Core Lakehouse;
`FabricTable` and `GetTable` route the tables in ROUTES there with cross-database SQL on the main
Lakehouse's SQL endpoint, so both Lakehouses must be in the same workspace. GitHub always comes from A365;
Copilot Studio credits come from the optional Copilot Studio ingest when Lakehouse Name has them
(LAKEHOUSE_FIRST). Leave the parameter blank to read everything from `Lakehouse Name`, as the main template
does. The complete-week measures in MEASURES switch to Viva Insights weeks (Sunday to Saturday), and
`value_method` values A365 activity as Microsoft does. `insights` adds A365-only tables (session-level cost,
daily credits) with run-rate, spending-cap and concentration measures on Credit scenarios. Data coverage
reads small-group-protected measures. Both pages are generated only for Full, not the app model.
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
    'A365_Assisted_Hours': 'A365 Assisted Hours',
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
# those stay blank; `Cost` is the export's cost. Its AI adoption phase, an unlabelled maturity category, splits
# the GitHub charts instead, as "Phase n".
GITHUB_ACTIVE = ' OR '.join(f'COALESCE([{c}], 0) <> 0' for c in (
    'Total_GitHub_AI_Credits_used', 'Cost', 'Code_completions_suggested', 'User_initiated_chat_requests',
    'Agent_adoption'))
GITHUB_PHASE = "NULLIF(CAST([AI_adoption_phase] AS varchar(20)), '')"
GITHUB_USAGE = (
    'SELECT [MetricDate] AS [usage_date], [PersonId] AS [username], [Total_GitHub_AI_Credits_used] AS [quantity], '
    f"[Cost] AS [net_amount], 'Phase ' + {GITHUB_PHASE} AS [ai_adoption_phase], "
    f'TRY_CAST({GITHUB_PHASE} AS int) AS [ai_adoption_phase_sort] '
    f'FROM {{t}}.[a365_github_person_day] WHERE {GITHUB_ACTIVE}')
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
# feed's latest days isn't charted as a drop. A feed more than a week behind the others has stopped rather than
# lagged, so it doesn't hold them back. Weeks run Sunday to Saturday, as in Viva Insights.
COMPLETE_WEEK = f'''VAR _Feeds =
    CALCULATETABLE(
        ADDCOLUMNS(
            SUMMARIZE({AUDIT}, {AUDIT}[Is_Agent_Activity], {AUDIT}[Is_Cowork]),
            "@Start", CALCULATE(MIN({AUDIT}[InteractionDate])),
            "@End", CALCULATE(MAX({AUDIT}[InteractionDate]))
        ),
        REMOVEFILTERS()
    )
VAR _Earliest = MINX(_Feeds, [@Start])
VAR _Latest = MAXX(_Feeds, [@End])
VAR _DataStart = INT(MAXX(FILTER(_Feeds, [@Start] <= _Earliest + 7), [@Start]))
VAR _DataEnd = INT(MINX(FILTER(_Feeds, [@End] >= _Latest - 7), [@End]))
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
# Model fit for A365: Light models join the judged tiers, and the matrix leans to "Lighter model may do" (premium
# models on lighter work) over "Try stronger" (only a Light model on Strong fit work).
_TIER = f"{AUDIT}[Session Model Tier]"
_GRADE = f"{AUDIT}[Work Weight Grade]"
FIT_MEASURES = {
    'Model: Judged Sessions': ('{"Frontier (premium cost)", "Workhorse (mid cost)"}',
                               '{"Frontier (premium cost)", "Workhorse (mid cost)", "Light (low cost)"}'),
    'Model: Over-specified Sessions': f'''VAR _Frontier =
    CALCULATE(
        [Model: Sessions],
        KEEPFILTERS({_TIER} = "Frontier (premium cost)"),
        KEEPFILTERS({_GRADE} IN {{"Fair fit", "Worth a look"}})
    )
VAR _Workhorse =
    CALCULATE(
        [Model: Sessions],
        KEEPFILTERS({_TIER} = "Workhorse (mid cost)"),
        KEEPFILTERS({_GRADE} = "Worth a look")
    )
RETURN
    IF(COALESCE([Model: Judged Sessions], 0) > 0, COALESCE(_Frontier, 0) + COALESCE(_Workhorse, 0))''',
    # 0, not blank, wherever sessions are judged, so its share reads 0%.
    'Model: Under-specified Sessions': f'''VAR _n =
    CALCULATE(
        [Model: Sessions],
        KEEPFILTERS({_TIER} = "Light (low cost)"),
        KEEPFILTERS({_GRADE} = "Strong fit")
    )
RETURN
    IF(COALESCE([Model: Judged Sessions], 0) > 0, COALESCE(_n, 0))''',
    'Model: Main Model': ('"@n", [Model: Sessions]', '"@n", [Model: Judged Sessions]'),
    'Model: Coverage Notice': '''VAR _s = [Model: Sessions]
VAR _ls = [Model: Logged Session Share]
VAR _j = COALESCE([Model: Judged Sessions], 0)
RETURN
    SWITCH(
        TRUE(),
        COALESCE(_s, 0) = 0, "No activity in this selection.",
        COALESCE(_ls, 0) = 0, "No session here carries a model name, so model fit cannot be judged.",
        "✓ GOOD MATCH · the model tier suits the work     ↓ LIGHTER MODEL MAY DO · a Frontier model on Fair fit or Worth a look work, or a Workhorse model on Worth a look work     ↑ TRY STRONGER · a Light model on Strong fit work.   VERDICT = the most common of the three (grey = under 5 judged). Agent sessions are graded by Agent 365 minutes per use case; coding sessions by credits per session. Shares and charts count judged sessions only: "
            & FORMAT(_j, "#,0") & " judged, " & FORMAT(_s - _j, "#,0") & " not judged. A prompt to test, not a quality score."
    )''',
}
# Same result as the base measure, but as per-day (and per-surface) distinct user counts the storage engine can
# group by an org attribute. The base form builds a user x day x surface table per group, which ran past a 1 GB
# query memory limit by Function Type (56 groups, about 5,000 users).
_READINESS_FILTERS = f'''KEEPFILTERS({AUDIT}[Is Prompt Row] = TRUE()),
        KEEPFILTERS({AUDIT}[Is_Cowork] = FALSE()),
        KEEPFILTERS(NOT ISBLANK({AUDIT}[InteractionDate])),
        KEEPFILTERS(
            FILTER(
                VALUES({AUDIT}[AppHost_Norm]),
                LEN(TRIM({AUDIT}[AppHost_Norm])) > 0
            )
        )'''
SURFACES_PER_DAY = f'''VAR _UserDaySurfaces =
    CALCULATE(
        SUMX(
            VALUES({AUDIT}[InteractionDate]),
            SUMX(
                VALUES({AUDIT}[AppHost_Norm]),
                CALCULATE(DISTINCTCOUNT({AUDIT}[Audit_UserId]))
            )
        ),
        {_READINESS_FILTERS}
    )
VAR _UserDays =
    CALCULATE(
        SUMX(
            VALUES({AUDIT}[InteractionDate]),
            CALCULATE(DISTINCTCOUNT({AUDIT}[Audit_UserId]))
        ),
        {_READINESS_FILTERS}
    )
RETURN
    DIVIDE(_UserDaySurfaces, _UserDays)'''
# (table, measure) -> new expression, or (old text, new text) pairs (one or a list) to replace within it.
MEASURES = {
    (AUDIT_TABLE, 'Cowork Readiness: Surfaces Per Day'): SURFACES_PER_DAY,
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
    ('Copilot Licensed', 'License Evidence Notice'): [
        ('"No audit activity is loaded,', '"No activity is loaded,'),
        ('against the audit window', 'against the export window'),
        ('Check that the audit log and the licence data', 'Check that the activity exports and the licence data'),
    ],
    **{(AUDIT_TABLE, name): change for name, change in FIT_MEASURES.items()},
}
# (table, measure) -> note appended to the base description, for measures whose A365 basis differs.
MODELLED_NOTE = ('A365 exports: modelled, not observed. The export gives weekly counts per person, spread over '
                 'their active days and grouped into sessions, so this is an estimate.')
FIT_NOTE = ('A365 exports: agent sessions are graded by Agent 365 minutes per use case (240+ Strong fit, 60+ Fair '
            'fit, else Worth a look); coding sessions by Copilot credits per session (50+ Strong fit, 10+ Fair fit, '
            'else Worth a look); sessions without a use case, and coding sessions with no billed credits, are '
            'Unclassified. Cowork rows carry no model, so they are not judged.')
DESCRIPTIONS = {
    **{(AUDIT_TABLE, name): MODELLED_NOTE for name in (
        'Cowork Fit: Surfaces Per Active Day', 'Cowork Readiness: Surfaces Per Day',
        'Observed Sessions per User per Week', 'Observed Unlicensed Sessions per User per Week')},
}
# (table, measure) -> description replacing the base one, where the A365 fit matrix differs from the audit one.
_LIGHTER = ('a Frontier model on Fair fit or Worth a look work, or a Workhorse model on Worth a look work')
FIT_DESCRIPTIONS = {(AUDIT_TABLE, name): text for name, text in {
    'Model: Judged Sessions': 'Sessions where model fit can be judged: a graded session on a Frontier, Workhorse or '
                              'Light model. Every share and chart on Model Fit counts these only, so Good match + '
                              'Lighter model may do + Try stronger = 100%.',
    'Model: Well-matched Sessions': 'GOOD MATCH: Frontier on Strong fit work; Workhorse on Strong or Fair fit; Light '
                                    'on Fair fit or Worth a look. ' + FIT_NOTE,
    'Model: Well-matched Share': 'GOOD MATCH share of judged sessions.',
    'Model: Over-specified Sessions': f'LIGHTER MODEL MAY DO (heuristic, not a verdict): {_LIGHTER}. Worth testing '
                                      'on a lighter model; nothing here measures answer quality. ' + FIT_NOTE,
    'Model: Over-specified Share': 'LIGHTER MODEL MAY DO share of judged sessions.',
    'Model: Under-specified Sessions': 'TRY STRONGER (heuristic, not a failure): a Light model on Strong fit work. '
                                       'Worth testing on a Workhorse or Frontier model. ' + FIT_NOTE,
    'Model: Under-specified Share': 'TRY STRONGER share of judged sessions.',
    'Model: Main Model': '"Main model" on the Model Fit table: the most-used model among the row\'s judged sessions '
                         '(name trimmed at its first bracket) and its share of them.',
    'Model: Coverage Notice': 'The "how to read" box on Model Fit: the three outcomes, the Verdict rule, how A365 '
                              'sessions are graded and the judged and not-judged session counts.',
}.items()}
# (table, calculated column) -> (old text, new text). The A365 GitHub export has no model, so a blank model
# is "Not available" rather than a guessed tier.
COLUMNS = {
    ('GitHub Usage', 'Model Tier'): ('TRUE(),', 'TRUE(),\n        m = "", "Not available",'),
}


T = AUDIT
# The A365 value method (valuelens_core.a365). Copilot activity is timed per behaviour from the researched time
# bands; meeting recaps carry the meeting hours they recapped. Agent sessions and Cowork tasks carry Agent 365's
# own hours per row (A365 Assisted Hours: completion x minutes per use case x AI contribution), scaled by
# [Adj Agents]. A365 Cowork rows are valued there; audit-log Cowork rows keep the task-category basis, so
# audit-log data values as before. Mirrored in `app/src/queries/assumptions/hours-measures.ts`.
RECAP_HOURS = 'Meeting Recap Hours'
A365_HOURS = 'A365 Assisted Hours'
A365_MEASURE = 'Agent 365 Assisted Hours'
COWORK_TASK = a365.COWORK_TASK
EXPERT_HOURS = f'''CALCULATE(
    [Human Equivalent Hours (Behaviour Basis)],
    KEEPFILTERS({T}[Agent Filter (Normalized)] <> "Cowork" || {T}[Behavior_Enriched_Full] = "{COWORK_TASK}")
) + CALCULATE(
    [Cowork Hours (Task Category Basis)],
    KEEPFILTERS({T}[Behavior_Enriched_Full] <> "{COWORK_TASK}")
) + [{RECAP_HOURS}] + [{A365_MEASURE}]'''
A365_HOURS_DAX = f'SUM({T}[{A365_HOURS}]) * [Adj Agents]'
ROOT_MEASURE = 'Human Equivalent Hours (Behaviour Basis)'
# (name, data type, M type, summarize by, description)
VALUE_COLUMNS = [
    ('Meeting Hours Recapped', 'double', 'type number', 'sum',
     'Meeting hours Copilot recapped or summarised, on meeting recap and summary rows. Valued 1:1, as '
     'Copilot assisted hours count them.'),
    (A365_HOURS, 'double', 'type number', 'sum',
     "Agent 365's AI assisted hours for an agent session or Cowork task: completion rate x human minutes per use "
     'case x AI contribution. Blank until scripts/Pull-A365-UseCase-Value.py has run.'),
]
PROCESSED_ANCHOR = '{"Message_Key", Int64.Type}'

GITHUB_TABLE, PHASE_COLUMN, PHASE_SORT = 'GitHub Usage', 'AI Adoption Phase', 'AI Adoption Phase Sort'
PHASE_TYPES = f'{{"{PHASE_COLUMN}", type text}}, {{"{PHASE_SORT}", Int64.Type}}'
# (old, new) within the GitHub Usage query: read, rename, type and ensure the phase columns.
GITHUB_QUERY = [
    ('"cost_center_name", "organization"}', '"cost_center_name", "organization", "ai_adoption_phase", "ai_adoption_phase_sort"}'),
    ('{"organization", "Organization"}}',
     f'{{"organization", "Organization"}}, {{"ai_adoption_phase", "{PHASE_COLUMN}"}}, {{"ai_adoption_phase_sort", "{PHASE_SORT}"}}}}'),
    ('#"Organization" = text]', f'#"Organization" = text, #"{PHASE_COLUMN}" = text, #"{PHASE_SORT}" = number]'),
    ('{{"Usage_Date", type datetime}})', f'{{{{"Usage_Date", type datetime}}, {PHASE_TYPES}}})'),
    ('{"Cost_Centre", type text}}, each not', f'{{"Cost_Centre", type text}}, {PHASE_TYPES}}}, each not'),
]
PHASED = (',\n    // A365 rows without a phase, and GitHub billing rows, have none to show.\n'
          f'    Phased = Table.TransformColumns(EnsureColumns, {{{{"{PHASE_COLUMN}", each if _ = null then '
          f'"Not available" else _, type text}}, {{"{PHASE_SORT}", each if _ = null then 99 else _, Int64.Type}}}})\n'
          'in\n    Phased')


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
    """Values A365 activity as Microsoft does: adds the meeting-hours and Agent 365 hours columns (and
    `columns`), the A365 behaviours and their times, and the measures that apply them."""
    tables = {t['name']: t for t in model['tables']}
    table = tables[AUDIT_TABLE]
    add_columns(table, [*VALUE_COLUMNS, *columns])
    measures = {m['name']: m for m in table['measures']}
    expert = measures['Expert Equivalent Hours']
    expert['expression'] = lines(EXPERT_HOURS)
    if ROOT_MEASURE not in measures:
        raise ValueError(f'the model has no [{ROOT_MEASURE}]')
    table['measures'].append({
        'name': RECAP_HOURS, 'expression': f'SUM({T}[Meeting Hours Recapped])', 'formatString': '#,##0.0',
        'displayFolder': expert.get('displayFolder'),
        'description': 'Meeting hours Copilot recapped or summarised, counted 1:1 as Copilot assisted hours do.',
        'lineageTag': tag(AUDIT_TABLE, RECAP_HOURS)})
    table['measures'].append({
        'name': A365_MEASURE, 'expression': A365_HOURS_DAX, 'formatString': '#,##0.0',
        'displayFolder': expert.get('displayFolder'),
        'description': "Agent 365's AI assisted hours for agent sessions and Cowork tasks (completion rate x human "
                       'minutes per use case x AI contribution), scaled by the Agents adjustment.',
        'lineageTag': tag(AUDIT_TABLE, A365_MEASURE)})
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
    github_phase(model)
    value_method(model)
    insights(model)
    shared_group_by(model)
    experience_dim(model)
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


def github_phase(model):
    """Adds the A365 GitHub export's AI adoption phase to GitHub Usage, in phase order."""
    table = next(t for t in model['tables'] if t['name'] == GITHUB_TABLE)
    (partition,) = table['partitions']
    text = text_of(partition['source']['expression'])
    for old, new in GITHUB_QUERY:
        if text.count(old) != 1:
            raise ValueError(f'the {GITHUB_TABLE!r} query no longer contains {old!r}')
        text = text.replace(old, new)
    end = re.compile(r'\nin\n\s*EnsureColumns\s*$')
    if not end.search(text):
        raise ValueError(f'the {GITHUB_TABLE!r} query no longer ends with EnsureColumns')
    partition['source']['expression'] = lines(end.sub(lambda _: PHASED, text))
    names = {c['name'] for c in table['columns']}
    if PHASE_COLUMN in names or PHASE_SORT in names:
        raise ValueError(f'the model already has {PHASE_COLUMN!r}')
    table['columns'] += [
        {'name': PHASE_COLUMN, 'dataType': 'string', 'sourceColumn': PHASE_COLUMN, 'sortByColumn': PHASE_SORT,
         'description': "The person's GitHub Copilot AI adoption phase that day, from the A365 GitHub export. A "
                        'maturity category, not a score. "Not available" when the export assigns none.',
         'lineageTag': tag(GITHUB_TABLE, PHASE_COLUMN), 'summarizeBy': 'none',
         'annotations': [{'name': 'SummarizationSetBy', 'value': 'Automatic'}]},
        {'name': PHASE_SORT, 'dataType': 'int64', 'isHidden': True, 'sourceColumn': PHASE_SORT, 'formatString': '0',
         'description': 'Sorts AI Adoption Phase in phase order.', 'lineageTag': tag(GITHUB_TABLE, PHASE_SORT),
         'summarizeBy': 'none', 'annotations': [{'name': 'SummarizationSetBy', 'value': 'Automatic'}]},
    ]


def patch_measures(model):
    """Viva-week versions of the template's complete-week measures, plus A365 notes on modelled or graded ones."""
    found = {(t['name'], m['name']): m for t in model['tables'] for m in t.get('measures', [])}
    for key, change in MEASURES.items():
        if key not in found:
            raise ValueError(f'the base template has no measure {key[1]!r} in {key[0]!r}')
        measure = found[key]
        text = text_of(measure['expression'])
        if isinstance(change, (tuple, list)):
            for old, new in [change] if isinstance(change, tuple) else change:
                if old not in text:
                    raise ValueError(f'measure {key[1]!r} no longer contains {old!r}')
                text = text.replace(old, new)
        else:
            text = change
        measure['expression'] = lines(text) if '\n' in text else text
    for key, text in FIT_DESCRIPTIONS.items():
        if key not in found:
            raise ValueError(f'the base template has no measure {key[1]!r} in {key[0]!r}')
        found[key]['description'] = text
    for key, note in DESCRIPTIONS.items():
        if key not in found:
            raise ValueError(f'the base template has no measure {key[1]!r} in {key[0]!r}')
        measure = found[key]
        current = measure.get('description') or ''
        if isinstance(current, list):
            measure['description'] = current + [note]
        else:
            measure['description'] = f'{current} {note}'.strip()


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
    """Data coverage metrics, Full only: (home table, name, format, DAX, definition). No new import or link."""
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
            # Additive inputs stay safe when broken down by activity and week.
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
    # Product splits used by the Overview report on the export dashboard model.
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

    # Keep the same safe, additive grain in cards, pivots and exports. A suppressed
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
    """The A365-only tables, links and measures Credit scenarios and Data coverage read."""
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


# One grouping list on every page. The activity pages group by 'Org Attribute Source', the consumption pages
# by 'Group By'. Group By now takes its org rows from Org Attribute Source, and Org Attribute Source lists the
# Usage Intensity cohorts, so one synced slicer offers the same choices everywhere. Org Attribute Source stays
# a Power Query table: installed models already load it that way, and a partition can't change type in place.
ORG_SOURCE = 'Org Attribute Source'
GROUP_TABLE = 'Group By'
GROUP_SYNC = 'DataHub group by'
GROUP_DEFAULT = 'Organization'
COHORTS = ('Usage Intensity (Cowork)', 'Usage Intensity (Studio)', 'Usage Intensity (GitHub)')
COHORT_VALUE = 'All users (not split here)'
ORG_SOURCE_OLD = 'Lean_DropUnused = Table.RemoveColumns(Rows, {"ValueType"}, MissingField.Ignore),'
ORG_SOURCE_NEW = f'''// The consumption pages' Usage Intensity cohorts, so the synced Group By list works here too. Activity
    // isn't split by them: each holds everyone in one group.
    UsageCohorts =
        let Everyone = Table.SelectRows(Rows, each [Attribute] = "All users")
        in Table.Combine(List.Transform({m_list(COHORTS)}, (cohort) =>
            Table.TransformColumns(Everyone, {{{{"Attribute", each cohort, type text}}, {{"Value", each {m_text(COHORT_VALUE)}, type text}}}}))),
    Lean_DropUnused = Table.RemoveColumns(Table.Combine({{Rows, UsageCohorts}}), {{"ValueType"}}, MissingField.Ignore),'''
GROUP_ORG_OLD = "VAR OrgRows =\n    SELECTCOLUMNS(\n        'Consumption Org Attribute Source',"
GROUP_ORG_NEW = "VAR ConsumptionOrgRows =\n    SELECTCOLUMNS(\n        'Consumption Org Attribute Source',"
GROUP_ORG_ANCHOR = '// Cowork already holds one row per person'
GROUP_ORG_ROWS = f'''// The activity pages' org rows, so both pages list the same attributes and values. The consumption
// org query is the fallback only when the org data has no attributes.
VAR BaseOrgRows =
    SELECTCOLUMNS(
        FILTER(
            '{ORG_SOURCE}',
            '{ORG_SOURCE}'[Attribute] <> "All users"
                && NOT ( '{ORG_SOURCE}'[Attribute] IN {{ {", ".join(f'"{c}"' for c in COHORTS)} }} )
                && NOT ISBLANK( '{ORG_SOURCE}'[PersonId_Normalized] )
        ),
        "Attribute", '{ORG_SOURCE}'[Attribute],
        "Group", '{ORG_SOURCE}'[Value],
        "UserPrincipalName", '{ORG_SOURCE}'[PersonId_Normalized]
    )
VAR UseConsumptionOrg = ISEMPTY( BaseOrgRows )
VAR OrgRows =
    UNION( BaseOrgRows, FILTER( ConsumptionOrgRows, UseConsumptionOrg ) )
'''
GROUP_ORG_RETURN = re.compile(r"FILTER\(\s*OrgRows,\s*NOT ISEMPTY\(\s*'Consumption Org Attribute Source'\s*\)\s*\)")


def shared_group_by(model):
    """Points Group By's org rows at Org Attribute Source and adds the Usage Intensity cohorts to it."""
    tables = {t['name']: t for t in model['tables']}
    source, group = tables.get(ORG_SOURCE), tables.get(GROUP_TABLE)
    if source is None or group is None:
        raise ValueError(f'the base template has no {ORG_SOURCE!r} or {GROUP_TABLE!r} table')
    (partition,) = source['partitions']
    if partition['source'].get('type') != 'm':
        raise ValueError(f'the base template no longer loads {ORG_SOURCE!r} with Power Query')
    text = text_of(partition['source']['expression'])
    if text.count(ORG_SOURCE_OLD) != 1:
        raise ValueError(f'the {ORG_SOURCE!r} query no longer drops its unused columns as expected')
    partition['source']['expression'] = lines(text.replace(ORG_SOURCE_OLD, ORG_SOURCE_NEW))
    holder = group['partitions'][0]['source']
    text = text_of(holder['expression'])
    if text.count(GROUP_ORG_OLD) != 1 or text.count(GROUP_ORG_ANCHOR) != 1 or len(GROUP_ORG_RETURN.findall(text)) != 1:
        raise ValueError(f'the {GROUP_TABLE!r} table no longer reads its org rows as expected')
    text = text.replace(GROUP_ORG_OLD, GROUP_ORG_NEW).replace(GROUP_ORG_ANCHOR, GROUP_ORG_ROWS + GROUP_ORG_ANCHOR)
    holder['expression'] = lines(GROUP_ORG_RETURN.sub('OrgRows', text))


def group_slicer(v):
    """Puts a Group By slicer in the one sync group, on the same default. Returns False for other visuals."""
    body = v.get('visual', {})
    refs = [p.get('queryRef') for r in body.get('query', {}).get('queryState', {}).values()
            for p in r.get('projections', [])]
    if body.get('visualType') != 'slicer' or refs not in ([f'{ORG_SOURCE}.Attribute'], [f'{GROUP_TABLE}.Attribute']):
        return False
    # The two slicers read different tables, so they share selections, not fields.
    v.pop('syncGroup', None)
    body['syncGroup'] = {'groupName': GROUP_SYNC, 'fieldChanges': False, 'filterChanges': True}
    saved = [g['properties']['filter']['filter'] for g in body.get('objects', {}).get('general', [])
             if 'filter' in g.get('properties', {})]
    if len(saved) != 1:
        raise ValueError(f"the Group By slicer {v.get('name')} no longer saves one default")
    (where,) = saved[0]['Where']
    (values,) = where['Condition']['In']['Values']
    values[0] = {'Literal': {'Value': f"'{GROUP_DEFAULT}'"}}
    return True


# One Experience list on every page, in the app's labels, order and colours: (audit value, label, colour).
EXPERIENCE_TABLE = 'Experience'
EXPERIENCES = (('Copilot', 'Copilot Chat', '#0F6CBD'), ('Agents', 'Agents', '#C4501A'),
               ('Cowork', 'Cowork', '#B4009E'), ('Code', 'Code', '#4C7A12'), ('Autopilot', 'Autopilots', '#8A6100'))
EXPERIENCE = (EXPERIENCE_TABLE, EXPERIENCE_TABLE)
EXPERIENCE_SYNC = {'groupName': 'DataHub experience', 'fieldChanges': True, 'filterChanges': True}
EXPERIENCE_FIELD = {'Column': {'Expression': {'SourceRef': {'Entity': AUDIT_TABLE}}, 'Property': PRODUCT_COLUMN}}
EXPERIENCE_REF = f"'{AUDIT_TABLE}'[{PRODUCT_COLUMN}]"
EXPERIENCE_READS = re.compile(r'(?<![A-Z])(?:ISFILTERED|FILTERS|HASONEFILTER|HASONEVALUE|SELECTEDVALUE|ISINSCOPE|'
                              r'ALLSELECTED|ISCROSSFILTERED)\s*\(\s*' + re.escape(EXPERIENCE_REF) + r'\s*[,)]')
_LABELS = [label for _, label, _ in EXPERIENCES]
EXPERIENCE_LIST = ', '.join(_LABELS[:-1])
EXPERIENCE_ALT = {
    'slicer': f'Experience slicer: {EXPERIENCE_LIST} or {_LABELS[-1]}',
    'barChart': f'Sessions by AI model, split by experience: {EXPERIENCE_LIST} and {_LABELS[-1]}.',
    'lineChart': f'Weekly active users by experience: {EXPERIENCE_LIST} and {_LABELS[-1]}.',
}
EXPERIENCE_VISUALS = 8
# The measures that read the experience selection itself. A slicer on the Experience table doesn't filter the
# audit column directly, so they read Experience first. The dim isn't cross-filtered, so groups with no rows for
# the chosen experience still count as that experience's view.
_SELECTED = (f"UNION( SELECTCOLUMNS( FILTER( VALUES( '{EXPERIENCE_TABLE}'[Key] ), ISFILTERED( '{EXPERIENCE_TABLE}' ) ), "
             f"\"SelectedExperience\", '{EXPERIENCE_TABLE}'[Key] ), SELECTCOLUMNS( FILTER( FILTERS( {EXPERIENCE_REF} ), "
             f"NOT ISFILTERED( '{EXPERIENCE_TABLE}' ) ), \"SelectedExperience\", {EXPERIENCE_REF} ) )")
EXPERIENCE_MEASURES = {
    'Inactive Users (Filter-Aware)': [],
    'Cowork Scope Notice': [],
    'Inactive Users, Last Month': [
        (f'MAXX(_ActSel, {EXPERIENCE_REF})', 'MAXX(_ActSel, [SelectedExperience])'),
        ('VAR Measured = NOT (Activity IN {"Agents", "Cowork"}) && Licence <> "Unlicensed"',
         '// Only Copilot Chat has a seat list, so Agents, Cowork, Code and Autopilots report nothing.\n'
         'VAR Measured = Activity IN {"", "Copilot"} && Licence <> "Unlicensed"')],
}


def experience_column(name, kind, **extra):
    return {'type': 'calculatedTableColumn', 'name': name, 'dataType': kind, 'isNameInferred': True,
            'isDataTypeInferred': True, 'sourceColumn': f'[{name}]', 'lineageTag': tag(EXPERIENCE_TABLE, name),
            'summarizeBy': 'none', **extra}


def experience_dim(model):
    """The Experience table on the audit table's experience column, and the measures that read the selection."""
    tables = {t['name']: t for t in model['tables']}
    if EXPERIENCE_TABLE in tables:
        raise ValueError(f'the base template already has an {EXPERIENCE_TABLE!r} table')
    if not any(c['name'] == PRODUCT_COLUMN for c in tables[AUDIT_TABLE]['columns']):
        raise ValueError(f'the audit table has no {PRODUCT_COLUMN!r} column')
    rows = ', '.join(f'{{ "{key}", "{label}", {i} }}' for i, (key, label, _) in enumerate(EXPERIENCES, 1))
    model['tables'].append({
        'name': EXPERIENCE_TABLE, 'lineageTag': tag(EXPERIENCE_TABLE, ''),
        'description': f"The DataHub App experiences in the app's labels and order. Filters the audit table on "
                       f'{PRODUCT_COLUMN}. A value the export adds later shows as blank until it is listed here.',
        'columns': [
            experience_column('Key', 'string', isHidden=True, description=f'The audit table\'s {PRODUCT_COLUMN} value.'),
            experience_column('Experience', 'string', sortByColumn='Sort',
                              description='Copilot Chat, Agents, Cowork, Code or Autopilots.'),
            experience_column('Sort', 'int64', isHidden=True, formatString='0', description='Sorts Experience.')],
        'partitions': [{'name': EXPERIENCE_TABLE, 'mode': 'import', 'source': {
            'type': 'calculated',
            'expression': f'DATATABLE( "Key", STRING, "Experience", STRING, "Sort", INTEGER, {{ {rows} }} )'}}]})
    model['relationships'].append({
        'name': tag(f'{AUDIT_TABLE}.{PRODUCT_COLUMN}', f'{EXPERIENCE_TABLE}.Key'), 'fromTable': AUDIT_TABLE,
        'fromColumn': PRODUCT_COLUMN, 'toTable': EXPERIENCE_TABLE, 'toColumn': 'Key'})
    measures = {m['name']: m for t in model['tables'] for m in t.get('measures', [])}
    readers = {name for name, m in measures.items() if EXPERIENCE_READS.search(text_of(m['expression']))}
    if readers != set(EXPERIENCE_MEASURES):
        raise ValueError(f'measures reading the experience selection changed: {sorted(readers ^ set(EXPERIENCE_MEASURES))}')
    filtered = re.compile(r'ISFILTERED\s*\(\s*' + re.escape(EXPERIENCE_REF) + r'\s*\)')
    selected = re.compile(r'(?<![A-Z])FILTERS\s*\(\s*' + re.escape(EXPERIENCE_REF) + r'\s*\)')
    for name, changes in EXPERIENCE_MEASURES.items():
        measure = measures[name]
        text, isfiltered = filtered.subn(f"(ISFILTERED( '{EXPERIENCE_TABLE}' ) || ISFILTERED( {EXPERIENCE_REF} ))",
                                         text_of(measure['expression']))
        text, filters = selected.subn(lambda _: _SELECTED, text)
        if (isfiltered, filters) != (1, 1):
            raise ValueError(f'{name!r} no longer reads the experience selection once')
        for old, new in changes:
            if text.count(old) != 1:
                raise ValueError(f'{name!r} no longer contains {old!r}')
            text = text.replace(old, new)
        measure['expression'] = lines(text) if isinstance(measure['expression'], list) else text


def experience_colours():
    return [{'properties': {'fill': {'solid': {'color': literal(colour)}}},
             'selector': {'data': [{'scopeId': {'Comparison': {
                 'ComparisonKind': 0,
                 'Left': {'Column': {'Expression': {'SourceRef': {'Entity': EXPERIENCE_TABLE}}, 'Property': EXPERIENCE[1]}},
                 'Right': {'Literal': {'Value': f"'{label}'"}}}}}]}}
            for _, label, colour in EXPERIENCES]


def experience_visual(v):
    """Points an inherited visual at the Experience table. Returns False when it doesn't use the experience column."""
    if PRODUCT_COLUMN not in json.dumps(v):
        return False
    body = v['visual']
    kind = body.get('visualType')
    if kind not in EXPERIENCE_ALT:
        raise ValueError(f"no Experience rebind for the {kind} visual {v.get('name')}")
    bound = field(*EXPERIENCE, '', 'Column')
    for role in body['query']['queryState'].values():
        for p in role['projections']:
            if p['field'] == EXPERIENCE_FIELD:
                p.update({k: bound[k] for k in ('field', 'queryRef', 'nativeQueryRef')})
    objects = body.get('objects', {})
    if 'dataPoint' in objects:
        objects['dataPoint'] = experience_colours() + [e for e in objects['dataPoint'] if PRODUCT_COLUMN not in json.dumps(e)]
    if kind == 'slicer':
        v.pop('syncGroup', None)
        body['syncGroup'] = dict(EXPERIENCE_SYNC)
    set_alt(v, EXPERIENCE_ALT[kind])
    if PRODUCT_COLUMN in json.dumps(v):
        raise ValueError(f"visual {v.get('name')} still reads {PRODUCT_COLUMN!r}")
    return True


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


def visual(prototype, key, box, z, state=None, sort=None, title=None, subtitle=None, widths=None):
    """A copy of a prototype visual on new fields. Formatting tied to the prototype's fields is dropped.

    widths sets table column widths in projection order, so the columns fit without sideways scrolling.
    """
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
    if widths:
        refs = [p['queryRef'] for role in state.values() for p in role['projections']]
        if len(refs) != len(widths):
            raise ValueError(f'{key}: {len(widths)} widths for {len(refs)} columns')
        objects['columnWidth'] = [{'properties': {'value': {'expr': {'Literal': {'Value': f'{w}D'}}}},
                                   'selector': {'metadata': ref}} for ref, w in zip(refs, widths)]
        objects['columnHeaders'][0]['properties']['wordWrap'] = literal_bool(True)
    container = body.setdefault('visualContainerObjects', {})
    if title is not None:
        container['title'] = [{'properties': {
            **container.get('title', [{}])[0].get('properties', {}), 'show': literal_bool(True), 'text': literal(title)}}]
    if subtitle:
        props = container.get('subTitle', [{}])[0].get('properties', {})
        container['subTitle'] = [{'properties': {**props, 'show': literal_bool(True), 'text': literal(subtitle)}}]
    elif title is not None or 'subTitle' in container:
        # The theme shows an auto subtitle on charts unless it is turned off.
        container['subTitle'] = [{'properties': {'show': literal_bool(False)}}]
    # Alt text describes this visual, not the prototype it was copied from.
    labels = [p['displayName'] for role in (state or {}).values() for p in role['projections']]
    alt = '. '.join(t for t in (title and title.capitalize(), subtitle) if t) or ', '.join(labels)
    general = container.setdefault('general', [{'properties': {}}])[0]['properties']
    if alt:
        general['altText'] = literal(alt)
    else:
        general.pop('altText', None)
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
               sort=field(s, 'Session Cost (USD)', 'Cost'), title='SESSION COST BY SERVICE',
               subtitle="Session-level cost. Don't add it to daily cost."),
        visual(protos['pivot'], 'caps', (16, 411, 540, 301), 6000,
               {'Rows': {'projections': [field(CAP_TABLE, CAP_COLUMN, 'Monthly cap (USD)', 'Column')]},
                'Values': {'projections': [field(d, 'Cost Above Cap', 'Cost above cap'),
                                           field(d, 'People Above Cap', 'People above cap'),
                                           field(d, 'Cost Above Cap Share', 'Share of cost')]}},
               title='SPENDING CAP WHAT-IF', widths=(120, 110, 110, 100)),
        visual(protos['pivot'], 'agents', (564, 411, 536, 301), 7000,
               {'Rows': {'projections': [field(s, 'AgentName', 'Agent', 'Column')]},
                'Values': {'projections': [field(s, 'Agent Instances', 'Instances'),
                                           field(s, 'Costed Sessions', 'Sessions'),
                                           field(s, 'Costed Session Users', 'People'),
                                           field(s, 'Session Cost (USD)', 'Cost')]}},
               sort=field(s, 'Session Cost (USD)', 'Cost'), title='AGENT COST (SESSION LEVEL)',
               widths=(180, 70, 75, 60, 85)),
        visual(protos['panel'], 'panel', (1108, 12, 164, 700), 8000),
        text_box(protos['filters'], 'filters', (1116, 20, 148, 20), 9000, ['FILTERS (Editable)']),
        slicer(protos['slicer'], 'top', (1116, 48, 148, 110), 10000, (SHARE_TABLE, SHARE_COLUMN), 'TOP % OF PEOPLE',
               single=True),
        slicer(protos['slicer'], 'service', (1116, 166, 148, 240), 11000, (SERVICE_TABLE, SERVICE_COLUMN), 'SERVICE'),
    ]


# The A365-only coverage page, in the same design. Feedback has no A365 export, so it is hidden.
COVERAGE, COVERAGE_BEFORE, FEEDBACK = 'a365coverage', 'guide', 'feedback'
NOTE_PROTO = ('guide', '15f0ef520c')
ORG = (ORG_TABLE, 'Organization')
SERVICE = (SERVICE_TABLE, SERVICE_COLUMN)


def props(**values):
    return [{'properties': values}]


def metric(name, label, table=AUDIT_TABLE):
    return field(table, 'Dashboard ' + name, label)


PEOPLE = metric('People', 'Active people')
WEEKS_ACTIVE = metric('Weeks', 'Weeks with activity')
DAILY_COST = metric('Credit Cost', 'Visible credit cost', DAILY_TABLE)
COST_DAYS = metric('Cost Days', 'Days with visible cost', DAILY_TABLE)
COST_THROUGH = metric('Cost Through', 'Latest cost date', DAILY_TABLE)
DATE_COUNT = metric('Selected Days', 'Calendar days selected', 'Reporting Date')
SESSIONS = metric('Costed Sessions', 'Costed sessions', SESSION_TABLE)
SESSION_AGENTS = metric('Session Agents', 'Agent instances', SESSION_TABLE)


def coverage_visuals(protos):
    """Which days, services, experiences and groups the exports cover, on protected aggregates only."""
    experiences = visual(protos['columns'], 'coverage/products', (564, 149, 536, 254), 5000,
                         {'Category': {'projections': [field(*EXPERIENCE, 'Experience', 'Column')]},
                          'Y': {'projections': [PEOPLE]}},
                         sort=PEOPLE, title='ACTIVE PEOPLE BY EXPERIENCE',
                         subtitle='People can use several experiences.')
    experiences['visual'].setdefault('objects', {})['dataPoint'] = experience_colours()
    experience_slicer = slicer(protos['slicer'], 'coverage/product', (1116, 236, 148, 150), 11000, EXPERIENCE,
                               'EXPERIENCE', single=True)
    experience_slicer['visual']['syncGroup'] = dict(EXPERIENCE_SYNC)
    set_alt(experience_slicer, EXPERIENCE_ALT['slicer'])
    return [
        visual(protos['bar'], 'coverage/bar', (0, 0, 1280, 4), 1000),
        text_box(protos['title'], 'coverage/title', (16, 12, 1084, 46), 2000,
                 ['Data coverage', 'What do the A365 exports cover? Missing or withheld amounts are not zero.']),
        visual(protos['cards'], 'coverage/cards', (16, 69, 1084, 72), 3000,
               {'Data': {'projections': [COST_DAYS, DATE_COUNT, COST_THROUGH, SESSIONS, SESSION_AGENTS, PEOPLE]}}),
        visual(protos['line'], 'coverage/daily', (16, 149, 540, 254), 4000,
               {'Category': {'projections': [field('Date', 'Date', 'Day', 'Column')]},
                'Y': {'projections': [DAILY_COST]}},
               title='VISIBLE CREDIT COST BY DAY', subtitle='A gap is a missing export or a withheld amount.'),
        experiences,
        visual(protos['pivot'], 'coverage/services', (16, 411, 540, 301), 6000,
               {'Rows': {'projections': [field(*SERVICE, 'Service', 'Column')]},
                'Values': {'projections': [COST_DAYS, COST_THROUGH, DAILY_COST, SESSIONS]}},
               sort=DAILY_COST, title='COVERAGE BY SERVICE', widths=(170, 70, 80, 85, 75)),
        visual(protos['pivot'], 'coverage/groups', (564, 411, 536, 301), 7000,
               {'Rows': {'projections': [field(*ORG, 'Organisation', 'Column')]},
                'Values': {'projections': [PEOPLE, WEEKS_ACTIVE]}},
               sort=PEOPLE, title='VISIBLE ACTIVITY BY ORGANISATION',
               subtitle='Blank means below the minimum group size.', widths=(220, 120, 120)),
        visual(protos['panel'], 'coverage/panel', (1108, 12, 164, 700), 8000),
        text_box(protos['filters'], 'coverage/filters', (1116, 20, 148, 20), 9000, ['FILTERS (Editable)']),
        slicer(protos['slicer'], 'coverage/service', (1116, 48, 148, 180), 10000, SERVICE, 'SERVICE'),
        experience_slicer,
        text_box(protos['note'], 'coverage/note', (1116, 400, 148, 304), 12000, [
            'Read with care', 'Groups below the minimum size are withheld.',
            'Activity uses whole Sun–Sat weeks.', 'The latest date is not a refresh time.']),
    ]


# The A365 GitHub export has no model or cost centre, so the GitHub appendix charts split by adoption phase.
# Visual -> (title, alt text, Y, tooltip).
GITHUB_PAGE = 'appendixghcp'
GITHUB_DEAD = {'Model', 'Model Tier', 'Cost_Centre'}
GITHUB_CHARTS = {
    '1266c2a22d63a92280b4': (
        'GitHub Copilot credits by AI adoption phase',
        'GitHub Copilot credits by AI adoption phase, with pay-as-you-go cost in the tooltip.',
        ('GHCP Credits Used', 'Credits used'), ('GHCP Overage Cost', 'Pay-as-you-go cost')),
    'ab2ef85a9d0733b53b74': (
        'Active GitHub Copilot developers by AI adoption phase',
        'Active GitHub Copilot developers by AI adoption phase, with credits per developer in the tooltip. People '
        'can move between phases, so phases can add up to more than the total.',
        ('GHCP Active Developers', 'Active developers'), ('GHCP Credits per Developer', 'Credits per developer')),
}


def github_chart(v, title, alt, y, tooltip):
    phase = field(GITHUB_TABLE, PHASE_COLUMN, 'Adoption phase', 'Column')
    body = v['visual']
    body['query'] = {
        'queryState': {'Category': {'projections': [phase]},
                       'Y': {'projections': [field(GITHUB_TABLE, *y)]},
                       'Tooltips': {'projections': [field(GITHUB_TABLE, *tooltip)]}},
        'sortDefinition': {'sort': [{'field': phase['field'], 'direction': 'Ascending'}], 'isDefaultSort': False}}
    objects = body.setdefault('objects', {})
    objects.pop('legend', None)
    objects['dataPoint'] = props(defaultColor={'solid': {'color': literal('#366FD6')}})
    container = body['visualContainerObjects']
    container['title'][0]['properties']['text'] = literal(title)
    container['general'][0]['properties']['altText'] = literal(alt)
    # A "Model is not blank" filter would hide every A365 row.
    kept = [f for f in v.get('filterConfig', {}).get('filters', [])
            if next(iter(f['field'].values()))['Property'] not in GITHUB_DEAD]
    if kept:
        v['filterConfig']['filters'] = kept
    else:
        v.pop('filterConfig', None)
    return v


# Model Fit shows judged (matched) sessions only: a model and a fit grade. Not judged is the count in the notice.
FIT_PAGE = 'modelfit'
FIT_CARD, FIT_BY_MODEL, FIT_BY_GROUP, FIT_TABLE = (
    '577fc7c6188d59aea291', '818e83bde6795334b768', 'bcb5570ac155562bb40a', '86e4194d8e10595e95cc')
FIT_GUIDE = f'{PAGES}guide/visuals/f3f7ebddba505ea3b353/visual.json'
FIT_GUIDE_TEXT = [
    'Good match: Frontier on Strong fit work; Workhorse on Strong or Fair fit; Light on Fair fit or Worth a look.',
    'Lighter model may do: Frontier on Fair fit or Worth a look work; Workhorse on Worth a look work.',
    'Try stronger: a Light model on Strong fit work.',
    'Shares and charts count judged sessions only: a billed model and a fit grade.',
]


def judged_only(v):
    """Drop the Not judged series, and its colour, from a fit chart."""
    body = v['visual']
    y = body['query']['queryState']['Y']
    y['projections'] = [p for p in y['projections'] if p['nativeQueryRef'] != 'Model: Not Judged Sessions']
    points = body.get('objects', {}).get('dataPoint', [])
    points[:] = [e for e in points if 'Model: Not Judged Sessions' not in e.get('selector', {}).get('metadata', '')]
    return v


def set_alt(v, text):
    v['visual'].setdefault('visualContainerObjects', {}).setdefault('general', [{'properties': {}}])[0][
        'properties']['altText'] = literal(text)


def fit_visual(key, v):
    body = v['visual']
    if key == FIT_CARD:
        for p in body['query']['queryState']['Data']['projections']:
            if p['nativeQueryRef'] == 'Model: Sessions':
                p.update(field(AUDIT_TABLE, 'Model: Judged Sessions', 'Judged sessions'))
        return v
    if key == FIT_BY_MODEL:
        model = field(AUDIT_TABLE, 'AI_Model', 'Model', 'Column')
        body['query']['queryState']['Category'] = {'projections': [model]}
        body['visualContainerObjects']['title'][0]['properties']['text'] = literal('Model fit by model')
        set_alt(v, 'Model fit by model: Good match, Lighter model may do and Try stronger as shares of each '
                   "model's judged sessions.")
        filters = v.get('filterConfig', {}).get('filters', [])
        for f in filters:
            f['field'] = model['field']
            f['filter']['Where'][0]['Condition']['Not']['Expression']['In']['Expressions'][0]['Column'][
                'Property'] = 'AI_Model'
        return judged_only(v)
    if key == FIT_BY_GROUP:
        set_alt(v, 'Model fit by group: Good match, Lighter model may do and Try stronger as shares of each '
                   "group's judged sessions.")
        return judged_only(v)
    if key == FIT_TABLE:
        v = json.loads(json.dumps(v).replace('"Model: Sessions"', '"Model: Judged Sessions"')
                       .replace('.Model: Sessions"', '.Model: Judged Sessions"'))
        for p in v['visual']['query']['queryState']['Values']['projections']:
            if p['nativeQueryRef'] == 'Model: Judged Sessions':
                p['displayName'] = 'Judged sessions'
        v.setdefault('filterConfig', {}).setdefault('filters', []).append({
            'name': uuid.uuid5(TAG, f'{FIT_PAGE}/{key}/judged').hex[:20],
            'field': {'Measure': {'Expression': {'SourceRef': {'Entity': AUDIT_TABLE}},
                                  'Property': 'Model: Judged Sessions'}},
            'type': 'Advanced',
            'filter': {'Version': 2, 'From': [{'Name': 'a', 'Entity': AUDIT_TABLE, 'Type': 0}],
                       'Where': [{'Condition': {'Comparison': {
                           'ComparisonKind': 1,
                           'Left': {'Measure': {'Expression': {'SourceRef': {'Source': 'a'}},
                                                'Property': 'Model: Judged Sessions'}},
                           'Right': {'Literal': {'Value': '0L'}}}}}]},
            'howCreated': 'User'})
        set_alt(v, 'Model fit by work type: the verdict, main model and judged sessions for each work type.')
        return v
    raise ValueError(f'no fit patch for visual {key}')


# Cowork readiness: groups below the minimum size, and Unassigned, are hidden; every axis says what it counts.
READINESS_PAGE = 'readiness'
READINESS_SCATTER, READINESS_CARD = 'e6783c417ec45148b1de', '88957059432b57069e8c'
READINESS_MIN_GROUP = 5
READINESS_LABELS = {
    'Cowork Fit: Eligible Users': 'People yet to try Cowork',
    'Cowork Readiness: Surfaces Per Day': 'Copilot apps per active day (excl. Cowork)',
    'Cowork Readiness: Sessions Per User Per Week': 'Sessions per person per week (excl. Cowork)',
}
READINESS_CARD_LABELS = {
    'Cowork Fit: Eligible Users': 'People yet to try Cowork',
    'Cowork Fit: Surfaces Per Active Day': 'Their Copilot apps per active day',
    'Cowork Readiness: Sessions Per User Per Week': 'Sessions per person per week (excl. Cowork)',
    'Cowork Fit: Agent User Share': 'Their share using agents',
}


def readiness_visual(key, v):
    body = v['visual']
    roles = body.get('query', {}).get('queryState', {})
    refs = {p['nativeQueryRef'] for s in roles.values() for p in s['projections']}
    if key == READINESS_CARD:
        if body.get('visualType') != 'cardVisual' or refs != set(READINESS_CARD_LABELS):
            raise ValueError('the Cowork readiness card has changed')
        for p in roles['Data']['projections']:
            p['displayName'] = READINESS_CARD_LABELS[p['nativeQueryRef']]
        set_alt(v, 'Cowork readiness: ' + ', '.join(READINESS_CARD_LABELS.values()) + '.')
        return v
    if key != READINESS_SCATTER:
        raise ValueError(f'no readiness patch for visual {key}')
    filters = v.get('filterConfig', {}).get('filters', [])
    blank = [f for f in filters if f['type'] == 'Categorical' and f['field'].get('Column', {}).get('Property') == 'Value']
    if body.get('visualType') != 'scatterChart' or set(READINESS_LABELS) - refs or len(blank) != 1:
        raise ValueError('the Cowork readiness scatter has changed')
    for role in ('X', 'Y', 'Size'):
        for p in roles[role]['projections']:
            p['displayName'] = READINESS_LABELS[p['nativeQueryRef']]
    values = blank[0]['filter']['Where'][0]['Condition']['Not']['Expression']['In']['Values']
    values.append([{'Literal': {'Value': "'Unassigned'"}}])
    eligible = 'Cowork Fit: Eligible Users'
    filters.append({
        'name': uuid.uuid5(TAG, f'{READINESS_PAGE}/{key}/min-group').hex[:20],
        'field': {'Measure': {'Expression': {'SourceRef': {'Entity': AUDIT_TABLE}}, 'Property': eligible}},
        'type': 'Advanced',
        'filter': {'Version': 2, 'From': [{'Name': 'a', 'Entity': AUDIT_TABLE, 'Type': 0}],
                   'Where': [{'Condition': {'Comparison': {
                       'ComparisonKind': 2,
                       'Left': {'Measure': {'Expression': {'SourceRef': {'Source': 'a'}}, 'Property': eligible}},
                       'Right': {'Literal': {'Value': f'{READINESS_MIN_GROUP}L'}}}}}]},
        'howCreated': 'User'})
    # Groups cluster tightly, so names would overlap; the tooltip names each bubble.
    body['objects']['categoryLabels'][0]['properties']['show'] = literal_bool(False)
    container = body['visualContainerObjects']
    container['title'][0]['properties']['text'] = literal('Where to pilot Cowork next, by group')
    container['subTitle'] = [{'properties': {'show': literal_bool(True), 'text': literal(
        f'Right: more apps a day. Up: more sessions a week. Bubble: people yet to try Cowork. '
        f'Groups under {READINESS_MIN_GROUP} and Unassigned hidden; hover a bubble for its group.')}}]
    set_alt(v, f'Where to pilot Cowork next: one bubble per group with {READINESS_MIN_GROUP} or more people yet to '
               'try Cowork. X: Copilot apps per active day, Y: sessions per person per week, both excluding Cowork. '
               'Bubble size: people yet to try Cowork.')
    return v


def fit_guide(v):
    paragraphs = v['visual']['objects']['general'][0]['properties']['paragraphs']
    if len(paragraphs) != 6 or not paragraphs[2]['textRuns'][0]['value'].startswith('Good match:'):
        raise ValueError('the Model Fit guide text has changed')
    for paragraph, text in zip(paragraphs[2:], FIT_GUIDE_TEXT):
        paragraph['textRuns'] = [{**paragraph['textRuns'][0], 'value': text}]
    return v


def sentences(runs):
    return ''.join(r + ('' if i == len(runs) - 1 else ' ' if r[-1] in '.?!:' else '. ') for i, r in enumerate(runs))


def stale_alt_text(v):
    """Alt text for an inherited text box whose alt text no longer starts with what it shows, else None."""
    body = v.get('visual', {})
    if body.get('visualType') != 'textbox':
        return None
    general = body.get('visualContainerObjects', {}).get('general', [{}])[0].get('properties', {})
    alt = general.get('altText', {}).get('expr', {}).get('Literal', {}).get('Value')
    if alt is None:
        return None
    paragraphs = body.get('objects', {}).get('general', [{}])[0].get('properties', {}).get('paragraphs', [])
    runs = [t for t in (''.join(r.get('value', '') for r in p.get('textRuns', [])).strip() for p in paragraphs) if t]
    if not runs or alt[1:-1].replace("''", "'").casefold().startswith(runs[0].casefold()):
        return None
    return sentences(runs)


def report_page(payloads):
    """The main template's pages, names and design, plus Credit scenarios and Data coverage."""
    def load(name):
        return json.loads(payloads[name].decode('utf-8-sig'))

    def save(document):
        return json.dumps(document, ensure_ascii=False, indent=2).encode('utf-8')

    def proto(page, start):
        prefix = f'{PAGES}{page}/visuals/{start}'
        found = [n for n in payloads if n.startswith(prefix) and n.endswith('/visual.json')]
        if len(found) != 1:
            raise ValueError(f'the {page} page no longer has visual {start}')
        return load(found[0])
    protos = {key: proto(PROTO_PAGE, start) for key, start in PROTOS.items()}
    protos['note'] = proto(*NOTE_PROTO)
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
    pages = order['pageOrder']
    if PAGE in pages or COVERAGE in pages:
        raise ValueError('the base template already has the A365 pages')
    # Selecting a point filters the other visuals instead of highlighting part of them.
    path = 'Report/definition/report.json'
    report = load(path)
    report.setdefault('settings', {})['defaultFilterActionIsDataFilter'] = True
    files[path] = save(report)
    synced = 0
    for path in [n for n in payloads if n.startswith(PAGES) and n.endswith('/visual.json')]:
        v = load(path)
        if group_slicer(v):
            files[path] = save(v)
            synced += 1
    if synced < 2:
        raise ValueError('the base template no longer has Group By slicers to sync')
    path = f'{PAGES}{FEEDBACK}/page.json'
    files[path] = save({**load(path), 'visibility': 'HiddenInViewMode'})
    # This inherited bookmark overlay clips its dropdown at the old height.
    path = f'{PAGES}adoption/visuals/0ec5247b8deb34f99294/visual.json'
    if path in payloads:
        dropdown = load(path)
        dropdown['position']['height'] = max(48, dropdown['position']['height'])
        files[path] = save(dropdown)
    for key, chart in GITHUB_CHARTS.items():
        path = f'{PAGES}{GITHUB_PAGE}/visuals/{key}/visual.json'
        files[path] = save(github_chart(load(path), *chart))
    for key in (FIT_CARD, FIT_BY_MODEL, FIT_BY_GROUP, FIT_TABLE):
        path = f'{PAGES}{FIT_PAGE}/visuals/{key}/visual.json'
        files[path] = save(fit_visual(key, load(path)))
    files[FIT_GUIDE] = save(fit_guide(load(FIT_GUIDE)))
    for key in (READINESS_SCATTER, READINESS_CARD):
        path = f'{PAGES}{READINESS_PAGE}/visuals/{key}/visual.json'
        files[path] = save(readiness_visual(key, load(path)))
    rebound = 0
    for path in [n for n in payloads if n.startswith(PAGES) and n.endswith('/visual.json')]:
        v = json.loads(files[path]) if path in files else load(path)
        if experience_visual(v):
            files[path] = save(v)
            rebound += 1
    if rebound != EXPERIENCE_VISUALS:
        raise ValueError(f'expected {EXPERIENCE_VISUALS} inherited visuals on the experience column, found {rebound}')
    # Some inherited headers kept the alt text of the page they were copied from.
    for path in [n for n in payloads if n.startswith(PAGES) and n.endswith('/visual.json')]:
        v = json.loads(files[path]) if path in files else load(path)
        alt = stale_alt_text(v)
        if alt is not None:
            v['visual']['visualContainerObjects']['general'][0]['properties']['altText'] = literal(alt)
            files[path] = save(v)
    add_page({**base, 'name': PAGE, 'displayName': 'Credit scenarios'}, insight_visuals(protos))
    add_page({**base, 'name': COVERAGE, 'displayName': 'Data coverage'}, coverage_visuals(protos))
    pages.insert(pages.index(PROTO_PAGE) + 1, PAGE)
    pages.insert(pages.index(COVERAGE_BEFORE), COVERAGE)
    order['activePageName'] = pages[0]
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
