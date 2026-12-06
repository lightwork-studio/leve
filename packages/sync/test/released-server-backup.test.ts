import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStorageMeta } from "@leve/storage";
import { createNodeSqliteEngine } from "@leve/storage/node";
import { accountDatabasePath, ServerStorage } from "@leve/storage/server";
import { afterEach, expect, it } from "vitest";
import {
  dumpFile,
  removeTempDirs,
  schemaOf,
  tempDir,
} from "../../storage/src/test-support/fixtures.ts";
import { SyncService } from "../src/server/index.ts";
import { ACCOUNT, FIRST_LINEAGE, LOST_REPLY, RESTORED_LINEAGE } from "./fixtures/v1.0.0/values.ts";

// An account database written by the v1.0.0 server from phone requests (fixtures/v1.0.0/capture.ts).
// Every later release must open it in place, keep every record, deletion and receipt, and keep
// syncing with the phones that wrote it. The managed server opens the same file in
// apps/sync-cloudflare/src/do-sql.test.ts.

afterEach(removeTempDirs);

const engine = createNodeSqliteEngine();
const backup = new URL("fixtures/v1.0.0/server.sqlite", import.meta.url);
const W1 = "0b5c3f1e-6f1a-4c39-9a51-2f5e8d7c1a01";

/** What the account holds: every 1.0 kind, live or deleted, at the revision that wrote it. */
const RECORDS = [
  { kind: "body_measurement", id: "measurement-1", revision: 1, state: "live" },
  { kind: "custom_exercise", id: "custom-1", revision: 2, state: "live" },
  { kind: "exercise_note", id: "exercise-note-1", revision: 3, state: "live" },
  { kind: "exercise_note_comment", id: "exercise-note-comment-1", revision: 4, state: "live" },
  { kind: "routine", id: "routine-1", revision: 5, state: "live" },
  { kind: "workout_note", id: "note-1", revision: 10, state: "live" },
  { kind: "workout_rest", id: W1, revision: 12, state: "live", content: { seconds: 75 } },
  {
    kind: "workout_set",
    id: "0b5c3f1e-6f1a-4c39-9a51-2f5e8d7c1a03",
    revision: 15,
    state: "deleted",
  },
  {
    kind: "workout_exercise",
    id: "0b5c3f1e-6f1a-4c39-9a51-2f5e8d7c1a02",
    revision: 16,
    state: "deleted",
  },
  {
    kind: "workout",
    id: W1,
    revision: 17,
    state: "live",
    content: { endedAt: "2026-11-10T19:20:00.000Z" },
  },
  {
    kind: "settings",
    id: "settings",
    revision: 18,
    state: "live",
    content: { defaultRestSeconds: 120 },
  },
  { kind: "routine_folder", id: "folder-1", revision: 19, state: "deleted" },
  {
    kind: "workout_note_comment",
    id: "note-comment-1",
    revision: 20,
    state: "live",
    content: { text: "Back to three sets next week, then a top set" },
  },
  {
    kind: "body_measurement",
    id: "measurement-2",
    revision: 21,
    state: "live",
    content: { fatPercent: 14.5 },
  },
  {
    kind: "workout",
    id: LOST_REPLY.id,
    revision: 22,
    state: "live",
    content: { title: "Pull day" },
  },
];

function placeBackup(directory: string): string {
  const path = accountDatabasePath(directory, ACCOUNT);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(backup, path);
  return path;
}

async function freshLayout(): Promise<string[]> {
  const directory = tempDir();
  const storage = new ServerStorage({ engine, directory, appVersion: "compatibility-test" });
  try {
    await storage.account("fresh");
  } finally {
    await storage.close();
  }
  return layoutOf(accountDatabasePath(directory, "fresh"));
}

/** A database's tables and indexes, without the bookkeeping table an upgrade leaves behind. */
function layoutOf(path: string): string[] {
  return schemaOf(path).filter((line) => !line.startsWith("table storage_upgrade:"));
}

it("is what v1.0.0 wrote: storage version 4, with a receipt for every accepted upload", () => {
  const source = engine.open(fileURLToPath(backup), { readOnly: true });
  try {
    expect(readStorageMeta(source)).toMatchObject({ storageVersion: 4, appVersion: "sync-node" });
    expect(source.get("SELECT count(*) AS n FROM receipts")).toEqual({ n: 21 });
  } finally {
    source.close();
  }
});

