import { File, Paths } from "expo-file-system";
import { Share } from "react-native";
import { removeExportedFiles } from "./exported-files.ts";

/** What became of an exported file: shared, the sheet closed (all Android tells), or downloaded. */
export type ShareOutcome = "shared" | "dismissed" | "downloaded";

/**
 * Opens the share sheet with a CSV file, so it can go to Files, AirDrop, Mail or another app. The
 * copy in the cache is removed once the sheet closes.
 */
export async function shareCsv(fileName: string, csv: string): Promise<ShareOutcome> {
  // A copy left by an export the app didn't live to finish goes first.
  removeExportedFiles();
  const file = new File(Paths.cache, fileName);
  file.create({ overwrite: true });
  try {
    file.writeSync(csv);
    // iOS shares a file URL as the file itself.
    const result = await Share.share({ url: file.uri });
    return result.action === Share.sharedAction ? "shared" : "dismissed";
  } finally {
    if (file.exists) file.delete();
  }
}
