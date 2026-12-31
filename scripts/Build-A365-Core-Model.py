"""Generate the DataHub App A365 Core semantic model (fabric/Add A365 Core/model.bim).

Tables and columns come from core/valuelens_core/a365.py, so the model always matches what the
A365 Core notebook writes. Run after changing that module: python scripts/Build-A365-Core-Model.py
"""
from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'core'))
from valuelens_core.a365 import (COPILOT_FEATURE_COLUMNS, COPILOT_FEATURE_TABLE, LOAD_STATUS,  # noqa: E402
                                 LOAD_STATUS_COLUMNS, MODEL_FIT, MODEL_FIT_COLUMNS, OUTPUTS, PERSON_MAP,
                                 PERSON_MAP_COLUMNS, UNCLASSIFIED_NAMES, USECASE_VALUE, USECASE_VALUE_COLUMNS)

MODEL = ROOT / 'fabric' / 'Add A365 Core' / 'model.bim'
NS = uuid.UUID('6f1c2f0e-6a36-4f43-9c55-a365c0e00001')
ORG_TABLE = 'Org Data'
ORG_COLUMNS = ['PersonId_Normalized', 'displayName', 'Organization', 'JobTitle', 'companyName', 'officeLocation',
               'city', 'country', 'managerUPN', 'IsManager', 'OrgLevel',
               *[f'Level{i}_Name' for i in range(1, 6)]]
SETTINGS = 'A365 Settings'
MEASURES = 'A365 Measures'
PARAMETERS = {
    'Fabric SQL Endpoint': '',
    'Lakehouse Name': '',
    'Min Group Size': '0',
    'Hourly Rate': '0',
}
M_TYPES = {'text': 'type text', 'number': 'type number', 'date': 'type date', 'int': 'Int64.Type', 'isodate': 'type date',
           'bool': 'type logical'}
# Field types inside `type table [...]` take bare type names; `type text` there is a parse error.
ROW_TYPES = {'text': 'text', 'number': 'number', 'date': 'date', 'int': 'Int64.Type', 'isodate': 'text', 'bool': 'logical'}
BIM_TYPES = {'text': 'string', 'number': 'double', 'date': 'dateTime', 'int': 'int64', 'isodate': 'dateTime',
             'bool': 'boolean'}
# Optional-module tables, read from the same Lakehouse when those modules are installed (or shortcut
# into it). Each stays empty until its source table exists. 'isodate' is ISO-8601 text read as a date.
T, N, D, I = 'text', 'number', 'date', 'int'
OPTIONAL = {
    'azure_ai_spend': [('UsageDate', D), ('ServiceName', T), ('MeterCategory', T), ('ResourceName', T),
                       ('ResourceGroup', T), ('Cost', N), ('UsageQuantity', N), ('Currency', T)],
    'azure_ai_tokens': [('Date', D), ('ResourceName', T), ('Metric', T), ('Value', N)],
    'studio_tenant_daily': [('usage_date', D), ('billing_plan_name', T), ('environment_name', T), ('capacity_type', T),
                            ('entitled_quantity', N), ('prepaid_consumed', N), ('payg_consumed', N)],
    'studio_agent': [('snapshot_month', D), ('agent_id', T), ('agent_name', T), ('product', T), ('billable_feature', T),
                     ('environment_name', T), ('billed_credit', N), ('non_billed_credit', N)],
    'defender_ai_agents': [('SnapshotDate', D), ('AgentId', T), ('AgentName', T), ('Platform', T),
                           ('AuthenticationType', T), ('SignInRequired', T), ('PublishedStatus', T), ('Availability', T)],
    'defender_ai_watchlist': [('Tool', T), ('Category', T), ('Vendor', T), ('Posture', T)],
    'defender_shadow_ai_daily': [('Day', D), ('Window', T), ('Layer', T), ('Tool', T), ('Devices', I), ('Users', I),
                                 ('Events', I)],
    'defender_shadow_ai_totals_daily': [('Day', D), ('Window', T), ('Layer', T), ('Devices', I), ('Users', I),
                                        ('Events', I)],
    'arg_environments': [('SnapshotDate', D), ('EnvironmentId', T), ('EnvironmentName', T), ('EnvironmentType', T),
                         ('Region', T)],
    'arg_agent_config': [('SnapshotDate', D), ('AgentName', T), ('EnvironmentId', T), ('Authentication', T),
                         ('Orchestration', T), ('Model', T), ('ConnectorCount', I), ('SharedUsers', I),
                         ('NoSignIn', 'bool'), ('IsQuarantined', 'bool'), ('WebSearchEnabled', 'bool'),
                         ('McpConnectorCount', I), ('KnowledgeConnectorCount', I), ('SharedEntireTenant', 'bool'),
                         ('LastPublishedAt', 'isodate')],
    'arg_foundry_resources': [('SnapshotDate', D), ('ResourceId', T), ('ResourceName', T), ('ResourceType', T),
                              ('Kind', T), ('Location', T), ('Sku', T), ('PublicNetworkAccess', T)],
    'agent_catalogue': [('agent_schema', T), ('agent_display_name', T), ('agent_class', T)],
    'agent_sessions': [('conversation_id', T), ('session_start_utc', 'isodate'), ('primary_agent_schema', T),
                       ('agent_name', T), ('msg_count', N), ('error_count', N), ('total_latency_ms', N),
                       ('session_outcome_explicit', T), ('feedback_verdict', T)],
    'agents_365': [('Agent name', T), ('Agent type (A365)', T), ('Created in', T), ('Date created', D), ('Status', T),
                   ('Availability', T), ('Channel', T)],
    'user_feedback': [('Feedback Id', T), ('Date Submitted UTC', D), ('Feedback Type', T), ('App', T), ('Platform', T),
                      ('Survey Response Option', T)],
    'commercial_terms': [('credit_rate', N), ('prepaid_credit_rate', N), ('prepaid_credit_balance', N)],
    # Copilot Studio and Cowork pay-as-you-go as Azure billed it, from the Azure AI module.
    'copilot_payg_spend': [('UsageDate', D), ('Meter', T), ('Product', T), ('Cost', N), ('UsageQuantity', N),
                           ('Currency', T)],
    # Microsoft 365 activity from the Graph usage reports, one row per person per day.
    'm365_activity_daily': [('ActivityDate', D), ('UPN_Normalized', T), ('WorkloadsActive', I)],
}
OPTIONAL_UNIQUE = {'agent_catalogue': 'agent_schema'}
OPTIONAL_HIDDEN = {'m365_activity_daily': {'UPN_Normalized'}}
FACTS = [name for name, spec in OUTPUTS.items() if spec['kind'] == 'fact']
DIM_LINKS = {'AgentId': 'a365_agent_dim', 'UseCaseId': 'a365_usecase_dim', 'SpendingPolicyId': 'a365_spending_policy_dim'}
USECASES = 'a365_usecase_dim'
SESSIONS = 'a365_session_cost_day'
CREDITS = 'a365_consumption_person_day'
# What-if tables: a monthly per-person spending cap, and the top share of people.
CAP_TABLE, CAP_COLUMN, CAPS = 'Spend Cap', 'Monthly Cap (USD)', (10, 25, 50, 100, 250, 500, 1000)
SHARE_TABLE, SHARE_COLUMN, SHARES = 'Top People', 'Top %', (10, 25, 50)
# 'Other' and unclassifiable use cases carry no value in Agent 365.
_OTHER = '{' + ', '.join(f'"{n}"' for n in sorted(UNCLASSIFIED_NAMES)) + '}'
IS_CLASSIFIED = (f"NOT ISBLANK('{USECASES}'[UseCaseId])\n"
                 + ''.join(f"    && NOT LOWER('{USECASES}'[{c}]) IN {_OTHER}\n"
                           for c in ('Domain', 'Category', 'Subcategory', 'UseCaseName')).rstrip('\n'))


def tag(*parts):
    return str(uuid.uuid5(NS, '/'.join(parts)))


