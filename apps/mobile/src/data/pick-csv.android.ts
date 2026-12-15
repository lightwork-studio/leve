import { File } from "expo-file-system";

/** Far beyond any real Hevy export; reading something larger could run the app out of memory. */
const MAX_BYTES = 50 * 1024 * 1024;

/**
 * Whether reading these bytes as UTF-8 put "\uFFFD" where there was something else. Android does so
 * without a word for a file in another encoding, such as one a spreadsheet saved again, and names
 * damaged that way would be imported as exercises of their own.
 */
function damaged(text: string, bytes: Uint8Array) {
  const marks = text.split("\uFFFD").length - 1;
  if (!marks) return false;
  let written = 0;
  for (let i = 0; i + 2 < bytes.length; i++)
    if (bytes[i] === 0xef && bytes[i + 1] === 0xbf && bytes[i + 2] === 0xbd) written++;
  return marks !== written;
}

/**
 * Asks for a CSV file with the system file picker. Null when the person cancels. Android takes a
 * file's type from the app that holds it, and many call a CSV plain text, a spreadsheet or unknown
 * data, so the picker offers every file and the import checks what is in it.
 */
export async function pickCsv(): Promise<string | null> {
  const picked = await File.pickFileAsync({ mimeTypes: ["*/*"] });
  if (picked.canceled) return null;
  if (picked.result.size > MAX_BYTES) throw new Error("Choose a workout CSV exported from Hevy.");
  const text = await picked.result.text();
  if (text.includes("\uFFFD") && damaged(text, await picked.result.bytes()))
    throw new Error("Leve can't read this file's letters. Choose the CSV as Hevy exported it.");
  return text;
}
