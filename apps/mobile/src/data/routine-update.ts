import { jsonEqual } from "@leve/contract";
import { type ExerciseType, isRepBased, LIMITS, usesMetric } from "@leve/core";
import type { DeviceStore } from "@leve/storage";
import type { WorkoutPlan } from "../model/types.ts";
import { customExerciseNames } from "./custom-exercises.ts";
import { newId } from "./ids.ts";
import { readWorkoutTree } from "./read.ts";
import type { StoredPlan } from "./routine-actions.ts";
import { hasSyncIssues } from "./routine-from-workout.ts";

/**
 * What finishing a workout would write into the routine it started from, so the routine plans what
 * was done: the exercises and sets as saved, in the workout's order, with their rest and
 * supersets, and each logged set's values as the new target.
 */
export interface RoutineUpdate {
  routineId: string;
  title: string;
  /** The routine's exercises as stored now: saving refuses if they change before it. */
  opened: StoredPlan;
  next: StoredPlan;
  /** What happens to each exercise, in the routine's new order, removed ones where they were. */
  exercises: ExerciseChange[];
}

type PlanExercise = StoredPlan[number];

/**
 * One exercise's part in the update. An exercise done as planned has none; one skipped (nothing
 * logged) stays as planned and says so.
 */
export type ExerciseChange =
  | { kind: "added"; after: PlanExercise }
  | { kind: "removed"; before: PlanExercise }
  | { kind: "skipped"; before: PlanExercise }
  | {
      kind: "changed";
      before: PlanExercise;
      after: PlanExercise;
      setsAdded: number;
      setsRemoved: number;
      /** A kept set's targets or the order of the kept sets changed. */
      targets: boolean;
      rest: boolean;
      /** It joined a superset, left one, or has new superset partners. */
      superset: "joined" | "left" | "new" | null;
      /** It moved among the exercises the routine keeps (not merely passed by one that moved). */
      moved: boolean;
      /** Nothing of it was logged: its sets stay as planned. */
      skipped: boolean;
    };
type PlanSet = PlanExercise["sets"][number];

/**
 * The update for the workout in progress, or null when there is none to offer: the workout has no
 * routine, the routine is gone, has a sync issue or changed since the workout started (an update
 * would undo that edit), the workout has a sync issue, the result wouldn't fit in a routine, or
 * nothing would change.
 *
 * An exercise the routine planned keeps its id, name and rep mode; a set it planned keeps its id,
 * rep range and effort target. An exercise whose planned sets all went is still matched to an
 * unused plan entry of the same exercise. Sets and exercises the workout added are planned as
 * logged, without an effort target. A rep-range exercise keeps its ranges (and the reps planned
 * before them) and takes only the other values, and a set added to it takes the range of the set
 * before it. A planned set or exercise that was skipped (left unlogged) stays as planned; only one
 * removed during the workout leaves the routine. Sets and exercises added but never logged are
 * left out.
 */
export function routineUpdate(store: DeviceStore, workoutId: string): RoutineUpdate | null {
  const outcome = routineUpdateOutcome(store, workoutId);
  return typeof outcome === "object" ? outcome : null;
}

/**
 * The update as routineUpdate works it out, or why there is none: "unchanged" when the workout
 * has no routine or nothing would change, "blocked" when the routine or workout stands in the way
 * (the routine changed, went or has a sync issue, the workout has one, or it wouldn't fit).
 */