def m_text(value):
    return '"' + value.replace('"', '""') + '"'


def column(table, name, kind, hidden=False):
    c = {'name': name, 'dataType': BIM_TYPES[kind], 'sourceColumn': name, 'lineageTag': tag(table, name),
         'summarizeBy': 'none'}
    if kind == 'date':
        c['formatString'] = 'yyyy-mm-dd'
    if hidden:
        c['isHidden'] = True
    return c


def lakehouse_table(name, source, columns, hidden=(), unique=None):
    """An import table read from the Lakehouse; empty (not an error) until the notebook has run."""
    names = [n for n, _ in columns]
    row_type = ', '.join(f'#"{n}" = {ROW_TYPES[k]}' for n, k in columns)
    steps = [
        'Source = Sql.Database(#"Fabric SQL Endpoint", #"Lakehouse Name")',
        f'Data = try Source{{[Schema="dbo", Item={m_text(source)}]}}[Data] otherwise #table(type table [{row_type}], {{}})',
        'Selected = Table.SelectColumns(Data, {' + ', '.join(m_text(n) for n in names) + '}, MissingField.UseNull)',
    ]
    previous = 'Selected'
    iso = [n for n, k in columns if k == 'isodate']
    if iso:
        steps.append('Dated = Table.TransformColumns(Selected, {' + ', '.join(
            f'{{{m_text(n)}, each try Date.From(Text.Start(Text.From(_), 10)) otherwise null, type date}}' for n in iso) + '})')
        previous = 'Dated'
    steps.append(f'Typed = Table.TransformColumnTypes({previous}, {{' + ', '.join(
        f'{{{m_text(n)}, {M_TYPES[k]}}}' for n, k in columns if k != 'isodate') + '})')
    last = 'Typed'
    if unique:
        steps.append(f'Keyed = Table.SelectRows(Typed, each [{unique}] <> null and [{unique}] <> "")')
        steps.append(f'Unique = Table.Distinct(Keyed, {{{m_text(unique)}}})')
        last = 'Unique'
    expression = 'let\n    ' + ',\n    '.join(steps) + f'\nin\n    {last}'
    return {'name': name, 'lineageTag': tag(name),
            'columns': [column(name, n, k, n in hidden) for n, k in columns],
            'partitions': [{'name': name, 'mode': 'import', 'source': {'type': 'm', 'expression': expression}}]}


def output_tables():
    tables = []
    for name, spec in OUTPUTS.items():
        columns = [(c['name'], c['kind']) for c in spec['columns']]
        hidden = {'PersonId', 'PeopleHistoricalId'} | ({k for k in DIM_LINKS} if spec['kind'] == 'fact' else set())
        tables.append(lakehouse_table(name, name, columns, hidden if spec['kind'] == 'fact' else (),
                                      unique=spec['keys'][0] if spec['kind'] == 'dim' else None))
    dates = {'FirstSeen', 'LastSeen'}
    usecases = next(t for t in tables if t['name'] == USECASES)
    usecases['columns'].append({'type': 'calculated', 'name': 'Is Classified', 'dataType': 'boolean',
                                'expression': IS_CLASSIFIED, 'lineageTag': tag(USECASES, 'Is Classified'),
                                'summarizeBy': 'none'})
    tables.append(lakehouse_table(PERSON_MAP, PERSON_MAP, [(c, 'date' if c in dates else 'text') for c in PERSON_MAP_COLUMNS],
                                  hidden={'PersonId', 'PeopleHistoricalId', 'UPN_Normalized'}, unique='PersonId'))
    kinds = {'RowCount': 'int', 'MinDate': 'date', 'MaxDate': 'date'}
    tables.append(lakehouse_table(LOAD_STATUS, LOAD_STATUS, [(c, kinds.get(c, 'text')) for c in LOAD_STATUS_COLUMNS]))
    tables.append(lakehouse_table(ORG_TABLE, 'copilot_org_data', [(c, 'text') for c in ORG_COLUMNS],
                                  hidden={'PersonId_Normalized'}, unique='PersonId_Normalized'))
    tables.append(lakehouse_table(USECASE_VALUE, USECASE_VALUE, USECASE_VALUE_COLUMNS, unique='UseCaseId'))
    tables.append(lakehouse_table(COPILOT_FEATURE_TABLE, COPILOT_FEATURE_TABLE, COPILOT_FEATURE_COLUMNS,
                                  hidden={'PersonId', 'PeopleHistoricalId'}))
    tables.append(lakehouse_table(MODEL_FIT, MODEL_FIT, [(c, 'int' if k == 'long' else k) for c, k in MODEL_FIT_COLUMNS],
                                  hidden={'PersonId', 'AgentId'}))
    tables += [lakehouse_table(name, name, columns, OPTIONAL_HIDDEN.get(name, ()), unique=OPTIONAL_UNIQUE.get(name))
               for name, columns in OPTIONAL.items()]
    return tables


def calendar_table():
    lows = ', '.join(f"MIN('{f}'[MetricDate])" for f in FACTS)
    highs = ', '.join(f"MAX('{f}'[MetricDate])" for f in FACTS)
    expression = (f'VAR lo = MINX({{{lows}}}, [Value])\nVAR hi = MAXX({{{highs}}}, [Value])\n'
                  'VAR first = COALESCE(lo, TODAY() - 365)\nVAR last = MAX(COALESCE(hi, TODAY()), first)\n'
                  'RETURN ADDCOLUMNS(CALENDAR(first, last), "Week Start", [Date] - WEEKDAY([Date], 2) + 1,\n'
                  '    "Month", FORMAT([Date], "yyyy-mm"), "Year", YEAR([Date]))')
    cols = [('Date', 'dateTime', 'yyyy-mm-dd'), ('Week Start', 'dateTime', 'yyyy-mm-dd'), ('Month', 'string', None),
            ('Year', 'int64', '0')]
    columns = []
    for name, data_type, fmt in cols:
        c = {'type': 'calculatedTableColumn', 'name': name, 'dataType': data_type, 'isNameInferred': True,
             'isDataTypeInferred': True, 'sourceColumn': f'[{name}]', 'lineageTag': tag('Calendar', name),
             'summarizeBy': 'none'}
        if fmt:
            c['formatString'] = fmt
        columns.append(c)
    return {'name': 'Calendar', 'lineageTag': tag('Calendar'), 'dataCategory': 'Time', 'columns': columns,
            'partitions': [{'name': 'Calendar', 'mode': 'import', 'source': {'type': 'calculated', 'expression': expression}}]}


STAGE_TABLE = 'Adoption Stage'
# Active days in a month, matching the main DataHub template's adoption stages.
STAGES = [('Inactive', 0, 0, 0), ('Beginner', 1, 1, 5), ('Developing', 2, 6, 10),
          ('Habitual', 3, 11, 15), ('Power', 4, 16, 999)]


def stage_table():
    rows = ',\n    '.join(f'("{s}", {o}, {lo}, {hi})' for s, o, lo, hi in STAGES)
    expression = (f'SELECTCOLUMNS({{\n    {rows}\n}}, "Stage", [Value1], "Sort Order", [Value2], '
                  '"Min Days", [Value3], "Max Days", [Value4])')
    cols = [('Stage', 'string', False), ('Sort Order', 'int64', True), ('Min Days', 'int64', True),
            ('Max Days', 'int64', True)]
    columns = [{'type': 'calculatedTableColumn', 'name': name, 'dataType': dt, 'isNameInferred': True,
                'isDataTypeInferred': True, 'sourceColumn': f'[{name}]', 'lineageTag': tag(STAGE_TABLE, name),
                'summarizeBy': 'none', **({'isHidden': True} if hidden else {})}
               for name, dt, hidden in cols]
    columns[0]['sortByColumn'] = 'Sort Order'
    return {'name': STAGE_TABLE, 'lineageTag': tag(STAGE_TABLE), 'columns': columns,
            'partitions': [{'name': STAGE_TABLE, 'mode': 'import', 'source': {'type': 'calculated', 'expression': expression}}]}


