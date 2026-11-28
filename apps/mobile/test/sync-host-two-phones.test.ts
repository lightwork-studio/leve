// @vitest-environment happy-dom
/// <reference lib="dom" />
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonObject } from "@leve/contract";
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createNodeSqliteEngine } from "@leve/storage/node";
import { ServerStorage } from "@leve/storage/server";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { SyncClient } from "@leve/sync";
import { SyncService, serviceTransport } from "@leve/sync/server";
import { act, createElement as h, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetDevicePreferences } from "../src/data/device-preference-store.ts";
import { beginWorkout } from "../src/data/workout-actions.ts";
import { noteWorkoutHere } from "../src/data/workout-here.ts";
import { chooseBuiltInServer, forgetServerChoice } from "../src/sync/own-server-store.ts";
import { turnSyncOff } from "../src/sync/sync-destination.ts";
import { SyncHost } from "../src/sync/sync-host.tsx";
import { useSyncNote } from "../src/sync/sync-note.tsx";
import {
  accountBeingDeleted,
  setAccountBeingDeleted,
  setSignedOutOnPurpose,
  setSyncPaused,
} from "../src/sync/sync-preferences.ts";
import { clerk } from "./support/clerk-expo.ts";
import { files } from "./support/expo-file-system.ts";
import { keychain } from "./support/expo-secure-store.ts";

/*
 * The conflict popup on a real phone store, made by two phones syncing one account through a real
 * sync service. Regression: a workout started on the other phone syncs here and runs here too, and
 * every question (the conflict popup included) used to wait for it to end, with nothing said.
 */

vi.mock("../src/data/ids.ts", () => {
  let id = 0;
  return { newId: () => `id-${++id}` };
});
// Syncing is driven by the test; the host's own session does nothing.
vi.mock("../src/sync/sync-session.ts", () => ({
  unsyncedChanges: () => 0,
  SyncSession: class {
    start() {}
    stop() {}
    setForeground() {}
    nudge() {}
  },
}));
const route = vi.hoisted(() => ({ path: "/" }));
vi.mock("expo-router", () => ({
  router: { push: () => {} },
  usePathname: () => route.path,
}));
vi.mock("../src/sync/sync-config.ts", () => ({
  syncEnabled: () => true,
  syncServerUrl: "https://sync.test",
  builtInServerConfigured: () => true,
  ownServerAvailable: () => false,
}));
const shown = vi.hoisted(() => ({ store: null as unknown, version: 1 }));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({
    store: shown.store,
    version: shown.version,
    change: (fn: (store: unknown) => unknown) => fn(shown.store),
    reset: async () => true,
    exportData: async () => {},
  }),
}));
vi.mock("react-native", async () => {
  const web = await vi.importActual<Record<string, unknown>>("react-native-web");
  return {
    ...web,
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  };
});
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: () => {}, select: () => {}, warning: () => {}, success: () => {} },
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    createAnimatedComponent: (component: unknown) => component,
    View: ({ children }: { children?: ReactNode }) => children ?? null,
  },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
  withSpring: (value: number) => value,
  useReducedMotion: () => false,
  interpolateColor: () => "#000",
}));
vi.mock("react-native-svg", () => ({
  default: "svg",
  Path: "path",
  Circle: "circle",
  Line: "line",
  Polyline: "polyline",
  Rect: "rect",
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../src/ui/motion.ts", () => ({
  emphasised: undefined,
  pressScale: 1,
  spring: {},
  fade: undefined,
}));
vi.mock("../src/ui/enter.tsx", () => ({
  Enter: ({ children, ...props }: { children?: ReactNode; role?: string }) =>
    h("div", { role: props.role }, children),
}));

const SQL = await initSqlJs();
let directory: string;
let storage: ServerStorage;
let service: SyncService;
let ids = 0;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  directory = mkdtempSync(join(tmpdir(), "leve-sync-host-"));
  storage = new ServerStorage({ engine: createNodeSqliteEngine(), directory, appVersion: "test" });
  service = new SyncService({ storage });
  files.clear();
  forgetDevicePreferences();
  keychain.reset();
  forgetServerChoice();
  clerk.reset();
  clerk.signedIn = true;
  route.path = "/";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  await storage.close();
  rmSync(directory, { recursive: true, force: true });
});

