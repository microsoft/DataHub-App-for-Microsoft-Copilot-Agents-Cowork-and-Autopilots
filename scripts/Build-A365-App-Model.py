"""Generate the DataHub App A365 app model.

Writes `in-progress/a365-core/DataHub A365 App Model.pbit`: the app's semantic model (`fabric/ValueLens -
Fabric.pbit`) with its usage, org, licence and agent tables read from the A365 Core Lakehouse. Every
measure, and every optional module table, is unchanged, so the app's pages work as they do on audit logs.

    python scripts/Build-A365-App-Model.py [--check]

Routing works as in `Build-A365-Full-Template.py`: set `A365 Lakehouse Name` to the A365 Core Lakehouse
(same workspace as `Lakehouse Name`), or leave it blank to read audit logs as before. Viva exports are
snapshots, so the usage table drops its incremental refresh policy and reloads in full.
"""
from __future__ import annotations

import argparse
import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'fabric' / 'ValueLens - Fabric.pbit'
OUT = ROOT / 'in-progress' / 'a365-core' / 'DataHub A365 App Model.pbit'
AUDIT_TABLE = 'Chat + Agent Interactions (Audit Logs)'

_spec = importlib.util.spec_from_file_location('a365_full', Path(__file__).with_name('Build-A365-Full-Template.py'))
full = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(full)


def _in(values):
    return ', '.join("'" + v.replace("'", "''") + "'" for v in values)


def _case(column, rules, default):
    whens = ' '.join(f'WHEN {column} IN ({_in(values)}) THEN \'{label}\'' for values, label in rules)
    return f"CASE {whens} ELSE {default} END"


B = 'i.[Behavior_Enriched_Full]'
# processor.py Efficiency_Breakdown, on the A365 behaviour (Viva has no separate raw behaviour category).
EFFICIENCY = _case(B, [
    (['Email Summarising', 'Email Triage', 'Email Thread Summary', 'Email Drafting'], 'Email'),
    (['Document Summarising', 'Note Taking', 'Document Drafting', 'Content Generation'], 'Document Assistance'),
    (['Presentation Summarising', 'Presentation Creation'], 'Presentations'),
    (['Meeting Prep', 'Video Summarising', 'Meeting Scheduling'], 'Meetings'),
    (['Web Searching', 'Enterprise Searching', 'PDF Analysis', 'SharePoint Access', 'File Retrieval', 'People Lookup',
      'Knowledge Base', 'Research & Analysis'], 'Search & Research'),
    (['Spreadsheet Review', 'Excel Assistance', 'Spreadsheet Analysis', 'Data Querying', 'Data & Reporting'],
     'Data & Spreadsheets'),
    (['Image Generation', 'Image / Media Analysis', 'Image/Media Analysis', 'Ideation & Creative', 'Code Writing',
      'Code Analysis', 'Code Analysis (URL)'], 'Creative & Technical'),
    (['Teams Messaging', 'Real-time Collaboration', 'Form / Survey Work', 'Task Management'],
     'Collaboration & Workflows'),
    (['Sales & Customer', 'IT & Service Desk', 'HR & People', 'Compliance & Policy', 'Coaching', 'Coaching (URL)',
      'Domain-Specific Agent', 'Cross-Org Agent'], 'Specialist Support'),
    (['Teams Q&A'], 'Teams Chat'),
    (['M365 Chat Q&A', 'Browser Q&A'], 'BizChat Q&A'),
], "CASE WHEN " + B + " LIKE '%Workflow%' THEN 'Collaboration & Workflows' ELSE 'General Q&A' END")
UNLICENSED_OK = ['General Chat', 'Web Searching', 'PDF Analysis', 'Document Summarising', 'Image / Media Analysis',
                 'Image Generation', 'Code Analysis', 'Translation']
