// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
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
  LEVE_HOSTS,
  OWN_ERRORS,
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
        culture: { timezone: "Europe/Berlin", locale: "de_DE" },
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
const require = createRequire(import.meta.url);
const { getConfig } = require("expo/config");
const { compileModsAsync } = require("expo/config-plugins");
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
  expect(scrubText("at https://user:secret@sync.example")).toBe("at https://[host]");
  expect(scrubText("Authorization: Bearer eyJhbGciOi.payload.sig was refused")).toBe(
    "Authorization: Bearer [Filtered] was refused",
  );
  expect(scrubText("Cannot read properties of undefined")).toBe(
    "Cannot read properties of undefined",
  );
});

it("hides the name of any server that isn't one of Leve's own, with or without a scheme", () => {
  const selfHosted = "homebox.tail1234.ts.net";
  for (const [text, scrubbed] of [
    [`Push to https://${selfHosted}:8787/v1/push failed`, "Push to https://[host]/… failed"],
    [`wss://${selfHosted}/live closed`, "wss://[host]/… closed"],
    [`getaddrinfo ENOTFOUND ${selfHosted}`, "getaddrinfo ENOTFOUND [host]"],
    [`Can't reach ${selfHosted}:8787/v1/pair/ABC123.`, "Can't reach [host]/…"],
    [`Server ${selfHosted.toUpperCase()} refused`, "Server [host] refused"],
    ["connect ECONNREFUSED 192.168.1.20:8787", "connect ECONNREFUSED [host]"],
    ["Sent to lifter@mail.example.de", "Sent to [email]"],
    ["https://homebox:8787/v1 timed out", "https://[host]/… timed out"],
  ] as const) {
    expect(scrubText(text)).toBe(scrubbed);
    expect(scrubText(text)).not.toMatch(/homebox|tail1234|192\.168|mail\.example/i);
  }
  // Leve's own servers stay recognisable, and so do the app's links, paths and code.
  expect(scrubText("hevy.leve.timweb.app/import returned 500")).toBe(
    "hevy.leve.timweb.app/… returned 500",
  );
  expect(scrubText("leve://connect?code=123456")).toBe("leve://connect/…");
  for (const text of [
    "at /private/var/containers/Bundle/Application/X/Leve.app/main.jsbundle:1:2",
    "undefined is not an object (evaluating 'workout.sets.length')",
    "Leve 0.1.0 (12)",
  ])
    expect(scrubText(text)).toBe(text);
});

it("hides the app's folder IDs, email addresses, servers on any domain with a port and secrets", () => {
  const install = "4F8E2A1C-6B3D-4E5F-9A7B-1C2D3E4F5A6B";
  for (const [text, scrubbed] of [
    [
      `at /private/var/containers/Bundle/Application/${install}/Leve.app/main.jsbundle:1:2`,
      "at /private/var/containers/Bundle/Application/[id]/Leve.app/main.jsbundle:1:2",
    ],
    [
      `open /var/mobile/Containers/Data/Application/${install}/Library/leve.db failed`,
      "open /var/mobile/Containers/Data/Application/[id]/Library/leve.db failed",
    ],
    [
      `/var/mobile/Containers/Shared/AppGroup/${install.toLowerCase()}/widget.json`,
      "/var/mobile/Containers/Shared/AppGroup/[id]/widget.json",
    ],
    ["Contact first.last+leve@example.org now", "Contact [email] now"],
    ["Can't reach nas.fritz.box:8787", "Can't reach [host]"],
    ["Can't reach nas.fritz.box", "Can't reach [host]"],
    ["Can't reach printer.myhome.example:631/api", "Can't reach [host]/…"],
    ["connect ECONNREFUSED [fd7a:115c:a1e0::1]:8787", "connect ECONNREFUSED [host]"],
    ["GET https://[fd7a:115c:a1e0::1]:8787/v1 failed", "GET https://[host]/… failed"],
    [
      '{"url":"https:\\/\\/homebox.tail1234.ts.net\\/v1\\/pair?code=123456"}',
      '{"url":"https://[host]/…"}',
    ],
    [
      "pairing failed: code=123456 token=abc.def",
      "pairing failed: code=[Filtered] token=[Filtered]",
    ],
    ["Password=hunter2 key=k-1 secret=s", "Password=[Filtered] key=[Filtered] secret=[Filtered]"],
  ] as const) {
    expect(scrubText(text)).toBe(scrubbed);
  }
  // A file with its line number is no server.
  for (const text of ["at InternalBytecode.js:1:1234", "in Settings.tsx:12", "index.bundle:3:4"])
    expect(scrubText(text)).toBe(text);
});

