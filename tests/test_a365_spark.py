"""Run the A365 Core notebook's Spark runtime end to end (ANSI on) against an in-memory catalog.

The catalog mimics the Delta writes the notebook relies on: replaceWhere, mergeSchema and
overwriteSchema. Skips unless pyspark and Java are available.
"""
import json
import os
import re
import shutil
import types
from pathlib import Path

import pytest

NOTEBOOK = Path(__file__).resolve().parents[1] / 'fabric' / 'notebooks' / 'DataHub_A365_Core_Processor.ipynb'


def _spark_available():
    try:
        import pyspark  # noqa: F401
    except ImportError:
        return False
    return bool(os.environ.get('JAVA_HOME') or shutil.which('java'))


pytestmark = pytest.mark.skipif(not _spark_available(), reason='pyspark/Java not installed')


class Lake:
    """Just enough of spark.catalog/spark.table/df.write for the notebook, with Delta's schema rules."""

    def __init__(self, spark):
        self.spark, self.tables = spark, {}
        self.catalog = types.SimpleNamespace(tableExists=lambda name: name in self.tables)

    def table(self, name):
        return self.tables[name]

    def createDataFrame(self, data, schema):
        # Via pandas and Arrow, so no Python worker is needed (they crash on some Windows hosts).
        import pandas as pd
        if isinstance(schema, str):
            from pyspark.sql.types import _parse_datatype_string
            schema = _parse_datatype_string(schema)
        if hasattr(data, 'collect'):
            data = data.collect()
        rows = [r.asDict() if hasattr(r, 'asDict') else (r if isinstance(r, dict) else dict(zip(schema.names, r)))
                for r in data]
        if not rows:
            from pyspark.sql import functions as F
            return self.spark.range(0).select(*[F.lit(None).cast(f.dataType).alias(f.name) for f in schema.fields])
        frame = pd.DataFrame(rows, columns=schema.names, dtype=object)
        return self.spark.createDataFrame(frame, schema)

    def put(self, name, df):
        self.tables[name] = self.createDataFrame(df.collect(), df.schema)

    def sql(self, statement):
        # Only the schema upgrade the notebook runs: ALTER TABLE t ADD COLUMNS (`c` type, ...).
        from pyspark.sql import functions as F
        match = re.fullmatch(r'ALTER TABLE (\w+) ADD COLUMNS \((.+)\)', statement)
        assert match, statement
        added = [c.strip().split(' ') for c in match.group(2).split(',')]
        old = self.tables[match.group(1)]
        self.put(match.group(1), old.select('*', *[F.lit(None).cast(t).alias(n.strip('`')) for n, t in added]))

    def save(self, name, df, mode, options):
        assert mode == 'overwrite'
        old = self.tables.get(name)
        if old is None or options.get('overwriteSchema') == 'true':
            return self.put(name, df)
        old_types = {f.name: f.dataType for f in old.schema.fields}
        for f in df.schema.fields:
            if f.name not in old_types:
                assert options.get('mergeSchema') == 'true', f'{name}: new column {f.name} needs mergeSchema'
            else:
                assert old_types[f.name] == f.dataType, f'{name}.{f.name}: {old_types[f.name]} -> {f.dataType}'
        if 'replaceWhere' in options:
            kept = old.where(f"NOT ({options['replaceWhere']})")
            return self.put(name, kept.unionByName(df, allowMissingColumns=True))
        assert set(old_types) == set(df.columns), f'{name}: schema change needs overwriteSchema'
        self.put(name, df)


class Writer:
    def __init__(self, lake, df):
        self.lake, self.df, self.m, self.options = lake, df, None, {}

    def format(self, _):
        return self

    def mode(self, m):
        self.m = m
        return self

    def option(self, k, v):
        self.options[k] = v
        return self

    def saveAsTable(self, name):
        self.lake.save(name, self.df, self.m, self.options)


class LocalRDD:
    """df.rdd on the driver, so no Python worker is needed."""

    def __init__(self, items):
        self.items = list(items)

    def map(self, f):
        return LocalRDD(map(f, self.items))

    def flatMap(self, f):
        return LocalRDD(x for item in self.items for x in f(item))

    def collect(self):
        return self.items