it("opens in place and keeps every record, deletion, receipt and the restore it came from", async () => {
  const directory = tempDir();
  const path = placeBackup(directory);
  const before = dumpFile(path);
  const storage = new ServerStorage({ engine, directory, appVersion: "compatibility-test" });
  try {
    const account = await storage.account(ACCOUNT);
    expect(account.lineage()).toBe(RESTORED_LINEAGE);
    expect(account.restoredFrom()).toEqual({ lineage: FIRST_LINEAGE, restorePoint: 18 });
    expect(account.headRevision()).toBe(22);
    expect(account.changesAfter(0, 100).records).toMatchObject(RECORDS);
  } finally {
    await storage.close();
  }
  const after = dumpFile(path);
  for (const [table, rows] of Object.entries(before)) {
    if (table === "storage_meta") continue;
    // A later layout may add columns, but it keeps each v1.0.0 value.
    expect(after[table], table).toMatchObject(rows);
  }
  expect(layoutOf(path)).toEqual(await freshLayout());
});

it("answers the phone that wrote it: the lost reply again, the full download, and new uploads", async () => {
  const directory = tempDir();
  placeBackup(directory);
  const storage = new ServerStorage({ engine, directory, appVersion: "compatibility-test" });
  const service = new SyncService({ storage });
  try {
    // The phone never heard back about its last upload and sends it again: same answer, no new
    // revision.
    const replay = await service.push(ACCOUNT, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      submissions: [LOST_REPLY],
    });
    expect(replay.body).toMatchObject({
      results: [{ status: "accepted", submissionId: LOST_REPLY.submissionId, revision: 22 }],
    });
    // Reusing the id for different content is refused, as the receipt's digest is checked.
    const reused = await service.push(ACCOUNT, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      submissions: [
        { ...LOST_REPLY, content: { ...(LOST_REPLY.content as object), title: "Legs" } },
      ],
    });
    expect(reused.body).toMatchObject({
      results: [{ status: "invalid", code: "submission_reused" }],
    });

    const pull = await service.pull(ACCOUNT, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      cursor: 0,
    });
    expect(pull.body).toMatchObject({ cursor: 22, changes: RECORDS });

    // A phone still on the history the restore rolled back doesn't get to write into it.
    const stale = await service.push(ACCOUNT, {
      release: "1.0",
      lineage: FIRST_LINEAGE,
      submissions: [{ ...LOST_REPLY, submissionId: "v1-stale-lineage", id: "w-stale" }],
    });
    expect(stale).toMatchObject({ status: 409, body: { error: { code: "cursor_reset" } } });

    const next = await service.push(ACCOUNT, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      submissions: [
        {
          op: "put",
          submissionId: "after-upgrade",
          kind: "body_measurement",
          id: "measurement-3",
          baseRevision: null,
          content: { bodyweightKg: 80.1, fatPercent: null, takenAt: "2026-12-01T07:00:00.000Z" },
        },
      ],
    });
    expect(next.body).toMatchObject({ results: [{ status: "accepted", revision: 23 }] });
  } finally {
    await storage.close();
  }
});

it("restores from the v1.0.0 backup on a new lineage", async () => {
  const directory = tempDir();
  const storage = new ServerStorage({ engine, directory, appVersion: "compatibility-test" });
  try {
    expect((await storage.account(ACCOUNT)).headRevision()).toBe(0);
    const path = join(tempDir(), "backup.sqlite");
    copyFileSync(backup, path);
    const result = await storage.restoreAccount(ACCOUNT, path, {
      randomId: () => "restored-again",
    });
    expect(result.replaced).not.toBeNull();
    const restored = await storage.account(ACCOUNT);
    expect(restored.lineage()).toBe("restored-again");
    expect(restored.restoredFrom()).toEqual({ lineage: RESTORED_LINEAGE, restorePoint: 22 });
    expect(restored.changesAfter(0, 100).records).toMatchObject(RECORDS);
    expect(
      restored.transaction((tx) => tx.receipt(LOST_REPLY.submissionId as string)),
    ).toMatchObject({
      id: LOST_REPLY.id,
      revision: 22,
      wroteRevision: true,
    });
  } finally {
    await storage.close();
  }
});
