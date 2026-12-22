import { join } from "node:path";
import type { Change, JsonObject } from "@leve/contract";
import { afterAll, expect, it } from "vitest";
import { previewContract } from "../../contract/test/support/preview-contract.ts";
import { openDeviceStore } from "../src/device-store.ts";
import { engine, removeTempDirs, tempDir } from "../src/test-support/fixtures.ts";

afterAll(removeTempDirs);

function exercise(id: string, weightKg: number) {
  return {
    id,
    exerciseId: id,
    exerciseName: id,
    exerciseType: "weight_reps",
    supersetId: null,
    restSeconds: 90,
    useRepRange: false,
    sets: [
      {
        id: `${id}-set`,
        type: "normal",
        weightKg,
        reps: 8,
        repRangeMin: null,
        repRangeMax: null,
        durationSeconds: null,
        distanceMeters: null,
        count: null,
        rpe: null,
      },
    ],
  };
}

function routine(bench: number, squat: number): JsonObject {
  return {
    title: "Strength",
    folderId: null,
    position: 1,
    effortScale: null,
    exercises: [exercise("bench", bench), exercise("squat", squat)],
  };
}

function version(revision: number, content: JsonObject): Change {
  return { kind: "routine", id: "r", revision, state: "live", content };
}

async function openRoutineDatabase(path = join(tempDir(), "routine.db")) {
  const store = await openDeviceStore({ engine, path, appVersion: "test" });
  store.bindAccount("server", "account");
  store.setNegotiated("1.0", [], "lineage");
  return store;
}

it("merges against the saved starting copy after restart and checks a racing write again", async () => {
  const path = join(tempDir(), "routine.db");
  const first = await openRoutineDatabase(path);
  first.applyPull([version(15, routine(30, 60))], 15);
  first.put("routine", "r", routine(35, 60));
  first.close();

  const store = await openRoutineDatabase(path);
  try {
    store.applyPull([version(20, routine(30, 70))], 20);
    const [outgoing] = store.prepareSubmissions("1.0");
    if (!outgoing) throw Error("Missing merged upload");
    expect(outgoing.submission).toMatchObject({
      baseRevision: 20,
      content: routine(35, 70),
    });

    store.applyPushResults([
      {
        status: "conflict",
        reason: "stale",
        submissionId: outgoing.submission.submissionId,
        current: version(21, routine(40, 80)),
      },
    ]);
    expect(store.prepareSubmissions("1.0")).toEqual([]);
    expect(store.routineConflictVersions("r")).toEqual({
      phone: routine(35, 80),
      account: routine(40, 80),
    });
  } finally {
    store.close();
  }
});

it.each([
  { receipt: "an accepted write", written: true },
  { receipt: "an identical accepted version", written: false },
])("uses $receipt as the starting copy for edits made during the upload", async ({ written }) => {
  const store = await openRoutineDatabase();
  try {
    store.applyPull([version(15, routine(30, 60))], 15);
    store.put("routine", "r", routine(35, 60));
    const [outgoing] = store.prepareSubmissions("1.0");
    if (!outgoing) throw Error("Missing initial upload");
    const { submissionId } = outgoing.submission;
    store.put("routine", "r", routine(45, 60));
    store.applyPushResults(
      [{ status: "accepted", revision: 19, submissionId }],
      new Set(written ? [submissionId] : []),
    );

    // The other writer restored the original bench value after seeing the intermediate edit.
    store.applyPull([version(20, routine(30, 70))], 20);
    expect(store.routineConflictVersions("r")).toEqual({
      phone: routine(45, 70),
      account: routine(30, 70),
    });
  } finally {
    store.close();
  }
});

it("keeps a concurrent reorder for whole-routine review", async () => {
  const store = await openRoutineDatabase();
  try {
    store.applyPull([version(15, routine(30, 60))], 15);
    store.put("routine", "r", routine(35, 60));
    const reordered = {
      ...routine(30, 70),
      exercises: [exercise("squat", 70), exercise("bench", 30)],
    };
    store.applyPull([version(20, reordered)], 20);
    expect(store.routineConflictVersions("r")).toBeNull();
    expect(store.get("routine", "r")).toMatchObject({
      status: "conflict",
      content: routine(35, 60),
      server: { content: reordered },
    });
  } finally {
    store.close();
  }
});

