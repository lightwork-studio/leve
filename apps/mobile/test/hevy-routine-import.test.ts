import { leveContract } from "@leve/contract";
import type { HevyRoutine } from "@leve/hevy";
import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { beforeEach, describe, expect, it } from "vitest";
import { importHevyWorkouts, prepareHevyImport } from "../src/data/hevy-import.ts";
import {
  fetchSharedHevyRoutine,
  HevyRoutineImportError,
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
        sets: [set({ weightKg: 10, reps: 6, durationSeconds: 30 })],
      },
      {
        name: "Landmine Rotation",
        hevyTemplateId: null,
        exerciseType: "weight_reps",
        supersetId: 0,
        restSeconds: 60,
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
    const prepared = await prepareHevyRoutine(store, SHORT_ID, routine());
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

  it("makes a custom exercise when the targets need what the library's type lacks", async () => {
    const prepared = await prepareHevyRoutine(store, SHORT_ID, routine());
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

  it("gives a custom exercise the library exercise's muscles, as the CSV import does", async () => {
    // A pull-up with added weight isn't the library's bodyweight one, but works the same muscles.
    const csv = [
      '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"',
      '"Back","15 Nov 2026, 18:00","15 Nov 2026, 19:00","","Pull Up",,"",0,"normal",10,6,,,',
    ].join("\n");
    const [fromCsv] = await prepareHevyImport(csv);
    const csvPullUp = fromCsv?.records.find((record) => record.kind === "custom_exercise");
    const prepared = await prepareHevyRoutine(store, SHORT_ID, routine());
    const [pullUp, landmine] = prepared.exercises;
    const details = ({
      primaryMuscle,
      secondaryMuscles,
      equipment,
    }: Record<string, unknown> = {}) => ({ primaryMuscle, secondaryMuscles, equipment });
    expect(details(pullUp?.content)).toEqual({
      primaryMuscle: "lats",
      secondaryMuscles: ["biceps", "upper_back"],
      equipment: "none",
    });
    expect(pullUp?.id).toBe(csvPullUp?.id);
    expect(details(pullUp?.content)).toEqual(details(csvPullUp?.content));
    // Nothing in the library is like a landmine rotation.
    expect(landmine?.content?.name).toBe("Landmine Rotation");
    expect(details(landmine?.content)).toEqual({
      primaryMuscle: "other",
      secondaryMuscles: [],
      equipment: "other",
    });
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

    const prepared = await prepareHevyRoutine(store, SHORT_ID, routine());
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

  it("keeps the library's exercise when its type fits the targets, as the CSV import does", async () => {
    const shared = routine();
    // Hevy calls a pull-up "bodyweight_reps" (added weight allowed); without added weight the
    // library's bodyweight Pull-up fits.
    shared.exercises = [
      {
        name: "Pull Up",
        hevyTemplateId: "1B2B1E7C",
        exerciseType: "weighted_bodyweight",
        supersetId: null,
        restSeconds: 90,
        sets: [set({ reps: 8 }), set({ weightKg: 0, repRangeMin: 6, repRangeMax: 10 })],
      },
    ];
    const prepared = await prepareHevyRoutine(store, SHORT_ID, shared);
    const [entry] = (prepared.routine.content as { exercises: Record<string, unknown>[] })
      .exercises;
    expect(entry).toMatchObject({
      exerciseId: "builtin:pull-up",
      exerciseType: "bodyweight_reps",
      exerciseName: "Pull-up",
      sets: [
        { reps: 8, weightKg: null },
        { repRangeMin: 6, repRangeMax: 10, weightKg: null },
      ],
    });
    expect(prepared.exercises).toEqual([]);
  });

  it("carries floors and steps over from the reps, as the CSV import does", async () => {
    const shared = routine();
    shared.exercises = [
      {
        name: "Stairmaster",
        hevyTemplateId: null,
        exerciseType: "duration",
        supersetId: null,
        restSeconds: 0,
        sets: [set({ reps: 40, durationSeconds: 600 })],
      },
    ];
    const prepared = await prepareHevyRoutine(store, SHORT_ID, shared);
    const [entry] = (prepared.routine.content as { exercises: Record<string, unknown>[] })
      .exercises;
    expect(entry).toMatchObject({
      exerciseId: "builtin:stairmaster",
      exerciseType: "floors_duration",
      sets: [{ count: 40, reps: null, durationSeconds: 600 }],
    });
  });

  it("gives a name used twice with different types one custom exercise, of the first type", async () => {
    const shared = routine();
    const landmine = shared.exercises[2];
    if (!landmine) throw new Error("fixture");
    shared.exercises.push({
      ...landmine,
      exerciseType: "duration",
      sets: [set({ durationSeconds: 45, weightKg: 20 })],
    });
    const prepared = await prepareHevyRoutine(store, SHORT_ID, shared);
    const entries = (prepared.routine.content as { exercises: Record<string, unknown>[] })
      .exercises;
    expect(entries[3]).toMatchObject({
      exerciseId: entries[2]?.exerciseId,
      exerciseType: "weight_reps",
      sets: [{ weightKg: 20, durationSeconds: null }],
    });
    expect(
      prepared.exercises.filter((record) => record.id === entries[2]?.exerciseId),
    ).toHaveLength(1);
  });

  it("stops at a value Leve can't store", async () => {
    const tooHeavy = routine();
    const first = tooHeavy.exercises[0];
    if (first) first.sets = [set({ weightKg: 5000, reps: 1 })];
    await expect(prepareHevyRoutine(store, SHORT_ID, tooHeavy)).rejects.toThrow(/can't store/);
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
    const result = importHevyRoutine(store, await prepareHevyRoutine(store, SHORT_ID, routine()));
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
    importHevyRoutine(store, await prepareHevyRoutine(store, SHORT_ID, routine()));
    const edited = { ...store.get("routine", ROUTINE_ID)?.content, title: "My push day" };
    store.put("routine", ROUTINE_ID, edited);

    const again = importHevyRoutine(store, await prepareHevyRoutine(store, SHORT_ID, routine()));
    expect(again).toBe("existing");
    expect(store.get("routine", ROUTINE_ID)?.content?.title).toBe("My push day");

    store.delete("routine", ROUTINE_ID);
    const afterDelete = importHevyRoutine(
      store,
      await prepareHevyRoutine(store, SHORT_ID, routine()),
    );
    expect(afterDelete).toBe("deleted");
    expect(store.get("routine", ROUTINE_ID)?.deleted).toBe(true);
    expect(hevyRoutineImportSummary(afterDelete, "Push A")).toContain("stays deleted");
  });
});

describe("asking the import Worker for the routine", () => {
  const WORKER = "https://import.test";
  /** A fetch that answers like the Worker, recording what it was asked. */
  function worker(answer: () => { status: number; body: unknown } | Response) {
    const asked: { url: string; init: RequestInit }[] = [];
    const fetch = (async (url: string | URL, init: RequestInit = {}) => {
      asked.push({ url: String(url), init });
      const reply = answer();
      return reply instanceof Response
        ? reply
        : Response.json(reply.body, { status: reply.status });
    }) as typeof globalThis.fetch;
    return { fetch, asked };
  }
  const error = (status: number, code: string, message = "") => ({
    status,
    body: { error: { code, message } },
  });

  it("asks for the short id, without any sign-in, and returns the routine", async () => {
    const { fetch, asked } = worker(() => ({ status: 200, body: { routine: routine() } }));
    const result = await fetchSharedHevyRoutine(SHORT_ID, WORKER, fetch);
    expect(result.title).toBe("Push A");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe(`${WORKER}/routine/${SHORT_ID}`);
    expect(asked[0]?.init.redirect).toBe("error");
    expect(new Headers(asked[0]?.init.headers).has("authorization")).toBe(false);
  });

  it("explains each way it can fail in plain words", async () => {
    const cases: [{ status: number; body: unknown } | Response, RegExp][] = [
      [error(404, "not_found", "x"), /Check the link/],
      [error(400, "invalid_request", "x"), /isn't a Hevy routine link/],
      [error(429, "too_many_requests", "x"), /Wait a minute/],
      [
        error(422, "unsupported", "This Hevy routine has no exercises."),
        /This Hevy routine has no exercises/,
      ],
      [error(503, "unavailable", "anything"), /can't read routines from Hevy right now/],
      [new Response("<html>bad gateway</html>", { status: 502 }), /right now/],
      [{ status: 200, body: { routine: { ...routine(), version: 2 } } }, /Update Leve/],
    ];
    for (const [answer, message] of cases) {
      const { fetch } = worker(() => answer);
      await expect(fetchSharedHevyRoutine(SHORT_ID, WORKER, fetch)).rejects.toThrow(message);
    }
  });

  it("refuses a routine other than the one asked for, and builds the id from the link", async () => {
    const other = { ...routine(), shortId: "Zz9yX8wV7u6" };
    const { fetch } = worker(() => ({ status: 200, body: { routine: other } }));
    await expect(fetchSharedHevyRoutine(SHORT_ID, WORKER, fetch)).rejects.toThrow(
      /different routine/,
    );
    const prepared = await prepareHevyRoutine(store, SHORT_ID, other);
    expect(prepared.id).toBe(ROUTINE_ID);
  });

  it("refuses a malformed answer with a message, never a crash", async () => {
    const good = routine();
    const first = good.exercises[0];
    if (!first) throw new Error("fixture");
    const broken: unknown[] = [
      null,
      "routine",
      { ...good, exercises: "none" },
      { ...good, title: 7 },
      { ...good, exercises: [null] },
      { ...good, exercises: [{ ...first, sets: "none" }] },
      { ...good, exercises: [{ ...first, sets: [null] }] },
      { ...good, exercises: [{ ...first, exerciseType: "custom_metric" }] },
      { ...good, exercises: [{ ...first, name: "" }] },
      { ...good, exercises: [{ ...first, sets: [{ ...set(), type: "superset" }] }] },
      { ...good, exercises: [{ ...first, sets: [{ ...set(), reps: "8" }] }] },
    ];
    for (const routineAnswer of broken) {
      const { fetch } = worker(() => ({ status: 200, body: { routine: routineAnswer } }));
      const result = fetchSharedHevyRoutine(SHORT_ID, WORKER, fetch);
      await expect(result).rejects.toThrow(HevyRoutineImportError);
      await expect(result).rejects.toThrow(/couldn't read the routine/);
    }
  });

  it("says when the Worker can't be reached, and when the build has none", async () => {
    const offline = (async () => {
      throw new TypeError("Network request failed");
    }) as typeof globalThis.fetch;
    await expect(fetchSharedHevyRoutine(SHORT_ID, WORKER, offline)).rejects.toThrow(
      /couldn't reach its Hevy import/,
    );
    const { fetch, asked } = worker(() => ({ status: 200, body: { routine: routine() } }));
    await expect(fetchSharedHevyRoutine(SHORT_ID, "", fetch)).rejects.toThrow(
      /can't import Hevy links/,
    );
    expect(asked).toEqual([]);
  });
});
