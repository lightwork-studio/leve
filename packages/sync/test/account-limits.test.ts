// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { type JsonObject, jsonBytes, RATE_LIMITED_STATUS, type Submission } from "@leve/contract";
import { ServerTransaction } from "@leve/storage/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { retryAfterMs, type Transport, TransportError } from "../src/index.ts";
import { type AccountLimits, SyncService } from "../src/server/index.ts";
import { entry, STARTED, set, workout } from "./support/content.ts";
import {
  expectSynced,
  FaultyTransport,
  type Phone,
  type ServerHarness,
  World,
} from "./support/harness.ts";

/*
 * Account quotas (storage and records) on the write service, what the sync client does when one is
 * reached, and how it treats a server that asks it to slow down. Synthetic workouts throughout.
 */

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(async () => {
  await world.dispose();
});

const RELEASE = "1.0";
/** Workout content as release 1.0 sends it, padded to a size. */
const wire = (title: string): JsonObject => ({
  title,
  startedAt: STARTED,
  endedAt: null,
  routineId: null,
  initialPlan: null,
});
const create = (submissionId: string, id: string, title: string): Submission => ({
  op: "put",
  submissionId,
  kind: "workout",
  id,
  baseRevision: null,
  content: wire(title),
});

/** Pushes submissions as one request, the way a phone does. */
async function push(server: ServerHarness, submissions: Submission[], account = "alice") {
  const hello = await server.service.hello(account, { releases: [RELEASE], app: "test" });
  const lineage = (hello.body as { lineage: string }).lineage;
  return server.service.push(account, { release: RELEASE, lineage, submissions });
}

async function usage(server: ServerHarness, account = "alice") {
  const store = await server.storage.account(account);
  return store.transaction((tx) => tx.liveUsage());
}

/** A server whose account already holds `records`, then restarted with `limits`. */
async function serverHolding(
  records: Submission[],
  limits: (held: { bytes: number; records: number }) => AccountLimits,
) {
  const server = world.server();
  const reply = await push(server, records);
  expect(reply.status).toBe(200);
  for (const result of (reply.body as { results: { status: string }[] }).results) {
    expect(result.status).toBe("accepted");
  }
  const held = await usage(server);
  await server.restart({ limits: limits(held) });
  return server;
}

const quotaError = (limit: string) => ({
  status: 507,
  body: { error: { code: "quota_exceeded", limit } },
});

describe("the storage quota", () => {
  it("refuses growth past it but takes deletions and edits that shrink, and reads go on", async () => {
    const server = await serverHolding(
      [create("c1", "w-big", "x".repeat(100)), create("c2", "w-small", "Pull")],
      // Full to the byte: any growth is over.
      (held) => ({ maxContentBytes: held.bytes }),
    );
    const head = await server.head("alice");

    expect(await push(server, [create("c3", "w-new", "Legs")])).toMatchObject(
      quotaError("storage"),
    );
    expect(await server.row("alice", "workout", "w-new")).toBeUndefined();
    expect(await server.head("alice")).toBe(head);

    // Downloads still work while the account is full.
    const hello = await server.service.hello("alice", { releases: [RELEASE], app: "test" });
    const lineage = (hello.body as { lineage: string }).lineage;
    const pulled = await server.service.pull("alice", { release: RELEASE, lineage, cursor: 0 });
    expect(pulled.status).toBe(200);
    expect((pulled.body as { changes: unknown[] }).changes).toHaveLength(2);

    // An edit that shrinks the account and a deletion are both accepted.
    const big = await server.row("alice", "workout", "w-big");
    const shrink: Submission = {
      op: "put",
      submissionId: "c4",
      kind: "workout",
      id: "w-big",
      baseRevision: big?.revision ?? null,
      content: wire("Push"),
    };
    expect(await push(server, [shrink])).toMatchObject({
      status: 200,
      body: { results: [{ status: "accepted" }] },
    });
    const small = await server.row("alice", "workout", "w-small");
    const deletion: Submission = {
      op: "delete",
      submissionId: "c5",
      kind: "workout",
      id: "w-small",
      baseRevision: small?.revision ?? null,
      descendants: [],
    };
    expect(await push(server, [deletion])).toMatchObject({
      status: 200,
      body: { results: [{ status: "accepted" }] },
    });
    // Now there is room again.
    expect(await push(server, [create("c3", "w-new", "Legs")])).toMatchObject({ status: 200 });
    expect((await server.row("alice", "workout", "w-new"))?.state).toBe("live");
  });

  it("refuses an edit that grows past it, and never lets one through that a smaller one fits", async () => {
    let start = 0;
    const server = await serverHolding([create("c1", "w1", "Push")], (held) => {
      start = held.bytes;
      return { maxContentBytes: held.bytes + 10 };
    });
    const row = await server.row("alice", "workout", "w1");
    const edit = (submissionId: string, title: string): Submission => ({
      op: "put",
      submissionId,
      kind: "workout",
      id: "w1",
      baseRevision: row?.revision ?? null,
      content: wire(title),
    });
    // 11 more bytes is one too many; 10 more fits exactly.
    expect(await push(server, [edit("e1", `Push${"y".repeat(11)}`)])).toMatchObject(
      quotaError("storage"),
    );
    expect(await push(server, [edit("e2", `Push${"y".repeat(10)}`)])).toMatchObject({
      status: 200,
      body: { results: [{ status: "accepted" }] },
    });
    expect(await usage(server)).toEqual({ records: 1, bytes: start + 10 });
  });

  it("stops a request at the first refused submission and keeps the receipts before it", async () => {
    const server = await serverHolding([create("c1", "w1", "Push")], (held) => ({
      maxContentBytes: held.bytes + 200,
    }));
    const request = [create("c2", "w2", "Pull"), create("c3", "w3", "z".repeat(100))];
    const refused = await push(server, request);
    expect(refused).toMatchObject(quotaError("storage"));
    expect(refused.body).toMatchObject({ error: { decided: 1 } });
    // The first was decided and stored; the second wasn't.
    const stored = await server.row("alice", "workout", "w2");
    expect(stored?.state).toBe("live");
    expect(await server.row("alice", "workout", "w3")).toBeUndefined();
    // Resending the first alone gets its original answer.
    expect(await push(server, [request[0] as Submission])).toMatchObject({
      status: 200,
      body: { results: [{ status: "accepted", revision: stored?.revision }] },
    });
  });
});