# processor.py Behavior_Plausible: what an unlicensed user's behaviour could really have been.
PLAUSIBLE = (
    f"CASE WHEN i.[License_Status] = 'M365 Copilot Licensed' OR i.[Agent_Filter_Normalized] = 'Code' "
    f"OR {B} IN ({_in(UNLICENSED_OK)}) THEN {B} ELSE "
    + _case(B, [
        (['Email Summarising', 'Email Drafting'], 'Free Chat Workaround (pasting Email)'),
        (['Excel Assistance', 'Spreadsheet Review', 'Data Querying'], 'Free Chat Workaround (pasting Spreadsheet/Data)'),
        (['Meeting Prep', 'Meeting Scheduling'], 'Free Chat Workaround (pasting Meeting info)'),
        (['Teams Messaging'], 'Free Chat Workaround (pasting Teams content)'),
        (['Enterprise Searching', 'People Lookup'], 'Free Chat Workaround (pasting Enterprise data)'),
        (['Running a Workflow', 'Task Management'], 'Free Chat Workaround (pasting Workflow)'),
        (['Real-time Collaboration'], 'Free Chat Workaround (pasting Loop content)'),
        (['Code Writing'], 'Free Chat Workaround (pasting Code)'),
        (['Video Summarising'], 'Free Chat Workaround (uploading Video)'),
    ], "'Free Chat Workaround (Other)'") + ' END')
# processor.py User_Stage_Maturity, per user and month.
STAGE = (
    "CASE WHEN s.[ActiveDays] >= 15 OR (s.[ActiveDays] >= 10 AND s.[ValueShare] >= 0.30 AND s.[HasAgent] = 1) "
    "THEN '4 - Power' WHEN s.[ActiveDays] >= 8 AND s.[Behaviours] >= 5 THEN '3 - Habitual' "
    "WHEN s.[ActiveDays] >= 3 AND s.[Behaviours] >= 3 THEN '2 - Developing' ELSE '1 - Beginner' END")
STAGES = (
    'SELECT [Audit_UserId] AS [u], [MonthStart] AS [m], COUNT(DISTINCT [InteractionDate]) AS [ActiveDays], '
    'COUNT(DISTINCT [Behavior_Enriched_Full]) AS [Behaviours], '
    "MAX(CASE WHEN COALESCE([AgentName], '') <> '' THEN 1 ELSE 0 END) AS [HasAgent], "
    "SUM(CASE WHEN [Usage_Mode] IN ('4 - Producing', '5 - Delegating') THEN 1.0 ELSE 0 END) / COUNT(*) AS [ValueShare] "
    'FROM {t}.[a365_copilot_interactions] GROUP BY [Audit_UserId], [MonthStart]')

AGENT = "COALESCE(i.[AgentId], '') <> ''"
# The app model's usage columns, in model order. Columns the A365 table holds are read as they are (renamed
# where the model's name differs); the rest are derived here. Columns not listed are added as nulls by the
# model's own query.
AUDIT = {
    'CreationDate': 'i.[CreationDate]',
    'Audit_UserId': 'i.[Audit_UserId]',
    'AppHost': 'i.[AppHost]',
    'Context_Type': 'CAST(NULL AS varchar(1))',
    'Message_isPrompt': 'i.[Message_isPrompt]',
    'AgentId': 'i.[AgentId]',
    'AgentName': 'i.[AgentName]',
    'AccessedResource_Type': 'i.[AccessedResource_Type]',
    'AccessedResource_Action': 'CAST(NULL AS varchar(1))',
    'User_Stage_Maturity': STAGE,
    'Behavior_Enriched_Full': B,
    'Behavior_Category': B,
    'Value_Outcome': 'i.[Value_Outcome]',
    'WeekStart': full.sunday('i.[InteractionDate]'),
    'InteractionDate': 'i.[InteractionDate]',
    'MonthStart': 'i.[MonthStart]',
    'Usage_Mode': 'i.[Usage_Mode]',
    'Expertise_Role': 'i.[Expertise_Role]',
    'Efficiency_Breakdown': EFFICIENCY,
    'ActivityDate': 'i.[ActivityDate]',
    'License Status': 'i.[License_Status]',
    'Environment': 'i.[Environment]',
    'AI_Model': 'i.[AI_Model]',
    'Behavior_Plausible': PLAUSIBLE,
    'Workflow_Action': "''",
    'Is_Agent_Activity': 'i.[Is_Agent_Activity]',
    'Agent Filter': ("CASE WHEN i.[Is_Cowork] = 1 THEN 'Cowork' WHEN i.[Is_Agent_Activity] = 1 THEN 'Agents' "
                     "WHEN i.[Agent_Filter_Normalized] = 'Code' THEN 'Code' END"),
    'Agent_LinkID': 'i.[Agent_LinkID]',
    'Agent_Key': f'CASE WHEN {AGENT} THEN i.[AgentId] END',
    'Agent_Type': 'i.[Agent_Type]',
    'Agent_Type_Basis': f"CASE WHEN {AGENT} THEN 'A365 export' END",
    'Agent_Publisher': 'a.[CreatorType]',
    'Agent_Is_Published': 'CAST(NULL AS bit)',
    'Agent_Consolidated_Name': "COALESCE(i.[AgentName], CASE WHEN i.[Is_Cowork] = 1 THEN 'Cowork' END)",
    'Thread_Key': 'i.[Thread_Key]',
    'Message_Key': 'i.[Message_Key]',
    'Use Case Id': 'i.[UseCase_Id]',
    'Use Case Name': 'i.[UseCase_Name]',
    'Use Case Hours': 'i.[UseCase_Hours]',
    **{full.AUDIT_RENAMES.get(c, c): f'i.[{c}]' for c in (
        'Is_Cowork', 'AppHost_Norm', 'Agent_Filter_Normalized', 'Work_Weight_Grade', 'Work_Weight_Grade_Sort',
        'Cowork_Task_Category', 'Task_Breakdown_Category', 'Task_Breakdown_Group', 'Is_Prompt_Row',
        'Is_Observed_Prompt', 'Is_Usage_Row', 'Task_Engagement_Mode', 'Session_Model_Tier',
        'Session_Model_Tier_Sort', 'Expertise_Role_All_Cohorts')},
}
INTERACTIONS = (
    'SELECT ' + ', '.join(f'{sql} AS [{name}]' for name, sql in AUDIT.items())
    + ' FROM {t}.[a365_copilot_interactions] i '
    + f'LEFT JOIN ({STAGES}) s ON s.[u] = i.[Audit_UserId] AND s.[m] = i.[MonthStart] '
    + 'LEFT JOIN (SELECT [AgentId], MAX([CreatorType]) AS [CreatorType] FROM {t}.[a365_agent_dim] GROUP BY [AgentId]) a '
    + 'ON a.[AgentId] = i.[AgentId]')

