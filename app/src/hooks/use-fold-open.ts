//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useCallback, useState } from "react";

export const FOLD_STORAGE_PREFIX = "analyticshub.open.";

// Storage can be unavailable in a sandboxed embed; the block then just isn't remembered.
function readSaved(key: string): boolean | undefined {
    try {
        const value = window.localStorage.getItem(FOLD_STORAGE_PREFIX + key);
        return value === "1" ? true : value === "0" ? false : undefined;
    } catch {
        return undefined;
    }
}

function save(key: string, open: boolean) {
    try {
        window.localStorage.setItem(FOLD_STORAGE_PREFIX + key, open ? "1" : "0");
    } catch {
        // Not remembered; the toggle still works for this visit.
    }
}

/**
 * Whether a block that opens and closes is open. With a `key`, the choice is
 * saved in this browser, so the block is as it was left on the next visit;
 * without one it lasts only while the block is on screen.
 */
export function useFoldOpen(key: string | undefined, defaultOpen = false): [boolean, (open: boolean) => void] {
    const [open, setOpenState] = useState(() => (key ? readSaved(key) : undefined) ?? defaultOpen);
    const setOpen = useCallback(
        (next: boolean) => {
            if (key) save(key, next);
            setOpenState(next);
        },
        [key],
    );
    return [open, setOpen];
}
