import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { createNodeSqliteEngine } from "@leve/storage/node";
import { afterEach, expect, it } from "vitest";
import {
  dumpFile,
  removeTempDirs,
  schemaOf,
  tempDir,
} from "../../../packages/storage/src/test-support/fixtures.ts";
import { Accounts, deviceAuthenticator } from "../src/accounts.ts";
import { ALEX, ALEX_IPAD, ALEX_PHONE, SAM, SAM_CODE } from "./fixtures/v1.0.0/values.ts";

// The accounts.db written by v1.0.0 (fixtures/v1.0.0/capture.ts): the accounts an operator made,
// the phones paired with them and a pairing code not used yet. Every later release must open it
// in place, keep every phone signed in and keep every value. Accounts refuses a layout version it
// doesn't know, so a new ACCOUNTS_VERSION without an upgrade from version 1 fails here.

afterEach(removeTempDirs);

const engine = createNodeSqliteEngine();
const LATER = Date.parse("2026-12-01T09:00:00.000Z");

function copyOfBackup(): string {
  const path = join(tempDir(), "accounts.db");
  copyFileSync(new URL("fixtures/v1.0.0/accounts.sqlite", import.meta.url), path);
  return path;
}

it.each([
  ["in WAL mode", true],
  ["in the default journal mode", false],
])("opens the v1.0.0 accounts database %s and keeps every account, phone and code", (_, wal) => {
  const path = copyOfBackup();
  const before = dumpFile(path);
  expect(before.meta).toEqual([{ id: 1, version: 1 }]);
  Accounts.open({ engine, path, wal, now: () => new Date(LATER) }).close();

  const after = dumpFile(path);
  for (const [table, rows] of Object.entries(before)) {
    if (table === "meta") continue;
    // A later layout may add columns, but it keeps each v1.0.0 value.
    expect(after[table], table).toMatchObject(rows);
  }
  const fresh = join(tempDir(), "fresh.db");
  Accounts.open({ engine, path: fresh }).close();
  expect(schemaOf(path)).toEqual(schemaOf(fresh));
});

it("keeps v1.0.0 phones signed in to their own account", async () => {
  const path = copyOfBackup();
  const accounts = Accounts.open({ engine, path, wal: true, now: () => new Date(LATER) });
  try {
    expect(accounts.listAccounts()).toEqual([
      { ...ALEX, createdAt: "2026-11-10T18:05:00.000Z", devices: 2 },
      { ...SAM, createdAt: "2026-11-10T18:05:00.000Z", devices: 0 },
    ]);
    expect(accounts.listDevices(ALEX.name)).toEqual([
      {
        id: ALEX_PHONE.id,
        account: ALEX.id,
        name: ALEX_PHONE.name,
        createdAt: "2026-11-10T18:05:00.000Z",
        lastUsedAt: "2026-11-10T21:07:00.000Z",
      },
      {
        id: ALEX_IPAD.id,
        account: ALEX.id,
        name: ALEX_IPAD.name,
        createdAt: "2026-11-10T18:06:00.000Z",
        lastUsedAt: "2026-11-10T18:06:00.000Z",
      },
    ]);
    const auth = deviceAuthenticator(accounts);
    for (const device of [ALEX_PHONE, ALEX_IPAD]) {
      expect(await auth(device.token)).toEqual({
        principal: {
          account: ALEX.id,
          client: { kind: "device", id: device.id, name: device.name },
        },
      });
    }
    expect(await auth("v1-unknown-token")).toEqual({ refused: true });

    // Sam's code ran out long ago; a new one pairs a phone with Sam's account.
    expect(accounts.pair(SAM_CODE, "Sam's iPhone")).toBeNull();
    const { code } = accounts.createPairing(SAM.name);
    expect(accounts.pair(code, "Sam's iPhone")).toMatchObject({ account: SAM.id });
    expect(accounts.revokeDevice(ALEX_IPAD.id)).toBe(true);
    expect(await auth(ALEX_IPAD.token)).toEqual({ refused: true });
  } finally {
    accounts.close();
  }
});

it("keeps a v1.0.0 pairing code working until it runs out", () => {
  // Sam's code was made at 21:07 on the capture day and works for 15 minutes.
  const accounts = Accounts.open({
    engine,
    path: copyOfBackup(),
    wal: true,
    now: () => new Date("2026-11-10T21:10:00.000Z"),
  });
  try {
    expect(accounts.pair(SAM_CODE, "Sam's iPhone")).toMatchObject({ account: SAM.id });
    expect(accounts.pair(SAM_CODE, "Another phone")).toBeNull();
  } finally {
    accounts.close();
  }
});
