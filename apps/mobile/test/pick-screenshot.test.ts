// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";

const launch = vi.hoisted(() => vi.fn());
vi.mock("expo-image-picker", () => ({ launchImageLibraryAsync: launch }));

const { MAX_PICKED_BYTES, MAX_SCREENSHOT_BYTES, pickScreenshot } = await import(
  "../src/data/pick-screenshot.ts"
);

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 1, 2]);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
/** What the picker hands over: the original file's uri and, when asked, a JPEG copy as base64. */
const picked = (asset: Record<string, unknown>) => ({
  canceled: false,
  assets: [{ uri: "file:///cache/IMG_0001.HEIC", mimeType: "image/heic", ...asset }],
});

beforeEach(() => {
  launch.mockReset();
});

it("asks the picker for a JPEG copy below full quality, without EXIF", async () => {
  launch.mockResolvedValue(picked({ base64: base64(jpeg), fileSize: 2_000_000 }));
  expect(Array.from((await pickScreenshot()) ?? [])).toEqual([...jpeg]);
  const options = launch.mock.calls[0]?.[0];
  // The base64 copy is the re-encoded JPEG on both platforms; full quality skips that on Android.
  expect(options).toMatchObject({ mediaTypes: ["images"], base64: true, exif: false });
  expect(options.quality).toBeGreaterThan(0);
  expect(options.quality).toBeLessThan(1);
  // Live Photos hand over their original bytes, even as base64.
  expect(options.mediaTypes).not.toContain("livePhotos");
});

it("never reads the picked file, which keeps the original's format and metadata", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../src/data/pick-screenshot.ts", import.meta.url)),
    "utf8",
  );
  expect(source).not.toMatch(/expo-file-system|\.uri\b|fetch\(/);
});

it("is null when the person cancels", async () => {
  launch.mockResolvedValue({ canceled: true, assets: null });
  expect(await pickScreenshot()).toBeNull();
});

it("refuses a picture that isn't a JPEG, such as a HEIC passed through", async () => {
  const heic = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
  launch.mockResolvedValue(picked({ base64: base64(heic), fileSize: 12 }));
  await expect(pickScreenshot()).rejects.toThrow("couldn't be read");
  launch.mockResolvedValue(picked({ fileSize: 12 }));
  await expect(pickScreenshot()).rejects.toThrow("couldn't be read");
});

it("refuses a large picture by its size, before decoding it", async () => {
  const atob = vi.spyOn(globalThis, "atob");
  try {
    launch.mockResolvedValue(picked({ base64: base64(jpeg), fileSize: MAX_PICKED_BYTES + 1 }));
    await expect(pickScreenshot()).rejects.toThrow("too large");
    launch.mockResolvedValue(
      picked({ base64: "A".repeat(Math.ceil((MAX_SCREENSHOT_BYTES * 4) / 3) + 8), fileSize: 1 }),
    );
    await expect(pickScreenshot()).rejects.toThrow("too large");
    expect(atob).not.toHaveBeenCalled();
  } finally {
    atob.mockRestore();
  }
});
