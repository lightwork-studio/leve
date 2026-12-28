import { File } from "expo-file-system";
import { launchImageLibraryAsync } from "expo-image-picker";

/** Far beyond a phone screenshot; a larger picture would use up the reports' storage. */
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * Asks for one picture from the photo library, for a problem report, through the system picker,
 * which needs no access to the rest of the library. Re-encoded as a JPEG, without its EXIF data.
 * Null when the person cancels.
 */
export async function pickScreenshot(): Promise<Uint8Array | null> {
  const picked = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    quality: 0.7,
    exif: false,
  });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return null;
  const bytes = await new File(asset.uri).bytes();
  if (bytes.length > MAX_BYTES) throw new Error("That picture is too large. Choose a screenshot.");
  return bytes;
}
