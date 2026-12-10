"""Generate the DataHub App A365 Core Power BI template.

Writes `in-progress/a365-core/DataHub A365 Core Template.pbit` from the A365 Core model
(fabric/Add A365 Core/model.bim) and the report pages defined below. The theme and package parts
come from the main DataHub template so both look the same.

    python scripts/Build-A365-Core-Template.py [--report-dir <dir>]

--report-dir also writes the report as a PBIR folder (`<dir>/DataHub A365 Core.Report`), for
validation or publishing.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / 'fabric' / 'Add A365 Core' / 'model.bim'
BASE_PBIT = ROOT / 'DataHub PowerBI' / 'DataHub PowerBI Template.pbit'
OUT_PBIT = ROOT / 'in-progress' / 'a365-core' / 'DataHub A365 Core Template.pbit'
REPORT_NAME = 'DataHub A365 Core'
M = 'A365 Measures'
CAL = 'Calendar'
# The template prompts for these on open; the others keep the model's defaults.
PROMPTED = ('Fabric SQL Endpoint', 'Lakehouse Name')
VISUAL_SCHEMA = 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.13.0/schema.json'
PAGE_SCHEMA = 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.1.0/schema.json'
REPORT_SCHEMA = 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/report/3.3.0/schema.json'
PAGES_SCHEMA = 'https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.1.0/schema.json'
COPY_PARTS = ('Version', 'DiagramLayout', 'Settings', 'Metadata', 'Connections', '_rels/.rels', 'docProps/custom.xml')
INK, MUTED, ACCENT = '#20294F', '#606680', '#702B90'
SEMIBOLD = "'''Segoe UI Semibold'', wf_segoe-ui_semibold, helvetica, arial, sans-serif'"
REGULAR = "'''Segoe UI'', wf_segoe-ui_normal, helvetica, arial, sans-serif'"

# Fields are (table, column) for columns, or a measure name in A365 Measures.
PM = 'a365_person_map'
ORG, FUNC = (PM, 'Organization'), (PM, 'FunctionType')
STAGE = ('Adoption Stage', 'Stage')
AGENT, USECASE = 'a365_agent_dim', 'a365_usecase_dim'
POLICY = 'a365_spending_policy_dim'
TAX = 'a365_task_taxonomy_dim'
GUIDE = [
    ('About', 'DataHub App A365 Core reads the Viva Insights Business Analytics exports (Microsoft 365 Copilot, '
              'Agent 365, Cowork, Consumption Insights and GitHub Copilot) and joins them to Entra org data.'),
    ('Filters', 'Date, organisation, function and licence filters on the right apply to every page.'),
    ('Adoption stages', 'Copilot active days in a month: Beginner 1-5, Developing 6-10, Habitual 11-15, Power 16+, '
                        'Inactive 0 with Copilot enabled. With no month selected, the last full month is shown.'),
    ('Privacy', 'People are de-identified. Any person-level figure below the minimum group size is blank.'),
    ('Value', 'Assisted value and use case value use the Hourly Rate parameter.'),
    ('Use cases', 'Sessions count session x use-case occurrences. Cowork hours and value are modelled from the '
                  'use-case taxonomy, not realised savings; Other use cases carry no value.'),
    ('Not in A365 Core', 'Model fit, readiness, usage patterns, behaviours and feedback text need audit-log data '
                         'and are in the main DataHub template.'),
]

# Each page: name, title, subtitle and rows of (height, [visuals]). Visuals share a row equally.
# ('kpis', [measures]) | ('line', title, [measures]) | ('bar'|'col', title, measure, field)
# ('stack', title, measure, category, series) | ('table', title, [fields], sort measure or field)
PAGES = [
    {'name': 'overview', 'title': 'Overview', 'sub': 'How is our AI investment performing? Source: Viva Insights exports.',
     'rows': [(72, [('kpis', ['Copilot Active Users', 'Copilot Usage Rate', 'Agent Users', 'Agent Sessions',
                              'Cowork Active Users', 'Credits Cost (USD)', 'GitHub Copilot Users'])]),
              (270, [('line', 'Weekly active users by product', ['Copilot Active Users', 'Agent Users',
                                                                'Cowork Active Users', 'GitHub Copilot Users'])]),
              (0, [('bar', 'Copilot active users by organisation', 'Copilot Active Users', ORG),
                   ('bar', 'Credits cost by service', 'Credits Cost (USD)', ('a365_consumption_person_day', 'ServiceName'))])]},
    {'name': 'adoption', 'title': 'Adoption', 'sub': 'Who is using Copilot, and how often?',
     'rows': [(72, [('kpis', ['Copilot Enabled Users', 'Copilot Active Users', 'Copilot Usage Rate',
                              'Copilot Active Days per User per Week', 'Copilot Actions', 'Copilot Chat Prompts'])]),
              (290, [('col', 'Users by adoption stage', 'Copilot Stage Users', STAGE),
                     ('stack', 'Adoption stage mix by month', 'Copilot Stage Share', (CAL, 'Month'), STAGE)]),
              (0, [('bar', 'Usage rate by organisation', 'Copilot Usage Rate', ORG),
                   ('bar', 'Active users by function', 'Copilot Active Users', FUNC)])]},
    {'name': 'value', 'title': 'Tasks & Value', 'sub': 'What work is AI doing, and what is it worth?',
     'rows': [(72, [('kpis', ['Copilot Assisted Hours', 'Assisted Hours per Active User', 'Copilot Assisted Value',
                              'Use Case Sessions', 'Use Case Hours Saved', 'Hours Saved per Use Case Session',
                              'Use Case Value'])]),
              (250, [('line', 'Weekly Copilot assisted hours', ['Copilot Assisted Hours'])]),
              (0, [('bar', 'Sessions by use case', 'Use Case Sessions', (USECASE, 'UseCaseName')),
                   ('bar', 'Sessions by use case category', 'Use Case Sessions', (USECASE, 'Category'))])]},
    {'name': 'usecases', 'title': 'Use cases', 'sub': 'Which tasks do agents and Cowork handle, and how well?',
     'rows': [(72, [('kpis', ['Agent Use Case Sessions', 'Agent Task Completion Rate', 'Cowork Use Case Sessions',
                              'Cowork Use Case Users', 'Cowork Task Success Rate', 'Cowork Use Case Cost',
                              'Cowork Assisted Hours (Use Cases)', 'Cowork Assisted Value (Use Cases)'])]),
              (250, [('line', 'Weekly use-case sessions', ['Agent Use Case Sessions', 'Cowork Use Case Sessions']),
                     ('bar', 'Cowork sessions by domain', 'Cowork Use Case Sessions', (TAX, 'Domain'))]),
              (0, [('table', 'Top use cases', [(TAX, 'Domain'), (TAX, 'Category'), (TAX, 'UseCaseName'),
                                               'Agent Use Case Sessions', 'Cowork Use Case Sessions',
                                               'Cowork Task Success Rate', 'Cowork Use Case Cost',
                                               'Cowork Assisted Hours (Use Cases)'], 'Cowork Use Case Sessions')])]},
    {'name': 'agents', 'title': 'Agents', 'sub': 'Which agents are used, by whom, and at what cost?',
     'rows': [(72, [('kpis', ['Agents Used', 'Agent Users', 'Agent Sessions', 'Agent Sessions per User',
                              'Agent Credits Used', 'Agent Cost', 'Cost per Agent Session'])]),
              (230, [('line', 'Weekly agent sessions', ['Agent Sessions', 'Billed Agent Sessions']),
                     ('bar', 'Agent users by organisation', 'Agent Users', ORG)]),
              (0, [('table', 'Agent ranking', [(AGENT, 'AgentName'), (AGENT, 'CreatorType'), (AGENT, 'PublishingSource'),
                                               'Agent Users', 'Agent Sessions', 'Agent Sessions per User',
                                               'Agent Credits Used', 'Agent Cost', 'Cost per Agent Session',
                                               'Use Case Hours Saved'], 'Agent Sessions')])]},
    {'name': 'cowork', 'title': 'Cowork', 'sub': 'Cowork tasks, credits and cost',
     'rows': [(72, [('kpis', ['Cowork Active Users', 'Cowork Tasks Completed', 'Cowork Tasks per User',
                              'Cowork Credits Used', 'Cowork Cost', 'Cowork Cost per Task'])]),
              (260, [('line', 'Weekly Cowork tasks and users', ['Cowork Tasks Completed', 'Cowork Active Users'])]),
              (0, [('bar', 'Cowork users by organisation', 'Cowork Active Users', ORG),
                   ('bar', 'Cowork cost by function', 'Cowork Cost', FUNC)])]},
    {'name': 'consumption', 'title': 'Credits & Cost', 'sub': 'Where are Copilot credits going?',
     'rows': [(72, [('kpis', ['Credit Users', 'Credits Used', 'Credits per User', 'Credits Cost (USD)',
                              'Cost per Credit User', 'Credit Sessions'])]),
              (250, [('line', 'Weekly credits cost', ['Credits Cost (USD)'])]),
              (0, [('bar', 'Cost by service', 'Credits Cost (USD)', ('a365_consumption_person_day', 'ServiceName')),
                   ('bar', 'Cost by organisation', 'Credits Cost (USD)', ORG),
                   ('bar', 'Cost per user by function', 'Cost per Credit User', FUNC)])]},
    {'name': 'policies', 'title': 'Spending policies', 'sub': 'Plan and user limits against credits used',
     'rows': [(72, [('kpis', ['Credits Used', 'Credits Cost (USD)', 'Credit Users', 'Credits per User'])]),
              (240, [('bar', 'Credits by spending policy', 'Credits Used', (POLICY, 'SpendingPolicyName')),
                     ('bar', 'Credit users by spending policy', 'Credit Users', (POLICY, 'SpendingPolicyName'))]),
              (0, [('table', 'Spending policies', [(POLICY, 'SpendingPolicyName'), (POLICY, 'Status'),
                                                   (POLICY, 'PlanLimit'), (POLICY, 'UserLimit'), 'Credits Used',
                                                   'Credits Cost (USD)', 'Credit Users', 'Credits per User'],
                   'Credits Used')])]},
    {'name': 'github', 'title': 'GitHub Copilot', 'sub': 'Code completions, chat and AI credits',
     'rows': [(72, [('kpis', ['GitHub Copilot Users', 'Code Completions Accepted', 'Code Acceptance Rate',
                              'GitHub Chat Requests', 'GitHub AI Credits Used', 'GitHub Copilot Cost',
                              'GitHub Cost per User'])]),
              (250, [('line', 'Weekly completions and chat', ['Code Completions Accepted', 'GitHub Chat Requests'])]),
              (0, [('bar', 'Users by adoption phase', 'GitHub Copilot Users', ('a365_github_person_day', 'AI_adoption_phase')),
                   ('bar', 'Users by organisation', 'GitHub Copilot Users', ORG)])]},
    {'name': 'optional', 'title': 'Optional modules',
     'sub': 'Azure AI, Copilot Studio, governance and evaluation. Blank until those modules load.',
     'rows': [(72, [('kpis', ['Azure AI Cost', 'Azure AI Tokens', 'Foundry Resources', 'Studio Credits Used',
                              'Studio Credits Entitled', 'Studio Agent Billed Credits', 'Credit Rate'])]),
              (72, [('kpis', ['Defender AI Agents', 'Shadow AI Tools', 'Power Platform Environments', 'Configured Agents',
                              'Registered Agents', 'Evaluated Sessions', 'Session Error Rate', 'Feedback Items'])]),
              (0, [('bar', 'Azure AI cost by service', 'Azure AI Cost', ('azure_ai_spend', 'ServiceName')),
                   ('bar', 'Studio billed credits by agent', 'Studio Agent Billed Credits', ('studio_agent', 'agent_name'))])]},
    {'name': 'dataquality', 'title': 'Data quality', 'sub': 'Rows and date range for each table on each load',
     'rows': [(72, [('kpis', ['People Linked to Org Data', 'Last Loaded'])]),
              (0, [('table', 'Load status', [('a365_load_status', c) for c in
                                             ('TableName', 'Source', 'Status', 'RowCount', 'MinDate', 'MaxDate', 'LoadedAt')],
                    ('a365_load_status', 'LoadedAt'))])]},
    {'name': 'guide', 'title': 'Guide', 'sub': 'How to read this report', 'filters': False,
     'rows': [(0, [('text', GUIDE)])]},
]
# Filter panel slicers, synced across pages: (key, header, field, mode).
SLICERS = [('date', 'DATE', (CAL, 'Date'), 'Between'), ('org', 'ORGANISATION', ORG, 'Dropdown'),
           ('func', 'FUNCTION', FUNC, 'Dropdown'), ('lic', 'COPILOT LICENSED', (PM, 'IsCopilotLicensed'), 'Dropdown')]
LEFT, CONTENT_W, GAP, BOTTOM = 16, 1084, 8, 708


def lit(value: str) -> dict:
    return {'expr': {'Literal': {'Value': value}}}


def color(hex_color: str) -> dict:
    return {'solid': {'color': lit(f"'{hex_color}'")}}


def vid(*parts: str) -> str:
    return hashlib.sha1('|'.join(parts).encode()).hexdigest()[:20]


def measure(name: str) -> dict:
    return {'Measure': {'Expression': {'SourceRef': {'Entity': M}}, 'Property': name}}


def column(table: str, name: str) -> dict:
    return {'Column': {'Expression': {'SourceRef': {'Entity': table}}, 'Property': name}}


def projection(field: dict, display: str | None = None, active: bool = False) -> dict:
    node = next(iter(field.values()))
    entity, prop = node['Expression']['SourceRef']['Entity'], node['Property']
    p = {'field': field, 'queryRef': f'{entity}.{prop}', 'nativeQueryRef': prop}
    if active:
        p['active'] = True
    if display:
        p['displayName'] = display
    return p


def container(page: str, key: str, x: float, y: float, w: float, h: float, z: int, visual: dict) -> dict:
    name = vid(page, key)
    return {'$schema': VISUAL_SCHEMA, 'name': name,
            'position': {'x': x, 'y': y, 'z': z, 'height': h, 'width': w, 'tabOrder': z}, 'visual': visual}


def title_objects(text: str, alt: str) -> dict:
    return {'title': [{'properties': {'show': lit('true'), 'text': lit(f"'{text}'"), 'fontSize': lit('12D'),
                                      'fontColor': color(INK)}}],
            'general': [{'properties': {'altText': lit(f"'{alt}'")}}]}


def accent_bar(page: str) -> dict:
    return container(page, 'accent', 0, 0, 1280, 4, 0, {
        'visualType': 'shape',
        'objects': {'shape': [{'properties': {'tileShape': lit("'rectangle'")}}],
                    'fill': [{'properties': {'fillColor': color(ACCENT), 'transparency': lit('0D')},
                              'selector': {'id': 'default'}}],
                    'outline': [{'properties': {'show': lit('false')}, 'selector': {'id': 'default'}}]},
        'visualContainerObjects': {'background': [{'properties': {'show': lit('false')}}],
                                   'border': [{'properties': {'show': lit('false')}}]}})


def heading(page: str, title: str, sub: str) -> dict:
    return container(page, 'heading', LEFT, 10, CONTENT_W, 48, 1000, {
        'visualType': 'textbox',
        'objects': {'general': [{'properties': {'paragraphs': [
            {'textRuns': [{'value': title, 'textStyle': {'fontWeight': 'bold', 'fontFamily': 'Segoe UI',
                                                         'fontSize': '14pt', 'color': '#51206b'}}]},
            {'textRuns': [{'value': sub, 'textStyle': {'fontFamily': 'Segoe UI', 'fontSize': '9pt',
                                                       'color': MUTED}}]}]}}]},
        'visualContainerObjects': {'general': [{'properties': {'altText': lit(f"'{title}. {sub}'")}}],
                                   'padding': [{'properties': {k: lit('4D') for k in ('top', 'bottom', 'left', 'right')}}]}})


def field_of(f: str | tuple[str, str]) -> dict:
    return measure(f) if isinstance(f, str) else column(*f)


def kpi_row(page: str, key: str, names: list[str], x: float, y: float, width: float, h: float) -> list[dict]:
    """One classic single-value card per measure, spread evenly across the row."""
    w = (width - GAP * (len(names) - 1)) / len(names)
    cards = []
    for i, m in enumerate(names):
        cards.append(container(page, f'{key}-{m}', round(x + i * (w + GAP), 2), y, round(w, 2), h, 2000 + int(y) + i, {
            'visualType': 'card',
            'query': {'queryState': {'Values': {'projections': [projection(measure(m), m)]}}},
            'objects': {
                'labels': [{'properties': {'fontSize': lit('18D'), 'fontFamily': lit(SEMIBOLD),
                                           'color': color(INK)}}],
                'categoryLabels': [{'properties': {'show': lit('true'), 'fontSize': lit('8D'),
                                                   'color': color(MUTED)}}]},
            'visualContainerObjects': {
                'general': [{'properties': {'altText': lit(f"'{m}'")}}],
                'title': [{'properties': {'show': lit('false')}}]}}))
    return cards


def line_chart(page: str, key: str, title: str, names: list[str], x: float, y: float, w: float, h: float) -> dict:
    return container(page, key, x, y, w, h, 3000 + int(y), {
        'visualType': 'lineChart',
        'query': {'queryState': {
            'Category': {'projections': [projection(column(CAL, 'Week Start'), 'Week', active=True)]},
            'Y': {'projections': [projection(measure(m), m) for m in names]}}},
        'objects': {'lineStyles': [{'properties': {'lineChartType': lit("'smooth'"), 'strokeWidth': lit('2D'),
                                                   'showMarker': lit('true'), 'areaShow': lit('true')}}]},
        'visualContainerObjects': title_objects(title, f'{title}. Line chart by week.'),
        'drillFilterOtherVisuals': True})


def bar_chart(page: str, key: str, title: str, m: str, field: tuple[str, str], x: float, y: float,
              w: float, h: float, color_id: int, kind: str = 'clusteredBarChart') -> dict:
    # Stages read in stage order; everything else ranks by the measure.
    sort = (column(*field), 'Ascending') if field == STAGE else (measure(m), 'Descending')
    return container(page, key, x, y, w, h, 4000 + int(x) + int(y), {
        'visualType': kind,
        'query': {'queryState': {
            'Category': {'projections': [projection(column(*field), active=True)]},
            'Y': {'projections': [projection(measure(m), m)]}},
            'sortDefinition': {'sort': [{'field': sort[0], 'direction': sort[1]}]}},
        'objects': {'dataPoint': [{'properties': {'fill': {'solid': {'color': {'expr': {
            'ThemeDataColor': {'ColorId': color_id, 'Percent': 0}}}}}}}]},
        'visualContainerObjects': title_objects(title, f'{title}. Bar chart.'),
        'drillFilterOtherVisuals': True})


def stacked_chart(page: str, key: str, title: str, m: str, category: tuple[str, str], series: tuple[str, str],
                  x: float, y: float, w: float, h: float) -> dict:
    return container(page, key, x, y, w, h, 4000 + int(x) + int(y), {
        'visualType': 'hundredPercentStackedColumnChart',
        'query': {'queryState': {
            'Category': {'projections': [projection(column(*category), active=True)]},
            'Series': {'projections': [projection(column(*series))]},
            'Y': {'projections': [projection(measure(m), m)]}},
            'sortDefinition': {'sort': [{'field': column(*category), 'direction': 'Ascending'}]}},
        'visualContainerObjects': title_objects(title, f'{title}. 100% stacked column chart.'),
        'drillFilterOtherVisuals': True})


def table_visual(page: str, key: str, title: str, fields: list, sort, x: float, y: float, w: float, h: float) -> dict:
    return container(page, key, x, y, w, h, 3000 + int(y), {
        'visualType': 'tableEx',
        'query': {'queryState': {'Values': {'projections': [
            projection(field_of(f), f if isinstance(f, str) else None) for f in fields]}},
            'sortDefinition': {'sort': [{'field': field_of(sort), 'direction': 'Descending'}]}},
        'visualContainerObjects': title_objects(title, f'{title}. Table.')})


def text_visual(page: str, key: str, sections: list[tuple[str, str]], x: float, y: float, w: float, h: float) -> dict:
    paragraphs = []
    for head, body in sections:
        paragraphs.append({'textRuns': [{'value': head, 'textStyle': {
            'fontWeight': 'bold', 'fontFamily': 'Segoe UI', 'fontSize': '11pt', 'color': INK}}]})
        paragraphs.append({'textRuns': [{'value': body, 'textStyle': {
            'fontFamily': 'Segoe UI', 'fontSize': '10pt', 'color': MUTED}}]})
        paragraphs.append({'textRuns': [{'value': ''}]})
    return container(page, key, x, y, w, h, 3000, {
        'visualType': 'textbox',
        'objects': {'general': [{'properties': {'paragraphs': paragraphs}}]},
        'visualContainerObjects': {'general': [{'properties': {'altText': lit("'Guide to this report'")}}]}})


def filter_panel(page: str) -> list[dict]:
    x, w = 1108, 164
    out = [container(page, 'filter-panel', x, 10, w, 698, 500, {
        'visualType': 'shape',
        'objects': {'shape': [{'properties': {'tileShape': lit("'rectangle'")}}],
                    'fill': [{'properties': {'fillColor': color('#FFFFFF'), 'transparency': lit('0D')},
                              'selector': {'id': 'default'}}],
                    'outline': [{'properties': {'show': lit('true'), 'lineColor': color('#E3E5EF'),
                                                'weight': lit('1D')}, 'selector': {'id': 'default'}}]},
        'visualContainerObjects': {'background': [{'properties': {'show': lit('false')}}],
                                   'border': [{'properties': {'show': lit('false')}}]}}),
        container(page, 'filter-title', x + 8, 18, w - 16, 22, 600, {
            'visualType': 'textbox',
            'objects': {'general': [{'properties': {'paragraphs': [{'textRuns': [{'value': 'FILTERS', 'textStyle': {
                'fontWeight': 'bold', 'fontFamily': 'Segoe UI', 'fontSize': '9pt', 'color': ACCENT}}]}]}}]},
            'visualContainerObjects': {'padding': [{'properties': {
                k: lit('0D') for k in ('top', 'bottom', 'left', 'right')}}]}})]
    y = 46
    for key, header, field, mode in SLICERS:
        h = 120 if mode == 'Between' else 76
        out.append(container(page, f'slicer-{key}', x + 6, y, w - 12, h, 700 + y, {
            'visualType': 'slicer',
            'query': {'queryState': {'Values': {'projections': [projection(column(*field), active=True)]}}},
            'objects': {
                'data': [{'properties': {'mode': lit(f"'{mode}'")}}],
                'header': [{'properties': {'show': lit('true'), 'text': lit(f"'{header}'"), 'textSize': lit('8D'),
                                           'fontColor': color('#52617A')}}],
                'items': [{'properties': {'textSize': lit('8D'), 'fontColor': color(INK)}}],
                'selection': [{'properties': {'selectAllCheckboxEnabled': lit('true')}}]},
            'visualContainerObjects': {'general': [{'properties': {'altText': lit(f"'{header.title()} filter'")}}]},
            'syncGroup': {'groupName': f'A365 {key}', 'fieldChanges': True, 'filterChanges': True}}))
        y += h + 10
    return out


def page_visuals(spec: dict) -> list[dict]:
    p = spec['name']
    filters = spec.get('filters', True)
    width = CONTENT_W if filters else 1248
    out = [accent_bar(p), heading(p, spec['title'], spec['sub'])]
    if filters:
        out.extend(filter_panel(p))
    y = 66
    for r, (height, items) in enumerate(spec['rows']):
        h = height or BOTTOM - y
        w = (width - GAP * (len(items) - 1)) / len(items)
        for i, item in enumerate(items):
            x, key, kind = round(LEFT + i * (w + GAP), 2), f'r{r}v{i}', item[0]
            vw = round(w, 2)
            if kind == 'kpis':
                out.extend(kpi_row(p, key, item[1], x, y, vw, h))
            elif kind == 'line':
                out.append(line_chart(p, key, item[1], item[2], x, y, vw, h))
            elif kind in ('bar', 'col'):
                out.append(bar_chart(p, key, item[1], item[2], item[3], x, y, vw, h, 2 + i % 3,
                                     'clusteredBarChart' if kind == 'bar' else 'clusteredColumnChart'))
            elif kind == 'stack':
                out.append(stacked_chart(p, key, item[1], item[2], item[3], item[4], x, y, vw, h))
            elif kind == 'table':
                out.append(table_visual(p, key, item[1], item[2], item[3], x, y, vw, h))
            elif kind == 'text':
                out.append(text_visual(p, key, item[1], x, y, vw, h))
        y += h + GAP
    return out


def report_files(base: zipfile.ZipFile) -> dict[str, bytes]:
    """PBIR files relative to the report folder, reusing the main template's theme."""
    def dump(obj: dict) -> bytes:
        return json.dumps(obj, indent=2, ensure_ascii=False).encode('utf-8')

    report = json.loads(base.read('Report/definition/report.json'))
    report['$schema'] = REPORT_SCHEMA
    report.pop('filterConfig', None)
    report.pop('publicCustomVisuals', None)
    report.pop('linguisticSchemaSyncVersion', None)
    files = {'definition/version.json': base.read('Report/definition/version.json'),
             'definition/report.json': dump(report),
             'definition/pages/pages.json': dump({'$schema': PAGES_SCHEMA, 'pageOrder': [p['name'] for p in PAGES],
                                                  'activePageName': PAGES[0]['name']})}
    for item in base.namelist():
        if item.startswith('Report/StaticResources/'):
            files[item[len('Report/'):]] = base.read(item)
    for spec in PAGES:
        files[f"definition/pages/{spec['name']}/page.json"] = dump(
            {'$schema': PAGE_SCHEMA, 'name': spec['name'], 'displayName': spec['title'],
             'displayOption': 'FitToPage', 'height': 720, 'width': 1280})
        for v in page_visuals(spec):
            files[f"definition/pages/{spec['name']}/visuals/{v['name']}/visual.json"] = dump(v)
    return files


