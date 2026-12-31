"""Pull Agent 365's value per use case for the DataHub App A365 Core notebook.

Agent 365 Business Analytics sets the human minutes, AI contribution and hourly wage for each use case, and
measures how many agent tasks complete. The Fabric exports carry none of these, so this script reads them from
the Business Analytics MCP server as a signed-in Viva Insights analyst, writes a365_usecase_value.csv and, with
--workspace and --lakehouse, uploads it to the Lakehouse, where the notebook picks it up on its next run.

    az login --tenant <tenant id>
    python scripts/Pull-A365-UseCase-Value.py --tenant <tenant id> --start 2026-10-01 --end 2026-12-10
        [--cowork-start 2026-10-23] [--out a365_usecase_value.csv] [--workspace <id> --lakehouse <id>]

Read-only against Agent 365. Rows below the minimum group size come back suppressed; those use cases take the
completion rate of the suppressed use cases together.
"""
from __future__ import annotations

import argparse
import csv
import json
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'core'))
from valuelens_core.a365 import USECASE_VALUE_COLUMNS, USECASE_VALUE_FILE, cowork_rate, usecase_value_rows  # noqa: E402

MCP_URL = 'https://api.analysis.insights.svc.cloud.microsoft/mcp'
MCP_SCOPE = 'https://api.analysis.insights.svc.cloud.microsoft/user_impersonation'
STORAGE_SCOPE = 'https://storage.azure.com/.default'
ONELAKE = 'https://onelake.dfs.fabric.microsoft.com'
CAP = 10000
META, AGENTS, COWORK = 'A365TaskCategoryMetadata', 'A365CategoryImpact', 'CoworkUseCaseActivityView'
META_COLUMNS = {
    'SubSubCategoryID': 'UseCaseId', 'UseCaseName': 'UseCaseName', 'DomainName': 'Domain',
    'CategoryName': 'Category', 'SubCategoryName': 'Subcategory', 'HumanMinutesPerUseCase': 'HumanMinutes',
    'AIMaxPerUseCase_AllAgents': 'AIMaxAgents', 'AIMaxPerUseCase_Cowork': 'AIMaxCowork',
    'HourlyWagePerUseCase': 'HourlyWage',
}
META_NUMBERS = {'HumanMinutesPerUseCase', 'AIMaxPerUseCase_AllAgents', 'AIMaxPerUseCase_Cowork', 'HourlyWagePerUseCase'}


def az(*args):
    exe = shutil.which('az') or shutil.which('az.cmd')
    if not exe:
        sys.exit('Azure CLI (az) not found. Install it and run az login --tenant <tenant id>.')
    return subprocess.check_output([exe, *args], text=True).strip()


def token(scope, tenant=None, subscription=None):
    if not subscription and tenant:
        subscription = az('account', 'list', '--query', f"[?tenantId=='{tenant}'].id | [0]", '-o', 'tsv')
    target = ['--subscription', subscription] if subscription else ['--tenant', tenant] if tenant else []
    return az('account', 'get-access-token', *target, '--scope', scope, '--query', 'accessToken', '-o', 'tsv')


