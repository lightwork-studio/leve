import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

/*
 * Apple refuses builds whose code uses a required-reason API that no privacy manifest declares.
 * The patched expo-widgets runs in the app and in the Live Activity extension and ships its own
 * manifest, as a resource bundle that React Native's aggregation reads into the app's manifest.
 * These read the installed (patched) package, as `pod install` will.
 */

const require = createRequire(import.meta.url);
const widgets = dirname(require.resolve("expo-widgets/package.json"));
const plist = createRequire(join(widgets, "package.json"))("@expo/plist").default as {
  parse(text: string): Record<string, unknown>;
};

/** The categories Apple lists, with code that uses one. */
const categories: [string, RegExp][] = [
  ["NSPrivacyAccessedAPICategoryUserDefaults", /\bUserDefaults\b|\bNSUserDefaults\b/],
  [
    "NSPrivacyAccessedAPICategoryFileTimestamp",
    /\b(creationDate|modificationDate|fileModificationDate|contentModificationDateKey|creationDateKey|getattrlist\w*|f?stat(at)?|lstat)\b\s*[(:]/,
  ],
  ["NSPrivacyAccessedAPICategorySystemBootTime", /\bsystemUptime\b|\bmach_absolute_time\b/],
  [
    "NSPrivacyAccessedAPICategoryDiskSpace",
    /\bvolume\w*Capacity\w*\b|\bsystemFreeSize\b|\bsystemSize\b|\bstatv?fs\b|\bNSFileSystemFreeSize\b/,
  ],
  ["NSPrivacyAccessedAPICategoryActiveKeyboards", /\bactiveInputModes\b/],
];

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(swift|m|mm|h)$/.test(entry.name) ? [readFileSync(path, "utf8")] : [];
  });
}

function declared(): Map<string, string[]> {
  const manifest = plist.parse(readFileSync(join(widgets, "ios", "PrivacyInfo.xcprivacy"), "utf8"));
  const types = manifest.NSPrivacyAccessedAPITypes as {
    NSPrivacyAccessedAPIType: string;
    NSPrivacyAccessedAPITypeReasons: string[];
  }[];
  return new Map(
    types.map((type) => [type.NSPrivacyAccessedAPIType, type.NSPrivacyAccessedAPITypeReasons]),
  );
}

it("ships expo-widgets' privacy manifest in a resource bundle that CocoaPods copies", () => {
  const podspec = readFileSync(join(widgets, "ios", "ExpoWidgets.podspec"), "utf8");
  expect(podspec).toMatch(/'ExpoWidgets_privacy'\s*=>\s*\['PrivacyInfo\.xcprivacy'\]/);
  expect(
    plist.parse(readFileSync(join(widgets, "ios", "PrivacyInfo.xcprivacy"), "utf8")),
  ).toMatchObject({ NSPrivacyTracking: false });
});

it("declares every required-reason API category expo-widgets' native code uses", () => {
  const code = sources(join(widgets, "ios")).join("\n");
  const manifest = declared();
  const used = categories.filter(([, pattern]) => pattern.test(code)).map(([category]) => category);
  expect(used).toContain("NSPrivacyAccessedAPICategoryUserDefaults");
  for (const category of used) expect(manifest.get(category), category).toBeDefined();
  // Declared categories are used: Apple asks for accurate reasons, not spares.
  expect([...manifest.keys()].sort()).toEqual(used.sort());
});

it("gives the App Group reason when widget state lives in the App Group's UserDefaults", () => {
  const code = sources(join(widgets, "ios")).join("\n");
  const reasons = declared().get("NSPrivacyAccessedAPICategoryUserDefaults") ?? [];
  if (/UserDefaults\(suiteName:/.test(code)) expect(reasons).toContain("1C8F.1");
  if (/UserDefaults\.standard/.test(code)) expect(reasons).toContain("CA92.1");
});
