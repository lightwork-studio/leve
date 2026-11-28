import { leveContract } from "@leve/contract";
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import type { HevyRoutine, Transport } from "@leve/sync";
import { TransportError } from "@leve/sync";
import initSqlJs from "sql.js";
import { beforeEach, describe, expect, it } from "vitest";
import { importHevyWorkouts, prepareHevyImport } from "../src/data/hevy-import.ts";
import {
  fetchSharedHevyRoutine,
  hevyRoutineImportSummary,
  hevyRoutineShortId,
  importHevyRoutine,
  prepareHevyRoutine,
} from "../src/data/hevy-routine-import.ts";

const SHORT_ID = "Ab3dE5fG7h9";
const ROUTINE_ID = `hevy:routine:${SHORT_ID}`;

const set = (values: Partial<HevyRoutine["exercises"][number]["sets"][number]> = {}) => ({
  type: "normal" as const,
  weightKg: null,
  reps: null,
  repRangeMin: null,
  repRangeMax: null,
  distanceMeters: null,
  durationSeconds: null,
  rpe: null,
  ...values,
});

/** A shared routine as the server passes it on (synthetic). */
function routine(): HevyRoutine {
  return {
    version: 1,
    shortId: SHORT_ID,
    title: "Push A",
    exercises: [
      {
        name: "Bench Press (Barbell)",
        hevyTemplateId: "79D0BB3A",
        exerciseType: "weight_reps",
        supersetId: null,
        restSeconds: 120,
        notes: null,
        sets: [
          set({ type: "warmup", weightKg: 40, reps: 10 }),
          set({ weightKg: 80, repRangeMin: 6, repRangeMax: 8, rpe: 8 }),
        ],
      },
      {
        // Leve's library has "Pull-up" as a bodyweight exercise, not one with added weight.
        name: "Pull Up",
        hevyTemplateId: "1B2B1E7C",
        exerciseType: "weighted_bodyweight",
        supersetId: 0,
        restSeconds: 90,
        notes: null,
        sets: [set({ weightKg: 10, reps: 6, durationSeconds: 30 })],
      },
      {
        name: "Landmine Rotation",
        hevyTemplateId: null,
        exerciseType: "weight_reps",
        supersetId: 0,
        restSeconds: 60,
        notes: null,
        sets: [set({ weightKg: 20, reps: 10 }), set({ type: "drop", weightKg: 15, reps: 12 })],
      },
    ],
  };
}

let store: DeviceStore;
beforeEach(async () => {
  const engine = createSqlJsEngine(await initSqlJs());
  store = await openDeviceStore({ engine, path: "/hevy-routine.db", appVersion: "test" });
});

describe("finding the routine in a pasted link", () => {
  it("takes the short id from the link, wherever it sits in the text", () => {
    for (const text of [
      `https://hevy.com/routine/${SHORT_ID}`,
      `http://www.hevy.com/routine/${SHORT_ID}?utm_source=share#top`,
      `hevy.com/routine/${SHORT_ID}`,
      `Try my routine: https://hevy.com/routine/${SHORT_ID} 💪`,
      `HTTPS://HEVY.COM/routine/${SHORT_ID}/`,
    ]) {
      expect(hevyRoutineShortId(text)).toBe(SHORT_ID);
    }
  });

  it("finds nothing in other links or text", () => {
    for (const text of [
      "",
      SHORT_ID,
      `https://hevy.com/workout/${SHORT_ID}`,
      `https://hevy.com.evil.example/routine/${SHORT_ID}`,
      `https://evil.example/?u=hevy.com/routine/${SHORT_ID}`,
      "https://hevy.com/routine/abc",
      `https://nothevy.com/routine/${SHORT_ID}`,
    ]) {
      expect(hevyRoutineShortId(text)).toBeNull();
    }
  });
});