class Mcp:
    """Minimal Business Analytics MCP client: one session, run_query only."""

    def __init__(self, access_token):
        self.token, self.session, self.id = access_token, None, 0

    def _post(self, method, params):
        self.id += 1
        headers = {'Authorization': f'Bearer {self.token}', 'Content-Type': 'application/json',
                   'Accept': 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18'}
        if self.session:
            headers['Mcp-Session-Id'] = self.session
        body = json.dumps({'jsonrpc': '2.0', 'id': self.id, 'method': method, 'params': params}).encode()
        with urllib.request.urlopen(urllib.request.Request(MCP_URL, body, headers), timeout=600) as response:
            self.session = self.session or response.headers.get('Mcp-Session-Id')
            text = response.read().decode('utf-8')
            if 'text/event-stream' in response.headers.get('Content-Type', ''):
                lines = [line[5:] for line in text.splitlines() if line.startswith('data:')]
                text = lines[-1] if lines else ''
        return json.loads(text) if text.strip() else {}

    def initialize(self):
        self._post('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {},
                                  'clientInfo': {'name': 'datahub-app', 'version': '1.0'}})

    def query(self, view, source, params):
        """Rows of one query as dicts keyed by output column name."""
        payload = {'Queries': {'Q': {'QuerySchemaType': 'DataModelTable', 'TargetMetadata': view,
                                     'QueryParameters': params}},
                   'InitialQuery': False, 'RequestSource': source, 'CultureDescriptor': '', 'DataSource': 'ClickHouse'}
        last = ''
        for attempt in range(4):
            try:
                reply = self._post('tools/call', {'name': 'run_query',
                                                  'arguments': {'payloadJson': json.dumps(payload)}})
                texts = [c['text'] for c in (reply.get('result') or {}).get('content', []) if c.get('type') == 'text']
                last = texts[-1] if texts else json.dumps(reply)[:500]
                result = json.loads(last)
                if 'Q' in result.get('Tables', {}):
                    table = result['Tables']['Q']
                    if table.get('HasMoreRows') or len(table['Rows']) >= CAP:
                        raise SystemExit(f'{view}: more than {CAP} rows; narrow the date range.')
                    names = [c['ColumnName'] for c in table['Columns']]
                    return [dict(zip(names, row)) for row in table['Rows']]
                last = json.dumps(result.get('Errors') or result)[:500]
            except (urllib.error.URLError, ValueError) as error:
                last = str(error)[:500]
            time.sleep(5 * (attempt + 1))
        raise SystemExit(f'{view}: query failed: {last}')


def column(name, view, dtype='System.String'):
    return {'ColumnName': name, 'DataType': dtype, 'Ordinal': 0, 'OriginalTable': view, 'IsNullable': True}


def params(view, sums, group_by=(), dtypes=None, dates=None, date_column='MetricDate'):
    columns = {name: column(name, view, 'System.Double') for name in sums}
    columns.update({name: column(name, view, (dtypes or {}).get(name, 'System.String')) for name in group_by})
    out = {'Aggregates': [{'Column': name, 'Function': 'Sum', 'SpecialTreatment': 'None'} for name in sums],
           'ColumnsInfo': columns, 'GroupByKeys': list(group_by), 'OnAddColumns': [],
           'TimeAggregation': 'Aggregated', 'MaxGroupsToReturn': CAP}
    if dates:
        columns[date_column] = column(date_column, view, 'System.DateTime')
        out['Filter'] = {'FilterType': 'CompositeFilter', 'BooleanOperator': 'AND', 'Expressions': [
            {'FilterType': 'LeafFilter', 'Property': [date_column], 'Operator': op, 'Value': f'{day}T00:00:00'}
            for op, day in (('>=', dates[0]), ('<=', dates[1]))]}
        if date_column == 'MetricDate':
            out['DateRangeMode'] = 'SelectedDateRange'
    return out


def sums(row, names):
    """The query's Sum columns, in order (output names are Sum<column><index>)."""
    return [row.get(f'Sum{name}{i}') for i, name in enumerate(names)]


def metadata(mcp):
    group = list(META_COLUMNS)
    rows = mcp.query(META, 'A365Dashboard', params(META, [], group, {c: 'System.Double' for c in META_NUMBERS}))
    return [{META_COLUMNS[c]: r.get(c) for c in group} for r in rows]


def agents(mcp, start, end):
    names = ['Agent Sessions', 'Agent Task Completions', 'Agent Assisted Hours', 'Agent Assisted Value']
    by_case = mcp.query(AGENTS, 'A365Dashboard', params(AGENTS, names, ['SubSubCategoryID'], dates=(start, end)))
    total = mcp.query(AGENTS, 'A365Dashboard', params(AGENTS, names, dates=(start, end)))
    rows, shown = [], [0.0, 0.0]
    for r in by_case:
        sessions, completions, hours, value = sums(r, names)
        rows.append({'UseCaseId': r.get('SubSubCategoryID'), 'Sessions': sessions, 'Completions': completions})
        shown = [shown[0] + (hours or 0.0), shown[1] + (value or 0.0)]
    sessions, completions, hours, value = sums(total[0], names) if total else (None,) * 4
    return rows, {'Sessions': sessions, 'Completions': completions}, (hours, value, *shown)


def cowork(mcp, start, end):
    names = ['SuccessRate', 'UseCaseCostInUSD']
    by_case = mcp.query(COWORK, 'CopilotDashboard', params(
        COWORK, names, ['SubSubCategoryID'], dates=(start, end), date_column='ConsumptionDate'))
    rows, cost = [], 0.0
    for r in by_case:
        tasks, spend = sums(r, names)
        rows.append({'UseCaseId': r.get('SubSubCategoryID'), 'Tasks': tasks})
        cost += spend or 0.0
    return rows, cost


