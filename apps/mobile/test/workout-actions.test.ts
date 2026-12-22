import type { Submission, SubmissionResult } from "@leve/contract";
import { type DeviceStore, openDeviceStore, verifyDeviceRecords } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { expect, it, vi } from "vitest";
import { addExerciseNote, editExerciseNote, notesWrittenIn } from "../src/data/exercise-notes.ts";
import { EXERCISES } from "../src/data/exercises.ts";
import { newId } from "../src/data/ids.ts";
import {
  liveData,
  progressData,
  readAllWorkoutTrees,
  readSettings,
  readWorkoutTree,
  workoutDetail,
} from "../src/data/read.ts";
import { createRoutine } from "../src/data/routine-actions.ts";
import { seedSyntheticData } from "../src/data/seed.ts";
import {
  addExercise,
  addSelectedExercises,
  addSet,
  beginRoutineWorkout,
  beginWorkout,
  discardActiveWorkout,
  discardWorkout,
  finishWorkout,
  leaveWorkoutSuperset,
  logSet,
  moveWorkoutExercise,
  removeWorkoutExercise,
  removeWorkoutSet,
  replaceWorkoutExercise,
  setExerciseRest,
  supersetWithPrevious,
  unlogSet,
  updateRunningWorkoutDetails,
  updateSet,
  updateWorkoutDetails,
  WorkoutActionError,
  workoutRest,
} from "../src/data/workout-actions.ts";
import {
  replaceReviewedActiveWorkout,
  workoutDeletionSnapshot,
} from "../src/data/workout-review.ts";
import { setProgress } from "../src/model/live.ts";

const SQL = await initSqlJs();
const open = async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/a.db",
    appVersion: "test",
  });
  seedSyntheticData(store, new Date(2026, 10, 12, 20));
  return store;
};

it("runs one workout from a routine through to the end", { timeout: 60_000 }, async () => {
  const store = await open();
  const id = beginWorkout(store, "seed-routine-push");
  // Starting again opens the same workout: one runs at a time.
  expect(beginWorkout(store, "seed-routine-legs")).toBe(id);
  let live = liveData(store);
  expect(live?.tree.workout.content).toMatchObject({
    title: "Push day",
    endedAt: null,
    routineId: "seed-routine-push",
  });
  expect(live?.tree.entries).toHaveLength(5);

  const first = live?.tree.entries[0]?.sets[0];
  if (!first) throw new Error("no set");
  logSet(store, first.id, { weightKg: 82.5, reps: 8 });
  live = liveData(store);
  expect(live?.tree.entries[0]?.sets[0]?.content).toMatchObject({ weightKg: 82.5, reps: 8 });
  expect(live?.tree.entries[0]?.sets[0]?.content.completedAt).not.toBeNull();
  expect(live?.summary).toMatchObject({ sets: 1, volumeKg: 660 });

  unlogSet(store, first.id);
  expect(liveData(store)?.summary.sets).toBe(0);
  logSet(store, first.id, { weightKg: 82.5, reps: 8 });

  const entryId = live?.tree.entries[0]?.entry.id as string;
  addSet(store, entryId);
  expect(liveData(store)?.tree.entries[0]?.sets.map((s) => s.content.position)).toEqual([
    1, 2, 3, 4,
  ]);
  addExercise(store, id, EXERCISES.curl, 90);
  expect(liveData(store)?.tree.entries.at(-1)?.entry.content).toMatchObject({
    exerciseName: "Biceps Curl",
    position: 6,
    restSeconds: 90,
  });

  finishWorkout(store, id, {
    title: " Push day ",
    note: { text: " Felt good ", pinned: true },
    countForRoutine: false,
  });
  expect(store.activeWorkout()).toBeNull();
  const done = store.get("workout", id)?.content as Record<string, unknown>;
  expect(done).toMatchObject({ routineId: null, title: "Push day" });
  expect(done.endedAt).not.toBeNull();
  // Not counted for its routine, the note has no later workouts to be pinned in. (The seeded
  // push days have notes of their own.)
  expect(
    store
      .list("workout_note")
      .filter((note) => note.content?.workoutId === id)
      .map((note) => note.content),
  ).toEqual([
    { workoutId: id, pinned: false, text: "Felt good", createdAt: expect.any(String), agent: null },
  ]);
  // Only what was logged stays: the bench press with its one logged set.
  const entries = store.list("workout_exercise", { parentId: id });
  expect(entries.map((e) => e.content?.exerciseName)).toEqual(["Bench Press"]);
  expect(store.list("workout_set", { parentId: entries[0]?.id as string })).toHaveLength(1);
  store.close();
});

it("names an untitled workout and discards one completely", { timeout: 60_000 }, async () => {
  const store = await open();
  const id = beginWorkout(store);
  addExercise(store, id, EXERCISES.squat, 120);
  const [squat] = store.list("workout_exercise", { parentId: id });
  const [first] = store.list("workout_set", { parentId: squat?.id as string });
  logSet(store, first?.id as string, { weightKg: 100, reps: 5 });
  finishWorkout(store, id, { title: "", countForRoutine: true });
  expect(String(store.get("workout", id)?.content?.title)).toMatch(/workout$/);

  const other = beginWorkout(store);
  addExercise(store, other, EXERCISES.bench, 120);
  discardWorkout(store, other);
  expect(store.activeWorkout()).toBeNull();
  expect(store.get("workout", other)).toBeNull();
  expect(store.list("workout_exercise", { parentId: other })).toEqual([]);
  store.close();
});

