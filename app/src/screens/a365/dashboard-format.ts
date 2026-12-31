// Copyright (c) Microsoft Corporation. Licensed under the MIT license.
import type { ColumnDef } from "@microsoft/fabric-visuals-core";
import { formatKpi } from "@/lib/format-kpi";
import { FORMAT_AMOUNT, FORMAT_HOURS, FORMAT_MONEY, FORMAT_PERCENT, FORMAT_RATE, FORMAT_WHOLE } from "@/queries/shared";

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });
const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const amount = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function format(value: unknown, style: "whole" | "percent" | "usd" = "whole") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "—";
    // Cents only matter on small amounts.
    return style === "usd" ? formatKpi(value, Math.abs(value) >= 1000 ? "currency" : "money", { prefix: "$" }) : formatKpi(value, style);
}
export function prettyDate(value: unknown) {
    const text = String(value ?? "").slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(Date.parse(text)) ? dateFormat.format(new Date(text)) : "—";
}
export function cell(value: unknown, column: ColumnDef) {
    if (value == null || value === "") return column.name === "Group" ? "Not mapped" : "—";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (typeof value === "number") {
        if (column.format === FORMAT_PERCENT) return format(value, "percent");
        if (column.format === FORMAT_MONEY) return format(value, "usd");
        if (column.format === FORMAT_AMOUNT) return amount.format(value);
        if (column.name === "USD per session") return formatKpi(value, "price", { prefix: "$" });
        if (column.format === FORMAT_HOURS || column.format === FORMAT_RATE) return (Math.abs(value) >= 1000 ? whole : oneDecimal).format(value);
        if (column.format === FORMAT_WHOLE) return whole.format(value);
        return decimal.format(value);
    }
    if (["Week", "From", "To", "Snapshot", "Loaded", "Published"].includes(column.displayName ?? column.name)) return prettyDate(value);
    return String(value);
}
