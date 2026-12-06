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


_PERSON = [_col('PersonId', 'text'), _col('PeopleHistoricalId', 'text')]

# Declared columns always exist in the output (null when the export lacks them), so the model can
# rely on them. Other columns pass through: numeric when every value is, otherwise text.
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
    'a365_agent_dim': {
        'source': 'a365_raw_agent_meta', 'kind': 'dim', 'keys': ['AgentId'],
        'columns': [_col('AgentId', 'text'), _col('AgentName', 'text', 'Name'), _col('CreatorType', 'text'),
                    _col('PublishingSource', 'text'), _col('Version', 'text'), _col('Description', 'text')]},
    'a365_usecase_dim': {
        'source': 'a365_raw_usecase_meta', 'kind': 'dim', 'keys': ['UseCaseId'],
        'columns': [_col('UseCaseId', 'text'), _col('UseCaseName', 'text', 'UseCase'),
                    _col('Domain', 'text', 'DomainName'), _col('Category', 'text', 'CategoryName'),
                    _col('Subcategory', 'text', 'SubCategoryName', 'SubcategoryName'),
                    _col('HourlyWagePerUseCase', 'number'), _col('HumanMinutesPerUseCase', 'number')]},
    'a365_spending_policy_dim': {
        'source': 'a365_raw_spending_policy', 'kind': 'dim', 'keys': ['SpendingPolicyId'],
        'columns': [_col('SpendingPolicyId', 'text'), _col('SpendingPolicyName', 'text', 'Name', 'PolicyName'),
                    _col('Status', 'text'), _col('PlanLimit', 'number'), _col('UserLimit', 'number')]},
}

_PEOPLE_ALIASES = {
    'PeopleHistoricalId': ['PeopleHistoricalId'],
    'PersonId': ['PersonId'],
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


def column_plan(output, raw_columns, identified=False):
    """How to build an output table from its raw table's columns.

    Returns a list of {name, source, kind}; source is None when the raw table lacks a declared
    column, and kind 'infer' means numeric when every value casts, otherwise text.
    """
    spec = OUTPUTS[output]
    by_norm = {}
    for raw in raw_columns:
        by_norm.setdefault(norm(raw), raw)
    used, plan = set(), []
    for col in spec['columns']:
        source = next((by_norm[norm(a)] for a in [col['name'], *col['aliases']] if norm(a) in by_norm), None)
        if source is not None:
            used.add(source)
        plan.append({'name': col['name'], 'source': source, 'kind': col['kind']})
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
    for row in rows:
        record = {p['name']: convert[p['kind']](row.get(p['source'])) if p['source'] else None for p in resolved}
        key = tuple(record[k] for k in spec['keys'])
        if record[spec['keys'][0]] is None or (spec['kind'] == 'fact' and record['MetricDate'] is None):
            continue
        out[key] = record
    return resolved, list(out.values())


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


def build_person_map(sightings, people=(), identified=False):
    """One row per export PersonId, linked to org data by UPN where the export allows it.

    `sightings` are per (PersonId, PeopleHistoricalId) rows with FirstSeen, LastSeen and any of
    Organization, FunctionType and a UPN column; `people` are the exports' people-metadata rows.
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
