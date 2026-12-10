//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { Product } from "@/lib/filters";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_WHOLE } from "../shared";
import coworkQuery from "./activation-by-org-cowork.dax?raw";
import query from "./activation-by-org.dax?raw";
import spec from "./activation-by-org.json";

const ORGANIZATION_COLUMN = "Chat + Agent Org DataOrganization";

const columnMetadata: ColumnMetadataMap = {
    "Chat + Agent Org Data[Organization]": {
        name: ORGANIZATION_COLUMN,
        displayName: "Organization",
    },
    "[All Active]": { name: "All Active", displayName: "Active users", format: FORMAT_WHOLE },
    "[All Inactive]": { name: "All Inactive", displayName: "Inactive users", format: FORMAT_WHOLE },
    "[Agent Active]": { name: "Agent Active", displayName: "Users with agent activity", format: FORMAT_WHOLE },
    "[Agent NotUsing]": { name: "Agent NotUsing", displayName: "Not using agents", format: FORMAT_WHOLE },
    "[Cowork Active]": { name: "Cowork Active", displayName: "Users with Cowork activity", format: FORMAT_WHOLE },
    "[Cowork NotUsing]": { name: "Cowork NotUsing", displayName: "Not using Cowork", format: FORMAT_WHOLE },
    "[Chat Active]": { name: "Chat Active", displayName: "Users with Copilot Chat activity", format: FORMAT_WHOLE },
    "[Chat NotUsing]": { name: "Chat NotUsing", displayName: "Active users not using Copilot Chat", format: FORMAT_WHOLE },
    "[Code Active]": { name: "Code Active", displayName: "Users with Code activity", format: FORMAT_WHOLE },
    "[Code NotUsing]": { name: "Code NotUsing", displayName: "Active users not using Code", format: FORMAT_WHOLE },
    "[Autopilot Active]": { name: "Autopilot Active", displayName: "Users with Autopilot activity", format: FORMAT_WHOLE },
    "[Autopilot NotUsing]": { name: "Autopilot NotUsing", displayName: "Active users not using Autopilot", format: FORMAT_WHOLE },
};

/** The activation cohorts the app breaks organizations down by: everyone, or one product. */
export type ActivationCohort = "all" | Product;

/** Every count column; each adds up across organizations. */
export const ACTIVATION_COUNT_COLUMNS = [
    "All Active",
    "All Inactive",
    "Chat Active",
    "Chat NotUsing",
    "Agent Active",
    "Agent NotUsing",
    "Cowork Active",
    "Cowork NotUsing",
    "Code Active",
    "Code NotUsing",
    "Autopilot Active",
    "Autopilot NotUsing",
] as const;

const fieldsByCohort: Record<ActivationCohort, { active: string; inactive: string }> = {
    all: { active: "All Active", inactive: "All Inactive" },
    copilot: { active: "Chat Active", inactive: "Chat NotUsing" },
    agents: { active: "Agent Active", inactive: "Agent NotUsing" },
    cowork: { active: "Cowork Active", inactive: "Cowork NotUsing" },
    code: { active: "Code Active", inactive: "Code NotUsing" },
    autopilot: { active: "Autopilot Active", inactive: "Autopilot NotUsing" },
};

const coworkColumnMetadata: ColumnMetadataMap = {
    "Chat + Agent Org Data[Organization]": {
        name: ORGANIZATION_COLUMN,
        displayName: "Organization",
    },
    "[Cowork Active]": { name: "Cowork Active", displayName: "Active Cowork policy members", format: FORMAT_WHOLE },
    "[Cowork Inactive]": { name: "Cowork Inactive", displayName: "Inactive Cowork policy members", format: FORMAT_WHOLE },
};

/** The Cowork population query's count columns; each adds up across organizations. */
export const COWORK_POPULATION_COUNT_COLUMNS = ["Cowork Active", "Cowork Inactive"] as const;

interface ActivationByOrgParams {
    /** Which cohort's active/inactive pair to plot. Defaults to `all`. */
    cohort?: ActivationCohort;
    /**
     * With the `cowork` cohort, split the Cowork population instead: policy
     * members with Cowork activity against those without. Needs the model's
     * 'Cowork Policy Members' table.
     */
    population?: boolean;
}

/**
 * Active versus inactive users per organization, drawn as a diverging bar so
 * the two halves share a baseline. One query serves every cohort; the
 * cohort parameter only selects which columns the spec binds to. Every
 * organization comes back, so the screen can rank the cohort's own active
 * users and fold the rest into Other; the spec draws rows in the order given.
 * `counts` are the columns Other adds up.
 */
export function activationByOrg(params?: ActivationByOrgParams) {
    const cohort = params?.cohort ?? "all";
    const population = cohort === "cowork" && params?.population === true;
    const { active, inactive } = population
        ? { active: "Cowork Active", inactive: "Cowork Inactive" }
        : fieldsByCohort[cohort];

    const vegaLiteSpec = JSON.parse(
        JSON.stringify(spec)
            .replaceAll("__ACTIVE__", active)
            .replaceAll("__INACTIVE__", inactive)
            .replaceAll("__ORG__", ORGANIZATION_COLUMN),
    ) as VisualizationSpec;

    return {
        connection,
        query: population ? coworkQuery : query,
        columnMetadata: population ? coworkColumnMetadata : columnMetadata,
        vegaLiteSpec,
        organization: ORGANIZATION_COLUMN,
        active,
        counts: population ? COWORK_POPULATION_COUNT_COLUMNS : ACTIVATION_COUNT_COLUMNS,
    };
}
