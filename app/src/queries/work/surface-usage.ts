//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_WHOLE } from "../shared";
import query from "./surface-usage.dax?raw";
import spec from "./surface-usage.json";
import { cohortTaskField, workCohorts, type WorkCohort } from "./cohorts";

const columnMetadata: ColumnMetadataMap = {
    "[Lens]": { name: "Lens", displayName: "Lens" },
    "[Category]": { name: "Category", displayName: "Category" },
    ...Object.fromEntries(
        workCohorts.map(({ id, label }) => [
            `[${cohortTaskField(id)}]`,
            { name: cohortTaskField(id), displayName: id === "all" ? "Tasks" : `${label} tasks`, format: FORMAT_WHOLE },
        ]),
    ),
};

/** The two lenses the query stacks into one result, keyed by `Lens`. */
export type UsageLens = "surface" | "model";

const lenses: Record<UsageLens, { lens: string; title: string }> = {
    surface: { lens: "Surface", title: "App" },
    model: { lens: "Model", title: "Model" },
};

interface SurfaceUsageParams {
    /** Which lens to plot — the app surface or the answering model. */
    lens: UsageLens;
    /** Which cohort's task count to bind to the value axis. Defaults to `all`. */
    cohort?: WorkCohort;
}

/**
 * Task volume by app surface or by answering model.
 *
 * Both lenses and every cohort arrive in one result, so binding a different lens or cohort never
 * refetches; it only rebinds the spec.
 */
export function surfaceUsage(params: SurfaceUsageParams) {
    const { lens, title } = lenses[params.lens];

    const vegaLiteSpec = JSON.parse(
        JSON.stringify(spec)
            .replaceAll("__LENS__", lens)
            .replaceAll("__VALUE__", cohortTaskField(params.cohort ?? "all"))
            .replaceAll("__TITLE__", title),
    ) as VisualizationSpec;

    return { connection, query, columnMetadata, vegaLiteSpec };
}
