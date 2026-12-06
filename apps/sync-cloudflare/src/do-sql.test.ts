import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type JsonObject, MAX_REQUEST_BYTES } from "@leve/contract";
import { WRITTEN_REVISIONS_HEADER } from "@leve/sync";
import { HOSTED_LIMITS, SyncService } from "@leve/sync/server";
import { describe, expect, it } from "vitest";
import {
  FIRST_LINEAGE,
  LOST_REPLY,
  RESTORED_LINEAGE,
} from "../../../packages/sync/test/fixtures/v1.0.0/values.ts";
import {
  ACCOUNT_LIMITS,
  openAccountDatabase,
  readSyncBody,
  startNewLineage,
  syncResponse,
} from "./account-db.ts";
import { durableObjectConnection, type SqlMeter } from "./do-sql.ts";
import { fakeObjectStorage } from "./object-storage-fake.ts";

const meter = (): SqlMeter => ({ rowsRead: 0, rowsWritten: 0 });
const T = "2026-11-10T08:00:00.000Z";
const workout: JsonObject = {
  title: "Push",
  startedAt: T,
  endedAt: T,
  routineId: null,
  initialPlan: null,
};

describe("a Durable Object's database as account storage", () => {
  it("runs the sync service and answers like the self-hosted server", async () => {
    const { storage } = fakeObjectStorage();
    const db = durableObjectConnection(storage, meter());
    expect(openAccountDatabase(db, false)).toBeNull();
    const store = openAccountDatabase(db, true);
    if (!store) throw new Error("no store");
    const service = new SyncService({ storage: { account: async () => store } });

    const hello = await service.hello("a", { releases: ["1.0"], app: "test" });
    const lineage = (hello.body as { lineage: string }).lineage;
    const push = await service.push("a", {
      release: "1.0",
      lineage,
      submissions: [
        {
          submissionId: "s1",
          op: "put",
          kind: "workout",
          id: "w1",
          baseRevision: null,
          content: workout,
        },
      ],
    });
    expect(push.body).toMatchObject({ results: [{ status: "accepted", revision: 1 }] });
    const response = syncResponse(push);
    expect(response.headers.get(WRITTEN_REVISIONS_HEADER)).toBe("1");

    const pull = await service.pull("a", { release: "1.0", lineage, cursor: 0 });
    expect(pull.body).toMatchObject({ cursor: 1, changes: [{ kind: "workout", id: "w1" }] });
    expect(syncResponse(pull).headers.get(WRITTEN_REVISIONS_HEADER)).toBeNull();

    // The same database opened again is the same account, not a new one.
    expect(openAccountDatabase(durableObjectConnection(storage, meter()), false)?.lineage()).toBe(
      lineage,
    );
  });

  it("rolls back a failed transaction and counts changes", () => {
    const { storage } = fakeObjectStorage();
    const db = durableObjectConnection(storage, meter());
    const store = openAccountDatabase(db, true);
    if (!store) throw new Error("no store");
    expect(() =>
      store.transaction((tx) => {
        tx.writeLive("workout", "w1", workout);
        throw new Error("stop");
      }),
    ).toThrow("stop");
    expect(store.headRevision()).toBe(0);
    expect(store.db.get("SELECT count(*) AS n FROM records")).toEqual({ n: 0 });

    store.transaction((tx) => {
      tx.saveReceipt({
        submissionId: "old",
        kind: "workout",
        id: "w1",
        revision: 1,
        digest: "d",
        acceptedAt: "2020-01-01T00:00:00.000Z",
      });
    });
    expect(store.transaction((tx) => tx.pruneReceipts("2021-01-01T00:00:00.000Z"))).toBe(1);
  });

  it("starts a new lineage after a restore and keeps where it split", () => {
    const { storage } = fakeObjectStorage();
    const store = openAccountDatabase(durableObjectConnection(storage, meter()), true);
    if (!store) throw new Error("no store");
    store.transaction((tx) => tx.writeLive("workout", "w1", workout));
    const before = store.lineage();
    startNewLineage(store);
    expect(store.lineage()).not.toBe(before);
    expect(store.restoredFrom()).toEqual({ lineage: before, restorePoint: 1 });
  });

  it("binds bytes and safe integers, refuses others, and steps only to the first row", () => {
    const { storage, steps } = fakeObjectStorage();
    const db = durableObjectConnection(storage, meter());
    db.exec("CREATE TABLE t (b BLOB, n INTEGER); CREATE TABLE u (x INTEGER)");
    db.run("INSERT INTO t VALUES (?, ?)", [new Uint8Array([1, 2, 3]).subarray(1), 7n]);
    expect(db.get("SELECT b, n FROM t")).toEqual({ b: new Uint8Array([2, 3]), n: 7 });
    expect(() => db.run("INSERT INTO t VALUES (NULL, ?)", [2n ** 60n])).toThrow("2^53");

    for (let i = 0; i < 5; i++) db.run("INSERT INTO u VALUES (?)", [i]);
    steps.rows = 0;
    expect(db.get("SELECT x FROM u ORDER BY x")).toEqual({ x: 0 });
    expect(steps.rows).toBe(1);
  });
});

