import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LEVE_CONTRACT_DEFINITION, leveContract } from "@leve/contract";
import { deviceStorageDefinition } from "../../../src/device-schema.ts";
import { openDeviceStore } from "../../../src/device-store.ts";
import {
  buildDeviceFixture,
  engine,
  removeTempDirs,
  tempDir,
} from "../../../src/test-support/fixtures.ts";

// Captures a phone's database with the actual v1.0.0 writers before declaring the first release.
// Tests open the checked-in backup directly so later changes to these writers cannot change the
// input. The server's account database is captured through the sync service, in
// packages/sync/test/fixtures/v1.0.0, and the self-hosted server's accounts.db in
// apps/sync-node/test/fixtures/v1.0.0.
const manifest = JSON.parse(
  readFileSync(new URL("../../../../../frozen-paths.json", import.meta.url), "utf8"),
) as { shipped: string[] };
if (manifest.shipped.includes("1.0")) throw new Error("The 1.0 baseline has shipped");

const appVersion = "1.0.0";
const now = "2026-11-10T18:05:00.000Z";
const directory = tempDir();

try {
  // The phone: synced, downloaded, pending, in-flight, conflicting, invalid and partially synced
  // records, deletions and a running workout, written by the v1.0.0 device layout.
  const phonePath = join(directory, "phone.db");
  await buildDeviceFixture(phonePath, engine, "1.0", {
    definition: deviceStorageDefinition(),
    contract: leveContract,
    appVersion,
  });
  const phone = await openDeviceStore({
    engine,
    path: phonePath,
    appVersion,
    now: () => now,
    randomId: () => "unused-submission",
  });
  try {
    // A v1.0.0 phone negotiates every 1.0 feature and holds notes, replies and rest preferences.
    phone.setNegotiated("1.0", Object.keys(LEVE_CONTRACT_DEFINITION.features), "lineage-1");
    const noted = phone.applyPull(
      [
        {
          state: "live",
          kind: "workout_note",
          id: "wn-1",
          revision: 17,
          content: {
            workoutId: "w-done",
            pinned: true,
            text: "Keep the elbows tucked on bench.",
            createdAt: "2026-11-09T18:10:00.000Z",
            agent: null,
          },
        },
        {
          state: "live",
          kind: "workout_note_comment",
          id: "wc-1",
          revision: 18,
          content: {
            noteId: "wn-1",
            text: "Bar speed looked better on the last set.",
            createdAt: "2026-11-09T20:00:00.000Z",
            agent: "Coach",
          },
        },
        {
          state: "live",
          kind: "exercise_note",
          id: "xn-1",
          revision: 19,
          content: {
            exerciseId: "barbell-squat",
            workoutId: null,
            pinned: false,
            text: "Belt from 140 kg.",
            createdAt: "2026-11-08T09:00:00.000Z",
            agent: null,
          },
        },
        {
          state: "live",
          kind: "workout_rest",
          id: "w-done",
          revision: 20,
          content: { workoutId: "w-done", seconds: 150 },
        },
      ],
      20,
      { cursor: 14, lineage: "lineage-1" },
    );
    if (!noted) throw new Error("capture: the notes page was dropped");
    phone.put("workout_rest", "w-live", { workoutId: "w-live", seconds: 210 });
    phone.put("workout_note", "wn-live", {
      workoutId: "w-live",
      pinned: false,
      text: "Knee felt fine today.",
      createdAt: "2026-11-10T08:40:00.000Z",
      agent: null,
    });

    // An unsent routine edit keeps the server copy it started from.
    const routine = phone.get("routine", "r-1");
    if (!routine?.content || routine.server?.revision !== 11) {
      throw new Error("capture: expected the synced routine r-1");
    }
    phone.put("routine", "r-1", { ...routine.content, title: "Push A (deload)" });
    await engine.backup(phone.db, join(directory, "device.sqlite"));
  } finally {
    phone.close();
  }

  copyFileSync(join(directory, "device.sqlite"), new URL("device.sqlite", import.meta.url));
} finally {
  removeTempDirs();
}
