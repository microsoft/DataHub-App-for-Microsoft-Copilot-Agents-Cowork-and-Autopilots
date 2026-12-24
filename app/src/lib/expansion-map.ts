//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { formatKpi } from "@/lib/format-kpi";

/** Where a team sits on the expansion map, readiest and largest first. */
export const EXPANSION_TIERS = ["Expand next", "Quick wins", "Build habits first", "Later"] as const;
export type ExpansionTier = (typeof EXPANSION_TIERS)[number];

/** What each tier means, in the order of {@link EXPANSION_TIERS}. */
export const EXPANSION_TIER_MEANINGS: Readonly<Record<ExpansionTier, string>> = {
    "Expand next": "Ready, with the most people to reach",
    "Quick wins": "Ready, in smaller teams",
    "Build habits first": "Many people, still building the habit",
    Later: "Fewer people, less ready",
};

/** Each tier's `--vl-*` hue, in the order of {@link EXPANSION_TIERS}. */
export const EXPANSION_TIER_VARS = ["--vl-plum", "--vl-teal", "--vl-amber", "--vl-slate"] as const;

/** The light theme's tier hues, for when the palette can't be read. */
export const EXPANSION_TIER_FALLBACKS = ["#7f215d", "#09b39d", "#f1963a", "#8793a3"] as const;

/** The columns the plan adds to each kept row, for the chart to read. */
export const TIER_COLUMN = "Tier";
/** The columns {@link bubbleLabelLayers} reads: where a name sits, and whether it's drawn. */
export const LABEL_DX = "Label Dx";
export const LABEL_ALIGN = "Label Align";
export const LABELLED = "Labelled";

/** At most this many bubbles carry a name; the rest have a tooltip. */
const MAX_LABELS = 8;
/** Bubble areas, in square pixels, for no people and the largest team. */
const SIZE_RANGE = [80, 900] as const;
/** A score axis narrower than this reads small differences as big ones. */
const MIN_SCORE_SPAN = 10;
/** Past this share of the score axis, a bubble's name goes on its left so it stays in the plot. */
const LABEL_FLIP_AT = 0.6;
/** A typical desktop plot, in pixels, for placing names before the chart is measured. */
const NOMINAL_PLOT = { width: 640, height: 250 } as const;
/** The name's font: rough width per character, and line height, in pixels. */
const LABEL_CHAR_WIDTH = 6.2;
const LABEL_HEIGHT = 14;
/** The widest a name is drawn, in pixels; longer ones are cut short. */
const LABEL_LIMIT = 140;
/** A tier's name: rough width per character, line height and inset from the plot's edges and middle line, in pixels. */
const TAG_CHAR_WIDTH = 5.2;
const TAG_HEIGHT = 12;
const TAG_INSET = 6;
/** Each tier's quarter of the plot: right when ready, top when large. */
const QUARTERS: readonly { tier: ExpansionTier; right: boolean; top: boolean }[] = [
    { tier: "Expand next", right: true, top: true },
    { tier: "Build habits first", right: false, top: true },
    { tier: "Quick wins", right: true, top: false },
    { tier: "Later", right: false, top: false },
];

export interface ExpansionFields {
    /** The column that names each team. */
    label: string;
    /** The 0–100 readiness or priority score. */
    score: string;
    /** How many people the team could reach. */
    people: string;
    /** What sizes each bubble, such as the team's headcount. Defaults to its people. */
    size?: string;
}

export interface ExpansionTeam {
    label: string;
    score: number;
    people: number;
    tier: ExpansionTier;
}

/** A tier's name, drawn in the outer corner of its quarter or, when a bubble covers that, beside the middle line. */
export interface ExpansionTag {
    tier: ExpansionTier;
    byLine: boolean;
}

export interface ExpansionPlan {
    /** Kept teams, by tier, then most people first, then name. */
    teams: ExpansionTeam[];
    /** The middle team's score: at or above it is ready. */
    scoreMid: number;
    /** The middle team's people: at or above it is large. */
    peopleMid: number;
    /** Highest score less lowest. */
    spread: number;
    /** The score axis: padded, at least {@link MIN_SCORE_SPAN} points, inside 0–100. */
    scoreDomain: [number, number];
    /** The most people in any team. */
    peopleMax: number;
    /** The column that sizes the bubbles: the size field when the table has it, else people. */
    sized: string;
    /** The largest bubble's value. */
    sizeMax: number;
    /** The tiers named in their quarter. A tier whose name a bubble would cover in both spots, or that won't fit its quarter, goes unnamed. */
    tags: ExpansionTag[];
    /** The kept rows, with the tier and label placement the chart reads. */
    table: DataTable;
}