describe("an account's quotas on the object", () => {
  it("are 100 MB of content, 200,000 records and 30 MCP writes a minute", () => {
    expect(ACCOUNT_LIMITS).toEqual({ maxContentBytes: 100_000_000, maxRecords: 200_000 });
    expect(HOSTED_LIMITS.mcpWritesPerMinute).toBe(30);
  });

  it("refuse growth past them with 507, counting bytes of UTF-8, and still take deletions", async () => {
    const { storage } = fakeObjectStorage();
    const store = openAccountDatabase(durableObjectConnection(storage, meter()), true);
    if (!store) throw new Error("no store");
    const named = (title: string): JsonObject => ({ ...workout, title });
    // Two-byte characters: a quota counted in characters would let this through.
    store.transaction((tx) => tx.writeLive("workout", "w1", named("é".repeat(50))));
    const held = store.transaction((tx) => tx.liveUsage());
    expect(held).toEqual({
      records: 1,
      bytes: JSON.stringify(named("é".repeat(50))).length + 50,
    });
    const service = new SyncService({
      storage: { account: async () => store },
      limits: { maxContentBytes: held.bytes + 60, maxRecords: ACCOUNT_LIMITS.maxRecords },
    });
    const lineage = store.lineage();
    const put = (submissionId: string, id: string, title: string) =>
      service.push("a", {
        release: "1.0",
        lineage,
        submissions: [
          {
            submissionId,
            op: "put",
            kind: "workout",
            id,
            baseRevision: null,
            content: named(title),
          },
        ],
      });
    const refused = syncResponse(await put("s1", "w2", "Pull"));
    expect(refused.status).toBe(507);
    expect(await refused.json()).toMatchObject({
      error: { code: "quota_exceeded", limit: "storage" },
    });
    const deleted = await service.push("a", {
      release: "1.0",
      lineage,
      submissions: [
        {
          submissionId: "s2",
          op: "delete",
          kind: "workout",
          id: "w1",
          baseRevision: 1,
          descendants: [],
        },
      ],
    });
    expect(deleted.body).toMatchObject({ results: [{ status: "accepted" }] });
    expect((await put("s1", "w2", "Pull")).status).toBe(200);
  });
});

describe("reading a sync request", () => {
  const request = (text: string) =>
    new Request("https://sync.test/sync/push", { method: "POST", body: text });

  it("counts bytes, not characters", async () => {
    // Under the limit in characters, over it in UTF-8 bytes.
    const text = JSON.stringify({ note: "é".repeat(600_000) });
    expect(text.length).toBeLessThan(MAX_REQUEST_BYTES);
    expect(await readSyncBody(request(text))).toMatchObject({
      refused: { status: 400, body: { error: { message: "request body too large" } } },
    });
    expect(await readSyncBody(request(JSON.stringify({ note: "é" })))).toEqual({
      body: { note: "é" },
    });
    expect(await readSyncBody(request("{"))).toMatchObject({ refused: { status: 400 } });
  });
});

describe("an account database written by v1.0.0", () => {
  // The managed server opens the same account databases as the self-hosted one. A server storage
  // version after v1.0.0 needs an upgrade path here before it ships, or this fails.
  it("opens with its history, deletions, receipts and restore, and keeps syncing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "leve-v1-account-"));
    const object = fakeObjectStorage(join(dir, "account.sqlite"));
    try {
      copyFileSync(
        new URL("../../../packages/sync/test/fixtures/v1.0.0/server.sqlite", import.meta.url),
        join(dir, "account.sqlite"),
      );
      const store = openAccountDatabase(durableObjectConnection(object.storage, meter()), false);
      if (!store) throw new Error("the v1.0.0 account was not found");
      expect(store.lineage()).toBe(RESTORED_LINEAGE);
      expect(store.restoredFrom()).toEqual({ lineage: FIRST_LINEAGE, restorePoint: 18 });
      const service = new SyncService({ storage: { account: async () => store } });
      const pull = await service.pull("a", {
        release: "1.0",
        lineage: RESTORED_LINEAGE,
        cursor: 0,
      });
      const changes = (pull.body as { cursor: number; changes: { kind: string }[] }).changes;
      expect(pull.body).toMatchObject({ cursor: 22 });
      expect(new Set(changes.map((change) => change.kind)).size).toBe(13);

      // The upload whose reply the phone never got gets the same answer again.
      const replay = await service.push("a", {
        release: "1.0",
        lineage: RESTORED_LINEAGE,
        submissions: [LOST_REPLY],
      });
      expect(replay.body).toMatchObject({ results: [{ status: "accepted", revision: 22 }] });
      const push = await service.push("a", {
        release: "1.0",
        lineage: RESTORED_LINEAGE,
        submissions: [
          {
            submissionId: "after-upgrade",
            op: "put",
            kind: "workout",
            id: "w-next",
            baseRevision: null,
            content: workout,
          },
        ],
      });
      expect(push.body).toMatchObject({ results: [{ status: "accepted", revision: 23 }] });
    } finally {
      object.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