T = "'" + AUDIT_TABLE + "'"
# Agent and Cowork use cases carry taxonomy hours (human minutes x AI share x completion rate, from
# a365.usecase_hours). Rows that have them are valued on those hours; every other row keeps the
# template's basis. Unclassified use cases carry 0, so they are not valued. Mirrored in the app's
# `app/src/queries/assumptions/hours-measures.ts` (A365_EXPERT_EQUIVALENT_HOURS).
USECASE_HOURS = 'Use Case Hours (Taxonomy Basis)'
EXPERT_HOURS = f'''CALCULATE(
    CALCULATE(
        [Human Equivalent Hours (Behaviour Basis)],
        KEEPFILTERS({T}[Agent Filter (Normalized)] <> "Cowork")
    ) + [Cowork Hours (Task Category Basis)],
    KEEPFILTERS(ISBLANK({T}[Use Case Hours]))
) + [{USECASE_HOURS}]'''
USECASE_COLUMNS = [
    ('Use Case Id', 'string', 'type text', 'none',
     'Taxonomy use case (SubSubCategoryID) for Agent and Cowork activity. Blank for Copilot Chat and Code.'),
    ('Use Case Name', 'string', 'type text', 'none',
     'Taxonomy use case name for Agent and Cowork activity. Blank for Copilot Chat and Code.'),
    ('Use Case Hours', 'double', 'type number', 'sum',
     'Modelled hours from the use-case taxonomy: human minutes x AI share x completion rate. 0 for '
     'unclassified use cases; blank where there is no taxonomy, so the behaviour basis applies.'),
]

ORG = ('SELECT [PersonId], [Organization], [FunctionType] AS [Function], CAST(NULL AS varchar(1)) AS [JobTitle], '
       'CAST(NULL AS varchar(1)) AS [companyName], CAST(NULL AS varchar(1)) AS [city], '
       'CAST(NULL AS varchar(1)) AS [country] FROM {t}.[a365_person_map]')

ROUTES = {
    **full.ROUTES,
    'copilot_interactions_curated': (['a365_copilot_interactions', 'a365_agent_dim'], INTERACTIONS),
    'copilot_org_data': (['a365_person_map'], ORG),
}
# The shared helpers (a365_source, fabric_table) read their routes from the full-template module.
full.ROUTES = ROUTES


