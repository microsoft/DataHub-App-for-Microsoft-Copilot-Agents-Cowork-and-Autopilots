"""Generate the A365 Core Fabric notebook (DataHub App vNext)."""
from __future__ import annotations

import ast
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "core" / "valuelens_core" / "a365.py"
JOB_MODULE = ROOT / "core" / "valuelens_core" / "agent_job.py"
NOTEBOOK = ROOT / "fabric" / "notebooks" / "DataHub_A365_Core_Processor.ipynb"
MARKER = "# Shared A365 Core logic, copied from core/valuelens_core/a365.py"
JOB_MARKER = "# Agent job types and units of work, copied from core/valuelens_core/agent_job.py"

CONFIG = '''# Set by the DataHub App installer. True only when the Viva Insights export is identified (UPN).
IDENTIFIED_EXPORT = False
'''

RUNTIME = '''from datetime import datetime, timezone
from pyspark.sql import functions as F, types as T

if not notebookutils.runtime.context.get('defaultLakehouseId'):
    raise ValueError("Attach the DataHub App lakehouse as the notebook's default lakehouse.")
identified = str(IDENTIFIED_EXPORT).strip().lower() in ('true', '1')
loaded_at = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
SPARK_TYPES = {'text': T.StringType(), 'number': T.DoubleType(), 'date': T.DateType()}
KIND_OF = {'string': 'text', 'double': 'number', 'date': 'date'}


def q(name):
    return '`' + name.replace('`', '``') + '`'


# try_cast keeps bad values null even when ANSI mode is on.
SQL = {
    'text': lambda c: f"nullif(trim(cast({q(c)} as string)), '')",
    'number': lambda c: (f"CASE lower(trim(cast({q(c)} as string))) WHEN 'true' THEN 1.0D WHEN 'false' THEN 0.0D "
                         f"ELSE try_cast(nullif(trim(cast({q(c)} as string)), '') as double) END"),
    'date': lambda c: f"try_cast(substr(trim(cast({q(c)} as string)), 1, 10) as date)",
}


def existing_kinds(name):
    if not spark.catalog.tableExists(name):
        return {}
    return {f.name: KIND_OF.get(f.dataType.typeName(), 'text') for f in spark.table(name).schema.fields}


def build(output, frame):
    spec = OUTPUTS[output]
    plan = reconcile_kinds(column_plan(output, frame.columns if frame is not None else [], identified),
                           existing_kinds(output))
    if frame is None:
        schema = T.StructType([T.StructField(p['name'], SPARK_TYPES[p['kind']], True) for p in plan])
        return plan, spark.createDataFrame([], schema)
    infer = [p for p in plan if p['kind'] == 'infer']
    if infer:
        stats = frame.agg(
            *[F.sum(F.when(F.expr(SQL['text'](p['source'])).isNotNull() & F.expr(SQL['number'](p['source'])).isNull(), 1)
                    .otherwise(0)).alias(f'b{i}') for i, p in enumerate(infer)],
            *[F.count(F.expr(SQL['text'](p['source']))).alias(f'n{i}') for i, p in enumerate(infer)],
        ).first()
        kinds = {p['name']: 'number' if not stats[f'b{i}'] and stats[f'n{i}'] else 'text' for i, p in enumerate(infer)}
        plan = [dict(p, kind=kinds.get(p['name'], p['kind'])) for p in plan]
    columns = [(F.expr(SQL[p['kind']](p['source'])) if p['source'] else F.lit(None))
               .cast(SPARK_TYPES[p['kind']]).alias(p['name']) for p in plan]
    required = [spec['keys'][0]] + (['MetricDate'] if spec['kind'] == 'fact' else [])
    return plan, frame.select(*columns).dropna(subset=required).dropDuplicates(spec['keys'])


def write(output, df, fresh):
    spec = OUTPUTS[output]
    if not spark.catalog.tableExists(output):
        df.write.format('delta').mode('overwrite').saveAsTable(output)
    elif not fresh:
        return
    elif spec['kind'] == 'dim':
        df.write.format('delta').mode('overwrite').option('overwriteSchema', 'true').saveAsTable(output)
    else:
        # Exports cover a rolling window: replace the dates this snapshot holds, keep older history.
        dates = sorted(r[0] for r in df.select('MetricDate').distinct().collect())
        if dates:
            predicate = 'MetricDate IN (' + ','.join("DATE'" + d.isoformat() + "'" for d in dates) + ')'
            (df.write.format('delta').mode('overwrite').option('replaceWhere', predicate)
                .option('mergeSchema', 'true').saveAsTable(output))


# Use-case CSVs (optional): files in USECASE_CSV_FOLDER replace their raw table on each run.
try:
    csv_names = [f.name for f in notebookutils.fs.ls(USECASE_CSV_FOLDER)]
except Exception:
    csv_names = []
for raw, files in usecase_csv_files(csv_names).items():
    frame = (spark.read.option('header', True).option('multiLine', True).option('escape', '"')
             .csv([f'{USECASE_CSV_FOLDER}/{name}' for name in files]))
    frame = frame.toDF(*[sanitise(c) for c in frame.columns])
    frame.write.format('delta').mode('overwrite').option('overwriteSchema', 'true').saveAsTable(raw)
    print(f'{raw}: loaded from {len(files)} CSV file(s)')

status = []


def has_rows(table):
    # The dataflow lands a table the export couldn't serve as an empty placeholder: treat it as missing,
    # so the previous data is kept.
    if not spark.catalog.tableExists(table):
        return False
    t = spark.table(table)
    return 'DataHub_export_unavailable' not in t.columns and t.limit(1).count() > 0


present = {t for t, _, _ in raw_tables() if has_rows(t)}
if not present:
    raise RuntimeError('No A365 export tables yet. Refresh the DataHub App A365 dataflow first.')

for output, spec in OUTPUTS.items():
    source = spec['source']
    frame = spark.table(source) if source in present else None
    plan, df = build(output, frame)
    df = df.cache()
    rows = df.count()
    write(output, df, frame is not None)
    span = df.agg(F.min('MetricDate'), F.max('MetricDate')).first() if spec['kind'] == 'fact' else (None, None)
    df.unpersist()
    status.append({'TableName': output, 'Source': source, 'Status': 'loaded' if frame is not None else 'missing',
                   'RowCount': rows, 'MinDate': span[0], 'MaxDate': span[1], 'LoadedAt': loaded_at,
                   'Detail': '' if frame is not None else 'Export not configured or not refreshed; previous data kept.'})

# Person map: every export PersonId, its latest PeopleHistoricalId and, when identified, its UPN.
parts = []
for output, spec in OUTPUTS.items():
    if spec['kind'] != 'fact' or not spark.catalog.tableExists(output):
        continue
    t = spark.table(output).where(F.col('PersonId').isNotNull())
    upn = next((c for c in t.columns if norm(c) in UPN_COLUMNS), None)
    parts.append(t.select(
        'PersonId', 'PeopleHistoricalId', 'MetricDate',
        *[(F.col(c) if c in t.columns else F.lit(None)).cast('string').alias(c) for c in ('Organization', 'FunctionType')],
        (F.col('Copilot_Enabled_User').cast('double') > 0 if 'Copilot_Enabled_User' in t.columns
         else F.lit(None).cast('boolean')).alias('IsCopilotLicensed'),
        (F.col(upn) if upn else F.lit(None)).cast('string').alias('UserPrincipalName')))
sightings = []
if parts:
    union = parts[0]
    for part in parts[1:]:
        union = union.unionByName(part)
    sightings = [r.asDict() for r in union.groupBy('PersonId', 'PeopleHistoricalId').agg(
        F.min('MetricDate').alias('FirstSeen'), F.max('MetricDate').alias('LastSeen'),
        F.first('Organization', ignorenulls=True).alias('Organization'),
        F.first('FunctionType', ignorenulls=True).alias('FunctionType'),
        F.max('IsCopilotLicensed').alias('IsCopilotLicensed'),
        F.first('UserPrincipalName', ignorenulls=True).alias('UserPrincipalName')).collect()]
people = [r.asDict() for t in PEOPLE_TABLES if t in present for r in spark.table(t).collect()]
person_map = build_person_map(sightings, people, identified)
map_schema = T.StructType([T.StructField(c, T.DateType() if c in ('FirstSeen', 'LastSeen') else T.StringType(), True)
                           for c in PERSON_MAP_COLUMNS])
(spark.createDataFrame(person_map, map_schema).write.format('delta').mode('overwrite')
    .option('overwriteSchema', 'true').saveAsTable(PERSON_MAP))
matched = sum(1 for r in person_map if r['UPN_Normalized'])
status.append({'TableName': PERSON_MAP, 'Source': 'exports', 'Status': 'loaded', 'RowCount': len(person_map),
               'MinDate': None, 'MaxDate': None, 'LoadedAt': loaded_at,
               'Detail': f'{matched} linked to org data by UPN' if identified else 'De-identified export: org data joins need an identified export.'})

# Interactions: one audit-shaped row per counted action, for the full DataHub App report.
INTERACTION_TYPES = {'text': T.StringType(), 'long': T.LongType(), 'bool': T.BooleanType(), 'date': T.DateType(),
                     'timestamp': T.TimestampType(), 'number': T.DoubleType()}
interaction_schema = T.StructType([T.StructField(c, INTERACTION_TYPES[k], True) for c, k in INTERACTION_COLUMNS])
names = [c for c, _ in INTERACTION_COLUMNS]


def rows_of(table):
    return [r.asDict() for r in spark.table(table).collect()] if spark.catalog.tableExists(table) else []


def as_tuple(record):
    return tuple(record[c] for c in names)


m365 = spark.table('a365_m365_person_week') if spark.catalog.tableExists('a365_m365_person_week') else None
parts = [] if m365 is None else [m365.rdd.map(lambda r: r.asDict()).flatMap(m365_interactions).map(as_tuple)]
agent_dim, agent_day, billed_day = rows_of('a365_agent_dim'), rows_of('a365_agent_person_day'), rows_of('a365_agent_billed_day')
taxonomy, usecase_day = rows_of('a365_task_taxonomy_dim'), rows_of('a365_usecase_activity_day')
impact, agent_usecase, usecase_dim = (rows_of('a365_agent_impact_session'), rows_of('a365_agent_usecase_person_day'),
                                      rows_of('a365_usecase_dim'))
others = [as_tuple(r) for r in build_interactions(
    [], agent_day, billed_day, rows_of('a365_cowork_person_day'),
    agent_dim, person_map, usecase_rows=usecase_day,
    taxonomy_rows=taxonomy, cowork_usecase_rows=rows_of('a365_cowork_usecase_day'),
    agent_impact_rows=impact, github_rows=rows_of('a365_github_person_day'),
    agent_usecase_rows=agent_usecase, usecase_dim_rows=usecase_dim)]
interactions = spark.createDataFrame(others, interaction_schema)
for part in parts:
    interactions = spark.createDataFrame(part, interaction_schema).unionByName(interactions)
interactions.write.format('delta').mode('overwrite').option('overwriteSchema', 'true').saveAsTable(INTERACTIONS)
interactions = spark.table(INTERACTIONS)
span = interactions.agg(F.count('*'), F.min('InteractionDate'), F.max('InteractionDate')).first()
status.append({'TableName': INTERACTIONS, 'Source': 'exports', 'Status': 'loaded', 'RowCount': span[0],
               'MinDate': span[1], 'MaxDate': span[2], 'LoadedAt': loaded_at,
               'Detail': 'Modelled from export counts: one row per action, agent session, Cowork task or active '
                         'GitHub Copilot day; use-case categories and modelled hours come from the use-case exports when loaded.'})

# Agent job types and units of work (agent_job.py): the tables the audit-log route writes, keyed by AgentId.
overrides = {}
if spark.catalog.tableExists(AGENT_JOB_OVERRIDES):
    override_table = spark.table(AGENT_JOB_OVERRIDES)
    override_cols = {norm(c): c for c in override_table.columns}
    if 'key' in override_cols and 'jobtype' in override_cols:
        overrides = build_job_overrides(tuple(r) for r in override_table.select(
            override_cols['key'], override_cols['jobtype']).collect())
job_agents, job_activity = agent_job_inputs(agent_dim, taxonomy, usecase_day, impact, agent_day, billed_day,
                                            usecase_dim, agent_usecase)
job_rows = agent_job_rows(job_agents, overrides)
JOB_SPARK_TYPES = {'text': T.StringType(), 'number': T.DoubleType(), 'date': T.DateType(), 'bool': T.BooleanType()}
for table, records, detail in (
        ('agent_job_types', job_rows, f'{len(overrides)} override key(s); jobs from use-case behaviours, then agent names.'),
        ('agent_output_day', output_rows(job_activity, job_rows),
         'Units of work from Agent 365 use-case sessions, evaluations and completions, else agent sessions.')):
    columns = AGENT_JOB_TABLES[table]
    schema = T.StructType([T.StructField(c, JOB_SPARK_TYPES[k], True) for c, k in columns])
    (spark.createDataFrame([tuple(r[c] for c, _ in columns) for r in records], schema).write.format('delta')
        .mode('overwrite').option('overwriteSchema', 'true').saveAsTable(table))
    dates = [r['Date'] for r in records if r.get('Date')]
    status.append({'TableName': table, 'Source': 'exports', 'Status': 'loaded', 'RowCount': len(records),
                   'MinDate': min(dates) if dates else None, 'MaxDate': max(dates) if dates else None,
                   'LoadedAt': loaded_at, 'Detail': detail})

status_schema = T.StructType([
    T.StructField('TableName', T.StringType()), T.StructField('Source', T.StringType()),
    T.StructField('Status', T.StringType()), T.StructField('RowCount', T.LongType()),
    T.StructField('MinDate', T.DateType()), T.StructField('MaxDate', T.DateType()),
    T.StructField('LoadedAt', T.StringType()), T.StructField('Detail', T.StringType())])
(spark.createDataFrame(status, status_schema).write.format('delta').mode('overwrite')
    .option('overwriteSchema', 'true').saveAsTable(LOAD_STATUS))
for s in status:
    print(f"{s['TableName']}: {s['Status']}, {s['RowCount']} rows")
'''