def value_table(name, column_name, values):
    """A disconnected one-column table of what-if values, for a slicer or a query axis."""
    expression = 'SELECTCOLUMNS({' + ', '.join(str(v) for v in values) + f'}}, "{column_name}", [Value])'
    return {'name': name, 'lineageTag': tag(name),
            'columns': [{'type': 'calculatedTableColumn', 'name': column_name, 'dataType': 'int64', 'isNameInferred': True,
                         'isDataTypeInferred': True, 'sourceColumn': f'[{column_name}]', 'formatString': '#,0',
                         'lineageTag': tag(name, column_name), 'summarizeBy': 'none'}],
            'partitions': [{'name': name, 'mode': 'import', 'source': {'type': 'calculated', 'expression': expression}}]}


def latest_credit_date(s=CREDITS):
    return f"CALCULATE(MAX('{s}'[MetricDate]), NOT ISBLANK('{s}'[Cost_in_USD]))"


def top_share(fact, value):
    """The share of `value` from the top Top % of people (10% unless one is chosen). Blank when that top
    group is smaller than the minimum group size."""
    return (f"VAR pct = SELECTEDVALUE('{SHARE_TABLE}'[{SHARE_COLUMN}], 10) / 100\n"
            f"VAR people = FILTER(ADDCOLUMNS(VALUES('{fact}'[PersonId]), \"@v\", CALCULATE({value})),\n"
            f"    NOT ISBLANK('{fact}'[PersonId]) && [@v] > 0)\n"
            "VAR total = SUMX(people, [@v])\nVAR k = MAX(1, ROUNDUP(COUNTROWS(people) * pct, 0))\n"
            "VAR n = [Min Group Size Value]\n"
            "RETURN IF(ISBLANK(total) || (n > 0 && k < n), BLANK(), DIVIDE(SUMX(TOPN(k, people, [@v], DESC), [@v]), total))")


def insight_measures():
    """Measures only the A365 exports support: combined cost and reach, run rate, a spending-cap what-if and
    concentration. Run rate and caps use Consumption Insights cost, the export that covers every service."""
    m, a, c, s, g = ('a365_m365_person_week', 'a365_agent_person_day', 'a365_cowork_person_day', CREDITS,
                     'a365_github_person_day')
    window = "KEEPFILTERS('Calendar'[Date] >= last - 6 && 'Calendar'[Date] <= last)"
    prior = "KEEPFILTERS('Calendar'[Date] >= last - 13 && 'Calendar'[Date] <= last - 7)"
    # Average daily cost over the days in a window that have cost (the exports can leave gaps).
    daily_average = lambda w: (f"DIVIDE(CALCULATE([Credits Cost (USD)], {w}), CALCULATE(COUNTROWS(FILTER(VALUES('Calendar'[Date]), "
                               f"NOT ISBLANK([Credits Cost (USD)]))), {w}))")
    people = lambda t, cond=None: (f"SELECTCOLUMNS(CALCULATETABLE(VALUES('{t}'[PersonId]){', ' + cond if cond else ''}), "
                                   f"\"@p\", '{t}'[PersonId])")
    monthly = (f"FILTER(ADDCOLUMNS(SUMMARIZE('{s}', '{s}'[PersonId], 'Calendar'[Month]),\n"
               f"    \"@c\", CALCULATE(SUM('{s}'[Cost_in_USD]))), NOT ISBLANK('{s}'[PersonId]))")
    above = (f"VAR cap = SELECTEDVALUE('{CAP_TABLE}'[{CAP_COLUMN}])\nVAR monthly = {monthly}\n"
             "VAR over = FILTER(monthly, NOT ISBLANK(cap) && [@c] > cap)\n"
             f"VAR people = COUNTROWS(DISTINCT(SELECTCOLUMNS(over, \"@p\", '{s}'[PersonId])))\n"
             "VAR n = [Min Group Size Value]\n")
    specs = [
        ('Combined', 'AI Cost (USD)', '#,0.00',
         "VAR credits = COALESCE([Credits Cost (USD)], [Session Cost (USD)])\nVAR github = [GitHub Copilot Cost]\n"
         "RETURN IF(ISBLANK(credits) && ISBLANK(github), BLANK(), credits + github)",
         'Copilot credits from Consumption Insights (or the session-level export) plus GitHub Copilot cost from '
         'its own export. The two never overlap.'),
        ('Combined', 'AI Users', '#,0',
         'VAR everyone = DISTINCT(UNION(\n    '
         + ',\n    '.join([people(m, f"'{m}'[Total_Copilot_active_days] > 0"), people(a),
                           people(c, f"'{c}'[Is_active_in_Microsoft_365_Copilot_Cowork] > 0"),
                           people(s, f"'{s}'[Total_Copilot_Credits_used] > 0"), people(g)])
         + '))\nVAR v = COUNTROWS(FILTER(everyone, NOT ISBLANK([@p])))\nVAR n = [Min Group Size Value]\n'
         'RETURN IF(n > 0 && v > 0 && v < n, BLANK(), v)',
         'Distinct people active in Microsoft 365 Copilot, agents or Cowork, using credits, or in the GitHub Copilot export.'),
        ('Data quality', 'Credits Data Through', 'd mmm yyyy', latest_credit_date(),
         'The latest day with Consumption Insights cost in the selection. The exports run about three days behind.'),
        ('Run rate', 'Daily Credit Cost Run Rate', '#,0.00',
         f"VAR last = [Credits Data Through]\nVAR n = [Min Group Size Value]\n"
         f"VAR people = CALCULATE(DISTINCTCOUNTNOBLANK('{s}'[PersonId]), {window})\n"
         f"VAR days = CALCULATE(DISTINCTCOUNT('{s}'[MetricDate]), {window})\n"
         f"RETURN IF(n > 0 && people > 0 && people < n, BLANK(), DIVIDE(CALCULATE([Credits Cost (USD)], {window}), days))",
         'Average daily Consumption Insights cost over the last seven days with data.'),
        ('Run rate', 'Projected Month Credit Cost', '#,0.00',
         "VAR last = [Credits Data Through]\nVAR monthStart = EOMONTH(last, -1) + 1\nVAR remaining = INT(EOMONTH(last, 0) - last)\n"
         "VAR mtd = CALCULATE([Credits Cost (USD)], REMOVEFILTERS('Calendar'), 'Calendar'[Date] >= monthStart, "
         "'Calendar'[Date] <= last)\nRETURN IF(ISBLANK(last) || ISBLANK(mtd), BLANK(), mtd + [Daily Credit Cost Run Rate] * remaining)",
         "Month-to-date cost plus the daily run rate for the month's remaining days, from the latest day with data."),
        ('Run rate', 'Credit Cost Change (7 Days)', '0.0%',
         f"VAR last = [Credits Data Through]\n"
         f"VAR thisWeek = {daily_average(window)}\n"
         f"VAR lastWeek = {daily_average(prior)}\n"
         "RETURN IF(ISBLANK(thisWeek) || ISBLANK(lastWeek), BLANK(), DIVIDE(thisWeek - lastWeek, lastWeek))",
         'Average daily cost over the last seven days against the seven before, counting only days with data. '
         'Blank until both weeks have data.'),
        ('Spend cap', 'Cost Above Cap', '#,0.00',
         above + "VAR v = IF(NOT ISBLANK(cap), SUMX(monthly, MAX(0, [@c] - cap)))\n"
         "RETURN IF(n > 0 && people > 0 && people < n, BLANK(), v)",
         f"Consumption Insights cost above a monthly per-person cap ({CAP_TABLE}), in the months loaded. What a cap "
         'would have saved, before any change in behaviour.'),
        ('Spend cap', 'People Above Cap', '#,0',
         above + "RETURN IF(n > 0 && people > 0 && people < n, BLANK(), IF(NOT ISBLANK(cap), people))",
         'People whose monthly Consumption Insights cost passes the cap in at least one month loaded.'),
        ('Spend cap', 'Cost Above Cap Share', '0.0%', 'DIVIDE([Cost Above Cap], [Credits Cost (USD)])',
         'Cost above the cap as a share of all Consumption Insights cost.'),
        ('Concentration', 'Top People Share of Credit Cost', '0.0%', top_share(s, f"SUM('{s}'[Cost_in_USD])"),
         f'The share of Consumption Insights cost from the top {SHARE_COLUMN} of people by cost.'),
        ('Concentration', 'Top People Share of Copilot Actions', '0.0%', top_share(m, f"SUM('{m}'[Total_Copilot_actions_taken])"),
         f'The share of Microsoft 365 Copilot actions from the top {SHARE_COLUMN} of people by actions.'),
        ('Concentration', 'Top People Share of Agent Sessions', '0.0%',
         top_share(a, f"SUM('{a}'[Conversational_agent_sessions])"),
         f'The share of agent sessions from the top {SHARE_COLUMN} of people by sessions.'),
        ('Concentration', 'Top People Share of Cowork Tasks', '0.0%', top_share(c, f"SUM('{c}'[Cowork_tasks_completed])"),
         f'The share of completed Cowork tasks from the top {SHARE_COLUMN} of people by tasks.'),
    ]
    return [{'name': name, 'expression': value, 'formatString': fmt, 'displayFolder': folder, 'description': text}
            for folder, name, fmt, value, text in specs]