describe("the record quota", () => {
  it("refuses a new record past it, still takes edits, and takes one again after a deletion", async () => {
    const server = await serverHolding(
      [create("c1", "w1", "Push"), create("c2", "w2", "Pull"), create("c3", "w3", "Legs")],
      () => ({ maxRecords: 3 }),
    );
    expect(await push(server, [create("c4", "w4", "Arms")])).toMatchObject(quotaError("records"));

    const w1 = await server.row("alice", "workout", "w1");
    const longer: Submission = {
      op: "put",
      submissionId: "c5",
      kind: "workout",
      id: "w1",
      baseRevision: w1?.revision ?? null,
      content: wire("Push, heavier than last week"),
    };
    expect(await push(server, [longer])).toMatchObject({ status: 200 });

    const w3 = await server.row("alice", "workout", "w3");
    const deletion: Submission = {
      op: "delete",
      submissionId: "c6",
      kind: "workout",
      id: "w3",
      baseRevision: w3?.revision ?? null,
      descendants: [],
    };
    expect(await push(server, [deletion])).toMatchObject({ status: 200 });
    expect(await push(server, [create("c4", "w4", "Arms")])).toMatchObject({ status: 200 });
    expect(await usage(server)).toMatchObject({ records: 3 });
  });

  it("lets only one of two concurrent uploads take the last free record", async () => {
    const server = await serverHolding([create("c1", "w1", "Push")], () => ({ maxRecords: 2 }));
    const [first, second] = await Promise.all([
      push(server, [create("p1", "phone-1", "From one phone")]),
      push(server, [create("p2", "phone-2", "From another")]),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 507]);
    expect((await usage(server)).records).toBe(2);
  });

  it("counts again after another writer changed the account", async () => {
    const server = await serverHolding([create("c1", "w1", "Push")], () => ({ maxRecords: 2 }));
    // This service has counted the account (1 record) and remembers it.
    expect(await push(server, [create("c2", "w2", "Pull")])).toMatchObject({ status: 200 });
    const w2 = await server.row("alice", "workout", "w2");
    const deletion: Submission = {
      op: "delete",
      submissionId: "c3",
      kind: "workout",
      id: "w2",
      baseRevision: w2?.revision ?? null,
      descendants: [],
    };
    expect(await push(server, [deletion])).toMatchObject({ status: 200 });
    // A second service on the same storage (another writer) fills the free record.
    const other = new SyncService({ storage: server.storage, limits: { maxRecords: 2 } });
    const hello = await other.hello("alice", { releases: [RELEASE], app: "test" });
    const lineage = (hello.body as { lineage: string }).lineage;
    expect(
      await other.push("alice", {
        release: RELEASE,
        lineage,
        submissions: [create("o1", "w3", "Legs")],
      }),
    ).toMatchObject({ status: 200 });
    // The first service must not trust what it counted before.
    expect(await push(server, [create("c4", "w4", "Arms")])).toMatchObject(quotaError("records"));
  });
});

