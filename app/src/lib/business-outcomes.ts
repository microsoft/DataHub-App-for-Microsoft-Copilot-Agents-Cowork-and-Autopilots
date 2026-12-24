import { isConnectionConfigured, type ModelReferences } from "./connections";

export const OUTCOME_PRESETS = ["it-service", "sales", "customer-service", "finance", "hr", "custom"] as const;
export type OutcomePreset = typeof OUTCOME_PRESETS[number];

export interface BusinessOutcomesConfig {
    version: 1;
    enabled: boolean;
    preset: OutcomePreset;
    processName: string;
    sourceSystem: string;
    ownerRole: string;
    kpiId: string;
    agentIds: string[];
    unitMapping: "not-mapped" | "aggregate" | "approved-person";
    method: "observed" | "comparison";
    rolloutDate?: string;
    baselineMonths: number;
    followupMonths: number;
    minGroupSize: number;
    model?: { workspaceId: string; itemId: string };
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** A measurement plan is configuration, never evidence that a source or mapping is verified. */
export function parseBusinessOutcomes(value: unknown): BusinessOutcomesConfig | undefined {
    if (value === undefined) return undefined;
    const invalid = (field: string): never => { throw new Error(`Business outcomes configuration has an invalid ${field}. Review Business outcomes in the installer.`); };
    if (!record(value) || value.version !== 1 || typeof value.enabled !== "boolean") return invalid("version or enabled flag");
    if (!value.enabled) return undefined;
    const text = (field: string, empty = false) => {
        const item = value[field];
        if (typeof item !== "string" || (!empty && !item.trim()) || item.length > 200 ||
            [...item].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return invalid(field);
        return item.trim();
    };
    const integer = (field: string, min: number, max: number) => {
        const item = value[field];
        if (typeof item !== "number" || !Number.isInteger(item) || item < min || item > max) return invalid(field);
        return item;
    };
    const preset = OUTCOME_PRESETS.find(item => item === value.preset);
    if (!preset) return invalid("preset");
    const { unitMapping, method } = value;
    if (unitMapping !== "not-mapped" && unitMapping !== "aggregate" && unitMapping !== "approved-person") return invalid("unit mapping");
    if (method !== "observed" && method !== "comparison") return invalid("method");
    if (!Array.isArray(value.agentIds) || value.agentIds.length > 100 || value.agentIds.some(id => typeof id !== "string" || !identifier.test(id))) return invalid("agent IDs");
    const agentIds: string[] = [];
    for (const id of value.agentIds) {
        if (typeof id !== "string") return invalid("agent ID");
        agentIds.push(id.trim());
    }
    if (new Set(agentIds).size !== agentIds.length) return invalid("duplicate agent IDs");
    const kpiId = text("kpiId", true);
    if (kpiId && !identifier.test(kpiId)) return invalid("KPI ID");
    let rolloutDate: string | undefined;
    if (value.rolloutDate !== undefined && value.rolloutDate !== "") {
        rolloutDate = text("rolloutDate");
        const date = new Date(`${rolloutDate}T00:00:00Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(rolloutDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== rolloutDate) return invalid("rollout date");
    }
    let model: BusinessOutcomesConfig["model"];
    if (value.model !== undefined) {
        if (!record(value.model) || typeof value.model.workspaceId !== "string" || typeof value.model.itemId !== "string" ||
            !guid.test(value.model.workspaceId) || !guid.test(value.model.itemId)) return invalid("model");
        model = { workspaceId: value.model.workspaceId, itemId: value.model.itemId };
    }
    return {
        version: 1, enabled: true, preset, processName: text("processName"), sourceSystem: text("sourceSystem"),
        ownerRole: text("ownerRole"), kpiId, agentIds, unitMapping, method,
        rolloutDate, baselineMonths: integer("baselineMonths", 1, 36), followupMonths: integer("followupMonths", 1, 36),
        minGroupSize: integer("minGroupSize", 5, 1000), ...(model ? { model } : {}),
    };
}

export function outcomesConnected(config: BusinessOutcomesConfig, models: ModelReferences): boolean {
    return config.enabled && !!config.model && isConnectionConfigured(models, "bo") &&
        models.bo?.workspaceId?.toLowerCase() === config.model.workspaceId.toLowerCase() &&
        models.bo?.itemId?.toLowerCase() === config.model.itemId.toLowerCase();
}

export function comparisonPlanned(config: BusinessOutcomesConfig): boolean {
    return config.method === "comparison" && config.unitMapping !== "not-mapped" && !!config.rolloutDate;
}

export function studyWindowMatches(config: BusinessOutcomesConfig, row: Readonly<Record<string, unknown>>): boolean {
    return config.rolloutDate === String(row["[Go Live]"] ?? "").slice(0, 10) &&
        config.baselineMonths === row["[Baseline Months]"] && config.followupMonths === row["[Followup Months]"];
}
