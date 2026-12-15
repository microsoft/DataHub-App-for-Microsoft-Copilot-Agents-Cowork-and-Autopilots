"""
Load synthetic M365 usage audit data straight into a Fabric Lakehouse.

The quickest way to see the M365 Usage Analytics report working. It writes
the four tables the M365_Usage_Audit_Ingester notebook produces, in the same
shape, for the 170 people in `samples/copilot_users_sample.csv`. Pair it with
the DataHub App demo data, which supplies Copilot_Interactions_Parsed,
copilot_org_data and copilot_licensed_users.

None of it is real. Usage is invented from a fixed seed, so every run gives
the same numbers for the same --end date.

It is a TESTING convenience, not part of the pipeline. For real data use the
ingester notebook.

    pip install pandas deltalake
    az login --tenant <your-tenant>
    python seed_sample_data.py --workspace <guid> --lakehouse <guid>

Find both GUIDs in the Fabric portal URL when the Lakehouse is open:
    app.fabric.microsoft.com/groups/<workspace>/lakehouses/<lakehouse>

WHAT IT WILL AND WILL NOT TOUCH
It overwrites the four M365 usage tables and refuses to write anything else.
Don't run it against a Lakehouse whose ingester holds real audit history.
"""
import argparse
import hashlib
import os
import random
import subprocess
import sys
from datetime import date, datetime, time, timedelta, timezone

try:
    import pandas as pd
except ImportError:
    sys.exit("pip install pandas deltalake")

HERE = os.path.dirname(os.path.abspath(__file__))
USERS = os.path.join(HERE, "..", "..", "samples", "copilot_users_sample.csv")

# Written in full every run. Nothing outside this set is created or removed.
OURS = ["m365_usage_rollup", "ai_app_interactions", "connected_ai_app_interactions",
        "m365_usage_source_status"]

# Mirrors valuelens_core.m365_usage, so the tables match what the ingester writes.
STREAMS = ("Audit.General", "Audit.Exchange", "Audit.SharePoint")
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

# Mean daily events per active day for an average person, by workload.
TEAMS = {"MessageSent": 14, "MessageRead": 40, "MessagesListed": 6, "ChatRetrieved": 9,
         "ChatCreated": 0.6, "MeetingParticipantJoined": 2.5, "MeetingParticipantDetail": 2.5,
         "MeetingStarted": 0.5, "MeetingEnded": 0.5, "TeamsSessionStarted": 2}
EXCHANGE = {"Send": 8, "MailItemsAccessed": 12, "MailboxLogin": 1.5}
FILES = {"FileAccessed": 6, "FileModified": 2.5, "FilePreviewed": 2,
         "FileDownloaded": 0.6, "FileUploaded": 0.4}
# Persona weights for docx, xlsx, pptx.
PERSONAS = {"writer": (1.6, 0.6, 0.6), "analyst": (0.6, 1.8, 0.4),
            "presenter": (0.7, 0.6, 1.6), "generalist": (1.0, 1.0, 1.0)}
AI_APPS = [("AIAppInteraction", "Contoso Research Assistant"),
           ("AIAppInteraction", "Partner Writing Assistant"),
           ("ConnectedAIAppInteraction", "Contoso Knowledge Bot")]


