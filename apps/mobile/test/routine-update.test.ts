import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import initSqlJs from "sql.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { expectSynced, World } from "../../../packages/sync/test/support/harness.ts";
import { EXERCISES } from "../src/data/exercises.ts";
import { readSettings, readWorkoutTree } from "../src/data/read.ts";
import { createRoutine, type StoredPlan } from "../src/data/routine-actions.ts";
import {
  exerciseChanges,
  partnerKeys,
  pickedPlan,
  planSlots,
  type RoutineUpdate,
  routineUpdate,
} from "../src/data/routine-update.ts";
import {
  addExercise,
  addSet,
  beginWorkout,
  finishWorkout,
  logSet,
  moveWorkoutExercise,
  removeWorkoutExercise,
  removeWorkoutSet,
  replaceWorkoutExercise,
  setExerciseRest,
  supersetWithPrevious,
} from "../src/data/workout-actions.ts";
import { routineTarget } from "../src/model/live.ts";
import { changeDetail } from "../src/ui/routine-change-text.ts";

const SQL = await initSqlJs();
let n = 0;
let store: DeviceStore;
beforeEach(async () => {
  store = await openDeviceStore({
    engine: createSqlJsEngine(SQL),
    path: `/routine-update-${n++}.db`,
    appVersion: "test",
  });
});
afterEach(() => store.close());

/** Push: bench 2 × 60 kg × 8 at RPE 8, row 1 × 50 kg × 10, lateral raise 2 × 8 kg for 10–15. */
function push() {
  store.put("routine_folder", "folder", { title: "Upper", position: 1 });
  return createRoutine(
    store,
    "Push",
    "folder",
    [
      {
        id: "bench",
        exercise: EXERCISES.bench,
        sets: [
          { id: "b1", effortText: "8", values: { weight: "60", reps: "8" } },
          { id: "b2", effortText: "8", values: { weight: "60", reps: "8" } },
        ],
      },
      {
        id: "row",
        exercise: EXERCISES.row,
        sets: [{ id: "r1", values: { weight: "50", reps: "10" } }],
      },
      {
        id: "lateral",
        exercise: EXERCISES.lateral,
        useRepRange: true,
        sets: [
          { id: "l1", values: { weight: "8", repRangeMin: "10", repRangeMax: "15" } },
          { id: "l2", values: { weight: "8", repRangeMin: "10", repRangeMax: "15" } },
        ],
      },
    ],
    { ...readSettings(store), weightUnit: "kg", defaultRestSeconds: 120 },
    "rpe",
  );
}

const routine = (id: string) =>
  store.get("routine", id)?.content as unknown as {
    title: string;
    folderId: string | null;
    exercises: StoredPlan;
  };

/** The workout's entries in order, each with its set ids. */
function entries(workoutId: string) {
  return (readWorkoutTree(store, workoutId)?.entries ?? []).map(({ entry, sets }) => ({
    id: entry.id,
    sets: sets.map(({ id }) => id),
  }));
}

/** Each exercise's part in the update as the summary lists it: name, kind and detail. */
const described = (update: RoutineUpdate | null) =>
  update?.exercises.map((change) => [
    change.kind === "replaced"
      ? `${change.before.exerciseName} → ${change.after.exerciseName}`
      : (change.kind === "removed" ? change.before : change.after).exerciseName,
    change.kind,
    changeDetail(change, { ...readSettings(store), weightUnit: "kg" }),
  ]);

function at<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`Missing item ${index}`);
  return item;
}

