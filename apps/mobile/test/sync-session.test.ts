import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createNodeSqliteEngine } from "@leve/storage/node";
import { ServerStorage } from "@leve/storage/server";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { type Transport, TransportError } from "@leve/sync";
import { SyncService, serviceTransport } from "@leve/sync/server";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entry, set, workout } from "../../../packages/sync/test/support/content.ts";
import { forgetHealth, readHealthState, turnOnHealth } from "../src/health/health-state.ts";
import {
  SyncSession,
  type SyncStatus,
  type SyncTiming,
  unsyncedChanges,
} from "../src/sync/sync-session.ts";

/* The app's sync session against a real sync service, reached through a stand-in for the Worker's
   sign-in check: a token names the account, an unknown token is refused with 401. */

vi.mock("../src/health/phone-mark", () => import("../src/health/phone-mark.ios.ts"));
const SERVER = "https://sync.test";
let directory: string;
let storage: ServerStorage;
let service: SyncService;
/** Which account each token signs in as. */
let tokens: Map<string, string>;
/** When set, every request fails as if there were no connection. */
let offline: boolean;
/** When set, the server answers update_required. */
let tooOld: boolean;
/** When set, the server answers that it is the one that needs an update. */
let serverTooOld: boolean;
/** When set, pushes are answered 429 with this Retry-After. */
let slowDown: string | null;
/** Downloads (not waits) to answer 429 with Retry-After: 1, in order: true for each refused. */
let refusePulls: boolean[];
/** When each download (not a wait) was asked for, in ms. */
let pullTimes: number[];
/** When set, the next wait for changes is answered 429 (Retry-After: 1) after this many ms. */
let refuseWaitAfter: number | null;
/** What each upload sent: "op:id" per submission. */
let uploads: string[][];
/** When set, uploads get no answer (as if the connection dropped); other requests go through. */
let dropPushes: boolean;
/** When set, the server holds no consent from the account owner and answers consent_required. */
let noConsent: boolean;
let requests: string[];
/** Called as a hello goes out, so a test can act in the middle of connecting. */
let onHello: (() => void) | null;
let holdPull: (() => Promise<void>) | null;
let sessions: SyncSession[];
let ids = 0;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "leve-app-sync-"));
  storage = new ServerStorage({
    engine: createNodeSqliteEngine(),
    directory,
    appVersion: "server-test",
  });
  service = new SyncService({ storage });
  tokens = new Map([
    ["alice-token", "alice"],
    ["bob-token", "bob"],
  ]);
  offline = false;
  tooOld = false;
  serverTooOld = false;
  slowDown = null;
  refusePulls = [];
  pullTimes = [];
  refuseWaitAfter = null;
  uploads = [];
  dropPushes = false;
  noConsent = false;
  requests = [];
  onHello = null;
  holdPull = null;
  sessions = [];
});
afterEach(async () => {
  for (const session of sessions) session.stop();
  await storage.close();
  rmSync(directory, { recursive: true, force: true });
});

const connect =
  (_server: string, headers: () => Record<string, string> | Promise<Record<string, string>>) =>
  async (path: string, body: unknown) => {
    const sent = await headers();
    if (offline) throw new TransportError("no connection");
    const account = tokens.get(sent.authorization?.replace(/^Bearer /, "") ?? "");
    if (path === "/sync/hello") onHello?.();
    // Waits for changes are marked, so tests can tell them from plain downloads.
    const waits = (body as { waitMs?: number } | null)?.waitMs ? " wait" : "";
    requests.push(`${account ?? "?"} ${path}${waits}`);
    if (!account) {
      return { status: 401, body: { error: { code: "unauthorized", message: "sign in again" } } };
    }
    if (noConsent) {
      // Only a client that says it can ask hears consent_required (see the Worker).
      if (sent["leve-consent"] !== "ask") {
        return {
          status: 426,
          body: { error: { code: "update_required", message: "update", update: "client" } },
        };
      }
      return {
        status: 403,
        body: { error: { code: "consent_required", message: "agree first" } },
      };
    }
    if (tooOld || serverTooOld) {
      const update = serverTooOld ? "server" : "client";
      return {
        status: 400,
        body: { error: { code: "update_required", message: "update", update } },
      };
    }
    if (path === "/sync/push") {
      if (dropPushes) throw new TransportError("no answer");
      const sent = (body as { submissions: { op: string; id: string }[] }).submissions;
      uploads.push(sent.map((submission) => `${submission.op}:${submission.id}`));
    }
    if (path === "/sync/pull" && waits && refuseWaitAfter !== null) {
      const after = refuseWaitAfter;
      refuseWaitAfter = null;
      await new Promise((resolve) => setTimeout(resolve, after));
      return {
        status: 429,
        body: { error: { code: "unavailable", message: "too many requests" } },
        retryAfter: "1",
      };
    }
    if (path === "/sync/pull" && !waits) {
      pullTimes.push(Date.now());
      if (refusePulls.shift()) {
        return {
          status: 429,
          body: { error: { code: "unavailable", message: "too many requests" } },
          retryAfter: "1",
        };
      }
    }
    if (slowDown !== null && path === "/sync/push") {
      return {
        status: 429,
        body: { error: { code: "unavailable", message: "too many requests" } },
        retryAfter: slowDown,
      };
    }
    const response = await serviceTransport(service, account)(path, body);
    if (path === "/sync/pull" && !waits) await holdPull?.();
    return response;
  };

async function phone(): Promise<DeviceStore> {
  return openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/phone.db",
    appVersion: "app-test",
    randomId: () => `id-${++ids}`,
  });
}

const folder = (store: DeviceStore, id: string, title: string) =>
  store.put("routine_folder", id, { title, position: 1 });