describe("the routine's records", () => {
  it("builds one valid routine with ids from the link and position", async () => {
    const prepared = await prepareHevyRoutine(store, routine());
    expect(prepared.id).toBe(ROUTINE_ID);
    const content = prepared.routine.content as {
      exercises: { id: string; sets: { id: string }[] }[];
    };
    expect(content).toMatchObject({ title: "Push A", folderId: null, effortScale: "rpe" });
    expect(content.exercises.map((entry) => entry.id)).toEqual([
      `${ROUTINE_ID}:e:1`,
      `${ROUTINE_ID}:e:2`,
      `${ROUTINE_ID}:e:3`,
    ]);
    expect(content.exercises[0]?.sets.map((s) => s.id)).toEqual([
      `${ROUTINE_ID}:e:1:s:1`,
      `${ROUTINE_ID}:e:1:s:2`,
    ]);
    const normalized = leveContract.normalize("routine", prepared.routine.content);
    expect(leveContract.validateContent("routine", normalized, prepared.id)).toEqual([]);
  });

  it("uses the library's exercise only when it measures sets the same way", async () => {
    const prepared = await prepareHevyRoutine(store, routine());
    const entries = (prepared.routine.content as { exercises: Record<string, unknown>[] })
      .exercises;
    expect(entries[0]).toMatchObject({
      exerciseId: "builtin:barbell-bench-press",
      exerciseType: "weight_reps",
      useRepRange: true,
      sets: [
        { type: "warmup", weightKg: 40, reps: 10, rpe: null },
        { type: "normal", weightKg: 80, repRangeMin: 6, repRangeMax: 8, rpe: 8 },
      ],
    });
    // A weighted pull-up isn't the library's bodyweight one: a custom exercise, and the duration
    // Hevy wrote, which the type doesn't use, stays empty.
    expect(entries[1]).toMatchObject({
      exerciseId: expect.stringMatching(/^hevy:exercise:[0-9a-f]{48}$/),
      exerciseType: "weighted_bodyweight",
      supersetId: 0,
      useRepRange: false,
      sets: [{ weightKg: 10, reps: 6, durationSeconds: null }],
    });
    expect(entries[2]).toMatchObject({
      exerciseId: expect.stringMatching(/^hevy:exercise:/),
      sets: [{ type: "normal" }, { type: "drop", weightKg: 15, reps: 12 }],
    });
    expect(prepared.exercises.map((record) => record.content)).toMatchObject([
      { name: "Pull Up", type: "weighted_bodyweight", usesBodyweight: true, archived: false },
      { name: "Landmine Rotation", type: "weight_reps", usesBodyweight: false },
    ]);
  });

  it("shares custom exercises with the CSV import, keeping the existing exercise's type", async () => {
    const csv = [
      '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"',
      '"Arms","15 Nov 2026, 18:00","15 Nov 2026, 19:00","","Landmine Rotation",,"",0,"normal",,12,,,',
    ].join("\n");
    importHevyWorkouts(store, await prepareHevyImport(csv));
    const fromCsv = store.list("custom_exercise");
    expect(fromCsv).toHaveLength(1);
    expect(fromCsv[0]?.content?.type).toBe("bodyweight_reps");

    const prepared = await prepareHevyRoutine(store, routine());
    const entry = (prepared.routine.content as { exercises: Record<string, unknown>[] })
      .exercises[2];
    expect(entry).toMatchObject({
      exerciseId: fromCsv[0]?.id,
      exerciseType: "bodyweight_reps",
      // Weight isn't measured by the existing exercise's type.
      sets: [
        { weightKg: null, reps: 10 },
        { weightKg: null, reps: 12 },
      ],
    });
    expect(prepared.exercises.map((record) => record.content?.name)).toEqual(["Pull Up"]);
  });

  it("stops at a value Leve can't store", async () => {
    const tooHeavy = routine();
    const first = tooHeavy.exercises[0];
    if (first) first.sets = [set({ weightKg: 5000, reps: 1 })];
    await expect(prepareHevyRoutine(store, tooHeavy)).rejects.toThrow(/can't store/);
  });
});

describe("adding the routine", () => {
  it("adds it unfiled after the other routines, with its custom exercises", async () => {
    store.put("routine", "existing", {
      title: "Legs",
      folderId: null,
      position: 4,
      exercises: [],
    });
    const result = importHevyRoutine(store, await prepareHevyRoutine(store, routine()));
    expect(result).toBe("added");
    expect(store.get("routine", ROUTINE_ID)?.content).toMatchObject({
      title: "Push A",
      folderId: null,
      position: 5,
    });
    expect(store.list("custom_exercise")).toHaveLength(2);
    expect(hevyRoutineImportSummary(result, "Push A")).toBe('Added the routine "Push A".');
  });

  it("finds a routine imported before and changes nothing, edited or deleted", async () => {
    importHevyRoutine(store, await prepareHevyRoutine(store, routine()));
    const edited = { ...store.get("routine", ROUTINE_ID)?.content, title: "My push day" };
    store.put("routine", ROUTINE_ID, edited);

    const again = importHevyRoutine(store, await prepareHevyRoutine(store, routine()));
    expect(again).toBe("existing");
    expect(store.get("routine", ROUTINE_ID)?.content?.title).toBe("My push day");

    store.delete("routine", ROUTINE_ID);
    const afterDelete = importHevyRoutine(store, await prepareHevyRoutine(store, routine()));
    expect(afterDelete).toBe("deleted");
    expect(store.get("routine", ROUTINE_ID)?.deleted).toBe(true);
    expect(hevyRoutineImportSummary(afterDelete, "Push A")).toContain("stays deleted");
  });
});

describe("asking the server for the routine", () => {
  /** A transport that answers like a server, recording what it was asked. */
  function server(answer: () => { status: number; body: unknown }) {
    const asked: { path: string; body: unknown; headers: Record<string, string> }[] = [];
    const connect =
      (_server: string, headers: () => Promise<Record<string, string>>): Transport =>
      async (path, body) => {
        asked.push({ path, body, headers: await headers() });
        return answer();
      };
    return { connect, asked };
  }
  const signedIn = { server: "https://sync.test", token: async () => "session-token" };
  const error = (status: number, code: string, message = "") => ({
    status,
    body: { error: { code, message } },
  });

  it("sends the short id with the session token and returns the routine", async () => {
    const { connect, asked } = server(() => ({ status: 200, body: { routine: routine() } }));
    const result = await fetchSharedHevyRoutine(SHORT_ID, signedIn, connect);
    expect(result.title).toBe("Push A");
    expect(asked).toEqual([
      {
        path: "/import/hevy-routine",
        body: { shortId: SHORT_ID },
        headers: { authorization: "Bearer session-token" },
      },
    ]);
  });

  it("explains each way it can fail in plain words", async () => {
    const cases: [{ status: number; body: unknown }, RegExp][] = [
      [error(400, "invalid_request", "unknown endpoint"), /server can't import Hevy routines/],
      [error(404, "not_found", "x"), /Check the link/],
      [error(401, "unauthorized", "sign in again"), /Sign in again/],
      [
        error(422, "unsupported", "This Hevy routine has no exercises."),
        /This Hevy routine has no exercises/,
      ],
      [
        error(503, "unavailable", "This server doesn't import routines from Hevy."),
        /This server doesn't import routines from Hevy/,
      ],
      [{ status: 502, body: {} }, /can't read routines from Hevy right now/],
      [{ status: 200, body: { routine: { ...routine(), version: 2 } } }, /Update Leve/],
    ];
    for (const [answer, message] of cases) {
      const { connect } = server(() => answer);
      await expect(fetchSharedHevyRoutine(SHORT_ID, signedIn, connect)).rejects.toThrow(message);
    }
  });

  it("says when the server can't be reached", async () => {
    const offline = (): Transport => async () => {
      throw new TransportError("network down");
    };
    await expect(fetchSharedHevyRoutine(SHORT_ID, signedIn, offline)).rejects.toThrow(
      /couldn't reach its sync server/,
    );
  });
});