it("plans the finished workout in the routine: added, removed and extra sets, new loads, kept ranges and effort", () => {
  const id = push();
  const planned = routine(id).exercises;
  const workout = beginWorkout(store, id);
  const [bench, , lateral] = entries(workout);
  if (!bench || !lateral) throw new Error("Missing entries");
  logSet(store, at(bench.sets, 0), { weightKg: 62.5, reps: 8 });
  logSet(store, at(bench.sets, 1), { weightKg: 62.5, reps: 7 });
  logSet(store, addSet(store, bench.id), { weightKg: 60, reps: 6 });
  // The row is skipped: none of its sets is logged.
  logSet(store, at(lateral.sets, 0), { weightKg: 9, reps: 15 });
  logSet(store, at(lateral.sets, 1), { weightKg: 9, reps: 12 });
  const curl = addExercise(store, workout, EXERCISES.curl, 60);
  logSet(store, at(store.list("workout_set", { parentId: curl }), 0).id, {
    weightKg: 14,
    reps: 10,
  });

  const update = routineUpdate(store, workout);
  expect(described(update)).toEqual([
    ["Bench Press", "changed", "60 kg × 8 → 62.5 kg × 8 · 1 more set"],
    // The skipped row stays in the routine as planned, so it isn't listed.
    ["Lateral Raise", "changed", "8 kg × 10–15 → 9 kg × 10–15"],
    ["Biceps Curl", "added", "1 set · 14 kg × 10"],
  ]);
  if (!update) throw new Error("No update");
  finishWorkout(store, workout, { countForRoutine: true, routineUpdate: update });

  expect(store.get("workout", workout)?.content?.endedAt).toEqual(expect.any(String));
  const saved = routine(id);
  expect(saved).toMatchObject({ title: "Push", folderId: "folder" });
  const [benchPlan, rowPlan, lateralPlan, curlPlan] = saved.exercises;
  expect(saved.exercises).toHaveLength(4);
  expect(rowPlan).toEqual(planned[1]);
  // The planned exercises and sets keep their ids, and their effort targets.
  expect(benchPlan?.id).toBe(planned[0]?.id);
  expect(benchPlan?.sets.map(({ id }) => id).slice(0, 2)).toEqual(
    planned[0]?.sets.map(({ id }) => id),
  );
  expect(benchPlan?.sets).toMatchObject([
    { weightKg: 62.5, reps: 8, rpe: 8 },
    { weightKg: 62.5, reps: 7, rpe: 8 },
    { weightKg: 60, reps: 6, rpe: null },
  ]);
  // A rep range stays a range: only the load is taken.
  expect(lateralPlan).toMatchObject({ id: planned[2]?.id, useRepRange: true });
  expect(lateralPlan?.sets).toMatchObject([
    { weightKg: 9, reps: null, repRangeMin: 10, repRangeMax: 15 },
    { weightKg: 9, reps: null, repRangeMin: 10, repRangeMax: 15 },
  ]);
  expect(curlPlan).toMatchObject({
    exerciseId: EXERCISES.curl.id,
    exerciseName: "Biceps Curl",
    restSeconds: 60,
    useRepRange: false,
    sets: [{ type: "normal", weightKg: 14, reps: 10, rpe: null }],
  });

  // The next session plans what this one did.
  const nextWorkout = beginWorkout(store, id);
  const next = readWorkoutTree(store, nextWorkout);
  const plan = next?.workout.content.initialPlan ?? null;
  const thirdBench = next?.entries[0]?.sets[2]?.content;
  if (!thirdBench) throw new Error("Missing set");
  expect(routineTarget(plan, thirdBench)).toMatchObject({ weightKg: 60, reps: 6 });
});

it("offers nothing when the workout did what the routine planned", () => {
  const id = push();
  // The lateral raise was planned for 10 reps before it had a range, and keeps them.
  const stored = routine(id);
  store.put("routine", id, {
    ...stored,
    exercises: stored.exercises.map((exercise) =>
      exercise.useRepRange
        ? { ...exercise, sets: exercise.sets.map((set) => ({ ...set, reps: 10 })) }
        : exercise,
    ),
  } as never);
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8, rpe: 9 });
  logSet(store, at(row.sets, 0), { weightKg: 50, reps: 10 });
  // Any reps in the range are what was planned.
  logSet(store, at(lateral.sets, 0), { weightKg: 8, reps: 14 });
  logSet(store, at(lateral.sets, 1), { weightKg: 8, reps: 11 });
  expect(routineUpdate(store, workout)).toBeNull();
});

it("offers nothing without a routine, and refuses to save over a routine edited meanwhile", () => {
  const free = beginWorkout(store);
  logSet(
    store,
    at(store.list("workout_set", { parentId: addExercise(store, free, EXERCISES.curl, 60) }), 0).id,
    {
      weightKg: 10,
      reps: 10,
    },
  );
  expect(routineUpdate(store, free)).toBeNull();
  finishWorkout(store, free, { countForRoutine: true });

  const id = push();
  const workout = beginWorkout(store, id);
  const [bench, , lateral] = entries(workout);
  logSet(store, at(bench?.sets ?? [], 0), { weightKg: 70, reps: 5 });
  // The lateral raise is removed during the workout; the row and bench set 2 are only skipped.
  removeWorkoutExercise(store, workout, lateral?.id ?? "");
  const update = routineUpdate(store, workout);
  expect(described(update)).toEqual([
    ["Bench Press", "changed", "60 kg × 8 → 70 kg × 5"],
    ["Lateral Raise", "removed", "Removed in this workout · leaves the routine"],
  ]);
  expect(update?.next.map(({ id }) => id)).toEqual(
    routine(id)
      .exercises.slice(0, 2)
      .map(({ id }) => id),
  );
  expect(update?.next[0]?.sets).toEqual([
    expect.objectContaining({ weightKg: 70, reps: 5 }),
    routine(id).exercises[0]?.sets[1],
  ]);
  if (!update) throw new Error("No update");

  // Edited on another device while this workout ran.
  const edited = { ...routine(id), title: "Push A", exercises: routine(id).exercises.slice(0, 2) };
  store.put("routine", id, edited as never);
  expect(routineUpdate(store, workout)).toBeNull();
  expect(() =>
    finishWorkout(store, workout, { countForRoutine: true, routineUpdate: update }),
  ).toThrow("The routine changed while you trained");
  expect(store.get("workout", workout)?.content?.endedAt).toBeNull();
  expect(routine(id).exercises).toHaveLength(2);
});

