// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Envelope,
  type ErrorEvent,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
} from "@sentry/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { screenName } from "../src/diagnostics/screen-name.ts";
import {
  anonymizeEvent,
  keepBreadcrumb,
  scrubEvent,
  scrubText,
  sentryDsn,
  sentryEnvironment,
} from "../src/diagnostics/scrub.ts";

/** What the native layer gives every event on a phone: its installation ID, hashes and crumbs. */
const NATIVE = vi.hoisted(() => ({
  installation: "4f8e2a1c-6b3d-4e5f-9a7b-1c2d3e4f5a6b",
  appHash: "0b7f3c9d1e2a4b5c6d7e8f9a0b1c2d3e4f5a6b7c",
  deviceId: "c0ffee00-1111-4222-8333-944455556666",
}));
const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  /** Whether init leaves a client, as it does unless the SDK fails to start. */
  starts: true,
  sent: [] as unknown[],
}));
// The React Native SDK's init, on the same Sentry core it runs on: a real client whose transport
// keeps the envelopes it would send, with an integration that does what the SDK's device context
// integration does on a phone (it merges the native layer's user, contexts, tags, extra data and
// breadcrumbs into each event). Everything else is Sentry's own code.
vi.mock("@sentry/react-native", async () => {
  const core = await import("@sentry/core");
  const nativeDeviceContext = {
    name: "DeviceContext",
    processEvent: (event: ErrorEvent) => ({
      ...event,
      user: event.user ?? { id: NATIVE.installation },
      contexts: {
        app: { app_version: "1.4.0", app_build: "52", device_app_hash: NATIVE.appHash },
        device: { family: "iOS", model: "iPhone17,1", id: NATIVE.deviceId, free_memory: 1 },
        os: { name: "iOS", version: "27.1", kernel_version: "Darwin" },
        ...event.contexts,
      },
      tags: { "native.tag": "set in Swift", ...event.tags },
      extra: { native: { note: "Leg day" }, ...event.extra },
      breadcrumbs: [
        { category: "touch", message: "Bench Press 100 kg", timestamp: 1 },
        ...(event.breadcrumbs ?? []),
      ],
    }),
  };
  return {
    ...core,
    init: (options: Record<string, unknown>) => {
      sdk.init(options);
      if (!sdk.starts) return;
      core.initAndBind(core.ServerRuntimeClient, {
        ...options,
        integrations: [nativeDeviceContext],
        stackParser: core.createStackParser(),
        transport: () =>
          core.createTransport({ recordDroppedEvent: () => {} }, async (request) => {
            sdk.sent.push(core.parseEnvelope(request.body));
            return { statusCode: 200 };
          }),
      });
    },
  };
});
vi.mock("expo-updates", () => ({ channel: "preview" }));

const app = fileURLToPath(new URL("..", import.meta.url));
const profiles = JSON.parse(readFileSync(new URL("../eas.json", import.meta.url), "utf8")).build;
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const euDsn = "https://0123456789abcdef0123456789abcdef@o4508.ingest.de.sentry.io/4508123";

it("names screens by route pattern, never by the workout or exercise they show", () => {
  expect(screenName(["(tabs)"])).toBe("/");
  expect(screenName(["(tabs)", "history"])).toBe("/history");
  expect(screenName(["workout", "[id]"])).toBe("/workout/[id]");
  expect(screenName(["workout", "notes", "[id]"])).toBe("/workout/notes/[id]");
});

it("takes only a DSN for Sentry's EU region, so reports never go elsewhere", () => {
  expect(sentryDsn(euDsn)).toBe(euDsn);
  expect(sentryDsn(` ${euDsn}\n`)).toBe(euDsn);
  expect(sentryDsn("https://0123456789abcdef0123456789abcdef@o4508.ingest.us.sentry.io/1")).toBe(
    null,
  );
  expect(
    sentryDsn("https://0123456789abcdef0123456789abcdef@evil.example/ingest.de.sentry.io/1"),
  ).toBe(null);
  expect(sentryDsn("")).toBe(null);
  expect(sentryDsn(undefined)).toBe(null);
});

it("names the environment after the build's update channel", () => {
  expect(sentryEnvironment("preview")).toBe("testflight");
  expect(sentryEnvironment("production")).toBe("production");
  expect(sentryEnvironment(null)).toBe("development");
  expect(sentryEnvironment("main")).toBe("development");
});

