// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  screenName,
  sendTimings,
  timingEvent,
  withoutUrlQueries,
} from "../src/diagnostics/timings.ts";

const app = fileURLToPath(new URL("..", import.meta.url));
// Expo's own autolinking, as `expo prebuild` and `pod install` run it.
const autolinking = createRequire(
  createRequire(import.meta.url).resolve("expo/package.json"),
).resolve("expo-modules-autolinking/bin/expo-modules-autolinking.js");
const profiles = JSON.parse(readFileSync(new URL("../eas.json", import.meta.url), "utf8")).build;

it("sends Lock Screen timings at the time iOS recorded them, skipping damaged records", () => {
  const sent: [string, unknown, Date][] = [];
  sendTimings(
    [
      { stage: "rest update", ms: 41.26, at: 1_765_400_000_000 },
      { stage: "layout", ms: 3, at: 1_765_400_000_250 },
      // Written by a different build, or cut short by two processes writing at once.
      { stage: "layout", ms: "3", at: 1_765_400_000_300 },
      { stage: "", ms: 1, at: 1_765_400_000_300 },
      { stage: "rest work", ms: Number.NaN, at: 1_765_400_000_300 },
      { stage: "log warm applied", ms: 900, at: 0 },
      null,
      "rest queue",
    ],
    (event, properties, options) => sent.push([event, properties, options.timestamp]),
  );
  expect(sent).toEqual([
    [timingEvent, { stage: "rest update", ms: 41.3 }, new Date(1_765_400_000_000)],
    [timingEvent, { stage: "layout", ms: 3 }, new Date(1_765_400_000_250)],
  ]);
});

it("sends nothing when the native module returns no list", () => {
  const sent: unknown[] = [];
  for (const raw of [undefined, null, {}, "[]"]) sendTimings(raw, (...args) => sent.push(args));
  expect(sent).toEqual([]);
});

it("names screens by route pattern, never by the workout or exercise they show", () => {
  expect(screenName(["(tabs)"])).toBe("/");
  expect(screenName(["(tabs)", "history"])).toBe("/history");
  expect(screenName(["workout", "[id]"])).toBe("/workout/[id]");
  expect(screenName(["workout", "notes", "[id]"])).toBe("/workout/notes/[id]");
});

it("drops the query and fragment from addresses, where a pairing link carries its code", () => {
  const opened = {
    event: "Application Opened",
    properties: {
      url: "leve-preview://connect?server=https%3A%2F%2Fsync.example&code=123456",
      $current_url: "leve-preview://settings#code=1",
      $screen_name: "/settings?not-an-address",
      build: 40,
    },
  };
  expect(withoutUrlQueries(opened)).toEqual({
    event: "Application Opened",
    properties: {
      url: "leve-preview://connect",
      $current_url: "leve-preview://settings",
      $screen_name: "/settings?not-an-address",
      build: 40,
    },
  });
  const plain = { event: "Application Opened", properties: { url: "leve-preview://" } };
  expect(withoutUrlQueries(plain)).toBe(plain);
});

/** The native packages Expo's autolinking puts into an iOS build of this variant. */
function linked(variant: string) {
  const out = execFileSync(
    process.execPath,
    [autolinking, "react-native-config", "--platform", "ios", "--json"],
    { cwd: app, env: { ...process.env, LEVE_APP_VARIANT: variant }, maxBuffer: 1 << 24 },
  );
  return Object.keys(JSON.parse(out.toString()).dependencies);
}

it("links PostHog's native code into TestFlight and development builds, never the App Store", () => {
  expect(linked("preview")).toContain("@posthog/react-native-plugin");
  expect(linked("development")).toContain("@posthog/react-native-plugin");
  expect(linked("production")).not.toContain("@posthog/react-native-plugin");
}, 60_000);

/** Every source file of the app, as paths relative to it. */
function sources(dir = app): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return [
        "node_modules",
        "test",
        "ios",
        "android",
        "dist",
        "dist-ios",
        "dist-android",
        ".expo",
      ].includes(entry.name)
        ? []
        : sources(path);
    return /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)
      ? [relative(app, path).replaceAll("\\", "/")]
      : [];
  });
}