def stamp(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def poisson(rng, mean):
    """Knuth for small means, normal approximation above that."""
    if mean <= 0:
        return 0
    if mean > 30:
        return max(0, round(rng.gauss(mean, mean ** 0.5)))
    limit, k, p = pow(2.718281828459045, -mean), 0, 1.0
    while True:
        p *= rng.random()
        if p <= limit:
            return k
        k += 1


def build(users, end, days=120, copilot_days=90, seed=7):
    """Return {table: DataFrame} for `users` over the `days` whole UTC days ending `end`."""
    rng = random.Random(seed)
    start = end - timedelta(days=days - 1)
    rollup, ai = [], []
    for upn, licensed in users:
        upn = upn.strip().lower()
        level = min(2.5, rng.lognormvariate(0, 0.45)) * (1.15 if licensed else 0.9)
        persona = PERSONAS[rng.choice(list(PERSONAS))]
        sharepoint = rng.uniform(0.4, 0.8)
        # A few people join late or go quiet, so cohorts and trends aren't flat.
        joined = start + timedelta(days=rng.choice([0] * 9 + [rng.randint(10, days // 2)]))
        uses_ai = rng.random() < 0.15
        for n in range(days):
            day = start + timedelta(days=n)
            weekend = day.weekday() >= 5
            if day < joined or rng.random() > (0.08 if weekend else 0.88):
                continue
            scale = level * (0.3 if weekend else 1.0)
            first = datetime.combine(day, time(7, 30), timezone.utc) + timedelta(minutes=rng.randint(0, 120))
            last = first + timedelta(hours=rng.uniform(6, 10))
            key = day.strftime("%Y-%m-%dT00:00:00.000Z")

            def add(op, workload, mean, ext="", items=None):
                count = poisson(rng, mean * scale)
                if count:
                    rollup.append({
                        "UserId": upn, "CreationDate": key, "Operation": op, "Workload": workload,
                        "SourceFileExtension": ext, "AppHost": "", "AgentId": "", "AgentName": "",
                        "ContextType": "", "IsAgentInteraction": "FALSE", "EventCount": count,
                        "ItemsAccessedCount": count * items if items else None,
                        "PromptCount": None, "ResponseCount": None,
                        "CreationTime": stamp(first), "MaxCreationTime": stamp(last),
                    })

            for op, mean in TEAMS.items():
                add(op, "MicrosoftTeams", mean)
            for op, mean in EXCHANGE.items():
                add(op, "Exchange", mean, items=rng.randint(2, 6) if op == "MailItemsAccessed" else None)
            for ext, weight in zip(("docx", "xlsx", "pptx"), persona):
                workload = "SharePoint" if rng.random() < sharepoint else "OneDrive"
                for op, mean in FILES.items():
                    add(op, workload, mean * weight, ext=ext)
            add("FileAccessed", "SharePoint", 1.2, ext="pdf")

            if uses_ai and not weekend and rng.random() < 0.35:
                op, host = rng.choice(AI_APPS)
                for _ in range(rng.randint(1, 3)):
                    at = first + timedelta(minutes=rng.randint(0, 420))
                    prompts = rng.randint(1, 4)
                    ident = f"{upn}|{at.isoformat()}|{host}|{rng.random()}"
                    ai.append({
                        "Id": hashlib.sha256(ident.encode()).hexdigest(), "UserId": upn,
                        "CreationDate": key, "CreationTime": stamp(at), "Operation": op,
                        "Workload": "Copilot", "SourceFileExtension": "", "AppHost": host,
                        "AgentId": "", "AgentName": "", "ContextType": "",
                        "ThreadId": hashlib.md5(ident.encode()).hexdigest(), "EventCount": 1,
                        "ItemsAccessedCount": None, "PromptCount": prompts,
                        "ResponseCount": prompts, "IsAgent": "FALSE",
                        "IsAgentInteraction": "FALSE", "MaxCreationTime": stamp(at),
                    })

    def frame(rows, columns):
        df = pd.DataFrame(rows, columns=list(columns))
        for c in COUNT_FIELDS:
            if c in df:
                df[c] = df[c].astype("Int64")
        return df

    rollup_cols = ROLLUP_KEYS + COUNT_FIELDS + ("CreationTime", "MaxCreationTime")
    ai_df = frame(ai, EVENT_FIELDS)
    since = stamp(datetime.combine(start, time(0), timezone.utc))
    through = stamp(datetime.combine(end + timedelta(days=1), time(0), timezone.utc))
    status = pd.DataFrame([{
        "Source": s, "Status": "complete", "From": since, "Through": through,
        "Rows": len(rollup) // len(STREAMS), "Detail": "Synthetic sample data",
        "CoverageDays": days, "CopilotCoverageDays": min(days, copilot_days),
    } for s in STREAMS])
    status[["Rows", "CoverageDays", "CopilotCoverageDays"]] = (
        status[["Rows", "CoverageDays", "CopilotCoverageDays"]].astype("int64"))
    return {
        "m365_usage_rollup": frame(rollup, rollup_cols),
        "ai_app_interactions": ai_df[ai_df["Operation"] == "AIAppInteraction"].reset_index(drop=True),
        "connected_ai_app_interactions":
            ai_df[ai_df["Operation"] == "ConnectedAIAppInteraction"].reset_index(drop=True),
        "m365_usage_source_status": status,
    }


def read_users(path):
    df = pd.read_csv(path, encoding="utf-8-sig", dtype=str)
    licensed = df["Has license"].str.strip().str.lower().isin(["yes", "true", "1"])
    return list(zip(df["PersonId_Normalized"], licensed))


def token():
    """Whatever `az login` is signed in as. Nothing is cached by this script."""
    r = subprocess.run(
        ["az", "account", "get-access-token",
         "--resource", "https://storage.azure.com",
         "--query", "accessToken", "-o", "tsv"],
        capture_output=True, text=True, shell=(os.name == "nt"))
    if r.returncode or not r.stdout.strip():
        sys.exit("az login first - " + (r.stderr.strip() or "no token returned"))
    return r.stdout.strip()


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--workspace", required=True, help="workspace GUID")
    ap.add_argument("--lakehouse", required=True, help="lakehouse GUID")
    ap.add_argument("--schema", default="dbo",
                    help="dbo for a schema-enabled Lakehouse; pass --schema= "
                         "(empty) for one created without schemas")
    ap.add_argument("--users", default=USERS, help="CSV with PersonId_Normalized and 'Has license'")
    ap.add_argument("--end", type=date.fromisoformat,
                    default=datetime.now(timezone.utc).date() - timedelta(days=1),
                    help="last whole UTC day of data (default yesterday)")
    ap.add_argument("--days", type=int, default=120)
    ap.add_argument("--copilot-days", type=int, default=90,
                    help="days of Copilot interactions the report may trust")
    a = ap.parse_args()

    try:
        from deltalake import write_deltalake
    except ImportError:
        sys.exit("pip install pandas deltalake")
    if not os.path.isfile(a.users):
        sys.exit(f"sample users not found: {a.users}")

    tables = f"{a.lakehouse}/Tables" + (f"/{a.schema}" if a.schema else "")
    uri = f"abfss://{a.workspace}@onelake.dfs.fabric.microsoft.com/{tables}"
    opts = {"bearer_token": token(), "use_fabric_endpoint": "true"}

    print(f"Writing to {a.workspace}/{tables}\n")
    for name, df in build(read_users(a.users), a.end, a.days, a.copilot_days).items():
        assert name in OURS, f"{name} is not an M365 usage table"
        partition = ["CreationDate"] if name != "m365_usage_source_status" else None
        write_deltalake(f"{uri}/{name}", df, mode="overwrite", schema_mode="overwrite",
                        partition_by=partition, storage_options=opts)
        print(f"  {name:<32} {len(df):>7,} rows")

    print("\nDone. The SQL analytics endpoint syncs asynchronously - give it a")
    print("minute before the tables appear to Power BI.")


if __name__ == "__main__":
    main()