def model_schema() -> bytes:
    model = json.loads(MODEL.read_text(encoding='utf-8'))
    for e in model['model'].get('expressions', []):
        if e['name'] in PROMPTED:
            text = e['expression'] if isinstance(e['expression'], str) else ''.join(e['expression'])
            e['expression'] = 'null meta ' + text.split(' meta ', 1)[1]
    return json.dumps(model, indent=2, ensure_ascii=False).encode('utf-16-le')


CONTENT_TYPES = ('<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                 '<Default Extension="json" ContentType=""/><Override PartName="/Version" ContentType=""/>'
                 '<Override PartName="/DataModelSchema" ContentType=""/><Override PartName="/DiagramLayout" ContentType=""/>'
                 '<Override PartName="/Settings" ContentType="application/json"/>'
                 '<Override PartName="/Metadata" ContentType="application/json"/>'
                 '<Override PartName="/Connections" ContentType=""/>'
                 '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>'
                 '</Types>')


def build(report_dir: Path | None = None, pbit: Path = OUT_PBIT) -> dict[str, bytes]:
    with zipfile.ZipFile(BASE_PBIT) as base:
        files = report_files(base)
        parts = {name: base.read(name) for name in COPY_PARTS}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('Version', parts['Version'])
        z.writestr('[Content_Types].xml', CONTENT_TYPES)
        z.writestr('DataModelSchema', model_schema())
        for name in COPY_PARTS[1:]:
            z.writestr(name, parts[name])
        for rel, data in sorted(files.items()):
            z.writestr(f'Report/{rel}', data)
    pbit.write_bytes(buf.getvalue())
    if report_dir:
        target = report_dir / f'{REPORT_NAME}.Report'
        for rel, data in files.items():
            path = target / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        (target / 'definition.pbir').write_text(json.dumps({
            '$schema': 'https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/2.0.0/schema.json',
            'version': '4.0', 'datasetReference': {'byPath': {'path': f'../{REPORT_NAME}.SemanticModel'}}}, indent=2))
        (target / '.platform').write_text(json.dumps({
            '$schema': 'https://developer.microsoft.com/json-schemas/fabric/gitIntegration/platformProperties/2.1.0/schema.json',
            'metadata': {'type': 'Report', 'displayName': REPORT_NAME},
            'config': {'version': '2.0', 'logicalId': '00000000-0000-0000-0000-000000000000'}}, indent=2))
    return files


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--report-dir', type=Path, help='Also write the PBIR report folder here.')
    args = parser.parse_args()
    out = build(args.report_dir)
    print(f'Wrote {OUT_PBIT.relative_to(ROOT)} ({len(out)} report files)')