it("keeps a reopened workout active if its only set has no completion timestamp field", async () => {
  const engine = createSqlJsEngine(SQL);
  const options = { engine, path: "/omitted-completion.db", appVersion: "test" };
  let store = await openDeviceStore(options);
  try {
    const id = beginWorkout(store);
    const entry = addExercise(store, id, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    store.db.run(
      "UPDATE records SET local_content=json_remove(local_content,'$.completedAt') WHERE kind='workout_set' AND id=?",
      [set.id],
    );
    expect(verifyDeviceRecords(store.db, store.contract)).toEqual([]);
    store.close();
    store = await openDeviceStore(options);
    const single = readWorkoutTree(store, id);
    const all = readAllWorkoutTrees(store).find((tree) => tree.workout.id === id);
    if (!single || !all) throw Error("Workout missing");
    expect(setProgress(single)).toEqual({ done: 0, total: 1 });
    expect(setProgress(all)).toEqual({ done: 0, total: 1 });
    expect(() =>
      finishWorkout(store, id, { title: "Still training", countForRoutine: false }),
    ).toThrow(/Log at least one set/);
    expect(store.activeWorkout()?.id).toBe(id);
    expect(store.list("workout_set", { parentId: entry }).map((row) => row.id)).toEqual([set.id]);
    const parent = store.get("workout_exercise", entry)?.content;
    const displayed = single.entries[0]?.sets[0]?.content;
    if (!displayed || !parent) throw Error("Missing editable set");
    const opened = {
      id: set.id,
      values: displayed,
      parent,
      exerciseType: String(parent.exerciseType),
    };
    updateSet(store, set.id, { type: "warmup" }, opened);
    expect(store.get("workout_set", set.id)?.content).toMatchObject({
      type: "warmup",
      completedAt: null,
    });
    expect(() => removeWorkoutSet(store, set.id, opened)).toThrow(/changed/);
    const edited = readWorkoutTree(store, id)?.entries[0]?.sets[0]?.content;
    if (!edited) throw Error("Missing updated set");
    store.db.run(
      "UPDATE records SET local_content=json_remove(local_content,'$.completedAt') WHERE kind='workout_set' AND id=?",
      [set.id],
    );
    removeWorkoutSet(store, set.id, { ...opened, values: edited });
    expect(store.list("workout_set", { parentId: entry })).toEqual([]);
  } finally {
    store.close();
  }
});

it("can reopen and retry a workout when cleanup fails during Finish", async () => {
  const engine = createSqlJsEngine(SQL);
  const options = { engine, path: "/finish.db", appVersion: "test" };
  let store = await openDeviceStore(options);
  try {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 90);
    const first = store.list("workout_set", { parentId: entry })[0];
    if (!first) throw Error("Missing set");
    logSet(store, first.id, { reps: 5, weightKg: 40 });
    addSet(store, entry);
    addExercise(store, workout, EXERCISES.squat, 90);
    const before = readWorkoutTree(store, workout);
    const run = store.db.run.bind(store.db);
    const interrupted = vi.spyOn(store.db, "run").mockImplementation((sql, values) => {
      if (sql.startsWith("DELETE FROM records WHERE kind")) throw Error("interrupted finish");
      return run(sql, values);
    });
    expect(() => finishWorkout(store, workout, { title: "Saved", countForRoutine: false })).toThrow(
      /interrupted finish/,
    );
    interrupted.mockRestore();
    store.close();
    store = await openDeviceStore(options);
    expect(readWorkoutTree(store, workout)).toEqual(before);
    expect(store.activeWorkout()?.id).toBe(workout);
    finishWorkout(store, workout, { title: "Saved", countForRoutine: false });
    const result = readWorkoutTree(store, workout);
    expect(result?.workout.content.title).toBe("Saved");
    expect(result?.entries.map(({ sets }) => sets.map(({ id }) => id))).toEqual([[first.id]]);
  } finally {
    store.close();
  }
});

it("refuses to finish with nothing logged and changes nothing", { timeout: 60_000 }, async () => {
  const store = await open();
  const id = beginWorkout(store, "seed-routine-push");
  const before = liveData(store)?.tree.entries.length;
  expect(() => finishWorkout(store, id, { title: "", countForRoutine: true })).toThrow(
    /Log at least one set/,
  );
  expect(store.activeWorkout()?.id).toBe(id);
  expect(liveData(store)?.tree.entries.length).toBe(before);

  // An over-long name is cut to the limit rather than refused at the last step.
  const [first] = liveData(store)?.tree.entries[0]?.sets ?? [];
  logSet(store, first?.id as string, { weightKg: 80, reps: 8 });
  finishWorkout(store, id, { title: "x".repeat(150), countForRoutine: true });
  expect(String(store.get("workout", id)?.content?.title)).toHaveLength(100);
  store.close();
});

it("corrects a saved working set and preserves its completion time and untouched values", {
  timeout: 60000,
}, async () => {
  const store = await open();
  const id = beginWorkout(store, "seed-routine-push");
  const first = liveData(store)?.tree.entries[0]?.sets[0];
  if (!first) throw new Error("missing initial set");
  logSet(store, first.id, { weightKg: 92.5, reps: 8 });
  finishWorkout(store, id, { title: "Push", countForRoutine: true });
  const before = store.get("workout_set", first.id)?.content;
  updateSet(store, first.id, { type: "warmup", reps: 6 });
  expect(store.get("workout_set", first.id)?.content).toEqual({
    ...before,
    type: "warmup",
    reps: 6,
  });
  expect(store.activeWorkout()).toBeNull();
  store.close();
});

