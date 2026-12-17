//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { identityCheck } from "./identity-check";

describe("identityCheck", () => {
    it("asks the DataHub App model who the viewer is", () => {
        const { connection, query } = identityCheck();

        expect(connection).toBe("vl");
        expect(query.charCodeAt(0)).not.toBe(0xfeff);
        expect(query.trim()).toMatch(/^EVALUATE\b/);
        expect(query).toContain('"UPN", USERPRINCIPALNAME()');
        expect(query).toContain('"User", USERNAME()');
        expect(query).toContain('"ObjectId", USEROBJECTID()');
    });

    it("asks the Lite model when only it is set up", () => {
        const model = { workspaceId: "11111111-1111-4111-8111-111111111111", itemId: "22222222-2222-4222-8222-222222222222" };

        expect(identityCheck({ dh: model }).connection).toBe("dh");
        expect(identityCheck({ vl: model, dh: model }).connection).toBe("vl");
    });
});
