import { describe, expect, it } from "vitest";
import { GuideStore } from "./visual-guide";

describe("visual guide store", () => {
    it("keeps a stable snapshot until a registered visual changes", () => {
        const store = new GuideStore();
        const empty = store.list();
        expect(store.list()).toBe(empty);

        store.set("chart", { kind: "Chart", title: "Monthly results", how: "Read left to right." });
        const first = store.list();
        expect(first).toHaveLength(1);

        store.set("chart", { kind: "Chart", title: "Monthly results", how: "Read left to right." });
        expect(store.list()).toBe(first);

        store.set("chart", { kind: "Chart", title: "Monthly outcomes", how: "Read left to right." });
        expect(store.list()).not.toBe(first);
        expect(store.list()[0].title).toBe("Monthly outcomes");
    });
});