it("keeps a later undo when a stale retry may already have committed", async () => {
  const path = join(tempDir(), "lost-routine-receipt.db");
  const first = await openRoutineDatabase(path);
  first.applyPull([version(15, routine(30, 60))], 15);
  first.put("routine", "r", routine(35, 60));
  const [outgoing] = first.prepareSubmissions("1.0");
  if (!outgoing) throw Error("Missing initial upload");
  // The request committed, its reply was lost, and the lifter undid their edit.
  first.put("routine", "r", routine(30, 60));
  first.close();

  const store = await openRoutineDatabase(path);
  try {
    // The receipt expired and another phone has since changed squat. The retry is stale.
    expect(store.prepareSubmissions("1.0")).toEqual([outgoing]);
    store.applyPushResults([
      {
        status: "conflict",
        reason: "stale",
        submissionId: outgoing.submission.submissionId,
        current: version(20, routine(35, 70)),
      },
    ]);
    expect(store.routineConflictVersions("r")).toBeNull();
    expect(store.get("routine", "r")).toMatchObject({
      status: "conflict",
      content: routine(30, 60),
      server: { content: routine(35, 70) },
    });
  } finally {
    store.close();
  }
});

it("uses whole-routine review after the account history changes", async () => {
  const store = await openRoutineDatabase();
  try {
    store.applyPull([version(15, routine(30, 60))], 15);
    store.put("routine", "r", routine(35, 60));
    store.resetForServerRestore();
    store.setNegotiated("1.0", [], "restored-lineage");
    store.applyPull([version(20, routine(30, 70))], 20);
    store.completeRestore();
    // Pending local work is offered to the restored server without its old revision.
    const [outgoing] = store.prepareSubmissions("1.0");
    if (!outgoing) throw Error("Missing upload after restore");
    expect(outgoing.submission.baseRevision).toBeNull();
    store.applyPushResults([
      {
        status: "conflict",
        reason: "exists",
        submissionId: outgoing.submission.submissionId,
        current: version(20, routine(30, 70)),
      },
    ]);
    expect(store.routineConflictVersions("r")).toBeNull();
    expect(store.get("routine", "r")).toMatchObject({
      status: "conflict",
      content: routine(35, 60),
      server: { content: routine(30, 70) },
    });
  } finally {
    store.close();
  }
});

it.each([
  { release: "1.2", combines: false },
  { release: "2.0", combines: true },
] as const)(
  "combines routine edits on release $release only if it has every routine field: $combines",
  async ({ release, combines }) => {
    const store = await openDeviceStore({
      engine,
      path: join(tempDir(), "routine.db"),
      appVersion: "test",
      contract: previewContract,
    });
    try {
      store.bindAccount("server", "account");
      store.setNegotiated(release, [], "lineage");
      // The preview's 1.2 has no routine effort scale, so its copies can't be starting copies.
      const copy = (bench: number, squat: number) => {
        const { effortScale, ...rest } = routine(bench, squat);
        return release === "1.2" ? rest : { ...rest, effortScale };
      };
      store.applyPull([version(15, copy(30, 60))], 15, { cursor: 0, lineage: "lineage", release });
      store.put("routine", "r", routine(35, 60));
      store.applyPull([version(20, copy(30, 70))], 20, { cursor: 15, lineage: "lineage", release });
      // Combined, the edit builds on the newer copy at once; otherwise the whole routine is reviewed.
      expect(store.get("routine", "r")).toMatchObject(
        combines
          ? { status: "pending", baseRevision: 20, content: routine(35, 70) }
          : { status: "conflict", baseRevision: 15, content: routine(35, 60) },
      );
    } finally {
      store.close();
    }
  },
);

