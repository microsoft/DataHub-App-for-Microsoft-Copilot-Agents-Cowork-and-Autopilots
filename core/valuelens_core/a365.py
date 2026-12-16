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
    ('UseCase_Subcategory', 'text'), ('Meeting_Hours', 'number'),
]

# --- Value method ----------------------------------------------------------------------------
# Microsoft's own methods, so the DataHub App values work as Viva Insights and Agent 365 do.
# Copilot: Copilot assisted hours count 6 minutes per Copilot Chat prompt and per feature action below,
#   plus one hour per meeting hour Copilot recapped or summarised. The rows reproduce the export's
#   Copilot_assisted_hours exactly.
# Agents and Cowork: AI assisted hours = use-case frequency x completion rate x AI contribution x time
#   per use case. The export carries the use case, but not its time, AI contribution or completion, so
#   the white paper's public figures are the defaults; admins change the time in the app, as in Agent 365.
COPILOT_MINUTES = 6
COPILOT_SOURCE = "Microsoft WorkLab: how Copilot assisted hours are counted"
COPILOT_URL = 'https://www.microsoft.com/en-us/worklab/how-we-measure-the-value-of-ai-at-work'
# The median of the white paper's published use-case times (3 h 15 min), with the spread its examples show.
USE_CASE_MINUTES = (150, 195, 240)
AI_CONTRIBUTION = 0.46  # median AI contribution across use cases
AGENT_COMPLETION = 0.85  # completion rate assumed where it isn't observed
A365_SOURCE = 'Microsoft Agent 365 AI value method (white paper defaults)'
A365_URL = 'https://learn.microsoft.com/microsoft-agent-365/business-analytics/reference/ai-value'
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

    Meeting recaps and summaries have none: they carry their meeting hours. GitHub's Code Writing keeps
    the report's own estimate.
    """
    meetings = {b for _, b in MEETING_RECAPS}
    rows = []
    for behaviour, (outcome, _, _, group, _) in BEHAVIOURS.items():
        if behaviour in meetings or behaviour == 'Code Writing':
            continue
        if behaviour in (AGENT_USE_CASE, COWORK_TASK):
            low, typical, high = USE_CASE_MINUTES
            confidence, source = 'Medium', A365_SOURCE
            url = A365_URL
            if behaviour == COWORK_TASK:
                confidence, source = 'Low', A365_SOURCE + '; the export has no Cowork use cases, so every task takes it'
        elif behaviour == AGENT_NO_USE_CASE:
            low = typical = high = 0
            confidence, source, url = 'High', 'Agent 365 values attributed use cases only', A365_URL
        elif behaviour == OTHER_ACTIONS:
            low = typical = high = 0
            confidence, source, url = 'High', "Not counted in Copilot assisted hours", COPILOT_URL
        else:
            low = typical = high = COPILOT_MINUTES
            confidence, source, url = 'High', COPILOT_SOURCE, COPILOT_URL
        rows.append({'Behavior': behaviour, 'Human Baseline (min)': typical, 'Confidence': confidence,
                     'Primary Source': source, 'Source URL': url, 'Category': group, 'Value Outcome': outcome,
                     'Cowork Category': None, 'Min Low': low, 'Min Typical': typical, 'Min High': high,
                     'Effort Grain': 'Per Turn'})
    return rows


# Resource types that count as working material, and the Office app each signals.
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


def model_tier(model):
    m = (model or '').lower()
    if not m or 'no model logged' in m:
        return 'Not attributed', 3
    if 'opus' in m or 'gpt-6' in m:
        return 'Frontier (premium cost)', 1
    if any(k in m for k in ('sonnet', 'claude', 'gpt-5', 'gpt-4')):
        return 'Workhorse (mid cost)', 2
    return 'Not attributed', 3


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
        'UseCase_Subcategory': None, 'Meeting_Hours': None,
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


def agent_interactions(person, agent_id, day, billed, conversational, agent=None, mix=None, cap=None):
    """One row per agent session for a person, agent and day.

    `billed` holds (service, model, sessions); conversational sessions beyond those are added without a model.
    `mix` holds (use case, sessions) from the export: that many sessions take each use case, the rest have
    none. Sessions are added when the export attributes more than it counts. `cap` limits the total, but
    never below the attributed sessions: Agent 365 values every one.
    """
    agent = agent or {}
    name, source = _text(agent.get('AgentName')), _text(agent.get('PublishingSource'))
    common = {'AgentId': agent_id, 'AgentName': name, 'Agent_LinkID': agent_id,
              'Agent_Type': agent_type(agent.get('CreatorType'))}
    attributed = sum(max(0, int(n or 0)) for _, n in mix or [])
    sessions = [((service or 'Agent'), model) for service, model, n in billed for _ in range(max(0, int(n or 0)))]
    host = 'Copilot Studio' if (source or '').lower() == 'copilot studio' else 'Microsoft365Chat'
    sessions += [(host, None)] * max(0, max(int(conversational or 0), attributed) - len(sessions))
    if cap is not None:
        sessions = sessions[:max(cap, attributed)]
    labels = [uc for uc, n in split_counts(min(attributed, len(sessions)), mix or []) for _ in range(n)]
    out = []
    for i, (service, model) in enumerate(sessions):
        app = 'Microsoft Scout' if service == 'Scout' else service
        thread = f'agent|{person["PersonId"]}|{agent_id}|{day}|{i}'
        if i < len(labels):
            behaviour, fields = _usecase_fields(labels[i])
        else:
            behaviour, fields = AGENT_NO_USE_CASE, {'Task_Breakdown_Category': NO_USE_CASE}
        out.append(_row('agent', person, day, thread, 0, app, behaviour, None, person.get('Licensed', True),
                        AI_Model=model, **common, **fields))
    return out


def cowork_interactions(person, day, tasks, with_output=0, with_plugin=0, with_skill=0):
    """One row per completed Cowork task: tasks with output, then plugin, then skill tasks, then the rest.

    Every task is valued alike (the export has no Cowork use cases); its kind only sets the task category.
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
                            Expertise_Role_All_Cohorts=expertise))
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
                       max_agent_sessions=50, github_rows=(), agent_usecase_rows=(), usecase_dim_rows=()):
    """All audit-shaped rows from the processed tables (dicts with None for blanks).

    Agent sessions per person, agent and day are capped at `max_agent_sessions` so automated agents
    with hundreds of billed runs don't swamp the people-centred pages; sessions the export attributes to
    use cases are always kept, so agent value matches Agent 365's.
    """
    people = {r['PersonId']: r for r in person_rows if r.get('PersonId')}
    agents = {r['AgentId']: r for r in agent_dim_rows if r.get('AgentId')}
    mix = usecase_mix(agent_usecase_rows, usecase_dim_rows)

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
                                           _n(row, 'AgentSessions')))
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
                                      mix.get((_text(pid), _text(agent_id), day)), cap=max_agent_sessions)
    for row in cowork_rows:
        day = to_date(row.get('MetricDate'))
        if day is None or not row.get('PersonId'):
            continue
        yield from cowork_interactions(person(row), day, _n(row, 'Cowork_tasks_completed'),
                                       _n(row, 'Cowork_tasks_with_output'), _n(row, 'Cowork_tasks_with_plugin_usage'),
                                       _n(row, 'Cowork_tasks_with_skill_usage'))
    for row in github_rows:
        day = to_date(row.get('MetricDate'))
        if day is None or not row.get('PersonId'):
            continue
        yield from github_interactions(person(row), day, row)
