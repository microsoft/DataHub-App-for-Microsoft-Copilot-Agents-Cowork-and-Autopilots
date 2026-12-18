//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { isConnectionConfigured, type ModelReferences } from "@/lib/connections";
import { a365Connection, connection } from "@/queries/shared";
import query from "./identity-check.dax?raw";

/**
 * Who the DataHub App model takes the viewer to be, for the Diagnostics
 * panel's row-level security check. It asks the first model that's set up:
 * the full model, or the Lite model on the Dataverse Lite path. It lives here
 * rather than in `queries/` so the Fabric and Azure builds never carry it.
 */
export function identityCheck(models: ModelReferences = {}) {
    const model = [connection, a365Connection].find((alias) => isConnectionConfigured(models, alias)) ?? connection;
    return { connection: model, query };
}
