"""Generates samples/agent-evaluator/agent_sessions_sample.csv: synthetic Copilot Studio conversations.

One row per conversation, as the Agent Evaluator's transcript parser writes dbo.agent_sessions and
dbo.agent_performance. Agents, environments and models come from the Copilot Studio agents in
samples/consumption/StudioPerAgent.csv, and each agent's credits add up to its billed credits there,
so the Agent Evaluation and Consumption pages agree. A few registry agents with no consumption export
leave model and credits blank ("Not provided"). People come from samples/copilot_users_sample.csv.
Deterministic: run it again and the file is unchanged.
"""
import csv
import math
import random
import uuid
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = ROOT / "samples"
OUT = SAMPLES / "agent-evaluator" / "agent_sessions_sample.csv"
FIRST, LAST = date(2026, 6, 1), date(2026, 8, 31)
TOTAL = 2450

THEMES = {
    "Pay & Expenses": (["SubmitExpense", "ExpensePolicy", "MileageClaim", "InvoiceStatus", "PaymentQuery", "PayslipQuery"],
                       ["Expenses Policy 2026.pdf", "Payroll Calendar 2026.xlsx", "Supplier Payment Terms.docx"]),
    "IT & Access": (["PasswordReset", "VPNAccess", "RaiseITTicket", "SoftwareRequest", "MFASetup"],
                    ["IT Service Catalogue.pdf", "VPN Setup Guide.docx", "Acceptable Use Policy.pdf"]),
    "HR & People": (["LeaveBalance", "BookAbsence", "SickLeaveReport", "ParentalLeave", "OnboardingChecklist", "BenefitsEnrolment"],
                    ["Annual Leave Policy.docx", "HR Policy Handbook 2026.pdf", "Benefits Summary 2026.pdf", "Onboarding Checklist.pdf"]),
    "Workplace & Travel": (["DeskBooking", "MaintenanceRequest", "TravelBooking", "ParkingPermit"],
                           ["Facilities Handbook.pdf", "Travel Booking Guide.pdf"]),
    "Policy": (["PolicyLookup", "SafetyIncidentReport", "RiskAssessment", "CodeOfConductQuery"],
               ["Code of Conduct.pdf", "Health and Safety Manual.pdf", "Information Security Policy.pdf"]),
    "Procurement": (["RaisePurchaseOrder", "ContractRenewal", "ProcurementThresholds", "SupplierLookup"],
                    ["Procurement Policy 2026.pdf", "Approved Supplier List.xlsx"]),
    "Sales & Customers": (["OpportunityUpdate", "AccountLookup", "PipelineSummary", "ComplaintIntake", "ClaimStatus", "SubmitClaim"],
                          ["Sales Playbook 2026.pptx", "Claims Handling Guide.pdf", "Customer Service Standards.docx"]),
    "Data & Operations": (["ReportRequest", "DataAccessRequest", "InspectionChecklist", "DefectReport"],
                          ["Data Catalogue.xlsx", "Quality Inspection Standard.pdf"]),
    "General & Routing": (["RouteToSpecialist", "UnrecognisedRequest"], []),
}
THEME_OF = {topic: theme for theme, (topics, _) in THEMES.items() for topic in topics}
# How much easier (+) or harder (-) a topic is to resolve than the agent's usual.
TOPIC_EASE = {
    "PasswordReset": 0.12, "LeaveBalance": 0.15, "DeskBooking": 0.1, "PolicyLookup": 0.06, "InvoiceStatus": 0.05,
    "VPNAccess": -0.16, "ContractRenewal": -0.2, "MileageClaim": -0.12, "DataAccessRequest": -0.14,
    "ComplaintIntake": -0.18, "SubmitClaim": -0.1, "ParentalLeave": -0.08, "MFASetup": -0.06, "UnrecognisedRequest": -0.45,
}