export function routineUpdateOutcome(
  store: DeviceStore,
  workoutId: string,
): RoutineUpdate | "unchanged" | "blocked" {
  const tree = readWorkoutTree(store, workoutId);
  const workout = tree?.workout.content;
  if (!tree || !workout?.routineId || !workout.initialPlan || workout.endedAt) return "unchanged";
  const record = store.get("routine", workout.routineId);
  if (!record?.content || record.deleted || record.problem || record.fromRestore) return "blocked";
  const opened = record.content.exercises as unknown as StoredPlan;
  if (!jsonEqual(planShape(opened), planShape(workout.initialPlan.exercises))) return "blocked";
  if (hasSyncIssues(store, tree)) return "blocked";

  const names = customExerciseNames(store);
  const done = (entry: (typeof tree.entries)[number]) =>
    entry.sets.some(({ content }) => content.completedAt !== null);
  // Each exercise's plan entry: first by its sets' targets, then, for one with a logged set whose
  // planned sets all went, by exercise.
  const fits = (index: number | undefined, entry: (typeof tree.entries)[number]["entry"]) =>
    index !== undefined &&
    opened[index]?.exerciseId === entry.content.exerciseId &&
    opened[index]?.exerciseType === entry.content.exerciseType;
  const slots = new Map<string, number>();
  const used = new Set<number>();
  for (const { entry, sets } of tree.entries) {
    const slot = sets.find(({ content }) => content.planSlot)?.content.planSlot?.exercise;
    if (slot !== undefined && fits(slot, entry) && !used.has(slot)) {
      slots.set(entry.id, slot);
      used.add(slot);
    }
  }
  for (const item of tree.entries) {
    const { entry } = item;
    if (slots.has(entry.id) || !done(item)) continue;
    const slot = opened.findIndex((_, index) => !used.has(index) && fits(index, entry));
    if (slot >= 0) {
      slots.set(entry.id, slot);
      used.add(slot);
    }
  }

  const next: StoredPlan = [];
  const skipped = new Set<string>();
  for (const { entry, sets } of tree.entries) {
    const { exerciseId, exerciseName, supersetId, restSeconds } = entry.content;
    const exerciseType = entry.content.exerciseType as ExerciseType;
    const slot = slots.get(entry.id);
    const planned = slot === undefined ? undefined : opened[slot];
    const useRepRange = planned?.useRepRange ?? false;
    const repBased = isRepBased(exerciseType);
    const usedSets = new Set<number>();
    const planSets: PlanSet[] = [];
    for (const { content: set } of sets) {
      const planSet = set.planSlot?.exercise === slot ? set.planSlot?.set : undefined;
      const target =
        planned && planSet !== undefined && !usedSets.has(planSet)
          ? planned.sets[planSet]
          : undefined;
      if (target && planSet !== undefined) usedSets.add(planSet);
      if (set.completedAt === null) {
        // Skipped: a planned set stays as planned, an added one goes.
        if (target) planSets.push(target);
        continue;
      }
      const range = target ?? planSets.at(-1) ?? planned?.sets[0];
      planSets.push({
        ...(target ?? { id: newId(), rpe: null }),
        type: set.type,
        weightKg: usesMetric(exerciseType, "weight") ? set.weightKg : null,
        // A rep-range set keeps the reps it planned before it had a range, for when it hasn't one.
        reps: repBased && !useRepRange ? set.reps : (target?.reps ?? null),
        repRangeMin: useRepRange ? (range?.repRangeMin ?? null) : (target?.repRangeMin ?? null),
        repRangeMax: useRepRange ? (range?.repRangeMax ?? null) : (target?.repRangeMax ?? null),
        durationSeconds: usesMetric(exerciseType, "duration") ? set.durationSeconds : null,
        distanceMeters: usesMetric(exerciseType, "distance") ? set.distanceMeters : null,
        count: usesMetric(exerciseType, "count") ? set.count : null,
      });
    }
    // Every set of it removed, or added and never logged: the exercise goes.
    if (!planSets.length) continue;
    if (planSets.length > LIMITS.routineMaxSets) return "blocked";
    if (planned && !sets.some(({ content }) => content.completedAt !== null))
      skipped.add(planned.id);
    next.push({
      ...(planned ?? {
        id: newId(),
        exerciseId,
        // A new exercise of the user's own is planned under its current name.
        exerciseName: names.get(exerciseId) ?? exerciseName,
        exerciseType,
      }),
      supersetId,
      restSeconds,
      useRepRange,
      sets: planSets,
    });
  }
  if (next.length > LIMITS.routineMaxExercises) return "blocked";
  // A superset left with one member (its partner added and never logged) is no superset.
  const members = new Map<number, number>();
  for (const { supersetId } of next)
    if (supersetId != null) members.set(supersetId, (members.get(supersetId) ?? 0) + 1);
  for (const [index, exercise] of next.entries())
    if (exercise.supersetId != null && members.get(exercise.supersetId) === 1)
      next[index] = { ...exercise, supersetId: null };
  if (!next.length || jsonEqual(planShape(opened), planShape(next))) return "unchanged";
  const exercises = exerciseChanges(opened, next, skipped);
  // Only what the summary can show counts, so the list always matches the offer.
  if (exercises.every(({ kind }) => kind === "skipped")) return "unchanged";
  return {
    routineId: workout.routineId,
    title: String(record.content.title),
    opened,
    next,
    exercises,
  };
}