it("cuts addresses to their host and takes bearer tokens out of text", () => {
  expect(
    scrubText(
      "Pairing failed for leve-preview://connect?server=https%3A%2F%2Fsync.example&code=123456",
    ),
  ).toBe("Pairing failed for leve-preview://connect/…");
  expect(scrubText("GET https://sync.leve.timweb.app/v1/changes?since=9 returned 401")).toBe(
    "GET https://sync.leve.timweb.app/… returned 401",
  );
  expect(scrubText("at https://user:secret@sync.example")).toBe("at https://sync.example");
  expect(scrubText("Authorization: Bearer eyJhbGciOi.payload.sig was refused")).toBe(
    "Authorization: Bearer [Filtered] was refused",
  );
  expect(scrubText("Cannot read properties of undefined")).toBe(
    "Cannot read properties of undefined",
  );
});

it("keeps where in the app it was, and drops breadcrumbs that can carry data", () => {
  expect(
    keepBreadcrumb({
      category: "navigation",
      message: "/workout/[id]",
      data: { params: { id: "w-1" } },
    }),
  ).toEqual({ category: "navigation", message: "/workout/[id]" });
  expect(keepBreadcrumb({ category: "app.lifecycle", message: "background" })).toEqual({
    category: "app.lifecycle",
    message: "background",
  });
  for (const category of ["console", "fetch", "xhr", "http", "touch", "ui.click", "sentry.event"])
    expect(keepBreadcrumb({ category, message: "Bench Press 100 kg" })).toBeNull();
  expect(keepBreadcrumb({ message: "no category" })).toBeNull();
});

it("strips an error event down to the stack, without user, request or extra data", () => {
  const scrubbed = scrubEvent({
    message: "Sync failed at https://sync.example/v1/push?token=abc",
    logentry: { message: "Saving Bench Press failed", params: ["Bench Press", 100] },
    exception: {
      values: [{ value: "Request to https://sync.example/v1/push failed: Bearer abc.def" }, {}],
    },
    breadcrumbs: [
      { category: "console", message: "workout Leg day saved" },
      { category: "navigation", message: "/settings", data: { from: "/workout/w-1" } },
    ],
    user: { id: NATIVE.installation, email: "lifter@example.com" },
    request: { url: "https://sync.example/v1/push", headers: { authorization: "Bearer abc" } },
    extra: { workout: { name: "Leg day" } },
    contexts: { device: { model: "iPhone17,1" } },
    platform: "javascript",
  });
  expect(scrubbed).toEqual({
    message: "Sync failed at https://sync.example/…",
    logentry: { message: "Saving Bench Press failed" },
    exception: {
      values: [{ value: "Request to https://sync.example/… failed: Bearer [Filtered]" }, {}],
    },
    breadcrumbs: [{ category: "navigation", message: "/settings" }],
    contexts: { device: { model: "iPhone17,1" } },
    platform: "javascript",
  });
});

it("sends nothing that stays the same for a phone, and of a problem report only the report", () => {
  const native = {
    user: { id: NATIVE.installation },
    contexts: {
      app: { app_version: "1.4.0", device_app_hash: NATIVE.appHash },
      device: { family: "iOS", model: "iPhone17,1", id: NATIVE.deviceId, free_memory: 1 },
      os: { name: "iOS", version: "27.1", kernel_version: "Darwin" },
    },
    tags: { "native.tag": "x" },
  };
  expect(anonymizeEvent({ ...native, event_id: "e1" })).toEqual({
    event_id: "e1",
    contexts: {
      app: { app_version: "1.4.0" },
      device: { family: "iOS", model: "iPhone17,1", free_memory: 1 },
      os: native.contexts.os,
    },
    tags: native.tags,
  });
  const report = {
    ...native,
    type: "feedback",
    event_id: "e2",
    timestamp: 1,
    release: "app.leve@1.4.0+52",
    environment: "testflight",
    breadcrumbs: [{ category: "navigation", message: "/settings" }],
    extra: { native: 1 },
    contexts: { ...native.contexts, feedback: { message: "The timer stopped" } },
  };
  expect(anonymizeEvent(report)).toEqual({
    type: "feedback",
    event_id: "e2",
    timestamp: 1,
    release: "app.leve@1.4.0+52",
    environment: "testflight",
    contexts: {
      feedback: { message: "The timer stopped" },
      device: { family: "iOS", model: "iPhone17,1" },
      os: { name: "iOS", version: "27.1" },
    },
  });
});

