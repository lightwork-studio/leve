import { File, Paths } from "expo-file-system";

// The running rest, kept on this phone only in a file of its own beside the app's documents. It is
// written at every set, sometimes just before iOS ends Leve in the background, so a write cut
// short can only lose the rest, never the device preferences. The web build uses
// `saved-rest.web.ts` instead.

const FILE = "leve-rest-timer.json";

/** The saved rest as written, or "" for none. */
export function loadSavedRest(): string {
  try {
    const file = new File(Paths.document, FILE);
    return file.exists ? file.textSync() : "";
  } catch {
    return "";
  }
}

/** Saves the rest ("" for none). A failed write leaves the rest to this launch only. */
export function saveRest(value: string): void {
  try {
    const file = new File(Paths.document, FILE);
    if (!file.exists) {
      if (!value) return;
      file.create();
    }
    file.writeSync(value);
  } catch {
    // The rest still runs until Leve restarts.
  }
}