/** Each exercise's part in going from `opened` to `next`; `skipped` holds the plan ids not done. */
export function exerciseChanges(
  opened: StoredPlan,
  next: StoredPlan,
  skipped: ReadonlySet<string>,
): ExerciseChange[] {
  const before = new Map(opened.map((exercise) => [exercise.id, exercise]));
  const nextIds = new Set(next.map(({ id }) => id));
  const keptBefore = opened.filter(({ id }) => nextIds.has(id)).map(({ id }) => id);
  const keptAfter = next.filter(({ id }) => before.has(id)).map(({ id }) => id);
  const stayed = inOrder(keptAfter.map((id) => keptBefore.indexOf(id)));
  const partners = (plan: StoredPlan, id: string) => {
    const group = plan.find((exercise) => exercise.id === id)?.supersetId;
    if (group == null) return "";
    const others = plan.filter((other) => other.id !== id && other.supersetId === group);
    return others
      .map((other) => other.id)
      .sort()
      .join();
  };
  // A removed exercise is listed after the kept one it followed in the routine.
  const removedAfter = new Map<string | null, PlanExercise[]>();
  let last: string | null = null;
  for (const exercise of opened) {
    if (nextIds.has(exercise.id)) last = exercise.id;
    else removedAfter.set(last, [...(removedAfter.get(last) ?? []), exercise]);
  }
  const removed = (id: string | null): ExerciseChange[] =>
    (removedAfter.get(id) ?? []).map((exercise) => ({ kind: "removed", before: exercise }));

  const result: ExerciseChange[] = removed(null);
  for (const after of next) {
    const was = before.get(after.id);
    if (!was) {
      result.push({ kind: "added", after });
      continue;
    }
    const wasSets = new Map(was.sets.map((set) => [set.id, set]));
    const afterIds = new Set(after.sets.map(({ id }) => id));
    const setsAdded = after.sets.filter(({ id }) => !wasSets.has(id)).length;
    const setsRemoved = was.sets.filter(({ id }) => !afterIds.has(id)).length;
    const targets =
      after.sets.some((set) => {
        const old = wasSets.get(set.id);
        return old !== undefined && !jsonEqual(setShape(old), setShape(set));
      }) ||
      was.sets
        .filter(({ id }) => afterIds.has(id))
        .map(({ id }) => id)
        .join() !==
        after.sets
          .filter(({ id }) => wasSets.has(id))
          .map(({ id }) => id)
          .join();
    const rest = was.restSeconds !== after.restSeconds;
    const partnersBefore = partners(opened, was.id);
    const partnersAfter = partners(next, after.id);
    const superset =
      partnersBefore === partnersAfter
        ? null
        : !partnersBefore
          ? "joined"
          : !partnersAfter
            ? "left"
            : "new";
    const moved = !stayed.has(keptAfter.indexOf(after.id));
    if (setsAdded || setsRemoved || targets || rest || superset || moved)
      result.push({
        kind: "changed",
        before: was,
        after,
        setsAdded,
        setsRemoved,
        targets,
        rest,
        superset,
        moved,
        skipped: skipped.has(after.id),
      });
    else if (skipped.has(after.id)) result.push({ kind: "skipped", before: was });
    result.push(...removed(after.id));
  }
  return result;
}

/**
 * The places in `order` that keep their relative order (a longest increasing run, not necessarily
 * adjacent): the rest are the ones that moved.
 */
function inOrder(order: readonly number[]): Set<number> {
  const length: number[] = [];
  const previous: number[] = [];
  order.forEach((value, i) => {
    length[i] = 1;
    previous[i] = -1;
    for (let j = 0; j < i; j++)
      if ((order[j] ?? 0) < value && (length[j] ?? 0) + 1 > (length[i] ?? 0)) {
        length[i] = (length[j] ?? 0) + 1;
        previous[i] = j;
      }
  });
  const result = new Set<number>();
  let at = length.lastIndexOf(Math.max(0, ...length));
  while (at >= 0) {
    result.add(at);
    at = previous[at] ?? -1;
  }
  return result;
}

type AnySet = PlanSet | WorkoutPlan["exercises"][number]["sets"][number];

/** A set's targets, with absent values as null. */
const setShape = (set: AnySet) => ({
  type: set.type ?? "normal",
  weightKg: set.weightKg ?? null,
  reps: set.reps ?? null,
  repRangeMin: set.repRangeMin ?? null,
  repRangeMax: set.repRangeMax ?? null,
  durationSeconds: set.durationSeconds ?? null,
  distanceMeters: set.distanceMeters ?? null,
  count: set.count ?? null,
  rpe: set.rpe ?? null,
  repsInReserve: set.repsInReserve ?? null,
});

/** A plan's exercises and targets, without ids or names, and with absent values as null. */
function planShape(exercises: StoredPlan | WorkoutPlan["exercises"]) {
  return exercises.map((exercise) => ({
    exerciseId: exercise.exerciseId,
    exerciseType: exercise.exerciseType,
    restSeconds: exercise.restSeconds,
    supersetId: exercise.supersetId ?? null,
    useRepRange: exercise.useRepRange ?? false,
    sets: exercise.sets.map(setShape),
  }));
}