describe("the Sentry client", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    sdk.init.mockClear();
    sdk.starts = true;
    sdk.sent.length = 0;
    // Sentry keeps its scopes on globalThis, past resetModules.
    getCurrentScope().setClient(undefined);
    for (const scope of [getCurrentScope(), getIsolationScope(), getGlobalScope()]) scope.clear();
    (getGlobalScope() as unknown as { _eventProcessors: unknown[] })._eventProcessors = [];
  });
  const load = () =>
    import("../src/diagnostics/sentry.native.ts") as Promise<
      typeof import("../src/diagnostics/sentry.native.ts")
    >;
  /** The items of every envelope sent, by type, once the client has sent them. */
  async function sent() {
    const { getClient } = await import("@sentry/core");
    await getClient()?.flush(2000);
    return (sdk.sent as Envelope[]).flatMap(([, items]) =>
      items.map(([header, payload]) => ({ header: header as { type: string }, payload })),
    );
  }

  it("stays off without a DSN: nothing starts, nothing is noted or sent", async () => {
    vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", "");
    const sentry = await load();
    expect(sentry.reportsEnabled).toBe(false);
    sentry.noteScreen("/settings");
    expect(sentry.sendProblemReport({ message: "Broken" })).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(await sent()).toEqual([]);
  });

  it("starts with errors only: no sessions, PII, replay or tracing, and one user for all", async () => {
    vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", euDsn);
    const sentry = await load();
    expect(sentry.reportsEnabled).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    const options = sdk.init.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options).toMatchObject({
      dsn: euDsn,
      environment: "testflight",
      sendDefaultPii: false,
      // Native sessions carry the installation ID, whatever user is set.
      enableAutoSessionTracking: false,
      // Crash reports are the point, so native crashes and app hangs stay on.
      enableNativeCrashHandling: true,
      enableAppHangTracking: true,
      enableAutoPerformanceTracing: false,
      attachScreenshot: false,
      attachViewHierarchy: false,
      enableCaptureFailedRequests: false,
      enableNetworkBreadcrumbs: false,
      enableAutoBreadcrumbTracking: false,
      enableUserInteractionBreadcrumbs: false,
    });
    for (const key of [
      "tracesSampleRate",
      "tracesSampler",
      "profilesSampleRate",
      "replaysSessionSampleRate",
      "replaysOnErrorSampleRate",
      "enableJsHangTracking",
      "integrations",
    ])
      expect(options[key]).toBeUndefined();
    // Native crashes take the installation ID as their user when none is set.
    const { getIsolationScope: isolation } = await import("@sentry/core");
    expect(isolation().getUser()).toEqual({ id: "anonymous" });
  });

  it("sends an error without the user, the device's IDs or what the app holds", async () => {
    vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", euDsn);
    const sentry = await load();
    const Sentry = await import("@sentry/react-native");
    sentry.noteScreen("/workout/[id]");
    Sentry.addBreadcrumb({ category: "console", message: "Saved Leg day" });
    Sentry.captureException(new Error("Push to https://sync.example/v1/push?code=123456 failed"));
    const items = await sent();
    expect(items.map(({ header }) => header.type)).toEqual(["event"]);
    const event = items[0]?.payload as ErrorEvent;
    expect(event.exception?.values?.[0]?.value).toBe("Push to https://sync.example/… failed");
    expect(event.user).toBeUndefined();
    expect(event.extra).toBeUndefined();
    expect(event.breadcrumbs?.map(({ category, message }) => ({ category, message }))).toEqual([
      { category: "navigation", message: "/workout/[id]" },
    ]);
    expect(event.contexts?.app).toEqual({ app_version: "1.4.0", app_build: "52" });
    expect(event.contexts?.device).not.toHaveProperty("id");
    expect(event.contexts?.device).toMatchObject({ model: "iPhone17,1" });
    const wire = JSON.stringify(sdk.sent);
    for (const id of [NATIVE.installation, NATIVE.appHash, NATIVE.deviceId]) {
      expect(wire).not.toContain(id);
    }
  });

  it("sends a problem report with only what was written, the build, the phone and the screenshot", async () => {
    vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", euDsn);
    const sentry = await load();
    sentry.noteScreen("/settings");
    const picture = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    expect(
      sentry.sendProblemReport({
        message: "The timer stopped after I locked the phone.",
        email: "lifter@example.com",
        screenshot: picture,
      }),
    ).toBe(true);
    const items = await sent();
    expect(items.map(({ header }) => header.type)).toEqual(["feedback", "attachment"]);
    const report = items[0]?.payload as ErrorEvent;
    expect(Object.keys(report).sort()).toEqual(
      ["contexts", "environment", "event_id", "level", "sdk", "timestamp", "type"].sort(),
    );
    expect(report.contexts).toEqual({
      feedback: expect.objectContaining({
        message: "The timer stopped after I locked the phone.",
        contact_email: "lifter@example.com",
      }),
      device: { family: "iOS", model: "iPhone17,1" },
      os: { name: "iOS", version: "27.1" },
      // Sentry adds the trace after every processor: random IDs for this run of the app.
      trace: { trace_id: expect.stringMatching(/^[0-9a-f]{32}$/), span_id: expect.any(String) },
    });
    expect(items[1]?.header).toMatchObject({
      filename: "screenshot.jpg",
      content_type: "image/jpeg",
    });
    expect(Array.from((items[1]?.payload ?? []) as Uint8Array)).toEqual([...picture]);
    const wire = JSON.stringify(sdk.sent);
    for (const id of [
      NATIVE.installation,
      NATIVE.appHash,
      NATIVE.deviceId,
      "Leg day",
      "native.tag",
    ]) {
      expect(wire).not.toContain(id);
    }

    // Without a screenshot, nothing is attached.
    sdk.sent.length = 0;
    expect(sentry.sendProblemReport({ message: "Chart blank" })).toBe(true);
    expect((await sent()).map(({ header }) => header.type)).toEqual(["feedback"]);
  });

  it("says a report wasn't sent when the SDK didn't start, though Sentry would hand out an ID", async () => {
    vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", euDsn);
    sdk.starts = false;
    const sentry = await load();
    expect(sentry.reportsEnabled).toBe(true);
    expect(sentry.sendProblemReport({ message: "Broken" })).toBe(false);
    expect(await sent()).toEqual([]);
  });
});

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

