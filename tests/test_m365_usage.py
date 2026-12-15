import json
from datetime import datetime, timezone

import pytest

from valuelens_core.m365_usage import (
    AI_OPERATIONS, Collector, Journal, STREAMS, copilot_coverage_days, coverage_days, normalize_record,
)


def event(**changes):
    return {
        "Id": "record-1", "CreationTime": "2026-01-02T02:00:00+02:00",
        "UserId": " PERSON@example.test ", "Operation": "FileAccessed",
        "SourceFileExtension": ".DOCX", "Workload": "SharePoint",
        **changes,
    }


def test_feed_and_graph_normalize_to_same_identity_without_private_content():
    raw = event(ObjectId="private-file-path", Message="private content")
    row = normalize_record(raw)
    assert row == normalize_record({"id": "outer", "auditData": json.dumps(raw)})
    assert row["UserId"] == "person@example.test"
    assert row["CreationTime"] == "2026-01-02T00:00:00.000Z"
    assert row["SourceFileExtension"] == "docx"
    assert "private" not in json.dumps(row)
    assert row["EventCount"] == 1
    assert row["ResponseCount"] is None


def test_scope_and_missing_identity():
    assert normalize_record(event(Operation="CopilotInteraction")) is None
    assert normalize_record(event(Operation="UnrelatedOperation")) is None
    with pytest.raises(ValueError, match="Id"):
        normalize_record(event(Id=None))


@pytest.mark.parametrize("operation", AI_OPERATIONS)
def test_ai_counting_preserves_type_and_deduplicates_message_ids(operation):
    row = normalize_record(event(Operation=operation, CopilotEventData={
        "Messages": [{"Id": "p", "isPrompt": True}, {"Id": "p", "isPrompt": True},
                     {"ID": "r1", "IsPrompt": False}, {"Id": "r2", "isPrompt": False}],
        "ThreadId": "thread-1", "AppHost": "agent",
        "AccessedResources": [{"Id": "one"}, {"Id": "two"}],
    }))
    assert row["Operation"] == operation
    assert (row["PromptCount"], row["ResponseCount"], row["EventCount"]) == (1, 2, 1)
    assert row["IsAgent"] == "TRUE"


def test_empty_messages_differ_from_missing_messages():
    assert normalize_record(event(Operation=AI_OPERATIONS[0]))["PromptCount"] is None
    assert normalize_record(event(Operation=AI_OPERATIONS[0], CopilotEventData={"Messages": []}))["PromptCount"] == 0
    with pytest.raises(ValueError, match="Id"):
        normalize_record(event(Operation=AI_OPERATIONS[0], CopilotEventData={"Messages": [{"isPrompt": True}]}))


def test_journal_replays_normalized_chunks_until_commit(tmp_path):
    j = Journal(tmp_path)
    path = j.chunk("feed:one", lambda: [event()])
    assert j.chunk("feed:one", lambda: pytest.fail("must reuse saved chunk")) == path
    assert Journal(tmp_path).state["streams"] == {}
    j.commit({"Audit.General": {"through": "2026-01-02T00:00:00Z"}}, [path, path])
    assert not path.exists()
    assert Journal(tmp_path).state["streams"]["Audit.General"]["through"].startswith("2026-01-02")


def test_partial_chunk_does_not_become_complete(tmp_path):
    j = Journal(tmp_path)
    with pytest.raises(ValueError):
        j.chunk("one", lambda: [event(), event(Id=None)])
    assert not list(tmp_path.glob("*.json"))


def test_coverage_requires_all_streams_and_continuous_windows():
    rows = [{"Source": s, "Status": "empty", "From": "2026-01-01T00:00:00Z",
             "Through": "2026-02-01T00:00:00Z"} for s in STREAMS]
    assert coverage_days(rows) == 31
    assert coverage_days(rows[:2]) == 0
    rows[0]["From"] = "2026-01-29T00:00:00Z"
    assert coverage_days(rows) == 3
    rows[0]["Status"] = "error"
    assert coverage_days(rows) == 0


def test_coverage_counts_only_full_utc_days_ending_at_the_shared_cutoff():
    rows = [{"Source": s, "Status": "complete", "From": "2026-01-01T08:00:00Z",
             "Through": "2026-02-01T09:00:00Z"} for s in STREAMS]
    assert coverage_days(rows) == 30
    manifest = {"window": {"status": "succeeded", "source": "graph",
                           "window_start": rows[0]["From"], "window_end": "2026-01-31T23:59:00Z"}}
    assert copilot_coverage_days(manifest, rows[0]["Through"]) == 0
    manifest["window"]["window_end"] = "2026-02-01T00:00:00Z"
    assert copilot_coverage_days(manifest, rows[0]["Through"]) == 30


