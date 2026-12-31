//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useEffect, useState } from "react";

export interface PlotSize {
    width: number;
    height: number;
}

/** Vega's frame around a scatter's plot: the y axis's labels and title, and the x axis's below. */
const FRAME = { x: 73, y: 54 } as const;
/** Sizes snap to this many pixels, so a drag re-plans the chart in steps, not every pixel. */
const STEP = 8;
/** Wait for a resize to settle before re-planning. */
const SETTLE_MS = 150;

const snap = (value: number) => Math.floor(value / STEP) * STEP;

/**
 * The plot's size inside the Vega chart drawn under the returned ref, once
 * drawn and whenever it resizes; undefined until then, or without
 * ResizeObserver. For placing things on the plot, such as bubble names, that
 * Vega can't place itself.
 */
export function useChartPlot<T extends HTMLElement>(): [(element: T | null) => void, PlotSize | undefined] {
    const [element, setElement] = useState<T | null>(null);
    const [plot, setPlot] = useState<PlotSize>();

    useEffect(() => {
        if (!element || typeof ResizeObserver === "undefined") return;
        let chart: Element | null = null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const read = () => {
            if (!chart) return;
            const { width, height } = chart.getBoundingClientRect();
            const next = { width: snap(width - FRAME.x), height: snap(height - FRAME.y) };
            if (next.width <= 0 || next.height <= 0) return;
            setPlot((prev) => (prev?.width === next.width && prev.height === next.height ? prev : next));
        };
        const resize = new ResizeObserver(() => {
            clearTimeout(timer);
            timer = setTimeout(read, SETTLE_MS);
        });
        // Vega draws, and redraws on remount, after this runs; follow its svg or canvas.
        const find = () => {
            if (chart?.isConnected) return;
            if (chart) resize.unobserve(chart);
            chart = element.querySelector("svg.marks, canvas.marks");
            if (chart) resize.observe(chart);
        };
        const mutation = new MutationObserver(find);
        mutation.observe(element, { childList: true, subtree: true });
        find();
        return () => {
            clearTimeout(timer);
            mutation.disconnect();
            resize.disconnect();
        };
    }, [element]);

    return [setElement, plot];
}
