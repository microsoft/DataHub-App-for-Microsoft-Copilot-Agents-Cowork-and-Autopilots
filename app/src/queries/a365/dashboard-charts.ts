// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { bubbleArea, bubbleLabelLayers, LABEL_ALIGN, LABEL_DX, LABELLED, middle, placeBubbleLabels } from "@/lib/expansion-map";
import { FORMAT_MONEY, FORMAT_PERCENT } from "../shared";
import trend from "./dashboard-trend.json";
import scatter from "./dashboard-scatter.json";

type Row = DataTable["rows"][number];

const day = 86400000;
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const colours = { light: { activity: "#5b5fc7", spend: "#0b6f79" }, dark: { activity: "#9b9ff7", spend: "#65d2d8" } };
const series = { light: ["#0b6f79", "#5b5fc7", "#2f3277", "#8a8d99"], dark: ["#65d2d8", "#9b9ff7", "#d4d6ff", "#a1a4b0"] };

export type ChartTone = "activity" | "spend" | "series";

/** Recolour a shared chart spec with the dashboard palette: one brand colour, or the series range. */
export function tonedSpec(spec: VisualizationSpec, tone: ChartTone, dark: boolean): VisualizationSpec {
    const { encoding = {} } = spec as { encoding?: Record<string, Record<string, unknown>> };
    const mode = dark ? "dark" : "light";
    const color = tone === "series"
        ? { ...encoding.color, scale: { ...(encoding.color?.scale as object), range: series[mode] } }
        : { value: colours[mode][tone] };
    return { ...spec, encoding: { ...encoding, color } } as VisualizationSpec;
}

/** Log scale only when every value is positive and they span at least 20×. */
function spread(values: number[]) {
    const low = Math.min(...values), high = Math.max(...values);
    return values.length > 2 && low > 0 && high / low >= 20 ? { type: "log" } : { zero: true };
}

/**
 * Vega crowds a log axis with unlabelled ticks, so label powers of ten, adding 2s and 5s over a short span.
 * A label expression, because the visual host replaces a plain axis format with the column's own.
 */
function logAxis(low: number, high: number, { percent, money }: { percent: boolean; money: boolean }) {
    const ticks = (steps: number[]) => {
        const values: number[] = [];
        for (let power = Math.floor(Math.log10(low)); power <= Math.ceil(Math.log10(high)); power++)
            for (const step of steps) {
                const value = Number(`${step}e${power}`);
                if (value >= low && value <= high) values.push(value);
            }
        return values;
    };
    const tens = ticks([1]);
    const format = percent ? "~%" : low < 1 ? "~g" : "~s";
    return { values: tens.length > 2 ? tens : ticks([1, 2, 5]), labelExpr: `${money ? "'$' + " : ""}format(datum.value, '${format}')` };
}

export interface Observation {
    time: number;
    value: number;
    segment: number;
}

/** Space dates by elapsed time. Never join observations on opposite sides of a gap. */
export function observations(rows: DataTable["rows"], index: number, daily = false): Observation[] {
    const points = rows.flatMap(row => {
        const time = Date.parse(String(row[0]).slice(0, 10));
        const value = row[index];
        return Number.isFinite(time) && typeof value === "number" && Number.isFinite(value) ? [{ time, value, segment: 0 }] : [];
    }).sort((a, b) => a.time - b.time);
    for (let i = 1; i < points.length; i++) {
        const previous = points[i - 1];
        points[i].segment = previous.segment + Number(points[i].time - previous.time > (daily ? day : 7 * day));
    }
    return points;
}

