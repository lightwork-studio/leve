import { File } from "expo-file-system";

/** Far beyond any real Hevy export; reading something larger could run the app out of memory. */
const MAX_BYTES = 50 * 1024 * 1024;

/**
 * Asks for a CSV file with the system file picker. Null when the person cancels. Android takes a
 * file's type from the app that holds it, and many call a CSV plain text, a spreadsheet or unknown
 * data, so the picker offers every file and the import checks what is in it.
 */
export async function pickCsv(): Promise<string | null> {
  const picked = await File.pickFileAsync({ mimeTypes: ["*/*"] });
  if (picked.canceled) return null;
  if (picked.result.size > MAX_BYTES) throw new Error("Choose a workout CSV exported from Hevy.");
  return picked.result.text();
}
