// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { FilterState } from "@/lib/filters";
import { filterParams } from "@/lib/route";

/** A dashboard hash. The term picks a glossary entry or section, and only follows a stage. */
export function dashboardLink(page: string, filters: FilterState, stage = "", term = "") {
    const query = filterParams(filters).toString();
    return `#/dashboard/${page}${stage ? `/${stage}` : ""}${stage && term ? `/${term}` : ""}${query ? `?${query}` : ""}`;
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
