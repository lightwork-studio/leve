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
  /** What changes, in a few words each, for the summary. */
  changes: string[];
}

type PlanExercise = StoredPlan[number];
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
  if (!next.length || jsonEqual(planShape(opened), planShape(next))) return "unchanged";
  return {
    routineId: workout.routineId,
    title: String(record.content.title),
    opened,
    next,
    changes: describeChanges(opened, next),
  };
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

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The update in a few words each: "Adds Row", "2 more sets", "New targets". */
export function describeChanges(opened: StoredPlan, next: StoredPlan): string[] {
  const openedIds = new Set(opened.map(({ id }) => id));
  const nextIds = new Set(next.map(({ id }) => id));
  const added = next.filter(({ id }) => !openedIds.has(id));
  const removed = opened.filter(({ id }) => !nextIds.has(id));
  const kept = next.flatMap((exercise) => {
    const before = opened.find(({ id }) => id === exercise.id);
    return before ? [{ before, after: exercise }] : [];
  });
  let setsAdded = 0;
  let setsRemoved = 0;
  let targets = false;
  let rest = false;
  let supersets = false;
  for (const { before, after } of kept) {
    const beforeSets = new Map(before.sets.map((set) => [set.id, set]));
    const afterIds = new Set(after.sets.map(({ id }) => id));
    setsAdded += after.sets.filter(({ id }) => !beforeSets.has(id)).length;
    setsRemoved += before.sets.filter(({ id }) => !afterIds.has(id)).length;
    targets ||= after.sets.some((set) => {
      const was = beforeSets.get(set.id);
      return was !== undefined && !jsonEqual(setShape(was), setShape(set));
    });
    rest ||= before.restSeconds !== after.restSeconds;
    supersets ||= (before.supersetId ?? null) !== (after.supersetId ?? null);
  }
  const keptOrder = opened.filter(({ id }) => nextIds.has(id)).map(({ id }) => id);
  const reordered = keptOrder.join() !== kept.map(({ after }) => after.id).join();
  const name = (list: StoredPlan) => (list.length === 1 ? list[0]?.exerciseName : undefined);
  const changes = [
    added.length > 0 && (name(added) ? `Adds ${name(added)}` : `Adds ${added.length} exercises`),
    removed.length > 0 &&
      (name(removed) ? `Removes ${name(removed)}` : `Removes ${removed.length} exercises`),
    setsAdded > 0 && plural(setsAdded, "more set", "more sets"),
    setsRemoved > 0 && plural(setsRemoved, "fewer set", "fewer sets"),
    reordered && "New order",
    targets && "New targets",
    rest && "New rest times",
    supersets && "New supersets",
  ].filter((change): change is string => typeof change === "string");
  // Anything else, such as the sets of an exercise in a new order.
  return changes.length ? changes : ["New targets"];
}
