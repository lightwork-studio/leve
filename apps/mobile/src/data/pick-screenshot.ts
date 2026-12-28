import { launchImageLibraryAsync } from "expo-image-picker";
import { imageType } from "./image-type.ts";
import {
  SCREENSHOT_TOO_LARGE,
  SCREENSHOT_UNREADABLE,
  ScreenshotProblem,
} from "./screenshot-problem.ts";

/** Far beyond a phone screenshot; a larger picture would use up the reports' storage. */
export const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
/** A picture this large to begin with is a photo, not a screenshot, and isn't worth decoding. */
export const MAX_PICKED_BYTES = 40 * 1024 * 1024;

/**
 * Asks for one picture from the photo library, for a problem report, through the system picker,
 * which needs no access to the rest of the library. Null when the person cancels; a
 * ScreenshotProblem when the picture can't go.
 *
 * The picture is taken from the picker's base64 copy, never from the file it points to: that file
 * keeps the original's format (HEIC, TIFF, WebP) and its EXIF data, GPS position included, and on
 * Android the picker copies the EXIF data onto it. The base64 copy is always a new JPEG at the
 * quality asked for, encoded from the decoded pixels, so it carries no metadata:
 * - iOS: `ImageUtils.readJpegBase64From` encodes a `UIImage` with `jpegData(compressionQuality:)`
 *   (expo-image-picker 58, ios/ImageUtils.swift; ios/MediaHandler.swift, "Always export base64 as
 *   JPEG"). Only Live Photos skip that, and only images are asked for.
 * - Android: below full quality, `CompressionImageExporter.data` compresses the bitmap to JPEG in
 *   memory, without the `copyExifData` its file gets (android/.../CompressionImageExporter.kt).
 */
export async function pickScreenshot(): Promise<Uint8Array | null> {
  const picked = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    // Below 1, or Android hands over the original bytes.
    quality: 0.7,
    base64: true,
    exif: false,
  });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return null;
  if ((asset.fileSize ?? 0) > MAX_PICKED_BYTES) throw new ScreenshotProblem(SCREENSHOT_TOO_LARGE);
  const base64 = asset.base64 ?? "";
  // Checked before decoding: four characters hold three bytes.
  if (Math.floor((base64.length * 3) / 4) > MAX_SCREENSHOT_BYTES + 2)
    throw new ScreenshotProblem(SCREENSHOT_TOO_LARGE);
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  if (bytes.length > MAX_SCREENSHOT_BYTES) throw new ScreenshotProblem(SCREENSHOT_TOO_LARGE);
  if (imageType(bytes)?.contentType !== "image/jpeg") {
    throw new ScreenshotProblem(SCREENSHOT_UNREADABLE);
  }
  return bytes;
}