it.each([{ pages: 1 }, { pages: 2 }])(
  "combines independent edits once the download for a newer release ends, in $pages page(s)",
  async ({ pages }) => {
    const store = await openRoutineDatabase();
    try {
      store.applyPull([version(15, routine(30, 60))], 15);
      store.put("routine", "r", routine(35, 60));
      store.setNegotiated("1.1", [], "lineage");
      expect(store.syncState()).toMatchObject({ refreshFrom: "1.0", cursor: 0 });
      const page = { lineage: "lineage", release: "1.1" as const };
      store.applyPull([version(20, routine(30, 70))], 20, {
        ...page,
        cursor: 0,
        lastPage: pages === 1,
      });
      if (pages === 2) {
        // Nothing is combined against a download that is still running.
        expect(store.get("routine", "r")?.status).toBe("conflict");
        store.applyPull([], 21, { ...page, cursor: 20, lastPage: true });
      }
      expect(store.syncState().refreshFrom).toBeNull();
      expect(store.get("routine", "r")).toMatchObject({
        status: "pending",
        content: routine(35, 70),
      });
      expect(store.prepareSubmissions("1.1")[0]?.submission).toMatchObject({
        baseRevision: 20,
        content: routine(35, 70),
      });
    } finally {
      store.close();
    }
  },
);

it("keeps a clash found by the download for a newer release for review", async () => {
  const store = await openRoutineDatabase();
  try {
    store.applyPull([version(15, routine(30, 60))], 15);
    store.put("routine", "r", routine(35, 60));
    store.setNegotiated("1.1", [], "lineage");
    store.applyPull([version(20, routine(40, 70))], 20, {
      cursor: 0,
      lineage: "lineage",
      release: "1.1",
      lastPage: true,
    });
    expect(store.get("routine", "r")).toMatchObject({
      status: "conflict",
      problem: { reason: "stale" },
    });
    expect(store.routineConflictVersions("r")).toEqual({
      phone: routine(35, 70),
      account: routine(40, 70),
    });
  } finally {
    store.close();
  }
});

const entry = (restSeconds: number): JsonObject => ({
  workoutId: "w",
  position: 1,
  exerciseId: "bench",
  exerciseName: "bench",
  exerciseType: "weight_reps",
  supersetId: null,
  restSeconds,
  doubleDumbbellVolume: false,
});

const entryVersion = (revision: number, restSeconds: number): Change => ({
  kind: "workout_exercise",
  id: "e",
  revision,
  state: "live",
  content: entry(restSeconds),
});

/** Leaves the phone's edit as the 1.0 app stored it: without the field release 1.1 added. */
const savedBefore11 = (store: Awaited<ReturnType<typeof openRoutineDatabase>>) =>
  store.db.run(
    "UPDATE records SET local_content = json_remove(local_content, '$.replacedPlanExercise') WHERE id = 'e'",
  );

it("settles an edit saved before the app knew a field when the server has the same edit", async () => {
  const store = await openRoutineDatabase();
  try {
    store.applyPull([entryVersion(15, 90)], 15);
    store.put("workout_exercise", "e", entry(120));
    savedBefore11(store);
    store.applyPull([entryVersion(20, 120)], 20);
    expect(store.get("workout_exercise", "e")).toMatchObject({ status: "synced", problem: null });
  } finally {
    store.close();
  }
});

it("settles a conflict saved before the app knew a field when the restored server has the same", async () => {
  const store = await openRoutineDatabase();
  try {
    store.applyPull([entryVersion(15, 90)], 15);
    store.put("workout_exercise", "e", entry(120));
    store.applyPull([entryVersion(20, 60)], 20);
    expect(store.get("workout_exercise", "e")?.status).toBe("conflict");
    savedBefore11(store);
    store.resetForServerRestore();
    store.applyPull([entryVersion(12, 120)], 12);
    expect(store.get("workout_exercise", "e")).toMatchObject({ status: "synced", problem: null });
  } finally {
    store.close();
  }
});