def settings_table():
    expression = ('let\n    Settings = #table(type table [MinGroupSize = Int64.Type, HourlyRate = number],\n'
                  '        {{Number.RoundDown(try Number.From(#"Min Group Size") otherwise 0),\n'
                  '          try Number.From(#"Hourly Rate") otherwise 0}})\nin\n    Settings')
    return {'name': SETTINGS, 'lineageTag': tag(SETTINGS), 'isHidden': True,
            'columns': [column(SETTINGS, 'MinGroupSize', 'int'), column(SETTINGS, 'HourlyRate', 'number')],
            'partitions': [{'name': SETTINGS, 'mode': 'import', 'source': {'type': 'm', 'expression': expression}}]}


def guarded(fact, value):
    """Blank a result that covers fewer people than the minimum group size.

    Rows without a PersonId come pre-aggregated (and suppressed) by the source, so they aren't re-checked.
    """
    return (f"VAR n = [Min Group Size Value]\nVAR v = {value}\nVAR people = DISTINCTCOUNTNOBLANK('{fact}'[PersonId])\n"
            f"RETURN IF(n > 0 && people > 0 && people < n, BLANK(), v)")


def guarded_chain(parts):
    """Like guarded(), over the first (fact, value) part that isn't blank, checking that part's people."""
    lines = ['VAR n = [Min Group Size Value]']
    for i, (fact, value) in enumerate(parts, 1):
        lines.append(f"VAR v{i} = {value}")
        lines.append(f"VAR p{i} = DISTINCTCOUNTNOBLANK('{fact}'[PersonId])")
    pick = lambda prefix: 'SWITCH(TRUE(), ' + ', '.join(
        f'NOT ISBLANK(v{i}), {prefix}{i}' for i in range(1, len(parts))) + f', {prefix}{len(parts)})'
    lines += [f'VAR v = {pick("v")}', f'VAR people = {pick("p")}',
              'RETURN IF(n > 0 && people > 0 && people < n, BLANK(), v)']
    return '\n'.join(lines)


def limited_observations(s):
    """Daily person-policy observations with a positive recorded limit, not a billing-period allowance."""
    return (f"FILTER(ADDCOLUMNS(SUMMARIZE('{s}', '{s}'[PersonId], '{s}'[SpendingPolicyId], '{s}'[MetricDate]),\n"
            f"    \"@c\", CALCULATE(SUM('{s}'[Total_Copilot_Credits_used])),\n"
            f"    \"@l\", LOOKUPVALUE('a365_spending_policy_dim'[UserLimit], "
            f"'a365_spending_policy_dim'[SpendingPolicyId], '{s}'[SpendingPolicyId])),\n"
            f"    NOT ISBLANK('{s}'[PersonId]) && NOT ISBLANK('{s}'[SpendingPolicyId])\n"
            f"    && [@c] > 0 && NOT ISBLANK([@l]) && [@l] > 0)")


def per_usecase(u, column):
    """Agent 365's hours (or value) for the export's use cases: attributed sessions x its per-session figure in
    USECASE_VALUE (completion rate x minutes x AI contribution, x the use case's wage for value). Blank until
    scripts/Pull-A365-UseCase-Value.py has run; Other use cases carry none."""
    return (f"SUMX(VALUES('{u}'[UseCaseId]), CALCULATE(SUM('{u}'[UseCaseAttributedSessions]))\n"
            f"    * LOOKUPVALUE('{USECASE_VALUE}'[{column}], '{USECASE_VALUE}'[UseCaseId], '{u}'[UseCaseId]))")


def cowork_rate(column):
    """Agent 365's hours (or value) per Cowork task, weighted by the tenant's Cowork tasks per use case."""
    v = USECASE_VALUE
    return (f"DIVIDE(SUMX('{v}', '{v}'[CoworkTasks] * '{v}'[{column}]),\n"
            f"    CALCULATE(SUM('{v}'[CoworkTasks]), NOT ISBLANK('{v}'[{column}])))")


def copilot_hours(f, wage=False):
    """Copilot feature actions x researched typical minutes, plus the meeting hours recaps covered."""
    value = f"SUMX('{f}', '{f}'[Actions] * '{f}'[MinutesTypical] / 60 + COALESCE('{f}'[MeetingHours], 0))"
    return value + ' * [Hourly Rate Value]' if wage else value


