//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { VisualizationSpec } from "@microsoft/fabric-visuals";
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
    "[Licensed Active]": { name: "Licensed Active", displayName: "Active licensed users", format: FORMAT_WHOLE },
    "[Licensed Inactive]": { name: "Licensed Inactive", displayName: "Inactive licensed users", format: FORMAT_WHOLE },
    "[Unlicensed Active]": { name: "Unlicensed Active", displayName: "Active unlicensed users", format: FORMAT_WHOLE },
    "[Unlicensed Inactive]": { name: "Unlicensed Inactive", displayName: "Inactive unlicensed users", format: FORMAT_WHOLE },
    "[All Active]": { name: "All Active", displayName: "Active users", format: FORMAT_WHOLE },
    "[All Inactive]": { name: "All Inactive", displayName: "Inactive users", format: FORMAT_WHOLE },
    "[Agent Active]": { name: "Agent Active", displayName: "Users with agent activity", format: FORMAT_WHOLE },
    "[Agent NotUsing]": { name: "Agent NotUsing", displayName: "Not using agents", format: FORMAT_WHOLE },
    "[Cowork Active]": { name: "Cowork Active", displayName: "Users with Cowork activity", format: FORMAT_WHOLE },
    "[Cowork NotUsing]": { name: "Cowork NotUsing", displayName: "Not using Cowork", format: FORMAT_WHOLE },
};

/** The five activation cohorts the app breaks organizations down by. */
export type ActivationCohort = "licensed" | "unlicensed" | "all" | "agents" | "cowork";

/** Every count column; each adds up across organizations. */
export const ACTIVATION_COUNT_COLUMNS = [
    "Licensed Active",
    "Licensed Inactive",
    "Unlicensed Active",
    "Unlicensed Inactive",
    "All Active",
    "All Inactive",
    "Agent Active",
    "Agent NotUsing",
    "Cowork Active",
    "Cowork NotUsing",
] as const;

const fieldsByCohort: Record<ActivationCohort, { active: string; inactive: string }> = {
    licensed: { active: "Licensed Active", inactive: "Licensed Inactive" },
    unlicensed: { active: "Unlicensed Active", inactive: "Unlicensed Inactive" },
    all: { active: "All Active", inactive: "All Inactive" },
    agents: { active: "Agent Active", inactive: "Agent NotUsing" },
    cowork: { active: "Cowork Active", inactive: "Cowork NotUsing" },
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
 * the two halves share a baseline. One query serves all five cohorts; the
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
