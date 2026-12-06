"""Read the Microsoft Graph beta Copilot Cost Management endpoints, and build the Cowork tables from them."""
from __future__ import annotations

import math
import re
from datetime import date, datetime, timedelta, timezone
from urllib.parse import quote, urlencode, urlsplit


ROOT = "https://graph.microsoft.com/beta/copilot/costManagement"
GRAPH = "https://graph.microsoft.com/v1.0"


class GraphHTTPError(RuntimeError):
    """Microsoft Graph answered outside 2xx; status is the HTTP status."""

    def __init__(self, label, status):
        super().__init__(f"{label}: Microsoft Graph returned HTTP {status}")
        self.label = label
        self.status = status


def _read(get, url, label):
    response = get(url)
    if not 200 <= response.status_code < 300:
        raise GraphHTTPError(label, response.status_code)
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


def _utc_now(now):
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValueError("Current time must include a timezone")
    return now.astimezone(timezone.utc)


def _day_query(day, now, label):
    today = _utc_now(now).date()
    if isinstance(day, datetime) or not isinstance(day, date) or day >= today:
        raise ValueError(f"{label} requires a completed UTC day")
    end = day + timedelta(days=1)
    return urlencode({"startDate": day.isoformat(), "endDate": end.isoformat(), "$top": 100})


def service_usage(get, day: date, *, now: datetime | None = None):
    """Read one completed UTC day, following each server-provided continuation."""
    query = _day_query(day, now, "Service usage")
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


# Viva's convention for usage outside any spending policy.
OUTSIDE_POLICY = "00000000-0000-0000-0000-000000000000"
UNATTRIBUTED = "unattributed"
# Viva's ServiceName values; any other service shows its serviceId.
SERVICE_NAMES = {"cowork": "Cowork", "workIQ": "WorkIQ", UNATTRIBUTED: "Other"}
POLICY_TABLE = "copilot_cost_policy"
MEMBERS_TABLE = "cowork_policy_members"
WEEKLY_TABLE = "cowork_credits_api_weekly"
MEMBER_KEY = ["user_id", "spending_policy_id", "source"]
WEEKLY_KEY = ["person_id", "service_id", "spending_policy_id", "metric_date"]
COWORK_SCHEMAS = {
    POLICY_TABLE: [("spending_policy_id", "VARCHAR"), ("name", "VARCHAR"), ("plan_limit", "DOUBLE"),
                   ("user_limit", "DOUBLE"), ("included_services", "VARCHAR"), ("audience_type", "VARCHAR"),
                   ("status", "VARCHAR"), ("billing_methods", "VARCHAR"), ("cowork_enabled", "BOOLEAN"),
                   ("workiq_enabled", "BOOLEAN"), ("member_count", "BIGINT"), ("snapshot_at", "TIMESTAMP"),
                   ("_loaded_at", "TIMESTAMP")],
    MEMBERS_TABLE: [("user_id", "VARCHAR"), ("user_principal_name", "VARCHAR"), ("spending_policy_id", "VARCHAR"),
                    ("group_id", "VARCHAR"), ("source", "VARCHAR"), ("is_primary", "BOOLEAN"),
                    ("first_seen_date", "DATE"), ("last_seen_date", "DATE"), ("is_current", "BOOLEAN"),
                    ("_loaded_at", "TIMESTAMP")],
    WEEKLY_TABLE: [("person_id", "VARCHAR"), ("user_principal_name", "VARCHAR"), ("entra_id", "VARCHAR"),
                   ("people_historical_id", "VARCHAR"), ("service_id", "VARCHAR"), ("service_name", "VARCHAR"),
                   ("spending_policy_id", "VARCHAR"), ("metric_date", "DATE"), ("session_count", "INTEGER"),
                   ("spending_policy_limit", "BIGINT"), ("credits_used", "DOUBLE"), ("user_limit", "BIGINT"),
                   ("is_estimate", "BOOLEAN"), ("days_covered", "INTEGER"), ("_loaded_at", "TIMESTAMP")],
}
_GUID_PATTERN = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_AUDIENCES = {"#microsoft.graph.allUsersSpendingPolicy": "allUsers",
              "#microsoft.graph.selectedGroupsSpendingPolicy": "selectedGroups"}