def measure_specs():
    m, a, b, u = 'a365_m365_person_week', 'a365_agent_person_day', 'a365_agent_billed_day', 'a365_agent_usecase_person_day'
    c, s, g = 'a365_cowork_person_day', 'a365_consumption_person_day', 'a365_github_person_day'
    x, f = SESSIONS, COPILOT_FEATURE_TABLE
    rows = [
        ('Copilot', 'Copilot Active Users', m, f"CALCULATE(DISTINCTCOUNT('{m}'[PersonId]), '{m}'[Total_Copilot_active_days] > 0)", '#,0'),
        ('Copilot', 'Copilot Enabled Users', m, f"CALCULATE(DISTINCTCOUNT('{m}'[PersonId]), '{m}'[Total_Copilot_enabled_days] > 0)", '#,0'),
        ('Copilot', 'Copilot Actions', m, f"SUM('{m}'[Total_Copilot_actions_taken])", '#,0'),
        ('Copilot', 'Copilot Chat Prompts', m, f"SUM('{m}'[Copilot_Chat_prompts_submitted])", '#,0'),
        ('Copilot', 'Copilot Assisted Hours', m, f"SUM('{m}'[Copilot_assisted_hours])", '#,0.0'),
        ('Copilot', 'Copilot Assisted Value', m, f"SUM('{m}'[Copilot_assisted_hours]) * [Hourly Rate Value]", '#,0'),
        ('Agents', 'Agent Users', a, f"DISTINCTCOUNT('{a}'[PersonId])", '#,0'),
        ('Agents', 'Agents Used', a, f"DISTINCTCOUNT('{a}'[AgentId])", '#,0'),
        ('Agents', 'Agent Sessions', a, f"SUM('{a}'[Conversational_agent_sessions])", '#,0'),
        ('Agents', 'Agent Cost', b, f"SUM('{b}'[Cost])", '#,0.00'),
        ('Agents', 'Agent Credits Used', b, f"SUM('{b}'[CreditsUsed])", '#,0'),
        ('Agents', 'Use Case Sessions', u, f"SUM('{u}'[UseCaseAttributedSessions])", '#,0'),
        ('Agents', 'Use Case Users', u, f"DISTINCTCOUNTNOBLANK('{u}'[PersonId])", '#,0'),
        ('Agents', 'Agent Assisted Hours', u, per_usecase(u, 'AgentHoursPerSession'), '#,0.0'),
        ('Agents', 'Agent Assisted Value', u, per_usecase(u, 'AgentValuePerSession'), '#,0'),
        ('Cowork', 'Cowork Assisted Hours', c, f"SUM('{c}'[Cowork_tasks_completed]) * {cowork_rate('CoworkHoursPerTask')}",
         '#,0.0'),
        ('Cowork', 'Cowork Assisted Value', c, f"SUM('{c}'[Cowork_tasks_completed]) * {cowork_rate('CoworkValuePerTask')}",
         '#,0'),
        ('Copilot', 'Copilot Modelled Hours', f, copilot_hours(f), '#,0.0'),
        ('Copilot', 'Copilot Modelled Value', f, copilot_hours(f, wage=True), '#,0'),
        ('Cowork', 'Cowork Active Users', c, f"CALCULATE(DISTINCTCOUNT('{c}'[PersonId]), '{c}'[Is_active_in_Microsoft_365_Copilot_Cowork] > 0)", '#,0'),
        ('Cowork', 'Cowork Tasks Completed', c, f"SUM('{c}'[Cowork_tasks_completed])", '#,0'),
        ('Cowork', 'Cowork Credits Used', c, f"SUM('{c}'[Cowork_AI_credits_consumed])", '#,0'),
        ('Cowork', 'Cowork Cost', c, f"SUM('{c}'[Cowork_total_cost])", '#,0.00'),
        ('Consumption', 'Credits Used', s, f"SUM('{s}'[Total_Copilot_Credits_used])", '#,0'),
        ('Consumption', 'Credits Cost (USD)', s, f"SUM('{s}'[Cost_in_USD])", '#,0.00'),
        ('Consumption', 'Credit Sessions', s, f"SUM('{s}'[Session_count])", '#,0'),
        ('GitHub', 'GitHub Copilot Users', g, f"DISTINCTCOUNT('{g}'[PersonId])", '#,0'),
        ('GitHub', 'Code Completions Accepted', g, f"SUM('{g}'[Code_completions_accepted])", '#,0'),
        ('GitHub', 'Code Acceptance Rate', g,
         f"DIVIDE(SUM('{g}'[Code_completions_accepted]), SUM('{g}'[Code_completions_suggested]))", '0.0%'),
        ('GitHub', 'GitHub Copilot Cost', g, f"SUM('{g}'[Cost])", '#,0.00'),
        ('Agents', 'Billed Agent Sessions', b, f"SUM('{b}'[AgentSessions])", '#,0'),
        ('Consumption', 'Credit Users', s,
         f"CALCULATE(DISTINCTCOUNT('{s}'[PersonId]), '{s}'[Total_Copilot_Credits_used] > 0)", '#,0'),
        ('Consumption', 'Credit Policies', s,
         f"CALCULATE(DISTINCTCOUNT('{s}'[SpendingPolicyId]), NOT ISBLANK('{s}'[SpendingPolicyId]))", '#,0'),
        ('Consumption', 'Credit Users With a Limit', s,
         f"COUNTROWS(DISTINCT(SELECTCOLUMNS({limited_observations(s)}, \"@Person\", '{s}'[PersonId])))", '#,0'),
        ('Consumption', 'Credit Users With Observed Exceedance', s,
         f"(VAR observations = {limited_observations(s)}\n"
         f"RETURN IF(COUNTROWS(observations) > 0,\n"
         f"    COALESCE(COUNTROWS(DISTINCT(SELECTCOLUMNS(FILTER(observations, [@c] > [@l]),\n"
         f"        \"@Person\", '{s}'[PersonId]))), 0)))", '#,0'),
        ('GitHub', 'GitHub Chat Requests', g, f"SUM('{g}'[User_initiated_chat_requests])", '#,0'),
        ('GitHub', 'GitHub AI Credits Used', g, f"SUM('{g}'[Total_GitHub_AI_Credits_used])", '#,0'),
        ('Copilot', 'Copilot Active Days per User per Week', m,
         f"DIVIDE(SUM('{m}'[Total_Copilot_active_days]), COUNTROWS(FILTER(SUMMARIZE('{m}', '{m}'[PersonId], '{m}'[MetricDate]),\n"
         f"    CALCULATE(SUM('{m}'[Total_Copilot_active_days])) > 0)))", '0.0'),
        ('Cowork', 'Cowork Output Rate', c,
         f"DIVIDE(SUM('{c}'[Cowork_tasks_with_output]), SUM('{c}'[Cowork_tasks_completed]))", '0.0%'),
        ('Cowork', 'Cowork Scheduled Share', c,
         f"DIVIDE(SUM('{c}'[Cowork_scheduled_tasks]), SUM('{c}'[Cowork_scheduled_tasks]) + SUM('{c}'[Cowork_user_initiated_tasks]))",
         '0.0%'),
        ('Cowork', 'Cowork Plugin Task Share', c,
         f"DIVIDE(SUM('{c}'[Cowork_tasks_with_plugin_usage]), SUM('{c}'[Cowork_tasks_completed]))", '0.0%'),
        ('Cowork', 'Cowork Skill Task Share', c,
         f"DIVIDE(SUM('{c}'[Cowork_tasks_with_skill_usage]), SUM('{c}'[Cowork_tasks_completed]))", '0.0%'),
        ('Session cost', 'Session Cost (USD)', x, f"SUM('{x}'[CostInUSD])", '#,0.00'),
        ('Session cost', 'Session Credits', x, f"SUM('{x}'[TotalCreditsConsumed])", '#,0'),
        ('Session cost', 'Billable Credits', x, f"SUM('{x}'[BillableCreditsConsumed])", '#,0'),
        ('Session cost', 'Included Credits', x, f"SUM('{x}'[NonBillableCreditsConsumed])", '#,0'),
        ('Session cost', 'Overage Credits', x, f"SUM('{x}'[OverageCreditsConsumed])", '#,0'),
        ('Session cost', 'Costed Sessions', x, f"SUM('{x}'[Sessions])", '#,0'),
        ('Session cost', 'Costed Session Users', x, f"DISTINCTCOUNTNOBLANK('{x}'[PersonId])", '#,0'),
        ('Session cost', 'Costed Agents', x, f"DISTINCTCOUNTNOBLANK('{x}'[AgentId])", '#,0'),
        ('Model fit', 'Judged Sessions', MODEL_FIT, f"SUM('{MODEL_FIT}'[Sessions])", '#,0'),
        *[('Model fit', f'{label} Sessions', MODEL_FIT,
           f"CALCULATE(SUM('{MODEL_FIT}'[Sessions]), '{MODEL_FIT}'[Fit_Verdict] = \"{verdict}\")", '#,0')
          for label, verdict in FIT_VERDICTS],
    ]
    return rows


# Model fit verdicts (a365.fit_verdict), as measure labels.
FIT_VERDICTS = (('Good Match', 'Good match'), ('Lighter Model', 'Lighter model may do'), ('Try Stronger', 'Try stronger'))


