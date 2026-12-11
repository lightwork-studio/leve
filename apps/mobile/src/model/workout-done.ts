import { type WeightUnit, weightFromKg } from "@leve/core";
import type { WorkoutSummary, WorkoutTree } from "./past-workouts.ts";
import { type ExerciseMetric, estimatedOneRepMax } from "./progress.ts";
import { countsTowardTotals } from "./volume.ts";

/*
 * What the saved summary picks out of a finished workout. Provisional rules:
 *
 * - The best set is the set with the highest estimated one-rep max (see estimatedOneRepMax), among
 *   the sets that count toward the workout's figures, of weight-and-reps exercises only (the only
 *   type that has an estimate). The first such set wins a tie. A workout without one has no best
 *   set.
 * - A change since last time compares whole numbers in the unit shown, so a difference the screen
 *   can't show reads as the same.
 */

/** All recorded exercises appear on the receipt, including sessions made up of warm-ups. */
export function loggedExercises(tree: WorkoutTree) {
  return tree.entries.flatMap(({ entry, sets }) => {
    const logged = sets.filter((set) => set.content.completedAt !== null);
    if (!logged.length) return [];
    const warmups = logged.filter((set) => set.content.type === "warmup").length;
    const durations = logged
      .map((set) => set.content.durationSeconds)
      .filter((seconds) => seconds !== null);
    return [
      {
        id: entry.id,
        exerciseId: entry.content.exerciseId,
        name: entry.content.exerciseName,
        otherSets: logged.length - warmups,
        warmups,
        seconds: durations.length ? durations.reduce((sum, value) => sum + value, 0) : null,
        partialTime: durations.length > 0 && durations.length < logged.length,
      },
    ];
  });
}

export interface BestSet {
  /** The workout exercise it belongs to. */
  entryId: string;
  exerciseId: string;
  exerciseName: string;
  weightKg: number;
  reps: number;
  oneRepMaxKg: number;
}

/** The workout's standout set, or null when no set has an estimated one-rep max. */
export function bestSet(tree: WorkoutTree, countWarmups: boolean): BestSet | null {
  let best: BestSet | null = null;
  for (const { entry, sets } of tree.entries) {
    if (entry.content.exerciseType !== "weight_reps") continue;
    for (const { content: set } of sets) {
      if (!countsTowardTotals(set, countWarmups)) continue;
      const oneRepMaxKg = estimatedOneRepMax(set.weightKg, set.reps);
      if (oneRepMaxKg === null || (best !== null && oneRepMaxKg <= best.oneRepMaxKg)) continue;
      best = {
        entryId: entry.id,
        exerciseId: entry.content.exerciseId,
        exerciseName: entry.content.exerciseName,
        weightKg: set.weightKg as number,
        reps: set.reps as number,
        oneRepMaxKg,
      };
    }
  }
  return best;
}

export interface Change {
  direction: "up" | "down" | "same";
  /** How much it changed by, as a whole number of the unit shown (never negative). */
  amount: number;
}

/** How a figure changed since last time, both given in the unit shown. */
export function changeSince(now: number, before: number): Change {
  const difference = Math.round(now) - Math.round(before);
  if (difference === 0) return { direction: "same", amount: 0 };
  return { direction: difference > 0 ? "up" : "down", amount: Math.abs(difference) };
}

/** Only compare set durations when both workouts report complete measurements. */
export function effortComparison(now: WorkoutSummary, before: WorkoutSummary, unit: WeightUnit) {
  if (now.volumeKg === 0 && before.volumeKg === 0) {
    if (now.missingTimedSets || before.missingTimedSets) return null;
    if (now.recordedSeconds !== null && before.recordedSeconds !== null)
      return { metric: "time" as const, now: now.recordedSeconds, before: before.recordedSeconds };
  }
  return {
    metric: "volume" as const,
    now: Math.round(weightFromKg(now.volumeKg, unit)),
    before: Math.round(weightFromKg(before.volumeKg, unit)),
  };
}

/**
 * The order an exercise's records lead its line on the summary: heaviest, then the estimate, then
 * reps, distance or time.
 */
export const RECORD_HEADLINE: readonly ExerciseMetric[] = [
  "heaviest",
  "oneRepMax",
  "mostReps",
  "longestDistance",
  "longestDuration",
  "sessionReps",
  "bestSetVolume",
  "sessionVolume",
];

/** Where an exercise's records show on the summary, and the set its estimate came from. */
export interface RecordPlace {
  /** The entry holding the set of its leading record; its first logged entry for session totals. */
  entryId: string;
  oneRepMaxFrom: { weightKg: number; reps: number } | null;
}

/** Each exercise's RecordPlace, from the records the workout reached and the sets that hold them. */
export function recordPlaces(
  tree: WorkoutTree,
  records: readonly { exerciseId: string; metric: ExerciseMetric; setId: string | null }[],
): Map<string, RecordPlace> {
  const entryOf = new Map<string, string>();
  const sets = new Map<string, { weightKg: number | null; reps: number | null }>();
  for (const { entry, sets: entrySets } of tree.entries)
    for (const set of entrySets) {
      entryOf.set(set.id, entry.id);
      sets.set(set.id, set.content);
    }
  const places = new Map<string, RecordPlace>();
  for (const exerciseId of new Set(records.map((record) => record.exerciseId))) {
    const own = records
      .filter((record) => record.exerciseId === exerciseId)
      .sort((a, b) => RECORD_HEADLINE.indexOf(a.metric) - RECORD_HEADLINE.indexOf(b.metric));
    const lead = own.find((record) => record.setId && entryOf.has(record.setId));
    const entryId =
      (lead?.setId && entryOf.get(lead.setId)) ||
      tree.entries.find(
        ({ entry, sets: entrySets }) =>
          entry.content.exerciseId === exerciseId &&
          entrySets.some((set) => set.content.completedAt !== null),
      )?.entry.id;
    if (!entryId) continue;
    const estimate = own.find((record) => record.metric === "oneRepMax")?.setId;
    const from = estimate ? sets.get(estimate) : undefined;
    places.set(exerciseId, {
      entryId,
      oneRepMaxFrom:
        from?.weightKg != null && from.reps != null
          ? { weightKg: from.weightKg, reps: from.reps }
          : null,
    });
  }
  return places;
}