function finite(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The middle value, averaging the two middle ones when the count is even. */
export function middle(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const half = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

function tierOf(score: number, people: number, scoreMid: number, peopleMid: number): ExpansionTier {
    const ready = score >= scoreMid;
    const large = people >= peopleMid;
    return ready ? (large ? "Expand next" : "Quick wins") : large ? "Build habits first" : "Later";
}

/** The score axis around the scores shown, never tighter than {@link MIN_SCORE_SPAN} points. */
export function scoreDomain(scores: readonly number[]): [number, number] {
    const low = Math.min(...scores);
    const high = Math.max(...scores);
    const pad = Math.max(1, (high - low) * 0.1);
    let from = low - pad;
    let to = high + pad;
    if (to - from < MIN_SCORE_SPAN) {
        const centre = (low + high) / 2;
        from = centre - MIN_SCORE_SPAN / 2;
        to = centre + MIN_SCORE_SPAN / 2;
    }
    if (from < 0) [from, to] = [0, to - from];
    if (to > 100) [from, to] = [Math.max(0, from - (to - 100)), 100];
    return [from, to];
}

/** A bubble's area for its value, matching a linear size scale from zero. */
export function bubbleArea(value: number, max: number, range: readonly [number, number] = SIZE_RANGE): number {
    return range[0] + ((range[1] - range[0]) * Math.max(0, value)) / (max || 1);
}

/**
 * Places each team on the map: ready when its score is at or above the middle
 * team's, large when its people are. Rows without a score, or with nobody to
 * reach, are left out. Returns no teams when the table lacks a column. A size
 * column the table lacks falls back to people. Pass the drawn plot's size so
 * names are placed for the screen they're on.
 */
export function planExpansion(table: DataTable, fields: ExpansionFields, labelOptions: BubbleLabelOptions = {}): ExpansionPlan {
    const at = (name: string) => table.columns.findIndex((column) => column.name === name);
    const labelAt = at(fields.label);
    const scoreAt = at(fields.score);
    const peopleAt = at(fields.people);
    const none: ExpansionPlan = {
        teams: [],
        scoreMid: 0,
        peopleMid: 0,
        spread: 0,
        scoreDomain: [0, 100],
        peopleMax: 0,
        sized: fields.people,
        sizeMax: 0,
        tags: QUARTERS.map(({ tier }) => ({ tier, byLine: false })),
        table: { ...table, rows: [] },
    };
    if (table.rows.length === 0) return none;
    if (labelAt < 0 || scoreAt < 0 || peopleAt < 0) {
        const missing = [fields.label, fields.score, fields.people].find((name) => at(name) < 0);
        console.warn(`[expansion-map] Column "${missing}" was not found, so no teams are placed.`);
        return none;
    }
    const sizeAt = fields.size === undefined ? peopleAt : at(fields.size);
    if (sizeAt < 0) console.warn(`[expansion-map] Column "${fields.size}" was not found, so bubbles are sized by people.`);
    const sized = sizeAt < 0 ? fields.people : (fields.size ?? fields.people);

    const kept = table.rows.flatMap((row) => {
        const score = finite(row[scoreAt]);
        const people = finite(row[peopleAt]);
        const size = sizeAt < 0 ? people : finite(row[sizeAt]);
        return score === undefined || people === undefined || people <= 0
            ? []
            : [{ row, label: String(row[labelAt] ?? ""), score, people, size: size ?? 0 }];
    });
    if (kept.length === 0) return none;

    const scores = kept.map((entry) => entry.score);
    const scoreMid = middle(scores);
    const peopleMid = middle(kept.map((entry) => entry.people));
    const peopleMax = Math.max(...kept.map((entry) => entry.people));
    const sizeMax = Math.max(...kept.map((entry) => entry.size));
    const domain = scoreDomain(scores);
    const tiers = kept.map((entry) => tierOf(entry.score, entry.people, scoreMid, peopleMid));
    const spots = kept.map((entry, index) => ({
        label: entry.label,
        x: (entry.score - domain[0]) / (domain[1] - domain[0]),
        y: entry.people / (peopleMax * 1.15),
        area: bubbleArea(entry.size, sizeMax),
        priority: entry.people,
        eligible: tiers[index] !== "Later",
    }));
    const plot = labelOptions.plot ?? NOMINAL_PLOT;
    const bubbles = spots.map((spot) => inPixels(spot, plot));
    const mid = {
        x: ((scoreMid - domain[0]) / (domain[1] - domain[0])) * plot.width,
        y: (1 - peopleMid / (peopleMax * 1.15)) * plot.height,
    };
    const tags = QUARTERS.flatMap((quarter) => {
        const bounds = quarterBox(quarter, plot, mid);
        const spot = [false, true]
            .map((byLine) => ({ tier: quarter.tier, byLine, box: tagBox(quarter, byLine, plot, mid) }))
            .find(({ box }) => contains(bounds, box) && !bubbles.some((bubble) => touches(bubble, box)));
        return spot ? [spot] : [];
    });
    // Ready or large teams are named, most people first, clear of every bubble and tier name.
    const labels = placeBubbleLabels(spots, { ...labelOptions, clear: tags.map(({ box }) => box) });

    const placed = kept.map((entry, index) => {
        const tier = tiers[index];
        const { dx, align, named } = labels[index];
        const row = [...entry.row, tier, dx, align, named];
        return { ...entry, tier, row };
    });
    placed.sort(
        (a, b) =>
            EXPANSION_TIERS.indexOf(a.tier) - EXPANSION_TIERS.indexOf(b.tier) ||
            b.people - a.people ||
            a.label.localeCompare(b.label),
    );

    return {
        teams: placed.map(({ label, score, people, tier }) => ({ label, score, people, tier })),
        scoreMid,
        peopleMid,
        spread: Math.max(...scores) - Math.min(...scores),
        scoreDomain: domain,
        peopleMax,
        sized,
        sizeMax,
        tags: tags.map(({ tier, byLine }) => ({ tier, byLine })),
        table: {
            ...table,
            columns: [
                ...table.columns,
                { name: TIER_COLUMN, displayName: "Where it sits" },
                { name: LABEL_DX },
                { name: LABEL_ALIGN },
                { name: LABELLED },
            ],
            rows: placed.map((entry) => entry.row),
        },
    };
}

export interface PlotBox {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

function overlaps(a: PlotBox, b: PlotBox): boolean {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

type Plot = { width: number; height: number };

/** A bubble's centre and radius in the plot, in pixels, from the top left. */
function inPixels(spot: BubbleSpot, plot: Plot) {
    return { x: spot.x * plot.width, y: (1 - spot.y) * plot.height, radius: Math.sqrt(spot.area / Math.PI) };
}

type Quarter = (typeof QUARTERS)[number];

/** A tier's quarter of the plot, between the middle lines and the plot's edges. */
function quarterBox(quarter: Quarter, plot: Plot, mid: { x: number; y: number }): PlotBox {
    return {
        left: quarter.right ? mid.x : 0,
        right: quarter.right ? plot.width : mid.x,
        top: quarter.top ? 0 : mid.y,
        bottom: quarter.top ? mid.y : plot.height,
    };
}

/** Where a tier's name is drawn, matching {@link expansionSpec}'s tag marks: at the plot's edge, or beside the middle line. */
function tagBox(quarter: Quarter, byLine: boolean, plot: Plot, mid: { x: number; y: number }): PlotBox {
    const width = quarter.tier.length * TAG_CHAR_WIDTH;
    const left = quarter.right ? plot.width - TAG_INSET - width : TAG_INSET;
    const top = byLine
        ? quarter.top
            ? mid.y - TAG_INSET - TAG_HEIGHT
            : mid.y + TAG_INSET
        : quarter.top
          ? TAG_INSET
          : plot.height - TAG_INSET - TAG_HEIGHT;
    return { left, right: left + width, top, bottom: top + TAG_HEIGHT };
}

function contains(outer: PlotBox, inner: PlotBox): boolean {
    return inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
}

/** Whether a bubble covers any of a box. */
function touches(bubble: { x: number; y: number; radius: number }, box: PlotBox): boolean {
    const dx = bubble.x - Math.min(Math.max(bubble.x, box.left), box.right);
    const dy = bubble.y - Math.min(Math.max(bubble.y, box.top), box.bottom);
    return Math.hypot(dx, dy) < bubble.radius;
}

/** A bubble to name, placed by its share of each axis. */
export interface BubbleSpot {
    label: string;
    /** 0 at the left of the plot, 1 at the right. */
    x: number;
    /** 0 at the bottom of the plot, 1 at the top. */
    y: number;
    /** The bubble's area, in square pixels. */
    area: number;
    /** Higher is named first. */
    priority: number;
    /** False leaves the bubble unnamed, though names still keep off it. */
    eligible?: boolean;
}

export interface BubbleLabel {
    named: boolean;
    /** From the bubble's centre to the name, in pixels: negative is to its left. */
    dx: number;
    align: "left" | "right";
}

export interface BubbleLabelOptions {
    /** At most this many names. */
    max?: number;
    /** A typical plot, in pixels, for judging collisions before the chart is sized. */
    plot?: Plot;
    /** Other text in the plot, in pixels from its top left, that names keep off. */
    clear?: readonly PlotBox[];
}

/**
 * Which bubbles carry a name, and on which side: highest priority first,
 * skipping a name that would land on one already placed, on another bubble or
 * on other text in the plot.
 * A name goes on its bubble's right, or its left past {@link LABEL_FLIP_AT} of
 * the x axis, and tries the other side when that one is taken or would leave
 * the plot. A bubble
 * centred inside one already named stays unnamed, since its name would be
 * ambiguous.
 */
export function placeBubbleLabels(spots: readonly BubbleSpot[], options: BubbleLabelOptions = {}): BubbleLabel[] {
    const { max = MAX_LABELS, plot = NOMINAL_PLOT, clear = [] } = options;
    const placed = spots.map((spot) => {
        const { x, y, radius } = inPixels(spot, plot);
        const width = Math.min(LABEL_LIMIT, spot.label.length * LABEL_CHAR_WIDTH);
        const box = (left: boolean): PlotBox => {
            const from = left ? x - radius - 4 - width : x + radius + 4;
            return { left: from, right: from + width, top: y - LABEL_HEIGHT / 2, bottom: y + LABEL_HEIGHT / 2 };
        };
        return { x, y, radius, flip: spot.x > LABEL_FLIP_AT, box };
    });
    const order = spots
        .map((_, index) => index)
        .filter((index) => spots[index].eligible !== false)
        .sort((a, b) => spots[b].priority - spots[a].priority || spots[a].label.localeCompare(spots[b].label));
    const named = new Map<number, boolean>();
    const boxes: PlotBox[] = [...clear];
    for (const index of order) {
        if (named.size >= max) break;
        const spot = placed[index];
        const hidden = [...named.keys()].some((at) => Math.hypot(placed[at].x - spot.x, placed[at].y - spot.y) < placed[at].radius);
        if (hidden) continue;
        const free = (left: boolean) => {
            const box = spot.box(left);
            // A name past the plot's edge would make the chart shrink its plot to fit it.
            if (box.left < 0 || box.right > plot.width) return false;
            const onBubble = placed.some((other, at) => {
                if (at === index) return false;
                // Most of a bubble, not its full square, so a name may graze its edge.
                const reach = other.radius * 0.7;
                return overlaps(box, { left: other.x - reach, right: other.x + reach, top: other.y - reach, bottom: other.y + reach });
            });
            return !onBubble && !boxes.some((other) => overlaps(box, other));
        };
        const side = [spot.flip, !spot.flip].find(free);
        if (side === undefined) continue;
        named.set(index, side);
        boxes.push(spot.box(side));
    }
    return placed.map(({ radius, flip }, index) => {
        const left = named.get(index) ?? flip;
        return { named: named.has(index), dx: left ? -(radius + 4) : radius + 4, align: left ? "right" : "left" };
    });
}

/** The columns {@link labelBubbles} adds, for {@link bubbleLabelLayers} to read. */
export type LabelledBubble = { [LABEL_DX]: number; [LABEL_ALIGN]: "left" | "right"; [LABELLED]: boolean };

export interface LabelBubblesOptions<T> extends BubbleLabelOptions {
    label: keyof T & string;
    x: keyof T & string;
    y: keyof T & string;
    size: keyof T & string;
    /** Named first; defaults to size. */
    priority?: (row: T) => number;
    /** The chart's axis and size domains; default from zero to the largest value. */
    xDomain?: readonly [number, number];
    yDomain?: readonly [number, number];
    /** The size scale's range, in square pixels. */
    sizeRange: readonly [number, number];
}

/** Each row with where its name goes, for a bubble chart drawn with {@link bubbleLabelLayers}. */
export function labelBubbles<T extends Record<string, unknown>>(rows: readonly T[], options: LabelBubblesOptions<T>): (T & LabelledBubble)[] {
    const value = (row: T, field: string) => finite(row[field]) ?? 0;
    const extent = (field: string): [number, number] => {
        const values = rows.map((row) => value(row, field));
        return [Math.min(0, ...values), Math.max(0, ...values)];
    };
    const share = (v: number, [low, high]: readonly [number, number]) => (high > low ? (v - low) / (high - low) : 0.5);
    const xDomain = options.xDomain ?? extent(options.x);
    const yDomain = options.yDomain ?? extent(options.y);
    const sizeMax = Math.max(0, ...rows.map((row) => value(row, options.size)));
    const labels = placeBubbleLabels(
        rows.map((row) => ({
            label: String(row[options.label] ?? ""),
            x: share(value(row, options.x), xDomain),
            y: share(value(row, options.y), yDomain),
            area: bubbleArea(value(row, options.size), sizeMax, options.sizeRange),
            priority: options.priority?.(row) ?? value(row, options.size),
        })),
        options,
    );
    return rows.map((row, index) => ({
        ...row,
        [LABEL_DX]: labels[index].dx,
        [LABEL_ALIGN]: labels[index].align,
        [LABELLED]: labels[index].named,
    }));
}

/** A haloed name beside each bubble chosen by {@link placeBubbleLabels}, given the bubbles' x and y encodings. */
export function bubbleLabelLayers(x: object, y: object, text: string, halo: string = HALO_COLOR): object[] {
    const label = {
        transform: [{ filter: `datum['${LABELLED}'] === true` }],
        mark: {
            type: "text",
            baseline: "middle",
            fontSize: 11,
            limit: LABEL_LIMIT,
            align: { expr: `datum['${LABEL_ALIGN}']` },
            dx: { expr: `datum['${LABEL_DX}']` },
        },
        encoding: { x, y, text: { field: text, type: "nominal" } },
    };
    return [
        { ...label, mark: { ...label.mark, fill: halo, stroke: halo, strokeWidth: 3, strokeJoin: "round", aria: false } },
        label,
    ];
}

/** "A", "A and B", "A, B and C", or "A, B and 3 more". */
function nameList(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? "";
    if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
    return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

/**
 * The map's one-sentence headline: the teams to expand to next, or the quick
 * wins when none is both ready and large. Nothing when every team sits in one
 * tier, since then nothing separates them.
 */
export function expansionHeadline(plan: ExpansionPlan, unit: string): string | undefined {
    if (new Set(plan.teams.map((team) => team.tier)).size < 2) return undefined;
    for (const [tier, lead] of [
        ["Expand next", "Expand next"],
        ["Quick wins", "Start with quick wins"],
    ] as const) {
        const teams = plan.teams.filter((team) => team.tier === tier);
        if (teams.length === 0) continue;
        const people = teams.reduce((total, team) => total + team.people, 0);
        return `${lead}: ${nameList(teams.map((team) => team.label))} (${formatKpi(people, "whole")} ${unit})`;
    }
    return undefined;
}

export interface ExpansionSpecOptions {
    fields: ExpansionFields;
    /** `size` names the size field in the tooltip, when it isn't people. */
    titles: { label: string; score: string; people: string; size?: string };
    /** Extra tooltip rows, after the score and people. */
    details?: readonly { field: string; title: string; format: string }[];
    /** Tier fills in the order of {@link EXPANSION_TIERS}. */
    colors: readonly string[];
    /** Behind each name, so it reads over gridlines: the card colour. */
    halo?: string;
}

/** One mark drawn once, whatever the row count. */
const ONCE = [{ aggregate: [{ op: "count", as: "Teams" }] }];
const RULE_COLOR = "#8a8886";
// Matches the card surface, so a name stays legible where it crosses a middle line.
const HALO_COLOR = "#ffffff";

/**
 * Score across, people up, one bubble per team sized by its size field (else
 * its people) and coloured by its tier, with the middle team's lines dividing
 * the tiers and the expand-next corner tinted.
 */
export function expansionSpec(plan: ExpansionPlan, options: ExpansionSpecOptions): VisualizationSpec {
    const { fields, titles, colors } = options;
    const details = options.details ?? [];
    const sizeTip =
        plan.sized !== fields.people && !details.some((detail) => detail.field === plan.sized)
            ? [{ field: plan.sized, title: titles.size ?? plan.sized, format: ",.0f" }]
            : [];
    const xAxis = { format: ",.0f", tickMinStep: 1, tickCount: 6 };
    const yAxis = { format: ",.0f", tickMinStep: 1, tickCount: 5 };
    // Every layer shares one scale each way, so none can round the score domain out.
    const x = {
        type: "quantitative",
        title: titles.score,
        axis: xAxis,
        scale: { domain: plan.scoreDomain, nice: false, zero: false },
    };
    const y = {
        type: "quantitative",
        title: titles.people,
        axis: yAxis,
        scale: { domain: [0, plan.peopleMax * 1.15], zero: true },
    };
    const tag = ({ tier, byLine }: ExpansionTag) => {
        const { right, top } = QUARTERS.find((quarter) => quarter.tier === tier) ?? QUARTERS[0];
        // Hangs below its point at the plot's top, or below the middle line for a bottom quarter.
        const below = byLine ? !top : top;
        return {
            transform: ONCE,
            mark: {
                type: "text",
                text: tier,
                align: right ? "right" : "left",
                baseline: below ? "top" : "bottom",
                dx: right ? -TAG_INSET : TAG_INSET,
                dy: below ? TAG_INSET : -TAG_INSET,
                fontSize: 10,
                fontWeight: 600,
                color: colors[EXPANSION_TIERS.indexOf(tier)],
            },
            encoding: {
                x: { value: right ? "width" : 0 },
                y: byLine ? { ...y, datum: plan.peopleMid } : { value: top ? 0 : "height" },
            },
        };
    };

    return {
        $schema: "https://vega.github.io/schema/vega-lite/v5.json",
        width: "container",
        height: "container",
        layer: [
            {
                transform: ONCE,
                mark: { type: "rect", color: colors[0], opacity: 0.08, strokeWidth: 0 },
                encoding: {
                    x: { ...x, datum: plan.scoreMid },
                    x2: { datum: plan.scoreDomain[1] },
                    y: { ...y, datum: plan.peopleMax * 1.15 },
                    y2: { datum: plan.peopleMid },
                },
            },
            {
                transform: ONCE,
                mark: { type: "rule", strokeDash: [4, 3], color: RULE_COLOR },
                encoding: { x: { ...x, datum: plan.scoreMid } },
            },
            {
                transform: ONCE,
                mark: { type: "rule", strokeDash: [4, 3], color: RULE_COLOR },
                encoding: { y: { ...y, datum: plan.peopleMid } },
            },
            ...plan.tags.map(tag),
            {
                mark: { type: "circle", opacity: 0.85 },
                encoding: {
                    x: { ...x, field: fields.score },
                    y: { ...y, field: fields.people },
                    size: {
                        field: plan.sized,
                        type: "quantitative",
                        legend: null,
                        scale: { domain: [0, plan.sizeMax || 1], range: [...SIZE_RANGE] },
                    },
                    color: {
                        field: TIER_COLUMN,
                        type: "nominal",
                        legend: null,
                        scale: { domain: [...EXPANSION_TIERS], range: [...colors] },
                    },
                    tooltip: [
                        { field: fields.label, type: "nominal", title: titles.label },
                        { field: TIER_COLUMN, type: "nominal", title: "Where it sits" },
                        { field: fields.score, type: "quantitative", title: titles.score, format: ",.0f" },
                        { field: fields.people, type: "quantitative", title: titles.people, format: ",.0f" },
                        ...[...sizeTip, ...details].map((detail) => ({ ...detail, type: "quantitative" })),
                    ],
                },
            },
            ...bubbleLabelLayers({ ...x, field: fields.score }, { ...y, field: fields.people }, fields.label, options.halo),
        ],
    } as unknown as VisualizationSpec;
}
