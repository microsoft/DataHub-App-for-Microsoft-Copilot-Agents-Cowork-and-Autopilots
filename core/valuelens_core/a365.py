"""A365 Core: Agent 365 Business Analytics exports to DataHub App tables (pure Python).

A Fabric Dataflow Gen2 lands each Viva Insights export table as text in `a365_raw_*`. The
A365 Core notebook embeds this module and applies the same plans in Spark. EXPORTS is the source
of truth for the raw tables and connector table names; the installer's dataflow generator must
match it (tests check this).
"""
from __future__ import annotations

import re
from datetime import date

EXPORTS = {
    'm365': {'label': 'Microsoft 365 Copilot', 'required': True,
             'tables': [('a365_raw_m365_person', None)]},
    'agent365': {'label': 'Agent 365', 'required': True, 'tables': [
        ('a365_raw_agent_activity', 'PersonAgentActivityMetrics'),
        ('a365_raw_agent_billed', 'AgentUserBilledMetrics'),
        ('a365_raw_agent_resource_billed', 'AgentResourceBilledMetrics'),
        ('a365_raw_agent_usecase', 'AgentUseCaseMetrics'),
        ('a365_raw_agent_people', 'PeopleMetadata'),
        ('a365_raw_agent_meta', 'AgentMetadata'),
        ('a365_raw_usecase_meta', 'AgentUseCaseMetadata'),
    ]},
    'cowork': {'label': 'Copilot Cowork', 'required': False, 'tables': [
        ('a365_raw_cowork_activity', 'PersonCoworkActivityMetrics'),
        ('a365_raw_cowork_people', 'PeopleMetaData'),
    ]},
    'consumption': {'label': 'Consumption Insights', 'required': False, 'tables': [
        ('a365_raw_credits', 'PersonServiceCreditsMetrics'),
        ('a365_raw_credits_people', 'PeopleMetaData'),
        ('a365_raw_spending_policy', 'SpendingPolicyMetadata'),
    ]},
    'github': {'label': 'GitHub Copilot', 'required': False, 'tables': [
        ('a365_raw_github_activity', 'GitHubCopilotDailyExportData_GitHubCopilotActivity'),
        ('a365_raw_github_people', 'GitHubCopilotDailyExportData_HR'),
    ]},
    # One row per person, session and day: millions of rows. The notebook rolls them up (a365_session_cost_day).
    'sessions': {'label': 'Consumption Insights (session level)', 'required': False, 'tables': [
        ('a365_raw_sessions', 'PersonSessionCreditsMetrics'),
    ]},
}

PEOPLE_TABLES = ['a365_raw_agent_people', 'a365_raw_cowork_people', 'a365_raw_credits_people', 'a365_raw_github_people']
PERSON_MAP = 'a365_person_map'
LOAD_STATUS = 'a365_load_status'
PERSON_MAP_COLUMNS = ['PersonId', 'PeopleHistoricalId', 'UPN_Normalized', 'MatchMethod', 'Organization',
                      'FunctionType', 'IsCopilotLicensed', 'FirstSeen', 'LastSeen']
LOAD_STATUS_COLUMNS = ['TableName', 'Source', 'Status', 'RowCount', 'MinDate', 'MaxDate', 'LoadedAt', 'Detail']

# Agent creator fields identify people; keep them only when the customer chose identified export.
IDENTITY_COLUMNS = {'creatorname', 'creatorupn', 'creatoremail', 'creatorid', 'createdby', 'ownername', 'owneremail', 'ownerupn'}
UPN_COLUMNS = {'userprincipalname', 'upn', 'personupn', 'email', 'personemail'}


def _col(name, kind, *aliases):
    return {'name': name, 'kind': kind, 'aliases': list(aliases)}


# Some single-table exports (identified Cowork) carry EntraId instead of PersonId.
_PERSON = [_col('PersonId', 'text', 'EntraId', 'EntraObjectId'), _col('PeopleHistoricalId', 'text')]

# Declared columns always exist in the output (null when the export lacks them), so the model can
# rely on them. Other columns pass through, numeric when every value is, otherwise text; outputs with an
# 'aggregate' spec keep only their declared columns, rolled up to their keys.
OUTPUTS = {
    'a365_m365_person_week': {
        'source': 'a365_raw_m365_person', 'kind': 'fact', 'keys': ['PersonId', 'MetricDate'],
        'columns': [*_PERSON, _col('MetricDate', 'date'), _col('Organization', 'text'), _col('FunctionType', 'text'),
                    _col('Copilot_assisted_hours', 'number'), _col('Total_Copilot_actions_taken', 'number'),
                    _col('Total_Copilot_active_days', 'number'), _col('Total_Copilot_enabled_days', 'number'),
                    _col('Copilot_Chat_prompts_submitted', 'number'),
                    _col('Meeting_hours_recapped_by_Copilot', 'number')]},
    'a365_agent_person_day': {
        'source': 'a365_raw_agent_activity', 'kind': 'fact', 'keys': ['PersonId', 'AgentId', 'MetricDate'],
        'columns': [*_PERSON, _col('AgentId', 'text'), _col('MetricDate', 'date'),
                    _col('Conversational_agent_sessions', 'number')]},
    'a365_agent_billed_day': {
        'source': 'a365_raw_agent_billed', 'kind': 'fact',
        'keys': ['PersonId', 'AgentId', 'MetricDate', 'ServiceName', 'Model'],
        'columns': [*_PERSON, _col('AgentId', 'text'), _col('MetricDate', 'date'), _col('ServiceName', 'text'),
                    _col('Model', 'text'), _col('Cost', 'number'), _col('CreditsUsed', 'number'),
                    _col('AgentSessions', 'number')]},
    'a365_agent_usecase_person_day': {
        'source': 'a365_raw_agent_usecase', 'kind': 'fact', 'keys': ['PersonId', 'AgentId', 'UseCaseId', 'MetricDate'],
        'columns': [*_PERSON, _col('AgentId', 'text'), _col('UseCaseId', 'text'), _col('MetricDate', 'date'),
                    _col('UseCaseAttributedSessions', 'number')]},
    'a365_cowork_person_day': {
        'source': 'a365_raw_cowork_activity', 'kind': 'fact', 'keys': ['PersonId', 'MetricDate'],
        'columns': [*_PERSON, _col('MetricDate', 'date'),
                    _col('Cowork_AI_credits_consumed', 'number', 'Cowork_AI_credits_consumed_Cowork_value'),
                    _col('Cowork_tasks_completed', 'number'), _col('Cowork_tasks_with_output', 'number'),
                    _col('Cowork_tasks_with_plugin_usage', 'number'), _col('Cowork_tasks_with_skill_usage', 'number'),
                    _col('Cowork_user_initiated_tasks', 'number'),
                    _col('Cowork_scheduled_tasks', 'number'), _col('Cowork_total_cost', 'number'),
                    _col('Is_active_in_Microsoft_365_Copilot_Cowork', 'number')]},
    'a365_consumption_person_day': {
        'source': 'a365_raw_credits', 'kind': 'fact', 'keys': ['PersonId', 'ServiceId', 'SpendingPolicyId', 'MetricDate'],
        'columns': [*_PERSON, _col('ServiceId', 'text'), _col('ServiceName', 'text'), _col('SpendingPolicyId', 'text'),
                    _col('MetricDate', 'date'), _col('Cost_in_USD', 'number'), _col('Session_count', 'number'),
                    _col('Total_Copilot_Credits_used', 'number')]},
    'a365_github_person_day': {
        'source': 'a365_raw_github_activity', 'kind': 'fact', 'keys': ['PersonId', 'MetricDate'],
        'columns': [*_PERSON, _col('MetricDate', 'date'), _col('Code_completions_suggested', 'number'),
                    _col('Code_completions_accepted', 'number'), _col('User_initiated_chat_requests', 'number'),
                    _col('Agent_adoption', 'number'), _col('Total_GitHub_AI_Credits_used', 'number'),
                    _col('Cost', 'number'), _col('AI_adoption_phase', 'text')]},
    # The session-level export rolled up to person, day, service, policy, agent, environment and resource.
    # AgentEntraId is the Agent 365 AgentId. Non-billable credits are included in a licence or plan.
    'a365_session_cost_day': {
        'source': 'a365_raw_sessions', 'kind': 'fact',
        'keys': ['PersonId', 'MetricDate', 'ServiceId', 'SpendingPolicyId', 'AgentId', 'EnvironmentId', 'ResourceId'],
        'aggregate': {'count': {'Sessions': 'SessionId'},
                      'sum': ['TotalCreditsConsumed', 'BillableCreditsConsumed', 'NonBillableCreditsConsumed',
                              'OverageCreditsConsumed', 'CostInUSD']},
        'columns': [*_PERSON, _col('MetricDate', 'date'), _col('ServiceId', 'text'), _col('ServiceName', 'text'),
                    _col('SpendingPolicyId', 'text'), _col('AgentId', 'text', 'AgentEntraId'),
                    _col('AgentBlueprintId', 'text'), _col('EnvironmentId', 'text'), _col('ResourceId', 'text'),
                    _col('Sessions', 'number'), _col('TotalCreditsConsumed', 'number'),
                    _col('BillableCreditsConsumed', 'number'), _col('NonBillableCreditsConsumed', 'number'),
                    _col('OverageCreditsConsumed', 'number'), _col('CostInUSD', 'number', 'Cost_in_USD')]},
    'a365_agent_dim': {
        'source': 'a365_raw_agent_meta', 'kind': 'dim', 'keys': ['AgentId'],
        'columns': [_col('AgentId', 'text'), _col('AgentName', 'text', 'Name'), _col('CreatorType', 'text'),
                    _col('PublishingSource', 'text'), _col('Version', 'text'), _col('Description', 'text')]},
    # The Agent 365 use-case taxonomy: Domain > Category > Subcategory > use case.
    'a365_usecase_dim': {
        'source': 'a365_raw_usecase_meta', 'kind': 'dim', 'keys': ['UseCaseId'],
        'columns': [_col('UseCaseId', 'text'), _col('UseCaseName', 'text', 'UseCase'),
                    _col('Domain', 'text', 'DomainName'), _col('Category', 'text', 'CategoryName'),
                    _col('Subcategory', 'text', 'SubCategoryName', 'SubcategoryName')]},
    'a365_spending_policy_dim': {
        'source': 'a365_raw_spending_policy', 'kind': 'dim', 'keys': ['SpendingPolicyId'],
        'columns': [_col('SpendingPolicyId', 'text'), _col('SpendingPolicyName', 'text', 'Name', 'PolicyName'),
                    _col('Status', 'text'), _col('PlanLimit', 'number'), _col('UserLimit', 'number'),
                    _col('IncludedServices', 'text')]},
}

