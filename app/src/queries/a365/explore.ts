// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { TableSource } from "@/hooks/use-table-query";
import { A365_DASHBOARD, A365_METADATA } from "@/lib/filter-profiles";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection, FORMAT_HOURS, FORMAT_MONEY, FORMAT_PERCENT, FORMAT_RATE, FORMAT_WHOLE } from "../shared";
import agents from "./explore-agents.dax?raw";
import autopilot from "./explore-autopilot.dax?raw";
import copilot from "./explore-copilot.dax?raw";
import cost from "./explore-cost.dax?raw";
import costValue from "./explore-cost-value.dax?raw";
import cowork from "./explore-cowork.dax?raw";
import github from "./explore-github.dax?raw";
import leaders from "./explore-leaders.dax?raw";
import licences from "./explore-licences.dax?raw";
import filterOptions from "./filter-options.dax?raw";
import fit from "./explore-fit.dax?raw";
import models from "./explore-models.dax?raw";
import orgValues from "./org-values.dax?raw";
import readiness from "./explore-readiness.dax?raw";
import sessions from "./explore-sessions.dax?raw";
import cases from "./explore-use-cases.dax?raw";
import copilotFeatureValue from "./copilot-feature-value.dax?raw";
import coworkValue from "./cowork-value.dax?raw";
import overview from "./overview.dax?raw";
import trendHeatmap from "./trend-heatmap.dax?raw";
import useCaseValue from "./use-case-value.dax?raw";

const formats: Record<string, string> = {
    "Assisted hours": FORMAT_HOURS, "Cost USD": FORMAT_MONEY, "USD per session": "0.0000",
    "Per person": FORMAT_RATE, Acceptance: FORMAT_PERCENT, Scheduled: FORMAT_PERCENT,
    "Plugin use": FORMAT_PERCENT, "Skill use": FORMAT_PERCENT, "Output rate": FORMAT_PERCENT,
    "Activation rate": FORMAT_PERCENT, "Idle share": FORMAT_PERCENT, "Cost per hour": FORMAT_MONEY,
    "Actions per person": FORMAT_RATE, "Hours per person": FORMAT_RATE,
    "Good match": FORMAT_PERCENT, "Lighter model may do": FORMAT_PERCENT, "Try stronger": FORMAT_PERCENT,
};

/** Shown names for columns whose query name doesn't say what is counted. */
const labels: Record<string, string> = {
    "Cost USD": "Cost (USD)", "USD per session": "Cost per session (USD)", "Per person": "Sessions per person",
    "With a limit": "People with a limit", "Above limit": "People above a limit", Accepted: "Accepted completions",
    Included: "Included credits", Billable: "Billable credits", Overage: "Overage credits",
    "Cost per hour": "Cost per assisted hour", "Hours per person": "Assisted hours per person",
};

const dimensions = {
    Organisation: "'a365_person_map'[Organization]", Function: "'a365_person_map'[FunctionType]",
    Week: "'Calendar'[Week Start]", Agent: "'a365_agent_dim'[AgentName]",
    Publisher: "'a365_agent_dim'[PublishingSource]", Model: "'a365_agent_billed_day'[Model]",
    "Billing service": "'a365_agent_billed_day'[ServiceName]", "Use case": "'a365_usecase_dim'[UseCaseName]",
    Domain: "'a365_usecase_dim'[Domain]", Category: "'a365_usecase_dim'[Category]",
    Service: "'a365_consumption_person_day'[ServiceName]", Policy: "'a365_spending_policy_dim'[SpendingPolicyName]",
    "Session service": "'a365_session_cost_day'[ServiceName]",
    "Model tier": "'a365_model_fit_day'[Session_Model_Tier]", "AI model": "'a365_model_fit_day'[AI_Model]",
    "Work grade": "'a365_model_fit_day'[Work_Weight_Grade]",
};
export type Dimension = keyof typeof dimensions;
const common: Dimension[] = ["Organisation", "Function", "Week"];
function view(title: string, query: string, columns: string[], specific: Dimension[] = []) {
    return { title, query, columns, groups: [...specific, ...common] };
}