/** A routine with one exercise and three target sets. */
const routine = (title: string): JsonObject => ({
  title,
  folderId: null,
  position: 1,
  effortScale: null,
  exercises: [
    {
      id: "x1",
      exerciseId: "bench-press-barbell",
      exerciseName: "Bench Press (Barbell)",
      exerciseType: "weight_reps",
      supersetId: null,
      restSeconds: 90,
      useRepRange: false,
      sets: [1, 2, 3].map((n) => ({
        id: `s${n}`,
        type: "normal",
        weightKg: 60,
        reps: 8,
        repRangeMin: null,
        repRangeMax: null,
        distanceMeters: null,
        durationSeconds: null,
        count: null,
        rpe: null,
        repsInReserve: null,
      })),
    },
  ],
});

/** `count` workouts with ids `prefix0`, `prefix1`…, titled `title0`…, for one local transaction. */
const workouts = (count: number, prefix: string, title: string) =>
  Array.from({ length: count }, (_, i) => ({
    kind: "workout",
    id: `${prefix}${i}`,
    content: workout(`${title}${i}`),
  }));

const forget = (submissionId: string, id: string): Submission => ({
  op: "delete",
  submissionId,
  kind: "workout",
  id,
  baseRevision: null,
  descendants: [],
});

// Real SQLite on both ends, with hundreds of writes: slow on a busy machine.
describe("counting an account", { timeout: 60_000 }, () => {
  /** Counts full scans of the account while `run` goes. */
  async function scans(run: () => Promise<unknown>): Promise<number> {
    const original = ServerTransaction.prototype.liveUsage;
    let count = 0;
    ServerTransaction.prototype.liveUsage = function (this: ServerTransaction) {
      count += 1;
      return original.call(this);
    };
    try {
      await run();
    } finally {
      ServerTransaction.prototype.liveUsage = original;
    }
    return count;
  }

  it("scans at most once a push, however its deletions and writes alternate", async () => {
    const server = world.server({ limits: { maxRecords: 200_000 } });
    const submissions: Submission[] = [];
    for (let i = 0; i < 50; i++) {
      submissions.push(forget(`d${i}`, `ghost-${i}`));
      submissions.push(create(`p${i}`, `w${i}`, `Workout ${i}`));
    }
    let reply: Awaited<ReturnType<typeof push>> | undefined;
    expect(
      await scans(async () => {
        reply = await push(server, submissions);
      }),
    ).toBe(1);
    expect(reply?.status).toBe(200);

    // Deleting what exists, with what is below it, keeps the count exact without a scan.
    const w0 = await server.row("alice", "workout", "w0");
    const deletions: Submission[] = [
      {
        op: "delete",
        submissionId: "x0",
        kind: "workout",
        id: "w0",
        baseRevision: w0?.revision ?? null,
        descendants: [],
      },
      create("x1", "w-after", "After"),
    ];
    expect(await scans(() => push(server, deletions))).toBe(0);
    const counted = await usage(server);
    expect(counted).toMatchObject({ records: 50 });
    // Every deletion kept its marker: 50 for ids the account never had, one for w0.
    const markers = (await server.rows("alice")).filter((row) => row.state === "deleted");
    expect(markers).toHaveLength(51);
  });

  it("keeps the bytes of a deleted tree exact, so the limit falls on the same byte", async () => {
    /** A workout with an exercise and a set, then the workout deleted and another logged. */
    async function scenario(server: ServerHarness, name: string) {
      const phone = await world.phone(name, {
        account: "alice",
        server: name,
        transport: server.transport("alice"),
      });
      phone.store.put("workout", "w1", workout("Push"));
      phone.store.put("workout_exercise", "e1", entry("w1", "Squat"));
      phone.store.put("workout_set", "s1", set("e1"));
      phone.store.put("workout", "w2", workout("Pull"));
      expectSynced(await phone.sync());
      phone.store.delete("workout", "w1");
      phone.store.put("workout", "w3", workout("Legs"));
      expectSynced(await phone.sync());
    }
    const measured = world.server();
    await scenario(measured, "a");
    const after = await usage(measured);
    expect(after).toMatchObject({ records: 2 });
    // A long note on the remaining workout: room for it is more than the deleted tree took.
    const note = (submissionId: string, id: string, text: string): Submission => ({
      op: "put",
      submissionId,
      kind: "workout_note",
      id,
      baseRevision: null,
      content: { workoutId: "w2", pinned: false, text, createdAt: STARTED, agent: null },
    });
    const extra = note("c9", "n9", "n".repeat(2000));
    const room = jsonBytes(extra.op === "put" ? extra.content : {});

    // The same history on a server whose limit leaves room for exactly one more workout.
    const limited = world.server({ limits: { maxContentBytes: after.bytes + room } });
    await scenario(limited, "b");
    expect(await scans(() => push(limited, [extra]))).toBe(0);
    expect((await limited.row("alice", "workout_note", "n9"))?.state).toBe("live");
    expect(await push(limited, [note("c10", "n10", "A")])).toMatchObject(quotaError("storage"));
  });
});

