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
from valuelens_core.a365 import LOAD_STATUS, LOAD_STATUS_COLUMNS, OUTPUTS, PERSON_MAP, PERSON_MAP_COLUMNS  # noqa: E402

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
M_TYPES = {'text': 'type text', 'number': 'type number', 'date': 'type date', 'int': 'Int64.Type', 'isodate': 'type date'}
# Field types inside `type table [...]` take bare type names; `type text` there is a parse error.
ROW_TYPES = {'text': 'text', 'number': 'number', 'date': 'date', 'int': 'Int64.Type', 'isodate': 'text'}
BIM_TYPES = {'text': 'string', 'number': 'double', 'date': 'dateTime', 'int': 'int64', 'isodate': 'dateTime'}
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
    'defender_shadow_ai_daily': [('Day', D), ('Window', T), ('Layer', T), ('Tool', T), ('Devices', I), ('Users', I),
                                 ('Events', I)],
    'arg_environments': [('SnapshotDate', D), ('EnvironmentId', T), ('EnvironmentName', T), ('EnvironmentType', T),
                         ('Region', T)],
    'arg_agent_config': [('SnapshotDate', D), ('AgentName', T), ('EnvironmentId', T), ('Authentication', T),
                         ('Orchestration', T), ('Model', T), ('ConnectorCount', I), ('SharedUsers', I)],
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
}
OPTIONAL_UNIQUE = {'agent_catalogue': 'agent_schema'}
FACTS = [name for name, spec in OUTPUTS.items() if spec['kind'] == 'fact']
DIM_LINKS = {'AgentId': 'a365_agent_dim', 'UseCaseId': 'a365_usecase_dim', 'SpendingPolicyId': 'a365_spending_policy_dim',
             'SubSubCategoryID': 'a365_task_taxonomy_dim'}
TAXONOMY = 'a365_task_taxonomy_dim'
# 'Other' and unclassifiable use cases carry no modelled value.
IS_CLASSIFIED = (f"VAR id = '{TAXONOMY}'[SubSubCategoryID]\nVAR d = LOWER('{TAXONOMY}'[Domain])\n"
                 "RETURN NOT ISBLANK(id) && id <> \"00.00.00.00\" && NOT d IN {\"other\", \"unclassifiable\", \"unclassified\"}")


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
    taxonomy = next(t for t in tables if t['name'] == TAXONOMY)
    taxonomy['columns'].append({'type': 'calculated', 'name': 'Is Classified', 'dataType': 'boolean',
                                'expression': IS_CLASSIFIED, 'lineageTag': tag(TAXONOMY, 'Is Classified'),
                                'summarizeBy': 'none'})
    tables.append(lakehouse_table(PERSON_MAP, PERSON_MAP, [(c, 'date' if c in dates else 'text') for c in PERSON_MAP_COLUMNS],
                                  hidden={'PersonId', 'PeopleHistoricalId', 'UPN_Normalized'}, unique='PersonId'))
    kinds = {'RowCount': 'int', 'MinDate': 'date', 'MaxDate': 'date'}
    tables.append(lakehouse_table(LOAD_STATUS, LOAD_STATUS, [(c, kinds.get(c, 'text')) for c in LOAD_STATUS_COLUMNS]))
    tables.append(lakehouse_table(ORG_TABLE, 'copilot_org_data', [(c, 'text') for c in ORG_COLUMNS],
                                  hidden={'PersonId_Normalized'}, unique='PersonId_Normalized'))
    tables += [lakehouse_table(name, name, columns, unique=OPTIONAL_UNIQUE.get(name)) for name, columns in OPTIONAL.items()]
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


def taxonomy_value(row_table, key, column):
    return f"LOOKUPVALUE('{TAXONOMY}'[{column}], '{TAXONOMY}'[SubSubCategoryID], '{row_table}'[{key}])"