# The least-privileged permission each read needs when Microsoft Graph returns HTTP 403.
_PERMISSIONS = {
    "Spending policies": "CopilotCostManagement-Policy.Read.All",
    "Service settings": "CopilotCostManagement-Policy.Read.All",
    "Assigned groups": "CopilotCostManagement-Assignment.Read.All",
    "Group members": "GroupMember.Read.All",
    "Users": "User.Read.All",
    "User usage": "CopilotCostManagement-UserData.Read.All",
    "Service balances": "CopilotCostManagement-UserData.Read.All",
}


def _segment(value, label):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label}: missing id")
    return quote(value.strip(), safe="")


def _text(value):
    return (value.strip() or None) if isinstance(value, str) else None


def _whole(value):
    return None if value is None else int(math.floor(value + 0.5))


def spending_policies(get):
    """{policy id: policy}; each policy keeps its @odata.type (all users or selected groups)."""
    policies = {}
    for row in _collection(get, f"{ROOT}/spendingPolicies", "Spending policies"):
        policy_id = _text(row.get("id"))
        if policy_id is None:
            raise ValueError("Spending policies: missing id")
        policies[policy_id] = row
    return policies


def service_settings(get, policy_id):
    """{serviceId: state} for one policy; serviceId is case-sensitive."""
    url = f"{ROOT}/spendingPolicies/{_segment(policy_id, 'Service settings')}/serviceSettings"
    settings = {}
    for row in _collection(get, url, "Service settings"):
        service = _text(row.get("serviceId"))
        if service is not None:
            settings[service] = _text(row.get("state"))
    return settings


def assigned_groups(get, policy_id):
    """The group object IDs (lower case, sorted) a selected-groups policy is assigned to."""
    url = (f"{ROOT}/spendingPolicies/{_segment(policy_id, 'Assigned groups')}"
           "/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups")
    groups = {_text(row.get("id")) for row in _collection(get, url, "Assigned groups")}
    return sorted({group.lower() for group in groups if group})


def _users(rows, keep):
    users = {}
    for row in rows:
        user = _text(row.get("id"))
        if user is not None and keep(row):
            upn = _text(row.get("userPrincipalName"))
            users[user.lower()] = upn.lower() if upn else None
    return users


def group_user_members(get, group_id):
    """{user ID: UPN or None} for a group's users, nested groups included; disabled accounts are skipped."""
    url = (f"{GRAPH}/groups/{_segment(group_id, 'Group members')}/transitiveMembers"
           "?$select=id,userPrincipalName,accountEnabled&$top=999")
    return _users(_collection(get, url, "Group members"),
                  lambda row: row.get("@odata.type", "#microsoft.graph.user") == "#microsoft.graph.user"
                  and row.get("accountEnabled") is not False)


def enabled_member_users(get):
    """{user ID: UPN or None} for every enabled member (not guest) user: an all-users policy's audience."""
    url = f"{GRAPH}/users?$select=id,userPrincipalName,accountEnabled,userType&$top=999"
    return _users(_collection(get, url, "Users"),
                  lambda row: row.get("accountEnabled") is True and row.get("userType") == "Member")


def user_usage(get, day: date, *, now: datetime | None = None):
    """{user ID: row} for one completed UTC day, or None when Microsoft Graph has no data for it (HTTP 404)."""
    query = _day_query(day, now, "User usage")
    try:
        rows = _collection(get, f"{ROOT}/usageReports/userUsageRecords?{query}", "User usage")
    except GraphHTTPError as exc:
        if exc.status == 404:
            return None
        raise
    # Continuations aren't snapshots: a user can appear on more than one page, and the later row wins.
    latest = {}
    for n, row in enumerate(rows):
        user = row.get("userId")
        latest[user.strip().lower() if isinstance(user, str) and user.strip() else n] = row
    _validate(list(latest.values()), "userId", "User usage", optional_quantities=("sessionCount",))
    return latest


def user_cowork_policy(get, user_id):
    """The spending policy that governs this user's Cowork usage, or None."""
    url = (f"{ROOT}/userBalances/{_segment(user_id, 'Service balances')}/serviceBalances"
           "?$filter=serviceId%20eq%20'cowork'")
    for row in _collection(get, url, "Service balances"):
        policy_id = _text(row.get("spendingPolicyId"))
        if row.get("serviceId") == "cowork" and policy_id:
            return policy_id
    return None