export function dashboardTrend(points: Observation[], label: string, format: (value: number) => string,
    dark: boolean, style: "area" | "columns" | "spend", numberFormat?: string, hue?: string) {
    const { layer, encoding, ...base } = trend;
    const money = style === "spend" || label.includes("USD");
    // Money is always teal; otherwise the experience's own colour when there is one.
    const colour = money ? colours[dark ? "dark" : "light"].spend : hue ?? colours[dark ? "dark" : "light"].activity;
    const bars = style !== "area";
    const days = points.length > 1 ? (points[points.length - 1].time - points[0].time) / day : 0;
    const periods = days / (style === "spend" ? 1 : 7) + 1;
    const size = Math.min(36, Math.max(2, 200 / periods));
    const axisFormat = numberFormat === FORMAT_PERCENT ? ".1~%" : label.includes("per session (USD)") ? ",.4~f" : ",.2~f";
    const flat = points.length && points.every(point => point.value === points[0].value);
    const data: DataTable = {
        columns: ["Timestamp", "Amount", "Segment", "Date", "Reading"].map(name => ({ name })),
        rows: points.map(p => [p.time, p.value, p.segment, date.format(p.time), format(p.value)]),
    };
    const spec = {
        ...base,
        ...(bars ? { mark: { type: "bar", size, cornerRadiusEnd: 3 } } : { layer }),
        encoding: {
            ...encoding, color: { value: colour },
            x: {
                ...encoding.x, scale: { ...encoding.x.scale, padding: bars ? size / 2 + 6 : 10 },
                axis: { ...encoding.x.axis, values: points.map(p => p.time),
                    labelExpr: days > 350 ? "utcFormat(datum.value, '%b %y')" : encoding.x.axis.labelExpr },
            },
            y: { ...encoding.y, scale: { zero: true, ...(flat && !points[0].value ? { domain: [0, 1] } : {}) },
                axis: { ...encoding.y.axis, labelExpr: `${money ? "'$' + " : ""}format(datum.value, '${axisFormat}')` } },
            tooltip: [encoding.tooltip[0], { ...encoding.tooltip[1], title: label }],
        },
    };
    return { data, spec: spec as VisualizationSpec };
}

/** A quarter of the scatter, split at the median on each axis. */
export type Corner = "TR" | "BR" | "TL" | "BL";
/** The quarters in the order of their names and colours: the same order as the expansion map's tiers. */
export const CORNERS: readonly Corner[] = ["TR", "BR", "TL", "BL"];
/** Fewer dots than this don't have meaningful medians, so they aren't split into quarters. */
export const QUADRANT_MIN = 4;

export interface QuadrantOptions {
    /** Each quarter's name, in the order of {@link CORNERS}. */
    corners: readonly [string, string, string, string];
    /** Each quarter's colour, in the order of {@link CORNERS}. */
    colors: readonly string[];
    /** The column that sizes each dot. */
    size?: number;
    /** The quarter to tint: top right unless lower is better. */
    focus?: Corner;
    /** The selected dot's label, outlined. */
    selected?: unknown;
    /** Behind each name, so it reads over gridlines: the card colour. */
    halo?: string;
    /** The drawn plot, in pixels, for placing names. */
    plot?: { width: number; height: number };
}

const QUADRANT = "Quadrant";
const DOT_SIZES = [70, 760] as const;
const DOT_SIZE = 190;
const RULE = "#8a8886";
const TAG_INSET = 6;
const ONCE = [{ aggregate: [{ op: "count", as: "Dots" }] }];

/** A leftover group rather than a real one, so it never leads a ranking or skews the medians. */
export function isCatchAll(value: unknown) {
    return value == null || value === "" || (typeof value === "string" && /^(other|unclassified)$/i.test(value));
}

/** Which quarter a dot sits in: right at or past the median across, top at or past the median up. */
export function cornerOf(x: number, y: number, xMid: number, yMid: number): Corner {
    return x >= xMid ? (y >= yMid ? "TR" : "BR") : y >= yMid ? "TL" : "BL";
}

/**
 * One dot per row. With quadrant options and enough dots, the medians split
 * the plot into named, coloured quarters, dots are sized by a column, and the
 * clearest dots carry their name. Leftover groups are left out of the split and named in `omitted`.
 */