it("loads Sentry's SDK only on phones, so the web bundle and its demo leave it out", () => {
  const users = sources().filter((file) =>
    /["']@sentry\/react-native["']/.test(readFileSync(join(app, file), "utf8")),
  );
  expect(users).toEqual(["src/diagnostics/sentry.native.ts"]);
  // Imported without an extension, so Metro picks sentry.native.ts on phones and sentry.ts on the web.
  const specifiers = (file: string) =>
    [
      ...readFileSync(join(app, file), "utf8").matchAll(/from ["']([^"']*\/sentry[^"'/]*)["']/g),
    ].map((match) => match[1]);
  const importers = sources().filter((file) => specifiers(file).length > 0);
  expect(importers.sort()).toEqual(["app/settings.tsx", "src/diagnostics/diagnostics.native.tsx"]);
  for (const file of importers)
    for (const specifier of specifiers(file)) expect(specifier).toMatch(/\/sentry$/);
});

it("traces the number pad in no build, so no build records touches", () => {
  // Every padTrace call does nothing until a sink is set, and the touch recorder records nothing
  // until it is started; no build sets one since diagnostics stopped going to PostHog.
  const setters = sources().filter((file) =>
    /\bsetPadTraceSink\(/.test(readFileSync(join(app, file), "utf8")),
  );
  expect(setters).toEqual(["src/diagnostics/pad-trace.ts"]);
  const recorders = sources().filter((file) =>
    readFileSync(join(app, file), "utf8").includes('"LeveTouchTrace"'),
  );
  expect(recorders).toEqual([]);
});

it("carries no PostHog: no package, key or code", () => {
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  expect(Object.keys(dependencies).filter((name) => /posthog/i.test(name))).toEqual([]);
  for (const profile of Object.values(profiles) as { env?: Record<string, string> }[])
    expect(Object.keys(profile.env ?? {}).filter((key) => /posthog/i.test(key))).toEqual([]);
  const users = sources().filter((file) => /posthog/i.test(readFileSync(join(app, file), "utf8")));
  // Only the pad trace's note on where its events used to go names it.
  expect(users).toEqual(["src/diagnostics/pad-trace.ts"]);
});

it("gives TestFlight and App Store builds the DSN slot, and development builds none", () => {
  for (const name of ["preview", "production"]) {
    const dsn = profiles[name].env.EXPO_PUBLIC_SENTRY_DSN;
    expect(typeof dsn).toBe("string");
    // Empty until the infra repo has made the projects; then only an EU DSN.
    expect(dsn === "" || sentryDsn(dsn) === dsn).toBe(true);
  }
  expect(profiles.development.env.EXPO_PUBLIC_SENTRY_DSN).toBeUndefined();
});

it("never uploads from Xcode or Gradle, which would fail a build without a token", () => {
  const config = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8")).expo;
  const options = (name: string) =>
    config.plugins.find((entry: unknown) => Array.isArray(entry) && entry[0] === name)?.[1];
  // The publish jobs upload source maps and symbols (scripts/upload-to-sentry.cjs).
  expect(options("@sentry/react-native/expo")).toEqual({
    url: "https://de.sentry.io/",
    organization: "lightwork-studio",
    project: "leve",
    disableAutoUpload: true,
  });
});

it("asks for no photo, camera or microphone access, and keeps the picker's purpose string", () => {
  const config = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8")).expo;
  const picker = config.plugins.find(
    (entry: unknown) => Array.isArray(entry) && entry[0] === "expo-image-picker",
  )?.[1];
  // The system photo picker needs no permission. The string stays for App Store Connect, which looks
  // for one when the binary can ask; false for camera or microphone would strip any library's.
  expect(picker).toEqual({
    photosPermission: "Leve opens your photos only when you add a screenshot to a problem report.",
  });
  expect(config.android.blockedPermissions).toEqual(
    expect.arrayContaining(["android.permission.CAMERA", "android.permission.RECORD_AUDIO"]),
  );
});