it("allows the names of the servers Leve's builds use", () => {
  const eas = JSON.parse(
    readFileSync(fileURLToPath(new URL("../eas.json", import.meta.url)), "utf8"),
  ) as { build: Record<string, { env?: Record<string, string> }> };
  const urls = Object.values(eas.build).flatMap((profile) =>
    Object.entries(profile.env ?? {}).flatMap(([key, value]) =>
      key.endsWith("_URL") && value ? [value] : [],
    ),
  );
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) {
    const host = new URL(url).hostname;
    expect(LEVE_HOSTS.has(host)).toBe(true);
    expect(scrubText(`${url}/v1/push failed`)).toBe(`https://${host}/… failed`);
  }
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
    message: "Sync failed at https://[host]/…",
    logentry: { message: "Saving Bench Press failed" },
    exception: {
      values: [{ value: "Request to https://[host]/… failed: Bearer [Filtered]" }, {}],
    },
    breadcrumbs: [{ category: "navigation", message: "/settings" }],
    contexts: { device: { model: "iPhone17,1" } },
    platform: "javascript",
  });
});

it("keeps only the name of Leve's own errors, whose messages can quote what was typed", async () => {
  const { WorkoutActionError } = await import("../src/data/workout-actions.ts");
  const { HevyImportError } = await import("../src/data/hevy-csv.ts");
  const { HevyRoutineImportError } = await import("../src/data/hevy-routine-import.ts");
  const { SettingsError } = await import("../src/data/settings-actions.ts");
  const { ValidationError } = await import("@leve/contract");
  const errors = [
    new WorkoutActionError("Bench Press Paused, set 2: weight is too large."),
    new HevyImportError("Hevy CSV row 3 has Romanian Deadlift Tempo 3-1-1 without reps."),
    new HevyRoutineImportError("Routine Push Day (Marta) has no exercises."),
    new SettingsError("Rest of 99:99 for Sumo Squat is too long."),
    new ValidationError("workout Leg day", []),
  ];
  // The names are set in code, so a minified build keeps them.
  expect(errors.map((error) => error.name).sort()).toEqual([...OWN_ERRORS].sort());
  const scrubbed = scrubEvent({
    exception: {
      values: [
        ...errors.map((error) => ({ type: error.name, value: error.message })),
        { type: "TypeError", value: "Cannot read properties of undefined (reading 'sets')" },
      ],
    },
  });
  expect(scrubbed.exception?.values?.map(({ value }) => value)).toEqual([
    ...errors.map((error) => error.name),
    "Cannot read properties of undefined (reading 'sets')",
  ]);
});