# Agent: (base resolution, knowledge search rate, actions per conversation, latency multiplier, users' orgs, topics)
AGENTS = {
    "Safety Policy Agent": (0.72, 0.85, 0.3, 1.0, ["Operations", "Supply Chain", "Risk & Compliance", "Engineering"],
                            {"PolicyLookup": 4, "SafetyIncidentReport": 3, "RiskAssessment": 2, "CodeOfConductQuery": 2, "RouteToSpecialist": 1, "UnrecognisedRequest": 0.5}),
    "Workday Absence Agent": (0.79, 0.55, 1.2, 1.1, [],
                              {"LeaveBalance": 5, "BookAbsence": 4, "SickLeaveReport": 2, "ParentalLeave": 1, "RouteToSpecialist": 1, "UnrecognisedRequest": 0.5}),
    "ServiceNow Ticket Agent": (0.66, 0.6, 1.6, 1.35, ["IT", "Engineering"],
                                {"PasswordReset": 5, "RaiseITTicket": 4, "VPNAccess": 3, "SoftwareRequest": 2, "MFASetup": 2, "RouteToSpecialist": 1}),
    "SAP Invoice Agent": (0.58, 0.35, 1.9, 1.6, ["Finance", "Procurement"],
                          {"InvoiceStatus": 5, "PaymentQuery": 3, "SupplierLookup": 1, "RouteToSpecialist": 1}),
    "Dynamics 365 Opportunity Agent": (0.63, 0.3, 1.7, 1.3, ["Sales", "Customer Service", "Marketing"],
                                       {"OpportunityUpdate": 4, "AccountLookup": 4, "PipelineSummary": 3, "UnrecognisedRequest": 0.7}),
    "Dataverse Analytics Agent": (0.55, 0.4, 1.8, 1.7, ["Finance", "Strategy", "Engineering", "Marketing"],
                                  {"ReportRequest": 5, "DataAccessRequest": 3, "PipelineSummary": 1, "UnrecognisedRequest": 0.7}),
    "Quality Inspection Agent": (0.69, 0.7, 0.9, 1.0, ["Operations", "Supply Chain", "Engineering"],
                                 {"InspectionChecklist": 5, "DefectReport": 4, "SafetyIncidentReport": 1, "RouteToSpecialist": 1}),
    "Onboarding Buddy": (0.75, 0.8, 0.4, 0.9, [],
                         {"OnboardingChecklist": 5, "BenefitsEnrolment": 2, "DeskBooking": 1, "SoftwareRequest": 1, "PolicyLookup": 1, "UnrecognisedRequest": 0.5}),
    "Claims Triage Agent": (0.6, 0.6, 1.4, 1.2, ["Customer Service", "Risk & Compliance", "Legal"],
                            {"ClaimStatus": 5, "SubmitClaim": 3, "RouteToSpecialist": 2}),
    "Customer Escalation Agent": (0.5, 0.45, 1.0, 1.1, ["Customer Service", "Sales"],
                                  {"ComplaintIntake": 4, "RouteToSpecialist": 4, "AccountLookup": 1}),
    "Expense Assistant": (0.64, 0.7, 1.1, 1.0, [],
                          {"SubmitExpense": 5, "ExpensePolicy": 3, "MileageClaim": 2, "PayslipQuery": 1, "UnrecognisedRequest": 0.5}),
    "Facilities Request Agent": (0.74, 0.5, 1.0, 0.95, [],
                                 {"DeskBooking": 4, "MaintenanceRequest": 4, "TravelBooking": 3, "ParkingPermit": 2}),
    "Procurement Policy Agent": (0.52, 0.75, 0.9, 1.15, ["Procurement", "Finance", "Operations", "Supply Chain"],
                                 {"RaisePurchaseOrder": 4, "ContractRenewal": 3, "ProcurementThresholds": 2, "SupplierLookup": 2, "RouteToSpecialist": 1}),
}
# Registry agents with no consumption export: relative volume, and where they run.
UNBILLED = {"Claims Triage Agent": 1500, "Customer Escalation Agent": 1300, "Expense Assistant": 2400,
            "Facilities Request Agent": 2000, "Procurement Policy Agent": 1200}
UNBILLED_ENVIRONMENTS = ["Member Services Live", "AI Centre of Excellence"]

SYSTEM_ERRORS = {"BackendUnavailable": 5, "KnowledgeSearchFailed": 4, "PluginInvocationTimeout": 4, "RateLimitExceeded": 3,
                 "ConnectorRequestFailed": 3, "ContentFilterBlocked": 2}
USER_ERRORS = {"AuthenticationFailed": 3, "InvalidUserInput": 4}
POSITIVE = ["Quick and easy, thanks", "Found the policy straight away", "Saved me raising a ticket",
            "Clear answer with the link I needed", "Booked in under a minute", "Exactly what I needed"]
NEGATIVE = ["Kept asking me the same question", "Answer was out of date", "Took too long to respond",
            "Didn't understand my question", "Sent me to the wrong team", "Link in the answer didn't work",
            "Had to call the service desk anyway", "Couldn't find my booking"]