it("keeps a reordered or rested exercise's plan, lists a replaced one as replaced, and updates a session not counted for the routine", () => {
  const id = push();
  const planned = routine(id).exercises;
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
  moveWorkoutExercise(store, workout, lateral.id, -1);
  moveWorkoutExercise(store, workout, lateral.id, -1);
  setExerciseRest(store, workout, bench.id, "90");
  supersetWithPrevious(store, workout, bench.id, lateral.id);
  for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8 });
  logSet(store, at(row.sets, 0), { weightKg: 20, reps: 15 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });

  const update = routineUpdate(store, workout);
  expect(described(update)).toEqual([
    ["Lateral Raise", "changed", "now in a superset · moved"],
    // Only the lateral raise moved; the bench press kept its place among the rest.
    ["Bench Press", "changed", "rest 2:00 → 1:30 · now in a superset"],
    // Listed where it was, after the bench press, as one change with the face pull.
    ["Barbell Row → Face Pull", "replaced", "1 set · 20 kg × 15"],
  ]);
  if (!update) throw new Error("No update");
  finishWorkout(store, workout, { countForRoutine: false, routineUpdate: update });

  const saved = routine(id).exercises;
  expect(saved.map(({ exerciseId }) => exerciseId)).toEqual([
    EXERCISES.lateral.id,
    EXERCISES.bench.id,
    EXERCISES.facepull.id,
  ]);
  expect(saved[0]?.id).toBe(planned[2]?.id);
  expect(saved[1]).toMatchObject({ id: planned[0]?.id, restSeconds: 90 });
  expect(saved[0]?.supersetId).toEqual(expect.any(Number));
  expect(saved[1]?.supersetId).toBe(saved[0]?.supersetId);
  expect(saved[2]?.supersetId).toBeNull();
  expect(saved[2]?.id).not.toBe(planned[1]?.id);
  expect(saved[2]?.sets).toMatchObject([{ weightKg: 20, reps: 15, rpe: null }]);
  expect(store.get("workout", workout)?.content?.routineId).toBeNull();
});

