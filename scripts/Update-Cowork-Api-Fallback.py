"""Let Consumption Central read Cowork credits from the Cost Management API when Viva has none.

The Cost Management API collector writes cowork_credits_api_weekly (Viva's weekly shape),
copilot_cost_policy (policies) and cowork_policy_members (people on Cowork-enabled policies).

  * VivaCreditMetrics keeps Viva's weeks and adds the API's for every week Viva lacks, before
    or after the export, or every week when there is no export. API rows take Viva's person key where the UPN or Entra ID matches; a
    de-identified export can't be matched, so the API is left out. New columns IsEstimate (the
    API's split by service is estimated) and CreditsSource reach CreditsWeekly and are kept out
    of the org attributes (NotOrg).
  * VivaPolicyLookup, and SpendingPolicy through it, read Viva's policies, then the API's. Viva's
    row wins, and blank or duplicate ids are dropped: SpendingPolicy is the one side of two
    relationships.
  * VivaSeatRosterFromMetrics adds current policy members with no usage as seats, and matches
    policy ids case-insensitively, as the model's relationships do.
  * CoworkBilling dates a seat with no usage from the first week of data, read once, not per row.

Each change lands in DataModelSchema and in the UnappliedChanges copy of the queries. Every
other model field and ZIP member is left untouched, and the script is idempotent.

    python scripts/Update-Cowork-Api-Fallback.py           # patch the template in place
    python scripts/Update-Cowork-Api-Fallback.py --check   # exit 1 if the template is stale

Desktop refresh and rendering still need live QA after a change here.
"""
import argparse
import copy
import importlib.util
import io
from pathlib import Path
import sys
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("model_refresh_fixes", ROOT / "scripts" / "Update-Model-Refresh-Fixes.py")
FIXES = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(FIXES)
TEMPLATE = FIXES.CONSUMPTION
SPEC = importlib.util.spec_from_file_location("chargeback_columns", ROOT / "scripts" / "Update-Chargeback-Columns.py")
CHARGEBACK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHARGEBACK)

# ---------------------------------------------------------------------------
# VivaCreditMetrics: Viva's weeks, then the API's
# ---------------------------------------------------------------------------

