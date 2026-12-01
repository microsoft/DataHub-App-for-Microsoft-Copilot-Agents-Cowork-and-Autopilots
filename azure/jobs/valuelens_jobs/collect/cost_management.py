"""Collect aggregate Copilot Cost Management data using the jobs' Graph identity."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import duckdb

from valuelens_core import cost_management

from .consumption import TableState, sql_list


SERVICE = "copilot_cost_service_daily"
FUNDING = "copilot_cost_funding_monthly"
BALANCE = "copilot_cost_balance"
SCHEMAS = {
    SERVICE: [("usage_date", "DATE"), ("service_id", "VARCHAR"), ("consumed_quantity", "DOUBLE"),
              ("unit", "VARCHAR")],
    FUNDING: [("usage_month", "DATE"), ("funding_class", "VARCHAR"), ("consumed_quantity", "DOUBLE"),
              ("unit", "VARCHAR"), ("latest_source_datetime", "VARCHAR")],
    BALANCE: [("snapshot_at", "TIMESTAMP"), ("billing_method", "VARCHAR"), ("purchased_quantity", "DOUBLE"),
              ("consumed_quantity", "DOUBLE"), ("remaining_quantity", "DOUBLE"), ("unit", "VARCHAR"),
              ("last_modified_datetime", "VARCHAR")],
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
    """Fetch complete report windows before writing any table; retain earlier days and months."""
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValueError("Current time must include a timezone")
    now = now.astimezone(timezone.utc)
    today = now.date()
    initial = not any(name.endswith(".parquet") for name in store.list(f"raw/{SERVICE}"))
    days = [today - timedelta(days=n) for n in range(1, 31 if initial else 8)]
    current_month = today.replace(day=1)
    previous_month = (current_month - timedelta(days=1)).replace(day=1)
    months = [previous_month, current_month]

    balances = cost_management.tenant_balance(api.get)
    services = [(day, row) for day in days for row in cost_management.service_usage(api.get, day, now=now)]
    funding = [(month, row) for month in months
               for row in cost_management.funding_usage(api.get, month.strftime("%Y-%m"))]
    balance_rows = [(now.replace(tzinfo=None), row["billingMethod"], row.get("purchasedQuantity"),
                     row["consumedQuantity"], row.get("remainingQuantity"), row["unit"],
                     _status(row, "lastModifiedDateTime")) for row in balances]
    service_rows = [(day, row["serviceId"], row["consumedQuantity"], row["unit"]) for day, row in services]
    funding_rows = [(month, row["fundingClass"], row["consumedQuantity"], row["unit"],
                     _status(row, "latestSourceDateTime")) for month, row in funding]

    con = duckdb.connect()
    try:
        state = TableState(con, store, SCHEMAS, container="raw")
        state.load()
        for table, rows in ((SERVICE, service_rows), (FUNDING, funding_rows), (BALANCE, balance_rows)):
            columns = SCHEMAS[table]
            con.execute(f"CREATE TEMP TABLE incoming_{table} (" +
                        ", ".join(f'"{name}" {kind}' for name, kind in columns) + ")")
            if rows:
                placeholders = ", ".join("?" for _ in columns)
                con.executemany(f"INSERT INTO incoming_{table} VALUES ({placeholders})", rows)
        state.delete(SERVICE, f"usage_date IN ({sql_list(d.isoformat() for d in days)})")
        state.merge(SERVICE, f"incoming_{SERVICE}", ["usage_date", "service_id"])
        state.delete(FUNDING, f"usage_month IN ({sql_list(d.isoformat() for d in months)})")
        state.merge(FUNDING, f"incoming_{FUNDING}", ["usage_month", "funding_class"])
        state.replace(BALANCE, f"incoming_{BALANCE}")
        return state.save()
    finally:
        con.close()