/** Another phone that already put data in the account. */
async function otherPhone(account: string, folderId: string): Promise<void> {
  const other = await phone();
  folder(other, folderId, "From the other phone");
  const session = start(other, account).session;
  await until(() => session.status.lastSynced !== null || session.status.prompt !== null);
  if (session.status.prompt?.kind === "combine") session.combine();
  await until(() => session.status.lastSynced !== null);
  session.stop();
}

function start(
  store: DeviceStore,
  account: string,
  options: {
    token?: (fresh: boolean) => Promise<string | null>;
    timing?: Partial<SyncTiming>;
    loggingHere?: () => boolean;
    server?: string;
    deletionUnsettled?: (account: string) => boolean;
  } = {},
) {
  const events = { storeChanges: 0, startedOver: 0, statuses: [] as SyncStatus[] };
  const session = new SyncSession({
    store,
    server: options.server ?? SERVER,
    account,
    app: "app-test",
    token: options.token ?? (async () => `${account}-token`),
    onStoreChanged: () => {
      events.storeChanges += 1;
    },
    onStatus: (status) => events.statuses.push(status),
    startOver: () => {
      events.startedOver += 1;
    },
    connect: connect as (server: string, headers: unknown) => Transport,
    ...(options.loggingHere ? { loggingHere: options.loggingHere } : {}),
    ...(options.deletionUnsettled ? { deletionUnsettled: options.deletionUnsettled } : {}),
    timing: {
      offline: [20],
      error: 20,
      serverUpdate: 20,
      nudge: 10,
      wait: 200,
      busy: 20,
      ...options.timing,
    },
  });
  sessions.push(session);
  session.start();
  return { session, events };
}

async function until(condition: () => boolean | Promise<boolean>, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The state of a record on the server ("live", "deleted"), or undefined when it has none. */
const serverState = async (kind: string, id: string) =>
  (await storage.account("alice")).db.get("SELECT state FROM records WHERE kind = ? AND id = ?", [
    kind,
    id,
  ])?.state;

const serverFolders = async (account: string) =>
  (await storage.account(account)).db
    .all("SELECT id FROM records WHERE kind = 'routine_folder' ORDER BY id")
    .map((row) => String(row.id));

it("connects a phone with data to an empty account without asking, and uploads it", async () => {
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  const { session } = start(store, "alice");
  await until(() => session.status.lastSynced !== null);
  expect(session.status.prompt).toBeNull();
  expect(store.syncState()).toMatchObject({ account: "alice", server: SERVER });
  expect(await serverFolders("alice")).toEqual(["f-phone"]);
});

it.each([false, true])(
  "asks before sending legacy samples to an empty account (bound: %s)",
  async (bound) => {
    const store = await phone();
    folder(store, "seed-folder-ppl", "Push · Pull · Legs");
    folder(store, "f-phone", "My routines");
    if (bound) store.bindAccount(SERVER, "alice");
    const { session } = start(store, "alice");
    await until(() => session.status.prompt !== null);
    expect(session.status.prompt).toEqual({ kind: "combine", sampleData: true });
    expect(store.syncState().account).toBe(bound ? "alice" : null);
    expect(await serverFolders("alice")).toEqual([]);
    expect(store.get("routine_folder", "f-phone")).not.toBeNull();

    session.combine();
    await until(() => session.status.lastSynced !== null);
    expect(await serverFolders("alice")).toEqual(["f-phone", "seed-folder-ppl"]);
    session.stop();
    const resumed = start(store, "alice").session;
    await until(() => resumed.status.lastSynced !== null);
    expect(resumed.status.prompt).toBeNull();
  },
);

it("downloads an account onto an empty phone without asking", async () => {
  await otherPhone("alice", "f-other");
  const store = await phone();
  const { session, events } = start(store, "alice");
  await until(() => session.status.lastSynced !== null);
  expect(session.status.prompt).toBeNull();
  expect(store.get("routine_folder", "f-other")).toMatchObject({ status: "synced" });
  expect(events.storeChanges).toBe(1);
});

it("ignores a regular pull that is about to apply when sync stops, and downloads it on resume", async () => {
  await otherPhone("alice", "f-other");
  const store = await phone();
  let pullPending = false;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  holdPull = () => {
    pullPending = true;
    return held;
  };
  const { session, events } = start(store, "alice");
  await until(() => pullPending);
  holdPull = null;
  release();
  // The transport accepts the reply, but the client has not yet applied it.
  await Promise.resolve();
  await Promise.resolve();
  session.stop();
  // Let the stopped transport deliver its reply before opening a fresh session.
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(store.get("routine_folder", "f-other")).toBeNull();
  expect(events.storeChanges).toBe(0);

  const resumed = start(store, "alice").session;
  await until(() => resumed.status.lastSynced !== null);
  expect(store.get("routine_folder", "f-other")).toMatchObject({ status: "synced" });
});

it("does not bind an empty phone when sync stops before its first request", async () => {
  const store = await phone();
  const { session } = start(store, "alice");
  session.stop();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(store.syncState()).toMatchObject({ account: null, server: null });
  expect(requests).toEqual([]);
});

it("asks before combining a phone's data with an account that has data, and combines on yes", async () => {
  await otherPhone("alice", "f-other");
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  const { session } = start(store, "alice");
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "combine" });
  // Asking changed nothing on either side.
  expect(store.syncState()).toMatchObject({ account: null, server: null });
  expect(await serverFolders("alice")).toEqual(["f-other"]);

  session.combine();
  await until(() => session.status.lastSynced !== null);
  expect(await serverFolders("alice")).toEqual(["f-other", "f-phone"]);
  expect(store.get("routine_folder", "f-other")).toMatchObject({ status: "synced" });
  expect(store.syncState().account).toBe("alice");
});

it("replaces the phone's data on request instead, without sending any of it", async () => {
  await otherPhone("alice", "f-other");
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  const { session, events } = start(store, "alice");
  await until(() => session.status.prompt !== null);
  session.replaceLocalData();
  expect(events.startedOver).toBe(1);
  expect(await serverFolders("alice")).toEqual(["f-other"]);
});