# The shaping that read viva_credits_weekly becomes Shape, applied to both sources.
METRICS_READ = (
    '        let\n            Tbl = GetTable("viva_credits_weekly"),\n            Empty =',
    '        let\n            Empty =',
)
METRICS_SHAPE = (
    '            Result =\n                if Tbl = null then Empty',
    '            Shape = (Tbl as nullable table) as table =>\n                if Tbl = null then Empty',
)
# Viva's weeks, then the API's. 0.7.7 and earlier kept only the API's weeks after the export, so
# an export that started later than the API dropped the API's earlier weeks; METRICS_GAPS upgrades
# a template patched that way.
_API_LATER = """            // Viva's export is exact, so its weeks stand. The Cost Management API fills the weeks
            // after it, or every week when there is no export.
            Viva = Shape(GetTable("viva_credits_weekly")),
            ApiTbl = GetTable("cowork_credits_api_weekly"),
            Api = Shape(if ApiTbl = null then null
                else Table.RemoveColumns(ApiTbl, {"days_covered", "_loaded_at"}, MissingField.Ignore)),
            VivaLast = List.Max(Viva[MetricDate]),
            VivaPeople = Table.Buffer(Table.Distinct(
                Table.SelectColumns(Viva, {"PersonId", "UserPrincipalName", "EntraId"}))),
            VivaIdentified = Table.MatchesAnyRows(VivaPeople, each [UserPrincipalName] <> null or [EntraId] <> null),
            // A de-identified export can't be matched to the API's people, so the API is left out
            // rather than counting anyone twice.
            ApiLater =
                if VivaLast = null then Api
                else if not VivaIdentified then Table.FirstN(Api, 0)
                else Table.SelectRows(Api, each [MetricDate] > VivaLast),
"""
_API_GAPS = """            // Viva's export is exact, so its weeks stand. The Cost Management API fills every week
            // Viva lacks, before or after the export, or every week when there is no export.
            Viva = Shape(GetTable("viva_credits_weekly")),
            ApiTbl = GetTable("cowork_credits_api_weekly"),
            Api = Shape(if ApiTbl = null then null
                else Table.RemoveColumns(ApiTbl, {"days_covered", "_loaded_at"}, MissingField.Ignore)),
            VivaWeeks = List.Buffer(List.Distinct(Viva[MetricDate])),
            VivaPeople = Table.Buffer(Table.Distinct(
                Table.SelectColumns(Viva, {"PersonId", "UserPrincipalName", "EntraId"}))),
            VivaIdentified = Table.MatchesAnyRows(VivaPeople, each [UserPrincipalName] <> null or [EntraId] <> null),
            // A de-identified export can't be matched to the API's people, so the API is left out
            // rather than counting anyone twice.
            ApiGaps =
                if List.IsEmpty(VivaWeeks) then Api
                else if not VivaIdentified then Table.FirstN(Api, 0)
                else Table.SelectRows(Api, each not List.Contains(VivaWeeks, [MetricDate])),
"""
_MATCHED_LATER = 'Matched = Lookup(Lookup(ApiLater, "UserPrincipalName", "__ByUpn"), "EntraId", "__ByEntra"),'
_MATCHED_GAPS = 'Matched = Lookup(Lookup(ApiGaps, "UserPrincipalName", "__ByUpn"), "EntraId", "__ByEntra"),'
_API_MIDDLE = """            // API rows take Viva's person key where the UPN or Entra ID matches.
            VivaIds = Table.Buffer(Table.Distinct(Table.SelectRows(Table.Combine({
                Table.RenameColumns(Table.SelectColumns(VivaPeople, {"UserPrincipalName", "PersonId"}),
                    {{"UserPrincipalName", "Alias"}}),
                Table.RenameColumns(Table.SelectColumns(VivaPeople, {"EntraId", "PersonId"}),
                    {{"EntraId", "Alias"}})
            }), each [Alias] <> null and [PersonId] <> null), {"Alias"})),
            Lookup = (tbl as table, col as text, out as text) as table =>
                Table.ExpandTableColumn(
                    Table.NestedJoin(tbl, {col}, VivaIds, {"Alias"}, "__Match", JoinKind.LeftOuter),
                    "__Match", {"PersonId"}, {out}),
            """
METRICS_GAPS = (_API_LATER + _API_MIDDLE + _MATCHED_LATER, _API_GAPS + _API_MIDDLE + _MATCHED_GAPS)
METRICS_COMBINE = (
    "                        Typed\n        in\n            Result\n    ),",
    "                        Typed,\n" + _API_GAPS + _API_MIDDLE + _MATCHED_GAPS + """
            Rekeyed = Table.RenameColumns(Table.RemoveColumns(
                Table.AddColumn(Matched, "__PersonId",
                    each List.First(List.RemoveNulls({[__ByUpn], [__ByEntra], [PersonId]}), null), type text),
                {"PersonId", "__ByUpn", "__ByEntra"}), {{"__PersonId", "PersonId"}}),
            VivaRows = Table.AddColumn(Table.AddColumn(Viva, "IsEstimate", each false, type logical),
                "CreditsSource", each "Viva", type text),
            // The API's split by service can be estimated; a missing flag counts as an estimate.
            ApiRows = Table.AddColumn(Table.RemoveColumns(
                Table.AddColumn(Rekeyed, "IsEstimate", each
                    (try Logical.From(Record.FieldOrDefault(_, "is_estimate", null)) otherwise null) <> false,
                    type logical),
                {"is_estimate"}, MissingField.Ignore), "CreditsSource", each "Cost Management API", type text),
            Result = if ApiTbl = null then VivaRows else Table.Combine({VivaRows, ApiRows})
        in
            Result
    ),""",
)

# VivaCreditMetrics' new columns are not org attributes.
NOT_ORG = (
    '        "iscopilotlicensed", "standardtimezone", "timezone"\n    },',
    '        "iscopilotlicensed", "standardtimezone", "timezone", "isestimate", "creditssource"\n    },',
)

# ---------------------------------------------------------------------------
# Policies: Viva's, then the API's
# ---------------------------------------------------------------------------