COLUMNS = ["conversation_id", "session_start_utc", "transcript_date", "agent_name", "agent_id", "source_environment",
           "model", "user_upn", "topic_theme", "topic", "session_outcome", "outcome_reason", "implied_success",
           "turn_count", "user_msg_count", "bot_msg_count", "avg_latency_ms", "slow_reply_count", "llm_call_count",
           "plugin_call_count", "plugin_success_count", "handoff_count", "knowledge_searched", "knowledge_answered",
           "knowledge_sources", "citation_count", "conversation_archetype", "error_count", "error_code", "error_source",
           "feedback_verdict", "feedback_comment", "credits"]


def read(name):
    with (SAMPLES / name).open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def pick(rng, weights):
    return rng.choices(list(weights), weights=list(weights.values()))[0]


def main():
    rng = random.Random(20260601)
    people = [row for row in read("copilot_users_sample.csv") if row["accountEnabled"].upper() == "TRUE"]
    registry = {row["Agent name"]: row for row in read("agents_365_sample.csv")}
    studio = defaultdict(lambda: defaultdict(lambda: {"billed": 0.0, "model": ""}))
    ids = {}
    for row in read("consumption/StudioPerAgent.csv"):
        cell = studio[row["Agent Name"]][row["Environment Name"]]
        cell["billed"] += float(row["Billed credit"] or 0)
        cell["model"] = cell["model"] or row["LLM Model"]
        ids[row["Agent Name"]] = row["Agent Id"]

    volume = {agent: sum(env["billed"] for env in studio[agent].values()) * 1.6 if agent in studio else UNBILLED[agent]
              for agent in AGENTS}
    scale = TOTAL / sum(volume.values())
    days = [FIRST + timedelta(days=offset) for offset in range((LAST - FIRST).days + 1)]
    day_weights = [(0.35 if day.weekday() >= 5 else 1.0) * (0.8 + 0.45 * index / len(days)) for index, day in enumerate(days)]

    rows = []
    for agent, (quality, knowledge, actions, slow, orgs, topics) in AGENTS.items():
        pool = [person for person in people if not orgs or person["Organization"] in orgs]
        audience = rng.sample(pool, min(len(pool), max(12, int(len(pool) * 0.7))))
        envs = studio.get(agent)
        env_weights = {name: env["billed"] for name, env in envs.items()} if envs else {name: 1 for name in UNBILLED_ENVIRONMENTS}
        agent_id = ids.get(agent) or registry.get(agent, {}).get("Bot Id") or str(uuid.UUID(int=rng.getrandbits(128)))
        for _ in range(round(volume[agent] * scale)):
            day = rng.choices(days, weights=day_weights)[0]
            env = pick(rng, env_weights)
            topic = pick(rng, topics)
            theme = THEME_OF[topic]
            user = rng.choice(audience)
            resolve = min(0.93, max(0.08, quality + TOPIC_EASE.get(topic, 0) + rng.uniform(-0.04, 0.04)))
            if topic == "RouteToSpecialist":
                outcome = rng.choices(["Resolved", "Escalated - Intended", "Escalated - Unintended", "Abandoned"], [0.12, 0.72, 0.08, 0.08])[0]
            elif rng.random() < resolve:
                outcome = "Resolved"
            else:
                outcome = rng.choices(["Escalated - Intended", "Escalated - Unintended", "Abandoned"], [0.3, 0.33, 0.37])[0]

            if outcome == "Resolved":
                turns = 1 if rng.random() < 0.16 else max(2, round(rng.gauss(6.5 + 2.5 * (1 - quality), 2.4)))
            elif outcome == "Abandoned":
                turns = rng.randint(1, 5)
            else:
                turns = max(3, round(rng.gauss(9, 3)))
            user_msgs = math.ceil(turns / 2)
            bot_msgs = max(1, turns - user_msgs + (1 if turns == 1 else 0))
            latency = round(rng.lognormvariate(math.log(2900 * slow), 0.45))
            slow_replies = sum(rng.random() < min(0.9, max(0.01, (latency - 6000) / 9000 + 0.03)) for _ in range(bot_msgs))

            calls = sum(rng.random() < min(0.95, actions / 2) for _ in range(min(6, 1 + turns // 2)))
            searched = rng.random() < knowledge and topic != "UnrecognisedRequest"
            gap_chance = 0.1 + (0.35 if outcome != "Resolved" else 0) + (0.1 if topic in {"ContractRenewal", "VPNAccess", "MileageClaim"} else 0)
            answered = searched and rng.random() > gap_chance
            sources = THEMES[theme][1]
            cited = rng.sample(sources, rng.choices([1, 2, 3], [0.55, 0.32, 0.13])[0] if len(sources) >= 3 else 1) if answered and sources else []

            error_code, error_source, errors = "", "", 0
            if outcome == "Escalated - Unintended" or rng.random() < 0.035:
                user_fault = outcome != "Escalated - Unintended" and rng.random() < 0.6
                error_code = pick(rng, USER_ERRORS if user_fault else SYSTEM_ERRORS)
                error_source = "User fault" if user_fault else "System fault"
                errors = 1 if rng.random() < 0.8 else 2
                if error_code == "KnowledgeSearchFailed":
                    answered, cited = False, []
            failed_calls = min(calls, errors if error_code in {"PluginInvocationTimeout", "ConnectorRequestFailed", "BackendUnavailable"} else 0)
            if calls and not failed_calls and rng.random() < 0.03:
                failed_calls = 1
            handoffs = (1 if rng.random() < 0.88 else 2) if outcome.startswith("Escalated") else 0

            archetype = ("Hit an error" if errors and error_source == "System fault"
                         else "Passed to a specialist" if handoffs
                         else "Answered from your content" if answered
                         else "Answered from the model alone")
            reason = {"Resolved": rng.choice(["UserConfirmed", "UserConfirmed", "ImpliedResolution"]),
                      "Escalated - Intended": "HandoffRequested", "Escalated - Unintended": "ErrorEscalation",
                      "Abandoned": rng.choice(["UserInactive", "UserInactive", "SessionTimeout"])}[outcome]
            implied = outcome == "Resolved" or (outcome == "Abandoned" and answered)

            verdict, comment = "", ""
            if rng.random() < 0.24:
                happy = {"Resolved": 0.84, "Escalated - Intended": 0.52, "Escalated - Unintended": 0.14, "Abandoned": 0.3}[outcome]
                happy -= 0.12 * max(0, slow_replies - 1)
                verdict = "Positive" if rng.random() < happy else "Negative"
                if rng.random() < 0.55:
                    comment = rng.choice(POSITIVE if verdict == "Positive" else NEGATIVE)

            started = rng.randint(7 * 3600, 18 * 3600 + 1800)
            rows.append({
                "conversation_id": str(uuid.UUID(int=rng.getrandbits(128))),
                "session_start_utc": f"{day.isoformat()}T{started // 3600:02d}:{started // 60 % 60:02d}:{started % 60:02d}Z",
                "transcript_date": day.isoformat(),
                "agent_name": agent, "agent_id": agent_id, "source_environment": env,
                "model": envs[env]["model"] if envs else "",
                "user_upn": user["PersonId_Normalized"].lower(),
                "topic_theme": theme, "topic": topic, "session_outcome": outcome, "outcome_reason": reason,
                "implied_success": int(implied), "turn_count": turns, "user_msg_count": user_msgs, "bot_msg_count": bot_msgs,
                "avg_latency_ms": latency, "slow_reply_count": slow_replies, "llm_call_count": user_msgs + calls,
                "plugin_call_count": calls, "plugin_success_count": calls - failed_calls, "handoff_count": handoffs,
                "knowledge_searched": int(searched), "knowledge_answered": int(answered),
                "knowledge_sources": ";".join(cited), "citation_count": len(cited) + (1 if cited and rng.random() < 0.25 else 0),
                "conversation_archetype": archetype, "error_count": errors, "error_code": error_code, "error_source": error_source,
                "feedback_verdict": verdict, "feedback_comment": comment, "credits": "",
            })

    # Each agent's credits in each environment add up to its billed credits in the consumption export.
    for agent, envs in studio.items():
        for env, cell in envs.items():
            mine = [row for row in rows if row["agent_name"] == agent and row["source_environment"] == env]
            if not mine:
                continue
            weights = [row["llm_call_count"] + 2 * row["plugin_call_count"] + 1 for row in mine]
            total = sum(weights)
            allotted = 0.0
            for row, weight in zip(mine, weights):
                row["credits"] = round(cell["billed"] * weight / total, 2)
                allotted += row["credits"]
            mine[-1]["credits"] = round(mine[-1]["credits"] + cell["billed"] - allotted, 2)

    rows.sort(key=lambda row: (row["session_start_utc"], row["conversation_id"]))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    print(f"Wrote {len(rows):,} conversations to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
