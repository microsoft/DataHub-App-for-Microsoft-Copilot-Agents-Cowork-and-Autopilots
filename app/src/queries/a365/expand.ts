// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { TableSource } from "@/hooks/use-table-query";
import { A365_DASHBOARD, notApplied, withRules } from "@/lib/filter-profiles";
import type { ColumnMetadataMap } from "@/lib/to-data-table";
import { a365Connection as connection, FORMAT_PERCENT, FORMAT_RATE, FORMAT_WHOLE } from "../shared";
import coworkByOrg from "./expand-cowork-by-org.dax?raw";
import coworkCandidates from "./expand-cowork-candidates.dax?raw";
import coworkSummary from "./expand-cowork-summary.dax?raw";
import licenceByOrg from "./expand-licence-by-org.dax?raw";
import licenceCandidates from "./expand-licence-candidates.dax?raw";
import licenceSummary from "./expand-licence-summary.dax?raw";

const column = (name: string, displayName: string, format?: string) => ({ name, displayName, ...(format ? { format } : {}) });
const ORG_COLUMN = "'a365_person_map'[Organization]";
/** Group a query by another org column. The output column keeps the name "Organization". */
const regroup = (query: string, attribute: string) =>
    attribute === "Organization" ? query : query.replaceAll(ORG_COLUMN, `'a365_person_map'[${attribute}]`);

/** Licence readiness reads people without a Copilot licence, so the licence filter would empty it. */
const licenceFilters = withRules(A365_DASHBOARD, {
    licence: notApplied("licence readiness looks at people the Copilot export doesn't show as Copilot-enabled."),
});

const licenceSummaryColumns: ColumnMetadataMap = {
    "[Active Unlicensed Users]": column("Active Unlicensed Users", "Active unlicensed people", FORMAT_WHOLE),
    "[Unlicensed Share]": column("Unlicensed Share", "Share of active people", FORMAT_PERCENT),
    "[Activity Per User Per Week]": column("Activity Per User Per Week", "Activity per person a week", FORMAT_RATE),
    "[Active Days Per Week]": column("Active Days Per Week", "Active days a week", FORMAT_RATE),
};

/** Headline figures for people using agents, Cowork or Chat without a Copilot licence. */
export function expandLicenceSummary() {
    return { connection, filters: licenceFilters, query: licenceSummary, columnMetadata: licenceSummaryColumns };
}

const licenceByOrgColumns = (label: string): ColumnMetadataMap => ({
    "[Organization]": column("Organization", label),
    "[Priority Score]": column("Priority Score", "Priority score", FORMAT_WHOLE),
    "[Active Unlicensed Users]": column("Active Unlicensed Users", "Active unlicensed people", FORMAT_WHOLE),
    "[Team People]": column("Team People", "People in the team", FORMAT_WHOLE),
    "[Activity Per User Per Week]": column("Activity Per User Per Week", "Activity per person a week", FORMAT_RATE),
    "[Active Days Per Week]": column("Active Days Per Week", "Active days a week", FORMAT_RATE),
});

/** Unlicensed demand by org group, scored for where to license next. */
export function expandLicenceByOrg(attribute = "Organization", label = "Organisation"): TableSource {
    return { connection, filters: licenceFilters, query: regroup(licenceByOrg, attribute), columnMetadata: licenceByOrgColumns(label) };
}

const licenceCandidateColumns = (label: string): ColumnMetadataMap => ({
    "[Rank]": column("Rank", "Rank", FORMAT_WHOLE),
    "[User]": column("User", "Person"),
    "[Organization]": column("Organization", label),
    "[Priority Score]": column("Priority Score", "Priority score", FORMAT_WHOLE),
    "[Activity Per Week]": column("Activity Per Week", "Activity a week", FORMAT_RATE),
    "[Active Days Per Week]": column("Active Days Per Week", "Active days a week", FORMAT_RATE),
    "[Total]": column("Total", "Total", FORMAT_WHOLE),
});

/** Who to license next: the top 1,000 unlicensed people by priority score, with the full count in `Total`. */
export function expandLicenceCandidates(attribute = "Organization", label = "Organisation"): TableSource {
    return {
        connection, filters: licenceFilters, query: regroup(licenceCandidates, attribute), columnMetadata: licenceCandidateColumns(label),
    };
}

const coworkSummaryColumns: ColumnMetadataMap = {
    "[Eligible Users]": column("Eligible Users", "People yet to try Cowork", FORMAT_WHOLE),
    "[Apps Per Week]": column("Apps Per Week", "Apps a week", FORMAT_RATE),
    "[Actions Per Active Day]": column("Actions Per Active Day", "Actions per active day", FORMAT_RATE),
    "[Agent User Share]": column("Agent User Share", "Already using agents", FORMAT_PERCENT),
};

/** Headline figures for Copilot users with no Cowork activity. */
export function expandCoworkSummary() {
    return { connection, filters: A365_DASHBOARD, query: coworkSummary, columnMetadata: coworkSummaryColumns };
}

const coworkByOrgColumns = (label: string): ColumnMetadataMap => ({
    "[Organization]": column("Organization", label),
    "[Readiness Score]": column("Readiness Score", "Readiness score", FORMAT_WHOLE),
    "[Eligible Users]": column("Eligible Users", "People yet to try Cowork", FORMAT_WHOLE),
    "[Team People]": column("Team People", "People in the team", FORMAT_WHOLE),
    "[Apps Per Week]": column("Apps Per Week", "Apps a week", FORMAT_RATE),
    "[Actions Per Active Day]": column("Actions Per Active Day", "Actions per active day", FORMAT_RATE),
    "[Agent User Share]": column("Agent User Share", "Already using agents", FORMAT_PERCENT),
});

/** Cowork readiness by org group: how broad and deep its Copilot users' use is. */
export function expandCoworkByOrg(attribute = "Organization", label = "Organisation"): TableSource {
    return { connection, filters: A365_DASHBOARD, query: regroup(coworkByOrg, attribute), columnMetadata: coworkByOrgColumns(label) };
}

const coworkCandidateColumns = (label: string): ColumnMetadataMap => ({
    "[Rank]": column("Rank", "Rank", FORMAT_WHOLE),
    "[User]": column("User", "Person"),
    "[Organization]": column("Organization", label),
    "[Readiness Score]": column("Readiness Score", "Readiness score", FORMAT_WHOLE),
    "[Apps Per Week]": column("Apps Per Week", "Apps a week", FORMAT_RATE),
    "[Actions Per Active Day]": column("Actions Per Active Day", "Actions per active day", FORMAT_RATE),
    "[Uses Agents]": column("Uses Agents", "Uses agents"),
    "[Total]": column("Total", "Total", FORMAT_WHOLE),
});

/** Who to offer Cowork next: the top 1,000 Copilot users yet to try Cowork, with the full count in `Total`. */
export function expandCoworkCandidates(attribute = "Organization", label = "Organisation"): TableSource {
    return {
        connection, filters: A365_DASHBOARD, query: regroup(coworkCandidates, attribute), columnMetadata: coworkCandidateColumns(label),
    };
}