POLICY_LOOKUP_OLD = """let
\tTbl = GetTable("viva_spending_policy"),
\tEmpty = #table(
\t\ttype table [SpendingPolicyId = text, Name = text,
\t\t            PlanLimit = Int64.Type, UserLimit = Int64.Type,
\t\t            IncludedServices = text], {})
in
\tif Tbl = null then Empty
\telse
\t\tTable.TransformColumnTypes(
\t\t\tTable.RenameColumns(
\t\t\t\tTable.SelectColumns(Tbl, {
\t\t\t\t\t"spending_policy_id", "name", "plan_limit",
\t\t\t\t\t"user_limit", "included_services"
\t\t\t\t}, MissingField.UseNull),
\t\t\t\t{
\t\t\t\t\t{"spending_policy_id", "SpendingPolicyId"},
\t\t\t\t\t{"name", "Name"}, {"plan_limit", "PlanLimit"},
\t\t\t\t\t{"user_limit", "UserLimit"},
\t\t\t\t\t{"included_services", "IncludedServices"}
\t\t\t\t}),
\t\t\t{{"PlanLimit", Int64.Type}, {"UserLimit", Int64.Type}})"""
POLICY_LOOKUP = """let
\t// Viva's policy file, then the Cost Management API's policy snapshot; where both list a
\t// policy, Viva's row wins. SpendingPolicy is the one side of two relationships, so ids must
\t// be unique as the engine compares them (case-insensitive) and not blank.
\tColumns = {"spending_policy_id", "name", "plan_limit", "user_limit", "included_services"},
\tRead = (name as text) as table =>
\t\tlet Tbl = GetTable(name)
\t\tin if Tbl = null then #table(Columns, {}) else Table.SelectColumns(Tbl, Columns, MissingField.UseNull),
\tCombined = Table.Combine({Read("viva_spending_policy"), Read("copilot_cost_policy")}),
\tKeyed = Table.SelectRows(Table.AddColumn(Combined, "__Key", each
\t\tif [spending_policy_id] = null then null else Text.Lower(Text.Trim(Text.From([spending_policy_id]))),
\t\ttype nullable text), each [__Key] <> null and [__Key] <> ""),
\t// Buffered so Table.Distinct keeps the first (Viva) row.
\tUnique = Table.RemoveColumns(Table.Distinct(Table.Buffer(Keyed), {"__Key"}), {"__Key"}),
\tRenamed = Table.RenameColumns(Unique, {
\t\t{"spending_policy_id", "SpendingPolicyId"}, {"name", "Name"}, {"plan_limit", "PlanLimit"},
\t\t{"user_limit", "UserLimit"}, {"included_services", "IncludedServices"}
\t}),
\tTyped = Table.TransformColumnTypes(Renamed, {
\t\t{"SpendingPolicyId", type text}, {"Name", type text}, {"PlanLimit", Int64.Type},
\t\t{"UserLimit", Int64.Type}, {"IncludedServices", type text}
\t})
in
\tTyped"""

SPENDING_POLICY_OLD = """let
\t// A missing table is a supported state: this product's pages
\t// come up empty and nothing else is affected.
\tTbl = GetTable("viva_spending_policy"),
\tResult =
\t\tif Tbl = null then
\t\t\t#table(type table [#"SpendingPolicyId" = text, #"Policy Name" = text, #"PlanLimit" = Int64.Type, \
#"UserLimit" = Int64.Type, #"IncludedServices" = text], {})
\t\telse
\t\t\tlet
\t\t\t\tKept = Table.SelectColumns(Tbl, {"spending_policy_id", "name", "plan_limit", "user_limit", \
"included_services"}, MissingField.UseNull),
\t\t\t\tRenamed = Table.RenameColumns(Kept, {{"spending_policy_id", "SpendingPolicyId"}, {"name", "Policy Name"}, \
{"plan_limit", "PlanLimit"}, {"user_limit", "UserLimit"}, {"included_services", "IncludedServices"}}),
\t\tTyped = Table.TransformColumnTypes(Renamed, {{"PlanLimit", Int64.Type}, {"UserLimit", Int64.Type}})
\t\t\tin
\t\t\t\tTyped
in
\tResult"""
SPENDING_POLICY = """let
\t// Policies from Viva or the Cost Management API (VivaPolicyLookup). Neither is required:
\t// without them this product's pages come up empty and nothing else is affected.
\tRenamed = Table.RenameColumns(VivaPolicyLookup, {{"Name", "Policy Name"}}),
\tTyped = Table.TransformColumnTypes(Renamed, {
\t\t{"SpendingPolicyId", type text}, {"Policy Name", type text}, {"PlanLimit", Int64.Type},
\t\t{"UserLimit", Int64.Type}, {"IncludedServices", type text}
\t})
in
\tTyped"""
# Update-Chargeback-Columns.py then adds Consumption Central's billing columns, which is also current.
SPENDING_POLICY_BILLED = CHARGEBACK.new_source(SPENDING_POLICY)