async function phone(name: string) {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: `/${name}.db`,
    appVersion: "test",
    randomId: () => `${name}-${++ids}`,
  });
  const client = new SyncClient({
    store,
    transport: (path, body) => serviceTransport(service, "user_1")(path, body),
    server: "https://sync.test",
    account: "user_1",
    app: name,
  });
  const sync = async () => expect((await client.sync()).state).toBe("synced");
  return { store, sync };
}

function exercise(
  id: string,
  exerciseId: string,
  exerciseName: string,
  loads: number[],
  restSeconds = 90,
) {
  return {
    id,
    exerciseId,
    exerciseName,
    exerciseType: "weight_reps",
    supersetId: null,
    restSeconds,
    useRepRange: false,
    sets: loads.map((weightKg, index) => ({
      id: `${id}-s${index + 1}`,
      type: "normal",
      weightKg,
      reps: 8,
      repRangeMin: null,
      repRangeMax: null,
      durationSeconds: null,
      distanceMeters: null,
      count: null,
      rpe: null,
    })),
  };
}

const routine = (bench: number[], squat?: number[], benchRest = 90): JsonObject => ({
  title: "Test Routine A",
  folderId: null,
  position: 1,
  effortScale: "rpe",
  exercises: [
    exercise("x1", "bench-press-barbell", "Bench Press", bench, benchRest),
    ...(squat ? [exercise("x2", "squat-barbell", "Squat", squat)] : []),
  ],
});

async function show(store: DeviceStore) {
  shown.store = store;
  shown.version += 1;
  await act(async () => root.render(h("div", null, h(SyncHost), h(NoteDetails))));
}
/** The whole note, as its details say it: the line on screen shows only its label and why. */
function NoteDetails() {
  const note = useSyncNote();
  return note ? h("output", null, note.message) : null;
}

const screen = () => document.body.textContent ?? "";

it("keeps the original account's pending work out of a new account after an unanswered deletion", async () => {
  const { store, sync } = await phone("original");
  store.put("routine", "r1", routine([30]));
  await sync();
  store.put("routine", "r1", routine([40]));
  setAccountBeingDeleted("user_1");
  await show(store);

  await act(async () => turnSyncOff());
  expect(clerk.signedIn).toBe(false);
  expect(accountBeingDeleted()).toBe("user_1");

  clerk.userId = "user_2";
  clerk.signedIn = true;
  await act(async () => {
    chooseBuiltInServer(store.syncState());
    setSignedOutOnPurpose(false);
    setSyncPaused(false);
  });
  expect(store.syncState().account).toBe("user_1");

  // Drive a real session as the new account against an empty server account.
  const { SyncSession } = await vi.importActual<typeof import("../src/sync/sync-session.ts")>(
    "../src/sync/sync-session.ts",
  );
  const requests: string[] = [];
  const next = new SyncSession({
    store,
    account: "user_2",
    server: "https://sync.test",
    app: "test",
    token: async () => "new-test-session",
    connect: () => (path, body) => {
      requests.push(path);
      return serviceTransport(service, "user_2")(path, body);
    },
    onStatus() {},
    onStoreChanged() {},
    startOver() {
      throw Error("pending work needs an explicit decision");
    },
  });
  try {
    next.start();
    expect(next.status.prompt).toEqual({ kind: "switch", reason: "account" });
    expect(requests).toEqual([]);
  } finally {
    next.stop();
  }

  // The next account's session going away still says nothing about the original deletion.
  clerk.signedIn = false;
  forgetDevicePreferences();
  await show(store);
  expect(accountBeingDeleted()).toBe("user_1");
  expect(store.syncState().account).toBe("user_1");
  expect(store.get("routine", "r1")).toMatchObject({ status: "pending", content: routine([40]) });
});

it("syncs independent routine exercise changes together without a popup", async () => {
  const a = await phone("a");
  const b = await phone("b");
  a.store.put("routine", "r1", routine([30], [60]));
  await a.sync();
  await b.sync();

  a.store.put("routine", "r1", routine([35], [60]));
  b.store.put("routine", "r1", routine([30], [70]));
  await a.sync();
  await b.sync();
  await a.sync();

  await show(b.store);
  expect(screen()).toBe("");
  for (const { store } of [a, b]) {
    expect(store.get("routine", "r1")).toMatchObject({
      status: "synced",
      content: routine([35], [70]),
    });
  }
});

