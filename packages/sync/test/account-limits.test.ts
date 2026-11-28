// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  errorResponseSchema,
  type JsonObject,
  RATE_LIMITED_STATUS,
  type Submission,
  s,
  validate,
} from "@leve/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { retryAfterMs, type Transport } from "../src/index.ts";
import { type AccountLimits, SyncService } from "../src/server/index.ts";
import { STARTED, workout } from "./support/content.ts";
import { expectSynced, type ServerHarness, World } from "./support/harness.ts";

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

describe("a phone over its account's quota", () => {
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

describe("app builds from before these limits", () => {
  // The error codes every build knew before quota_exceeded was added. Their client reads an
  // answer with any other code as unreadable: it applies nothing, keeps every change queued and
  // tries again later (see SyncClient's #call).
  const known = [
    "invalid_request",
    "unauthorized",
    "unsupported_release",
    "update_required",
    "cursor_reset",
    "unavailable",
  ] as const;

  it("retry a rate-limited answer as a server that is briefly down", () => {
    const body = { error: { code: "unavailable", message: "too many requests" } };
    expect(validate(errorResponseSchema, body)).toEqual([]);
    expect(validate(s.enumOf(known), body.error.code)).toEqual([]);
  });

  it("find a quota answer unreadable, so they change nothing and try again later", async () => {
    const server = await serverHolding([create("c1", "w1", "Push")], () => ({ maxRecords: 1 }));
    const reply = await push(server, [create("c2", "w2", "Pull")]);
    const { code } = (reply.body as { error: { code: string } }).error;
    expect(code).toBe("quota_exceeded");
    expect(validate(s.enumOf(known), code)).not.toEqual([]);
  });
});