it("moves to another account at once when everything synced", async () => {
  const store = await phone();
  folder(store, "f-alice", "Alice's");
  const alice = start(store, "alice").session;
  await until(() => alice.status.lastSynced !== null);
  alice.stop();

  const { session, events } = start(store, "bob");
  await until(() => events.startedOver > 0);
  expect(session.status.prompt).toBeNull();
  expect(await serverFolders("bob")).toEqual([]);
});

it("asks before deleting another account's unsynced changes, and sends none of them", async () => {
  const store = await phone();
  folder(store, "f-alice", "Alice's");
  const alice = start(store, "alice").session;
  await until(() => alice.status.lastSynced !== null);
  alice.stop();
  folder(store, "f-alice", "Alice's, edited");
  folder(store, "f-alice-2", "Alice's second");

  const { session, events } = start(store, "bob");
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "switch", reason: "account" });
  expect(unsyncedChanges(store)).toBe(2);
  expect(events.startedOver).toBe(0);
  expect(await serverFolders("bob")).toEqual([]);
  expect(requests.filter((line) => line.startsWith("bob"))).toEqual([]);

  session.replaceLocalData();
  expect(events.startedOver).toBe(1);
});

it("never takes a workout in progress away, even when all of it synced", async () => {
  const store = await phone();
  store.put("workout", "w-live", {
    title: "Push",
    startedAt: "2026-11-25T08:00:00.000Z",
    endedAt: null,
  });
  const alice = start(store, "alice").session;
  await until(() => store.get("workout", "w-live")?.status === "synced");
  alice.stop();

  const { session, events } = start(store, "bob");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(events.startedOver).toBe(0);
  expect(session.status.prompt).toBeNull();
  expect(requests.filter((line) => line.startsWith("bob"))).toEqual([]);

  store.put("workout", "w-live", {
    title: "Push",
    startedAt: "2026-11-25T08:00:00.000Z",
    endedAt: "2026-11-25T09:00:00.000Z",
  });
  // The finished workout hasn't synced: now it asks.
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "switch", reason: "account" });
});

it("doesn't hold a switch back for a workout logged on another phone", async () => {
  const store = await phone();
  store.put("workout", "w-live", {
    title: "Push",
    startedAt: "2026-11-25T08:00:00.000Z",
    endedAt: null,
  });
  const alice = start(store, "alice").session;
  await until(() => store.get("workout", "w-live")?.status === "synced");
  alice.stop();

  // Running on another of Alice's phones, not logged here: everything here is in her account.
  const free = start(store, "bob", { loggingHere: () => false });
  await until(() => free.events.startedOver > 0);
  free.session.stop();

  // Logged here: held back, and the status says so, so the app can say a question waits.
  let logging = true;
  const held = start(store, "bob", { loggingHere: () => logging });
  await until(() => held.session.status.heldForWorkout === true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(held.events.startedOver).toBe(0);
  expect(requests.filter((line) => line.startsWith("bob"))).toEqual([]);
  logging = false;
  await until(() => held.events.startedOver > 0);
  expect(held.session.status.heldForWorkout).toBe(false);
});

it("sends nothing more once stopped, even from a sync already under way", async () => {
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = 0;
  const { session } = start(store, "alice", {
    token: async () => {
      asked += 1;
      // The second request (connecting, after the probe) waits for its token while it stops.
      if (asked === 2) await held;
      return "alice-token";
    },
  });
  await until(() => asked === 2);
  session.stop();
  release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(requests).toEqual(["alice /sync/hello"]);
  expect(store.get("routine_folder", "f-phone")).toMatchObject({ status: "pending" });
});

it("stays quiet while offline, and catches up once the connection is back", async () => {
  const store = await phone();
  offline = true;
  folder(store, "f-phone", "On the phone");
  const { session } = start(store, "alice");
  await until(() => session.status.failingSince !== null);
  expect(session.status.prompt).toBeNull();
  offline = false;
  await until(() => session.status.lastSynced !== null);
  expect(session.status).toMatchObject({ prompt: null, failingSince: null });
  expect(await serverFolders("alice")).toEqual(["f-phone"]);
});

it("tries a fresh token once before asking to sign in again, and resumes after", async () => {
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  const asked: boolean[] = [];
  let stale = true;
  const { session } = start(store, "alice", {
    token: async (fresh) => {
      asked.push(fresh);
      if (fresh) stale = false;
      return stale ? "expired" : "alice-token";
    },
  });
  await until(() => session.status.lastSynced !== null);
  expect(session.status.prompt).toBeNull();
  expect(asked).toContain(true);

  // A sign-in the server keeps refusing asks the person.
  tokens.delete("alice-token");
  folder(store, "f-phone", "Edited");
  session.nudge();
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "sign_in" });
  expect(store.get("routine_folder", "f-phone")).toMatchObject({ status: "pending" });

  tokens.set("alice-token", "alice");
  session.retry();
  await until(() => store.get("routine_folder", "f-phone")?.status === "synced");
  expect(session.status.prompt).toBeNull();
});

