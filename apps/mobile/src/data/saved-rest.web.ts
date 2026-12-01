// The running rest, kept in this browser only, apart from the device preferences. Phones use
// `saved-rest.ts`. The landing page demo keeps nothing.

import { buildInfo } from "../build-info.ts";

const KEY = "leve-rest-timer";

/** The saved rest as written, or "" for none. */
export function loadSavedRest(): string {
  if (buildInfo.webDemo) return "";
  try {
    return globalThis.localStorage?.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/** Saves the rest ("" for none). A failed write leaves the rest to this page load only. */
export function saveRest(value: string): void {
  if (buildInfo.webDemo) return;
  try {
    if (value) globalThis.localStorage?.setItem(KEY, value);
    else globalThis.localStorage?.removeItem(KEY);
  } catch {
    // The rest still runs until the page reloads.
  }
}
