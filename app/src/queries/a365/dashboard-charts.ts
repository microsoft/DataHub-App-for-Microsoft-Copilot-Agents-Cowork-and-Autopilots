// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { VisualizationSpec } from "@microsoft/fabric-visuals";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { FORMAT_PERCENT } from "../shared";
import trend from "./dashboard-trend.json";
import scatter from "./dashboard-scatter.json";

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

/** Log scale only when every value is positive and they span at least 50×. */
function spread(values: number[]) {
    const low = Math.min(...values), high = Math.max(...values);
    return values.length > 2 && low > 0 && high / low >= 50 ? { type: "log" } : { zero: true };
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
    dark: boolean, style: "area" | "columns" | "spend", numberFormat?: string) {
    const { layer, encoding, ...base } = trend;
    const money = style === "spend" || label.includes("USD");
    const colour = colours[dark ? "dark" : "light"][money ? "spend" : "activity"];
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

export function dashboardScatter(table: DataTable, x: number, y: number, dark: boolean) {
    const horizontal = table.columns[x], vertical = table.columns[y];
    const palette = colours[dark ? "dark" : "light"];
    const { encoding } = scatter;
    const data: DataTable = {
        columns: [{ name: "Label" }, { ...horizontal, name: "Horizontal" }, { ...vertical, name: "Vertical" }],
        rows: table.rows.filter(row => Number.isFinite(row[x]) && Number.isFinite(row[y]))
            .map(row => [row[0] ?? "Not mapped", row[x], row[y]]),
    };
    const values = (i: number) => data.rows.map(row => row[i] as number);
    const xScale = spread(values(1)), yScale = spread(values(2));
    const spec = {
        ...scatter,
        mark: { ...scatter.mark, stroke: dark ? "#292929" : "#ffffff" },
        encoding: {
            ...encoding,
            x: { ...encoding.x, scale: xScale, title: `${horizontal.displayName ?? horizontal.name}${xScale.type ? " (log scale)" : ""}` },
            y: { ...encoding.y, scale: yScale, title: `${vertical.displayName ?? vertical.name}${yScale.type ? " (log scale)" : ""}` },
            color: { value: vertical.name.includes("USD") ? palette.spend : palette.activity },
            tooltip: encoding.tooltip.map((field, i) => ({ ...field, title: [table.columns[0], horizontal, vertical][i].displayName })),
        },
    };
    return { data, spec: spec as VisualizationSpec };
}