export function dashboardScatter(table: DataTable, x: number, y: number, dark: boolean, options?: QuadrantOptions) {
    const horizontal = table.columns[x], vertical = table.columns[y];
    const palette = colours[dark ? "dark" : "light"];
    const { encoding } = scatter;
    const all = table.rows.filter(row => Number.isFinite(row[x]) && Number.isFinite(row[y]));
    const named = all.filter(row => !isCatchAll(row[0]));
    const kept = options && named.length >= QUADRANT_MIN ? named : all;
    const values = (i: number) => kept.map(row => row[i] as number);
    const xScale = spread(values(x)), yScale = spread(values(y));
    const axisTitle = (column: typeof horizontal, scale: { type?: string }) =>
        `${column.displayName ?? column.name}${scale.type ? " (log scale)" : ""}`;
    const log = (scale: { type?: string }) => scale.type === "log";
    const axis = (base: object, column: typeof horizontal, scale: { type?: string }, [low, high]: readonly [number, number]) =>
        log(scale) ? { ...base, ...logAxis(low, high, {
            percent: column.format === FORMAT_PERCENT, money: column.format === FORMAT_MONEY || column.name.includes("USD"),
        }) } : base;
    const tooltipTitles = [table.columns[0], horizontal, vertical].map(column => column.displayName);
    if (!options || kept !== named) {
        const range = (i: number) => [Math.min(...values(i)), Math.max(...values(i))] as const;
        const data: DataTable = {
            columns: [{ name: "Label" }, { ...horizontal, name: "Horizontal" }, { ...vertical, name: "Vertical" }],
            rows: kept.map(row => [row[0] ?? "Not mapped", row[x], row[y]]),
        };
        const spec = {
            ...scatter,
            mark: { ...scatter.mark, stroke: dark ? "#292929" : "#ffffff" },
            encoding: {
                ...encoding,
                x: { ...encoding.x, scale: xScale, title: axisTitle(horizontal, xScale), axis: axis(encoding.x.axis, horizontal, xScale, range(x)) },
                y: { ...encoding.y, scale: yScale, title: axisTitle(vertical, yScale), axis: axis(encoding.y.axis, vertical, yScale, range(y)) },
                color: { value: vertical.name.includes("USD") ? palette.spend : palette.activity },
                tooltip: encoding.tooltip.map((field, i) => ({ ...field, title: tooltipTitles[i] })),
            },
        };
        return { data, spec: spec as VisualizationSpec, quadrants: undefined, omitted: [] as string[] };
    }

    const { corners, colors, focus = "TR", halo = dark ? "#292929" : "#ffffff" } = options;
    const sizeAt = options.size !== undefined && options.size >= 0 ? options.size : undefined;
    const sizeColumn = sizeAt === undefined ? undefined : table.columns[sizeAt];
    const sizeOf = (row: Row) => sizeAt === undefined ? 0 : Math.max(0, Number(row[sizeAt]) || 0);
    const sizeMax = Math.max(0, ...kept.map(sizeOf));
    const xMid = middle(values(x)), yMid = middle(values(y));
    /** Pad each end by a share of the data's span, so dots clear the edges and the quarter names. */
    const domain = (list: number[], scale: { type?: string }, below: number, above: number): [number, number] => {
        const low = Math.min(...list), high = Math.max(...list);
        if (log(scale)) {
            const span = high / low;
            return [low / Math.max(1.4, span ** below), high * Math.max(1.4, span ** above)];
        }
        const base = Math.min(0, low), span = Math.max(high, 0) - base || 1;
        return [base - span * below, base + span * (1 + above)];
    };
    const xDomain = domain(values(x), xScale, 0.04, 0.08), yDomain = domain(values(y), yScale, 0.15, 0.17);
    const share = (value: number, [low, high]: [number, number], scale: { type?: string }) => log(scale)
        ? (Math.log(value) - Math.log(low)) / (Math.log(high) - Math.log(low))
        : high > low ? (value - low) / (high - low) : 0.5;
    const name = (corner: Corner) => corners[CORNERS.indexOf(corner)];
    const plot = options.plot ?? { width: 560, height: 300 };
    // Keep names off the quarter names in each corner.
    const tagBoxes = CORNERS.map(corner => {
        const width = name(corner).length * 5.6, right = corner.endsWith("R"), top = corner.startsWith("T");
        const left = right ? plot.width - TAG_INSET - width : TAG_INSET;
        const from = top ? TAG_INSET : plot.height - TAG_INSET - 12;
        return { left, right: left + width, top: from, bottom: from + 12 };
    });
    const spots = kept.map(row => {
        const across = share(row[x] as number, xDomain, xScale), up = share(row[y] as number, yDomain, yScale);
        return {
            label: String(row[0] ?? "Not mapped"), x: across, y: up,
            area: sizeAt === undefined ? DOT_SIZE : bubbleArea(sizeOf(row), sizeMax, DOT_SIZES),
            priority: sizeAt === undefined ? across + up : sizeOf(row),
        };
    });
    const labels = placeBubbleLabels(spots, { plot, clear: tagBoxes });
    const quarters = kept.map(row => cornerOf(row[x] as number, row[y] as number, xMid, yMid));
    const data: DataTable = {
        columns: [
            { name: "Label" }, { ...horizontal, name: "Horizontal" }, { ...vertical, name: "Vertical" }, { name: QUADRANT },
            ...(sizeColumn ? [{ ...sizeColumn, name: "Size" }] : []),
            { name: LABEL_DX }, { name: LABEL_ALIGN }, { name: LABELLED },
        ],
        rows: kept.map((row, i) => [
            row[0] ?? "Not mapped", row[x], row[y], name(quarters[i]),
            ...(sizeColumn ? [sizeOf(row)] : []),
            labels[i].dx, labels[i].align, labels[i].named,
        ]),
    };
    const xAxis = { type: "quantitative", title: axisTitle(horizontal, xScale),
        scale: { ...xScale, domain: xDomain, nice: false, zero: false }, axis: axis(encoding.x.axis, horizontal, xScale, xDomain) };
    const yAxis = { type: "quantitative", title: axisTitle(vertical, yScale),
        scale: { ...yScale, domain: yDomain, nice: false, zero: false }, axis: axis(encoding.y.axis, vertical, yScale, yDomain) };
    const xEnc = { ...xAxis, field: "Horizontal" }, yEnc = { ...yAxis, field: "Vertical" };
    const top = focus.startsWith("T");
    const tag = (corner: Corner) => {
        const right = corner.endsWith("R"), high = corner.startsWith("T");
        return {
            transform: ONCE,
            mark: { type: "text", text: name(corner), align: right ? "right" : "left", baseline: high ? "top" : "bottom",
                dx: right ? -TAG_INSET : TAG_INSET, dy: high ? TAG_INSET : -TAG_INSET, fontSize: 11, fontWeight: 600,
                color: colors[CORNERS.indexOf(corner)] },
            encoding: { x: { value: right ? "width" : 0 }, y: { value: high ? 0 : "height" } },
        };
    };
    const selected = options.selected === undefined ? "false" : `datum['Label'] === ${JSON.stringify(options.selected)}`;
    const spec = {
        $schema: scatter.$schema,
        width: "container",
        height: "container",
        layer: [
            {
                transform: ONCE,
                mark: { type: "rect", color: colors[CORNERS.indexOf(focus)], opacity: 0.08, strokeWidth: 0 },
                encoding: {
                    x: { ...xAxis, datum: xMid }, x2: { datum: xDomain[1] },
                    y: { ...yAxis, datum: top ? yDomain[1] : yMid }, y2: { datum: top ? yMid : yDomain[0] },
                },
            },
            { transform: ONCE, mark: { type: "rule", strokeDash: [4, 3], color: RULE }, encoding: { x: { ...xAxis, datum: xMid } } },
            { transform: ONCE, mark: { type: "rule", strokeDash: [4, 3], color: RULE }, encoding: { y: { ...yAxis, datum: yMid } } },
            ...CORNERS.map(tag),
            {
                mark: { type: "circle", opacity: 0.85 },
                encoding: {
                    x: xEnc, y: yEnc,
                    size: sizeColumn
                        ? { field: "Size", type: "quantitative", legend: null, scale: { domain: [0, sizeMax || 1], range: [...DOT_SIZES] } }
                        : { value: DOT_SIZE },
                    color: { field: QUADRANT, type: "nominal", legend: null, scale: { domain: [...corners], range: [...colors] } },
                    stroke: { condition: { test: selected, value: dark ? "#ffffff" : "#242424" }, value: halo },
                    strokeWidth: { condition: { test: selected, value: 2.5 }, value: 1 },
                    tooltip: [
                        { field: "Label", type: "nominal", title: tooltipTitles[0] },
                        { field: QUADRANT, type: "nominal", title: "Where it sits" },
                        { field: "Horizontal", type: "quantitative", title: tooltipTitles[1] },
                        { field: "Vertical", type: "quantitative", title: tooltipTitles[2] },
                        ...(sizeColumn && sizeAt !== x && sizeAt !== y
                            ? [{ field: "Size", type: "quantitative", title: sizeColumn.displayName ?? sizeColumn.name }] : []),
                    ],
                },
            },
            ...bubbleLabelLayers(xEnc, yEnc, "Label", halo),
        ],
    };
    const counts = CORNERS.map(corner => quarters.filter(quarter => quarter === corner).length);
    const omitted = [...new Set(all.filter(row => isCatchAll(row[0])).map(row => String(row[0] || "Not mapped")))];
    return { data, spec: spec as unknown as VisualizationSpec, quadrants: { counts, xMid, yMid }, omitted };
}
