import { File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { removeExportedFiles } from "./exported-files.ts";
import type { ShareOutcome } from "./share-csv.ts";

/**
 * Opens Android's share sheet with a CSV file. React Native's own share sheet takes only text there.
 * The sheet closes before the receiving app has read the file, so the copy in the cache stays until
 * the next export or until everything on the phone is deleted. Android doesn't say whether an app took it either, so this never claims it did.
 */
export async function shareCsv(fileName: string, csv: string): Promise<ShareOutcome> {
  removeExportedFiles();
  const file = new File(Paths.cache, fileName);
  file.create({ overwrite: true });
  try {
    file.writeSync(csv);
    await shareAsync(file.uri, { mimeType: "text/csv", dialogTitle: fileName });
  } catch (cause) {
    // Nothing received it, so no app still needs the copy.
    file.delete();
    throw cause;
  }
  return "dismissed";
}