# ---------------------------------------------------------------------------
# Seats: policy members with no usage
# ---------------------------------------------------------------------------

ROSTER_GROUPED_END = (
    "\t\t{\"InlineUserLimit\", each List.First(List.RemoveNulls([UserLimit]), null), type nullable number}\n"
    "\t}),\n"
    "\t// A de-identified export carries no UPN, so fall back to the person key."
)
ROSTER_MEMBERS = (
    ROSTER_GROUPED_END,
    "\n".join(ROSTER_GROUPED_END.split("\n")[:2]) + """
\t// Current policy members with no usage still hold a seat. They're matched to usage by UPN or
\t// Entra ID, so with a de-identified export they're left out.
\tMembersTable = GetTable("cowork_policy_members"),
\tIdent = (v as any) as nullable text =>
\t\tif v = null then null else let t = Text.Lower(Text.Trim(Text.From(v))) in if t = "" then null else t,
\tIds = Table.Buffer(Table.Distinct(Table.SelectColumns(VivaCreditMetrics, {"PersonId", "UserPrincipalName", "EntraId"}))),
\tKnownIds = Table.Buffer(Table.Distinct(Table.FromList(
\t\tList.RemoveNulls(Ids[PersonId] & Ids[UserPrincipalName] & Ids[EntraId]), Splitter.SplitByNothing(), {"__Known"}))),
\tIdentified = Table.IsEmpty(Ids) or Table.MatchesAnyRows(Ids, each [UserPrincipalName] <> null or [EntraId] <> null),
\tMembers =
\t\tif MembersTable = null or not Identified then
\t\t\t#table(type table [PersonId = text, UpnRaw = text, SpendingPolicyId = text, InlineUserLimit = nullable number], {})
\t\telse
\t\t\tlet
\t\t\t\tCurrent = Table.SelectRows(Table.SelectColumns(MembersTable,
\t\t\t\t\t{"user_id", "user_principal_name", "spending_policy_id", "is_primary", "is_current"}, MissingField.UseNull),
\t\t\t\t\teach [is_current] = true),
\t\t\t\tKeyed = Table.AddColumn(
\t\t\t\t\tTable.AddColumn(Current, "__Upn", each Ident([user_principal_name]), type nullable text),
\t\t\t\t\t"__User", each Ident([user_id]), type nullable text),
\t\t\t\tNotByUpn = Table.RemoveColumns(Table.NestedJoin(Keyed, {"__Upn"}, KnownIds, {"__Known"},
\t\t\t\t\t"__Hit", JoinKind.LeftAnti), {"__Hit"}),
\t\t\t\tNotByUser = Table.RemoveColumns(Table.NestedJoin(NotByUpn, {"__User"}, KnownIds, {"__Known"},
\t\t\t\t\t"__Hit", JoinKind.LeftAnti), {"__Hit"}),
\t\t\t\tWithId = Table.SelectRows(Table.AddColumn(NotByUser, "PersonId",
\t\t\t\t\teach if [__Upn] <> null then [__Upn] else [__User], type nullable text), each [PersonId] <> null),
\t\t\t\t// One seat per person, on their primary policy.
\t\t\t\tByPerson = Table.Group(WithId, {"PersonId"}, {
\t\t\t\t\t{"UpnRaw", each List.First(List.RemoveNulls([__Upn]), null), type nullable text},
\t\t\t\t\t{"SpendingPolicyId", (g) =>
\t\t\t\t\t\tlet
\t\t\t\t\t\t\tPrimary = List.RemoveNulls(Table.SelectRows(g, each [is_primary] = true)[spending_policy_id]),
\t\t\t\t\t\t\tListed = List.RemoveNulls(g[spending_policy_id])
\t\t\t\t\t\tin
\t\t\t\t\t\t\tList.First(Primary, List.First(Listed, null)), type nullable text}
\t\t\t\t})
\t\t\tin
\t\t\t\tTable.AddColumn(ByPerson, "InlineUserLimit", each null, type nullable number),
\tWithMembers = Table.Combine({Grouped, Members}),
""" + ROSTER_GROUPED_END.split("\n")[2],
)
ROSTER_RESOLVED = (
    '\tResolved = Table.AddColumn(Grouped, "UserPrincipalName",',
    '\tResolved = Table.AddColumn(WithMembers, "UserPrincipalName",',
)
ROSTER_JOIN = (
    '\tJoinPol = Table.NestedJoin(Named, {"SpendingPolicyId"}, VivaPolicyLookup, {"SpendingPolicyId"}, "pol", '
    'JoinKind.LeftOuter),',
    """\t// Policy ids match case-insensitively, as the model's relationships do.
\tJoinPol = Table.NestedJoin(
\t\tTable.AddColumn(Named, "__Pol", each Ident([SpendingPolicyId]), type nullable text), {"__Pol"},
\t\tTable.AddColumn(VivaPolicyLookup, "__Pol", each Ident([SpendingPolicyId]), type nullable text), {"__Pol"},
\t\t"pol", JoinKind.LeftOuter),""",
)
ROSTER_DROP = (
    '\tDropHelpers = Table.RemoveColumns(AddSeat, {"InlineUserLimit","PolicySeatLimit"}),',
    '\tDropHelpers = Table.RemoveColumns(AddSeat, {"InlineUserLimit","PolicySeatLimit","__Pol"}),',
)