it.each([
  { side: "On this phone", mine: [60], theirs: [70], bench: [55], rest: 120 },
  { side: "In your account", mine: [70], theirs: [60], bench: [35], rest: 90 },
])(
  "keeps the independent squat edit when choosing $side for bench",
  async ({ side, mine, theirs, bench, rest }) => {
    const a = await phone("a");
    const b = await phone("b");
    a.store.put("routine", "r1", routine([30], [60]));
    await a.sync();
    await b.sync();

    a.store.put("routine", "r1", routine([35], theirs));
    b.store.put("routine", "r1", routine([55], mine, 120));
    await a.sync();
    await b.sync();
    await show(b.store);

    expect(screen()).toContain("Both choices keep independent exercise edits");
    expect(screen()).toContain("Bench Press");
    expect(screen()).toContain("Bench Press · Rest");
    expect(screen()).not.toContain("Squat");
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]')).find(
      (choice) => choice.getAttribute("aria-label")?.startsWith(side),
    );
    if (!option) throw new Error(`Missing ${side} choice`);
    await act(async () => option.click());
    const confirm = Array.from(
      document.querySelectorAll<HTMLElement>('button, [role="button"]'),
    ).find((button) => button.textContent === "Keep this version");
    if (!confirm) throw new Error("Missing confirm button");
    await act(async () => confirm.click());

    await b.sync();
    await a.sync();
    await show(b.store);
    expect(screen()).toBe("");
    for (const { store } of [a, b]) {
      expect(store.get("routine", "r1")).toMatchObject({
        status: "synced",
        content: routine(bench, [70], rest),
      });
    }
  },
);

it("asks about a routine changed on both phones while a workout started on the other one runs", async () => {
  const a = await phone("a");
  const b = await phone("b");
  a.store.put("routine", "r1", routine([30, 35, 40]));
  await a.sync();
  await b.sync();
  // Open on this phone, with no workout running.
  await show(b.store);
  expect(screen()).toBe("");

  // The other phone starts a workout from the routine; it syncs here and runs here too.
  const running = beginWorkout(a.store, "r1");
  await a.sync();
  await b.sync();
  expect(b.store.activeWorkout()?.id).toBe(running);

  // Both phones change the routine before they sync.
  a.store.put("routine", "r1", routine([30, 35, 40].map((load) => load + 5)));
  b.store.put("routine", "r1", routine([55, 55, 55]));
  await a.sync();
  await b.sync();
  expect(b.store.get("routine", "r1")?.status).toBe("conflict");

  await show(b.store);
  expect(screen()).toContain("Changed in two places");
  expect(screen()).toContain("Test Routine A");
  expect(screen()).not.toContain("once this workout ends");
});

it("holds the popup back while that workout is logged on this phone, says so, and asks once it ends", async () => {
  const a = await phone("a");
  const b = await phone("b");
  a.store.put("routine", "r1", routine([30, 35, 40]));
  await a.sync();
  await b.sync();
  const running = beginWorkout(a.store, "r1");
  await a.sync();
  await b.sync();
  a.store.put("routine", "r1", routine([35, 40, 45]));
  b.store.put("routine", "r1", routine([55, 55, 55]));
  await a.sync();
  await b.sync();

  // Logged on this phone too (any write to the workout in progress goes through the app's change).
  noteWorkoutHere(b.store);
  await show(b.store);
  expect(screen()).not.toContain("Changed in two places");
  expect(screen()).toContain("Sync has a question for you. It comes up once this workout ends.");

  // Finished (on the other phone): the popup comes up as soon as this phone hears of it.
  const workout = a.store.get("workout", running)?.content;
  if (!workout) throw Error("Missing the running workout");
  a.store.put("workout", running, { ...workout, endedAt: new Date().toISOString() });
  await a.sync();
  await b.sync();
  expect(b.store.activeWorkout()).toBeNull();
  await show(b.store);
  expect(screen()).toContain("Changed in two places");
});

it("takes a workout already running when this version first opens as this phone's, and says a question waits", async () => {
  const a = await phone("a");
  const b = await phone("b");
  a.store.put("routine", "r1", routine([30, 35, 40]));
  await a.sync();
  await b.sync();
  beginWorkout(a.store, "r1");
  await a.sync();
  await b.sync();
  a.store.put("routine", "r1", routine([35, 40, 45]));
  b.store.put("routine", "r1", routine([55, 55, 55]));
  await a.sync();
  await b.sync();
  // Nothing noted yet (this version just arrived): it may be logged here, so it isn't covered.
  await show(b.store);
  expect(screen()).not.toContain("Changed in two places");
  expect(screen()).toContain("It comes up once this workout ends.");
});
