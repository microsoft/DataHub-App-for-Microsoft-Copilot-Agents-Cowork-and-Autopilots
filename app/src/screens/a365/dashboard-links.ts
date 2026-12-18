// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { FilterState } from "@/lib/filters";
import { filterParams } from "@/lib/route";

/** Marks a hash parameter as an extra org filter: `of.FunctionType=Sales`. */
const ORG_FILTER = "of.";

/** A dashboard hash. The term picks a glossary entry or section, and only follows a stage. */
export function dashboardLink(page: string, filters: FilterState, stage = "", term = "") {
    const params = filterParams(filters);
    for (const [column, values] of Object.entries(filters.orgFilters ?? {})) {
        if (column === filters.orgAttribute) continue;
        for (const value of values) params.append(`${ORG_FILTER}${column}`, value);
    }
    const query = params.toString();
    return `#/dashboard/${page}${stage ? `/${stage}` : ""}${stage && term ? `/${term}` : ""}${query ? `?${query}` : ""}`;
}

/** The extra org filters a dashboard hash carries, by column; `undefined` when there are none. */
export function parseOrgFilters(hash: string): Record<string, string[]> | undefined {
    const queryAt = hash.indexOf("?");
    if (queryAt === -1) return undefined;
    const columns = new Map<string, string[]>();
    for (const [key, value] of new URLSearchParams(hash.slice(queryAt + 1))) {
        const column = key.startsWith(ORG_FILTER) ? key.slice(ORG_FILTER.length) : "";
        if (!column || !value) continue;
        columns.set(column, [...(columns.get(column) ?? []), value]);
    }
    return columns.size > 0 ? Object.fromEntries(columns) : undefined;
}

/** The URL- and id-safe form of a glossary term. */
export function termId(term: string) {
    return term.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function glossaryLink(term: string, filters: FilterState) {
    return dashboardLink("appendix", filters, "glossary", termId(term));
}

/** The glossary section for a dashboard page. */
export function glossarySectionLink(page: string, filters: FilterState) {
    return dashboardLink("appendix", filters, "glossary", `page-${page}`);
}
