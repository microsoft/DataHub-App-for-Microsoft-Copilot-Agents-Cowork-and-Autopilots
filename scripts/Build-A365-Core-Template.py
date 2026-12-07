"""Generate the DataHub App A365 Core Power BI template.

Writes `DataHub PowerBI/DataHub A365 Core Template.pbit` from the A365 Core model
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
OUT_PBIT = ROOT / 'DataHub PowerBI' / 'DataHub A365 Core Template.pbit'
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

# Each page: (name, title, subtitle, kpi rows, line chart or None, two bar charts or a table).
# Fields are (table, column) for columns, or a measure name in A365 Measures.
PAGES = [
    {'name': 'overview', 'title': 'Overview', 'sub': 'Copilot, agents, Cowork and credits from Viva Insights exports',
     'kpis': [['Copilot Active Users', 'Agent Users', 'Agent Sessions', 'Cowork Active Users', 'Credits Used',
               'GitHub Copilot Users', 'People Linked to Org Data']],
     'line': ('Weekly active users', ['Copilot Active Users', 'Agent Users', 'Cowork Active Users']),
     'bars': [('Agent sessions by agent', 'Agent Sessions', ('a365_agent_dim', 'AgentName')),
              ('Credits used by service', 'Credits Used', ('a365_consumption_person_day', 'ServiceName'))]},
    {'name': 'copilot', 'title': 'Microsoft 365 Copilot', 'sub': 'Weekly Copilot use per person',
     'kpis': [['Copilot Active Users', 'Copilot Enabled Users', 'Copilot Actions', 'Copilot Chat Prompts',
               'Copilot Assisted Hours', 'Copilot Assisted Value']],
     'line': ('Weekly actions and prompts', ['Copilot Actions', 'Copilot Chat Prompts']),
     'bars': [('Active users by organisation', 'Copilot Active Users', ('a365_person_map', 'Organization')),
              ('Active users by function', 'Copilot Active Users', ('a365_person_map', 'FunctionType'))]},
    {'name': 'agents', 'title': 'Agents', 'sub': 'Agent 365 sessions, billing and use cases',
     'kpis': [['Agent Users', 'Agents Used', 'Agent Sessions', 'Agent Credits Used', 'Agent Cost',
               'Use Case Hours Saved', 'Use Case Value']],
     'line': ('Weekly agent sessions', ['Agent Sessions']),
     'bars': [('Sessions by agent', 'Agent Sessions', ('a365_agent_dim', 'AgentName')),
              ('Sessions by use case', 'Use Case Sessions', ('a365_usecase_dim', 'UseCaseName'))]},
    {'name': 'cowork', 'title': 'Cowork & Credits', 'sub': 'Cowork tasks and Copilot credit consumption',
     'kpis': [['Cowork Active Users', 'Cowork Tasks Completed', 'Cowork Credits Used', 'Cowork Cost',
               'Credits Used', 'Credits Cost (USD)', 'Credit Sessions']],
     'line': ('Weekly credits', ['Credits Used', 'Cowork Credits Used']),
     'bars': [('Credits by service', 'Credits Used', ('a365_consumption_person_day', 'ServiceName')),
              ('Credits by spending policy', 'Credits Used', ('a365_spending_policy_dim', 'SpendingPolicyName'))]},
    {'name': 'github', 'title': 'GitHub Copilot', 'sub': 'Code completions, chat and AI credits',
     'kpis': [['GitHub Copilot Users', 'Code Completions Accepted', 'Code Acceptance Rate', 'GitHub Copilot Cost']],
     'line': ('Weekly accepted completions', ['Code Completions Accepted']),
     'bars': [('Users by adoption phase', 'GitHub Copilot Users', ('a365_github_person_day', 'AI_adoption_phase')),
              ('Users by organisation', 'GitHub Copilot Users', ('a365_person_map', 'Organization'))]},
    {'name': 'optional', 'title': 'Optional modules',
     'sub': 'Azure AI, Copilot Studio, governance and evaluation. Blank until those modules load.',
     'kpis': [['Azure AI Cost', 'Azure AI Tokens', 'Foundry Resources', 'Studio Credits Used',
               'Studio Credits Entitled', 'Studio Agent Billed Credits', 'Credit Rate'],
              ['Defender AI Agents', 'Shadow AI Tools', 'Power Platform Environments', 'Configured Agents',
               'Registered Agents', 'Evaluated Sessions', 'Session Error Rate', 'Feedback Items']],
     'line': None,
     'bars': [('Azure AI cost by service', 'Azure AI Cost', ('azure_ai_spend', 'ServiceName')),
              ('Studio billed credits by agent', 'Studio Agent Billed Credits', ('studio_agent', 'agent_name'))]},
    {'name': 'dataquality', 'title': 'Data quality', 'sub': 'Rows and date range for each table on each load',
     'kpis': [['People Linked to Org Data', 'Last Loaded']],
     'line': None,
     'table': ('Load status', 'a365_load_status',
               ['TableName', 'Source', 'Status', 'RowCount', 'MinDate', 'MaxDate', 'LoadedAt'])},
]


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
    return container(page, 'heading', 16, 6, 1248, 56, 1000, {
        'visualType': 'textbox',
        'objects': {'general': [{'properties': {'paragraphs': [
            {'textRuns': [{'value': title, 'textStyle': {'fontWeight': 'bold', 'fontFamily': 'Segoe UI',
                                                         'fontSize': '14pt', 'color': '#51206b'}}]},
            {'textRuns': [{'value': sub, 'textStyle': {'fontFamily': 'Segoe UI', 'fontSize': '9pt',
                                                       'color': MUTED}}]}]}}]},
        'visualContainerObjects': {'general': [{'properties': {'altText': lit(f"'{title}. {sub}'")}}],
                                   'padding': [{'properties': {k: lit('4D') for k in ('top', 'bottom', 'left', 'right')}}]}})


def kpi_row(page: str, row: int, names: list[str], y: float) -> list[dict]:
    """One classic single-value card per measure, spread evenly across the row."""
    gap, width = 8, 1248
    w = (width - gap * (len(names) - 1)) / len(names)
    cards = []
    for i, m in enumerate(names):
        cards.append(container(page, f'kpi{row}-{m}', round(16 + i * (w + gap), 2), y, round(w, 2), 80,
                               2000 + row * 100 + i, {
            'visualType': 'card',
            'query': {'queryState': {'Values': {'projections': [projection(measure(m), m)]}}},
            'objects': {
                'labels': [{'properties': {'fontSize': lit('20D'), 'fontFamily': lit(SEMIBOLD),
                                           'color': color(INK)}}],
                'categoryLabels': [{'properties': {'show': lit('true'), 'fontSize': lit('9D'),
                                                   'color': color(MUTED)}}]},
            'visualContainerObjects': {
                'general': [{'properties': {'altText': lit(f"'{m}'")}}],
                'title': [{'properties': {'show': lit('false')}}]}}))
    return cards

def line_chart(page: str, title: str, names: list[str], y: float, h: float) -> dict:
    return container(page, 'line', 16, y, 1248, h, 3000, {
        'visualType': 'lineChart',
        'query': {'queryState': {
            'Category': {'projections': [projection(column(CAL, 'Week Start'), 'Week', active=True)]},
            'Y': {'projections': [projection(measure(m), m) for m in names]}}},
        'objects': {'lineStyles': [{'properties': {'lineChartType': lit("'smooth'"), 'strokeWidth': lit('2D'),
                                                   'showMarker': lit('true'), 'areaShow': lit('true')}}]},
        'visualContainerObjects': title_objects(title, f'{title}. Line chart by week.'),
        'drillFilterOtherVisuals': True})


def bar_chart(page: str, key: str, title: str, m: str, field: tuple[str, str], x: float, y: float,
              w: float, h: float, color_id: int) -> dict:
    return container(page, key, x, y, w, h, 4000 + int(x), {
        'visualType': 'clusteredBarChart',
        'query': {'queryState': {
            'Category': {'projections': [projection(column(*field), active=True)]},
            'Y': {'projections': [projection(measure(m), m)]}},
            'sortDefinition': {'sort': [{'field': measure(m), 'direction': 'Descending'}]}},
        'objects': {'dataPoint': [{'properties': {'fill': {'solid': {'color': {'expr': {
            'ThemeDataColor': {'ColorId': color_id, 'Percent': 0}}}}}}}]},
        'visualContainerObjects': title_objects(title, f'{title}. Bar chart.'),
        'drillFilterOtherVisuals': True})


def table_visual(page: str, title: str, table: str, cols: list[str], y: float, h: float) -> dict:
    return container(page, 'table', 16, y, 1248, h, 3000, {
        'visualType': 'tableEx',
        'query': {'queryState': {'Values': {'projections': [projection(column(table, c)) for c in cols]}},
                  'sortDefinition': {'sort': [{'field': column(table, 'LoadedAt'), 'direction': 'Descending'}]}},
        'visualContainerObjects': title_objects(title, f'{title}. Table.')})


def page_visuals(spec: dict) -> list[dict]:
    p = spec['name']
    out = [accent_bar(p), heading(p, spec['title'], spec['sub'])]
    y = 66
    for i, row in enumerate(spec['kpis']):
        out.extend(kpi_row(p, i, row, y))
        y += 88
    if spec.get('table'):
        title, table, cols = spec['table']
        out.append(table_visual(p, title, table, cols, y, 704 - y))
        return out
    if spec['line']:
        out.append(line_chart(p, spec['line'][0], spec['line'][1], y, 250))
        y += 258
    h = 704 - y
    for i, (title, m, field) in enumerate(spec['bars']):
        out.append(bar_chart(p, f'bar{i}', title, m, field, 16 + i * 632, y, 616, h, 2 if i == 0 else 3))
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