@pytest.fixture(scope='module')
def lake():
    from pyspark.sql import DataFrame, SparkSession
    spark = (SparkSession.builder.master('local[1]').appName('a365-core')
             .config('spark.sql.ansi.enabled', 'true').config('spark.ui.enabled', 'false')
             .config('spark.sql.execution.arrow.pyspark.enabled', 'true')
             .config('spark.sql.execution.arrow.pyspark.fallback.enabled', 'false').getOrCreate())
    lake = Lake(spark)
    original, original_rdd = DataFrame.write, DataFrame.rdd
    DataFrame.write = property(lambda df: Writer(lake, df))
    DataFrame.rdd = property(lambda df: LocalRDD(df.collect()))
    yield lake
    DataFrame.write, DataFrame.rdd = original, original_rdd


def run(lake, identified):
    cells = [''.join(c['source']) for c in json.loads(NOTEBOOK.read_text('utf-8'))['cells'] if c['cell_type'] == 'code']
    ns = {'spark': lake, 'notebookutils': types.SimpleNamespace(
        runtime=types.SimpleNamespace(context={'defaultLakehouseId': 'lakehouse'}),
        fs=types.SimpleNamespace(exists=lambda path: False))}
    exec(cells[0], ns)
    ns['IDENTIFIED_EXPORT'] = identified
    exec(cells[1], ns)
    exec(cells[2], ns)


def raw(lake, name, columns, rows):
    lake.put(name, lake.createDataFrame(rows, ', '.join(f'{c} string' for c in columns)))


def rows(lake, name, *order):
    return [r.asDict() for r in lake.table(name).orderBy(*order).collect()]