class Response:
    def __init__(self, data, status=200, headers=None):
        self.data, self.status_code, self.headers = data, status, headers or {}

    def json(self):
        return self.data

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class Session:
    def __init__(self, responses):
        self.responses = iter(responses)
        self.calls = []

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        return next(self.responses)


def collector(tmp_path, responses):
    session = Session(responses)
    return Collector("tenant-test", lambda _: "fake-token", Journal(tmp_path), session,
                     sleep=lambda _: None), session


def test_query_truncation_splits_and_keeps_original_query_id(tmp_path):
    c, session = collector(tmp_path, [
        Response({"id": "q1"}), Response({"status": "succeeded", "isRecordCountLimitExceeded": True}),
        Response({"id": "q2"}), Response({"status": "succeeded"}), Response({"value": [event()]}),
        Response({"id": "q3"}), Response({"status": "succeeded"}), Response({"value": []}),
    ])
    c.collect_history("2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z")
    assert len(c.paths) == 2
    assert len([x for x in session.calls if x[0] == "POST"]) == 3
    assert c.journal.state["streams"] == {}
    assert len(c.journal.state["queries"]) == 3


def test_uncertain_post_is_not_retried(tmp_path):
    c, session = collector(tmp_path, [Response({}, 503)])
    with pytest.raises(RuntimeError, match="503"):
        c.collect_history("2026-01-01", "2026-01-02")
    assert len(session.calls) == 1
    with pytest.raises(RuntimeError, match="not confirmed"):
        c.collect_history("2026-01-01", "2026-01-02")
    assert len(session.calls) == 1


def test_expired_query_clears_only_its_id_and_requests_retry(tmp_path):
    c, session = collector(tmp_path, [Response({"id": "expired"}), Response({}, 404)])
    with pytest.raises(RuntimeError, match="expired"):
        c.collect_history("2026-01-01", "2026-01-02")
    assert c.journal.state["queries"] == {}
    assert c.journal.state["streams"] == {}
    assert len(session.calls) == 2


def test_completed_graph_window_survives_expiry_during_a_later_window(tmp_path):
    c, _ = collector(tmp_path, [Response({"id": "q1"}), Response({"status": "succeeded"}),
                                Response({"value": [event()]})])
    c.collect_history("2026-01-01", "2026-01-02")
    resumed, session = collector(tmp_path, [])
    resumed.collect_history("2026-01-01", "2026-01-02")
    assert resumed.paths == c.paths and not session.calls


def test_malformed_graph_page_never_commits_partial_history(tmp_path):
    c, _ = collector(tmp_path, [Response({"id": "q1"}), Response({"status": "succeeded"}),
                                Response({"value": [event()], "@odata.nextLink": "https://graph.microsoft.com/v1.0/security/auditLog/queries/q1/records?p=2"}),
                                Response({"value": {}})])
    with pytest.raises(ValueError, match="Graph records page"):
        c.collect_history("2026-01-01", "2026-01-02")
    assert not c.paths and c.history_range is None and list(tmp_path.glob("*.json")) == [c.journal.path]


@pytest.mark.parametrize("interrupt", ["after_merge", "status_write"])
def test_publication_replays_old_and_new_dates_without_advancing_cursors(tmp_path, interrupt):
    c, _ = collector(tmp_path, [])
    old, new = "2026-01-01", "2026-01-02"
    path = c.journal.chunk("feed:one", lambda: [event()])
    c.paths = [path, path]
    c.status = [{"Source": s, "Status": "complete", "From": old, "Through": new, "Rows": 1, "Detail": ""} for s in STREAMS]
    c.next_streams = {s: {"since": old, "through": new} for s in STREAMS}
    c.journal.stage_publication(c, 1, 0)
    ledger, rollup = {"record-1": old}, {old: 1}

    def apply(paths, affected_dates):
        assert paths == [path]
        dates = affected_dates(lambda: [ledger["record-1"], new])
        ledger["record-1"] = new
        if interrupt == "after_merge":
            raise RuntimeError("interrupted")
        for date in dates:
            rollup[date] = list(ledger.values()).count(date)

    def status(*_):
        raise RuntimeError("interrupted")

    with pytest.raises(RuntimeError, match="interrupted"):
        c.journal.publish_pending(apply, status)
    recovered = Journal(tmp_path)
    assert path.is_file() and not recovered.state["streams"]
    assert recovered.state["publication"]["dates"] == [old, new]
    interrupt = None
    written = []
    assert recovered.publish_pending(apply, lambda *args: written.append(args)) == 0
    assert rollup == {old: 0, new: 1}
    assert written == [(c.status, 1, 1)] and not path.exists()
    state = Journal(tmp_path).state
    assert state["streams"] == c.next_streams and "publication" not in state