it("removes an accidental set and corrects a saved session without losing its time or notes", {
  timeout: 60_000,
}, async () => {
  const store = await open();
  const id = beginWorkout(store);
  const entry = addExercise(store, id, EXERCISES.plank, 90);
  const [first] = store.list("workout_set", { parentId: entry });
  if (!first) throw new Error("Missing plank set");
  logSet(store, first.id, { durationSeconds: 45, type: "warmup" });
  const accidental = addSet(store, entry);
  logSet(store, accidental, { durationSeconds: 20 });
  const planned = addSet(store, entry);
  removeWorkoutSet(store, planned);
  expect(store.list("workout_set", { parentId: entry }).map((r) => r.id)).toEqual([
    first.id,
    accidental,
  ]);
  const bench = addExercise(store, id, EXERCISES.bench, 120);
  const benchSet = store.list("workout_set", { parentId: bench })[0];
  if (!benchSet) throw new Error("Missing bench set");
  logSet(store, benchSet.id, { weightKg: 20, reps: 8 });
  finishWorkout(store, id, {
    title: "Core",
    note: { text: "After running", pinned: false },
    countForRoutine: false,
  });
  const ended = store.get("workout", id)?.content?.endedAt;
  updateWorkoutDetails(store, id, { title: "Short core session" });
  removeWorkoutSet(store, accidental);
  removeWorkoutSet(store, benchSet.id);
  const benchHistory = progressData(store).index.exercises.find(
    (e) => e.exerciseId === EXERCISES.bench.id,
  );
  expect(benchHistory?.sessions.some((session) => session.workoutId === id)).toBe(false);
  expect(workoutDetail(store, id)?.summary).toMatchObject({
    title: "Short core session",
    sets: 0,
    excludedWarmups: 1,
    recordedSeconds: 45,
  });
  expect(store.get("workout", id)?.content).toMatchObject({
    title: "Short core session",
    endedAt: ended,
  });
  expect(
    store
      .list("workout_note")
      .filter((note) => !note.id.startsWith("seed-"))
      .map((note) => [note.content?.workoutId, note.content?.text]),
  ).toEqual([[id, "After running"]]);
  expect(() => removeWorkoutSet(store, first.id)).toThrow(/only logged set/);
  expect(store.get("workout_set", first.id)?.content?.durationSeconds).toBe(45);
  expect(() => updateWorkoutDetails(store, id, { title: "  " })).toThrow(/name/);
  const ongoing = beginWorkout(store);
  expect(() => updateWorkoutDetails(store, ongoing, { title: "Wrong session" })).toThrow(/Finish/);
  discardWorkout(store, id);
  expect(store.get("workout_set", first.id)?.content ?? null).toBeNull();
  expect(store.activeWorkout()?.id).toBe(ongoing);
  expect(store.get("workout", "seed-workout-38")?.content).toBeTruthy();
  store.close();
});

it("moves one exercise without editing its neighbours or source plan and handles tied positions atomically", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/move.db",
    appVersion: "test",
  });
  try {
    const routineId = createRoutine(
      store,
      "Strength",
      null,
      [EXERCISES.bench, EXERCISES.squat, EXERCISES.curl].map((exercise) => ({
        id: exercise.id,
        exercise,
        sets: [{ id: "target", values: { reps: "6" } }],
      })),
      readSettings(store),
    );
    const id = beginWorkout(store, routineId);
    const initialPlan = store.get("workout", id)?.content?.initialPlan;
    const rows = () => store.list("workout_exercise", { parentId: id });
    const [a, b, c] = rows();
    if (!a?.content || !b?.content || !c?.content) throw Error("Missing routine entries");
    const sets = store.list("workout_set", { parentId: c.id });
    moveWorkoutExercise(store, id, c.id, -1);
    expect(
      rows()
        .slice(0, 3)
        .map((r) => r.id),
    ).toEqual([a.id, c.id, b.id]);
    expect(store.get("workout_exercise", a.id)?.content).toEqual(a.content);
    expect(store.get("workout_exercise", b.id)?.content).toEqual(b.content);
    expect(store.get("workout_exercise", c.id)?.content?.position).toBe(1.5);
    expect(store.list("workout_set", { parentId: c.id })).toEqual(sets);
    for (const row of rows())
      store.put("workout_exercise", row.id, { ...row.content, position: 0 });
    const tied = rows().map((row) => row.id);
    const selected = tied[2];
    if (!selected) throw Error("Missing tied entry");
    moveWorkoutExercise(store, id, selected, -1);
    expect(rows().map((row) => row.id)).toEqual([tied[0], selected, tied[1], ...tied.slice(3)]);
    expect(store.get("workout", id)?.content?.initialPlan).toEqual(initialPlan);
    expect(() => removeWorkoutExercise(store, "another-workout", selected)).toThrow();
    expect(rows().some((row) => row.id === selected)).toBe(true);
  } finally {
    store.close();
  }
});