# A seat with no usage was dated by scanning every metrics row once per seat, and a null
# minimum (no metrics at all) broke DaysSinceActivity.
BILLING_NEVER_ACTIVE = (
    '\tAddDate = Table.AddColumn(AddLic, "LastActivity", each\n'
    '\t\tif [LastActivityDate] = null\n'
    '\t\tthen DateTime.From(List.Min(VivaCreditMetrics[MetricDate]))',
    '\t// A seat with no usage dates from the first week of data.\n'
    '\tNeverActive = DateTime.From(let m = List.Min(VivaCreditMetrics[MetricDate]) in '
    'if m = null then VivaPeriodStart else m),\n'
    '\tAddDate = Table.AddColumn(AddLic, "LastActivity", each\n'
    '\t\tif [LastActivityDate] = null\n'
    '\t\tthen NeverActive',
)

# ---------------------------------------------------------------------------
# CreditsWeekly: where each row came from
# ---------------------------------------------------------------------------

WEEKLY_FIELDS = ('        "PersonId","UserPrincipalName","MetricDate","ServiceName",\n'
                 '        "SpendingPolicyId","CreditsUsed","SessionCount"')
WEEKLY_FIELDS_NEW = WEEKLY_FIELDS + ',"IsEstimate","CreditsSource"'
WEEKLY_METRICS = (
    "    Metrics = Table.SelectColumns(VivaCreditMetrics, {\n" + WEEKLY_FIELDS + "\n    }),",
    "    Metrics = Table.SelectColumns(VivaCreditMetrics, {\n" + WEEKLY_FIELDS_NEW + "\n    }),",
)
WEEKLY_SELECTED = (
    "    Selected = Table.SelectColumns(Named, {\n" + WEEKLY_FIELDS + "\n    }),",
    "    Selected = Table.SelectColumns(Named, {\n" + WEEKLY_FIELDS_NEW + "\n    }),",
)
WEEKLY_TYPED = (
    '        {"SessionCount", Int64.Type}\n    })',
    '        {"SessionCount", Int64.Type},\n        {"IsEstimate", type logical},{"CreditsSource", type text}\n    })',
)

CREDITS_WEEKLY = "CreditsWeekly"
COLUMN_AFTER = "SessionCount"