def quantity_value(quantity):
    """A costManagementQuantity's value; None when it's unlimited or missing."""
    if quantity is None:
        return None
    if not isinstance(quantity, dict):
        raise ValueError("Spending policies: invalid limit")
    if "unlimited" in str(quantity.get("@odata.type") or "").lower() or quantity.get("value") is None:
        return None
    value = quantity["value"]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Spending policies: invalid limit")
    return float(value)


def week_start(day):
    """The Sunday that starts the day's week, as Viva's MetricDate."""
    return day - timedelta(days=(day.weekday() + 1) % 7)


def parse_group_ids(text):
    """Group object IDs (lower case) from a comma- or semicolon-separated setting; blanks are ignored."""
    ids = []
    for part in re.split(r"[,;\s]+", text or ""):
        if not part:
            continue
        if not _GUID_PATTERN.fullmatch(part):
            raise ValueError(f"Cowork group IDs: {part!r} isn't a group object ID")
        if part.lower() not in ids:
            ids.append(part.lower())
    return ids


def cowork_days(today, *, initial):
    """The completed UTC days to read: 26 whole weeks on the first run, else from the Sunday 8 days back."""
    end = today - timedelta(days=1)
    start = week_start(end) - timedelta(weeks=25) if initial else week_start(today - timedelta(days=8))
    return [start + timedelta(days=n) for n in range((end - start).days + 1)]


def service_shares(rows):
    """({serviceId: share of the day's tenant credits}, whether splitting a user's credits by it is an estimate)."""
    totals = {}
    for row in rows or ():
        if row["consumedQuantity"] > 0:
            service = row["serviceId"].strip()
            totals[service] = totals.get(service, 0.0) + float(row["consumedQuantity"])
    total = sum(totals.values())
    if total <= 0:
        return {UNATTRIBUTED: 1.0}, True
    return {service: quantity / total for service, quantity in totals.items()}, len(totals) > 1


class CoworkTables:
    """The Cowork tables' rows (None leaves that table as it is), the weeks the weekly rows replace, and
    warnings about what couldn't be read."""

    def __init__(self, policies, members, weekly, weeks, warnings):
        self.policies = policies
        self.members = members
        self.weekly = weekly
        self.weeks = weeks
        self.warnings = warnings


def cowork_tables(get, *, initial, now=None, group_ids=(), service_days=None, resolve_upns=None,
                  balance_lookup_limit=500):
    """Read the Cowork population and per-user credits and build the three Cowork tables' rows.

    Everything is read before anything is returned. HTTP 403 skips only the tables that need the read, with a
    warning naming the permission. Any other failed or malformed read leaves all three tables as they are, with
    a warning, so the caller still writes its other tables. When spending policies can't be read (HTTP 403 or
    404) or none has Cowork enabled, the population is group_ids' members. Member rows are the current
    population (is_current). service_days ({day: serviceUsageRecords rows}) reuses days the caller has read.
    resolve_upns(ids) returns {user ID: UPN} for users with usage the membership reads didn't name.
    """
    now = _utc_now(now)
    try:
        return _cowork_tables(get, initial=initial, now=now, group_ids=group_ids, service_days=service_days,
                              resolve_upns=resolve_upns, balance_lookup_limit=balance_lookup_limit)
    except (GraphHTTPError, ValueError) as exc:
        return CoworkTables(None, None, None, [],
                            [f"Cowork reads failed ({exc}); the Cowork tables are left as they are"])