def test_feed_pages_reuse_content_and_commit_only_after_publication(tmp_path):
    c, session = collector(tmp_path, [
        Response([{"contentType": s, "status": "enabled"} for s in STREAMS]),
        Response([{"contentId": "one", "contentUri": "https://manage.office.com/api/v1.0/tenant-test/activity/feed/content/one"}],
                 headers={"NextPageUri": "https://manage.office.com/api/v1.0/tenant-test/activity/feed/subscriptions/content?page=2"}),
        Response([event()]),
        Response([{"contentId": "one", "contentUri": "https://manage.office.com/api/v1.0/tenant-test/activity/feed/content/one"}]),
        Response([]), Response([]),
    ])
    for stream in STREAMS:
        c.journal.state["streams"][stream] = {"since": "2026-01-01", "through": "2026-01-02T23:00:00Z"}
    c.journal.save()
    c.collect_feed("2026-01-03T00:00:00Z")
    assert len(c.paths) == 1 and c.status[0]["Rows"] == 1
    assert not any(call[0] == "POST" for call in session.calls)
    assert Journal(tmp_path).state["streams"]["Audit.General"]["through"] == "2026-01-02T23:00:00Z"
    c.journal.commit(c.next_streams, c.paths)
    assert Journal(tmp_path).state["streams"]["Audit.General"]["through"] == "2026-01-03T00:00:00.000Z"


def test_new_subscription_starts_coverage_now_without_resetting_existing_ones(tmp_path):
    c, session = collector(tmp_path, [
        Response([{"contentType": s, "status": "enabled"} for s in STREAMS[1:]]),
        Response({}, 200), Response([]), Response([]), Response([]),
    ])
    for stream in STREAMS[1:]:
        c.journal.state["streams"][stream] = {"since": "2026-01-01", "through": "2026-01-02T23:00:00Z"}
    c.collect_feed("2026-01-03")
    assert len([call for call in session.calls if call[0] == "POST"]) == 1
    assert c.status[0]["From"] == "2026-01-03T00:00:00.000Z"
    assert coverage_days(c.status) == 0


def test_unconfirmed_subscription_restart_cannot_claim_old_coverage_or_advance_cursors(tmp_path):
    general = STREAMS[0]
    c, _ = collector(tmp_path, [Response([{"contentType": s, "status": "enabled"} for s in STREAMS[1:]]),
                                Response({}, 503)])
    old = {s: {"since": "2025-11-01", "through": "2026-01-02T23:00:00Z"} for s in STREAMS}
    c.journal.state["streams"] = old.copy()
    c.journal.save()
    with pytest.raises(RuntimeError, match="503"):
        c.collect_feed("2026-01-03T00:00:00Z")
    resumed, session = collector(tmp_path, [Response([{"contentType": s, "status": "enabled"} for s in STREAMS]),
                                           Response([]), Response([]), Response([])])
    resumed.collect_feed("2026-01-03T01:00:00Z")
    assert not any(call[0] == "POST" for call in session.calls)
    assert resumed.next_streams[general]["since"] == "2026-01-03T00:00:00.000Z"
    assert Journal(tmp_path).state["streams"] == old
    resumed.journal.commit(resumed.next_streams, resumed.paths)
    assert not Journal(tmp_path).state["subscriptionStarts"]


def test_object_instead_of_feed_record_array_does_not_count_as_empty(tmp_path):
    c, _ = collector(tmp_path, [
        Response([{"contentType": s, "status": "enabled"} for s in STREAMS]),
        Response([{"contentId": "one", "contentUri": "https://manage.office.com/api/v1.0/tenant-test/activity/feed/content/one"}]),
        Response({}),
    ])
    with pytest.raises(ValueError, match="record array"):
        c.collect_feed("2026-01-03")
    assert not c.paths and not c.next_streams and not c.status


def test_existing_subscription_of_unknown_age_does_not_prove_a_week_of_history(tmp_path):
    now = "2026-01-08T00:00:00.000Z"
    c, session = collector(tmp_path, [Response([{"contentType": s, "status": "enabled"} for s in STREAMS])]
                           + [Response([])] * (8 * len(STREAMS)))
    c.collect_feed(now)
    assert all(row["From"] == now for row in c.status)
    assert "startTime=2026-01-01" in session.calls[1][1] and coverage_days(c.status) == 0


def test_get_throttling_honours_retry_after_without_mutating_journal(tmp_path):
    c, session = collector(tmp_path, [Response({}, 429, {"Retry-After": "4"}), Response([])])
    waits = []
    c.sleep = waits.append
    assert c.feed_json("subscriptions/list") == []
    assert waits == [4]
    assert len(session.calls) == 2 and not c.journal.path.exists()