def ratio_specs():
    """Ratios of guarded measures, so they inherit the minimum group size."""
    return [
        ('Copilot', 'Copilot Usage Rate', 'DIVIDE([Copilot Active Users], [Copilot Enabled Users])', '0.0%'),
        ('Copilot', 'Assisted Hours per Active User', 'DIVIDE([Copilot Assisted Hours], [Copilot Active Users])', '#,0.0'),
        ('Agents', 'Agent Sessions per User', 'DIVIDE([Agent Sessions], [Agent Users])', '#,0.0'),
        ('Agents', 'Cost per Agent Session', 'DIVIDE([Agent Cost], [Billed Agent Sessions])', '#,0.000'),
        ('Agents', 'Assisted Hours per Use Case Session', 'DIVIDE([Agent Assisted Hours], [Use Case Sessions])', '#,0.00'),
        ('Cowork', 'Cowork Assisted Hours per Task', 'DIVIDE([Cowork Assisted Hours], [Cowork Tasks Completed])', '#,0.00'),
        ('Cowork', 'Cowork Tasks per User', 'DIVIDE([Cowork Tasks Completed], [Cowork Active Users])', '#,0.0'),
        ('Cowork', 'Cowork Cost per Task', 'DIVIDE([Cowork Cost], [Cowork Tasks Completed])', '#,0.00'),
        ('Consumption', 'Credits per User', 'DIVIDE([Credits Used], [Credit Users])', '#,0'),
        ('Consumption', 'Cost per Credit User', 'DIVIDE([Credits Cost (USD)], [Credit Users])', '#,0.00'),
        ('Consumption', 'Blended Credit Rate', 'DIVIDE([Credits Cost (USD)], [Credits Used])', '#,0.0000'),
        ('GitHub', 'GitHub Cost per User', 'DIVIDE([GitHub Copilot Cost], [GitHub Copilot Users])', '#,0.00'),
        ('Session cost', 'Included Credit Share', 'DIVIDE([Included Credits], [Session Credits])', '0.0%'),
        ('Session cost', 'Cost per Costed Session', 'DIVIDE([Session Cost (USD)], [Costed Sessions])', '#,0.000'),
        # 0%, not blank, for a verdict no judged session got.
        *[('Model fit', f'{label} Share', f'DIVIDE(COALESCE([{label} Sessions], 0), [Judged Sessions])', '0.0%')
          for label, _ in FIT_VERDICTS],
    ]


def stage_measures():
    """Copilot users per adoption stage: a month on the axis, else the last full month (or the latest month) loaded."""
    m = 'a365_m365_person_week'
    base = (f"VAR lo = MIN('{STAGE_TABLE}'[Min Days])\nVAR hi = MAX('{STAGE_TABLE}'[Max Days])\n"
            f"VAR people = ADDCOLUMNS(VALUES('{m}'[PersonId]),\n"
            f"    \"@days\", CALCULATE(SUM('{m}'[Total_Copilot_active_days])),\n"
            f"    \"@enabled\", CALCULATE(SUM('{m}'[Total_Copilot_enabled_days])))\n"
            "RETURN COUNTROWS(FILTER(people, [@enabled] > 0 && [@days] >= lo && [@days] <= hi))")
    outer = (f"VAR n = [Min Group Size Value]\n"
             f"VAR last = CALCULATE(MAX('{m}'[MetricDate]), REMOVEFILTERS('Calendar'))\n"
             "VAR fullFirst = EOMONTH(last, -2) + 1\nVAR fullEnd = EOMONTH(last, -1)\n"
             f"VAR hasFull = CALCULATE(COUNTROWS('{m}'), REMOVEFILTERS('Calendar'),\n"
             f"    '{m}'[MetricDate] >= fullFirst, '{m}'[MetricDate] <= fullEnd) > 0\n"
             "VAR first = IF(hasFull, fullFirst, EOMONTH(last, -1) + 1)\n"
             "VAR finish = IF(hasFull, fullEnd, EOMONTH(last, 0))\n"
             "VAR v = IF(HASONEVALUE('Calendar'[Month]), [Copilot Stage Users (Context)],\n"
             "    CALCULATE([Copilot Stage Users (Context)], REMOVEFILTERS('Calendar'),\n"
             "        'Calendar'[Date] >= first, 'Calendar'[Date] <= finish))\n"
             "RETURN IF(n > 0 && v < n, BLANK(), v)")
    share = ("DIVIDE([Copilot Stage Users], CALCULATE([Copilot Stage Users], REMOVEFILTERS('Adoption Stage')))")
    return [
        {'name': 'Copilot Stage Users (Context)', 'expression': base, 'formatString': '#,0', 'isHidden': True,
         'displayFolder': 'Copilot'},
        {'name': 'Copilot Stage Users', 'expression': outer, 'formatString': '#,0', 'displayFolder': 'Copilot'},
        {'name': 'Copilot Stage Share', 'expression': share, 'formatString': '0.0%', 'displayFolder': 'Copilot'},
    ]