it("sends nothing that stays the same for a phone, and of a problem report only the report", () => {
  const native = {
    user: { id: NATIVE.installation },
    contexts: {
      app: { app_version: "1.4.0", device_app_hash: NATIVE.appHash },
      device: { family: "iOS", model: "iPhone17,1", id: NATIVE.deviceId, free_memory: 1 },
      os: { name: "iOS", version: "27.1", kernel_version: "Darwin" },
      culture: { timezone: "Europe/Berlin", locale: "de_DE" },
    },
    tags: { "native.tag": "x" },
  };
  const container = "/var/mobile/Containers/Data/Application/4F8E2A1C-6B3D-4E5F-9A7B-1C2D3E4F5A6B";
  // An update's emergency launch quotes the file it couldn't open, in the app's folder.
  expect(
    anonymizeEvent({
      contexts: {
        ota_updates: {
          channel: "preview",
          emergency_launch_reason: `Failed to open ${container}/Library/.expo-internal/updates.db`,
          nested: { list: [`at https://homebox.tail1234.ts.net/v1`] },
        },
      },
    }).contexts?.ota_updates,
  ).toEqual({
    channel: "preview",
    emergency_launch_reason:
      "Failed to open /var/mobile/Containers/Data/Application/[id]/Library/.expo-internal/updates.db",
    nested: { list: ["at https://[host]/…"] },
  });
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
    expect(event.exception?.values?.[0]?.value).toBe("Push to https://[host]/… failed");
    expect(event.user).toBeUndefined();
    expect(event.extra).toBeUndefined();
    expect(event.breadcrumbs?.map(({ category, message }) => ({ category, message }))).toEqual([
      { category: "navigation", message: "/workout/[id]" },
    ]);
    expect(event.contexts?.app).toEqual({ app_version: "1.4.0", app_build: "52" });
    expect(event.contexts?.device).not.toHaveProperty("id");
    expect(event.contexts?.device).toMatchObject({ model: "iPhone17,1" });
    expect(event.contexts).not.toHaveProperty("culture");
    const wire = JSON.stringify(sdk.sent);
    for (const id of [NATIVE.installation, NATIVE.appHash, NATIVE.deviceId, "Europe/Berlin"]) {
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

  it("names and types a screenshot by its bytes, and sends none it can't tell", async () => {
    vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", euDsn);
    const sentry = await load();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    expect(sentry.sendProblemReport({ message: "Chart blank", screenshot: png })).toBe(true);
    expect((await sent())[1]?.header).toMatchObject({
      filename: "screenshot.png",
      content_type: "image/png",
    });
    sdk.sent.length = 0;
    // HEIC, as the picker's file of an iPhone photo would be.
    const heic = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
    expect(sentry.sendProblemReport({ message: "Chart blank", screenshot: heic })).toBe(false);
    expect(await sent()).toEqual([]);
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

it("asks for no photo, camera or microphone access, and says so where iOS shows it", async () => {
  // The plugins as prebuild runs them: the Info.plist and manifest a build gets.
  const { exp } = getConfig(app, { isModdedConfig: true });
  const { ios, android } = (
    await compileModsAsync(exp, {
      projectRoot: app,
      introspect: true,
      platforms: ["ios", "android"],
    })
  )._internal.modResults;
  // The system photo picker needs no permission, so nothing asks. The strings stay because the
  // picker's binary can ask, and App Store Connect refuses an upload without them. False would delete
  // the keys for every library, and Leve has none that wants the camera or microphone.
  expect(ios.infoPlist).toMatchObject({
    NSPhotoLibraryUsageDescription:
      "Leve opens your photos only when you add a screenshot to a problem report.",
    NSCameraUsageDescription:
      "Leve doesn't use the camera. Screenshots for a problem report come from your photos.",
    NSMicrophoneUsageDescription: "Leve doesn't use the microphone.",
  });
  expect(JSON.stringify(ios.infoPlist)).not.toContain("Allow $(PRODUCT_NAME)");
  // On Android the picker adds the microphone permission; prebuild removes these again at the end.
  const permissions = (android.manifest.manifest["uses-permission"] ?? []).map(
    (entry: { $: Record<string, string> }) => entry.$["android:name"],
  );
  expect(permissions).toContain("android.permission.RECORD_AUDIO");
  expect(exp.android.blockedPermissions).toEqual(
    expect.arrayContaining(["android.permission.CAMERA", "android.permission.RECORD_AUDIO"]),
  );
});