@pytest.mark.parametrize(("url", "audience"), [
    ("https://example.test/records", "https://graph.microsoft.com"),
    ("https://graph.microsoft.com/v1.0/users", "https://graph.microsoft.com"),
    ("https://manage.office.com/api/v1.0/another/activity/feed/content", "https://manage.office.com"),
    ("https://manage.office.com.example.test/records", "https://manage.office.com"),
    ("https://example.test/manage.office.com/records", "https://manage.office.com"),
    ("https://manage.office.com@example.test/records", "https://manage.office.com"),
    ("https://graph.microsoft.com.example.test/records", "https://graph.microsoft.com"),
    ("https://example.test/graph.microsoft.com/records", "https://graph.microsoft.com"),
    ("https://graph.microsoft.com@example.test/records", "https://graph.microsoft.com"),
])
def test_unsafe_paging_url_never_receives_credentials(tmp_path, url, audience):
    c, session = collector(tmp_path, [])
    c.get_token = lambda _: pytest.fail("Unsafe URL must be rejected before acquiring credentials")
    with pytest.raises(ValueError, match="Refusing"):
        c.request("GET", url, audience)
    assert not session.calls


def test_feed_retention_gap_does_not_advance_cursor(tmp_path):
    c, _ = collector(tmp_path, [Response([{"contentType": s, "status": "enabled"} for s in STREAMS])])
    c.journal.state["streams"]["Audit.General"] = {"since": "2025-01-01", "through": "2025-01-02"}
    with pytest.raises(RuntimeError, match="retention gap"):
        c.collect_feed(datetime(2026, 1, 1, tzinfo=timezone.utc))
    assert c.next_streams == {}


def test_core_coverage_never_infers_history_from_feed_event_dates():
    entry = {"status": "succeeded", "source": "feed",
             "window_start": "2026-01-01", "window_end": "2026-02-01"}
    assert copilot_coverage_days({"one": entry}, "2026-02-01") == 0
    entry["source"] = "graph"
    assert copilot_coverage_days({"one": entry}, "2026-02-01") == 31
    assert copilot_coverage_days({"one": entry}, "2026-02-03") == 0
    entry["status"] = "failed"
    assert copilot_coverage_days({"one": entry}, "2026-02-01") == 0


def test_generated_notebook_matches_source_and_compiles():
    import importlib.util
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("generator", root / "scripts" / "Update-M365-Usage-Notebook.py")
    generator = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(generator)
    notebook = json.loads(generator.NOTEBOOK.read_text(encoding="utf-8"))
    assert notebook == generator.build_notebook()
    assert notebook["metadata"]["language_info"]["name"] == "python", "Fabric won't run a notebook without it"
    for cell in notebook["cells"]:
        if cell["cell_type"] == "code":
            compile("".join(cell["source"]), "<notebook>", "exec")


def test_sample_seeder_matches_ingester_contract():
    import importlib.util
    from datetime import date
    from pathlib import Path
    from valuelens_core import m365_usage
    root = Path(__file__).resolve().parents[1]
    spec = importlib.util.spec_from_file_location("m365_seed", root / "fabric" / "Add M365 Usage" / "seed_sample_data.py")
    seed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(seed)
    assert (seed.STREAMS, seed.EVENT_FIELDS, seed.COUNT_FIELDS, seed.ROLLUP_KEYS) == (
        m365_usage.STREAMS, m365_usage.EVENT_FIELDS, m365_usage.COUNT_FIELDS, m365_usage.ROLLUP_KEYS)

    users = seed.read_users(seed.USERS)
    tables = seed.build(users, date(2026, 3, 31), days=60, copilot_days=45)
    assert set(tables) == set(seed.OURS)
    rollup = tables["m365_usage_rollup"]
    assert set(rollup["Operation"]) <= set(m365_usage.OPERATIONS) - set(AI_OPERATIONS)
    assert not rollup.duplicated(list(m365_usage.ROLLUP_KEYS)).any()
    assert rollup["CreationDate"].min() == "2026-01-31T00:00:00.000Z"
    assert rollup["CreationDate"].max() == "2026-03-31T00:00:00.000Z"
    assert rollup["UserId"].nunique() > len(users) * 0.9
    for name, op in zip(("ai_app_interactions", "connected_ai_app_interactions"), AI_OPERATIONS):
        assert len(tables[name]) and set(tables[name]["Operation"]) == {op}
    status = tables["m365_usage_source_status"].to_dict("records")
    assert m365_usage.coverage_days(status) == 60
    assert {row["CopilotCoverageDays"] for row in status} == {45}
    assert tables["m365_usage_rollup"].equals(seed.build(users, date(2026, 3, 31), days=60)["m365_usage_rollup"])