def embedded_source(text, marker=MARKER):
    tree = ast.parse(text)
    skip = 0
    for node in tree.body:
        if (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)
                and isinstance(node.value.value, str)) or (
                isinstance(node, ast.ImportFrom) and node.module == "__future__"):
            skip = node.end_lineno
        else:
            break
    return marker + "\n" + "\n".join(text.splitlines()[skip:]).strip() + "\n"


def build_notebook():
    def cell(kind, text, parameters=False):
        value = {"cell_type": kind, "metadata": {}, "source": text.splitlines(keepends=True)}
        if kind == "code":
            value.update(execution_count=None, outputs=[])
        if parameters:
            value["metadata"]["tags"] = ["parameters"]
        return value

    return {
        "nbformat": 4, "nbformat_minor": 5,
        "metadata": {"kernel_info": {"name": "synapse_pyspark"},
                     "kernelspec": {"display_name": "Synapse PySpark", "language": "Python", "name": "synapse_pyspark"},
                     "language_info": {"name": "python"}},
        "cells": [
            cell("markdown", "# DataHub App: A365 Core Processor\n\nPreview. Builds the A365 Core tables from the "
                 "`a365_raw_*` tables the A365 dataflow lands from Viva Insights exports. Fact history is kept: "
                 "each run replaces only the dates the export holds. See in-progress/a365-core/README.md.\n"),
            cell("code", CONFIG, True),
            cell("code", embedded_source(MODULE.read_text(encoding="utf-8")) + "\n\n"
                 + embedded_source(JOB_MODULE.read_text(encoding="utf-8"), JOB_MARKER)),
            cell("code", RUNTIME),
        ],
    }


if __name__ == "__main__":
    NOTEBOOK.write_text(json.dumps(build_notebook(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print("Generated DataHub_A365_Core_Processor.ipynb.")