it("keeps a planned exercise whose planned sets were all replaced, and ranges sets added to a rep-range exercise", () => {
  const id = push();
  const planned = routine(id).exercises;
  const workout = beginWorkout(store, id);
  const [bench, , lateral] = entries(workout);
  if (!bench || !lateral) throw new Error("Missing entries");
  const added = addSet(store, bench.id);
  for (const set of bench.sets) removeWorkoutSet(store, set);
  logSet(store, added, { weightKg: 65, reps: 5 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  logSet(store, addSet(store, lateral.id), { weightKg: 8, reps: 10 });

  const update = routineUpdate(store, workout);
  expect(described(update)).toEqual([
    ["Bench Press", "changed", "60 kg × 8 → 65 kg × 5 · 1 more set · 2 fewer sets"],
    ["Lateral Raise", "changed", "1 more set"],
  ]);
  expect(update?.next[0]).toMatchObject({
    id: planned[0]?.id,
    sets: [{ weightKg: 65, reps: 5, rpe: null }],
  });
  expect(update?.next[2]?.sets).toMatchObject([
    { repRangeMin: 10, repRangeMax: 15 },
    { repRangeMin: 10, repRangeMax: 15 },
    { weightKg: 8, reps: null, repRangeMin: 10, repRangeMax: 15 },
  ]);
});

it("marks only the exercise that moved, lists a skipped one only when it changes, and drops a superset left alone", () => {
  const id = push();
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  // The row is skipped. A curl added in a superset with the lateral raise and never logged leaves
  // the routine, and so does the superset.
  const curl = addExercise(store, workout, EXERCISES.curl, 60);
  supersetWithPrevious(store, workout, curl, lateral.id);
  expect(routineUpdate(store, workout)).toBeNull();
  logSet(store, addSet(store, bench.id), { weightKg: 60, reps: 8 });
  expect(described(routineUpdate(store, workout))).toEqual([
    ["Bench Press", "changed", "1 more set"],
  ]);
  expect(routineUpdate(store, workout)?.next.map(({ supersetId }) => supersetId)).toEqual([
    null,
    null,
    null,
  ]);

  moveWorkoutExercise(store, workout, lateral.id, -1);
  moveWorkoutExercise(store, workout, lateral.id, -1);
  // The skipped row gets a new rest.
  setExerciseRest(store, workout, row.id, "90");
  const update = routineUpdate(store, workout);
  expect(described(update)).toEqual([
    ["Lateral Raise", "changed", "moved"],
    ["Bench Press", "changed", "1 more set"],
    ["Barbell Row", "changed", "Skipped · rest 2:00 → 1:30"],
  ]);
});

it("offers nothing when only a superset number would change", () => {
  const id = push();
  // Older data: the lateral raise holds a superset number with no partner.
  const planned = routine(id);
  store.put("routine", id, {
    ...planned,
    exercises: planned.exercises.map((exercise, i) =>
      i === 2 ? { ...exercise, supersetId: 5 } : exercise,
    ),
  } as never);
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8 });
  logSet(store, at(row.sets, 0), { weightKg: 50, reps: 10 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  expect(routineUpdate(store, workout)).toBeNull();
});

it("offers nothing once the routine is deleted", () => {
  const id = push();
  const workout = beginWorkout(store, id);
  const [bench] = entries(workout);
  logSet(store, at(bench?.sets ?? [], 0), { weightKg: 70, reps: 5 });
  expect(routineUpdate(store, workout)).not.toBeNull();
  store.delete("routine", id);
  expect(routineUpdate(store, workout)).toBeNull();
});

/** The update's change key for the exercise named, or for a replaced one by its old name. */
function keyOf(update: RoutineUpdate, name: string) {
  const change = update.exercises.find(
    (change) =>
      (change.kind === "added" ? change.after : change.before).exerciseName === name ||
      (change.kind === "changed" && change.after.exerciseName === name),
  );
  if (!change) throw new Error(`No change for ${name}`);
  return change.key;
}

it("pairs only removed and added exercises that sit in the same place", () => {
  const id = push();
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  // The bench press is removed and a curl added at the end: not the same place.
  removeWorkoutExercise(store, workout, bench.id);
  for (const set of row.sets) logSet(store, set, { weightKg: 50, reps: 10 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  const curl = addExercise(store, workout, EXERCISES.curl, 60);
  logSet(store, at(store.list("workout_set", { parentId: curl }), 0).id, {
    weightKg: 14,
    reps: 10,
  });
  expect(described(routineUpdate(store, workout))).toEqual([
    ["Bench Press", "removed", "Removed in this workout · leaves the routine"],
    ["Biceps Curl", "added", "1 set · 14 kg × 10"],
  ]);
});

it("lists an exercise moved and then replaced as one replaced exercise, in its new place", () => {
  const id = push();
  const planned = routine(id).exercises;
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  // The row goes to the end first, and is then swapped for a face pull.
  moveWorkoutExercise(store, workout, row.id, 1);
  replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
  for (const set of bench.sets) logSet(store, set, { weightKg: 62.5, reps: 8 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  logSet(store, at(row.sets, 0), { weightKg: 20, reps: 15 });

  const update = routineUpdate(store, workout);
  expect(described(update)).toEqual([
    ["Bench Press", "changed", "60 kg × 8 → 62.5 kg × 8"],
    ["Barbell Row → Face Pull", "replaced", "1 set · 20 kg × 15 · moved"],
  ]);
  if (!update) throw new Error("No update");
  // Leaving the replacement out leaves its move out too: the row goes back after the bench press.
  expect(pickedPlan(update, new Set([keyOf(update, "Barbell Row")]))?.map(({ id }) => id)).toEqual([
    planned[0]?.id,
    planned[1]?.id,
    planned[2]?.id,
  ]);
  finishWorkout(store, workout, { countForRoutine: true, routineUpdate: update });
  expect(routine(id).exercises.map(({ exerciseId }) => exerciseId)).toEqual([
    EXERCISES.bench.id,
    EXERCISES.lateral.id,
    EXERCISES.facepull.id,
  ]);
});

it("keeps the link to the routine's exercise when the replacement is replaced again, or moved after", () => {
  const id = push();
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
  replaceWorkoutExercise(store, workout, row.id, EXERCISES.facepull.id, EXERCISES.curl);
  moveWorkoutExercise(store, workout, row.id, -1);
  for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  logSet(store, at(row.sets, 0), { weightKg: 14, reps: 10 });
  expect(described(routineUpdate(store, workout))).toEqual([
    ["Barbell Row → Biceps Curl", "replaced", "1 set · 14 kg × 10 · moved"],
  ]);
});

it("saves only the changes picked: a change left out keeps the routine's exercise as planned", () => {
  const id = push();
  const planned = routine(id).exercises;
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
  logSet(store, at(row.sets, 0), { weightKg: 20, reps: 15 });
  for (const set of bench.sets) logSet(store, set, { weightKg: 62.5, reps: 8 });
  removeWorkoutExercise(store, workout, lateral.id);
  const curl = addExercise(store, workout, EXERCISES.curl, 60);
  logSet(store, at(store.list("workout_set", { parentId: curl }), 0).id, {
    weightKg: 14,
    reps: 10,
  });
  const update = routineUpdate(store, workout);
  if (!update) throw new Error("No update");
  expect(described(update)).toEqual([
    ["Bench Press", "changed", "60 kg × 8 → 62.5 kg × 8"],
    ["Barbell Row → Face Pull", "replaced", "1 set · 20 kg × 15"],
    ["Lateral Raise → Biceps Curl", "replaced", "1 set · 14 kg × 10"],
  ]);
  // Nothing left out: the whole update.
  expect(pickedPlan(update, new Set())).toBe(update.next);
  // Keys outlive working the update out again, which makes new ids for new exercises.
  const again = routineUpdate(store, workout);
  if (!again) throw new Error("No update");
  expect(again.next[2]?.id).not.toBe(update.next[2]?.id);
  const left = new Set([keyOf(update, "Bench Press"), keyOf(update, "Lateral Raise")]);
  const plan = pickedPlan(again, left);
  expect(plan?.map(({ id }) => id)).toEqual([planned[0]?.id, again.next[1]?.id, planned[2]?.id]);
  expect(plan?.[0]).toEqual(planned[0]);
  expect(plan?.[1]).toMatchObject({ exerciseId: EXERCISES.facepull.id });
  expect(plan?.[2]).toEqual(planned[2]);
  // Everything left out is no update at all.
  expect(pickedPlan(again, new Set(again.exercises.map(({ key }) => key)))).toBeNull();
  // A key from elsewhere changes nothing.
  expect(pickedPlan(again, new Set(["gone"]))).toBe(again.next);
});

it("puts back a move left out, and keeps supersets whole when picking", () => {
  const id = push();
  const planned = routine(id).exercises;
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  // The lateral raise moves to the top and joins the bench press in a superset.
  moveWorkoutExercise(store, workout, lateral.id, -1);
  moveWorkoutExercise(store, workout, lateral.id, -1);
  supersetWithPrevious(store, workout, bench.id, lateral.id);
  for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8 });
  logSet(store, at(row.sets, 0), { weightKg: 52.5, reps: 10 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  const update = routineUpdate(store, workout);
  if (!update) throw new Error("No update");
  expect(described(update)).toEqual([
    ["Lateral Raise", "changed", "now in a superset · moved"],
    ["Bench Press", "changed", "now in a superset"],
    ["Barbell Row", "changed", "50 kg × 10 → 52.5 kg × 10"],
  ]);
  // Left out, the lateral raise goes back after the row, and the bench press has no partner left.
  const plan = pickedPlan(update, new Set([keyOf(update, "Lateral Raise")]));
  expect(plan?.map(({ id }) => id)).toEqual(planned.map(({ id }) => id));
  expect(plan?.map(({ supersetId }) => supersetId)).toEqual([null, null, null]);
  expect(plan?.[1]?.sets).toMatchObject([{ weightKg: 52.5, reps: 10 }]);
  // Only the row left out: the superset stays, with the workout's number.
  const kept = pickedPlan(update, new Set([keyOf(update, "Barbell Row")]));
  const number = update.next[0]?.supersetId;
  expect(number).toEqual(expect.any(Number));
  expect(kept?.map(({ supersetId }) => supersetId)).toEqual([number, number, null]);
  expect(kept?.[2]).toEqual(planned[1]);
  // Saved with the workout, the routine takes exactly the picked plan.
  if (!kept) throw new Error("No plan");
  finishWorkout(store, workout, {
    countForRoutine: true,
    routineUpdate: { ...update, next: kept },
  });
  expect(routine(id).exercises).toEqual(kept);
});

/** A plan exercise with one set, in superset `group`, for building updates by hand. */
const planned = (id: string, group: number | null = null, weightKg = 50): StoredPlan[number] => ({
  id,
  exerciseId: id,
  exerciseName: id,
  exerciseType: "weight_reps",
  supersetId: group,
  restSeconds: 90,
  useRepRange: false,
  sets: [
    {
      id: `${id}-1`,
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
});

/** The update from `opened` to `next` as routineUpdate would offer it. */
function updateOf(opened: StoredPlan, next: StoredPlan): RoutineUpdate {
  const slots = planSlots(opened, next);
  return {
    routineId: "r",
    title: "Push",
    opened,
    next,
    exercises: exerciseChanges(opened, next, new Set(), slots),
    slots,
  };
}

const shape = (plan: StoredPlan | null) =>
  plan?.map(({ id, supersetId, sets }) => `${id}${supersetId ?? ""}:${sets[0]?.weightKg}`);

it("leaves out a superset's changes together, so it saves whole from one plan", () => {
  // Both members load heavier. Leaving out one leaves out the other.
  const heavier = updateOf(
    [planned("a", 0), planned("b", 0), planned("c")],
    [planned("a", 0, 60), planned("b", 0, 60), planned("c", null, 60)],
  );
  expect(partnerKeys(heavier, "a")).toEqual(["a", "b"]);
  expect(partnerKeys(heavier, "c")).toEqual(["c"]);
  expect(shape(pickedPlan(heavier, new Set(["a"])))).toEqual(["a0:50", "b0:50", "c:60"]);
  // b is replaced by x in the superset: leaving out the replacement keeps a's old plan too.
  const replaced = updateOf(
    [planned("a", 0), planned("b", 0), planned("c")],
    [planned("a", 0, 60), planned("x", 0), planned("c", null, 60)],
  );
  expect(replaced.exercises.map(({ kind }) => kind)).toEqual(["changed", "replaced", "changed"]);
  expect(shape(pickedPlan(replaced, new Set(["b"])))).toEqual(["a0:50", "b0:50", "c:60"]);
  // Leaving out every change is no update at all.
  expect(pickedPlan(replaced, new Set(["b", "c"]))).toBeNull();
});

it("gives a routine superset a free number when the workout's took it", () => {
  // The routine pairs a+b (0) and c+d (1). The workout splits a+b and pairs c+d again as 0.
  const update = updateOf(
    [planned("a", 0), planned("b", 0), planned("c", 1), planned("d", 1)],
    [planned("a"), planned("b"), planned("c", 0, 60), planned("d", 0)],
  );
  expect(shape(pickedPlan(update, new Set(["b"])))).toEqual(["a1:50", "b1:50", "c0:60", "d0:50"]);
});

it("puts a removed superset member back inside its superset", () => {
  const update = updateOf(
    [planned("a", 0), planned("b", 0), planned("c", 0), planned("d")],
    [planned("a", 0), planned("c", 0), planned("d", null, 60)],
  );
  expect(shape(pickedPlan(update, new Set(["b"])))).toEqual(["a0:50", "b0:50", "c0:50", "d:60"]);
});

it("puts back a removal kept and a move left out where the routine had them", () => {
  // The routine is a, b, c, d. The workout removes b, moves a to the end and loads c heavier.
  const update = updateOf(
    [planned("a"), planned("b"), planned("c"), planned("d")],
    [planned("c", null, 60), planned("d"), planned("a")],
  );
  expect(shape(pickedPlan(update, new Set(["a", "b"])))).toEqual(["a:50", "b:50", "c:60", "d:50"]);
});

it("puts a move left out after the whole superset of the exercise it followed", () => {
  // The routine is a, m, b, c. The workout moves m to the end and pairs b with a.
  const update = updateOf(
    [planned("a"), planned("m"), planned("b"), planned("c")],
    [planned("a", 3), planned("b", 3), planned("c"), planned("m")],
  );
  expect(shape(pickedPlan(update, new Set(["m"])))).toEqual(["a3:50", "b3:50", "m:50", "c:50"]);
});

it("gathers a routine superset left out around a change kept between its members", () => {
  // The routine pairs a+b; the workout splits them and moves c between them.
  const update = updateOf(
    [planned("a", 0), planned("b", 0), planned("c")],
    [planned("a"), planned("c", null, 60), planned("b")],
  );
  expect(shape(pickedPlan(update, new Set(["a"])))).toEqual(["a0:50", "b0:50", "c:60"]);
  // An added exercise kept inside a three-member superset left out.
  const added = updateOf(
    [planned("a", 2), planned("b", 2), planned("c", 2), planned("d")],
    [planned("a"), planned("n"), planned("b"), planned("c"), planned("d", null, 60)],
  );
  expect(shape(pickedPlan(added, new Set(["a"])))).toEqual([
    "a2:50",
    "b2:50",
    "c2:50",
    "n:50",
    "d:60",
  ]);
});

it("ties exercises the workout put in a superset, even when the routine had none", () => {
  const update = updateOf(
    [planned("a"), planned("b"), planned("c")],
    [planned("a", 4, 60), planned("b", 4, 60), planned("c", null, 60)],
  );
  expect(partnerKeys(update, "a")).toEqual(["a", "b"]);
  expect(shape(pickedPlan(update, new Set(["a"])))).toEqual(["a:50", "b:50", "c:60"]);
});

it("lists an exercise replaced and never logged as removed, as before", () => {
  const id = push();
  const workout = beginWorkout(store, id);
  const [bench, row] = entries(workout);
  if (!bench || !row) throw new Error("Missing entries");
  replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
  logSet(store, at(bench.sets, 0), { weightKg: 60, reps: 8 });
  expect(described(routineUpdate(store, workout))).toEqual([
    ["Barbell Row", "removed", "Removed in this workout · leaves the routine"],
  ]);
});

it("links a swap only where the server's release keeps the link, and pairs by place without it", async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0"] });
    const phone = await world.phone("phone", {
      server: "s",
      account: "lifter",
      transport: server.transport("lifter"),
    });
    const previous = store;
    store = phone.store;
    try {
      const id = push();
      expectSynced(await phone.sync());
      expect(phone.store.syncState().release).toBe("1.0");
      const workout = beginWorkout(store, id);
      const [bench, row, lateral] = entries(workout);
      if (!bench || !row || !lateral) throw new Error("Missing entries");
      moveWorkoutExercise(store, workout, row.id, 1);
      replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
      for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8 });
      for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
      logSet(store, at(row.sets, 0), { weightKg: 20, reps: 15 });
      expect(
        store.get("workout_exercise", row.id)?.content?.replacedPlanExercise ?? null,
      ).toBeNull();
      expectSynced(await phone.sync());
      expect(store.get("workout_exercise", row.id)?.partialFields).toEqual([]);
      expect(described(routineUpdate(store, workout))).toEqual([
        ["Barbell Row", "removed", "Removed in this workout · leaves the routine"],
        ["Face Pull", "added", "1 set · 20 kg × 15"],
      ]);
    } finally {
      store = previous;
    }
  } finally {
    await world.dispose();
  }
});

it("marks replacements that trade places as moved, and puts both back when left out", () => {
  const id = push();
  const planned = routine(id).exercises;
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  replaceWorkoutExercise(store, workout, bench.id, EXERCISES.bench.id, EXERCISES.curl);
  replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
  moveWorkoutExercise(store, workout, row.id, -1);
  logSet(store, at(bench.sets, 0), { weightKg: 14, reps: 10 });
  logSet(store, at(row.sets, 0), { weightKg: 20, reps: 15 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 9, reps: 12 });
  const update = routineUpdate(store, workout);
  if (!update) throw new Error("No update");
  expect(described(update)).toEqual([
    ["Barbell Row → Face Pull", "replaced", "1 set · 20 kg × 15 · moved"],
    ["Bench Press → Biceps Curl", "replaced", "1 set · 14 kg × 10"],
    ["Lateral Raise", "changed", "8 kg × 10–15 → 9 kg × 10–15"],
  ]);
  const left = new Set([keyOf(update, "Bench Press"), keyOf(update, "Barbell Row")]);
  expect(pickedPlan(update, left)?.map(({ id }) => id)).toEqual([
    planned[0]?.id,
    planned[1]?.id,
    planned[2]?.id,
  ]);
  // Leaving out only the row puts it back after the curl, which holds the bench press's place.
  expect(
    pickedPlan(update, new Set([keyOf(update, "Barbell Row")]))?.map(
      ({ exerciseId }) => exerciseId,
    ),
  ).toEqual([EXERCISES.curl.id, EXERCISES.row.id, EXERCISES.lateral.id]);
});

it("doesn't mark a replacement that kept its place when another exercise moved past it", () => {
  // d moves to the front and b is replaced by x where it was.
  const update = updateOf(
    [planned("a"), planned("b"), planned("c"), planned("d")],
    [planned("d"), planned("a"), planned("x"), planned("c")],
  );
  expect(
    update.exercises.map((change) => [change.key, change.kind, "moved" in change && change.moved]),
  ).toEqual([
    ["d", "changed", true],
    ["b", "replaced", false],
  ]);
});

it("puts a removal left out after the replacement in the place of the exercise it followed", () => {
  const id = push();
  const workout = beginWorkout(store, id);
  const [bench, row, lateral] = entries(workout);
  if (!bench || !row || !lateral) throw new Error("Missing entries");
  replaceWorkoutExercise(store, workout, bench.id, EXERCISES.bench.id, EXERCISES.curl);
  removeWorkoutExercise(store, workout, row.id);
  logSet(store, at(bench.sets, 0), { weightKg: 14, reps: 10 });
  for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
  const update = routineUpdate(store, workout);
  if (!update) throw new Error("No update");
  expect(
    pickedPlan(update, new Set([keyOf(update, "Barbell Row")]))?.map(
      ({ exerciseId }) => exerciseId,
    ),
  ).toEqual([EXERCISES.curl.id, EXERCISES.row.id, EXERCISES.lateral.id]);
});

it("links a swap signed in to a server on 1.1, and syncs the link", async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0", "1.1"] });
    const phone = await world.phone("phone", {
      server: "s",
      account: "lifter",
      transport: server.transport("lifter"),
    });
    const previous = store;
    store = phone.store;
    try {
      const id = push();
      expectSynced(await phone.sync());
      expect(phone.store.syncState().release).toBe("1.1");
      const workout = beginWorkout(store, id);
      const [bench, row, lateral] = entries(workout);
      if (!bench || !row || !lateral) throw new Error("Missing entries");
      moveWorkoutExercise(store, workout, row.id, 1);
      replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
      logSet(store, at(row.sets, 0), { weightKg: 20, reps: 15 });
      expectSynced(await phone.sync());
      expect(await server.row("lifter", "workout_exercise", row.id)).toMatchObject({
        content: { replacedPlanExercise: 1 },
      });
      expect(described(routineUpdate(store, workout))).toEqual([
        ["Barbell Row → Face Pull", "replaced", "1 set · 20 kg × 15 · moved"],
      ]);
      // Signed in, finishing keeps the link for other devices and MCP.
      finishWorkout(store, workout, { countForRoutine: true });
      expectSynced(await phone.sync());
      expect(await server.row("lifter", "workout_exercise", row.id)).toMatchObject({
        content: { replacedPlanExercise: 1 },
      });
    } finally {
      store = previous;
    }
  } finally {
    await world.dispose();
  }
});

it("clears a swap's link on finishing without an account, so a server on 1.0 takes it whole", async () => {
  const world = new World();
  try {
    const server = world.server({ releases: ["1.0"] });
    const phone = await world.phone("phone", {
      server: "s",
      account: "lifter",
      transport: server.transport("lifter"),
    });
    const previous = store;
    store = phone.store;
    try {
      const id = push();
      const workout = beginWorkout(store, id);
      const [bench, row, lateral] = entries(workout);
      if (!bench || !row || !lateral) throw new Error("Missing entries");
      moveWorkoutExercise(store, workout, row.id, 1);
      replaceWorkoutExercise(store, workout, row.id, EXERCISES.row.id, EXERCISES.facepull);
      for (const set of bench.sets) logSet(store, set, { weightKg: 60, reps: 8 });
      for (const set of lateral.sets) logSet(store, set, { weightKg: 8, reps: 12 });
      logSet(store, at(row.sets, 0), { weightKg: 20, reps: 15 });
      expect(store.get("workout_exercise", row.id)?.content?.replacedPlanExercise).toBe(1);
      const update = routineUpdate(store, workout);
      if (!update) throw new Error("No update");
      expect(described(update)).toEqual([
        ["Barbell Row → Face Pull", "replaced", "1 set · 20 kg × 15 · moved"],
      ]);
      finishWorkout(store, workout, { countForRoutine: true, routineUpdate: update });
      expect(routine(id).exercises.map(({ exerciseId }) => exerciseId)).toEqual([
        EXERCISES.bench.id,
        EXERCISES.lateral.id,
        EXERCISES.facepull.id,
      ]);
      expect(store.get("workout_exercise", row.id)?.content).toMatchObject({
        exerciseId: EXERCISES.facepull.id,
        replacedPlanExercise: null,
      });
      expectSynced(await phone.sync());
      expect(store.syncState().release).toBe("1.0");
      expect(store.get("workout_exercise", row.id)).toMatchObject({
        status: "synced",
        partialFields: [],
      });
      expect(store.hasUnsyncedWork()).toBe(false);
    } finally {
      store = previous;
    }
  } finally {
    await world.dispose();
  }
});