def tag(name):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"analytics-hub/cowork-api-fallback/{CREDITS_WEEKLY}/{name}"))


NEW_COLUMNS = (
    {
        "name": "IsEstimate",
        "dataType": "boolean",
        "description": "True when the Cost Management API's split by service is estimated from the tenant's "
                       "daily mix. Each person's total is exact.",
        "sourceColumn": "IsEstimate",
        "lineageTag": tag("IsEstimate"),
        "summarizeBy": "none",
    },
    {
        "name": "CreditsSource",
        "dataType": "string",
        "description": "Where the row came from: Viva or the Cost Management API.",
        "sourceColumn": "CreditsSource",
        "lineageTag": tag("CreditsSource"),
        "summarizeBy": "none",
    },
)

SNIPPET, WHOLE, UPGRADE = "snippet", "whole", "upgrade"
# Shared expressions, then table partitions: {name: ((kind, old, new, *later), ...)}. A WHOLE edit
# takes any later version of its update as current.
EXPRESSIONS = {
    "VivaCreditMetrics": (
        (SNIPPET, *METRICS_READ), (SNIPPET, *METRICS_SHAPE), (UPGRADE, *METRICS_GAPS), (SNIPPET, *METRICS_COMBINE),
    ),
    "OrgNormalised": ((SNIPPET, *NOT_ORG),),
    "VivaOrgFromMetrics": ((SNIPPET, *NOT_ORG),),
    "VivaPolicyLookup": ((WHOLE, POLICY_LOOKUP_OLD, POLICY_LOOKUP),),
    "VivaSeatRosterFromMetrics": (
        (SNIPPET, *ROSTER_MEMBERS), (SNIPPET, *ROSTER_RESOLVED), (SNIPPET, *ROSTER_JOIN), (SNIPPET, *ROSTER_DROP),
    ),
}
PARTITIONS = {
    "CoworkBilling": ((SNIPPET, *BILLING_NEVER_ACTIVE),),
    CREDITS_WEEKLY: ((SNIPPET, *WEEKLY_METRICS), (SNIPPET, *WEEKLY_SELECTED), (SNIPPET, *WEEKLY_TYPED)),
    "SpendingPolicy": ((WHOLE, SPENDING_POLICY_OLD, SPENDING_POLICY, SPENDING_POLICY_BILLED),),
}
QUERIES = {**EXPRESSIONS, **PARTITIONS}

# ---------------------------------------------------------------------------
# Edits
# ---------------------------------------------------------------------------


def update(label, text, edits):
    """Apply each edit once: the original text becomes the update, and an applied update is kept.

    An UPGRADE edit rewrites an earlier version of a later edit's update, and is skipped when that
    earlier version is absent.
    """
    for kind, old, new, *later in edits:
        if kind == UPGRADE:
            if text.count(old) == 1:
                text = text.replace(old, new)
            continue
        if kind == WHOLE:
            if text == new or text in later:
                continue
            if text != old:
                raise ValueError(f"{label}: neither the original nor the updated query")
            text = new
            continue
        found_old, found_new = text.count(old), text.count(new)
        if found_old == 0 and found_new == 1:
            continue
        if found_old != 1 or found_new != 0:
            raise ValueError(f"{label}: expected the original text once (found {found_old}) "
                             f"or the update once (found {found_new})")
        text = text.replace(old, new)
    return text


def edit_model(document):
    changed = []
    model = document["model"]
    for name, edits in QUERIES.items():
        if name in PARTITIONS:
            holder = FIXES.partition_source(model, name)
        else:
            holder = FIXES.one(model["expressions"], name, "DataModelSchema expressions")
        old = FIXES.joined(holder["expression"])
        new = update(name, old, edits)
        if new != old:
            holder["expression"] = FIXES.lines(new)
            changed.append(name)
    columns = FIXES.one(model["tables"], CREDITS_WEEKLY, "DataModelSchema tables")["columns"]
    anchor = COLUMN_AFTER
    for column in NEW_COLUMNS:
        hits = [c for c in columns if c["name"] == column["name"]]
        if hits and hits != [column]:
            raise ValueError(f"{CREDITS_WEEKLY}[{column['name']}] already exists with other settings")
        if not hits:
            at = [i for i, c in enumerate(columns) if c["name"] == anchor]
            if len(at) != 1:
                raise ValueError(f"{CREDITS_WEEKLY}: expected one {anchor!r} column")
            columns.insert(at[0] + 1, copy.deepcopy(column))
            changed.append(f"{CREDITS_WEEKLY}[{column['name']}]")
        anchor = column["name"]
    return changed