_PEOPLE_ALIASES = {
    'PeopleHistoricalId': ['PeopleHistoricalId'],
    'PersonId': ['PersonId', 'EntraId', 'EntraObjectId'],
    'Organization': ['Organization', 'Organisation'],
    'FunctionType': ['FunctionType'],
    'IsCopilotLicensed': ['IsCopilotLicensed', 'CopilotLicensed', 'IsLicensed'],
}


def sanitise(name):
    """A Lakehouse-safe column name; the dataflow's M does the same."""
    return '_'.join(re.sub(r'[^A-Za-z0-9_]+', ' ', str(name)).split())


def norm(name):
    """Comparison key: lower-case letters and digits only, so renamed punctuation still matches."""
    return re.sub(r'[^a-z0-9]', '', str(name).lower())


def raw_tables(exports=None):
    """(raw table, connector table name, export id) for the chosen exports, in EXPORTS order."""
    return [(raw, connector, key) for key, spec in EXPORTS.items()
            if exports is None or key in exports for raw, connector in spec['tables']]


def plan_columns(output):
    """The declared columns a plan reads: an aggregated output reads each counted column's source instead."""
    spec = OUTPUTS[output]
    counts = spec.get('aggregate', {}).get('count', {})
    return [c for c in spec['columns'] if c['name'] not in counts] + [_col(src, 'text') for src in counts.values()]


def column_plan(output, raw_columns, identified=False):
    """How to build an output table from its raw table's columns.

    Returns a list of {name, source, kind}; source is None when the raw table lacks a declared
    column, and kind 'infer' means numeric when every value casts, otherwise text. Aggregated
    outputs keep only their declared columns.
    """
    spec = OUTPUTS[output]
    by_norm = {}
    for raw in raw_columns:
        by_norm.setdefault(norm(raw), raw)
    used, plan = set(), []
    for col in plan_columns(output):
        source = next((by_norm[norm(a)] for a in [col['name'], *col['aliases']] if norm(a) in by_norm), None)
        if source is not None:
            used.add(source)
        plan.append({'name': col['name'], 'source': source, 'kind': col['kind']})
    if 'aggregate' in spec:
        return plan
    names = {p['name'].lower() for p in plan}
    for raw in raw_columns:
        if raw in used or (not identified and norm(raw) in IDENTITY_COLUMNS):
            continue
        base = sanitise(raw) or 'Column'
        name, n = base, 2
        while name.lower() in names:
            name, n = f'{base}_{n}', n + 1
        names.add(name.lower())
        plan.append({'name': name, 'source': raw, 'kind': 'infer'})
    return plan


def reconcile_kinds(plan, existing):
    """Inferred columns keep the type an existing table already has, so history merges don't fail.

    `existing` maps column name to 'text', 'number' or 'date'.
    """
    lower = {k.lower(): v for k, v in (existing or {}).items()}
    return [dict(p, kind=lower[p['name'].lower()]) if p['kind'] == 'infer' and p['name'].lower() in lower else p
            for p in plan]


def to_number(value):
    """Float, or None for blanks; true/false count as 1/0. Raises ValueError for other text."""
    if value is None:
        return None
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    if not text:
        return None
    if text.lower() in ('true', 'false'):
        return 1.0 if text.lower() == 'true' else 0.0
    return float(text)


def is_number(value):
    try:
        to_number(value)
        return True
    except ValueError:
        return False


def to_date(value):
    """ISO date from the first ten characters (the dataflow writes yyyy-MM-dd), else None."""
    if value is None or value == '':
        return None
    if isinstance(value, date):
        return value if type(value) is date else value.date()
    try:
        return date.fromisoformat(str(value).strip()[:10])
    except ValueError:
        return None


def _text(value):
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def apply_plan(output, plan, rows):
    """Pure-row version of the notebook's Spark transform (used by tests and small loads)."""
    spec = OUTPUTS[output]
    resolved = []
    for p in plan:
        kind = p['kind']
        if kind == 'infer':
            values = [r.get(p['source']) for r in rows]
            kind = 'number' if all(is_number(v) for v in values) and any(_text(v) for v in values) else 'text'
        resolved.append(dict(p, kind=kind))
    convert = {'text': _text, 'number': to_number, 'date': to_date}
    out = {}
    records = []
    for row in rows:
        record = {p['name']: convert[p['kind']](row.get(p['source'])) if p['source'] else None for p in resolved}
        key = tuple(record[k] for k in spec['keys'])
        if record[spec['keys'][0]] is None or (spec['kind'] == 'fact' and record['MetricDate'] is None):
            continue
        out[key] = record
        records.append(record)
    if 'aggregate' in spec:
        return resolved, aggregate_rows(output, records)
    return resolved, list(out.values())


def aggregate_rows(output, records):
    """Roll typed rows up to the output's keys: sums, distinct counts, and the largest value of other columns."""
    spec = OUTPUTS[output]
    agg = spec['aggregate']
    counts, sums, keys = agg.get('count', {}), set(agg.get('sum', [])), spec['keys']
    names = [c['name'] for c in spec['columns']]
    groups = {}
    for r in records:
        g = groups.setdefault(tuple(r.get(k) for k in keys),
                              ({n: r.get(n) if n in keys else None for n in names}, {n: set() for n in counts}))
        row, seen = g
        for n in names:
            v = r.get(n)
            if n in keys or n in counts or v is None:
                continue
            row[n] = (row[n] or 0.0) + v if n in sums else (v if row[n] is None or v > row[n] else row[n])
        for n, src in counts.items():
            if r.get(src) is not None:
                seen[n].add(r[src])
    result = []
    for row, seen in groups.values():
        for n, values in seen.items():
            row[n] = float(len(values))
        result.append(row)
    return result


def merge_history(existing, snapshot, date_column='MetricDate'):
    """Replace the dates the snapshot holds and keep older history (exports cover a rolling window)."""
    dates = {r[date_column] for r in snapshot}
    return [r for r in existing if r[date_column] not in dates] + list(snapshot)


def _pick(row, field):
    keys = {norm(k): k for k in row}
    for alias in _PEOPLE_ALIASES.get(field, [field]):
        if norm(alias) in keys:
            return _text(row[keys[norm(alias)]])
    return None


def _upn(row):
    for k, v in row.items():
        if norm(k) in UPN_COLUMNS and _text(v) and '@' in str(v):
            return str(v).strip().lower()
    return None


