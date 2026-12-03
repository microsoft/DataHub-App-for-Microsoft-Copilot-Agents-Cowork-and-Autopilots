"""Collect Copilot Cost Management data using the jobs' Graph identity: the aggregate reports, and the Cowork
population and per-user credits."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

import duckdb

from valuelens_core import cost_management

from .agent_evaluator import resolve_upns
from .consumption import TableState, sql_list

log = logging.getLogger("valuelens_jobs.collect.cost_management")

SERVICE = "copilot_cost_service_daily"
FUNDING = "copilot_cost_funding_monthly"
BALANCE = "copilot_cost_balance"
POLICY = cost_management.POLICY_TABLE
MEMBERS = cost_management.MEMBERS_TABLE
WEEKLY = cost_management.WEEKLY_TABLE
SCHEMAS = {
    SERVICE: [("usage_date", "DATE"), ("service_id", "VARCHAR"), ("consumed_quantity", "DOUBLE"),
              ("unit", "VARCHAR")],
    FUNDING: [("usage_month", "DATE"), ("funding_class", "VARCHAR"), ("consumed_quantity", "DOUBLE"),
              ("unit", "VARCHAR"), ("latest_source_datetime", "VARCHAR")],
    BALANCE: [("snapshot_at", "TIMESTAMP"), ("billing_method", "VARCHAR"), ("purchased_quantity", "DOUBLE"),
              ("consumed_quantity", "DOUBLE"), ("remaining_quantity", "DOUBLE"), ("unit", "VARCHAR"),
              ("last_modified_datetime", "VARCHAR")],
    **cost_management.COWORK_SCHEMAS,
}


def _status(row, field):
    status = row.get("dataStatus")
    if status is not None and not isinstance(status, dict):
        raise ValueError("Cost Management dataStatus must be an object or null")
    value = (status or {}).get(field)
    if value is not None and not isinstance(value, str):
        raise ValueError(f"Cost Management dataStatus.{field} must be a string or null")
    return value


def collect_cost_management(api, store, settings, *, now=None):
    """Fetch complete report windows and the Cowork reads before writing any table; retain earlier days, months
    and weeks, and former Cowork members."""
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValueError("Current time must include a timezone")
    now = now.astimezone(timezone.utc)
    today = now.date()
    group_ids = cost_management.parse_group_ids(settings.cowork_group_ids)
    initial = not any(name.endswith(".parquet") for name in store.list(f"raw/{SERVICE}"))
    days = [today - timedelta(days=n) for n in range(1, 31 if initial else 8)]
    current_month = today.replace(day=1)
    previous_month = (current_month - timedelta(days=1)).replace(day=1)
    months = [previous_month, current_month]

    con = duckdb.connect()
    try:
        state = TableState(con, store, SCHEMAS, container="raw")
        state.load()
        balances = cost_management.tenant_balance(api.get)
        usage = {day: cost_management.service_usage(api.get, day, now=now) for day in days}
        funding = [(month, row) for month in months
                   for row in cost_management.funding_usage(api.get, month.strftime("%Y-%m"))]
        cowork = cost_management.cowork_tables(
            api.get, initial=state.count(WEEKLY) == 0, now=now, group_ids=group_ids, service_days=usage,
            resolve_upns=lambda ids: resolve_upns(api, ids))
        for warning in cowork.warnings:
            log.warning("  %s", warning)
        rows = {
            SERVICE: [(day, row["serviceId"], row["consumedQuantity"], row["unit"])
                      for day in days for row in usage[day]],
            FUNDING: [(month, row["fundingClass"], row["consumedQuantity"], row["unit"],
                       _status(row, "latestSourceDateTime")) for month, row in funding],
            BALANCE: [(now.replace(tzinfo=None), row["billingMethod"], row.get("purchasedQuantity"),
                       row["consumedQuantity"], row.get("remainingQuantity"), row["unit"],
                       _status(row, "lastModifiedDateTime")) for row in balances],
            POLICY: cowork.policies,
            MEMBERS: cowork.members,
            WEEKLY: cowork.weekly,
        }
        for table, table_rows in rows.items():
            columns = SCHEMAS[table]
            con.execute(f"CREATE TEMP TABLE incoming_{table} (" +
                        ", ".join(f'"{name}" {kind}' for name, kind in columns) + ")")
            if table_rows:
                placeholders = ", ".join("?" for _ in columns)
                con.executemany(f"INSERT INTO incoming_{table} VALUES ({placeholders})", table_rows)
        state.delete(SERVICE, f"usage_date IN ({sql_list(d.isoformat() for d in days)})")
        state.merge(SERVICE, f"incoming_{SERVICE}", ["usage_date", "service_id"])
        state.delete(FUNDING, f"usage_month IN ({sql_list(d.isoformat() for d in months)})")
        state.merge(FUNDING, f"incoming_{FUNDING}", ["usage_month", "funding_class"])
        state.replace(BALANCE, f"incoming_{BALANCE}")
        # A Cowork table whose reads were skipped (None) keeps its rows; a missing one is created empty.
        if cowork.policies is not None or not state.exists(POLICY):
            state.replace(POLICY, f"incoming_{POLICY}")
        if cowork.members is not None:
            # Members seen before keep the day they were first seen; only this run's members are current.
            match = " AND ".join(f"t.{key} IS NOT DISTINCT FROM s.{key}" for key in cost_management.MEMBER_KEY)
            con.execute(f"UPDATE incoming_{MEMBERS} AS s SET first_seen_date = t.first_seen_date "
                        f"FROM {MEMBERS} AS t WHERE {match} AND t.first_seen_date IS NOT NULL")
            con.execute(f"UPDATE {MEMBERS} SET is_current = false")
            state.merge(MEMBERS, f"incoming_{MEMBERS}", cost_management.MEMBER_KEY)
        elif not state.exists(MEMBERS):
            state.replace(MEMBERS, f"incoming_{MEMBERS}")
        if cowork.weekly is not None and cowork.weeks:
            state.delete(WEEKLY, f"metric_date IN ({sql_list(week.isoformat() for week in cowork.weeks)})")
            state.merge(WEEKLY, f"incoming_{WEEKLY}", cost_management.WEEKLY_KEY)
        elif not state.exists(WEEKLY):
            state.replace(WEEKLY, f"incoming_{WEEKLY}")
        return state.save()
    finally:
        con.close()