it("replaces an exercise nothing is logged for, keeping its sets and their types but not their values", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/replace.db",
    appVersion: "test",
  });
  try {
    const routineId = createRoutine(
      store,
      "Strength",
      null,
      [EXERCISES.bench, EXERCISES.curl].map((exercise) => ({
        id: exercise.id,
        exercise,
        sets: [
          { id: "one", values: { reps: "6" } },
          { id: "two", values: { reps: "6" } },
        ],
      })),
      readSettings(store),
    );
    const id = beginWorkout(store, routineId);
    const [bench, curl] = store.list("workout_exercise", { parentId: id });
    if (!bench?.content || !curl?.content) throw Error("Missing routine entries");
    const sets = () => store.list("workout_set", { parentId: bench.id });
    const [first, second] = sets();
    if (!first || !second) throw Error("Missing bench sets");
    updateSet(store, first.id, { weightKg: 80, reps: 6 });
    updateSet(store, second.id, { type: "warmup", weightKg: 40 });
    const neighbour = store.get("workout_exercise", curl.id)?.content;
    // As if counted twice for the bench (another app's choice): not carried to another exercise.
    store.put("workout_exercise", bench.id, { ...bench.content, doubleDumbbellVolume: true });

    // Same type: the sets keep their type and order, but not the bench's values or targets.
    replaceWorkoutExercise(store, id, bench.id, EXERCISES.bench.id, EXERCISES.ohp);
    expect(store.get("workout_exercise", bench.id)?.content).toEqual({
      ...bench.content,
      exerciseId: EXERCISES.ohp.id,
      exerciseName: "Overhead Press",
      exerciseType: "weight_reps",
      // The routine's first exercise, for the routine update to list the swap as one change.
      replacedPlanExercise: 0,
    });
    expect(sets().map((set) => set.id)).toEqual([first.id, second.id]);
    expect(sets().map(({ content }) => [content?.type, content?.weightKg, content?.reps])).toEqual([
      ["normal", null, null],
      ["warmup", null, null],
    ]);
    expect(sets().every(({ content }) => content?.planSlot === null)).toBe(true);
    expect(store.get("workout_exercise", curl.id)?.content).toEqual(neighbour);

    // Choosing the exercise it already is changes nothing, values included.
    updateSet(store, first.id, { weightKg: 40, reps: 5 });
    const unchanged = sets();
    replaceWorkoutExercise(store, id, bench.id, EXERCISES.ohp.id, EXERCISES.ohp);
    expect(sets()).toEqual(unchanged);

    // The exercise shown has to be the one stored.
    expect(() =>
      replaceWorkoutExercise(store, id, bench.id, EXERCISES.bench.id, EXERCISES.plank),
    ).toThrow("The exercise changed");
    // Another type: the sets stay, emptied.
    replaceWorkoutExercise(store, id, bench.id, EXERCISES.ohp.id, EXERCISES.plank);
    expect(store.get("workout_exercise", bench.id)?.content).toMatchObject({
      exerciseId: EXERCISES.plank.id,
      exerciseName: "Plank",
      exerciseType: "duration",
      position: bench.content.position,
      restSeconds: bench.content.restSeconds,
      // Swapping again keeps the link to the routine's exercise.
      replacedPlanExercise: 0,
    });
    expect(sets().map(({ content }) => [content?.type, content?.weightKg, content?.reps])).toEqual([
      ["normal", null, null],
      ["warmup", null, null],
    ]);
    expect(verifyDeviceRecords(store.db, store.contract)).toEqual([]);

    // Once a set is logged, the exercise stays.
    logSet(store, first.id, { durationSeconds: 30 });
    const logged = readWorkoutTree(store, id);
    expect(() =>
      replaceWorkoutExercise(store, id, bench.id, EXERCISES.plank.id, EXERCISES.bench),
    ).toThrow("A set of this exercise is logged");
    // So does a choice that no longer matches the catalog, or another workout's exercise.
    unlogSet(store, first.id);
    expect(() =>
      replaceWorkoutExercise(store, id, bench.id, EXERCISES.plank.id, {
        ...EXERCISES.bench,
        type: "duration",
      }),
    ).toThrow("Bench Press changed");
    expect(() =>
      replaceWorkoutExercise(
        store,
        "another-workout",
        bench.id,
        EXERCISES.plank.id,
        EXERCISES.bench,
      ),
    ).toThrow(WorkoutActionError);
    expect(readWorkoutTree(store, id)?.entries.map((e) => e.entry)).toEqual(
      logged?.entries.map((e) => e.entry),
    );
  } finally {
    store.close();
  }
});

it("corrects elapsed duration without changing recorded set time or the start date", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/duration.db",
    appVersion: "test",
  });
  try {
    store.put("workout", "old", {
      title: "Evening",
      routineId: null,
      startedAt: "2021-01-02T23:55:00.000Z",
      endedAt: "2021-01-03T07:00:00.000Z",
    });
    const entry = addExercise(store, "old", EXERCISES.plank, 60);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing plank");
    logSet(store, set.id, { durationSeconds: 35 });
    const logged = store.get("workout_set", set.id)?.content;
    updateWorkoutDetails(store, "old", { durationSeconds: 735 });
    expect(store.get("workout", "old")?.content).toMatchObject({
      startedAt: "2021-01-02T23:55:00.000Z",
      endedAt: "2021-01-03T00:07:15.000Z",
    });
    expect(store.get("workout_set", set.id)?.content).toEqual(logged);
    expect(() => updateWorkoutDetails(store, "old", { durationSeconds: -1 })).toThrow();
    expect(() => updateWorkoutDetails(store, "old", { durationSeconds: Infinity })).toThrow();
    expect(workoutDetail(store, "old")?.summary.durationMinutes).toBe(12);
  } finally {
    store.close();
  }
});

it("refuses stale finish notes before removing unfinished sets and preserves untouched details on retry", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/finish-race.db",
    appVersion: "test",
  });
  try {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.plank, 30);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { durationSeconds: 20 });
    const unfinished = addSet(store, entry);
    const row = store.get("workout", workout)?.content;
    if (!row) throw Error("Missing workout");
    store.put("workout", workout, { ...row, title: " New title " });
    expect(() =>
      finishWorkout(
        store,
        workout,
        {
          title: "Old draft",
          note: { text: "Draft note", pinned: false },
          countForRoutine: true,
        },
        { title: "" },
      ),
    ).toThrow(/changed/);
    expect(store.activeWorkout()?.id).toBe(workout);
    expect(store.list("workout_set", { parentId: entry }).map((r) => r.id)).toContain(unfinished);
    expect(store.list("workout_note")).toEqual([]);
    finishWorkout(store, workout, { countForRoutine: true });
    expect(store.get("workout", workout)?.content).toMatchObject({
      title: " New title ",
      startedAt: row.startedAt,
    });
    expect(store.list("workout_set", { parentId: entry }).map((r) => r.id)).toEqual([set.id]);
  } finally {
    store.close();
  }
});