def export_usecase_hours(u, wage=False):
    """Agent 365 export use cases carry sessions only: sessions x HumanMinutes / 60 x AIMax_AllAgents (x wage).

    Minutes and AI share come from the use-case metadata or, failing that, the task taxonomy.
    Counting every session as completed makes this an upper bound.
    """
    minutes = f"COALESCE(RELATED('a365_usecase_dim'[HumanMinutesPerUseCase]), {taxonomy_value(u, 'UseCaseId', 'HumanMinutesPerUseCase')})"
    ai_max = f"COALESCE({taxonomy_value(u, 'UseCaseId', 'AIMaxPerUseCase_AllAgents')}, 1)"
    row = f"'{u}'[UseCaseAttributedSessions] * {minutes} / 60 * {ai_max}"
    if wage:
        row += (f"\n    * COALESCE(RELATED('a365_usecase_dim'[HourlyWagePerUseCase]),"
                f" {taxonomy_value(u, 'UseCaseId', 'HourlyWagePerUseCase')}, [Hourly Rate Value])")
    return f"SUMX('{u}', {row})"


def measure_specs():
    m, a, b, u = 'a365_m365_person_week', 'a365_agent_person_day', 'a365_agent_billed_day', 'a365_agent_usecase_person_day'
    c, s, g = 'a365_cowork_person_day', 'a365_consumption_person_day', 'a365_github_person_day'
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
        ('Agents', 'Use Case Hours Saved', u, export_usecase_hours(u), '#,0.0'),
        ('Agents', 'Use Case Value', u, export_usecase_hours(u, wage=True), '#,0'),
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
        *usecase_measure_specs(),
    ]
    return rows


def usecase_measure_specs():
    """Agent 365 use-case measures. Sessions are session x use-case occurrences, not distinct sessions.

    Modelled hours come from the taxonomy. Agents: TaskCompletions x HumanMinutesPerUseCase / 60 x
    AIMaxPerUseCase_AllAgents; Cowork: SuccessRate x HumanMinutesPerUseCase / 60 x AIMaxPerUseCase_Cowork.
    Value is hours x HourlyWagePerUseCase. Agent measures use the first source with data: the session-level
    impact table, then the daily activity view, then the Agent 365 export (a365_agent_usecase_person_day).
    """
    av, ai, cu, tx = 'a365_usecase_activity_day', 'a365_agent_impact_session', 'a365_cowork_usecase_day', TAXONOMY
    u = 'a365_agent_usecase_person_day'
    hours = (f"'{cu}'[SuccessRate] * RELATED('{tx}'[HumanMinutesPerUseCase]) / 60"
             f" * RELATED('{tx}'[AIMaxPerUseCase_Cowork])")
    agent_av = f"'{av}'[SourceDataset] = \"A365CategoryImpact\""

    def agent_hours(table, completions):
        return (f"'{table}'[{completions}] * RELATED('{tx}'[HumanMinutesPerUseCase]) / 60"
                f" * RELATED('{tx}'[AIMaxPerUseCase_AllAgents])")
    wage = f" * RELATED('{tx}'[HourlyWagePerUseCase])"
    return [
        ('Use cases', 'Agent Use Case Sessions', [
            (ai, f"COALESCE(SUM('{ai}'[AgentSessions]), COUNTROWS('{ai}'))"),
            (u, f"SUM('{u}'[UseCaseAttributedSessions])")], '#,0'),
        ('Use cases', 'Agent Use Case Users', [
            (ai, f"DISTINCTCOUNTNOBLANK('{ai}'[PersonId])"),
            (av, f"CALCULATE(DISTINCTCOUNTNOBLANK('{av}'[PersonId]), {agent_av})"),
            (u, f"DISTINCTCOUNTNOBLANK('{u}'[PersonId])")], '#,0'),
        ('Use cases', 'Agent Task Completion Rate', ai,
         f"COALESCE(DIVIDE(SUM('{ai}'[AgentTaskCompletions]), SUM('{ai}'[AgentTaskEvaluations])),\n"
         f"    CALCULATE(DIVIDE(SUM('{av}'[TaskCompletions]), SUM('{av}'[TaskEvaluations])), '{av}'[SourceDataset] = \"A365CategoryImpact\"))",
         '0.0%'),
        ('Use cases', 'Agent Assisted Hours (Use Cases)', [
            (ai, f"SUM('{ai}'[AgentAssistedHours])"),
            (ai, f"SUMX('{ai}', {agent_hours(ai, 'AgentTaskCompletions')})"),
            (av, f"CALCULATE(SUMX('{av}', {agent_hours(av, 'TaskCompletions')}), {agent_av})"),
            (u, export_usecase_hours(u))], '#,0.0'),
        ('Use cases', 'Agent Assisted Value (Use Cases)', [
            (ai, f"SUM('{ai}'[AgentAssistedValue])"),
            (ai, f"SUMX('{ai}', {agent_hours(ai, 'AgentTaskCompletions')}{wage})"),
            (av, f"CALCULATE(SUMX('{av}', {agent_hours(av, 'TaskCompletions')}{wage}), {agent_av})"),
            (u, export_usecase_hours(u, wage=True))], '#,0'),
        ('Use cases', 'Cowork Use Case Sessions', cu,
         f"COALESCE(SUM('{cu}'[UseCaseSessions]), DISTINCTCOUNTNOBLANK('{cu}'[SessionId]))", '#,0'),
        ('Use cases', 'Cowork Use Case Users', cu, f"DISTINCTCOUNTNOBLANK('{cu}'[PersonId])", '#,0'),
        ('Use cases', 'Cowork Task Success Rate', cu,
         f"DIVIDE(SUM('{cu}'[SuccessRate]), COALESCE(SUM('{cu}'[UseCaseSessions]), COUNTROWS('{cu}')))", '0.0%'),
        ('Use cases', 'Cowork Use Case Credits', cu, f"SUM('{cu}'[UseCaseBillableConsumedQuantity])", '#,0'),
        ('Use cases', 'Cowork Use Case Cost', cu, f"SUM('{cu}'[UseCaseCostInUSD])", '#,0.00'),
        ('Use cases', 'Cowork Assisted Hours (Use Cases)', cu, f"SUMX('{cu}', {hours})", '#,0.0'),
        ('Use cases', 'Cowork Assisted Value (Use Cases)', cu,
         f"SUMX('{cu}', {hours} * RELATED('{tx}'[HourlyWagePerUseCase]))", '#,0'),
        ('Use cases', 'Use Case Completion Rate', av,
         f"DIVIDE(SUM('{av}'[TaskCompletions]), SUM('{av}'[TaskEvaluations]))", '0.0%'),
    ]


