"""Metadata-only M365 audit collection for the optional Fabric report.

Embedded in M365_Usage_Audit_Ingester by Update-M365-Usage-Notebook.py.
The collector never advances its durable cursor; the notebook commits it after
the event ledger, rollups and source status have all been written.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode, urlparse

TEAMS_OPERATIONS = (
    "MessageSent", "MessageRead", "MessagesListed", "ChatRetrieved", "ChatCreated",
    "MeetingParticipantDetail", "MeetingParticipantJoined", "MeetingStarted",
    "MeetingEnded", "TeamsSessionStarted",
)
EXCHANGE_OPERATIONS = ("Send", "MailItemsAccessed", "MailboxLogin")
FILE_OPERATIONS = ("FileAccessed", "FileModified", "FileDownloaded", "FileUploaded", "FilePreviewed")
AI_OPERATIONS = ("AIAppInteraction", "ConnectedAIAppInteraction")
OPERATIONS = TEAMS_OPERATIONS + EXCHANGE_OPERATIONS + FILE_OPERATIONS + AI_OPERATIONS
STREAMS = ("Audit.General", "Audit.Exchange", "Audit.SharePoint")
CONTRACT_VERSION = 1
EVENT_FIELDS = (
    "Id", "UserId", "CreationDate", "CreationTime", "Operation", "Workload",
    "SourceFileExtension", "AppHost", "AgentId", "AgentName", "ContextType",
    "ThreadId", "EventCount", "ItemsAccessedCount", "PromptCount", "ResponseCount",
    "IsAgent", "IsAgentInteraction", "MaxCreationTime",
)
COUNT_FIELDS = ("EventCount", "ItemsAccessedCount", "PromptCount", "ResponseCount")
ROLLUP_KEYS = (
    "UserId", "CreationDate", "Operation", "Workload", "SourceFileExtension",
    "AppHost", "AgentId", "AgentName", "ContextType", "IsAgentInteraction",
)


def utc(value):
    if isinstance(value, datetime):
        result = value
    else:
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if result.tzinfo is None:
        result = result.replace(tzinfo=timezone.utc)
    return result.astimezone(timezone.utc)


def stamp(value):
    return utc(value).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def text(value):
    return "" if value is None else str(value).strip()


def normalize_record(record):
    """Return only report metadata. Ignore operations outside the explicit allowlist."""
    audit = record.get("auditData", record)
    if isinstance(audit, str):
        audit = json.loads(audit)
    if not isinstance(audit, dict):
        raise ValueError("Audit data must be an object.")
    operation = text(audit.get("Operation") or record.get("operation"))
    if operation not in OPERATIONS:
        return None
    record_id = text(audit.get("Id") or record.get("id"))
    if not record_id:
        raise ValueError("An in-scope audit record has no Id; refusing ambiguous deduplication.")
    created = utc(audit.get("CreationTime") or record.get("createdDateTime"))
    ced = audit.get("CopilotEventData") or audit.get("AIEventData") or {}
    if not isinstance(ced, dict):
        raise ValueError("AI event metadata must be an object.")
    contexts = ced.get("Contexts") or []
    messages = ced.get("Messages")
    prompt_count = response_count = None
    if messages is not None:
        if not isinstance(messages, list) or any(not isinstance(m, dict) for m in messages):
            raise ValueError("AI messages must be an array of objects.")
        prompts, responses = set(), set()
        for m in messages:
            mid = text(m.get("Id") or m.get("ID"))
            if not mid:
                raise ValueError("AI message metadata has no Id; counts cannot be deduplicated.")
            flag = text(m.get("isPrompt", m.get("IsPrompt"))).lower()
            if flag not in ("true", "false", "1", "0"):
                raise ValueError("AI message metadata has no valid prompt/response flag.")
            (prompts if flag in ("true", "1") else responses).add(mid)
        prompt_count, response_count = len(prompts), len(responses)
    host = text(ced.get("AppHost") or audit.get("AppHost"))
    agent_id = text(audit.get("AgentId") or ced.get("AgentId"))
    is_agent = bool(agent_id) or host.lower() in ("agent", "copilotstudio", "declarativeagent", "customengineagent")
    items = None
    if operation == "MailItemsAccessed" and isinstance(audit.get("Folders"), list):
        items = sum(len(f.get("FolderItems") or []) for f in audit["Folders"] if isinstance(f, dict))
    return {
        "Id": hashlib.sha256(f"{operation}\0{record_id}".encode()).hexdigest(),
        "UserId": text(audit.get("UserId")).lower(),
        "CreationDate": created.strftime("%Y-%m-%dT00:00:00.000Z"),
        "CreationTime": stamp(created),
        "Operation": operation,
        "Workload": text(audit.get("Workload")),
        "SourceFileExtension": text(audit.get("SourceFileExtension")).lower().lstrip("."),
        "AppHost": host,
        "AgentId": agent_id,
        "AgentName": text(audit.get("AgentName") or ced.get("AgentName")),
        "ContextType": text(contexts[0].get("Type")) if contexts and isinstance(contexts[0], dict) else "",
        "ThreadId": text(ced.get("ThreadId") or ced.get("ConversationId") or audit.get("ConversationId")),
        "EventCount": 1,
        "ItemsAccessedCount": items,
        "PromptCount": prompt_count,
        "ResponseCount": response_count,
        "IsAgent": "TRUE" if is_agent else "FALSE",
        "IsAgentInteraction": "TRUE" if is_agent else "FALSE",
        "MaxCreationTime": stamp(created),
    }


class Journal:
    """Atomic, isolated resume state and normalized chunks; never contains credentials."""

    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.path = self.root / "state.json"
        self.state = json.loads(self.path.read_text(encoding="utf-8")) if self.path.exists() else {
            "version": CONTRACT_VERSION, "queries": {}, "streams": {},
        }
        if self.state.get("version") != CONTRACT_VERSION:
            raise ValueError("Unsupported M365 usage journal version; preserve it and repair the install.")

    def save(self):
        self.write(self.path, self.state)

    @staticmethod
    def write(path, value):
        pending = path.with_suffix(".tmp")
        pending.write_text(json.dumps(value, ensure_ascii=True), encoding="utf-8")
        os.replace(pending, path)

    def chunk(self, key, load):
        path = self.chunk_path(key)
        if not path.exists():
            rows = []
            for record in load():
                normalized = normalize_record(record)
                if normalized is not None:
                    rows.append(normalized)
            self.write(path, rows)
        return path

    def chunk_path(self, key):
        return self.root / (hashlib.sha256(key.encode()).hexdigest() + ".json")

    def stage_publication(self, collector, copilot_days, backfill_days):
        if "publication" in self.state:
            raise RuntimeError("Resume the pending M365 usage publication before collecting another batch.")
        self.state["publication"] = {
            "chunks": sorted({p.name for p in collector.paths}), "streams": collector.next_streams,
            "status": collector.status, "copilot_days": copilot_days, "backfill_days": backfill_days,
        }
        self.save()

    def publish_pending(self, apply_events, write_status):
        """Replay the same inputs and both old/new partitions after an interrupted Delta write."""
        batch = self.state["publication"]
        paths = []
        for name in batch["chunks"]:
            if not re.fullmatch(r"[a-f0-9]{64}\.json", name) or not (self.root / name).is_file():
                raise ValueError("Missing or invalid staged M365 usage chunk; preserve the journal for repair.")
            paths.append(self.root / name)

        def affected_dates(discover):
            if "dates" not in batch:
                # Once the event merge moves an event, its former date cannot be discovered again.
                batch["dates"] = sorted(set(discover()))
                self.save()
            return batch["dates"]

        apply_events(paths, affected_dates)
        write_status(batch["status"], coverage_days(batch["status"]), batch["copilot_days"])
        if batch["backfill_days"]:
            self.state["history"]["committed"] = True
            self.state["queries"].clear()
        del self.state["publication"]
        self.commit(batch["streams"], paths)
        return batch["backfill_days"]

    def commit(self, streams, paths):
        self.state["streams"].update(streams)
        for stream in streams:
            self.state.get("subscriptionStarts", {}).pop(stream, None)
        self.save()
        for path in set(paths):
            path.unlink(missing_ok=True)


class Collector:
    def __init__(self, tenant, get_token, journal, session, budget_minutes=90,
                 sleep=time.sleep, clock=time.monotonic):
        self.tenant, self.get_token, self.journal, self.session = tenant, get_token, journal, session
        self.sleep, self.clock = sleep, clock
        self.deadline = clock() + budget_minutes * 60
        self.feed = f"https://manage.office.com/api/v1.0/{tenant}/activity/feed"
        self.graph = "https://graph.microsoft.com/v1.0/security/auditLog/queries"
        self.paths, self.status, self.next_streams = [], [], {}
        self.history_range = None

    def request(self, method, url, audience, allow_not_found=False, **kwargs):
        parsed = urlparse(url)
        allowed = "manage.office.com" if audience == "https://manage.office.com" else "graph.microsoft.com"
        if parsed.scheme != "https" or parsed.hostname != allowed or parsed.username or parsed.port:
            raise ValueError("Refusing an audit paging URL outside the expected API host.")
        base = self.feed if audience == "https://manage.office.com" else self.graph
        if url != base and not url.startswith(base + "/"):
            raise ValueError("Refusing an audit URL outside this collection.")
        for attempt in range(6):
            if self.clock() >= self.deadline:
                raise TimeoutError("M365 usage collection reached its time budget; rerun to resume.")
            response = self.session.request(
                method, url, headers={"Authorization": "Bearer " + self.get_token(audience)},
                timeout=60, allow_redirects=False, **kwargs,
            )
            if response.status_code in (429, 500, 502, 503, 504) and attempt < 5 and method == "GET":
                wait = response.headers.get("Retry-After", "")
                self.sleep(min(120, int(wait) if wait.isdigit() else 2 ** (attempt + 1)))
                continue
            if allow_not_found and method == "GET" and response.status_code == 404:
                return response
            response.raise_for_status()
            if 300 <= response.status_code < 400:
                raise RuntimeError("Unexpected redirect from the audit API.")
            return response
        raise RuntimeError("Audit request retries exhausted.")

    def feed_json(self, path, **params):
        url = self.feed + "/" + path + ("?" + urlencode(params) if params else "")
        return self.request("GET", url, "https://manage.office.com").json()

    def content_records(self, uri):
        records = self.request("GET", uri, "https://manage.office.com").json()
        if not isinstance(records, list):
            raise ValueError("Invalid audit content blob; expected a record array.")
        return records

    def collect_feed(self, now):
        now = utc(now)
        subscriptions = self.feed_json("subscriptions/list")
        if not isinstance(subscriptions, list):
            raise ValueError("Invalid Management Activity API subscription list.")
        enabled = {s["contentType"] for s in subscriptions if s.get("status") == "enabled"}
        for stream in STREAMS:
            previous = self.journal.state["streams"].get(stream, {})
            if stream not in enabled:
                # Persist the break before the remote start. Do not advance a committed cursor.
                self.journal.state.setdefault("subscriptionStarts", {})[stream] = stamp(now)
                self.journal.save()
                self.request("POST", self.feed + "/subscriptions/start?" + urlencode({"contentType": stream}),
                             "https://manage.office.com")
            started = self.journal.state.get("subscriptionStarts", {}).get(stream)
            if started:
                previous = {"since": started, "through": started}
            start = max(utc(previous.get("through", now - timedelta(days=7))) - timedelta(minutes=5),
                        now - timedelta(days=7) + timedelta(minutes=1))
            # Poll retained content even on first attachment, but a subscription's age is unknown.
            since = previous.get("since", stamp(now))
            if previous.get("through") and utc(previous["through"]) < now - timedelta(days=7):
                if not self.history_range or self.history_range[0] > utc(previous["through"]) or self.history_range[1] < start:
                    raise RuntimeError(f"{stream} has a feed-retention gap. Explicit Graph history is required.")
            if self.history_range and self.history_range[1] >= start:
                since = stamp(min(utc(since), self.history_range[0]))
            rows, seen_content = 0, set()
            while start < now:
                end = min(start + timedelta(hours=23), now)
                url = self.feed + "/subscriptions/content?" + urlencode({
                    "contentType": stream, "startTime": stamp(start), "endTime": stamp(end),
                })
                seen_pages = set()
                while url:
                    if url in seen_pages:
                        raise RuntimeError("Repeated audit feed page; refusing incomplete collection.")
                    seen_pages.add(url)
                    response = self.request("GET", url, "https://manage.office.com")
                    content = response.json()
                    if not isinstance(content, list):
                        raise ValueError("Invalid audit content list.")
                    for blob in content:
                        key = f"feed:{stream}:{blob['contentId']}"
                        if key in seen_content:
                            continue
                        seen_content.add(key)
                        uri = blob["contentUri"]
                        path = self.journal.chunk(key, lambda u=uri: self.content_records(u))
                        self.paths.append(path)
                        rows += len(json.loads(path.read_text(encoding="utf-8")))
                    url = response.headers.get("NextPageUri")
                start = end
            self.next_streams[stream] = {"since": since, "through": stamp(now)}
            self.status.append({
                "Source": stream, "Status": "complete" if rows else "empty",
                "From": since, "Through": stamp(now), "Rows": rows,
                "Detail": "Successfully polled; empty does not establish that optional audit logging is enabled.",
            })

    def collect_history(self, start, end, minimum_minutes=15):
        """Graph is opt-in. Persist query IDs; split capped results, including successful ones."""
        start, end = utc(start), utc(end)
        original_start = start
        while start < end:
            stop = min(start + timedelta(days=1), end)
            self._graph_window(start, stop, minimum_minutes)
            start = stop
        self.history_range = (original_start, end)

    def _graph_window(self, start, end, minimum_minutes):
        key = f"graph:{stamp(start)}:{stamp(end)}"
        path = self.journal.chunk_path(key)
        if path.is_file():
            self.paths.append(path)
            return
        saved = self.journal.state["queries"].get(key)
        if not saved:
            self.journal.state["queries"][key] = {"pending": True}
            self.journal.save()
            query = self.request("POST", self.graph, "https://graph.microsoft.com", json={
                "displayName": "DataHub App M365 usage",
                "filterStartDateTime": stamp(start), "filterEndDateTime": stamp(end),
                "operationFilters": list(OPERATIONS),
            }).json()
            saved = {"id": query["id"]}
            self.journal.state["queries"][key] = saved
            self.journal.save()
        if not saved.get("id"):
            raise RuntimeError("A Graph history query creation was not confirmed. Check its state before clearing the pending journal entry.")
        qurl = self.graph + "/" + saved["id"]
        while True:
            response = self.request("GET", qurl, "https://graph.microsoft.com", allow_not_found=True)
            if response.status_code == 404:
                del self.journal.state["queries"][key]
                self.journal.save()
                raise RuntimeError("The saved Graph history query expired. Rerun to create this window again.")
            query = response.json()
            state = query.get("status")
            if state in ("succeeded", "failed", "cancelled"):
                break
            if state not in ("notStarted", "running"):
                raise RuntimeError("Unknown Graph audit query state; rerun after checking the source.")
            self.sleep(15)
        if query.get("isRecordCountLimitExceeded") is True:
            if (end - start).total_seconds() <= minimum_minutes * 60:
                raise RuntimeError("M365 audit history is capped at the minimum window; no complete output published.")
            middle = start + (end - start) / 2
            self._graph_window(start, middle, minimum_minutes)
            self._graph_window(middle, end, minimum_minutes)
            return
        if state != "succeeded":
            del self.journal.state["queries"][key]
            self.journal.save()
            raise RuntimeError(f"M365 usage Graph query {state}; rerun to retry the window.")

        def records():
            url, seen = qurl + "/records", set()
            while url:
                if url in seen:
                    raise RuntimeError("Repeated Graph records page; refusing incomplete history.")
                seen.add(url)
                response = self.request("GET", url, "https://graph.microsoft.com").json()
                if not isinstance(response, dict) or not isinstance(response.get("value"), list):
                    raise ValueError("Invalid Graph records page; no complete history was staged.")
                for record in response["value"]:
                    yield record
                url = response.get("@odata.nextLink")

        self.paths.append(self.journal.chunk(key, records))


def coverage_days(status):
    """Continuous polled feed coverage, never inferred from sparse event min/max."""
    by_source = {row["Source"]: row for row in status}
    if any(s not in by_source or by_source[s]["Status"] not in ("complete", "empty") for s in STREAMS):
        return 0
    start = max(utc(by_source[s]["From"]) for s in STREAMS)
    end = min(utc(by_source[s]["Through"]) for s in STREAMS)
    return complete_utc_days(start, end)


def complete_utc_days(start, end):
    """Whole UTC calendar dates inside [start, end); neither boundary day may be partial."""
    first = start.date()
    if start != start.replace(hour=0, minute=0, second=0, microsecond=0):
        first += timedelta(days=1)
    return max(0, (end.date() - first).days)


def copilot_coverage_days(manifest, now):
    """Conservative contiguous completed core query windows; unknown/stale coverage is zero."""
    ranges = []
    for entry in manifest.values():
        if entry.get("status") == "succeeded" and entry.get("source") == "graph":
            start, end = utc(entry["window_start"]), utc(entry["window_end"])
            if start < end:
                ranges.append((start, end))
    merged = []
    for start, end in sorted(ranges):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    midnight = utc(now).replace(hour=0, minute=0, second=0, microsecond=0)
    if not merged or merged[-1][1] < midnight:
        return 0
    return complete_utc_days(merged[-1][0], midnight)