def optional_measure_specs():
    """Measures over optional-module tables; blank when the module isn't installed. Snapshot tables read their
    latest snapshot and Defender activity reads its last 30-day window, so neither sums repeated rows."""
    tokens = "'azure_ai_tokens'[Metric] IN {\"InputTokens\", \"OutputTokens\"}"
    agents = "'defender_ai_agents'"
    daily, totals, watchlist = "'defender_shadow_ai_daily'", "'defender_shadow_ai_totals_daily'", "'defender_ai_watchlist'"
    config, environments = "'arg_agent_config'", "'arg_environments'"

    def latest(table, expression, *filters):
        conditions = ''.join(f', {f}' for f in filters)
        return (f"VAR LastSnapshot = MAX({table}[SnapshotDate])\n"
                f"RETURN CALCULATE({expression}, {table}[SnapshotDate] = LastSnapshot{conditions})")

    def shadow(column):
        return (f"VAR LastDay = CALCULATE(MAX({totals}[Day]), {totals}[Window] = \"30d\")\n"
                f"RETURN CALCULATE(SUM({totals}[{column}]), {totals}[Window] = \"30d\", {totals}[Layer] = \"Any\", "
                f"{totals}[Day] = LastDay)")

    shadow_tools = (
        f"VAR LastDay = CALCULATE(MAX({daily}[Day]), {daily}[Window] = \"30d\")\n"
        f"VAR Sanctioned = CALCULATETABLE(VALUES({watchlist}[Tool]), {watchlist}[Posture] = \"Sanctioned\")\n"
        f"VAR Seen = CALCULATETABLE(DISTINCT({daily}[Tool]), {daily}[Window] = \"30d\", {daily}[Day] = LastDay, "
        f"{daily}[Devices] > 0)\n"
        "RETURN COUNTROWS(EXCEPT(Seen, Sanctioned))")

    def single_currency(table):
        return f"IF(DISTINCTCOUNT({table}[Currency]) = 1, MAX({table}[Currency]))"

    # Resource Graph agents matched by name to agents with activity in the export for the period.
    def agents_in_use(compare, *filters):
        conditions = ''.join(f', {f}' for f in filters)
        return (f"VAR LastSnapshot = MAX({config}[SnapshotDate])\n"
                f"VAR ConfiguredNames = CALCULATETABLE(VALUES({config}[AgentName]), {config}[SnapshotDate] = LastSnapshot"
                f"{conditions})\n"
                "VAR UsedNames = CALCULATETABLE(VALUES('a365_agent_dim'[AgentName]), 'a365_agent_person_day')\n"
                f"RETURN IF(NOT ISBLANK(LastSnapshot), COUNTROWS({compare}(ConfiguredNames, UsedNames)) + 0)")

    m365, week = "'m365_activity_daily'", "'a365_m365_person_week'"
    m365_people = (f"VAR n = [Min Group Size Value]\n"
                   f"VAR M365People = CALCULATE(DISTINCTCOUNTNOBLANK({m365}[UPN_Normalized]), {m365}[WorkloadsActive] > 0)\n"
                   "RETURN IF(n > 0 && M365People > 0 && M365People < n, BLANK(), M365People)")
    copilot_share = (
        "VAR M365People = [M365 Active People]\n"
        f"VAR M365Upns = CALCULATETABLE(VALUES({m365}[UPN_Normalized]), {m365}[WorkloadsActive] > 0, "
        f"NOT ISBLANK({m365}[UPN_Normalized]))\n"
        f"VAR CopilotUpns = SELECTCOLUMNS(SUMMARIZE(FILTER({week}, {week}[Total_Copilot_active_days] > 0), "
        "'a365_person_map'[UPN_Normalized]), \"UPN\", 'a365_person_map'[UPN_Normalized])\n"
        "VAR MatchedPeople = COUNTROWS(INTERSECT(M365Upns, CopilotUpns))\n"
        "VAR CopilotPeople = [Copilot Active Users]\n"
        "RETURN IF(M365People > 0, IF(MatchedPeople > 0, DIVIDE(MatchedPeople, M365People),\n"
        "    IF(NOT ISBLANK(CopilotPeople), DIVIDE(MIN(CopilotPeople, M365People), M365People))))")
    return [
        ('Azure AI', 'Azure AI Cost', "IF(DISTINCTCOUNT('azure_ai_spend'[Currency]) <= 1, SUM('azure_ai_spend'[Cost]))", '#,0.00'),
        ('Azure AI', 'Azure AI Build Cost',
         "CALCULATE([Azure AI Cost], 'azure_ai_spend'[ServiceName] <> \"Microsoft Copilot Studio\")", '#,0.00'),
        ('Azure AI', 'Azure AI Currency', single_currency("'azure_ai_spend'"), None),
        ('Azure AI', 'Copilot PAYG Billed',
         "IF(DISTINCTCOUNT('copilot_payg_spend'[Currency]) <= 1, SUM('copilot_payg_spend'[Cost]))", '#,0.00'),
        ('Azure AI', 'Copilot PAYG Billed Credits',
         "CALCULATE(SUM('copilot_payg_spend'[UsageQuantity]), CONTAINSSTRING('copilot_payg_spend'[Meter], \"Copilot Credit\"))",
         '#,0'),
        ('Azure AI', 'Copilot PAYG Currency', single_currency("'copilot_payg_spend'"), None),
        ('M365 activity', 'M365 Active People', m365_people, '#,0'),
        ('M365 activity', 'Copilot Share of M365 Active', copilot_share, '0.0%'),
        ('Azure AI', 'Azure AI Tokens', f"CALCULATE(SUM('azure_ai_tokens'[Value]), {tokens})", '#,0'),
        ('Azure AI', 'Foundry Resources', latest("'arg_foundry_resources'", "DISTINCTCOUNT('arg_foundry_resources'[ResourceId])"), '#,0'),
        ('Copilot Studio', 'Studio Credits Used',
         "SUM('studio_tenant_daily'[prepaid_consumed]) + SUM('studio_tenant_daily'[payg_consumed])", '#,0'),
        ('Copilot Studio', 'Studio Credits Entitled', "SUM('studio_tenant_daily'[entitled_quantity])", '#,0'),
        ('Copilot Studio', 'Studio Agent Billed Credits', "SUM('studio_agent'[billed_credit])", '#,0'),
        ('Governance', 'Defender AI Agents', latest(agents, f"DISTINCTCOUNT({agents}[AgentId])"), '#,0'),
        ('Governance', 'Agents Without Sign-in', latest(agents, f"DISTINCTCOUNT({agents}[AgentId])",
                                                        f"{agents}[SignInRequired] = \"No\""), '#,0'),
        ('Governance', 'Shadow AI Tools', shadow_tools, '#,0'),
        ('Governance', 'Shadow AI Users', shadow('Users'), '#,0'),
        ('Governance', 'Shadow AI Devices', shadow('Devices'), '#,0'),
        ('Governance', 'Shadow AI Events', shadow('Events'), '#,0'),
        ('Governance', 'Power Platform Environments', latest(environments, f"DISTINCTCOUNT({environments}[EnvironmentId])"), '#,0'),
        ('Governance', 'Configured Agents', latest(config, f"DISTINCTCOUNT({config}[AgentName])"), '#,0'),
        ('Governance', 'Quarantined Agents', latest(config, f"DISTINCTCOUNT({config}[AgentName])",
                                                    f"{config}[IsQuarantined] = TRUE()"), '#,0'),
        ('Governance', 'Agents Shared Tenant-wide', latest(config, f"DISTINCTCOUNT({config}[AgentName])",
                                                           f"{config}[SharedEntireTenant] = TRUE()"), '#,0'),
        ('Governance', 'Configured Agents Unused', agents_in_use('EXCEPT'), '#,0'),
        ('Governance', 'Used Agents Without Sign-in', agents_in_use('INTERSECT', f"{config}[NoSignIn] = TRUE()"), '#,0'),
        ('Governance', 'Used Agents Shared Tenant-wide',
         agents_in_use('INTERSECT', f"{config}[SharedEntireTenant] = TRUE()"), '#,0'),
        ('Governance', 'Registered Agents', "COUNTROWS('agents_365')", '#,0'),
        ('Agent Evaluator', 'Evaluated Sessions', "COUNTROWS('agent_sessions')", '#,0'),
        ('Agent Evaluator', 'Session Error Rate',
         "DIVIDE(CALCULATE(COUNTROWS('agent_sessions'), 'agent_sessions'[error_count] > 0), COUNTROWS('agent_sessions'))", '0.0%'),
        ('Agent Evaluator', 'Sessions With Feedback',
         "CALCULATE(COUNTROWS('agent_sessions'), 'agent_sessions'[feedback_verdict] IN {\"Positive\", \"Negative\"})", '#,0'),
        ('Agent Evaluator', 'Positive Feedback Rate',
         "DIVIDE(CALCULATE(COUNTROWS('agent_sessions'), 'agent_sessions'[feedback_verdict] = \"Positive\"), "
         "[Sessions With Feedback])", '0.0%'),
        ('Feedback', 'Feedback Items', "DISTINCTCOUNT('user_feedback'[Feedback Id])", '#,0'),
        ('Commercial terms', 'Credit Rate', "MAX('commercial_terms'[credit_rate])", '#,0.0000'),
    ]