def upload(csv_bytes, workspace, lakehouse, access_token):
    url = f'{ONELAKE}/{workspace}/{lakehouse}/{USECASE_VALUE_FILE}'
    headers = {'Authorization': f'Bearer {access_token}', 'x-ms-version': '2023-11-03'}
    steps = [('PUT', '?resource=file', b''), ('PATCH', '?action=append&position=0', csv_bytes),
             ('PATCH', f'?action=flush&position={len(csv_bytes)}', b'')]
    for method, query, body in steps:
        request = urllib.request.Request(url + query, body, {**headers, 'Content-Length': str(len(body))},
                                         method=method)
        urllib.request.urlopen(request, timeout=120).close()
    return url


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--tenant', help='Tenant ID to sign in to (az login --tenant first).')
    parser.add_argument('--subscription', help='Subscription in that tenant, if az needs one for the token.')
    parser.add_argument('--start', required=True, help='First agent activity date, YYYY-MM-DD.')
    parser.add_argument('--end', required=True, help='Last activity date, YYYY-MM-DD.')
    parser.add_argument('--cowork-start', help='First Cowork date, if Cowork started later. Defaults to --start.')
    parser.add_argument('--out', default='a365_usecase_value.csv', help='CSV to write.')
    parser.add_argument('--workspace', help='Fabric workspace ID to upload to.')
    parser.add_argument('--lakehouse', help='Lakehouse ID in that workspace.')
    args = parser.parse_args(argv)
    if bool(args.workspace) != bool(args.lakehouse):
        parser.error('--workspace and --lakehouse go together.')

    mcp = Mcp(token(MCP_SCOPE, args.tenant, args.subscription))
    mcp.initialize()
    meta = metadata(mcp)
    agent_rows, agent_total, (a365_hours, a365_value, shown_hours, shown_value) = agents(mcp, args.start, args.end)
    cowork_rows, cowork_cost = cowork(mcp, args.cowork_start or args.start, args.end)
    rows = usecase_value_rows(meta, agent_rows, agent_total, cowork_rows)

    names = [c for c, _ in USECASE_VALUE_COLUMNS]
    out = Path(args.out)
    with out.open('w', newline='', encoding='utf-8') as handle:
        writer = csv.DictWriter(handle, names)
        writer.writeheader()
        writer.writerows(rows)

    hours = sum((r['AgentSessions'] or 0) * (r['AgentHoursPerSession'] or 0) for r in rows)
    value = sum((r['AgentSessions'] or 0) * (r['AgentValuePerSession'] or 0) for r in rows)
    hidden = (agent_total['Sessions'] or 0) - sum(r['AgentSessions'] or 0 for r in rows)
    per_task, per_task_value = cowork_rate(rows)
    tasks = sum(r['CoworkTasks'] or 0 for r in rows)
    print(f'Use cases: {len(rows)} ({sum(1 for r in rows if r["AgentSessions"])} with agent sessions, '
          f'{sum(1 for r in rows if r["CoworkTasks"])} with Cowork tasks)')
    print(f'Agents: {agent_total["Sessions"] or 0:,.0f} sessions, {agent_total["Completions"] or 0:,.0f} completions; '
          f'Agent 365 reports {a365_hours or 0:,.0f} hours, ${a365_value or 0:,.0f}')
    print(f'  Use cases Agent 365 shows: {hours:,.0f} hours, ${value:,.0f} here; {shown_hours:,.0f} hours, '
          f'${shown_value:,.0f} in Agent 365. {hidden:,.0f} sessions sit in suppressed use cases.')
    if per_task is not None:
        print(f'Cowork: {tasks:,.0f} tasks, {per_task:.3f} hours and ${per_task_value:,.2f} a task; '
              f'{tasks * per_task:,.0f} hours, ${tasks * per_task_value:,.0f} against ${cowork_cost:,.0f} cost')
    print(f'Wrote {out}')
    if args.workspace:
        url = upload(out.read_bytes(), args.workspace, args.lakehouse, token(STORAGE_SCOPE, args.tenant,
                                                                              args.subscription))
        print(f'Uploaded to {url.split("/", 3)[-1]}')


if __name__ == '__main__':
    main()