it("keeps a workout logged after the sign-in was revoked, and uploads all of it after signing in again", async () => {
  const store = await phone();
  store.put("workout", "w-live", workout("Full body"));
  store.put("workout_exercise", "e1", entry("w-live", "Squat"));
  store.put("workout_set", "s1", set("e1", { completedAt: "2026-11-10T18:05:00.000Z" }));
  let token = "alice-token";
  const first = start(store, "alice", { token: async () => token });
  await until(() => store.get("workout_set", "s1")?.status === "synced");

  // Mid-workout the server stops accepting the sign-in, fresh token or not.
  tokens.delete("alice-token");
  store.put(
    "workout_set",
    "s2",
    set("e1", { position: 2, completedAt: "2026-11-10T18:08:00.000Z" }),
  );
  first.session.nudge();
  await until(() => first.session.status.prompt !== null);
  expect(first.session.status.prompt).toEqual({ kind: "sign_in" });
  store.put("exercise_note", "n1", {
    exerciseId: "bench-press-barbell",
    workoutId: "w-live",
    pinned: false,
    text: "Knees out",
    createdAt: "2026-11-10T18:09:00.000Z",
  });
  store.put("workout", "w-live", workout("Full body", { endedAt: "2026-11-10T19:05:00.000Z" }));
  first.session.nudge();
  await new Promise((resolve) => setTimeout(resolve, 100));
  // Nothing went up, and nothing was lost: the session keeps asking instead of retrying quietly.
  expect(first.session.status.prompt).toEqual({ kind: "sign_in" });
  expect(await serverState("workout_set", "s2")).toBeUndefined();
  for (const [kind, id] of [
    ["workout_set", "s2"],
    ["exercise_note", "n1"],
    ["workout", "w-live"],
  ] as const) {
    expect(store.get(kind, id)?.status).toBe("pending");
  }

  // Signing in again starts a new session for the same account, with a new token.
  first.session.stop();
  tokens.set("alice-token-2", "alice");
  token = "alice-token-2";
  const second = start(store, "alice", { token: async () => token });
  await until(() => second.session.status.lastSynced !== null);
  expect(second.session.status.prompt).toBeNull();
  expect(second.events.startedOver).toBe(0);
  expect(await serverState("workout_set", "s2")).toBe("live");
  expect(await serverState("exercise_note", "n1")).toBe("live");
  const server = (await storage.account("alice")).db.get(
    "SELECT content FROM records WHERE kind = 'workout' AND id = 'w-live'",
  );
  expect(JSON.parse(String(server?.content)).endedAt).toBe("2026-11-10T19:05:00.000Z");
  expect(store.hasUnsyncedWork()).toBe(false);
});

it("tries a refused sign-in again on its own while the app is in use, however often edits come", async () => {
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  const { session, events } = start(store, "alice", { timing: { signIn: [150, 400] } });
  await until(() => store.get("routine_folder", "f-phone")?.status === "synced");

  // Refused mid-workout, with the app in front the whole time.
  tokens.delete("alice-token");
  folder(store, "f-phone", "Set 1");
  session.nudge();
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "sign_in" });
  const asked = events.statuses.length;
  const refused = requests.length;

  // Still refused: checked again on its own, keeping the question up, and edits every few
  // milliseconds (sets being logged) don't put it off.
  const logging = setInterval(() => {
    folder(store, "f-phone", `Set ${Date.now()}`);
    session.nudge();
  }, 20);
  try {
    await until(() => requests.length > refused);
    const firstCheck = Date.now();
    const checked = requests.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(session.status.prompt).toEqual({ kind: "sign_in" });
    // Refused again: the next check comes after the longer step.
    await until(() => requests.length > checked);
    expect(Date.now() - firstCheck).toBeGreaterThanOrEqual(350);
    expect(requests.slice(refused)).toEqual(["? /sync/hello", "? /sync/hello"]);
    // The question never went away in between.
    expect(events.statuses.slice(asked).every((status) => status.prompt !== null)).toBe(true);

    // The refusal passes: the next check syncs everything, with no sign-in or return to the app.
    tokens.set("alice-token", "alice");
    await until(() => session.status.prompt === null, 3_000);
  } finally {
    clearInterval(logging);
  }
  await until(() => store.get("routine_folder", "f-phone")?.status === "synced");
});

it("doesn't try a refused sign-in on its own while the app is in the back", async () => {
  const store = await phone();
  tokens.delete("alice-token");
  const { session } = start(store, "alice", { timing: { signIn: [20] } });
  await until(() => session.status.prompt !== null);
  session.setForeground(false);
  const sent = requests.length;
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(requests.length).toBe(sent);

  // Back in front: checked straight away, and on its own after that.
  session.setForeground(true);
  await until(() => requests.length > sent);
  const checked = requests.length;
  await until(() => requests.length > checked);
  expect(session.status.prompt).toEqual({ kind: "sign_in" });
});

it("tries a refused sign-in again on return to the app, keeping the question up until it works", async () => {
  const store = await phone();
  tokens.delete("alice-token");
  const { session, events } = start(store, "alice");
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "sign_in" });
  const asked = events.statuses.length;

  // Still refused: the question stays, without going away in between.
  const sent = requests.length;
  session.setForeground(true);
  await until(() => requests.length > sent);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(events.statuses.slice(asked).every((status) => status.prompt !== null)).toBe(true);

  tokens.set("alice-token", "alice");
  session.setForeground(true);
  await until(() => session.status.prompt === null);
  expect(session.status.lastSynced).not.toBeNull();
  expect(
    events.statuses.slice(asked).find((status) => status.prompt === null)?.lastSynced,
  ).not.toBeNull();
});

it("still asks before combining after a refused sign-in starts working again", async () => {
  await otherPhone("alice", "f-other");
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  tokens.delete("alice-token");
  const { session } = start(store, "alice");
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "sign_in" });

  tokens.set("alice-token", "alice");
  session.setForeground(true);
  await until(() => session.status.prompt?.kind === "combine");
  // Unanswered, the question holds everything back: nothing is tied, downloaded or sent.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(store.syncState().account).toBeNull();
  expect(store.get("routine_folder", "f-other")).toBeNull();
  session.stop();

  const again = start(store, "alice").session;
  await until(() => again.status.prompt !== null);
  expect(again.status.prompt).toEqual({ kind: "combine" });
  expect(await serverFolders("alice")).toEqual(["f-other"]);
});