it("loads PostHog only behind the build-time key, so App Store bundles leave it out", () => {
  // Metro drops a require only in a branch that is constant once the key is inlined. A direct
  // import anywhere else would put PostHog into every bundle, the App Store's too.
  const users = sources().filter((file) =>
    /["'](posthog-react-native|@posthog\/react-native-plugin)["']/.test(
      readFileSync(join(app, file), "utf8"),
    ),
  );
  // react-native.config.js only names the plugin, to unlink it from App Store builds.
  expect(users).toEqual(["react-native.config.js", "src/diagnostics/posthog.ios.ts"]);
  const loaders = sources().filter((file) =>
    /\/posthog(\.ios)?(\.ts)?["']/.test(readFileSync(join(app, file), "utf8")),
  );
  expect(loaders).toEqual(["src/diagnostics/diagnostics.ios.tsx"]);
  const loader = readFileSync(join(app, "src/diagnostics/diagnostics.ios.tsx"), "utf8");
  expect(loader).toMatch(
    /const client = process\.env\.EXPO_PUBLIC_POSTHOG_KEY\s*\?\s*\(require\("\.\/posthog\.ios\.ts"\)/,
  );
  expect(loader).not.toMatch(/^import .*posthog\.ios/m);
});

it("traces the number pad only in builds with the key, so App Store builds record no touches", () => {
  // Every padTrace call does nothing until a sink is set, and the touch recorder records nothing
  // until it is started: both only behind the PostHog client, which App Store builds never get.
  const setters = sources().filter((file) =>
    /\bsetPadTraceSink\(/.test(readFileSync(join(app, file), "utf8")),
  );
  expect(setters).toEqual(["src/diagnostics/diagnostics.ios.tsx", "src/diagnostics/pad-trace.ts"]);
  const recorders = sources().filter((file) =>
    readFileSync(join(app, file), "utf8").includes('"LeveTouchTrace"'),
  );
  expect(recorders).toEqual(["src/diagnostics/diagnostics.ios.tsx"]);
  const loader = readFileSync(join(app, "src/diagnostics/diagnostics.ios.tsx"), "utf8");
  expect(loader).toMatch(
    /const recorder = client \? requireOptionalNativeModule<\w+>\("LeveTouchTrace"\) : null;/,
  );
  expect(loader).toMatch(/\nif \(client\)\n\s+setPadTraceSink\(/);
  expect(loader.match(/setPadTraceSink\(/g)).toHaveLength(1);
});

it("routes every text field through the one that hides typed text from session replays", () => {
  // src/ui/text-input.tsx marks its fields ph-no-capture. A field taken straight from React Native
  // would show what is typed, since the replay no longer masks all text.
  const direct = sources().filter((file) => {
    const text = readFileSync(join(app, file), "utf8");
    const named = [
      ...text.matchAll(/(?:import|export)\s*\{([^}]*)\}\s*from\s*["']react-native["']/g),
    ].some(([, names]) =>
      (names ?? "").split(",").some((name) => /^TextInput(\s+as\s+\w+)?$/.test(name.trim())),
    );
    // A namespace, default or require of React Native, then its TextInput.
    const member =
      /["']react-native["']/.test(text) &&
      (/[\w)]\s*\.\s*TextInput\b/.test(text) ||
        /\{[^}]*\bTextInput\b[^}]*\}\s*=\s*require\(\s*["']react-native["']/.test(text));
    return named || member;
  });
  expect(direct).toEqual(["src/ui/text-input.tsx"]);
  // Nor a field iOS draws itself, or one from another package, which the mark can't reach.
  const unmarked = sources().filter((file) =>
    /Alert\.prompt|headerSearchBarOptions|import\s*\{[^}]*\bTextInput\b[^}]*\}\s*from\s*["'](?!react-native["']|\.{1,2}\/)/.test(
      readFileSync(join(app, file), "utf8"),
    ),
  );
  expect(unmarked).toEqual([]);
});

it("gives the PostHog key to TestFlight builds only", () => {
  expect(profiles.production.env.EXPO_PUBLIC_POSTHOG_KEY).toBeUndefined();
  // Leve Dev loads its JavaScript from the local development server, which reads .env instead.
  expect(profiles.development.env.EXPO_PUBLIC_POSTHOG_KEY).toBeUndefined();
  expect(profiles.preview.env.EXPO_PUBLIC_POSTHOG_KEY).toMatch(/^phc_[A-Za-z0-9]+$/);
});
