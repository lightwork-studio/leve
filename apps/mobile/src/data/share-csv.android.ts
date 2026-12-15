import { File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import type { ShareOutcome } from "./share-csv.ts";

/** Every exported file's name starts with this (see workout-export.ts). */
const EXPORT_PREFIX = "leve-workouts-";

/**
 * Opens Android's share sheet with a CSV file. React Native's own share sheet takes only text there.
 * The sheet closes before the receiving app has read the file, so the copy in the cache stays until
 * the next export. Android doesn't say whether an app took it either, so this never claims it did.
 */
export async function shareCsv(fileName: string, csv: string): Promise<ShareOutcome> {
  for (const entry of Paths.cache.list()) {
    if (entry instanceof File && entry.name.startsWith(EXPORT_PREFIX)) entry.delete();
  }
  const file = new File(Paths.cache, fileName);
  file.create({ overwrite: true });
  file.writeSync(csv);
  await shareAsync(file.uri, { mimeType: "text/csv", dialogTitle: fileName });
  return "dismissed";
}