it("tries a fresh token again after a combine answer, if the cached one lapsed meanwhile", async () => {
  await otherPhone("alice", "f-other");
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  let cached = "expired";
  const { session } = start(store, "alice", {
    token: async (fresh) => {
      if (fresh) cached = "alice-token";
      return cached;
    },
  });
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "combine" });
  // Answered a while later, when the cached token has lapsed.
  cached = "expired";
  session.combine();
  await until(() => session.status.prompt !== null || session.status.lastSynced !== null);
  expect(session.status.prompt).toBeNull();
  expect(await serverFolders("alice")).toEqual(["f-other", "f-phone"]);
});

it("doesn't start waiting for changes once the app went to the back while connecting", async () => {
  const store = await phone();
  folder(store, "f-phone", "On the phone");
  const { session } = start(store, "alice", { timing: { wait: 1_500 } });
  await until(() => session.status.lastSynced !== null);
  requests = [];
  onHello = () => {
    onHello = null;
    session.setForeground(false);
  };
  await until(() => requests.some((line) => line.endsWith("/sync/hello")));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(requests.filter((line) => line.endsWith(" wait"))).toEqual([]);
});

it("doesn't count a fresh-token retry that never reached the server", async () => {
  const store = await phone();
  let fresh = 0;
  // Like Clerk: a cached token until a fresh one is asked for, which is then cached.
  let cached = "expired";
  const { session } = start(store, "alice", {
    token: async (wantsFresh) => {
      if (!wantsFresh) return cached;
      fresh += 1;
      // The first fresh token can't be had (no connection); the next one works.
      if (fresh === 1) throw new Error("no connection");
      cached = "alice-token";
      return cached;
    },
  });
  await until(() => session.status.lastSynced !== null || session.status.prompt !== null);
  expect(session.status.prompt).toBeNull();
  expect(fresh).toBe(2);
});

it("asks for an update when the server no longer syncs with this version", async () => {
  const store = await phone();
  tooOld = true;
  const { session } = start(store, "alice");
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "update" });
});

it("says straight away when the server needs an update, keeps checking, and clears it once it syncs", async () => {
  const store = await phone();
  serverTooOld = true;
  const { session } = start(store, "alice");
  await until(() => session.status.serverOutdated === true);
  expect(session.status.prompt).toBeNull();
  serverTooOld = false;
  await until(() => session.status.lastSynced !== null);
  expect(session.status.serverOutdated).toBe(false);
});

it("waits as long as a server that asks to slow down says, then sends", async () => {
  const store = await phone();
  slowDown = "1";
  folder(store, "f-phone", "On the phone");
  // Without Retry-After, a failed sync here is tried again after 20 ms.
  const { session } = start(store, "alice");
  const pushes = () => requests.filter((request) => request === "alice /sync/push").length;
  await until(() => pushes() === 1);
  const refusedAt = Date.now();
  const sent = requests.length;
  // Neither coming back to the front nor a new edit sends anything before then.
  session.setForeground(false);
  session.setForeground(true);
  folder(store, "f-later", "Later");
  session.nudge();
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(requests).toHaveLength(sent);
  expect(session.status).toMatchObject({ prompt: null, lastSynced: null });
  expect(store.get("routine_folder", "f-phone")?.status).toBe("pending");
  slowDown = null;
  await until(() => session.status.lastSynced !== null);
  expect(Date.now() - refusedAt).toBeGreaterThanOrEqual(950);
  expect(await serverFolders("alice")).toEqual(["f-later", "f-phone"]);
});

it("keeps the pause a refused wait asked for, even when an edit gave the wait up", async () => {
  const store = await phone();
  // The first wait for changes is answered 429 (Retry-After: 1) only 800 ms after it was sent.
  refuseWaitAfter = 800;
  const waits = () => requests.filter((request) => request === "alice /sync/pull wait").length;
  const { session } = start(store, "alice", { timing: { wait: 10_000, nudge: 10 } });
  await until(() => waits() === 1);
  const waitSentAt = Date.now();
  // An edit gives the wait up; its upload goes straight away.
  folder(store, "f-edit", "Edited");
  session.nudge();
  await until(() => store.get("routine_folder", "f-edit")?.status === "synced", 2_000);
  expect(Date.now() - waitSentAt).toBeLessThan(800);
  // Then the given-up wait's 429 arrives. A later edit waits out the second it asked for.
  await new Promise((resolve) => setTimeout(resolve, waitSentAt + 900 - Date.now()));
  folder(store, "f-later", "Later");
  session.nudge();
  await until(() => store.get("routine_folder", "f-later")?.status === "synced", 5_000);
  expect(Date.now() - (waitSentAt + 800)).toBeGreaterThanOrEqual(900);
}, 20_000);

it("waits exactly as long as asked between pages of a large download, however often asked", async () => {
  // Another phone puts 350 folders in the account: four pages to download.
  const other = await phone();
  for (let i = 0; i < 350; i++) folder(other, `f-${String(i).padStart(3, "0")}`, `Folder ${i}`);
  const uploader = start(other, "alice").session;
  await until(() => uploader.status.lastSynced !== null, 10_000);
  uploader.stop();

  const store = await phone();
  // Every page after the first is refused once. Without Retry-After this phone would back off
  // further after each failure: 20 ms, then 50 ms, then 5 s.
  refusePulls = [false, true, false, true, false, true, false];
  pullTimes = [];
  const { session } = start(store, "alice", { timing: { offline: [20, 50, 5_000] } });
  await until(() => session.status.lastSynced !== null, 10_000);
  expect(store.list("routine_folder")).toHaveLength(350);
  // Each refused page was asked for again a second later, never sooner and never 5 s later.
  const gaps = [1, 3, 5].map((i) => (pullTimes[i + 1] as number) - (pullTimes[i] as number));
  for (const gap of gaps) {
    expect(gap).toBeGreaterThanOrEqual(950);
    expect(gap).toBeLessThan(2_500);
  }
}, 60_000);

