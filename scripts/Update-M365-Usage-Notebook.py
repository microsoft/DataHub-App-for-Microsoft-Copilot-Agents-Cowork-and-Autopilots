"""Generate the standalone M365 Usage Analytics Fabric notebook."""
from __future__ import annotations

import ast
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "core" / "valuelens_core" / "m365_usage.py"
NOTEBOOK = ROOT / "fabric" / "notebooks" / "M365_Usage_Audit_Ingester.ipynb"
MARKER = "# Shared M365 usage logic, copied from core/valuelens_core/m365_usage.py"

CONFIG = '''# Configure in the DataHub App installer; history is a separate opt-in.
TENANT_ID = ''
CLIENT_ID = ''
CLIENT_SECRET = ''
MODE = 'incremental'
BACKFILL_DAYS = 30
GRAPH_FOR_HISTORY = False
TIME_BUDGET_MIN = 90
'''

RUNTIME = '''import logging
import requests
import msal
from delta.tables import DeltaTable
from pyspark.sql import functions as F, types as T

if MODE not in ('incremental', 'backfill'):
    raise ValueError("MODE must be incremental or backfill.")
if not all((TENANT_ID, CLIENT_ID, CLIENT_SECRET)):
    raise ValueError("Configure the app registration and secret through the DataHub App installer.")
if not 1 <= int(BACKFILL_DAYS) <= 180 or not 1 <= int(TIME_BUDGET_MIN) <= 300:
    raise ValueError("History must be 1-180 days and the collection budget 1-300 minutes.")
if not notebookutils.runtime.context.get('defaultLakehouseId'):
    raise ValueError("Attach the DataHub App lakehouse as the notebook's default lakehouse.")
# Fabric lists schemas as `workspace.lakehouse.schema`.
if 'dbo' not in [r[0].split('.')[-1].strip('`') for r in spark.sql('SHOW SCHEMAS').collect()]:
    raise ValueError("M365 Usage Analytics requires a schema-enabled lakehouse with dbo.")

root = Path('/lakehouse/default/Files/_m365_usage')
root.mkdir(parents=True, exist_ok=True)
app = msal.ConfidentialClientApplication(
    CLIENT_ID, authority='https://login.microsoftonline.com/' + TENANT_ID,
    client_credential=CLIENT_SECRET,
)

def get_token(audience):
    result = app.acquire_token_for_client(scopes=[audience + '/.default'])
    if 'access_token' not in result:
        raise RuntimeError('M365 usage sign-in failed: ' + result.get('error', 'unknown_error'))
    return result['access_token']

event_schema = T.StructType([
    T.StructField(name, T.LongType() if name in COUNT_FIELDS else T.StringType(), True)
    for name in EVENT_FIELDS
])
status_schema = 'Source string, Status string, From string, Through string, Rows long, Detail string, CoverageDays long, CopilotCoverageDays long'

def write_status(rows, days=0, copilot_days=0):
    values = [dict(row, CoverageDays=days, CopilotCoverageDays=copilot_days) for row in rows]
    (spark.createDataFrame(values, status_schema).write.format('delta').mode('overwrite')
        .saveAsTable('dbo.m365_usage_source_status'))

def merge_events(name, frame):
    if not spark.catalog.tableExists(name):
        frame.write.format('delta').mode('errorifexists').partitionBy('CreationDate').saveAsTable(name)
    elif not frame.isEmpty():
        (DeltaTable.forName(spark, name).alias('t').merge(frame.alias('s'), 't.Id = s.Id')
            .whenMatchedUpdateAll().whenNotMatchedInsertAll().execute())

def publish(paths, affected_dates):
    # Spark executors read the OneLake paths, not the driver's local mount.
    sources = ['Files/_m365_usage/' + path.name for path in sorted(set(paths))]
    frame = (spark.read.schema(event_schema).option('multiLine', True).json(sources)
             if sources else spark.createDataFrame([], event_schema))
    if not frame.filter(F.col('Id').isNull() | F.col('CreationDate').isNull()).isEmpty():
        raise ValueError('Invalid staged M365 usage schema; preserve the journal for repair.')
    if not (frame.groupBy('Id').agg(F.countDistinct(F.struct(*EVENT_FIELDS)).alias('versions'))
            .filter('versions > 1').isEmpty()):
        raise ValueError('Conflicting audit payloads share an identity; no data published.')
    frame = frame.dropDuplicates(['Id']).cache()
    try:
        regular = frame.filter(~F.col('Operation').isin(*AI_OPERATIONS))

        def discover_dates():
            dates = regular.select('CreationDate')
            if spark.catalog.tableExists('dbo.m365_usage_events'):
                previous = spark.table('dbo.m365_usage_events').join(regular.select('Id'), 'Id', 'inner')
                dates = dates.union(previous.select('CreationDate'))
            return [r[0] for r in dates.distinct().collect()]

        affected = affected_dates(discover_dates)
        merge_events('dbo.m365_usage_events', regular)
        merge_events('dbo.ai_app_interactions', frame.filter(F.col('Operation') == AI_OPERATIONS[0]))
        merge_events('dbo.connected_ai_app_interactions', frame.filter(F.col('Operation') == AI_OPERATIONS[1]))
        ledger = spark.table('dbo.m365_usage_events')
        selected = ledger.filter(F.col('CreationDate').isin(affected))
        rollup = selected.groupBy(*ROLLUP_KEYS).agg(
            *[F.sum(name).alias(name) for name in COUNT_FIELDS],
            F.min('CreationTime').alias('CreationTime'),
            F.max('MaxCreationTime').alias('MaxCreationTime'),
        )
        target = 'dbo.m365_usage_rollup'
        if not spark.catalog.tableExists(target):
            rollup.write.format('delta').mode('errorifexists').partitionBy('CreationDate').saveAsTable(target)
        elif affected:
            if any(not re.fullmatch(r'\\d{4}-\\d{2}-\\d{2}T00:00:00.000Z', day) for day in affected):
                raise ValueError('Invalid staged UTC date.')
            predicate = 'CreationDate IN (' + ','.join("'" + day + "'" for day in affected) + ')'
            (rollup.write.format('delta').mode('overwrite').option('replaceWhere', predicate)
                .saveAsTable(target))
    finally:
        frame.unpersist()

now = datetime.now(timezone.utc)
# An exclusive file prevents overlapping invocations from racing the cursor and rollup replacement.
lock = root / 'writer.lock'
try:
    fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
except FileExistsError as exc:
    raise RuntimeError("Another M365 usage load owns writer.lock. After confirming no run is active, remove that lock to recover a crashed run.") from exc
os.close(fd)
try:
    journal = Journal(root)
    write_status([{'Source': s, 'Status': 'running', 'From': '', 'Through': stamp(now),
                   'Rows': 0, 'Detail': 'Report refresh must wait for this load.'} for s in STREAMS])
    days = int(BACKFILL_DAYS) if MODE == 'backfill' else 0
    if days and str(GRAPH_FOR_HISTORY).lower() not in ('true', '1'):
        raise ValueError('Enable M365 usage Graph history explicitly before a backfill.')
    recovered = journal.publish_pending(publish, write_status) if 'publication' in journal.state else None
    if recovered != days:
        collector = Collector(TENANT_ID, get_token, journal, requests.Session(), TIME_BUDGET_MIN)
        if days:
            # Keep fixed windows across retries instead of creating another set of Graph queries.
            history = journal.state.get('history')
            if not history or history.get('committed'):
                history = {'start': stamp(now - timedelta(days=days)), 'end': stamp(now)}
                journal.state['history'] = history
                journal.save()
            collector.collect_history(history['start'], history['end'])
        collector.collect_feed(now)
        core_path = Path('/lakehouse/default/Files/_audit_staging/_manifest.json')
        core_manifest = json.loads(core_path.read_text(encoding='utf-8')) if core_path.exists() else {}
        journal.stage_publication(collector, copilot_coverage_days(core_manifest, now), days)
        journal.publish_pending(publish, write_status)
except Exception as exc:
    # Do not put raw API responses or tokens into the status table.
    logging.exception('M365 usage load failed; checkpoint retained.')
    write_status([{'Source': s, 'Status': 'error', 'From': '', 'Through': stamp(now),
                   'Rows': 0, 'Detail': type(exc).__name__ + ': inspect the failed notebook run and rerun to resume.'}
                  for s in STREAMS])
    raise
finally:
    lock.unlink()
print('M365 usage metadata published; coverage and source status are available in dbo.m365_usage_source_status.')
'''


def embedded_source(text):
    tree = ast.parse(text)
    skip = 0
    for node in tree.body:
        if (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)
                and isinstance(node.value.value, str)) or (
                isinstance(node, ast.ImportFrom) and node.module == "__future__"):
            skip = node.end_lineno
        else:
            break
    return MARKER + "\n" + "\n".join(text.splitlines()[skip:]).strip() + "\n"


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
            cell("markdown", "# DataHub App: M365 Usage Analytics\n\nOptional Fabric-only metadata collection. "
                 "Requires unified audit logging and ActivityFeed.Read. New subscriptions can take 12 hours. "
                 "Non-Microsoft AI logging may require separate Purview licensing/billing; this notebook never enables it. "
                 "Empty content is not proof that optional logging is enabled. See docs/M365-USAGE.md.\n"),
            cell("code", CONFIG, True),
            cell("code", embedded_source(MODULE.read_text(encoding="utf-8"))),
            cell("code", RUNTIME),
        ],
    }


if __name__ == "__main__":
    NOTEBOOK.write_text(json.dumps(build_notebook(), indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print("Generated M365_Usage_Audit_Ingester.ipynb.")