def is_flag_set(value):
    """True for licence-style flags such as True, 1, 'true' or 'Yes'."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value > 0
    return str(value or '').strip().lower() in ('true', '1', 'yes', 'y')


def build_person_map(sightings, people=(), identified=False):
    """One row per export PersonId, linked to org data by UPN where the export allows it.

    `sightings` are per (PersonId, PeopleHistoricalId) rows with FirstSeen, LastSeen and any of
    Organization, FunctionType, IsCopilotLicensed (from the M365 export's Copilot_Enabled_User) and a
    UPN column; `people` are the exports' people-metadata rows.
    """
    by_hid, by_pid = {}, {}
    for row in people:
        hid, pid = _pick(row, 'PeopleHistoricalId'), _pick(row, 'PersonId')
        attrs = {f: _pick(row, f) for f in ('Organization', 'FunctionType', 'IsCopilotLicensed')}
        for index, key in ((by_hid, hid), (by_pid, pid)):
            if key:
                current = index.setdefault(key, {})
                for f, v in attrs.items():
                    if v is not None and current.get(f) is None:
                        current[f] = v
    persons = {}
    for row in sightings:
        pid = _text(row.get('PersonId'))
        if not pid:
            continue
        first, last = to_date(row.get('FirstSeen')), to_date(row.get('LastSeen'))
        p = persons.setdefault(pid, {'PersonId': pid, 'PeopleHistoricalId': None, '_hid_seen': None,
                                     'UPN_Normalized': None, 'Organization': None, 'FunctionType': None,
                                     'IsCopilotLicensed': None, 'FirstSeen': None, 'LastSeen': None})
        hid = _text(row.get('PeopleHistoricalId'))
        if hid and (p['_hid_seen'] is None or (last and last >= p['_hid_seen'])):
            p['PeopleHistoricalId'], p['_hid_seen'] = hid, last or p['_hid_seen'] or date.min
        if first and (p['FirstSeen'] is None or first < p['FirstSeen']):
            p['FirstSeen'] = first
        if last and (p['LastSeen'] is None or last > p['LastSeen']):
            p['LastSeen'] = last
        for f in ('Organization', 'FunctionType'):
            if p[f] is None:
                p[f] = _text(row.get(f))
        if is_flag_set(row.get('IsCopilotLicensed')):
            p['IsCopilotLicensed'] = 'true'
        p['UPN_Normalized'] = p['UPN_Normalized'] or _upn(row)
    result = []
    for pid in sorted(persons):
        p = persons[pid]
        p.pop('_hid_seen')
        meta = by_hid.get(p['PeopleHistoricalId'] or '') or by_pid.get(pid) or {}
        for f in ('Organization', 'FunctionType', 'IsCopilotLicensed'):
            if p[f] is None:
                p[f] = meta.get(f)
        if p['UPN_Normalized'] is None and identified and '@' in pid:
            p['UPN_Normalized'] = pid.lower()
        p['MatchMethod'] = 'identified' if p['UPN_Normalized'] else 'export_attributes'
        result.append({c: p[c] for c in PERSON_MAP_COLUMNS})
    return result

# --- Interaction synthesis -------------------------------------------------------------------
# The DataHub App report's interaction table was built for audit logs: one row per Copilot prompt.
# Viva exports carry counts, not events, so each counted activity becomes one audit-shaped row with
# its derived columns precomputed. Threads and days are modelled; the activities are the export's own:
# Copilot rows are its feature activities, agent rows its use cases, Cowork rows its completed tasks.

INTERACTIONS = 'a365_copilot_interactions'
INTERACTION_COLUMNS = [
    ('Source', 'text'), ('Audit_UserId', 'text'), ('PeopleHistoricalId', 'text'), ('CreationDate', 'timestamp'),
    ('InteractionDate', 'date'), ('ActivityDate', 'date'), ('WeekStart', 'date'), ('MonthStart', 'date'),
    ('AppHost', 'text'), ('AppHost_Norm', 'text'), ('Thread_Key', 'long'), ('Message_Key', 'long'),
    ('Message_isPrompt', 'text'), ('AgentId', 'text'), ('AgentName', 'text'), ('Agent_LinkID', 'text'),
    ('Agent_Type', 'text'), ('Is_Agent_Activity', 'bool'), ('AccessedResource_Type', 'text'),
    ('Behavior_Enriched_Full', 'text'), ('Value_Outcome', 'text'), ('Usage_Mode', 'text'), ('Expertise_Role', 'text'),
    ('License_Status', 'text'), ('Environment', 'text'), ('AI_Model', 'text'), ('Is_Cowork', 'bool'),
    ('Agent_Filter_Normalized', 'text'), ('Work_Weight_Grade', 'text'), ('Work_Weight_Grade_Sort', 'long'),
    ('Cowork_Task_Category', 'text'), ('Task_Breakdown_Category', 'text'), ('Task_Breakdown_Group', 'text'),
    ('Is_Prompt_Row', 'bool'), ('Is_Observed_Prompt', 'bool'), ('Is_Usage_Row', 'bool'),
    ('Task_Engagement_Mode', 'text'), ('Session_Model_Tier', 'text'), ('Session_Model_Tier_Sort', 'long'),
    ('Expertise_Role_All_Cohorts', 'text'), ('Organization', 'text'), ('FunctionType', 'text'),
    ('UseCase_Id', 'text'), ('UseCase_Name', 'text'), ('UseCase_Domain', 'text'), ('UseCase_Category', 'text'),
    ('UseCase_Subcategory', 'text'), ('Meeting_Hours', 'number'), ('A365_Assisted_Hours', 'number'),
]

# --- Value method ----------------------------------------------------------------------------
# Copilot: each feature action and Copilot Chat prompt takes the researched minutes of the task it stands in
#   for (COPILOT_BANDS: Low / Typical / High by effort scenario). Meeting recaps and summaries carry the meeting
#   hours they recapped. The export's Copilot_assisted_hours (6 minutes an action) stays as Microsoft's figure.
# Agents and Cowork: Agent 365's own method, per use case. Hours = completed tasks x human minutes per use case
#   / 60 x AI contribution; value = hours x the use case's hourly wage. The exports carry neither the minutes nor
#   completion, so scripts/Pull-A365-UseCase-Value.py reads them from Agent 365 into USECASE_VALUE. Each agent
#   session and Cowork task row carries its hours in A365_Assisted_Hours. There is no default: without
#   USECASE_VALUE they are blank.
COPILOT_MINUTES = 6
COPILOT_SOURCE = "Microsoft WorkLab: how Copilot assisted hours are counted"
COPILOT_URL = 'https://www.microsoft.com/en-us/worklab/how-we-measure-the-value-of-ai-at-work'
A365_SOURCE = 'Microsoft Agent 365: minutes, AI contribution and completion per use case'
A365_URL = 'https://learn.microsoft.com/microsoft-agent-365/business-analytics/reference/ai-value'

USECASE_VALUE = 'a365_usecase_value'
USECASE_VALUE_FILE = 'Files/a365_usecase/a365_usecase_value.csv'
USECASE_VALUE_COLUMNS = [
    ('UseCaseId', 'text'), ('UseCaseName', 'text'), ('Domain', 'text'), ('Category', 'text'),
    ('Subcategory', 'text'), ('HumanMinutes', 'number'), ('AIMaxAgents', 'number'), ('AIMaxCowork', 'number'),
    ('HourlyWage', 'number'), ('AgentSessions', 'number'), ('AgentCompletions', 'number'),
    ('CompletionRate', 'number'), ('CompletionSource', 'text'), ('AgentHoursPerSession', 'number'),
    ('AgentValuePerSession', 'number'), ('CoworkTasks', 'number'), ('CoworkHoursPerTask', 'number'),
    ('CoworkValuePerTask', 'number'),
]

# Researched time bands (docs/METHODOLOGY.md appendix): band -> (low, typical, high, confidence, source, URL).
_MGI = ('McKinsey Global Institute (2012)',
        'https://www.mckinsey.com/industries/technology-media-and-telecommunications/our-insights/the-social-economy')
_NOY = ('Noy & Zhang (Science 2023)', 'https://www.science.org/doi/10.1126/science.adh2586')
_HBS = ("Dell'Acqua et al. (HBS Working Paper 24-013, 2023)",
        'https://aiinstitute.hbs.edu/navigating-the-jagged-technological-frontier/')
TIME_BANDS = {
    'Email Thread Summary': (2, 5, 9, 'Medium', 'Mark, Iqbal & Czerwinski (CHI 2016, Microsoft Research)',
                             'https://doi.org/10.1145/2858036.2858262'),
    'Email Summarising': (2, 4, 7, 'Medium', 'Dabbish & Kraut (CSCW 2006); Mark et al. (CHI 2012)',
                          'https://doi.org/10.1145/1180875.1180941'),
    'Email Drafting': (3, 8, 12, 'Medium', 'Brynjolfsson, Li & Raymond (NBER 2023)', 'https://www.nber.org/papers/w31161'),
    'Teams Messaging': (4, 8, 11, 'Medium', 'Cutrell, Czerwinski & Horvitz (Microsoft Research 2001)',
                        'https://www.microsoft.com/en-us/research/publication/'
                        'effects-of-instant-messaging-interruptions-on-computing-tasks-2/'),
    'Document Drafting': (21, 42, 42, 'High', *_NOY),
    'Document Summarising': (10, 20, 35, 'Medium-High', *_HBS),
    'Content Generation': (12, 25, 42, 'Medium-High', *_NOY),
    'Presentation Creation': (21, 42, 42, 'Medium', *_HBS),
    'Presentation Summarising': (6, 12, 21, 'Medium', 'Brysbaert (J. Mem. Lang. 2019)',
                                 'https://doi.org/10.1016/j.jml.2019.104047'),
    'Spreadsheet Analysis': (18, 40, 55, 'Low', 'Provisional estimate', None),
    'Excel Assistance': (13, 30, 41, 'Low', 'Provisional estimate', None),
    'Enterprise Searching': (8, 18, 25, 'Medium', *_MGI),
    'General Chat & Q&A': (3, 8, 8, 'Medium', 'Dillon et al. (Microsoft, arXiv 2025)', 'https://arxiv.org/abs/2504.11443'),
}
# Copilot behaviour -> the time band of the task it stands in for.
COPILOT_BANDS = {
    'Chat: Ask and find': 'Enterprise Searching', 'Chat: Catch up': 'Document Summarising',
    'Chat: Draft and brainstorm': 'Content Generation', 'Chat: Other prompts': 'General Chat & Q&A',
    'Word: Copilot chat': 'Document Summarising', 'Excel: Copilot chat': 'Excel Assistance',
    'PowerPoint: Copilot chat': 'Presentation Summarising', 'Teams: Compose a message': 'Teams Messaging',
    'Teams: Summarise a chat': 'Teams Messaging', 'Outlook: Summarise a thread': 'Email Thread Summary',
    'Outlook: Draft an email': 'Email Drafting', 'Outlook: Email coaching': 'Email Drafting',
    'Outlook: Rewrite an email': 'Email Summarising', 'Outlook: Suggested reply': 'Email Summarising',
    'Word: Draft a document': 'Document Drafting', 'Word: Summarise a document': 'Document Summarising',
    'Word: Rewrite text': 'Content Generation', 'Word: Document coaching': 'Content Generation',
    'Word: Visualise as a table': 'Content Generation', 'PowerPoint: Create a presentation': 'Presentation Creation',
    'PowerPoint: Add content': 'Presentation Creation', 'PowerPoint: Summarise a presentation': 'Presentation Summarising',
    'PowerPoint: Rewrite': 'Content Generation', 'PowerPoint: Translate': 'Content Generation',
    'PowerPoint: Suggestions': 'Content Generation', 'Excel: Analyse data': 'Spreadsheet Analysis',
    'Excel: Create a formula': 'Excel Assistance', 'Excel: Chat helper': 'Excel Assistance',
    'Excel: Clean data': 'Excel Assistance', 'Excel: Format data': 'Excel Assistance',
    'Excel: Formula by example': 'Excel Assistance',
}

COPILOT_FEATURE_TABLE = 'a365_copilot_feature_person_week'
COPILOT_FEATURE_COLUMNS = [
    ('PersonId', 'text'), ('PeopleHistoricalId', 'text'), ('MetricDate', 'date'), ('Feature', 'text'),
    ('App', 'text'), ('Band', 'text'), ('Licensed', 'bool'), ('Actions', 'number'), ('MeetingHours', 'number'),
    ('MinutesLow', 'number'), ('MinutesTypical', 'number'), ('MinutesHigh', 'number'),
]
AGENT_GROUP, COWORK_GROUP = 'Agent use cases', 'Cowork tasks'
AGENT_USE_CASE, AGENT_NO_USE_CASE, COWORK_TASK = 'Agent use case', 'Agent session (no use case)', 'Cowork task'
OTHER_ACTIONS = 'Other Copilot actions'
NO_USE_CASE = 'No use case attributed'

# Behaviour -> (Value Outcome, Usage_Mode, Expertise_Role, task group, description). The group is also its
# Human Time Estimates category, which sets the assumption that scales it.
BEHAVIOURS = {
    'Chat: Ask and find': ('Search Time Saved', '2 - Finding', 'Knowledge Navigator', 'Search & Research',
                           'A Copilot Chat prompt that asks a question or finds information.'),
    'Chat: Catch up': ('Time Saved (Documents)', '3 - Consuming', 'Executive Assistant', 'Document Summarisation',
                       'A Copilot Chat prompt that catches up on mail, meetings or files.'),
    'Chat: Draft and brainstorm': ('Content Output', '4 - Producing', 'Content Writer', 'Document Creation',
                                   'A Copilot Chat prompt that drafts content or brainstorms ideas.'),
    'Chat: Other prompts': ('General AI Productivity', '1 - Asking', None, 'General Chat & Q&A',
                            'Any other Copilot Chat prompt.'),
    'Word: Copilot chat': ('Time Saved (Documents)', '1 - Asking', 'Content Writer', 'Document Creation',
                           'A prompt in Copilot chat in Word.'),
    'Excel: Copilot chat': ('Spreadsheet Time Saved', '1 - Asking', 'Spreadsheet Specialist', 'Data & Analysis',
                            'A prompt in Copilot chat in Excel.'),
    'PowerPoint: Copilot chat': ('Content Output', '1 - Asking', 'Presentation Designer', 'Presentations',
                                 'A prompt in Copilot chat in PowerPoint.'),
    'Teams: Compose a message': ('Communication Time Saved', '4 - Producing', 'Collaboration Lead',
                                 'Collaboration & Workflows', 'Copilot composed a Teams chat message.'),
    'Teams: Summarise a chat': ('Communication Time Saved', '3 - Consuming', 'Collaboration Lead',
                                'Collaboration & Workflows', 'Copilot summarised a Teams chat.'),
    'Teams: Meeting recap': ('Time Saved (Meetings)', '3 - Consuming', 'Meeting Coordinator', 'Meetings',
                             'An intelligent meeting recap. Valued at the meeting hours recapped.'),
    'Teams: Meeting summary': ('Time Saved (Meetings)', '3 - Consuming', 'Meeting Coordinator', 'Meetings',
                               'Copilot summarised a Teams meeting. Valued at the meeting hours summarised.'),
    'Outlook: Summarise a thread': ('Time Saved (Email)', '3 - Consuming', 'Executive Assistant', 'Email',
                                    'Copilot summarised an email thread in Outlook.'),
    'Outlook: Draft an email': ('Time Saved (Email)', '4 - Producing', 'Communications Specialist', 'Email',
                                'Copilot drafted an email in Outlook.'),
    'Outlook: Email coaching': ('Skills Development', '4 - Producing', 'Communications Specialist', 'Email',
                                'Copilot coached an email draft in Outlook.'),
    'Outlook: Rewrite an email': ('Time Saved (Email)', '4 - Producing', 'Communications Specialist', 'Email',
                                  'Copilot rewrote highlighted email text in Outlook.'),
    'Outlook: Suggested reply': ('Time Saved (Email)', '4 - Producing', 'Communications Specialist', 'Email',
                                 'A suggested email reply in Outlook.'),
    'Word: Draft a document': ('Content Output', '4 - Producing', 'Content Writer', 'Document Creation',
                               'Copilot drafted a Word document.'),
    'Word: Summarise a document': ('Time Saved (Documents)', '3 - Consuming', 'Content Writer',
                                   'Document Summarisation', 'Copilot summarised a Word document.'),
    'Word: Rewrite text': ('Content Output', '4 - Producing', 'Content Writer', 'Document Creation',
                           'Copilot rewrote text in Word.'),
    'Word: Document coaching': ('Skills Development', '4 - Producing', 'Content Writer', 'Document Creation',
                                'Copilot coached a Word document.'),
    'Word: Visualise as a table': ('Content Output', '4 - Producing', 'Content Writer', 'Document Creation',
                                   'Copilot turned Word text into a table.'),
    'PowerPoint: Create a presentation': ('Content Output', '4 - Producing', 'Presentation Designer', 'Presentations',
                                          'Copilot created a presentation.'),
    'PowerPoint: Add content': ('Content Output', '4 - Producing', 'Presentation Designer', 'Presentations',
                                'Copilot added content to a presentation.'),
    'PowerPoint: Summarise a presentation': ('Time Saved (Documents)', '3 - Consuming', 'Presentation Designer',
                                             'Document Summarisation', 'Copilot summarised a presentation.'),
    'PowerPoint: Rewrite': ('Content Output', '4 - Producing', 'Presentation Designer', 'Presentations',
                            'Copilot rewrote presentation text.'),
    'PowerPoint: Translate': ('Content Output', '4 - Producing', 'Presentation Designer', 'Presentations',
                              'Copilot translated a presentation.'),
    'PowerPoint: Suggestions': ('Content Output', '4 - Producing', 'Presentation Designer', 'Presentations',
                                'A Copilot suggestion in PowerPoint.'),
    'Excel: Create a formula': ('Spreadsheet Time Saved', '4 - Producing', 'Spreadsheet Specialist', 'Data & Analysis',
                                'Copilot created an Excel formula.'),
    'Excel: Analyse data': ('Data-Driven Decisions', '4 - Producing', 'Data Analyst', 'Data & Analysis',
                            'Copilot analysed data in Excel.'),
    'Excel: Chat helper': ('Spreadsheet Time Saved', '1 - Asking', 'Spreadsheet Specialist', 'Data & Analysis',
                           'Copilot answered a question about an Excel sheet.'),
    'Excel: Clean data': ('Spreadsheet Time Saved', '4 - Producing', 'Spreadsheet Specialist', 'Data & Analysis',
                          'Copilot cleaned data in Excel.'),
    'Excel: Format data': ('Spreadsheet Time Saved', '4 - Producing', 'Spreadsheet Specialist', 'Data & Analysis',
                           'Copilot formatted data in Excel.'),
    'Excel: Formula by example': ('Spreadsheet Time Saved', '4 - Producing', 'Spreadsheet Specialist',
                                  'Data & Analysis', 'Copilot filled a formula from an example in Excel.'),
    OTHER_ACTIONS: ('General AI Productivity', '1 - Asking', None, 'General Chat & Q&A',
                    "Other Copilot actions. Copilot assisted hours don't count them."),
    AGENT_USE_CASE: ('Specialist Expertise', '4 - Producing', 'Domain Expert', AGENT_GROUP,
                     'An agent session the Agent 365 export attributes to a use case.'),
    AGENT_NO_USE_CASE: ('General AI Productivity', '5 - Delegating', None, AGENT_GROUP,
                        'An agent session with no use case, or one filed under Other. Agent 365 gives it no value.'),
    COWORK_TASK: ('Delegated Work', '5 - Delegating', None, COWORK_GROUP, 'A task Cowork completed.'),
    'Code Writing': ('Coding Capability', '4 - Producing', 'Software Engineer', 'Coding & Technical',
                     'A day of GitHub Copilot use.'),
}

# Copilot Chat prompts: where they were asked, and what they asked for (intent counts are export-wide).
CHAT_HOSTS = [('Microsoft365Chat', 'Microsoft_365_Copilot_app', None), ('Microsoft Teams', 'Teams', 'TeamsMessage'),
              ('Outlook', 'Outlook', 'EmailMessage'), ('Word', 'Word', 'docx'), ('Excel', 'Excel', 'xlsx'),
              ('PowerPoint', 'PowerPoint', 'pptx')]
CHAT_INTENTS = [('Chat: Ask and find', 'Copilot_Chat_Ask_and_find_prompts'),
                ('Chat: Catch up', 'Copilot_Chat_Catch_up_prompts'),
                ('Chat: Draft and brainstorm', 'Copilot_Chat_Draft_and_brainstorm_prompts')]
CHAT_OTHER = 'Chat: Other prompts'
# (export column, behaviour, app host, resource type): every action Copilot assisted hours count at 6 minutes.
COPILOT_FEATURES = [
    ('Chat_Copilot_in_Word_prompts_submitted', 'Word: Copilot chat', 'Word', 'docx'),
    ('Chat_Copilot_in_Excel_prompts_submitted', 'Excel: Copilot chat', 'Excel', 'xlsx'),
    ('Chat_Copilot_in_PowerPoint_prompts_submitted', 'PowerPoint: Copilot chat', 'PowerPoint', 'pptx'),
    ('Compose_chat_message_actions_taken_using_Copilot_in_Teams', 'Teams: Compose a message', 'Microsoft Teams',
     'TeamsMessage'),
    ('Summarize_chat_actions_taken_using_Copilot_in_Teams', 'Teams: Summarise a chat', 'Microsoft Teams', 'TeamsMessage'),
    ('Summarize_email_thread_actions_taken_using_Copilot_in_Outlook', 'Outlook: Summarise a thread', 'Outlook',
     'EmailMessage'),
    ('Generate_email_draft_actions_taken_using_Copilot_in_Outlook', 'Outlook: Draft an email', 'Outlook', 'EmailMessage'),
    ('Email_coaching_actions_taken_using_Copilot', 'Outlook: Email coaching', 'Outlook', 'EmailMessage'),
    ('Highlight_rewrite_email_actions_taken_using_Copilot', 'Outlook: Rewrite an email', 'Outlook', 'EmailMessage'),
    ('Suggested_reply_email_actions_taken_using_Copilot', 'Outlook: Suggested reply', 'Outlook', 'EmailMessage'),
    ('Draft_Word_document_actions_taken_using_Copilot', 'Word: Draft a document', 'Word', 'docx'),
    ('Summarize_Word_document_actions_taken_using_Copilot_in_Word', 'Word: Summarise a document', 'Word', 'docx'),
    ('Rewrite_text_actions_taken_using_Copilot_in_Word', 'Word: Rewrite text', 'Word', 'docx'),
    ('Coach_Word_document_actions_taken_using_Copilot', 'Word: Document coaching', 'Word', 'docx'),
    ('Visualize_as_table_actions_taken_using_Copilot_in_Word', 'Word: Visualise as a table', 'Word', 'docx'),
    ('Create_presentation_actions_taken_using_Copilot', 'PowerPoint: Create a presentation', 'PowerPoint', 'pptx'),
    ('Add_content_to_presentation_actions_taken', 'PowerPoint: Add content', 'PowerPoint', 'pptx'),
    ('Summarize_presentation_actions_taken_using_Copilot_in_PowerPoint', 'PowerPoint: Summarise a presentation',
     'PowerPoint', 'pptx'),
    ('Rewrite_presentation_actions_taken_using_Copilot', 'PowerPoint: Rewrite', 'PowerPoint', 'pptx'),
    ('Translate_presentation_actions_taken_using_Copilot', 'PowerPoint: Translate', 'PowerPoint', 'pptx'),
    ('Suggest_presentation_actions_taken_using_Copilot', 'PowerPoint: Suggestions', 'PowerPoint', 'pptx'),
    ('Create_Excel_formula_actions_taken_using_Copilot', 'Excel: Create a formula', 'Excel', 'xlsx'),
    ('Excel_analysis_actions_taken_using_Copilot', 'Excel: Analyse data', 'Excel', 'xlsx'),
    ('Excel_chat_helper_actions_taken_using_Copilot', 'Excel: Chat helper', 'Excel', 'xlsx'),
    ('Excel_clean_data_actions_taken_using_Copilot', 'Excel: Clean data', 'Excel', 'xlsx'),
    ('Excel_formatting_actions_taken_using_Copilot', 'Excel: Format data', 'Excel', 'xlsx'),
    ('Excel_formula_by_example_actions_taken_using_Copilot', 'Excel: Formula by example', 'Excel', 'xlsx'),
]
# Meeting recaps and summaries share the meeting hours Copilot recapped or summarised.
MEETING_RECAPS = [('Intelligent_recap_actions_taken', 'Teams: Meeting recap'),
                  ('Summarize_meeting_actions_taken_using_Copilot_in_Teams', 'Teams: Meeting summary')]
MEETING_HOURS = 'Total_Meeting_hours_summarized_or_recapped_by_Copilot'
# Each app's action count, for actions the activities above don't name.
APP_ACTIONS = [('Microsoft Teams', 'Teams'), ('Outlook', 'Outlook'), ('Word', 'Word'), ('Excel', 'Excel'),
               ('PowerPoint', 'Powerpoint'), ('OneNote', 'OneNote'), ('Microsoft Edge', 'Edge'),
               ('Microsoft365Chat', 'Microsoft_365_Copilot_app')]
APP_RESOURCE = {'Microsoft Teams': 'TeamsMessage', 'Outlook': 'EmailMessage', 'Word': 'docx', 'Excel': 'xlsx',
                'PowerPoint': 'pptx'}


def value_rows():
    """Human Time Estimates rows for the behaviours above: minutes per row, by effort scenario.

    Copilot behaviours take their time band. Agent and Cowork rows take none here: their hours are Agent 365's,
    carried per row in A365_Assisted_Hours. Meeting recaps and summaries carry their meeting hours. GitHub's
    Code Writing keeps the report's own estimate.
    """
    meetings = {b for _, b in MEETING_RECAPS}
    rows = []
    for behaviour, (outcome, _, _, group, _) in BEHAVIOURS.items():
        if behaviour in meetings or behaviour == 'Code Writing':
            continue
        if behaviour in COPILOT_BANDS:
            band = COPILOT_BANDS[behaviour]
            low, typical, high, confidence, source, url = TIME_BANDS[band]
            source = f'{band}: {source}'
        elif behaviour in (AGENT_USE_CASE, AGENT_NO_USE_CASE, COWORK_TASK):
            low = typical = high = 0
            confidence, source, url = 'High', A365_SOURCE + ' (A365_Assisted_Hours on each row)', A365_URL
        else:
            low = typical = high = 0
            confidence, source, url = 'High', 'Unnamed Copilot actions are not valued', COPILOT_URL
        rows.append({'Behavior': behaviour, 'Human Baseline (min)': typical, 'Confidence': confidence,
                     'Primary Source': source, 'Source URL': url, 'Category': group, 'Value Outcome': outcome,
                     'Cowork Category': None, 'Min Low': low, 'Min Typical': typical, 'Min High': high,
                     'Effort Grain': 'Per Turn'})
    return rows


def usecase_value_rows(metadata, agent_rows=(), agent_total=None, cowork_rows=()):
    """USECASE_VALUE rows: Agent 365's minutes, AI contribution and wage per use case, with the tenant's
    measured agent completion rate and Cowork task counts, and the hours and value they give.

    `metadata` holds UseCaseId, UseCaseName, Domain, Category, Subcategory, HumanMinutes, AIMaxAgents, AIMaxCowork
    and HourlyWage; `agent_rows` UseCaseId, Sessions and Completions; `agent_total` the tenant's Sessions and
    Completions; `cowork_rows` UseCaseId and Tasks. Completions can exceed sessions, as in Agent 365. A use case
    Agent 365 suppresses below the minimum group size takes the rate of all suppressed use cases together (tenant
    total less the measured ones), or the tenant's rate when that can't be worked out.
    """
    def rate(sessions, completions):
        if sessions and sessions > 0 and completions is not None:
            return max(0.0, completions / sessions)
        return None

    total = agent_total or {}
    tenant = rate(_f(total.get('Sessions')), _f(total.get('Completions')))
    agents = {_text(r.get('UseCaseId')): r for r in agent_rows or [] if _text(r.get('UseCaseId'))}
    seen = [(_f(r.get('Sessions')), _f(r.get('Completions'))) for r in agents.values()]
    seen = [(s, c) for s, c in seen if rate(s, c) is not None]
    rest_sessions = (_f(total.get('Sessions')) or 0) - sum(s for s, _ in seen)
    rest_completions = (_f(total.get('Completions')) or 0) - sum(c for _, c in seen)
    rest = rate(rest_sessions, rest_completions) if tenant is not None and rest_completions >= 0 else None
    fallback, fallback_source = (rest, 'Smaller use cases') if rest is not None else (tenant, 'Tenant')
    cowork = {_text(r.get('UseCaseId')): r for r in cowork_rows or [] if _text(r.get('UseCaseId'))}
    meta = {_text(r.get('UseCaseId')): r for r in metadata or [] if _text(r.get('UseCaseId'))}
    out = []
    for uc in sorted(set(meta) | set(agents) | set(cowork)):
        m, a, c = meta.get(uc, {}), agents.get(uc, {}), cowork.get(uc, {})
        minutes, wage = _f(m.get('HumanMinutes')), _f(m.get('HourlyWage'))
        ai_agents, ai_cowork = _f(m.get('AIMaxAgents')), _f(m.get('AIMaxCowork'))
        sessions, completions = _f(a.get('Sessions')), _f(a.get('Completions'))
        measured = rate(sessions, completions)
        completion = measured if measured is not None else fallback
        source = 'Measured' if measured is not None else fallback_source if fallback is not None else None
        agent_hours = (completion * minutes / 60 * ai_agents
                       if None not in (completion, minutes, ai_agents) else None)
        cowork_hours = minutes / 60 * ai_cowork if None not in (minutes, ai_cowork) else None
        out.append({
            'UseCaseId': uc, 'UseCaseName': _text(m.get('UseCaseName')), 'Domain': _text(m.get('Domain')),
            'Category': _text(m.get('Category')), 'Subcategory': _text(m.get('Subcategory')),
            'HumanMinutes': minutes, 'AIMaxAgents': ai_agents, 'AIMaxCowork': ai_cowork, 'HourlyWage': wage,
            'AgentSessions': sessions, 'AgentCompletions': completions, 'CompletionRate': completion,
            'CompletionSource': source, 'AgentHoursPerSession': agent_hours,
            'AgentValuePerSession': agent_hours * wage if None not in (agent_hours, wage) else None,
            'CoworkTasks': _f(c.get('Tasks')), 'CoworkHoursPerTask': cowork_hours,
            'CoworkValuePerTask': cowork_hours * wage if None not in (cowork_hours, wage) else None})
    return out


def cowork_rate(value_rows):
    """(hours, value) per Cowork task across the tenant's Cowork use cases, weighted by tasks; (None, None)
    when Agent 365 has none. The Cowork export doesn't carry a task's use case, so every task takes these."""
    tasks = hours = value = 0.0
    for r in value_rows or []:
        n, h = _f(r.get('CoworkTasks')) or 0.0, _f(r.get('CoworkHoursPerTask'))
        if n > 0 and h is not None:
            tasks += n
            hours += n * h
            value += n * (_f(r.get('CoworkValuePerTask')) or 0.0)
    return (hours / tasks, value / tasks) if tasks else (None, None)


def copilot_feature_rows(row):
    """COPILOT_FEATURE_TABLE rows for one person-week of the M365 Copilot export: actions per feature, app and
    licence, from the same plan as its interaction rows, with each feature's time band."""
    start, pid = to_date(row.get('MetricDate')), _text(row.get('PersonId'))
    if start is None or pid is None:
        return []
    meetings = {b for _, b in MEETING_RECAPS}
    totals = {}
    for app, behaviour, _, licensed, count, hours in m365_plan(row):
        actions, recapped = totals.get((behaviour, app, licensed), (0, 0.0))
        totals[(behaviour, app, licensed)] = (actions + count, recapped + (hours or 0.0) * count)
    out = []
    for (behaviour, app, licensed), (actions, recapped) in totals.items():
        band = COPILOT_BANDS.get(behaviour)
        low, typical, high = TIME_BANDS[band][:3] if band else (0, 0, 0)
        meeting = behaviour in meetings
        out.append({'PersonId': pid, 'PeopleHistoricalId': _text(row.get('PeopleHistoricalId')), 'MetricDate': start,
                    'Feature': behaviour, 'App': app, 'Band': band or ('Meeting hours' if meeting else 'Not valued'),
                    'Licensed': licensed, 'Actions': float(actions), 'MeetingHours': recapped if meeting else None,
                    'MinutesLow': float(low), 'MinutesTypical': float(typical), 'MinutesHigh': float(high)})
    return out


_MATERIAL = {'docx': 'Word', 'xlsx': 'Excel', 'pptx': 'PowerPoint', 'EmailMessage': 'Outlook', 'Event': 'Outlook',
             'TeamsMessage': 'Teams', 'aspx': None}
_GRADES = {'Strong fit': 0, 'Fair fit': 1, 'Worth a look': 2, 'Unclassified': 3}
# Cowork task kind -> (resource type, task category, engagement mode, expertise, grade, value outcome)
_COWORK = {
    'output': ('text/markdown', 'Document & content creation', '4 - Producing', 'Content Writer', 'Strong fit',
               'Content Output'),
    'plugin': ('application/json', 'Analysis & Research', '3 - Consuming', 'Business Analyst', 'Strong fit',
               'Data-Driven Decisions'),
    'skill': (None, 'Specialized workflows', '4 - Producing', 'Domain Expert', 'Strong fit', 'Specialist Expertise'),
    'other': (None, 'General assistance / Other', '1 - Asking', None, 'Worth a look', 'Delegated Work'),
}
THREAD_SIZE = 3


def stable_key(text):
    """Deterministic positive 60-bit integer for a string (Python's hash() varies per process)."""
    import hashlib
    return int(hashlib.md5(text.encode('utf-8')).hexdigest()[:15], 16)


def _n(row, column):
    try:
        value = to_number(row.get(column))
    except (TypeError, ValueError):
        return 0
    return 0 if value is None or value != value else max(0, int(round(value)))


def _f(value):
    """Float, or None for blanks, NaN and text that isn't a number."""
    try:
        number = to_number(value)
    except (TypeError, ValueError):
        return None
    return None if number is None or number != number else number


_TOKEN = r'(?:^|[-_. ]){}(?=$|[-_. ])'
# Light models cost a fraction of their family's frontier model per session.
_LIGHT = re.compile(_TOKEN.format('(?:luna|nano|mini|haiku|flash)'))
_FRONTIER = re.compile(r'opus|astra|fable|reasoning|gpt-6|' + _TOKEN.format('sol'))


def model_tier(model):
    m = (model or '').lower()
    if not m or 'no model logged' in m:
        return 'Not attributed', 4
    if _LIGHT.search(m):
        return 'Light (low cost)', 3
    if _FRONTIER.search(m):
        return 'Frontier (premium cost)', 1
    if any(k in m for k in ('sonnet', 'claude', 'gpt-5', 'gpt-4')):
        return 'Workhorse (mid cost)', 2
    return 'Not attributed', 4


# Work Weight Grade for an agent session, from Agent 365's human minutes for its use case: half a day or more is
# heavy work, under an hour light. Both thresholds are design choices.
FIT_MINUTES = ((240, 'Strong fit'), (60, 'Fair fit'))
# Coding sessions have no use case: graded by Copilot credits per session instead (design choice; a typical
# session uses about 13).
CODING_CREDITS = ((50, 'Strong fit'), (10, 'Fair fit'))
# Agents whose sessions write code.
CODING_AGENTS = frozenset({'copilot code'})


def agent_grade(minutes=None, coding=False, credits=None):
    """Coding sessions by credits per session; others by the use case's human minutes. Unclassified (not judged)
    when a coding session has no billed credits, or another session has no use case or no minutes from Agent 365."""
    if coding:
        if credits is None:
            return 'Unclassified'
        return next((grade for floor, grade in CODING_CREDITS if credits >= floor), 'Worth a look')
    if minutes is None or minutes <= 0:
        return 'Unclassified'
    return next((grade for floor, grade in FIT_MINUTES if minutes >= floor), 'Worth a look')


# Model fit per person, day, agent and model, for the app: judged sessions only (a model tier and a fit grade).
MODEL_FIT = 'a365_model_fit_day'
MODEL_FIT_COLUMNS = [
    ('PersonId', 'text'), ('MetricDate', 'date'), ('AgentId', 'text'), ('AI_Model', 'text'),
    ('Session_Model_Tier', 'text'), ('Work_Weight_Grade', 'text'), ('Fit_Verdict', 'text'), ('Sessions', 'long'),
]
JUDGED_TIERS = ('Frontier (premium cost)', 'Workhorse (mid cost)', 'Light (low cost)')
JUDGED_GRADES = ('Strong fit', 'Fair fit', 'Worth a look')
# Leans to "Lighter model may do": premium models on lighter work. Only a Light model on Strong fit work tries stronger.
_LIGHTER = {('Frontier (premium cost)', 'Fair fit'), ('Frontier (premium cost)', 'Worth a look'),
            ('Workhorse (mid cost)', 'Worth a look')}


def fit_verdict(tier, grade):
    """Good match, Lighter model may do or Try stronger for a judged session; None when it can't be judged."""
    if tier not in JUDGED_TIERS or grade not in JUDGED_GRADES:
        return None
    if (tier, grade) in _LIGHTER:
        return 'Lighter model may do'
    if tier == 'Light (low cost)' and grade == 'Strong fit':
        return 'Try stronger'
    return 'Good match'


def agent_type(creator_type):
    kind = (creator_type or '').strip().lower()
    if kind == 'microsoft':
        return 'Microsoft first-party agents - non-published'
    if kind == 'user':
        return 'Published by your organisation'
    return 'Unclassified agents'


def _take(runs, total):
    """The first `total` units of (item, count) runs, in order."""
    out, left = [], max(0, total)
    for item, count in runs:
        take = min(left, max(0, count))
        if take:
            out.append((item, take))
            left -= take
    return out


def _pair(left, right):
    """Lines up two ordered runs of counts: [(a, n)] and [(b, m)] -> [(a, b, k)], until either runs out."""
    left, right = [[x, n] for x, n in left if n > 0], [[x, n] for x, n in right if n > 0]
    out, i, j = [], 0, 0
    while i < len(left) and j < len(right):
        k = min(left[i][1], right[j][1])
        out.append((left[i][0], right[j][0], k))
        left[i][1] -= k
        right[j][1] -= k
        i += not left[i][1]
        j += not right[j][1]
    return out


def m365_plan(row):
    """(AppHost, behaviour, resource type, licensed, count, meeting hours per row) for one person-week.

    One entry per export activity: Copilot Chat prompts by intent (placed in the apps they were asked in),
    each feature action, meeting recaps and summaries (sharing the meeting hours), and the actions those
    don't name. Chat prompts and named actions are what Copilot assisted hours count.
    """
    licensed = bool(_n(row, 'Copilot_Enabled_User')) if row.get('Copilot_Enabled_User') is not None else True
    prompts = _n(row, 'Copilot_Chat_prompts_submitted')
    in_apps = [((app, resource), _n(row, f'Copilot_Chat_prompts_submitted_in_{col}')) for app, col, resource in CHAT_HOSTS]
    rest = max(0, prompts - sum(n for _, n in in_apps))
    edge = min(rest, _n(row, 'Copilot_actions_taken_in_Edge'))
    hosts = _take(in_apps + [(('Microsoft Edge', None), edge), (('Microsoft365Chat', None), rest - edge)], prompts)
    intents = _take([(b, _n(row, col)) for b, col in CHAT_INTENTS], prompts)
    intents.append((CHAT_OTHER, prompts - sum(n for _, n in intents)))
    plan = [(app, b, resource, licensed, n, None) for (app, resource), b, n in _pair(hosts, intents)]
    counted = {}
    for (app, _), n in hosts:
        counted[app] = counted.get(app, 0) + n
    for col, behaviour, app, resource in COPILOT_FEATURES:
        n = _n(row, col)
        if n:
            plan.append((app, behaviour, resource, licensed, n, None))
            counted[app] = counted.get(app, 0) + n
    recaps = [(b, _n(row, col)) for col, b in MEETING_RECAPS]
    hours, recapped = max(0.0, _f(row.get(MEETING_HOURS)) or 0.0), sum(n for _, n in recaps)
    if recapped:
        plan += [('Microsoft Teams', b, 'Event', licensed, n, hours / recapped) for b, n in recaps if n]
        counted['Microsoft Teams'] = counted.get('Microsoft Teams', 0) + recapped
    elif hours:
        plan.append(('Microsoft Teams', MEETING_RECAPS[0][1], 'Event', licensed, 1, hours))
    named = prompts + sum(_n(row, col) for col, *_ in COPILOT_FEATURES) + recapped
    left = [(app, max(0, _n(row, f'Copilot_actions_taken_in_{col}') - counted.get(app, 0))) for app, col in APP_ACTIONS]
    other = max(0, _n(row, 'Total_Copilot_actions_taken') - named)
    placed = _take(left, other)
    placed.append(('Microsoft365Chat', other - sum(n for _, n in placed)))
    plan += [(app, OTHER_ACTIONS, APP_RESOURCE.get(app), licensed, n, None) for app, n in placed if n]
    for app, col, _ in [('Microsoft365Chat', 'Copilot_app', None), ('Microsoft Edge', 'Edge', None)] + CHAT_HOSTS[1:]:
        n = _n(row, f'Copilot_Chat_prompts_submitted_in_{col}_without_Copilot_license')
        if n:
            plan.append((app, CHAT_OTHER, None, False, n, None))
    return plan


def _week_start(day):
    """Viva Insights weeks run Sunday to Saturday."""
    from datetime import timedelta
    return day - timedelta(days=(day.weekday() + 1) % 7)


def _row(source, person, day, thread, index, app, behaviour, resource, licensed=True, **extra):
    from datetime import datetime
    outcome, mode, expertise, group, _ = BEHAVIOURS[behaviour]
    material = resource in _MATERIAL
    grade = extra.pop('grade', 'Fair fit' if material else 'Worth a look')
    tier, tier_sort = model_tier(extra.get('AI_Model'))
    is_cowork = source == 'cowork'
    is_agent = source in ('agent', 'cowork')
    product = 'Cowork' if is_cowork else 'Agents' if is_agent else 'Code' if source == 'github' else 'Copilot'
    record = {
        'Source': source, 'Audit_UserId': person['PersonId'], 'PeopleHistoricalId': person.get('PeopleHistoricalId'),
        'CreationDate': datetime(day.year, day.month, day.day), 'InteractionDate': day, 'ActivityDate': day,
        'WeekStart': _week_start(day), 'MonthStart': day.replace(day=1), 'AppHost': app,
        'AppHost_Norm': 'Teams' if app == 'Microsoft Teams' else app, 'Thread_Key': stable_key(thread),
        'Message_Key': stable_key(f'{thread}|{index}'), 'Message_isPrompt': 'TRUE', 'AgentId': None, 'AgentName': None,
        'Agent_LinkID': None, 'Agent_Type': None, 'Is_Agent_Activity': is_agent, 'AccessedResource_Type': resource,
        'Behavior_Enriched_Full': behaviour, 'Value_Outcome': outcome, 'Usage_Mode': mode, 'Expertise_Role': expertise,
        'License_Status': 'M365 Copilot Licensed' if licensed else 'Unlicensed',
        'Environment': 'Licensed' if licensed else 'Unlicensed', 'AI_Model': None, 'Is_Cowork': is_cowork,
        'Agent_Filter_Normalized': product,
        'Work_Weight_Grade': grade, 'Work_Weight_Grade_Sort': _GRADES[grade], 'Cowork_Task_Category': None,
        'Task_Breakdown_Category': behaviour, 'Task_Breakdown_Group': group, 'Is_Prompt_Row': True,
        'Is_Observed_Prompt': True, 'Is_Usage_Row': True, 'Task_Engagement_Mode': mode,
        'Session_Model_Tier': tier, 'Session_Model_Tier_Sort': tier_sort, 'Expertise_Role_All_Cohorts': expertise,
        'Organization': person.get('Organization'), 'FunctionType': person.get('FunctionType'),
        'UseCase_Id': None, 'UseCase_Name': None, 'UseCase_Domain': None, 'UseCase_Category': None,
        'UseCase_Subcategory': None, 'Meeting_Hours': None, 'A365_Assisted_Hours': None,
    }
    record.update(extra)
    if record['AI_Model'] is not None:
        record['Session_Model_Tier'], record['Session_Model_Tier_Sort'] = model_tier(record['AI_Model'])
    return record


def m365_interactions(row):
    """Audit-shaped rows for one person-week: one per counted activity, spread over its active days."""
    from datetime import timedelta
    start, pid = to_date(row.get('MetricDate')), _text(row.get('PersonId'))
    if start is None or pid is None:
        return []
    person = {'PersonId': pid, 'PeopleHistoricalId': _text(row.get('PeopleHistoricalId')),
              'Organization': _text(row.get('Organization')), 'FunctionType': _text(row.get('FunctionType'))}
    days = min(7, max(1, _n(row, 'Total_Copilot_active_days')))
    # Active days fall on weekdays first, so a Sunday-start week isn't front-loaded onto its Sunday.
    order = sorted(range(7), key=lambda k: ((start + timedelta(days=k)).weekday() >= 5, k))
    out, turn = [], 0
    for part, (app, behaviour, resource, licensed, count, hours) in enumerate(m365_plan(row)):
        per_day = {}
        for _ in range(count):
            per_day.setdefault(turn % days, 0)
            per_day[turn % days] += 1
            turn += 1
        for offset, n in sorted(per_day.items()):
            day = start + timedelta(days=order[offset])
            for i in range(n):
                thread = f'm365|{pid}|{day}|{part}|{i // THREAD_SIZE}'
                out.append(_row('m365', person, day, thread, i % THREAD_SIZE, app, behaviour, resource, licensed,
                                Meeting_Hours=hours))
    return out


UNCLASSIFIED_NAMES = {'other', 'unclassifiable', 'unclassified'}
_TAXONOMY_LEVELS = ('UseCaseName', 'Subcategory', 'Category', 'Domain')


def is_classified(usecase):
    """False for a missing use case or one the taxonomy files under Other / Unclassifiable."""
    if not usecase:
        return False
    return not any((_text(usecase.get(f)) or '').lower() in UNCLASSIFIED_NAMES for f in _TAXONOMY_LEVELS)


# Use-case taxonomy -> behaviour, tried on the most specific name first (use case, subcategory,
# category, domain). Agent job types use it; unclassified use cases get no behaviour of their own.
TAXONOMY_KEYWORDS = [
    ('Meeting Prep', r'meeting|calendar|agenda|schedul'),
    ('Email Drafting', r'(draft|writ|compos|repl)\w*\W+(\w+\W+)?e?-?mail|e?-?mail\w*\W+(\w+\W+)?(draft|writ|compos|repl)'),
    ('Email Summarising', r'e-?mail|inbox'),
    ('Presentation Creation', r'presentation|slide|\bdeck|powerpoint'),
    ('Excel Assistance', r'spreadsheet|excel|formula'),
    ('Data & Reporting', r'\bdata\b|report|dashboard|metric|analytics|\bkpi'),
    ('Research & Analysis', r'research|analy|insight|investigat|compar'),
    ('Coaching', r'coach|mentor|learning|training|career|skill'),
    ('Sales & Customer', r'sales|customer|\bcrm\b|revenue|marketing'),
    ('HR & People', r'\bhr\b|human resource|recruit|talent|onboard|hiring|employee'),
    ('Compliance & Policy', r'policy|compliance|legal|contract|audit|risk|regulat'),
    ('IT & Service Desk', r'service desk|helpdesk|help desk|ticket|incident|troubleshoot|\bit support'),
    ('Document Summarising', r'summar|digest|recap'),
    ('Document Drafting', r'draft|writ|document|content|edit|translat|proofread'),
    ('Ideation & Creative', r'idea|brainstorm|creative|design|image'),
    ('Enterprise Searching', r'search|lookup|look up|retriev|knowledge|find'),
    ('Teams Messaging', r'teams|messag|communicat|collaborat'),
]


def taxonomy_behaviour(taxonomy, default='General Assistance'):
    if not is_classified(taxonomy):
        return default
    for field in _TAXONOMY_LEVELS:
        text = (_text(taxonomy.get(field)) or '').lower()
        for behaviour, pattern in TAXONOMY_KEYWORDS:
            if text and re.search(pattern, text):
                return behaviour
    return default


def split_counts(total, weights):
    """Split an integer `total` across (item, weight) pairs by largest remainder; zero shares are dropped."""
    weights = [(item, w) for item, w in weights if w and w > 0]
    whole = sum(w for _, w in weights)
    if total <= 0 or not whole:
        return []
    quotas = [(i, item, total * w / whole) for i, (item, w) in enumerate(weights)]
    counts = {i: int(q) for i, _, q in quotas}
    for i, _, _ in sorted(quotas, key=lambda x: (-(x[2] - int(x[2])), x[0]))[:total - sum(counts.values())]:
        counts[i] += 1
    return [(item, counts[i]) for i, item, _ in quotas if counts[i]]


def _usecase_fields(usecase):
    """The use-case columns and task breakdown for an agent session with a use case."""
    usecase = usecase or {}
    classified = is_classified(usecase)
    domain = _text(usecase.get('Domain'))
    return AGENT_USE_CASE if classified else AGENT_NO_USE_CASE, {
        'Task_Breakdown_Category': (domain if classified else None) or NO_USE_CASE,
        'UseCase_Id': _text(usecase.get('UseCaseId')), 'UseCase_Name': _text(usecase.get('UseCaseName')),
        'UseCase_Domain': domain, 'UseCase_Category': _text(usecase.get('Category')),
        'UseCase_Subcategory': _text(usecase.get('Subcategory'))}


def agent_interactions(person, agent_id, day, billed, conversational, agent=None, mix=None, cap=None, hours=None,
                       minutes=None):
    """One row per agent session for a person, agent and day.

    `billed` holds (service, model, sessions, credits); conversational sessions beyond those are added without a
    model. `mix` holds (use case, sessions) from the export: that many sessions take each use case, the rest have
    none. Sessions are added when the export attributes more than it counts. `cap` limits the total, but
    never below the attributed sessions: Agent 365 values every one. `hours` maps UseCaseId to Agent 365's
    hours per session (USECASE_VALUE); sessions without a use case get none. Without it, hours stay blank.
    `minutes` maps UseCaseId to Agent 365's human minutes and sets each session's grade (agent_grade); coding
    sessions take their billed credits per session instead.
    """
    agent = agent or {}
    name, source = _text(agent.get('AgentName')), _text(agent.get('PublishingSource'))
    coding = (name or '').lower() in CODING_AGENTS
    common = {'AgentId': agent_id, 'AgentName': name, 'Agent_LinkID': agent_id,
              'Agent_Type': agent_type(agent.get('CreatorType'))}
    attributed = sum(max(0, int(n or 0)) for _, n in mix or [])
    sessions = []
    for service, model, n, *rest in billed:
        n = max(0, int(n or 0))
        credits = rest[0] if rest else None
        per_session = credits / n if credits is not None and n else None
        sessions += [((service or 'Agent'), model, per_session)] * n
    host = 'Copilot Studio' if (source or '').lower() == 'copilot studio' else 'Microsoft365Chat'
    sessions += [(host, None, None)] * max(0, max(int(conversational or 0), attributed) - len(sessions))
    if cap is not None:
        sessions = sessions[:max(cap, attributed)]
    labels = [uc for uc, n in split_counts(min(attributed, len(sessions)), mix or []) for _ in range(n)]
    out = []
    for i, (service, model, credits) in enumerate(sessions):
        app = 'Microsoft Scout' if service == 'Scout' else service
        thread = f'agent|{person["PersonId"]}|{agent_id}|{day}|{i}'
        if i < len(labels):
            behaviour, fields = _usecase_fields(labels[i])
        else:
            behaviour, fields = AGENT_NO_USE_CASE, {'Task_Breakdown_Category': NO_USE_CASE}
        if hours is not None:
            fields['A365_Assisted_Hours'] = hours.get(fields.get('UseCase_Id')) if fields.get('UseCase_Id') else 0.0
        known = (minutes or {}).get(fields.get('UseCase_Id')) if behaviour == AGENT_USE_CASE else None
        grade = agent_grade(known, coding or (service or '').lower() in CODING_AGENTS, credits)
        out.append(_row('agent', person, day, thread, 0, app, behaviour, None, person.get('Licensed', True),
                        AI_Model=model, grade=grade, **common, **fields))
    return out


def cowork_interactions(person, day, tasks, with_output=0, with_plugin=0, with_skill=0, hours=None):
    """One row per completed Cowork task: tasks with output, then plugin, then skill tasks, then the rest.

    The export has no Cowork use cases, so every task takes `hours`: Agent 365's hours per task, weighted
    across the tenant's Cowork use cases (cowork_rate). Its kind only sets the task category.
    """
    out, left = [], tasks
    for kind, wanted in (('output', with_output), ('plugin', with_plugin), ('skill', with_skill), ('other', tasks)):
        n = min(left, wanted)
        left -= n
        resource, category, mode, expertise, grade, outcome = _COWORK[kind]
        for i in range(n):
            thread = f'cowork|{person["PersonId"]}|{day}|{kind}|{i}'
            out.append(_row('cowork', person, day, thread, 0, 'Cowork', COWORK_TASK, resource,
                            person.get('Licensed', True), grade=grade, Value_Outcome=outcome,
                            Usage_Mode='5 - Delegating', Cowork_Task_Category=category,
                            Task_Breakdown_Category=category, Task_Engagement_Mode=mode,
                            Expertise_Role_All_Cohorts=expertise, A365_Assisted_Hours=hours))
    return out


def github_interactions(person, day, row):
    """One modelled Code session for an active GitHub Copilot person-day; none when the day shows no use.

    A day can hold thousands of chat requests and completions, so it counts once rather than per request.
    """
    if not (_n(row, 'User_initiated_chat_requests') or _n(row, 'Code_completions_accepted')
            or _n(row, 'Agent_adoption')):
        return []
    thread = f'github|{person["PersonId"]}|{day}'
    return [_row('github', person, day, thread, 0, 'GitHub Copilot', 'Code Writing', None,
                 person.get('Licensed', True), grade='Strong fit')]


# Agent job types (agent_job_inputs) read the Agent 365 export's use-case metadata through these.
AGENT_SOURCE = 'A365CategoryImpact'

_TAXONOMY_KEEP = ('SubSubCategoryID', 'SubSubCategoryName', 'UseCaseName', 'Subcategory', 'Category', 'Domain',
                  'HumanMinutesPerUseCase', 'AIMaxPerUseCase_AllAgents', 'AIMaxPerUseCase_Cowork')


def _taxonomy_lookup(taxonomy_rows=(), usecase_dim_rows=()):
    """Use-case ID -> taxonomy fields: the Agent 365 use-case metadata, then the task taxonomy over it."""
    taxonomy = {}
    for r in usecase_dim_rows or []:
        uc = _text(r.get('UseCaseId'))
        if uc:
            taxonomy[uc] = {**{k: r.get(k) for k in _TAXONOMY_KEEP}, 'SubSubCategoryID': uc}
    for r in taxonomy_rows or []:
        uc = _text(r.get('SubSubCategoryID'))
        if uc:
            taxonomy[uc] = {k: r.get(k) for k in _TAXONOMY_KEEP}
    return taxonomy


def usecase_mix(agent_usecase_rows=(), usecase_dim_rows=()):
    """(PersonId, AgentId, day) -> [(use case, attributed sessions)], busiest first, from the Agent 365 export."""
    dim = {}
    for r in usecase_dim_rows or []:
        uc = _text(r.get('UseCaseId'))
        if uc:
            dim[uc] = {'UseCaseId': uc, **{k: r.get(k) for k in ('UseCaseName', 'Domain', 'Category', 'Subcategory')}}
    weights = {}
    for row in agent_usecase_rows or []:
        pid, agent_id, day = _text(row.get('PersonId')), _text(row.get('AgentId')), to_date(row.get('MetricDate'))
        uc, n = _text(row.get('UseCaseId')), _n(row, 'UseCaseAttributedSessions')
        if None in (pid, agent_id, day) or not n:
            continue
        bucket = weights.setdefault((pid, agent_id, day), {})
        bucket[uc] = bucket.get(uc, 0) + n
    return {key: [(dim.get(uc) or {'UseCaseId': uc}, n)
                  for uc, n in sorted(bucket.items(), key=lambda x: (-x[1], x[0] or ''))]
            for key, bucket in weights.items()}


def build_interactions(m365_rows, agent_rows, billed_rows, cowork_rows, agent_dim_rows, person_rows,
                       max_agent_sessions=50, github_rows=(), agent_usecase_rows=(), usecase_dim_rows=(),
                       usecase_value_rows=()):
    """All audit-shaped rows from the processed tables (dicts with None for blanks).

    Agent sessions per person, agent and day are capped at `max_agent_sessions` so automated agents
    with hundreds of billed runs don't swamp the people-centred pages; sessions the export attributes to
    use cases are always kept, so agent value matches Agent 365's. `usecase_value_rows` (USECASE_VALUE) gives
    agent sessions and Cowork tasks their Agent 365 hours; without it those stay blank.
    """
    people = {r['PersonId']: r for r in person_rows if r.get('PersonId')}
    agents = {r['AgentId']: r for r in agent_dim_rows if r.get('AgentId')}
    mix = usecase_mix(agent_usecase_rows, usecase_dim_rows)
    values = list(usecase_value_rows or [])
    agent_hours = ({_text(r.get('UseCaseId')): _f(r.get('AgentHoursPerSession')) for r in values} if values else None)
    minutes = {_text(r.get('UseCaseId')): _f(r.get('HumanMinutes')) for r in values}
    cowork_hours = cowork_rate(values)[0]

    def person(row):
        base = people.get(row.get('PersonId'), {})
        return {'PersonId': row['PersonId'], 'PeopleHistoricalId': row.get('PeopleHistoricalId'),
                'Organization': _text(base.get('Organization')), 'FunctionType': _text(base.get('FunctionType')),
                'Licensed': is_flag_set(base.get('IsCopilotLicensed'))}

    for row in m365_rows:
        yield from m365_interactions(row)
    billed, conversational = {}, {}
    for row in billed_rows:
        key = (row.get('PersonId'), row.get('AgentId'), to_date(row.get('MetricDate')))
        billed.setdefault(key, []).append((_text(row.get('ServiceName')), _text(row.get('Model')),
                                           _n(row, 'AgentSessions'), _f(row.get('CreditsUsed'))))
    for row in agent_rows:
        key = (row.get('PersonId'), row.get('AgentId'), to_date(row.get('MetricDate')))
        conversational[key] = conversational.get(key, 0) + _n(row, 'Conversational_agent_sessions')
    seen = {}
    for row in list(billed_rows) + list(agent_rows) + list(agent_usecase_rows or []):
        key = (row.get('PersonId'), row.get('AgentId'), to_date(row.get('MetricDate')))
        if None not in key and key not in seen:
            seen[key] = row
    for key, row in seen.items():
        pid, agent_id, day = key
        yield from agent_interactions(person(row), agent_id, day, billed.get(key, []),
                                      min(conversational.get(key, 0), max_agent_sessions), agents.get(agent_id),
                                      mix.get((_text(pid), _text(agent_id), day)), cap=max_agent_sessions,
                                      hours=agent_hours, minutes=minutes)
    for row in cowork_rows:
        day = to_date(row.get('MetricDate'))
        if day is None or not row.get('PersonId'):
            continue
        yield from cowork_interactions(person(row), day, _n(row, 'Cowork_tasks_completed'),
                                       _n(row, 'Cowork_tasks_with_output'), _n(row, 'Cowork_tasks_with_plugin_usage'),
                                       _n(row, 'Cowork_tasks_with_skill_usage'), hours=cowork_hours)
    for row in github_rows:
        day = to_date(row.get('MetricDate'))
        if day is None or not row.get('PersonId'):
            continue
        yield from github_interactions(person(row), day, row)


# --- Agent job types and units of work -------------------------------------------------------
# The processor writes the same agent_job_types and agent_output_day tables as the audit-log route, so
# one set of model measures serves both. The rules live in agent_job.py, embedded after this module in
# the notebook. Viva has no hand-off, autonomous-run or action signals, so those jobs come only from
# overrides or agent names. Agent_Key is the AgentId, as in the A365 model.
AGENT_JOB_SOURCE = 'A365'
AGENT_JOB_OVERRIDES = 'agent_job_overrides'
AGENT_JOB_TABLES = {
    'agent_job_types': [('Agent_Key', 'text'), ('Agent_Name', 'text'), ('Job_Type', 'text'), ('Job_Group', 'text'),
                        ('Unit', 'text'), ('Job_Basis', 'text'), ('Is_Primary', 'bool'), ('Evidence', 'number'),
                        ('Source', 'text')],
    'agent_output_day': [('Date', 'date'), ('Agent_Key', 'text'), ('Job_Type', 'text'), ('Unit', 'text'),
                         ('Source', 'text'), ('Units', 'number'), ('Evaluated_Units', 'number'),
                         ('Good_Units', 'number')],
}


def agent_job_inputs(agent_dim_rows=(), taxonomy_rows=(), usecase_rows=(), agent_impact_rows=(), agent_rows=(),
                     billed_rows=(), usecase_dim_rows=(), agent_usecase_rows=()):
    """(agents, activity) for agent_job.agent_job_rows and agent_job.output_rows, from the processed tables.

    Use-case sessions for an agent-day come from one source only, so none is counted twice: agent sessions
    (a365_agent_impact_session), else the activity view's A365CategoryImpact rows, else the Agent 365 export's
    agent use cases. Evaluations and completions come with the first two. Each use case's behaviour is
    taxonomy_behaviour(); Other / Unclassifiable use cases have none, but their sessions still count.
    An agent-day with no use-case data counts its sessions as build_interactions does (per person, the larger
    of billed and conversational sessions), without a behaviour, and those sessions don't count towards an
    agent's behaviour shares.
    """
    taxonomy = _taxonomy_lookup(taxonomy_rows, usecase_dim_rows)
    view = [r for r in usecase_rows or [] if _text(r.get('SourceDataset')) == AGENT_SOURCE]
    days = {}
    # Lowest priority first: each source replaces the ones before for every agent-day it covers.
    for rows, id_field, sessions, evaluated, completed in (
            (agent_usecase_rows, 'UseCaseId', 'UseCaseAttributedSessions', None, None),
            (view, 'SubSubCategoryID', 'Sessions', 'TaskEvaluations', 'TaskCompletions'),
            (agent_impact_rows, 'SubSubCategoryID', 'AgentSessions', 'AgentTaskEvaluations', 'AgentTaskCompletions')):
        found = {}
        for r in rows or []:
            agent_id, day = _text(r.get('AgentId')), to_date(r.get('MetricDate'))
            if agent_id is None or day is None:
                continue
            tax = taxonomy.get(_text(r.get(id_field))) or {}
            behaviour = taxonomy_behaviour(tax) if is_classified(tax) else None
            slot = found.setdefault((agent_id, day), {}).setdefault(behaviour, [0.0, None, None])
            slot[0] += _f(r.get(sessions)) or 0.0
            for i, field in ((1, evaluated), (2, completed)):
                value = _f(r.get(field)) if field else None
                if value is not None:
                    slot[i] = (slot[i] or 0.0) + value
        days.update(found)
    billed, conversational = {}, {}
    for r in billed_rows or []:
        key = (_text(r.get('AgentId')), to_date(r.get('MetricDate')), _text(r.get('PersonId')))
        billed[key] = billed.get(key, 0) + _n(r, 'AgentSessions')
    for r in agent_rows or []:
        key = (_text(r.get('AgentId')), to_date(r.get('MetricDate')), _text(r.get('PersonId')))
        conversational[key] = conversational.get(key, 0) + _n(r, 'Conversational_agent_sessions')
    plain = {}
    for agent_id, day, pid in set(billed) | set(conversational):
        if agent_id is not None and day is not None and (agent_id, day) not in days:
            plain[(agent_id, day)] = plain.get((agent_id, day), 0) + max(billed.get((agent_id, day, pid), 0),
                                                                           conversational.get((agent_id, day, pid), 0))
    names = {_text(r.get('AgentId')): _text(r.get('AgentName')) for r in agent_dim_rows or [] if _text(r.get('AgentId'))}
    mix, activity = {}, []
    for (agent_id, day), bucket in days.items():
        for behaviour, (n, evaluated, completed) in bucket.items():
            behaviours = mix.setdefault(agent_id, {})
            behaviours[behaviour] = behaviours.get(behaviour, 0.0) + n
            activity.append({'Date': day, 'Agent_Key': agent_id, 'Source': AGENT_JOB_SOURCE, 'Behaviour': behaviour,
                             'Sessions': n, 'Evaluated': evaluated, 'Completed': completed})
    for (agent_id, day), n in plain.items():
        if n:
            activity.append({'Date': day, 'Agent_Key': agent_id, 'Source': AGENT_JOB_SOURCE, 'Behaviour': None,
                             'Sessions': float(n), 'Evaluated': None, 'Completed': None})
    keys = sorted(set(names) | {a['Agent_Key'] for a in activity})
    agents = [{'Agent_Key': k, 'Agent_Name': names.get(k), 'Behaviour_Sessions': mix.get(k, {}),
               'Source': AGENT_JOB_SOURCE} for k in keys]
    activity.sort(key=lambda a: (a['Date'], a['Agent_Key'], a['Behaviour'] or ''))
    return agents, activity