def test_notebook_builds_keeps_history_and_maps_people(lake):
    from datetime import date
    raw(lake, 'a365_raw_m365_person',
        ['PersonId', 'MetricDate', 'PeopleHistoricalId', 'Organization', 'FunctionType', 'Copilot_assisted_hours',
         'Total_Copilot_actions_taken', 'Some_new_metric'],
        [('p1', '2026-01-05', 'h1', 'Sales', 'IC', '1.5', '10', 'abc'), ('p2', '2026-01-05', 'h2', 'HR', 'Mgr', '', 'bad', '2'),
         ('p1', '2026-01-12', 'h1', 'Sales', 'IC', '2', '5', ''), ('p1', '2026-01-12', 'h1', 'Sales', 'IC', '2', '5', ''),
         (None, '2026-01-12', 'h9', 'x', 'x', '1', '1', '1')])
    raw(lake, 'a365_raw_agent_activity', ['PersonId', 'AgentId', 'MetricDate', 'PeopleHistoricalId', 'Conversational_agent_sessions'],
        [('p1', 'a1', '2026-01-06', 'h1', '3'), ('p2', 'a1', '2026-01-07T00:00:00', 'h2', '1')])
    raw(lake, 'a365_raw_agent_billed',
        ['PersonId', 'AgentId', 'MetricDate', 'PeopleHistoricalId', 'ServiceName', 'Model', 'Cost', 'CreditsUsed',
         'AgentSessions', 'CreatorUPN'],
        [('p1', 'a1', '2026-01-06', 'h1', 'Copilot Studio', 'gpt', '0.5', '5', '1', 'maker@example.com')])
    raw(lake, 'a365_raw_agent_people', ['PersonId', 'PeopleHistoricalId', 'Organization', 'FunctionType', 'IsCopilotLicensed'],
        [('p1', 'h1', 'Sales', 'IC', 'True'), ('p2', 'h2', 'HR', 'Mgr', 'False')])
    raw(lake, 'a365_raw_agent_meta', ['AgentId', 'Name', 'CreatorType', 'PublishingSource', 'Version', 'Description'],
        [('a1', 'Helper', 'Maker', 'Studio', '1', 'd')])

    run(lake, False)

    week = rows(lake, 'a365_m365_person_week', 'MetricDate', 'PersonId')
    assert [(r['PersonId'], r['MetricDate'], r['Copilot_assisted_hours'], r['Total_Copilot_actions_taken']) for r in week] == [
        ('p1', date(2026, 1, 5), 1.5, 10.0), ('p2', date(2026, 1, 5), None, None), ('p1', date(2026, 1, 12), 2.0, 5.0)]
    assert week[0]['Some_new_metric'] == 'abc'  # mixed values stay text
    assert dict(lake.table('a365_m365_person_week').dtypes)['Copilot_Chat_prompts_submitted'] == 'double'
    assert 'CreatorUPN' not in lake.table('a365_agent_billed_day').columns
    assert rows(lake, 'a365_agent_person_day', 'PersonId')[1]['MetricDate'] == date(2026, 1, 7)
    assert rows(lake, 'a365_agent_dim', 'AgentId')[0]['AgentName'] == 'Helper'
    assert lake.table('a365_cowork_person_day').count() == 0
    people = rows(lake, 'a365_person_map', 'PersonId')
    assert [(p['PersonId'], p['MatchMethod'], p['UPN_Normalized'], p['IsCopilotLicensed']) for p in people] == [
        ('p1', 'export_attributes', None, 'True'), ('p2', 'export_attributes', None, 'False')]
    status = {s['TableName']: s for s in rows(lake, 'a365_load_status', 'TableName')}
    assert status['a365_m365_person_week']['RowCount'] == 3 and status['a365_cowork_person_day']['Status'] == 'missing'

    # Next snapshot: overlaps 12 Jan, adds 19 Jan and Cowork, now identified. 5 Jan history stays.
    raw(lake, 'a365_raw_m365_person',
        ['PersonId', 'MetricDate', 'PeopleHistoricalId', 'Organization', 'FunctionType', 'Copilot_assisted_hours',
         'Total_Copilot_actions_taken', 'UserPrincipalName'],
        [('p1', '2026-01-12', 'h1', 'Sales', 'IC', '9', '9', 'Alice@Example.com'),
         ('p3', '2026-01-19', 'h3', 'IT', 'IC', '1', '1', 'bob@example.com')])
    raw(lake, 'a365_raw_cowork_activity',
        ['PersonId', 'MetricDate', 'PeopleHistoricalId', 'Cowork_AI_credits_consumed_Cowork_value', 'Cowork_tasks_completed'],
        [('p1', '2026-01-12', 'h1', '4', '2')])

    run(lake, True)

    week = rows(lake, 'a365_m365_person_week', 'MetricDate', 'PersonId')
    assert [(r['PersonId'], str(r['MetricDate']), r['Copilot_assisted_hours']) for r in week] == [
        ('p1', '2026-01-05', 1.5), ('p2', '2026-01-05', None), ('p1', '2026-01-12', 9.0), ('p3', '2026-01-19', 1.0)]
    assert rows(lake, 'a365_cowork_person_day', 'PersonId')[0]['Cowork_AI_credits_consumed'] == 4.0
    assert lake.table('a365_agent_person_day').count() == 2  # source unchanged, table kept
    people = {p['PersonId']: p for p in rows(lake, 'a365_person_map', 'PersonId')}
    assert people['p1']['UPN_Normalized'] == 'alice@example.com' and people['p1']['MatchMethod'] == 'identified'
    assert people['p3']['UPN_Normalized'] == 'bob@example.com'


def test_notebook_adds_columns_an_earlier_build_left_out(lake):
    lake.tables.clear()
    raw(lake, 'a365_raw_m365_person', ['PersonId', 'MetricDate', 'PeopleHistoricalId'], [('p1', '2026-01-05', 'h1')])
    # Written by an earlier build without IncludedServices; no spending-policy export this run.
    lake.put('a365_spending_policy_dim', lake.createDataFrame(
        [('s1', 'Default', None, 1.0, 2.0)],
        'SpendingPolicyId string, SpendingPolicyName string, Status string, PlanLimit double, UserLimit double'))

    run(lake, False)

    policy = lake.table('a365_spending_policy_dim')
    assert dict(policy.dtypes)['IncludedServices'] == 'string'
    assert [(r['SpendingPolicyId'], r['PlanLimit'], r['IncludedServices']) for r in policy.collect()] == [('s1', 1.0, None)]


def test_notebook_fails_clearly_without_exports(lake):
    lake.tables.clear()
    with pytest.raises(RuntimeError, match='Refresh the DataHub App A365 dataflow first'):
        run(lake, False)
