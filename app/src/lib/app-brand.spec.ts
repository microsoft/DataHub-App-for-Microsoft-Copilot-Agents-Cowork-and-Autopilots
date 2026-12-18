//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from "vitest";
import { appDisplayName, appDisplayNameWithArticle, appTitle } from "./app-brand";

const config = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@/lib/runtime-config", () => ({ runtimeConfig: () => config.current }));

afterEach(() => {
    vi.unstubAllEnvs();
    config.current = {};
});

describe("edition title", () => {
    it.each([
        [{ modules: { vivaUsage: true } }, "DataHub (Viva)"],
        [{ modules: { core: true } }, "DataHub (API version)"],
        [{}, "DataHub (API version)"],
        [{ demo: true, modules: { vivaUsage: true } }, "DataHub App"],
    ])("titles %j as %s", (runtime, title) => {
        vi.stubEnv("VITE_APP_NAME", "");
        config.current = runtime;
        expect(appTitle()).toBe(title);
    });

    it("keeps a deployment-specific name over the edition", () => {
        vi.stubEnv("VITE_APP_NAME", "DataHub - Demo");
        config.current = { modules: { vivaUsage: true } };
        expect(appTitle()).toBe("DataHub - Demo");
    });
});

describe("app branding", () => {
    it("keeps the current product name without the preview flag", () => {
        vi.stubEnv("VITE_DATAHUB_PREVIEW", "");
        expect(appDisplayName()).toBe("DataHub App");
        expect(appDisplayNameWithArticle()).toBe("a DataHub App");
    });

    it("uses DataHub App for an explicitly enabled preview", () => {
        vi.stubEnv("VITE_DATAHUB_PREVIEW", "true");
        expect(appDisplayName()).toBe("DataHub App");
        expect(appDisplayNameWithArticle()).toBe("a DataHub App");
    });

    it("uses a deployment-specific name without changing the product default", () => {
        vi.stubEnv("VITE_APP_NAME", " DataHub - Demo ");
        expect(appDisplayName()).toBe("DataHub - Demo");
        expect(appDisplayNameWithArticle()).toBe("a DataHub - Demo");
        vi.stubEnv("VITE_APP_NAME", " ");
        expect(appDisplayName()).toBe("DataHub App");
    });
});
