// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { Audience } from "@/lib/filters";

export type Experience = Exclude<Audience, "all">;

/** The five experiences the dashboard keeps apart, keyed like the Activity filter. Colours live in dashboard.css. */
export const experiences: Record<Experience, { label: string; source: string }> = {
    copilot: { label: "Copilot Chat", source: "Microsoft 365 Copilot export: Chat and in-app Copilot" },
    agents: { label: "Agents", source: "Agent 365 export" },
    cowork: { label: "Cowork", source: "Cowork export" },
    code: { label: "Code", source: "GitHub Copilot export" },
    autopilot: { label: "Autopilots", source: "Agent 365 export: Microsoft-built Autopilot agents" },
};

/** Activity filter labels for the A365 dashboard. */
export const experienceLabels: Partial<Record<Audience, string>> = Object.fromEntries(
    Object.entries(experiences).map(([key, { label }]) => [key, label]),
);