describe("deleting a full account", () => {
  it("works, and the account then answers account_deleted rather than its quota", async () => {
    const server = world.server({
      limits: { maxRecords: 1 },
      wrapStorage: (storage) =>
        ({
          account: (id: string) => storage.account(id),
          deleteAccount: async () => {},
        }) as unknown as typeof storage,
    });
    expect(await push(server, [create("c1", "w1", "Push")])).toMatchObject({ status: 200 });
    expect(await push(server, [create("c2", "w2", "Pull")])).toMatchObject(quotaError("records"));
    expect(await server.service.deleteAccount("alice")).toEqual({
      status: 200,
      body: { deleted: true },
    });
    const hello = await server.service.hello("alice", { releases: [RELEASE], app: "test" });
    expect(hello).toMatchObject({ status: 410, body: { error: { code: "account_deleted" } } });
    const pushed = await server.service.push("alice", {
      release: RELEASE,
      lineage: "any-lineage",
      submissions: [create("c2", "w2", "Pull")],
    });
    expect(pushed).toMatchObject({ status: 410, body: { error: { code: "account_deleted" } } });
  });
});

// Real SQLite on both ends, with hundreds of writes: slow on a busy machine.
describe("deletion markers", { timeout: 60_000 }, () => {
  it("are always stored for ids the account never had, and never refused", async () => {
    const server = await serverHolding(
      [create("c1", "w1", "A"), create("c2", "w2", "B"), create("c3", "w3", "C")],
      // The operator lowered the limit below what the account holds.
      () => ({ maxRecords: 1 }),
    );
    // Many deletions of records it had, then of ids it never had: every one keeps a marker.
    for (const id of ["w1", "w2"]) {
      const row = await server.row("alice", "workout", id);
      const real: Submission = {
        op: "delete",
        submissionId: `d-${id}`,
        kind: "workout",
        id,
        baseRevision: row?.revision ?? null,
        descendants: [],
      };
      expect(await push(server, [real])).toMatchObject({ status: 200 });
    }
    const ghosts = Array.from({ length: 30 }, (_, i) => forget(`g${i}`, `ghost-${i}`));
    expect(await push(server, ghosts)).toMatchObject({ status: 200 });
    for (const i of [0, 29]) {
      expect((await server.row("alice", "workout", `ghost-${i}`))?.state).toBe("deleted");
    }
    expect((await server.receipts("alice")).map((r) => r.submissionId)).toContain("g29");
  });
});