it("sends only what can make room after an edit while the account is full", async () => {
  service = new SyncService({ storage, limits: { maxRecords: 2 } });
  const store = await phone();
  folder(store, "f-1", "Push");
  folder(store, "f-2", "Pull");
  folder(store, "f-3", "Legs");
  const { session } = start(store, "alice");
  await until(() => session.status.quotaExceeded === "records");
  await new Promise((resolve) => setTimeout(resolve, 100));
  const refused = ["f-1", "f-2", "f-3"].find(
    (id) => store.get("routine_folder", id)?.status === "pending",
  ) as string;
  const kept = ["f-1", "f-2", "f-3"].find(
    (id) => id !== refused && store.get("routine_folder", id)?.status === "synced",
  ) as string;
  // An edit to a folder the account has: only that edit goes, not the new folder again.
  uploads = [];
  folder(store, kept, "Renamed");
  session.nudge();
  await until(() => store.get("routine_folder", kept)?.status === "synced");
  expect(uploads.flat()).toEqual([`put:${kept}`]);
  expect(store.get("routine_folder", refused)?.status).toBe("pending");
  expect(session.status.quotaExceeded).toBe("records");
});

it("sends a deletion that makes room in the edit's own sync, past a refused edit below it", async () => {
  const store = await phone();
  store.put("workout", "w1", workout("Old"));
  store.put("workout_exercise", "e1", entry("w1", "Squat"));
  store.put("workout_set", "s1", set("e1"));
  store.put("workout", "w2", workout("Other"));
  const { session } = start(store, "alice");
  await until(() => session.status.lastSynced !== null);
  const usage = (await storage.account("alice")).transaction((tx) => tx.liveUsage());
  service = new SyncService({ storage, limits: { maxContentBytes: usage.bytes } });
  // The account fills up: a new folder is refused, and the app knows it is full.
  folder(store, "f-new", "New");
  session.nudge();
  await until(() => session.status.quotaExceeded === "storage");
  // A growing edit to the set goes out, but no answer comes back: it stays in flight.
  dropPushes = true;
  store.put("workout_set", "s1", set("e1", { reps: 1234 }));
  session.nudge();
  await until(() => store.get("workout_set", "s1")?.inFlight === true);
  // The person deletes the workout to make room, and the connection comes back.
  store.delete("workout", "w1");
  dropPushes = false;
  session.nudge();
  // The sync that edit starts takes the set's refusal and still sends the deletion.
  await until(async () => (await serverState("workout", "w1")) === "deleted", 3_000);
  expect(session.status.quotaExceeded).not.toBeUndefined();
});

it("tries everything again after a deletion, not after an upload that makes no room", async () => {
  service = new SyncService({ storage, limits: { maxRecords: 2 } });
  const store = await phone();
  folder(store, "f-1", "Push");
  folder(store, "f-2", "Pull");
  folder(store, "f-3", "Legs");
  const { session } = start(store, "alice", { timing: { nudge: 10 } });
  await until(() => session.status.quotaExceeded === "records");
  await new Promise((resolve) => setTimeout(resolve, 150));
  const refused = ["f-1", "f-2", "f-3"].find(
    (id) => store.get("routine_folder", id)?.status === "pending",
  ) as string;
  const kept = ["f-1", "f-2", "f-3"].filter((id) => id !== refused);
  // A longer name makes no room: the refused folder isn't sent again after it.
  uploads = [];
  folder(store, kept[0] as string, "A longer name for this folder");
  session.nudge();
  await until(() => store.get("routine_folder", kept[0] as string)?.status === "synced");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(uploads.flat()).not.toContain(`put:${refused}`);
  // A deletion makes room: everything is tried again straight away, and the refused folder fits.
  store.delete("routine_folder", kept[1] as string);
  session.nudge();
  await until(() => store.get("routine_folder", refused)?.status === "synced", 3_000);
  expect(session.status.quotaExceeded).toBeNull();
});