def ratio_specs():
    """Ratios of guarded measures, so they inherit the minimum group size."""
    return [
        ('Copilot', 'Copilot Usage Rate', 'DIVIDE([Copilot Active Users], [Copilot Enabled Users])', '0.0%'),
        ('Copilot', 'Assisted Hours per Active User', 'DIVIDE([Copilot Assisted Hours], [Copilot Active Users])', '#,0.0'),
        ('Agents', 'Agent Sessions per User', 'DIVIDE([Agent Sessions], [Agent Users])', '#,0.0'),
        ('Agents', 'Cost per Agent Session', 'DIVIDE([Agent Cost], [Billed Agent Sessions])', '#,0.000'),
        ('Agents', 'Hours Saved per Use Case Session', 'DIVIDE([Use Case Hours Saved], [Use Case Sessions])', '#,0.00'),
        ('Cowork', 'Cowork Tasks per User', 'DIVIDE([Cowork Tasks Completed], [Cowork Active Users])', '#,0.0'),
        ('Cowork', 'Cowork Cost per Task', 'DIVIDE([Cowork Cost], [Cowork Tasks Completed])', '#,0.00'),
        ('Use cases', 'Cowork Cost per Use Case Session',
         'DIVIDE([Cowork Use Case Cost], [Cowork Use Case Sessions])', '#,0.000'),
        ('Use cases', 'Cowork Hours Saved per Use Case Session',
         'DIVIDE([Cowork Assisted Hours (Use Cases)], [Cowork Use Case Sessions])', '#,0.00'),
        ('Consumption', 'Credits per User', 'DIVIDE([Credits Used], [Credit Users])', '#,0'),
        ('Consumption', 'Cost per Credit User', 'DIVIDE([Credits Cost (USD)], [Credit Users])', '#,0.00'),
        ('Consumption', 'Blended Credit Rate', 'DIVIDE([Credits Cost (USD)], [Credits Used])', '#,0.0000'),
        ('GitHub', 'GitHub Cost per User', 'DIVIDE([GitHub Copilot Cost], [GitHub Copilot Users])', '#,0.00'),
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
    """Measures over optional-module tables; blank when the module isn't installed."""
    tokens = "'azure_ai_tokens'[Metric] IN {\"InputTokens\", \"OutputTokens\"}"
    return [
        ('Azure AI', 'Azure AI Cost', "SUM('azure_ai_spend'[Cost])", '#,0.00'),
        ('Azure AI', 'Azure AI Tokens', f"CALCULATE(SUM('azure_ai_tokens'[Value]), {tokens})", '#,0'),
        ('Azure AI', 'Foundry Resources', "DISTINCTCOUNT('arg_foundry_resources'[ResourceId])", '#,0'),
        ('Copilot Studio', 'Studio Credits Used',
         "SUM('studio_tenant_daily'[prepaid_consumed]) + SUM('studio_tenant_daily'[payg_consumed])", '#,0'),
        ('Copilot Studio', 'Studio Credits Entitled', "SUM('studio_tenant_daily'[entitled_quantity])", '#,0'),
        ('Copilot Studio', 'Studio Agent Billed Credits', "SUM('studio_agent'[billed_credit])", '#,0'),
        ('Governance', 'Defender AI Agents', "DISTINCTCOUNT('defender_ai_agents'[AgentId])", '#,0'),
        ('Governance', 'Shadow AI Tools', "DISTINCTCOUNT('defender_shadow_ai_daily'[Tool])", '#,0'),
        ('Governance', 'Shadow AI Events', "SUM('defender_shadow_ai_daily'[Events])", '#,0'),
        ('Governance', 'Power Platform Environments', "DISTINCTCOUNT('arg_environments'[EnvironmentId])", '#,0'),
        ('Governance', 'Configured Agents', "DISTINCTCOUNT('arg_agent_config'[AgentName])", '#,0'),
        ('Governance', 'Registered Agents', "COUNTROWS('agents_365')", '#,0'),
        ('Agent Evaluator', 'Evaluated Sessions', "COUNTROWS('agent_sessions')", '#,0'),
        ('Agent Evaluator', 'Session Error Rate',
         "DIVIDE(CALCULATE(COUNTROWS('agent_sessions'), 'agent_sessions'[error_count] > 0), COUNTROWS('agent_sessions'))", '0.0%'),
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
    measures += [
        {'name': 'People Linked to Org Data', 'displayFolder': 'Data quality', 'formatString': '0.0%',
         'expression': f"DIVIDE(CALCULATE(COUNTROWS('{PERSON_MAP}'), NOT ISBLANK('{PERSON_MAP}'[UPN_Normalized])), COUNTROWS('{PERSON_MAP}'))"},
        {'name': 'Last Loaded', 'displayFolder': 'Data quality', 'expression': f"MAX('{LOAD_STATUS}'[LoadedAt])"},
    ]
    measures += [{'name': name, 'expression': value, 'formatString': fmt, 'displayFolder': f'Optional\\{folder}'}
                 for folder, name, value, fmt in optional_measure_specs()]
    descriptions = {
        'Credit Policies': 'Distinct nonblank spending policies observed in the selected Consumption Insights rows.',
        'Credit Users With a Limit': 'Distinct credit-consuming people with a positive recorded user limit. A person is counted once across policies, services and dates. Blank when no qualifying people are observed.',
        'Credit Users With Observed Exceedance': 'Distinct people whose selected-service credits on at least one day and spending policy exceed its recorded positive user limit. Uses the latest policy metadata, not historical limits. This is an observed comparison, not a policy breach or remaining allowance: reset cadence is not supplied. Blank when no qualifying limits are observed.',
        'Blended Credit Rate': 'Consumption Insights cost in USD divided by its credits in the same context. An observed effective rate, not a contract price. Never includes agent-billed, Cowork activity or Studio totals again.',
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
    rels.append(relationship('agent_sessions', 'primary_agent_schema', 'agent_catalogue', 'agent_schema'))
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
            'tables': [*output_tables(), calendar_table(), stage_table(), settings_table(), measures_table()],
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