def _cowork_tables(get, *, initial, now, group_ids, service_days, resolve_upns, balance_lookup_limit):
    today = now.date()
    loaded = now.replace(tzinfo=None)
    warnings = []

    def warn(exc, outcome):
        permission = _PERMISSIONS.get(exc.label) if exc.status == 403 else None
        warnings.append(f"{exc}{f' (needs {permission})' if permission else ''}; {outcome}")

    try:
        policies = spending_policies(get)
    except GraphHTTPError as exc:
        if exc.status not in (403, 404):
            raise
        warn(exc, "the Cowork population comes from the Cowork group IDs" if group_ids
             else "set the Cowork group IDs to read the Cowork population")
        policies = None
    settings, limits, audiences = {}, {}, {}
    for policy_id, row in (policies or {}).items():
        limits[policy_id] = (quantity_value(row.get("periodLimit")), quantity_value(row.get("perUserLimit")))
        kind = row.get("@odata.type")
        audiences[policy_id] = _AUDIENCES.get(kind, _text(kind))
    try:
        for policy_id in sorted(policies or {}):
            settings[policy_id] = service_settings(get, policy_id)
    except GraphHTTPError as exc:
        if exc.status != 403:
            raise
        warn(exc, "the Cowork tables are left as they are")
        return CoworkTables(None, None, None, [], warnings)

    def enabled(policy_id, service):
        return settings.get(policy_id, {}).get(service) == "enabled"

    active = [policy_id for policy_id in sorted(settings) if policies[policy_id].get("status") == "enabled"
              and "enabled" in settings[policy_id].values()]
    upns, groups = {}, {}

    def members_of(group):
        if group not in groups:
            try:
                groups[group] = group_user_members(get, group)
            except GraphHTTPError as exc:
                if exc.status != 404:
                    raise
                warn(exc, f"group {group} is skipped")
                groups[group] = {}
            upns.update((user, upn) for user, upn in groups[group].items() if upn)
        return groups[group]

    membership = {}  # {policy id: {user ID: the group they came through, None for all users}}
    population = True
    try:
        everyone = None
        for policy_id in active:
            if audiences[policy_id] == "allUsers":
                if everyone is None:
                    everyone = enabled_member_users(get)
                    upns.update((user, upn) for user, upn in everyone.items() if upn)
                membership[policy_id] = dict.fromkeys(everyone)
            elif audiences[policy_id] == "selectedGroups":
                found = {}
                for group in assigned_groups(get, policy_id):
                    for user in members_of(group):
                        found.setdefault(user, group)
                membership[policy_id] = found
            else:
                warnings.append(f"Spending policy {policy_id}: audience {audiences[policy_id]} isn't known; "
                                "its members aren't read")
    except GraphHTTPError as exc:
        if exc.status != 403:
            raise
        warn(exc, "the Cowork members table is left as it is and credits aren't attributed to a policy")
        population, membership = False, {}
    cowork = [policy_id for policy_id in membership if enabled(policy_id, "cowork")]

    fallback = None
    if population and not cowork and group_ids:
        try:
            fallback = {}
            for group in sorted(set(group_ids)):
                for user in members_of(group):
                    fallback.setdefault(user, group)
        except GraphHTTPError as exc:
            if exc.status != 403:
                raise
            warn(exc, "the Cowork members table is left as it is")
            fallback = None

    weekly = True
    user_days, gaps = {}, []
    if weekly:
        for day in cowork_days(today, initial=initial):
            try:
                rows = user_usage(get, day, now=now)
            except GraphHTTPError as exc:
                if exc.status != 403:
                    raise
                warn(exc, "the Cowork credits table is left as it is")
                weekly, user_days = False, {}
                break
            if rows is None:
                gaps.append(day)
            else:
                user_days[day] = rows
    if weekly and gaps:
        warnings.append(f"User usage: Microsoft Graph has no data for {len(gaps)} day(s) from {gaps[0]} to "
                        f"{gaps[-1]}; they're left out of days_covered")
    services = dict(service_days or {})
    for day in sorted(user_days):
        if user_days[day] and day not in services:
            try:
                services[day] = service_usage(get, day, now=now)
            except GraphHTTPError as exc:
                if exc.status != 404:
                    raise
                warn(exc, f"credits on {day} are unattributed")
                services[day] = []
    with_usage = sorted({user for rows in user_days.values() for user in rows})

    def preferred(policy_ids):
        return min(policy_ids, key=lambda policy_id: (audiences.get(policy_id) != "selectedGroups",
                                                      policy_id.lower()))

    in_cowork = {}
    for policy_id in cowork:
        for user in membership[policy_id]:
            in_cowork.setdefault(user, []).append(policy_id)
    primary = {user: policy_ids[0] for user, policy_ids in in_cowork.items() if len(policy_ids) == 1}
    has_usage = set(with_usage)
    several = sorted((user for user, policy_ids in in_cowork.items() if len(policy_ids) > 1),
                     key=lambda user: (user not in has_usage, user))
    for user in several[:balance_lookup_limit]:
        try:
            found = user_cowork_policy(get, user)
        except GraphHTTPError as exc:
            if exc.status == 404:
                continue
            if exc.status != 403:
                raise
            warn(exc, "users in more than one Cowork policy are attributed to a preferred one")
            break
        match = [policy_id for policy_id in in_cowork[user] if found and policy_id.lower() == found.lower()]
        if match:
            primary[user] = match[0]
    if len(several) > balance_lookup_limit:
        warnings.append(f"Service balances: {len(several) - balance_lookup_limit} user(s) in more than one Cowork "
                        "policy weren't looked up; they're attributed to a preferred one")
    for user, policy_ids in in_cowork.items():
        primary.setdefault(user, preferred(policy_ids))

    unnamed = [user for user in with_usage if user not in upns and _GUID_PATTERN.fullmatch(user)]
    if unnamed and resolve_upns is not None:
        try:
            upns.update((user.lower(), upn.strip().lower()) for user, upn in (resolve_upns(unnamed) or {}).items()
                        if isinstance(upn, str) and upn.strip())
        except PermissionError as exc:
            warnings.append(f"UPN lookup skipped: {exc}; those users show by ID")

    policy_rows = None
    if policies is not None:
        policy_rows = []
        for policy_id in sorted(policies):
            row = policies[policy_id]
            billing = row.get("billingMethods")
            if isinstance(billing, list):
                billing = ",".join(str(method) for method in billing)
            services_on = sorted(SERVICE_NAMES.get(service, service)
                                 for service, state in settings[policy_id].items() if state == "enabled")
            policy_rows.append((policy_id, _text(row.get("displayName")), *limits[policy_id],
                                ";".join(services_on) or None, audiences[policy_id], _text(row.get("status")),
                                _text(billing), enabled(policy_id, "cowork"), enabled(policy_id, "workIQ"),
                                len(membership[policy_id]) if policy_id in membership else None, loaded, loaded))

    member_rows = None
    if cowork:
        member_rows = [(user, upns.get(user), policy_id, group, "api", primary[user] == policy_id, today, today,
                        True, loaded) for policy_id in cowork for user, group in sorted(membership[policy_id].items())]
    elif fallback is not None:
        member_rows = [(user, upns.get(user), None, group, "groups", True, today, today, True, loaded)
                       for user, group in sorted(fallback.items())]
    elif population and policies is not None and not group_ids:
        warnings.append("No enabled spending policy has Cowork enabled and no Cowork group IDs are set; "
                        "the Cowork population is empty")
        member_rows = []

    attributed = {}

    def attribute(user, service):
        # Without membership, a user's policy isn't known.
        if policies is None or not population:
            return None
        if (user, service) not in attributed:
            candidates = [policy_id for policy_id in membership if user in membership[policy_id]
                          and (service == UNATTRIBUTED or enabled(policy_id, service))]
            if not candidates:
                attributed[user, service] = OUTSIDE_POLICY
            elif primary.get(user) in candidates:
                attributed[user, service] = primary[user]
            else:
                attributed[user, service] = preferred(candidates)
        return attributed[user, service]

    weekly_rows, weeks = None, []
    if weekly:
        covered = {}
        for day in user_days:
            covered[week_start(day)] = covered.get(week_start(day), 0) + 1
        weeks = sorted(covered)
        totals = {}
        for day, rows in sorted(user_days.items()):
            shares, estimate = service_shares(services.get(day))
            for user, row in rows.items():
                for service, share in shares.items():
                    key = (user, service, attribute(user, service), week_start(day))
                    credits, sessions, flag = totals.get(key, (0.0, 0.0, False))
                    totals[key] = (credits + float(row["consumedQuantity"]) * share,
                                   sessions + float(row.get("sessionCount") or 0) * share, flag or estimate)
        weekly_rows = []
        for key in sorted(totals, key=lambda k: (k[0], k[1], k[2] or "", k[3])):
            user, service, policy_id, week = key
            credits, sessions, estimate = totals[key]
            if credits == 0 and _whole(sessions) == 0:
                continue
            plan, per_user = limits.get(policy_id, (None, None))
            weekly_rows.append((upns.get(user) or user, upns.get(user), user, None, service,
                                SERVICE_NAMES.get(service, service), policy_id, week, _whole(sessions),
                                _whole(plan), credits, _whole(per_user), estimate, covered[week], loaded))
    return CoworkTables(policy_rows, member_rows, weekly_rows, weeks, warnings)