it("applies a workout rest default to new exercises, optionally updates existing exercises, and detects stale edits", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/rest.db",
    appVersion: "test",
  });
  try {
    const id = beginWorkout(store);
    const accountRest = readSettings(store).defaultRestSeconds;
    const current = liveData(store)?.tree.workout.content;
    if (!current) throw Error("Missing active workout");
    const bench = addExercise(store, id, EXERCISES.bench, 90);
    updateRunningWorkoutDetails(store, id, current, {}, { originalSeconds: null, seconds: 75 });
    const plank = addExercise(store, id, EXERCISES.plank, 90);
    const rest = (entry: string) => store.get("workout_exercise", entry)?.content?.restSeconds;
    expect([rest(bench), rest(plank)]).toEqual([90, 75]);
    const seen = new Map([
      [bench, 90],
      [plank, 75],
    ]);
    setExerciseRest(store, id, bench, "30");
    expect(() =>
      updateRunningWorkoutDetails(
        store,
        id,
        current,
        { title: "Changed" },
        { originalSeconds: 75, seconds: 0, applyTo: seen },
      ),
    ).toThrow(/changed/);
    expect(store.get("workout", id)?.content?.title).toBe(current.title);
    expect(workoutRest(store, id)).toBe(75);
    expect([rest(bench), rest(plank)]).toEqual([30, 75]);
    updateRunningWorkoutDetails(
      store,
      id,
      current,
      {},
      {
        originalSeconds: 75,
        seconds: 0,
        applyTo: new Map([
          [bench, 30],
          [plank, 75],
        ]),
      },
    );
    expect([rest(bench), rest(plank), rest(addExercise(store, id, EXERCISES.bench, 90))]).toEqual([
      0, 0, 0,
    ]);
    updateRunningWorkoutDetails(store, id, current, {}, { originalSeconds: 0, seconds: null });
    expect(rest(addExercise(store, id, EXERCISES.plank, 90))).toBe(90);
    expect(readSettings(store).defaultRestSeconds).toBe(accountRest);
  } finally {
    store.close();
  }
});

it("rejects a changed exercise or a finished workout before adding any part of a selection", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/selection.db",
    appVersion: "test",
  });
  try {
    const id = beginWorkout(store);
    const before = readWorkoutTree(store, id);
    const pending = store.summary();
    expect(() =>
      addSelectedExercises(
        store,
        id,
        [EXERCISES.bench, { ...EXERCISES.plank, name: "Stale name" }],
        45,
      ),
    ).toThrow(/changed/);
    expect(readWorkoutTree(store, id)).toEqual(before);
    expect(store.summary()).toEqual(pending);
    store.db.exec(`
      CREATE UNIQUE INDEX interrupt_selection ON records (kind)
      WHERE kind = 'workout_exercise'
    `);
    expect(() => addSelectedExercises(store, id, [EXERCISES.bench, EXERCISES.plank], 45)).toThrow(
      /UNIQUE constraint/,
    );
    expect(readWorkoutTree(store, id)).toEqual(before);
    expect(store.summary()).toEqual(pending);
    store.db.exec("DROP INDEX interrupt_selection");
    const ids = addSelectedExercises(store, id, [EXERCISES.bench, EXERCISES.plank], 45);
    expect(
      readWorkoutTree(store, id)
        ?.entries.slice(-2)
        .map(({ entry, sets }) => [entry.id, entry.content.restSeconds, sets.length]),
    ).toEqual([
      [ids[0], 45, 1],
      [ids[1], 45, 1],
    ]);
    store.put("workout", id, {
      ...store.get("workout", id)?.content,
      endedAt: new Date().toISOString(),
    });
    const finished = readWorkoutTree(store, id);
    expect(() => addSelectedExercises(store, id, [EXERCISES.curl], 45)).toThrow(/finished/);
    expect(readWorkoutTree(store, id)).toEqual(finished);
  } finally {
    store.close();
  }
});

it("reopens session exercise notes offline and refuses one for a workout that's gone", async () => {
  const engine = createSqlJsEngine(SQL);
  const reopen = () => openDeviceStore({ engine, path: "/exercise-notes", appVersion: "test" });
  let store = await reopen();
  try {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.plank, 15);
    const draft = (text: string) =>
      addExerciseNote(store, {
        exerciseId: EXERCISES.plank.id,
        workoutId: workout,
        text,
        pinned: false,
      });
    expect(() => draft("   ")).toThrow(/note/);
    expect(store.list("exercise_note")).toEqual([]);
    const note = draft(" Set elbows one notch lower ");
    store.close();
    store = await reopen();
    const stored = store.get("exercise_note", note)?.content;
    expect(stored).toEqual({
      exerciseId: EXERCISES.plank.id,
      workoutId: workout,
      pinned: false,
      text: "Set elbows one notch lower",
      createdAt: expect.any(String),
      agent: null,
    });
    expect(
      store.prepareSubmissions("1.0").find((s) => s.submission.id === note)?.submission,
    ).toMatchObject({ kind: "exercise_note", content: stored });
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing plank set");
    logSet(store, set.id, { durationSeconds: 30 });
    discardWorkout(store, workout);
    expect(() => draft("Stale draft")).toThrow(/no longer/);
    expect(store.list("exercise_note").map((row) => row.content?.text)).not.toContain(
      "Stale draft",
    );
  } finally {
    store.close();
  }
});

