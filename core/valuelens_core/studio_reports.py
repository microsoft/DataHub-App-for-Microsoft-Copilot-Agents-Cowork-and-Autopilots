"""Validate Power Platform preview report pairs before they are ingested."""
from __future__ import annotations

import base64
import csv
import gzip
import io
import json
import math
from datetime import date, datetime


PACKAGE_LIMIT = 32 * 1024 * 1024
REPORT_LIMIT = 16 * 1024 * 1024
FEATURE_REQUIRED = ("ConsumptionDate", "Product", "ResourceType", "BilledCredits", "NonBilledCredits")
BILLING_REQUIRED = ("BilledDate", "CapacityPackCreditsConsumed", "PayGoConsumedQuantity")


def _text(payload):
    if isinstance(payload, dict) and isinstance(payload.get("$content"), str):
        data = base64.b64decode(payload["$content"], validate=True)
    elif isinstance(payload, str):
        data = payload.encode("utf-8")
    else:
        raise ValueError("Report must be CSV text or a connector binary wrapper")
    if data.startswith(b"\x1f\x8b"):
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
            data = stream.read(REPORT_LIMIT + 1)
    if len(data) > REPORT_LIMIT:
        raise ValueError("Decoded report exceeds the size limit")
    return data.decode("utf-8-sig")


def _rows(payload, required):
    reader = csv.DictReader(io.StringIO(_text(payload), newline=""))
    if not reader.fieldnames:
        raise ValueError("Report has no CSV header")
    names = {name.strip().lower(): name for name in reader.fieldnames}
    if len(names) != len(reader.fieldnames) or any(name.lower() not in names for name in required):
        raise ValueError(f"Report has duplicate headers or is missing required columns: {', '.join(required)}")
    rows = []
    for row in reader:
        if None in row:
            raise ValueError("Report row has more fields than its header")
        rows.append({key: row.get(original) for key, original in names.items()})
    return rows


def _amount(row, name, optional=False):
    raw = row.get(name.lower())
    if raw is None or not raw.strip():
        if optional:
            return None
        raise ValueError(f"Report row is missing {name}")
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"Report row has a nonnumeric {name}") from exc
    if not math.isfinite(value):
        raise ValueError(f"Report row has a nonfinite {name}")
    return value


def _day(row, name, start, end):
    raw = row.get(name.lower())
    try:
        value = (raw or "").strip()
        day = date.fromisoformat(value[:10])
        if len(value) > 10:
            datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"Report row has an invalid {name}") from exc
    if not start <= day <= end:
        raise ValueError(f"Report row has {name} outside the requested range")
    return day


def parse_pair(data: bytes, *, today: date):
    """Return a fully validated report pair, preserving optional source columns."""
    if len(data) > PACKAGE_LIMIT:
        raise ValueError("Report package exceeds the size limit")
    package = json.loads(data)
    if not isinstance(package, dict) or not all(k in package for k in ("startDate", "endDate", "feature", "billing")):
        raise ValueError("Report package is not a complete pair")
    try:
        start, end = date.fromisoformat(package["startDate"]), date.fromisoformat(package["endDate"])
    except (TypeError, ValueError) as exc:
        raise ValueError("Report package has an invalid reporting range") from exc
    if end < start or (end - start).days >= 30 or end >= today:
        raise ValueError("Report package has an invalid or future reporting range")
    feature = _rows(package["feature"], FEATURE_REQUIRED)
    billing = _rows(package["billing"], BILLING_REQUIRED)
    for row in feature:
        row["consumptiondate"] = _day(row, "ConsumptionDate", start, end)
        row["billedcredits"] = _amount(row, "BilledCredits")
        row["nonbilledcredits"] = _amount(row, "NonBilledCredits")
    allocations = {}
    for row in billing:
        row["billeddate"] = _day(row, "BilledDate", start, end)
        row["capacitypackcreditsconsumed"] = _amount(row, "CapacityPackCreditsConsumed")
        row["paygconsumedquantity"] = _amount(row, "PayGoConsumedQuantity")
        row["allocatedcapacitypackcredits"] = _amount(row, "AllocatedCapacityPackCredits", optional=True)
        key = (row["billeddate"], (row.get("environmentid") or "").strip() or None,
               (row.get("entitlementid") or "").strip() or None)
        allocated = row["allocatedcapacitypackcredits"]
        if allocated is not None and key in allocations and allocations[key] != allocated:
            raise ValueError("Billing report has inconsistent allocated capacity")
        if allocated is not None:
            allocations[key] = allocated
    return start, end, feature, billing