def measures_table():
    measures = [
        {'name': 'Min Group Size Value', 'expression': f"COALESCE(MAX('{SETTINGS}'[MinGroupSize]), 0)", 'formatString': '0',
         'isHidden': True},
        {'name': 'Hourly Rate Value', 'expression': f"COALESCE(MAX('{SETTINGS}'[HourlyRate]), 0)", 'formatString': '#,0.00',
         'isHidden': True},
    ]
    for spec in measure_specs():
        folder, name, fact, fmt = spec[0], spec[1], spec[2], spec[-1]
        expression = guarded_chain(fact) if isinstance(fact, list) else guarded(fact, spec[3])
        measures.append({'name': name, 'expression': expression, 'formatString': fmt, 'displayFolder': folder})
    measures += [{'name': name, 'expression': value, 'formatString': fmt, 'displayFolder': folder}
                 for folder, name, value, fmt in ratio_specs()]
    measures += stage_measures()
    measures += insight_measures()
    measures += [
        {'name': 'People Linked to Org Data', 'displayFolder': 'Data quality', 'formatString': '0.0%',
         'expression': f"DIVIDE(CALCULATE(COUNTROWS('{PERSON_MAP}'), NOT ISBLANK('{PERSON_MAP}'[UPN_Normalized])), COUNTROWS('{PERSON_MAP}'))"},
        {'name': 'Last Loaded', 'displayFolder': 'Data quality', 'expression': f"MAX('{LOAD_STATUS}'[LoadedAt])"},
    ]
    measures += [{'name': name, 'expression': value, **({'formatString': fmt} if fmt else {}),
                  'displayFolder': f'Optional\\{folder}'} for folder, name, value, fmt in optional_measure_specs()]
    descriptions = {
        'Credit Policies': 'Distinct nonblank spending policies observed in the selected Consumption Insights rows.',
        'Credit Users With a Limit': 'Distinct credit-consuming people with a positive recorded user limit. A person is counted once across policies, services and dates. Blank when no qualifying people are observed.',
        'Credit Users With Observed Exceedance': 'Distinct people whose selected-service credits on at least one day and spending policy exceed its recorded positive user limit. Uses the latest policy metadata, not historical limits. This is an observed comparison, not a policy breach or remaining allowance: reset cadence is not supplied. Blank when no qualifying limits are observed.',
        'Blended Credit Rate': 'Consumption Insights cost in USD divided by its credits in the same context. An observed effective rate, not a contract price. Never includes agent-billed, Cowork activity or Studio totals again.',
        'Judged Sessions': 'Agent sessions with both a model tier (Frontier, Workhorse or Light) and a fit grade (Strong, Fair or Worth a look). Sessions without either are not judged.',
        'Good Match Share': 'Judged sessions whose model tier suits the work: Frontier or Workhorse on Strong fit work, Workhorse or Light on Fair, Light on Worth a look.',
        'Lighter Model Share': 'Judged sessions where a cheaper model may do: Frontier on Fair fit or Worth a look work, Workhorse on Worth a look. Lower cost does not establish equal quality.',
        'Try Stronger Share': 'Judged sessions where a Light model ran Strong fit work.',
        'Azure AI Cost': 'Azure AI resource cost from Cost Management, in its billing currency, including any Copilot Studio meter; blank when currencies are mixed. Separate from Copilot credit cost; never add the two.',
        'Azure AI Build Cost': 'Azure AI cost without the Copilot Studio meter: model and build spend the exports do not hold. Billing currency; blank when currencies are mixed. Never add to credit cost.',
        'Azure AI Currency': 'The billing currency of Azure AI cost; blank when there are several.',
        'Copilot PAYG Billed': 'Copilot Studio and Cowork pay-as-you-go as Azure Cost Management billed it. The same money as part of the export credit cost, so reconcile, never add. Timing and rates can differ; blank when currencies are mixed.',
        'Copilot PAYG Billed Credits': 'Credits on the Azure pay-as-you-go Copilot Credit meter. Compare with the export credits; never add.',
        'Copilot PAYG Currency': 'The billing currency of Copilot pay-as-you-go; blank when there are several.',
        'M365 Active People': 'Distinct people active in any Microsoft 365 workload in the Graph usage reports. Not filtered by the export org attributes. Blank below the minimum group size.',
        'Copilot Share of M365 Active': 'Copilot active people as a share of M365 active people. Matched by UPN when the export is identifiable; otherwise the two counts are compared, capped at 100%.',
        'Configured Agents Unused': 'Copilot Studio agents in the latest Resource Graph snapshot with no activity in the agent export, matched by name. A name is not a verified identity.',
        'Used Agents Without Sign-in': 'Agents with activity in the export that Resource Graph shows need no sign-in, matched by name. A name is not a verified identity.',
        'Used Agents Shared Tenant-wide': 'Agents with activity in the export that Resource Graph shows are shared with the whole tenant, matched by name. A name is not a verified identity.',
        'Shadow AI Tools': 'Watched AI tools not marked Sanctioned that ran or were reached on a device in the last 30 days of Defender data. Not date or org filtered.',
        'Shadow AI Users': 'Distinct people who ran or reached an AI tool not marked Sanctioned in the last 30 days of Defender data. A floor, not a census.',
        'Shadow AI Devices': 'Distinct devices that ran or reached an AI tool not marked Sanctioned in the last 30 days of Defender data. A floor, not a census.',
        'Shadow AI Events': 'Process and network events for AI tools not marked Sanctioned in the last 30 days of Defender data.',
        'Defender AI Agents': 'AI agents in the latest Defender snapshot.',
        'Agents Without Sign-in': 'AI agents in the latest Defender snapshot whose authentication needs no sign-in.',
        'Configured Agents': 'Copilot Studio agents in the latest Resource Graph snapshot.',
        'Quarantined Agents': 'Copilot Studio agents quarantined in the latest Resource Graph snapshot.',
        'Agents Shared Tenant-wide': 'Copilot Studio agents shared with the entire tenant in the latest Resource Graph snapshot.',
        'Sessions With Feedback': 'Parsed agent transcript sessions with a thumbs up or down.',
        'Positive Feedback Rate': 'Thumbs up ÷ sessions with feedback, from parsed agent transcripts.',
    }
    for item in measures:
        item['lineageTag'] = tag(MEASURES, item['name'])
        if item['name'] in descriptions:
            item['description'] = descriptions[item['name']]
    return {'name': MEASURES, 'lineageTag': tag(MEASURES),
            'columns': [{'type': 'calculatedTableColumn', 'name': 'Value', 'dataType': 'int64', 'isNameInferred': True,
                         'isDataTypeInferred': True, 'isHidden': True, 'sourceColumn': '[Value]', 'lineageTag': tag(MEASURES, 'Value'),
                         'summarizeBy': 'none'}],
            'partitions': [{'name': MEASURES, 'mode': 'import', 'source': {'type': 'calculated', 'expression': 'ROW("Value", BLANK())'}}],
            'measures': measures}


def relationship(from_table, from_column, to_table, to_column):
    return {'name': tag('rel', from_table, from_column, to_table, to_column), 'fromTable': from_table,
            'fromColumn': from_column, 'toTable': to_table, 'toColumn': to_column}


def relationships():
    rels = []
    for name in FACTS:
        names = {c['name'] for c in OUTPUTS[name]['columns']}
        rels.append(relationship(name, 'PersonId', PERSON_MAP, 'PersonId'))
        rels.append(relationship(name, 'MetricDate', 'Calendar', 'Date'))
        rels += [relationship(name, key, dim, key) for key, dim in DIM_LINKS.items() if key in names]
    rels.append(relationship(PERSON_MAP, 'UPN_Normalized', ORG_TABLE, 'PersonId_Normalized'))
    rels.append(relationship(COPILOT_FEATURE_TABLE, 'PersonId', PERSON_MAP, 'PersonId'))
    rels.append(relationship(COPILOT_FEATURE_TABLE, 'MetricDate', 'Calendar', 'Date'))
    rels.append(relationship(MODEL_FIT, 'PersonId', PERSON_MAP, 'PersonId'))
    rels.append(relationship(MODEL_FIT, 'MetricDate', 'Calendar', 'Date'))
    rels.append(relationship(MODEL_FIT, 'AgentId', 'a365_agent_dim', 'AgentId'))
    rels.append(relationship('agent_sessions', 'primary_agent_schema', 'agent_catalogue', 'agent_schema'))
    # Optional tables take the date filter; M365 activity also takes Org Data by UPN.
    rels.append(relationship('agent_sessions', 'session_start_utc', 'Calendar', 'Date'))
    rels.append(relationship('azure_ai_spend', 'UsageDate', 'Calendar', 'Date'))
    rels.append(relationship('copilot_payg_spend', 'UsageDate', 'Calendar', 'Date'))
    rels.append(relationship('m365_activity_daily', 'ActivityDate', 'Calendar', 'Date'))
    rels.append(relationship('m365_activity_daily', 'UPN_Normalized', ORG_TABLE, 'PersonId_Normalized'))
    return rels


def build_model():
    expressions = [{'name': name, 'kind': 'm', 'lineageTag': tag('param', name),
                    'expression': f'{m_text(value)} meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=true]'}
                   for name, value in PARAMETERS.items()]
    return {
        'compatibilityLevel': 1600,
        'model': {
            'culture': 'en-US',
            'dataAccessOptions': {'legacyRedirects': True, 'returnErrorValuesAsNull': True},
            'defaultPowerBIDataSourceVersion': 'powerBI_V3',
            'sourceQueryCulture': 'en-US',
            'tables': [*output_tables(), calendar_table(), stage_table(), value_table(CAP_TABLE, CAP_COLUMN, CAPS),
                       value_table(SHARE_TABLE, SHARE_COLUMN, SHARES), settings_table(), measures_table()],
            'relationships': relationships(),
            'expressions': expressions,
            'annotations': [{'name': '__PBI_TimeIntelligenceEnabled', 'value': '0'},
                            {'name': 'DataHubApp_Model', 'value': 'A365 Core'}],
        },
    }


def render():
    return json.dumps(build_model(), indent=2, ensure_ascii=False) + '\n'


if __name__ == '__main__':
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    MODEL.write_text(render(), encoding='utf-8', newline='\n')
    print(f'Wrote {MODEL.relative_to(ROOT)}')
