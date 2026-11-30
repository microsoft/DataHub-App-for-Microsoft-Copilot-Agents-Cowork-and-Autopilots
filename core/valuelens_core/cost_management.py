"""Read the aggregate Microsoft Graph beta Copilot Cost Management endpoints."""
from __future__ import annotations

import math
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit


ROOT = "https://graph.microsoft.com/beta/copilot/costManagement"


def _read(get, url, label):
    response = get(url)
    if not 200 <= response.status_code < 300:
        raise RuntimeError(f"{label}: Microsoft Graph returned HTTP {response.status_code}")
    body = response.json()
    if not isinstance(body, dict):
        raise ValueError(f"{label}: expected a JSON object")
    return body


def _collection(get, url, label):
    rows = []
    seen = set()
    while url:
        parsed = urlsplit(url)
        if parsed.scheme != "https" or parsed.netloc.lower() != "graph.microsoft.com":
            raise ValueError(f"{label}: unsafe continuation URL")
        if url in seen:
            raise ValueError(f"{label}: continuation URL repeated")
        seen.add(url)
        body = _read(get, url, label)
        value = body.get("value")
        if not isinstance(value, list) or not all(isinstance(row, dict) for row in value):
            raise ValueError(f"{label}: expected a collection of JSON objects")
        rows.extend(value)
        url = body.get("@odata.nextLink")
        if url is not None and (not isinstance(url, str) or not url):
            raise ValueError(f"{label}: invalid continuation URL")
    return rows


def _validate(rows, key, label, *, optional_quantities=()):
    seen = set()
    for row in rows:
        identity = row.get(key)
        if not isinstance(identity, str) or not identity.strip() or identity in seen:
            raise ValueError(f"{label}: missing or duplicate {key}")
        seen.add(identity)
        if not isinstance(row.get("unit"), str) or not row["unit"].strip():
            raise ValueError(f"{label}: missing unit")
        for field in ("consumedQuantity", *optional_quantities):
            value = row.get(field)
            if value is None and field in optional_quantities:
                continue
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError(f"{label}: invalid {field}")
    return rows


def tenant_balance(get):
    """Return the snapshot unchanged, including its billing methods and freshness."""
    body = _read(get, f"{ROOT}/getTenantCreditBalance", "Tenant credit balance")
    balances = body.get("billingMethodBalances")
    if not isinstance(balances, list) or not all(isinstance(row, dict) for row in balances):
        raise ValueError("Tenant credit balance: expected billingMethodBalances")
    return _validate(balances, "billingMethod", "Tenant credit balance",
                     optional_quantities=("purchasedQuantity", "remainingQuantity"))


def service_usage(get, day: date, *, now: datetime | None = None):
    """Read one completed UTC day, following each server-provided continuation."""
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValueError("Current time must include a timezone")
    if isinstance(day, datetime) or not isinstance(day, date) or day >= now.astimezone(timezone.utc).date():
        raise ValueError("Service usage requires a completed UTC day")
    end = day + timedelta(days=1)
    query = urlencode({"startDate": day.isoformat(), "endDate": end.isoformat(), "$top": 100})
    rows = _collection(get, f"{ROOT}/usageReports/serviceUsageRecords?{query}", "Service usage")
    return _validate(rows, "serviceId", "Service usage")


def funding_usage(get, month: str):
    """Read funding classes for one UTC calendar month."""
    try:
        parsed = datetime.strptime(month, "%Y-%m")
    except (ValueError, TypeError) as exc:
        raise ValueError("Funding usage requires a YYYY-MM month") from exc
    if parsed.strftime("%Y-%m") != month:
        raise ValueError("Funding usage requires a YYYY-MM month")
    query = urlencode({"month": month})
    rows = _collection(get, f"{ROOT}/usageReports/fundingUsageRecords?{query}", "Funding usage")
    return _validate(rows, "fundingClass", "Funding usage")