it("tries everything again on time while edits keep coming", async () => {
  service = new SyncService({ storage, limits: { maxRecords: 1 } });
  const store = await phone();
  folder(store, "f-1", "Push");
  folder(store, "f-2", "Pull");
  const { session } = start(store, "alice", { timing: { quota: 600, nudge: 10 } });
  await until(() => session.status.quotaExceeded === "records");
  const refused = store.get("routine_folder", "f-1")?.status === "pending" ? "f-1" : "f-2";
  const kept = refused === "f-1" ? "f-2" : "f-1";
  uploads = [];
  const started = Date.now();
  // Edits every 100 ms: each sends only what can make room, but the full retry still comes.
  for (let i = 0; Date.now() - started < 1_500; i++) {
    folder(store, kept, `Name ${i}`);
    session.nudge();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect(uploads.flat()).toContain(`put:${refused}`);
});

it("stops saying the account is full once nothing is left to upload", async () => {
  service = new SyncService({ storage, limits: { maxRecords: 1 } });
  const store = await phone();
  folder(store, "f-1", "Push");
  folder(store, "f-2", "Pull");
  const { session } = start(store, "alice");
  await until(() => session.status.quotaExceeded === "records");
  const refused = store.get("routine_folder", "f-1")?.status === "pending" ? "f-1" : "f-2";
  // The person deletes what the account had no room for; it never reached the server.
  store.delete("routine_folder", refused);
  session.nudge();
  await until(() => session.status.quotaExceeded === null, 3_000);
  expect(unsyncedChanges(store)).toBe(0);
});

it("tries a full account again now and then, and goes on once it has room", async () => {
  service = new SyncService({ storage, limits: { maxRecords: 1 } });
  const store = await phone();
  folder(store, "f-1", "Push");
  folder(store, "f-2", "Pull");
  const { session } = start(store, "alice", { timing: { quota: 800 } });
  await until(() => session.status.quotaExceeded === "records");
  const pushes = () => requests.filter((request) => request === "alice /sync/push").length;
  // Let the quick retry after the upload that got through settle first.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const before = pushes();
  // The operator raises the limit; nothing on the phone changes.
  service = new SyncService({ storage, limits: { maxRecords: 10 } });
  await until(() => session.status.quotaExceeded === null, 3_000);
  expect(pushes()).toBeGreaterThan(before);
  expect(store.get("routine_folder", "f-2")?.status).toBe("synced");
});

it("keeps changes the full account refused, says so, and sends deletions that make room", async () => {
  service = new SyncService({ storage, limits: { maxRecords: 1 } });
  const store = await phone();
  folder(store, "f-1", "Push");
  folder(store, "f-2", "Pull");
  const { session, events } = start(store, "alice");
  await until(() => session.status.quotaExceeded === "records");
  expect(session.status.prompt).toBeNull();
  expect(await serverFolders("alice")).toEqual(["f-1"]);
  // Nothing was dropped: the refused folder is still on the phone, waiting to go up.
  expect(store.get("routine_folder", "f-1")?.status).toBe("synced");
  expect(store.get("routine_folder", "f-2")).toMatchObject({
    status: "pending",
    content: { title: "Pull" },
  });
  expect(unsyncedChanges(store)).toBe(1);

  // Deleting the stored one goes up even while the account is full, and makes room for the other.
  store.delete("routine_folder", "f-1");
  session.nudge();
  await until(() => session.status.quotaExceeded === null);
  const live = (await storage.account("alice")).db
    .all("SELECT id FROM records WHERE kind = 'routine_folder' AND state = 'live'")
    .map((row) => String(row.id));
  expect(live).toEqual(["f-2"]);
  expect(store.get("routine_folder", "f-2")?.status).toBe("synced");
  expect(unsyncedChanges(store)).toBe(0);
  expect(events.statuses.some((status) => status.quotaExceeded === "records")).toBe(true);
});

it("sends an edit soon after it is made, and hears about changes made elsewhere", async () => {
  const store = await phone();
  // Waits on the server far longer than the test allows below, so only giving up the wait for the
  // edit, and the server's answer to the other phone's change, can pass it.
  const { session, events } = start(store, "alice", { timing: { wait: 10_000 } });
  await until(() => session.status.lastSynced !== null);
  await until(() => requests.at(-1) === "alice /sync/pull wait");

  // An edit while the session waits on the server for changes.
  folder(store, "f-phone", "On the phone");
  session.nudge();
  await until(() => store.get("routine_folder", "f-phone")?.status === "synced", 2_000);

  await otherPhone("alice", "f-other");
  await until(() => store.get("routine_folder", "f-other") !== null, 2_000);
  expect(events.storeChanges).toBeGreaterThan(0);
  expect(session.status.prompt).toBeNull();
});

/** Another server, here the same service under another address and account. */
const OTHER = "https://sync.home.example";

it("asks on another server even when everything synced, and brings the data along", async () => {
  const store = await phone();
  folder(store, "f-alice", "Alice's");
  const alice = start(store, "alice").session;
  await until(() => alice.status.lastSynced !== null);
  alice.stop();

  const { session, events } = start(store, "bob", { server: OTHER });
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "switch", reason: "server" });
  expect(unsyncedChanges(store)).toBe(0);
  // Nothing was deleted or sent while it asks.
  expect(events.startedOver).toBe(0);
  expect(requests.filter((line) => line.startsWith("bob"))).toEqual([]);

  session.moveLocalData();
  await until(() => session.status.lastSynced !== null);
  expect(await serverFolders("bob")).toEqual(["f-alice"]);
  // The old server keeps its copy.
  expect(await serverFolders("alice")).toEqual(["f-alice"]);
  expect(store.syncState()).toMatchObject({ server: OTHER, account: "bob" });
  expect(store.problems()).toEqual([]);
});

it("refreshes screens when an empty destination finishes reconciling a carried conflict", async () => {
  const store = await phone();
  store.bindAccount(SERVER, "alice");
  store.setNegotiated("1.0", [], "source");
  folder(store, "f-alice", "This phone's version");
  const [outgoing] = store.prepareSubmissions("1.0");
  if (!outgoing) throw new Error("expected a folder ready to upload");
  store.applyPushResults([
    {
      status: "conflict",
      submissionId: outgoing.submission.submissionId,
      reason: "exists",
      current: {
        kind: "routine_folder",
        id: "f-alice",
        state: "live",
        revision: 1,
        content: { title: "The original account's version", position: 0 },
      },
    },
  ]);

  const { session, events } = start(store, "bob", { server: OTHER });
  await until(() => session.status.prompt?.kind === "switch");
  session.moveLocalData();
  expect(events.storeChanges).toBe(1);
  expect(store.syncState().restoring).toBe(true);
  await until(() => session.status.lastSynced !== null);
  expect(events.storeChanges).toBe(2);
  expect(store.syncState().restoring).toBe(false);
  expect(store.get("routine_folder", "f-alice")?.status).toBe("conflict");
  expect(await serverFolders("bob")).toEqual([]);
});

it("still starts over on another server when the person chooses that", async () => {
  const store = await phone();
  folder(store, "f-alice", "Alice's");
  const alice = start(store, "alice").session;
  await until(() => alice.status.lastSynced !== null);
  alice.stop();

  const { session, events } = start(store, "bob", { server: OTHER });
  await until(() => session.status.prompt !== null);
  // Moving is only for another server, never for another account on the same one.
  session.replaceLocalData();
  expect(events.startedOver).toBe(1);
  expect(await serverFolders("bob")).toEqual([]);
});

