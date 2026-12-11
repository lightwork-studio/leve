// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { screenName, sendTimings, timingEvent } from "../src/diagnostics/timings.ts";

const app = fileURLToPath(new URL("..", import.meta.url));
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

/** The native modules autolinking would put into an iOS build of this variant. */
function linked(variant: string) {
  const out = execFileSync(
    process.execPath,
    ["-e", "process.stdout.write(JSON.stringify(require('./react-native.config.js')))"],
    { cwd: app, env: { ...process.env, LEVE_APP_VARIANT: variant } },
  );
  return JSON.parse(out.toString()).dependencies as Record<string, { platforms: object }>;
}

it("leaves PostHog's native code out of App Store builds only", () => {
  expect(linked("production")["@posthog/react-native-plugin"]?.platforms).toEqual({
    ios: null,
    android: null,
  });
  for (const variant of ["development", "preview"]) {
    expect(linked(variant)["@posthog/react-native-plugin"]).toBeUndefined();
  }
});

it("gives the PostHog key to TestFlight and development builds, never the App Store build", () => {
  expect(profiles.production.env.EXPO_PUBLIC_POSTHOG_KEY).toBeUndefined();
  for (const name of ["development", "preview"]) {
    expect(profiles[name].env.EXPO_PUBLIC_POSTHOG_KEY).toMatch(/^phc_[A-Za-z0-9]+$/);
  }
});