def edit_pending(document):
    changed = []
    for name, edits in QUERIES.items():
        query = FIXES.one(document["queries"], name, "UnappliedChanges queries")
        old = FIXES.joined(query["text"])
        new = update(name, old, edits)
        if new != old:
            query["text"] = new.split("\n")
            FIXES.set_last_loaded(query, old, new)
            changed.append(name)
    return changed


def owned_mask_model(document):
    result = copy.deepcopy(document)
    model = result["model"]
    for name in EXPRESSIONS:
        FIXES.one(model["expressions"], name, "expressions")["expression"] = "<owned>"
    for name in PARTITIONS:
        FIXES.partition_source(model, name)["expression"] = "<owned>"
    weekly = FIXES.one(model["tables"], CREDITS_WEEKLY, "tables")
    weekly["columns"] = [c for c in weekly["columns"] if c["name"] not in {n["name"] for n in NEW_COLUMNS}]
    return result


def owned_mask_pending(document):
    result = copy.deepcopy(document)
    for query in result["queries"]:
        if query["name"] in QUERIES:
            query["text"] = "<owned>"
            query.pop("lastLoadedAsTableFormulaText", None)
    return result


# ---------------------------------------------------------------------------
# Archive handling
# ---------------------------------------------------------------------------


def build(original):
    infos, payloads, comment = FIXES.read_archive(original)
    changed = []

    model, encode_model = FIXES.codec(payloads["DataModelSchema"], "DataModelSchema")
    before = copy.deepcopy(model)
    edits = edit_model(model)
    if edits:
        if owned_mask_model(before) != owned_mask_model(model):
            raise ValueError("unrelated DataModelSchema fields changed")
        payloads["DataModelSchema"] = encode_model(model)
        changed += [f"DataModelSchema {e}" for e in edits]

    pending, encode_pending = FIXES.codec(payloads["UnappliedChanges"], "UnappliedChanges")
    before = copy.deepcopy(pending)
    edits = edit_pending(pending)
    if edits:
        if owned_mask_pending(before) != owned_mask_pending(pending):
            raise ValueError("unrelated UnappliedChanges fields changed")
        payloads["UnappliedChanges"] = encode_pending(pending)
        changed += [f"UnappliedChanges {e}" for e in edits]

    if not changed:
        return original, changed
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.comment = comment
        for info in infos:
            archive.writestr(copy.copy(info), payloads[info.filename])
    rebuilt = output.getvalue()
    after_infos, after_payloads, after_comment = FIXES.read_archive(rebuilt)
    if after_comment != comment or [i.filename for i in after_infos] != [i.filename for i in infos]:
        raise ValueError("ZIP members, order or comment changed")
    for old, new in zip(infos, after_infos):
        if any(getattr(old, key) != getattr(new, key) for key in FIXES.ZIP_METADATA):
            raise ValueError(f"ZIP metadata changed: {old.filename}")
        if old.filename not in FIXES.MEMBERS and payloads[old.filename] != after_payloads[new.filename]:
            raise ValueError(f"unrelated ZIP member changed: {old.filename}")
    return rebuilt, changed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="report a stale template without writing")
    args = parser.parse_args(argv)
    path = ROOT / TEMPLATE
    original = path.read_bytes()
    rebuilt, changed = build(original)
    if not changed:
        print(f"current  {TEMPLATE}")
        return 0
    if args.check:
        print(f"stale    {TEMPLATE}: {', '.join(changed)}", file=sys.stderr)
        return 1
    if path.read_bytes() != original:
        raise ValueError(f"{TEMPLATE} changed during rebuild; refusing to overwrite")
    path.write_bytes(rebuilt)
    print(f"updated  {TEMPLATE}: {', '.join(changed)}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print(f"Cowork API fallback update failed: {error}", file=sys.stderr)
        sys.exit(1)