it("keeps rejected records intact when a note draft tries to save", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/rejected-exercise",
    appVersion: "test",
  });
  try {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.plank, 0);
    const pending = store
      .prepareSubmissions("1.0")
      .find(({ submission }) => submission.id === entry);
    if (!pending) throw Error("Missing exercise submission");
    store.applyPushResults([
      {
        submissionId: pending.submission.submissionId,
        status: "invalid",
        code: "invalid_content",
        message: "Rejected exercise",
      },
    ]);
    const rejected = store.get("workout_exercise", entry);
    expect(rejected?.status).toBe("invalid");
    expect(rejected?.problem).toBeTruthy();
    // The note is a record of its own: saving it leaves the rejected exercise as it was.
    const note = addExerciseNote(store, {
      exerciseId: EXERCISES.plank.id,
      workoutId: workout,
      text: "Hold",
      pinned: false,
    });
    expect(store.get("workout_exercise", entry)).toEqual(rejected);
    // A rejected note refuses an edit and keeps its text.
    const upload = store.prepareSubmissions("1.0").find(({ submission }) => submission.id === note);
    if (!upload) throw Error("Missing note submission");
    store.applyPushResults([
      {
        submissionId: upload.submission.submissionId,
        status: "invalid",
        code: "invalid_content",
        message: "Rejected note",
      },
    ]);
    const rejectedNote = store.get("exercise_note", note);
    expect(rejectedNote?.status).toBe("invalid");
    expect(() => editExerciseNote(store, note, "Hold longer")).toThrow(/sync issue/);
    expect(store.get("exercise_note", note)).toEqual(rejectedNote);
  } finally {
    store.close();
  }
});

it("refuses a stale discard callback after an active workout has finished", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/discard.db",
    appVersion: "test",
  });
  try {
    const original = beginWorkout(store);
    const entry = addExercise(store, original, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { reps: 5, weightKg: 30 });
    finishWorkout(store, original, { title: "Saved on another device", countForRoutine: false });
    const next = beginWorkout(store);
    expect(() => discardActiveWorkout(store, original)).toThrow(/active workout changed/);
    expect(store.activeWorkout()?.id).toBe(next);
    expect(store.get("workout_set", set.id)?.content?.reps).toBe(5);
  } finally {
    store.close();
  }
});

it("appends a live set when the previous position is at the contract limit", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/append.db",
    appVersion: "test",
  });
  try {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 90);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set?.content) throw Error("Missing set");
    store.put("workout_set", set.id, {
      ...set.content,
      position: 1_000_000_000_000_000,
      weightKg: 42,
    });
    const next = addSet(store, entry);
    expect(
      store
        .list("workout_set", { parentId: entry })
        .map((row) => [row.id, row.content?.position, row.content?.weightKg]),
    ).toEqual([
      [set.id, 1, 42],
      [next, 2, 42],
    ]);
  } finally {
    store.close();
  }
});

it("leaves a rejected set and its outbox alone when appending would renumber it", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/rejected-order",
    appVersion: "test",
  });
  try {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set?.content) throw Error("Missing set");
    store.put("workout_set", set.id, { ...set.content, position: 1_000_000_000_000_000 });
    const outgoing = store.prepareSubmissions("1.0");
    store.applyPushResults(
      outgoing.map(({ submission }, index) =>
        submission.id === set.id
          ? {
              submissionId: submission.submissionId,
              status: "invalid",
              code: "invalid_content",
              message: "Rejected set",
            }
          : { submissionId: submission.submissionId, status: "accepted", revision: index + 1 },
      ),
    );
    const before = store.list("workout_set", { parentId: entry });
    expect(before[0]?.status).toBe("invalid");
    expect(() => addSet(store, entry)).toThrow(/sync/);
    expect(store.list("workout_set", { parentId: entry })).toEqual(before);
    expect(store.prepareSubmissions("1.0")).toEqual([]);
  } finally {
    store.close();
  }
});

it("retains the server's original set while a restored phone is offering it again", async () => {
  const store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: "/restored-order",
    appVersion: "test",
  });
  try {
    const workout = beginWorkout(store);
    const entry = addExercise(store, workout, EXERCISES.bench, 60);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set?.content) throw Error("Missing set");
    store.put("workout_set", set.id, { ...set.content, position: 1_000_000_000_000_000, reps: 8 });
    store.applyPushResults(
      store.prepareSubmissions("1.0").map(({ submission }, i) => ({
        submissionId: submission.submissionId,
        status: "accepted",
        revision: i + 1,
      })),
    );
    store.resetForServerRestore();
    const before = store.list("workout_set", { parentId: entry });
    expect(before[0]).toMatchObject({ status: "pending", fromRestore: true, content: { reps: 8 } });
    expect(() => addSet(store, entry)).toThrow(/sync/);
    expect(store.list("workout_set", { parentId: entry })).toEqual(before);
    expect(store.db.get("SELECT COUNT(*) AS n FROM submissions")).toEqual({ n: 0 });
  } finally {
    store.close();
  }
});