// Real SQLite on both ends, with hundreds of writes: slow on a busy machine.
describe("a phone over its account's quota", { timeout: 60_000 }, () => {
  it("keeps every change, sends its deletions, downloads, and uploads the rest once there is room", async () => {
    const server = world.server();
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    const other = await world.phone("b", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    phone.store.put("workout", "w1", workout("Push"));
    phone.store.put("workout", "w2", workout("Pull"));
    expectSynced(await phone.sync());
    expectSynced(await other.sync());
    await server.restart({ limits: { maxRecords: 2 } });

    phone.store.put("workout", "w3", workout("Legs"));
    phone.store.put("workout", "w4", workout("Arms"));
    phone.store.delete("workout", "w2");
    const outcome = await phone.sync();
    expect(outcome).toMatchObject({ state: "quota_exceeded", limit: "records" });
    // The deletion went up on its own; the new workouts wait on the phone, unchanged.
    expect((await server.row("alice", "workout", "w2"))?.state).toBe("deleted");
    expect(phone.store.get("workout", "w2")?.status).toBe("synced");
    for (const id of ["w3", "w4"]) {
      expect(phone.store.get("workout", id)).toMatchObject({ status: "pending", deleted: false });
    }
    expect(phone.store.get("workout", "w4")?.content).toMatchObject({ title: "Arms" });

    // Another phone's edit still arrives.
    other.store.put("workout", "w1", workout("Push, from the other phone"));
    expectSynced(await other.sync());
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", limit: "records" });
    expect(phone.store.get("workout", "w1")?.content).toMatchObject({
      title: "Push, from the other phone",
    });
    // The deletion made room for one: the server took it, and the phone heard so at once.
    expect(phone.store.get("workout", "w3")?.status).toBe("synced");
    expect(phone.store.get("workout", "w4")?.status).toBe("pending");

    // The operator raises the limit: everything the phone kept goes up.
    await server.restart({ limits: { maxRecords: 10 } });
    expectSynced(await phone.sync());
    for (const id of ["w3", "w4"]) {
      expect(phone.store.get("workout", id)?.status).toBe("synced");
      expect((await server.row("alice", "workout", id))?.content).toMatchObject({
        title: id === "w3" ? "Legs" : "Arms",
      });
    }
    expect(phone.store.summary()).toMatchObject({ pending: 0, inFlight: 0 });
  });
  it("still sends a deletion that makes room when a hundred refused uploads were waiting", async () => {
    const server = world.server();
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    phone.store.put("workout", "old", workout("Old"));
    expectSynced(await phone.sync());
    await server.restart({ limits: { maxRecords: 1 } });
    // Logged while the account is full: more than one upload's worth.
    phone.store.putMany(workouts(120, "new-", "W"));
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", limit: "records" });
    // Nothing the server refused stays in flight, and nothing is lost.
    expect(phone.store.summary()).toMatchObject({ inFlight: 0, pending: 120 });

    phone.store.delete("workout", "old");
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", limit: "records" });
    expect((await server.row("alice", "workout", "old"))?.state).toBe("deleted");
    expect(phone.store.summary()).toMatchObject({ pending: 120, inFlight: 0 });
    // The next sync (the app runs one straight away) fills the room it made, and no more.
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", pushed: 1 });
    expect(phone.store.summary()).toMatchObject({ pending: 119, inFlight: 0 });
    expect((await usage(server)).records).toBe(1);
  }, 60_000);

  it("deletes a workout whose set's refused edit was waiting below it", async () => {
    const server = world.server();
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    phone.store.put("workout", "w1", workout("Old"));
    phone.store.put("workout_exercise", "e1", entry("w1", "Squat"));
    phone.store.put("workout_set", "s1", set("e1"));
    expectSynced(await phone.sync());
    const held = await usage(server);
    await server.restart({ limits: { maxContentBytes: held.bytes } });

    // An edit that grows the set is refused.
    phone.store.put("workout_set", "s1", set("e1", { reps: 1234 }));
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", limit: "storage" });
    expect(phone.store.get("workout_set", "s1")).toMatchObject({
      status: "pending",
      inFlight: false,
      content: { reps: 1234 },
    });
    // Deleting the whole workout to make room goes through.
    phone.store.delete("workout", "w1");
    await phone.sync();
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("deleted");
    expect((await server.row("alice", "workout_set", "s1"))?.state).toBe("deleted");
    expect(phone.store.get("workout", "w1")).toMatchObject({ deleted: true, status: "synced" });
  });

  it("doesn't count a refused routine edit as an attempt, keeping its starting copy", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("routine", "r1", routine("Upper"));
    expectSynced(await phone.sync());
    const held = await usage(server);
    await server.restart({ limits: { maxContentBytes: held.bytes } });

    phone.store.put("routine", "r1", routine("Upper, with a longer name"));
    const base = () =>
      phone.store.db.get("SELECT routine_base_content AS base FROM records WHERE id = 'r1'")?.base;
    expect(base()).not.toBeNull();
    // A first try that never reached the server, then the server refuses the same submission:
    // two dispatches, but the refusal proves neither was stored.
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    for (let i = 0; i < 3; i++) {
      expect(await phone.sync()).toMatchObject({ state: "quota_exceeded" });
    }
    expect(base()).not.toBeNull();
    expect(phone.store.summary()).toMatchObject({ inFlight: 0 });

    // Once there is room, the edit goes up as a first attempt.
    await server.restart({ limits: { maxContentBytes: held.bytes + 1000 } });
    const sent: number[] = [];
    const prepare = phone.store.prepareSubmissions.bind(phone.store);
    phone.store.prepareSubmissions = (...args) => {
      const outgoing = prepare(...args);
      for (const row of phone.store.db.all("SELECT attempts FROM submissions")) {
        sent.push(Number(row.attempts));
      }
      return outgoing;
    };
    expectSynced(await phone.sync());
    expect(sent).toEqual([1]);
    expect((await server.row("alice", "routine", "r1"))?.content).toMatchObject({
      title: "Upper, with a longer name",
    });
  });
  it("sends an edit that shrinks the account while a new record waits for room", async () => {
    const server = world.server();
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    phone.store.put("workout", "w1", workout("Old"));
    phone.store.put("workout_exercise", "e1", entry("w1", "Squat"));
    phone.store.put("workout_set", "s1", set("e1", { reps: 1234 }));
    expectSynced(await phone.sync());
    await server.restart({ limits: { maxRecords: 3 } });

    // A new workout the account has no room for, and an edit to a set it has.
    phone.store.put("workout", "w2", workout("New"));
    phone.store.put("workout_set", "s1", set("e1", { reps: 5 }));
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", limit: "records" });
    expect((await server.row("alice", "workout_set", "s1"))?.content).toMatchObject({ reps: 5 });
    expect(phone.store.get("workout_set", "s1")?.status).toBe("synced");
    expect(phone.store.get("workout", "w2")?.status).toBe("pending");
  });

  it("sends the edits that make room before one that needs it, and then that one too", async () => {
    const server = world.server();
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    phone.store.put("workout", "a-grow", workout("Grow"));
    phone.store.put("workout", "b-shrink", workout(`Shrink ${"x".repeat(85)}`));
    expectSynced(await phone.sync());
    const held = await usage(server);
    await server.restart({ limits: { maxContentBytes: held.bytes } });

    // The growing edit comes first in the upload; the shrinking one frees more than it needs.
    phone.store.put("workout", "a-grow", workout(`Grow ${"y".repeat(20)}`));
    phone.store.put("workout", "b-shrink", workout("Shrink"));
    await phone.sync();
    expect((await server.row("alice", "workout", "b-shrink"))?.content).toMatchObject({
      title: "Shrink",
    });
    expect(await phone.sync()).toMatchObject({ state: "synced" });
    expect((await server.row("alice", "workout", "a-grow"))?.content).toMatchObject({
      title: `Grow ${"y".repeat(20)}`,
    });
  });

  it("forgets a refused new record deleted on the phone while it was being sent", async () => {
    const server = world.server();
    const sent: string[] = [];
    let deleteDuring = false;
    const phone: Phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: async (path, body) => {
        if (path === "/sync/push") {
          for (const s of (body as { submissions: { op: string; id: string }[] }).submissions)
            sent.push(`${s.op}:${s.id}`);
          if (deleteDuring) {
            deleteDuring = false;
            phone.store.delete("workout", "w-new");
          }
        }
        return server.transport("alice")(path, body);
      },
    });
    phone.store.put("workout", "old", workout("Old"));
    expectSynced(await phone.sync());
    await server.restart({ limits: { maxRecords: 1 } });
    phone.store.put("workout", "w-new", workout("New"));
    deleteDuring = true;
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded" });
    // Never stored, and now deleted here: nothing is left to send for it.
    expect(phone.store.get("workout", "w-new")).toBeNull();
    sent.length = 0;
    expectSynced(await phone.sync());
    expect(sent).toEqual([]);
    expect(await server.row("alice", "workout", "w-new")).toBeUndefined();
  });

  it("sends many deletions of ids the account never had in one request while full", async () => {
    const server = world.server();
    const pushes: number[] = [];
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: async (path, body) => {
        if (path === "/sync/push") {
          pushes.push((body as { submissions: unknown[] }).submissions.length);
        }
        return server.transport("alice")(path, body);
      },
    });
    phone.store.put("workout", "old", workout("Old"));
    expectSynced(await phone.sync());
    await server.restart({ limits: { maxRecords: 1 } });
    phone.store.putMany(workouts(40, "new-", "W"));
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded" });
    // Imported elsewhere, say: these deletions are kept and sent, though the server never had them.
    phone.store.db.run("UPDATE records SET seen_on_server = 1 WHERE id LIKE 'new-%'");
    phone.store.putAndDelete([], workouts(40, "new-", ""));
    pushes.length = 0;
    expectSynced(await phone.sync());
    expect(pushes).toEqual([40]);
    expect(phone.store.summary()).toMatchObject({ pending: 0, inFlight: 0 });
    expect((await server.row("alice", "workout", "new-39"))?.state).toBe("deleted");
  });

  it("puts deletions ahead of an edit still in flight while the account is full", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Push"));
    phone.store.put("workout", "w2", workout("Pull"));
    expectSynced(await phone.sync());
    // An edit that grows the account goes out but its answer never comes: it stays in flight.
    phone.store.put("workout", "w1", workout(`Push ${"y".repeat(40)}`));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    phone.store.delete("workout", "w2");
    const order = phone.store
      .prepareSubmissions("1.0", undefined, undefined, { full: true })
      .map(({ submission }) => `${submission.op}:${submission.id}`);
    expect(order).toEqual(["delete:w2", "put:w1"]);
  });

  it("never sends more than 100 submissions, with many deletions and an edit in flight", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Push"));
    phone.store.putMany(workouts(120, "d", "D"));
    for (let k = 0; k < 3; k++) await phone.sync();
    expect(phone.store.summary()).toMatchObject({ pending: 0, inFlight: 0 });
    // An edit in flight whose answer was lost, then the account is full.
    phone.store.put("workout", "w1", workout(`Push ${"y".repeat(40)}`));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    await server.restart({ limits: { maxRecords: 121 } });
    // A new workout the account has no room for, and 120 deletions that make room.
    phone.store.put("workout", "w-new", workout("New"));
    phone.store.putAndDelete([], workouts(120, "d", ""));
    const sizes: number[] = [];
    net.rewrite = (path, body) => {
      if (path === "/sync/push")
        sizes.push((body as { submissions: unknown[] }).submissions.length);
      return body;
    };
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded" });
    expect(Math.max(...sizes)).toBeLessThanOrEqual(100);
    // The next syncs finish what is left: nothing stays stuck in flight.
    let outcome = await phone.sync();
    for (let k = 0; k < 3 && outcome.state !== "synced"; k++) outcome = await phone.sync();
    expectSynced(outcome);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(100);
    expect(phone.store.summary()).toMatchObject({ pending: 0, inFlight: 0 });
    expect((await server.row("alice", "workout", "w-new"))?.state).toBe("live");
    expect((await server.row("alice", "workout", "d119"))?.state).toBe("deleted");
  }, 60_000);

  it("counts an edit in flight against the 100 a full upload may hold", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Push"));
    phone.store.putMany(workouts(120, "d", "D"));
    for (let k = 0; k < 3; k++) await phone.sync();
    phone.store.put("workout", "w1", workout(`Push ${"y".repeat(40)}`));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    phone.store.putAndDelete([], workouts(120, "d", ""));
    const batch = phone.store
      .prepareSubmissions("1.0", undefined, undefined, { full: true })
      .map(({ submission }) => `${submission.op}:${submission.id}`);
    expect(batch).toHaveLength(100);
    expect(batch.filter((entry) => entry.startsWith("delete:"))).toHaveLength(99);
    expect(batch.at(-1)).toBe("put:w1");
  }, 60_000);

  it("splits more than 100 submissions already in flight into requests the server takes", async () => {
    const server = world.server();
    const sizes: number[] = [];
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: async (path, body) => {
        if (path === "/sync/push")
          sizes.push((body as { submissions: unknown[] }).submissions.length);
        return server.transport("alice")(path, body);
      },
    });
    expectSynced(await phone.sync());
    phone.store.putMany(workouts(150, "w", "W"));
    // As an older build could leave it: one batch of 150 in flight.
    expect(phone.store.prepareSubmissions("1.0", 150)).toHaveLength(150);
    expectSynced(await phone.sync());
    expect(sizes).toEqual([100, 50]);
    expect(phone.store.summary()).toMatchObject({ pending: 0, inFlight: 0 });
  }, 60_000);

  it("sends a deletion held back by a refused edit below it in the same sync, the account known full", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Old"));
    phone.store.put("workout_exercise", "e1", entry("w1", "Squat"));
    phone.store.put("workout_set", "s1", set("e1"));
    phone.store.put("workout", "w2", workout("Other"));
    expectSynced(await phone.sync());
    const held = await usage(server);
    await server.restart({ limits: { maxContentBytes: held.bytes } });
    // An edit that grows the set goes out, but no answer comes: it stays in flight.
    phone.store.put("workout_set", "s1", set("e1", { reps: 1234 }));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    // The person deletes the workout to make room; the app knows the account is full.
    phone.store.delete("workout", "w1");
    phone.client.assumeFull("storage");
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", freed: 1 });
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("deleted");
    expect((await server.row("alice", "workout_set", "s1"))?.state).toBe("deleted");
  });

  it("stops retrying an upload blocking a deletion if the quota answer has no count", async () => {
    const server = world.server();
    const refusal = quotaError("storage");
    let refusePushes = false;
    const net = new FaultyTransport(async (path, body) => {
      if (path === "/sync/push" && refusePushes) {
        return {
          ...refusal,
          body: { error: { ...refusal.body.error, message: "Account storage limit reached" } },
        };
      }
      return server.transport("alice")(path, body);
    });
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Old"));
    expectSynced(await phone.sync());

    phone.store.put("workout", "w1", workout("A longer title"));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    phone.store.delete("workout", "w1");
    phone.client.assumeFull("storage");
    refusePushes = true;
    net.log.length = 0;

    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", freed: 0 });
    const uploads = net.log.filter(({ path }) => path === "/sync/push");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.request).toMatchObject({ submissions: [{ op: "put", id: "w1" }] });
    expect(phone.store.summary()).toMatchObject({ inFlight: 1 });
  });

  it("sends a deletion held back by a new record in flight below it, the account known full", async () => {
    const server = world.server();
    let loseAnswer = false;
    const phone = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: async (path, body) => {
        const answer = await server.transport("alice")(path, body);
        if (loseAnswer && path === "/sync/push") {
          loseAnswer = false;
          throw new TransportError("the answer was lost");
        }
        return answer;
      },
    });
    phone.store.put("workout", "w1", workout("Old"));
    phone.store.put("workout_exercise", "e1", entry("w1", "Squat"));
    expectSynced(await phone.sync());
    await server.restart({ limits: { maxRecords: 2 } });
    // A new set the server refuses, but the answer is lost: the set stays in flight.
    phone.store.put("workout_set", "s1", set("e1"));
    loseAnswer = true;
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    phone.store.delete("workout", "w1");
    phone.client.assumeFull("records");
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", freed: 1 });
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("deleted");
    expect(await server.row("alice", "workout_set", "s1")).toBeUndefined();
    // Once the person's work is settled, sync goes on as usual.
    phone.client.assumeFull(null);
    expectSynced(await phone.sync());
    expect(phone.store.summary()).toMatchObject({ pending: 0, inFlight: 0 });
  });

  it("sends a deletion in the same sync when the edit below it that it waited for is accepted", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Old"));
    phone.store.put("workout_exercise", "e1", entry("w1", "Squat"));
    phone.store.put("workout_set", "s1", set("e1"));
    phone.store.put("workout", "w2", workout("Other"));
    expectSynced(await phone.sync());
    const held = await usage(server);
    await server.restart({ limits: { maxContentBytes: held.bytes } });
    // A same-size edit fits even a full account, but the connection drops before it reaches the server.
    phone.store.put("workout_set", "s1", set("e1", { reps: 6 }));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    phone.store.delete("workout", "w1");
    phone.client.assumeFull("storage");
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", freed: 1 });
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("deleted");
  });

  it("sends a deletion in the same sync when its record's own edit in flight is accepted", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Old"));
    phone.store.put("workout", "w2", workout("Other"));
    expectSynced(await phone.sync());
    const held = await usage(server);
    await server.restart({ limits: { maxContentBytes: held.bytes } });
    phone.store.put("workout", "w1", workout("New"));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    phone.store.delete("workout", "w1");
    phone.client.assumeFull("storage");
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", freed: 1 });
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("deleted");
  });

  it("sends a deletion in the same sync past an accepted edit below it, the record limit reached", async () => {
    const server = world.server();
    const net = new FaultyTransport(server.transport("alice"));
    const phone = await world.phone("a", { account: "alice", server: "s", transport: net.call });
    phone.store.put("workout", "w1", workout("Old"));
    phone.store.put("workout_exercise", "e1", entry("w1", "Squat"));
    phone.store.put("workout_set", "s1", set("e1"));
    phone.store.put("workout", "w2", workout("Other"));
    expectSynced(await phone.sync());
    await server.restart({ limits: { maxRecords: 4 } });
    phone.store.put("workout_set", "s1", set("e1", { reps: 7 }));
    net.next("offline", "/sync/push");
    expect(await phone.sync()).toMatchObject({ state: "offline" });
    phone.store.delete("workout", "w1");
    phone.client.assumeFull("records");
    expect(await phone.sync()).toMatchObject({ state: "quota_exceeded", freed: 1 });
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("deleted");
    expect((await server.row("alice", "workout_set", "s1"))?.state).toBe("deleted");
  });

  it("keeps an imported workout deleted on one phone from coming back with another's import", async () => {
    // An account that holds as much as it may, and has deleted records before.
    const server = world.server({ limits: { maxRecords: 2 } });
    const a = await world.phone("a", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    const b = await world.phone("b", {
      account: "alice",
      server: "s",
      transport: server.transport("alice"),
    });
    a.store.put("workout", "w-old", workout("Old"));
    expectSynced(await a.sync());
    a.store.delete("workout", "w-old");
    expectSynced(await a.sync());
    a.store.put("workout", "w-kept", workout("Kept"));
    expectSynced(await a.sync());

    // Phone A imports a file and deletes one of its workouts before it syncs: the deletion is
    // kept and sent, as imports are, so another import of the same file can't bring it back.
    const ID = "hevy:workout:2026-01-05T10:00:0";
    a.store.put("workout", ID, workout("Imported"));
    a.store.delete("workout", ID);
    expectSynced(await a.sync());
    expect((await server.row("alice", "workout", ID))?.state).toBe("deleted");

    // Phone B imports the same file.
    b.store.put("workout", ID, workout("Imported"));
    await b.sync();
    await a.sync();
    expect((await server.row("alice", "workout", ID))?.state).toBe("deleted");
    expect(a.store.get("workout", ID)?.content ?? null).toBeNull();
  });
});

