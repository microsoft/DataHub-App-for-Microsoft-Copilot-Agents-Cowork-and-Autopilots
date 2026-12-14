//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { connection, FORMAT_HOURS, FORMAT_RATE, FORMAT_WHOLE } from "../shared";
import query from "./adoption-trend.dax?raw";
import coworkQuery from "./adoption-trend-cowork.dax?raw";
import populationQuery from "./adoption-trend-cowork-population.dax?raw";
import windowQuery from "./adoption-trend-window.dax?raw";
import spec from "./adoption-trend.json";

/** The week every trend row is for, by its cleaned name. */
export const TREND_WEEK = "Chat + Agent Interactions (Audit Logs)WeekStart";

/** Cowork's population by week, merged onto its trend by {@link adoptionTrendPopulation}'s rows. */
export const POLICY_MEMBERS = "Policy members";

/** A Monday: the audit log's weeks run Monday to Sunday. */
export const AUDIT_WEEK_ANCHOR = "2023-01-02";

/** The products the trend compares, one line each, in legend order. */
export const PRODUCT_SERIES = ["Copilot Chat", "Agents", "Cowork", "Code", "Autopilot"];

const weekColumn: ColumnMetadataMap = {
    "Chat + Agent Interactions (Audit Logs)[WeekStart]": {
        name: TREND_WEEK,
        displayName: "Week starting",
        format: "dd mmm yyyy",
    },
};

const columnMetadata: ColumnMetadataMap = {
    ...weekColumn,
    ...Object.fromEntries(
        PRODUCT_SERIES.map((name) => [`[${name}]`, { name, displayName: name, format: FORMAT_RATE }]),
    ),
    "[All Sessions]": { name: "All Sessions", displayName: "Sessions", format: FORMAT_WHOLE },
    "[Hours]": { name: "Hours", displayName: "Expert-equivalent hours", format: FORMAT_HOURS },
};

const coworkColumnMetadata: ColumnMetadataMap = {
    ...weekColumn,
    "[Used Cowork]": { name: "Used Cowork", displayName: "Used Cowork", format: FORMAT_WHOLE },
    "[Cowork]": { name: "Cowork", displayName: "Sessions per user", format: FORMAT_RATE },
    "[All Sessions]": { name: "All Sessions", displayName: "Sessions", format: FORMAT_WHOLE },
    "[Hours]": { name: "Hours", displayName: "Expert-equivalent hours", format: FORMAT_HOURS },
};

const populationColumnMetadata: ColumnMetadataMap = {
    ...weekColumn,
    "[Policy members]": { name: POLICY_MEMBERS, displayName: "Policy members", format: FORMAT_WHOLE },
};

const windowColumnMetadata: ColumnMetadataMap = {
    "[First Date]": { name: "First Date", displayName: "First day with activity" },
    "[Loaded To]": { name: "Loaded To", displayName: "Last day loaded" },
};

/** Series the weekly trend can plot. `users` is Cowork's alone. */
export type AdoptionTrendMeasure = "users" | "sessionsPerUser" | "sessions" | "hours";

interface Series {
    fields: string[];
    axisTitle: string;
    format: string;
}

const seriesByMeasure: Record<Exclude<AdoptionTrendMeasure, "users">, Series> = {
    sessionsPerUser: {
        fields: PRODUCT_SERIES,
        axisTitle: "Sessions per user",
        format: ".2f",
    },
    sessions: { fields: ["All Sessions"], axisTitle: "Sessions", format: ",.0f" },
    hours: { fields: ["Hours"], axisTitle: "Expert-equivalent hours", format: ",.1f" },
};

function coworkSeries(measure: AdoptionTrendMeasure, population: boolean): Series {
    if (measure === "users") {
        return {
            fields: population ? ["Used Cowork", POLICY_MEMBERS] : ["Used Cowork"],
            axisTitle: "People",
            format: ",.0f",
        };
    }
    if (measure === "sessionsPerUser") return { fields: ["Cowork"], axisTitle: "Sessions per user", format: ".2f" };
    return seriesByMeasure[measure];
}

interface AdoptionTrendParams {
    /**
     * Which series to plot. `sessionsPerUser` compares the products, or
     * under Cowork is Cowork's own; `users` is the people using Cowork; the
     * others show a single total line. Defaults to `sessionsPerUser`.
     */
    measure?: AdoptionTrendMeasure;
    /** Cowork's own figures, for Activity = Cowork. */
    cowork?: boolean;
    /** Whether the Cowork population rows are merged in, so `users` draws them too. */
    population?: boolean;
}

/**
 * Weekly adoption trend. All series come from one query, so switching between
 * them is a spec change rather than another round trip.
 */
export function adoptionTrend(params?: AdoptionTrendParams) {
    const measure = params?.measure ?? "sessionsPerUser";
    const cowork = params?.cowork === true;
    const { fields, axisTitle, format } = cowork
        ? coworkSeries(measure, params?.population === true)
        : seriesByMeasure[measure === "users" ? "sessionsPerUser" : measure];
    const vegaLiteSpec = structuredClone(spec) as unknown as MutableSpec;

    const fold = vegaLiteSpec.transform.find((step): step is FoldStep => "fold" in step);
    if (!fold) throw new Error("adoption-trend.json must fold the series into one column.");
    fold.fold = fields;
    vegaLiteSpec.encoding.y.title = axisTitle;

    const tooltip = vegaLiteSpec.layer[1].encoding.tooltip;
    const valueTooltip = tooltip[tooltip.length - 1];
    valueTooltip.title = axisTitle;
    valueTooltip.format = format;

    // A single series has nothing to distinguish by colour, so drop the legend
    // and let the mark fall back to the theme's primary data colour.
    if (fields.length === 1) {
        delete vegaLiteSpec.encoding.color;
        tooltip.splice(1, 1);
    } else {
        vegaLiteSpec.encoding.color!.sort = fields;
        if (measure === "users") tooltip[1].title = "Who";
    }

    return {
        connection,
        query: cowork ? coworkQuery : query,
        columnMetadata: cowork ? coworkColumnMetadata : columnMetadata,
        vegaLiteSpec: vegaLiteSpec as unknown as VisualizationSpec,
    };
}

/**
 * Cowork's population each week: everyone in a Cowork policy at any point in
 * it. Weeks before the first snapshot have no row.
 */
export function adoptionTrendPopulation() {
    return { connection, query: populationQuery, columnMetadata: populationColumnMetadata };
}

/**
 * The first day with activity inside the filters, and the last day loaded
 * past them all. Each load reads up to the minute it starts, so its last day
 * is never complete.
 */
export function adoptionTrendWindow() {
    return { connection, query: windowQuery, columnMetadata: windowColumnMetadata };
}

/** Narrow view of the spec covering only the parts this factory rewrites. */
interface FoldStep {
    fold: string[];
    as: string[];
}

interface MutableSpec {
    transform: (FoldStep | { calculate: string; as: string })[];
    encoding: {
        y: { title: string };
        color?: { sort: string[] };
    };
    layer: [
        unknown,
        { encoding: { tooltip: { field: string; title: string; format?: string }[] } },
    ];
}