def apply(model):
    """Routes the A365 tables. Returns False when the model already has them."""
    expressions = model['expressions']
    names = [e['name'] for e in expressions]
    if full.PARAMETER in names:
        return False
    by_name = {e['name']: e for e in expressions}
    for name in ('Fabric SQL Endpoint', 'Lakehouse Name', 'FabricTable'):
        if name not in by_name:
            raise ValueError(f'the app model has no {name} expression')
    by_name['FabricTable']['expression'] = full.lines(full.fabric_table(full.text_of(by_name['FabricTable']['expression'])))
    added = [
        full.expression(full.PARAMETER, 'null meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=false]',
                        'The Lakehouse DataHub App A365 Core loads (for example DataHub_A365_Core), in the same '
                        'workspace as Lakehouse Name. Leave blank to read audit logs from Lakehouse Name.', 'Text'),
        full.expression('A365Enabled', f'#"{full.PARAMETER}" <> null and Text.Trim(Text.From(#"{full.PARAMETER}")) <> ""',
                        'True when the A365 Lakehouse Name parameter is set.', 'Logical'),
        full.expression('A365Routed', full.m_list(ROUTES),
                        'App model tables read from the A365 Lakehouse when A365Enabled.', 'List'),
        full.expression('A365Source', full.a365_source(),
                        'Helper: an app model table rebuilt from A365 Core tables, or null when they are missing.',
                        'Function'),
    ]
    at = names.index('Lakehouse Name') + 1
    model['expressions'] = expressions[:at] + added[:1] + expressions[at:] + added[1:]
    snapshot(model)
    use_cases(model)
    return True


def use_cases(model):
    """Adds the use-case columns and values Agent and Cowork work on taxonomy hours."""
    table = next(t for t in model['tables'] if t['name'] == AUDIT_TABLE)
    names = {c['name'] for c in table['columns']}
    for name, kind, m_type, summarize, description in USECASE_COLUMNS:
        if name in names:
            raise ValueError(f'the app model already has {name!r}')
        table['columns'].append({'name': name, 'dataType': kind, 'sourceColumn': name, 'description': description,
                                 'lineageTag': str(full.uuid.uuid5(full.TAG, f'{AUDIT_TABLE}|{name}')),
                                 'summarizeBy': summarize,
                                 'annotations': [{'name': 'SummarizationSetBy', 'value': 'Automatic'}]})
    source = table['partitions'][0]['source']
    text = full.text_of(source['expression'])
    anchor = '{"Message_Key", Int64.Type}'
    if text.count(anchor) != 1:
        raise ValueError(f'the {AUDIT_TABLE!r} query no longer lists processed columns as expected')
    added = ''.join(f',\n        {{"{name}", {m_type}}}' for name, _, m_type, _, _ in USECASE_COLUMNS)
    source['expression'] = full.lines(text.replace(anchor, anchor + added))
    measures = {m['name']: m for m in table['measures']}
    expert = measures['Expert Equivalent Hours']
    expert['expression'] = full.lines(EXPERT_HOURS)
    table['measures'].append({
        'name': USECASE_HOURS, 'expression': f'SUM({T}[Use Case Hours])', 'formatString': '#,##0.0',
        'displayFolder': expert.get('displayFolder'),
        'description': 'Agent and Cowork hours valued from the use-case taxonomy. Modelled, not realised.',
        'lineageTag': str(full.uuid.uuid5(full.TAG, f'{AUDIT_TABLE}|{USECASE_HOURS}'))})


def snapshot(model):
    """Viva exports are snapshots that can sit outside a rolling window, so the usage table reloads in full."""
    table = next((t for t in model['tables'] if t['name'] == AUDIT_TABLE), None)
    if table is None:
        raise ValueError(f'the app model has no {AUDIT_TABLE!r} table')
    policy = table.pop('refreshPolicy', None)
    if policy:
        table['partitions'] = [{'name': AUDIT_TABLE, 'mode': 'import',
                                'source': {'type': 'm', 'expression': policy['sourceExpression']}}]


def build(base):
    original, full.apply = full.apply, apply
    try:
        return full.build(base)
    finally:
        full.apply = original


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--check', action='store_true', help='fail when the committed model is stale')
    args = parser.parse_args(argv)
    rebuilt = build(BASE.read_bytes())
    if args.check:
        if not OUT.exists() or full.model_of(OUT.read_bytes()) != full.model_of(rebuilt):
            print(f'stale    {OUT.relative_to(ROOT)}', file=sys.stderr)
            return 1
        print(f'current  {OUT.relative_to(ROOT)}')
        return 0
    OUT.write_bytes(rebuilt)
    print(f'wrote    {OUT.relative_to(ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