it("keeps a skipped exercise's saved note in history and the outbox after finishing offline", async () => {
  const engine = createSqlJsEngine(SQL);
  const reopen = () => openDeviceStore({ engine, path: "/skipped-note", appVersion: "test" });
  let store = await reopen();
  try {
    const workout = beginWorkout(store);
    const bench = addExercise(store, workout, EXERCISES.bench, 60);
    const skipped = addExercise(store, workout, EXERCISES.plank, 15);
    const [set] = store.list("workout_set", { parentId: bench });
    if (!set) throw Error("Missing bench set");
    logSet(store, set.id, { weightKg: 20, reps: 5 });
    const note = addExerciseNote(store, {
      exerciseId: EXERCISES.plank.id,
      workoutId: workout,
      text: "No mat available",
      pinned: false,
    });
    finishWorkout(store, workout, { countForRoutine: false });
    store.close();
    store = await reopen();
    // The skipped exercise had no sets and is gone, but its note belongs to the exercise.
    expect(store.get("workout_exercise", skipped)).toBeNull();
    expect(notesWrittenIn(store, workout).get(EXERCISES.plank.id)).toEqual([
      expect.objectContaining({ id: note, text: "No mat available", workoutId: workout }),
    ]);
    expect(
      store.prepareSubmissions("1.0").find(({ submission }) => submission.id === note)?.submission,
    ).toMatchObject({
      op: "put",
      kind: "exercise_note",
      content: { exerciseId: EXERCISES.plank.id, workoutId: workout, text: "No mat available" },
    });
  } finally {
    store.close();
  }
});

it("discards the running workout as it was reviewed and starts the chosen routine instead", async () => {
  const store = await open();
  const pushId = beginWorkout(store, "seed-routine-push");
  const firstSet = () => {
    const tree = readWorkoutTree(store, pushId);
    const set = tree?.entries[0]?.sets[0];
    if (!set) throw Error("Missing set");
    return set;
  };
  logSet(store, firstSet().id, { weightKg: 60, reps: 8 });

  // A routine deleted meanwhile refuses before anything is deleted.
  const missing = workoutDeletionSnapshot(store, pushId);
  expect(() => replaceReviewedActiveWorkout(store, pushId, missing, "gone")).toThrow(
    "This routine no longer exists.",
  );
  expect(store.activeWorkout()?.id).toBe(pushId);

  // A set logged after the sheet opened refuses too: the person didn't see it.
  const stale = workoutDeletionSnapshot(store, pushId);
  const second = readWorkoutTree(store, pushId)?.entries[0]?.sets[1];
  if (!second) throw Error("Missing second set");
  logSet(store, second.id, { weightKg: 60, reps: 8 });
  expect(() => replaceReviewedActiveWorkout(store, pushId, stale, "seed-routine-pull")).toThrow(
    "The active workout changed. Review it before discarding.",
  );
  expect(store.activeWorkout()?.id).toBe(pushId);
  expect(setProgress(readWorkoutTree(store, pushId) ?? never()).done).toBe(2);

  const reviewed = workoutDeletionSnapshot(store, pushId);
  const pullId = replaceReviewedActiveWorkout(store, pushId, reviewed, "seed-routine-pull");
  expect(pullId).not.toBe(pushId);
  expect(readWorkoutTree(store, pushId)).toBeNull();
  expect(store.list("workout_exercise", { parentId: pushId })).toEqual([]);
  expect(store.activeWorkout()?.id).toBe(pullId);
  expect(liveData(store)?.tree.workout.content).toMatchObject({
    routineId: "seed-routine-pull",
    endedAt: null,
  });
  expect(setProgress(liveData(store)?.tree ?? never()).done).toBe(0);
  expect(verifyDeviceRecords(store.db, store.contract)).toEqual([]);
});

it("keeps the running workout when the replacement can't be written, or another workout runs", async () => {
  const store = await open();
  const pushId = beginWorkout(store, "seed-routine-push");
  const set = readWorkoutTree(store, pushId)?.entries[0]?.sets[0];
  if (!set) throw Error("Missing set");
  logSet(store, set.id, { weightKg: 60, reps: 8 });

  // The discard and the start are one write: a failed write leaves the workout as it was.
  const write = vi.spyOn(store, "putAndDelete").mockImplementationOnce(() => {
    throw Error("disk full");
  });
  const reviewed = workoutDeletionSnapshot(store, pushId);
  expect(() => replaceReviewedActiveWorkout(store, pushId, reviewed, "seed-routine-pull")).toThrow(
    "disk full",
  );
  write.mockRestore();
  expect(store.activeWorkout()?.id).toBe(pushId);
  expect(setProgress(readWorkoutTree(store, pushId) ?? never()).done).toBe(1);

  // An unfinished workout synced from another device would be opened instead of the routine.
  const other = store.get("workout", pushId)?.content;
  if (!other) throw Error("Missing workout");
  store.put("workout", newId(), { ...other, title: "On the iPad" });
  expect(() =>
    replaceReviewedActiveWorkout(
      store,
      pushId,
      workoutDeletionSnapshot(store, pushId),
      "seed-routine-pull",
    ),
  ).toThrow("Another workout is running. Finish or discard it first.");
  expect(readWorkoutTree(store, pushId)).not.toBeNull();
  // Starting a chosen routine refuses too, rather than opening a running workout.
  expect(() => beginRoutineWorkout(store, "seed-routine-pull")).toThrow(
    "Another workout is running. Finish or discard it first.",
  );
});

let revision = 1000;
/** Uploads everything waiting, a batch at a time, answering as `answer` says or else accepting. */
function upload(
  store: DeviceStore,
  answer: (submission: Submission) => SubmissionResult | undefined = () => undefined,
) {
  for (;;) {
    const outgoing = store.prepareSubmissions("1.0");
    if (!outgoing.length) return;
    store.applyPushResults(
      outgoing.map(
        ({ submission }) =>
          answer(submission) ?? {
            status: "accepted",
            submissionId: submission.submissionId,
            revision: ++revision,
          },
      ),
    );
  }
}

