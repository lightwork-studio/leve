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
import {
  ACCOUNT,
  ALREADY_APPLIED,
  afterRestore,
  changesOf,
  FIRST_LINEAGE,
  HEAD,
  LOST_REPLY,
  MCP_AUTHOR,
  MCP_CREATE,
  MCP_PATCH,
  RECEIPTS,
  RECORDS,
  RESTORED_LINEAGE,
} from "./fixtures/v1.0.0/values.ts";

// An account database written by the v1.0.0 server from phone and MCP requests
// (fixtures/v1.0.0/capture.ts). Every later release must open it in place, keep every record,
// deletion and receipt, and keep syncing with the phones and assistants that wrote it. The managed
// server opens the same file in apps/sync-cloudflare/src/do-sql.test.ts.

afterEach(removeTempDirs);

const engine = createNodeSqliteEngine();
const backup = fileURLToPath(new URL("fixtures/v1.0.0/server.sqlite", import.meta.url));
/** Three days after the capture: every receipt is still within its 90 days. */
const now = () => new Date("2026-11-13T00:00:00.000Z");
const RECORDS_BEFORE = changesOf(dumpFile(backup).records as Record<string, unknown>[]);

function placeBackup(directory: string): string {
  const path = accountDatabasePath(directory, ACCOUNT);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(backup, path);
  return path;
}

/** A database's tables and indexes, without the bookkeeping table an upgrade leaves behind. */
function layoutOf(path: string): string[] {
  return schemaOf(path).filter((line) => !line.startsWith("table storage_upgrade:"));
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

const receiptCount = (path: string) => dumpFile(path).receipts?.length;

it("is what v1.0.0 wrote: storage version 4, every kind, a receipt for every accepted write", () => {
  const source = engine.open(backup, { readOnly: true });
  try {
    expect(readStorageMeta(source)).toMatchObject({ storageVersion: 4, appVersion: "sync-node" });
  } finally {
    source.close();
  }
  expect(RECORDS_BEFORE).toMatchObject(RECORDS);
  expect(new Set(RECORDS.map((record) => record.kind)).size).toBe(13);
  expect(receiptCount(backup)).toBe(RECEIPTS);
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
    expect(account.headRevision()).toBe(HEAD);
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

it("answers the phone and the assistant that wrote it as v1.0.0 did, and keeps syncing", async () => {
  const directory = tempDir();
  const path = placeBackup(directory);
  const storage = new ServerStorage({ engine, directory, appVersion: "compatibility-test" });
  const service = new SyncService({ storage, now });
  const push = (submissions: unknown[], lineage = RESTORED_LINEAGE) =>
    service.push(ACCOUNT, { release: "1.0", lineage, submissions });
  try {
    // A submission id that v1.0.0 accepted can't be reused for other content: its receipt's
    // digest is compared before anything else.
    const reused = await push([
      { ...LOST_REPLY, content: { ...(LOST_REPLY.content as object), title: "Legs" } },
    ]);
    expect(reused.body).toMatchObject({
      results: [{ status: "invalid", code: "submission_reused" }],
    });

    // The phone never heard back about its last upload and sends it again: the same answer from
    // the receipt, including that it wrote a revision, and nothing written twice.
    const replay = await push([LOST_REPLY]);
    expect(replay.body).toMatchObject({
      results: [{ status: "accepted", submissionId: LOST_REPLY.submissionId, revision: HEAD }],
    });
    expect(replay.writtenRevisions).toBe("1");
    // A resend v1.0.0 answered without writing gets that answer again; deletes never carry the
    // written-revision flag.
    const deletion = afterRestore.find((s) => s.op === "delete");
    const repeats = await push([ALREADY_APPLIED, deletion]);
    expect(repeats.body).toMatchObject({
      results: [
        { status: "accepted", submissionId: ALREADY_APPLIED.submissionId, revision: 10 },
        { status: "accepted", submissionId: "v1-delete-folder", revision: 19 },
      ],
    });
    expect(repeats.writtenRevisions).toBe("00");
    // An assistant retries its MCP writes, an attributed create and a patch: their digests still
    // match their receipts. (Without the receipts they would land on the already-applied answer,
    // which the receipt checks below and the raw comparison in the next test rule out.)
    expect(
      await service.submit(ACCOUNT, "1.0", [MCP_CREATE], {
        lineage: RESTORED_LINEAGE,
        agent: { name: MCP_AUTHOR },
      }),
    ).toMatchObject([{ status: "accepted", revision: 22 }]);
    expect(
      await service.submit(ACCOUNT, "1.0", [MCP_PATCH], {
        lineage: RESTORED_LINEAGE,
        patch: true,
        agent: {},
      }),
    ).toMatchObject([{ status: "accepted", revision: 23 }]);
    const account = await storage.account(ACCOUNT);
    expect(account.headRevision()).toBe(HEAD);
    const receipt = (submission: { submissionId?: unknown }) =>
      account.transaction((tx) => tx.receipt(submission.submissionId as string));
    expect(receipt(MCP_CREATE)).toMatchObject({ revision: 22, wroteRevision: true });
    expect(receipt(MCP_PATCH)).toMatchObject({ revision: 23, wroteRevision: true });
    expect(receipt(ALREADY_APPLIED)).toMatchObject({ revision: 10 });
    expect(receipt(ALREADY_APPLIED)).not.toHaveProperty("wroteRevision");
    expect(receipt({ submissionId: "v1-delete-folder" })).toMatchObject({ revision: 19 });
    expect(receipt({ submissionId: "v1-delete-folder" })).not.toHaveProperty("wroteRevision");

    // A full download gives every record exactly as stored, content included.
    const pull = await service.pull(ACCOUNT, {
      release: "1.0",
      lineage: RESTORED_LINEAGE,
      cursor: 0,
    });
    expect(pull.body).toEqual({
      release: "1.0",
      cursor: HEAD,
      hasMore: false,
      changes: RECORDS_BEFORE,
    });

    // A phone still on the history the restore rolled back doesn't get to write into it.
    const stale = await push(
      [{ ...LOST_REPLY, submissionId: "v1-stale-lineage", id: "w-stale" }],
      FIRST_LINEAGE,
    );
    expect(stale).toMatchObject({ status: 409, body: { error: { code: "cursor_reset" } } });

    const next = await push([
      {
        op: "put",
        submissionId: "after-upgrade",
        kind: "body_measurement",
        id: "measurement-3",
        baseRevision: null,
        content: { bodyweightKg: 80.1, fatPercent: null, takenAt: "2026-11-12T19:00:00.000Z" },
      },
    ]);
    expect(next.body).toMatchObject({ results: [{ status: "accepted", revision: HEAD + 1 }] });
  } finally {
    await storage.close();
  }
  expect(receiptCount(path)).toBe(RECEIPTS + 1);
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
    expect(restored.restoredFrom()).toEqual({ lineage: RESTORED_LINEAGE, restorePoint: HEAD });
    expect(restored.changesAfter(0, 100).records).toMatchObject(RECORDS);
    expect(changesOf(dumpFile(accountDatabasePath(directory, ACCOUNT)).records as never)).toEqual(
      RECORDS_BEFORE,
    );
    expect(restored.transaction((tx) => tx.receipt(LOST_REPLY.submissionId as string))).toEqual(
      expect.objectContaining({ id: LOST_REPLY.id, revision: HEAD, wroteRevision: true }),
    );
    expect(
      restored.transaction((tx) => tx.receipt(ALREADY_APPLIED.submissionId as string)),
    ).not.toHaveProperty("wroteRevision");
  } finally {
    await storage.close();
  }
});