export const analyses = {
    copilot: view("Copilot Chat", copilot, ["Active people", "Actions", "Chat prompts", "Assisted hours"]),
    agents: view("Agents", agents, ["People", "Sessions", "Per person"], ["Agent", "Publisher"]),
    // Organisation leads, so choosing a group never rewrites the query's Autopilot filter on agent names.
    autopilot: { title: "Autopilots", query: autopilot, columns: ["People", "Sessions", "Per person"],
        groups: ["Organisation", "Agent", "Function", "Week"] as Dimension[] },
    cowork: view("Cowork", cowork, ["Active people", "Completed tasks", "Scheduled", "Plugin use", "Skill use", "Output rate"]),
    github: view("Code", github, ["People", "Chat requests", "Accepted", "Acceptance", "AI credits"]),
    cost: view("Daily credits", cost, ["People", "Cost USD", "Credits", "With a limit", "Above limit"], ["Service", "Policy"]),
    sessions: view("Session attribution", sessions, ["People", "Costed sessions", "Cost USD", "Included", "Billable", "Overage"], ["Session service"]),
    models: view("Billed models", models, ["People", "Billed sessions", "Credits", "Cost USD", "USD per session"], ["Model", "Billing service"]),
    fit: view("Model fit (judged sessions)", fit, ["People", "Judged sessions", "Good match", "Lighter model may do", "Try stronger"],
        ["Model tier", "AI model", "Work grade", "Agent"]),
    cases: view("Agent use cases", cases, ["People", "Attributed sessions"], ["Use case", "Domain", "Category", "Agent"]),
    readiness: view("Licence & Cowork signals", readiness, ["Active people", "Enabled people", "Also active in Cowork"]),
    licences: view("Licences", licences, ["Enabled people", "Active people", "Idle licences", "Activation rate", "Idle share"]),
    costValue: view("Cost vs value", costValue, ["People", "Assisted hours", "Cost USD", "Cost per hour"]),
    leaders: view("Leaderboard", leaders, ["Active people", "Actions per person", "Hours per person", "Agent users", "Cowork people"]),
};
export type Analysis = keyof typeof analyses;

export function exploreQuery(id: Analysis, group: Dimension): TableSource {
    const analysis = analyses[id];
    if (!analysis.groups.includes(group)) throw new Error(`Cannot group ${analysis.title} by ${group}.`);
    const query = analysis.query.replaceAll(dimensions[analysis.groups[0]], dimensions[group]);
    const columnMetadata: ColumnMetadataMap = { "[Group]": { name: "Group", displayName: group } };
    for (const name of analysis.columns) columnMetadata[`[${name}]`] = { name, displayName: labels[name] ?? name, format: formats[name] ?? FORMAT_WHOLE };
    return { query, connection: a365Connection, filters: A365_DASHBOARD, columnMetadata };
}

export const exportSummary = { query: overview, connection: a365Connection, filters: A365_DASHBOARD, lead: true };
export const exportTrendHeatmap: TableSource = {
    query: trendHeatmap, connection: a365Connection, filters: A365_DASHBOARD,
    columnMetadata: Object.fromEntries(["Org", "Week Start", "Copilot", "Agents", "Cowork", "GitHub", "Autopilot"].map((name) => [`[${name}]`, { name, displayName: name }])),
};
export const exportFilterOptions = { query: filterOptions, connection: a365Connection, filters: A365_METADATA };
const plainColumns = (names: string[]): ColumnMetadataMap =>
    Object.fromEntries(names.map((name) => [`[${name}]`, { name, displayName: name }]));
/** Classified agent use cases shown at the minimum group size, with Agent 365's minutes, completion, AI share
 * and hours, plus one "rest" row for the smaller ones. */
export const exportUseCaseValue: TableSource = {
    query: useCaseValue, connection: a365Connection, filters: A365_DASHBOARD,
    columnMetadata: plainColumns(["Id", "Use case", "Domain", "Category", "People", "Sessions", "Minutes", "Completion", "AI share", "Wage", "Hours", "Kind"]),
};
/** Agent 365's Cowork tasks per use case (tenant-wide), with its minutes and hours per task, plus a "rest" row. */
export const exportCoworkValue: TableSource = {
    query: coworkValue, connection: a365Connection, filters: A365_METADATA,
    columnMetadata: plainColumns(["Id", "Use case", "Domain", "Tasks", "Minutes", "AI share", "Hours per task", "Kind"]),
};
/** Copilot actions per feature with the researched minute bands, plus a "rest" row for the smaller features. */
export const exportCopilotFeatureValue: TableSource = {
    query: copilotFeatureValue, connection: a365Connection, filters: A365_DASHBOARD,
    columnMetadata: plainColumns(["Feature", "App", "Band", "People", "Actions", "Meeting hours", "Low", "Typical", "High", "Kind"]),
};

/** Groups of at least the minimum group size people under the chosen export org attribute. */
export function exportOrgValues(attribute: string) {
    return { query: orgValues.replaceAll("'a365_person_map'[Organization]", `'a365_person_map'[${attribute}]`), connection: a365Connection, filters: A365_METADATA };
}