it("refuses superset changes that would overwrite an exercise waiting for a sync review", async () => {
  const store = await open();
  try {
    const id = beginWorkout(store);
    const bench = addExercise(store, id, EXERCISES.bench, 90);
    const row = addExercise(store, id, EXERCISES.row, 60);
    const squat = addExercise(store, id, EXERCISES.squat, 120);
    const curl = addExercise(store, id, EXERCISES.curl, 45);
    supersetWithPrevious(store, id, row, bench);
    upload(store);
    const synced = store.get("workout_exercise", row)?.content;
    if (!synced) throw Error("Missing Row");
    // Row's rest changed here and on another device: its upload comes back in conflict.
    store.put("workout_exercise", row, { ...synced, restSeconds: 75 });
    upload(store, (submission) =>
      submission.id === row
        ? {
            status: "conflict",
            submissionId: submission.submissionId,
            reason: "stale",
            current: {
              state: "live",
              kind: "workout_exercise",
              id: row,
              revision: ++revision,
              content: { ...synced, restSeconds: 30 },
            },
          }
        : undefined,
    );
    expect(store.get("workout_exercise", row)?.status).toBe("conflict");
    const before = store.list("workout_exercise", { parentId: id });
    // From Bench, each of these would also write Row.
    expect(() => setExerciseRest(store, id, bench, "120", 75)).toThrow(/sync issue/);
    expect(() =>
      leaveWorkoutSuperset(store, id, bench, before[0]?.content?.supersetId as number),
    ).toThrow(/sync issue/);
    // Row itself can't be moved or given a rest either.
    expect(() => moveWorkoutExercise(store, id, row, -1)).toThrow(/sync issue/);
    expect(() => setExerciseRest(store, id, row, "100")).toThrow(/sync issue/);
    expect(store.list("workout_exercise", { parentId: id })).toEqual(before);
    // What doesn't touch Row carries on.
    moveWorkoutExercise(store, id, curl, -1);
    supersetWithPrevious(store, id, squat, curl);
    setExerciseRest(store, id, curl, "50");
    expect(store.list("workout_exercise", { parentId: id }).map((entry) => entry.id)).toEqual([
      bench,
      row,
      curl,
      squat,
    ]);
    expect(store.get("workout_exercise", squat)?.content?.restSeconds).toBe(50);
    expect(store.get("workout_exercise", row)?.status).toBe("conflict");
  } finally {
    store.close();
  }
});

it("keeps a running workout whose sync is in conflict instead of swapping it for a routine", async () => {
  const store = await open();
  const pushId = beginWorkout(store, "seed-routine-push");
  upload(store);
  const synced = store.get("workout", pushId)?.content;
  if (!synced) throw Error("Missing workout");
  // Renamed here while another device renamed it too: the upload comes back in conflict.
  store.put("workout", pushId, { ...synced, title: "Push, heavy" });
  upload(store, (submission) =>
    submission.kind === "workout"
      ? {
          status: "conflict",
          submissionId: submission.submissionId,
          reason: "stale",
          current: {
            state: "live",
            kind: "workout",
            id: pushId,
            revision: ++revision,
            content: { ...synced, title: "Push, light" },
          },
        }
      : undefined,
  );
  expect(store.activeWorkout()).toMatchObject({ id: pushId, status: "conflict" });

  // Reviewed as it stands, so only the conflict refuses: the person must settle it first.
  const reviewed = workoutDeletionSnapshot(store, pushId);
  const before = store.list("workout").length;
  const swap = () => replaceReviewedActiveWorkout(store, pushId, reviewed, "seed-routine-pull");
  // The snapshot check throws a plain Error with the same words: this one is checkActiveDiscard's.
  expect(swap).toThrow(WorkoutActionError);
  expect(swap).toThrow("The active workout changed. Review it before discarding.");
  expect(store.activeWorkout()).toMatchObject({ id: pushId, status: "conflict" });
  expect(store.list("workout")).toHaveLength(before);
  expect(readWorkoutTree(store, pushId)?.entries).toHaveLength(5);
});

it("keeps a running workout another device has finished instead of swapping it for a routine", async () => {
  const store = await open();
  const pushId = beginWorkout(store, "seed-routine-push");
  upload(store);
  const synced = store.get("workout", pushId);
  if (!synced?.content || !synced.server) throw Error("Missing workout");
  // Renamed here, and the rename is still uploading when the iPad's finish arrives: the workout
  // runs here, ended on the server, and has no conflict to review yet.
  store.put("workout", pushId, { ...synced.content, title: "Push, heavy" });
  expect(store.prepareSubmissions("1.0")).toHaveLength(1);
  const cursor = store.syncState().cursor ?? 0;
  store.applyPull(
    [
      {
        state: "live",
        kind: "workout",
        id: pushId,
        revision: synced.server.revision + 1,
        content: { ...synced.content, endedAt: new Date().toISOString() },
      },
    ],
    cursor + 1,
  );
  const active = store.activeWorkout();
  expect(active?.id).toBe(pushId);
  expect(active).toMatchObject({ inFlight: true, problem: null });
  expect(active?.status).not.toBe("conflict");
  expect(active?.server?.content?.endedAt).toEqual(expect.any(String));

  const reviewed = workoutDeletionSnapshot(store, pushId);
  const before = store.list("workout").length;
  const swap = () => replaceReviewedActiveWorkout(store, pushId, reviewed, "seed-routine-pull");
  // The snapshot check throws a plain Error with the same words: this one is checkActiveDiscard's.
  expect(swap).toThrow(WorkoutActionError);
  expect(swap).toThrow("The active workout changed. Review it before discarding.");
  expect(store.activeWorkout()?.id).toBe(pushId);
  expect(store.list("workout")).toHaveLength(before);
  expect(readWorkoutTree(store, pushId)?.entries).toHaveLength(5);
});

function never(): never {
  throw Error("Missing workout");
}