describe("when another account signs in after a deletion nobody heard back about", () => {
  const deletionUnsettled = (account: string) => account === "alice";
  /** A phone whose data all synced with alice's account, then bob signs in. */
  async function bobSignsIn(edited: boolean) {
    const store = await phone();
    folder(store, "f-alice", "Alice's");
    const alice = start(store, "alice").session;
    await until(() => alice.status.lastSynced !== null);
    alice.stop();
    if (edited) folder(store, "f-alice", "Alice's, edited");
    const bob = start(store, "bob", { deletionUnsettled });
    await until(() => bob.session.status.prompt !== null || bob.events.startedOver > 0);
    return { store, ...bob };
  }

  it.each([false, true])("asks, sending and deleting nothing (unsynced: %s)", async (edited) => {
    const { store, session, events } = await bobSignsIn(edited);
    expect(session.status.prompt).toEqual({ kind: "switch", reason: "deletion" });
    expect(events.startedOver).toBe(0);
    expect(store.get("routine_folder", "f-alice")).not.toBeNull();
    expect(store.syncState()).toMatchObject({ server: SERVER, account: "alice" });
    expect(requests.filter((line) => line.startsWith("bob"))).toEqual([]);
  });

  it("adds the phone's data to the new account when the person says so", async () => {
    const { store, session } = await bobSignsIn(false);
    session.moveLocalData();
    await until(() => session.status.lastSynced !== null);
    expect(await serverFolders("bob")).toEqual(["f-alice"]);
    expect(await serverFolders("alice")).toEqual(["f-alice"]);
    expect(store.syncState()).toMatchObject({ server: SERVER, account: "bob" });
    expect(store.problems()).toEqual([]);
  });

  it("starts over only when the person says so", async () => {
    const { session, events } = await bobSignsIn(false);
    session.replaceLocalData();
    expect(events.startedOver).toBe(1);
    expect(await serverFolders("bob")).toEqual([]);
  });

  it("switches as ever when the deletion was another account's", async () => {
    const store = await phone();
    folder(store, "f-alice", "Alice's");
    const alice = start(store, "alice").session;
    await until(() => alice.status.lastSynced !== null);
    alice.stop();
    const { session, events } = start(store, "bob", {
      deletionUnsettled: (account) => account === "carol",
    });
    await until(() => events.startedOver > 0);
    expect(session.status.prompt).toBeNull();
  });
});

it("doesn't offer to move another account's data on the same server", async () => {
  const store = await phone();
  folder(store, "f-alice", "Alice's");
  const alice = start(store, "alice").session;
  await until(() => alice.status.lastSynced !== null);
  alice.stop();
  folder(store, "f-alice", "Alice's, edited");

  const { session } = start(store, "bob");
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "switch", reason: "account" });
  session.moveLocalData();
  expect(store.syncState()).toMatchObject({ server: SERVER, account: "alice" });
  expect(session.status.prompt).toEqual({ kind: "switch", reason: "account" });
});

it("keeps the phone's data as its own once its account was deleted, and asks nothing else", async () => {
  service = new SyncService({
    storage: { account: (id) => storage.account(id), deleteAccount: async () => {} },
  });
  const store = await phone();
  folder(store, "f-synced", "Synced");
  turnOnHealth();
  store.put("body_measurement", "weight", {
    takenAt: "2026-11-01T07:00:00.000Z",
    bodyweightKg: 79,
    fatPercent: null,
  });
  const { session, events } = start(store, "alice");
  await until(() => session.status.lastSynced !== null);
  expect(store.syncState().account).toBe("alice");
  store.delete("body_measurement", "weight");
  session.nudge();
  await until(() => !store.hasUnsyncedWork());

  await service.deleteAccount("alice");
  // An edit made meanwhile: the next sync hears that the account is gone.
  folder(store, "f-new", "Made after");
  session.nudge();
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "deleted" });
  expect(store.syncState()).toMatchObject({ account: null, server: null });
  expect(store.list("routine_folder").map((record) => [record.id, record.status])).toEqual([
    ["f-new", "pending"],
    ["f-synced", "pending"],
  ]);
  expect(events.storeChanges).toBeGreaterThan(0);
  // Apple Health still has to hear of what the account alone knew was deleted.
  expect(store.get("body_measurement", "weight")).toBeNull();
  expect(readHealthState()?.deleted).toEqual(["weight"]);
  forgetHealth();

  // Nothing more goes out for the deleted account.
  const sent = requests.length;
  session.nudge();
  session.setForeground(true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(requests.length).toBe(sent);
  expect(requests.at(-1)).toMatch(/^alice \/sync\//);
});

it("lets a full account be deleted, and stops saying it is full", async () => {
  const limited = new SyncService({
    storage: { account: (id) => storage.account(id), deleteAccount: async () => {} },
    limits: { maxRecords: 1 },
  });
  service = limited;
  const store = await phone();
  folder(store, "f-1", "Push");
  folder(store, "f-2", "Pull");
  const { session } = start(store, "alice");
  await until(() => session.status.quotaExceeded === "records");

  expect(await limited.deleteAccount("alice")).toEqual({ status: 200, body: { deleted: true } });
  session.nudge();
  await until(() => session.status.prompt !== null);
  expect(session.status).toMatchObject({ prompt: { kind: "deleted" }, quotaExceeded: null });
  // Both folders stay on the phone, as data that never synced.
  expect(store.list("routine_folder").map((record) => [record.id, record.status])).toEqual([
    ["f-1", "pending"],
    ["f-2", "pending"],
  ]);
});

it("asks for consent when the server holds none, keeps everything queued, and goes on once given", async () => {
  noConsent = true;
  const store = await phone();
  folder(store, "f1", "Made before agreeing");
  const { session } = start(store, "alice");
  await until(() => session.status.prompt !== null);
  expect(session.status.prompt).toEqual({ kind: "consent" });
  expect(requests).toEqual(["alice /sync/hello"]);
  expect(store.get("routine_folder", "f1")?.status).toBe("pending");

  // Nothing goes out while the question is open.
  session.nudge();
  session.setForeground(true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(requests).toEqual(["alice /sync/hello"]);

  // The server recorded the answer: the same session syncs.
  noConsent = false;
  session.consentGiven();
  await until(() => session.status.lastSynced !== null);
  expect(session.status.prompt).toBeNull();
  expect(await serverFolders("alice")).toEqual(["f1"]);
});