describe("a server that asks to slow down", () => {
  it("leaves everything queued and says when to try again", async () => {
    const server = world.server();
    let limited = true;
    const transport: Transport = async (path, body) => {
      if (limited && path === "/sync/push") {
        return {
          status: RATE_LIMITED_STATUS,
          body: { error: { code: "unavailable", message: "too many requests" } },
          retryAfter: "60",
        };
      }
      return server.transport("alice")(path, body);
    };
    const phone = await world.phone("a", { account: "alice", server: "s", transport });
    phone.store.put("workout", "w1", workout("Push"));
    expect(await phone.sync()).toEqual({
      state: "offline",
      error: "the server asks to slow down",
      retryAfterMs: 60_000,
    });
    expect(phone.store.get("workout", "w1")?.status).toBe("pending");
    expect(await server.row("alice", "workout", "w1")).toBeUndefined();
    limited = false;
    expectSynced(await phone.sync());
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("live");
  });

  it("reads Retry-After as seconds or a date, within bounds", () => {
    const now = Date.parse("2026-11-28T12:00:00.000Z");
    expect(retryAfterMs("30", now)).toBe(30_000);
    expect(retryAfterMs("0", now)).toBe(1000);
    expect(retryAfterMs("Sat, 28 Nov 2026 12:02:00 GMT", now)).toBe(120_000);
    expect(retryAfterMs("999999", now)).toBe(60 * 60_000);
    for (const value of [undefined, "", "soon", "-5", "1.5"]) {
      expect(retryAfterMs(value, now)).toBeUndefined();
    }
  });
});
