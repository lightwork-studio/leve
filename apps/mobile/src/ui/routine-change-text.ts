import { type ExerciseType, usesMetric } from "@leve/core";
import type { ExerciseChange, RoutineUpdate } from "../data/routine-update.ts";
import type { Settings } from "../model/types.ts";
import { distanceLabel, durationLabel, weightValue } from "./format.ts";

type PlanExercise = RoutineUpdate["next"][number];

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/**
 * An exercise's plan in a few words, from its first working set (or its first set): "60 kg × 8",
 * "22 kg × 8–10" for a rep range, "0:45" for a timed set.
 */
export function targetLabel(exercise: PlanExercise, settings: Settings): string {
  const set =
    exercise.sets.find(({ type }) => type === "normal" || type === "failure") ?? exercise.sets[0];
  if (!set) return "";
  const kind = exercise.exerciseType as ExerciseType;
  const parts: string[] = [];
  if (usesMetric(kind, "weight") && set.weightKg != null)
    parts.push(`${weightValue(set.weightKg, settings.weightUnit)} ${settings.weightUnit}`);
  if (exercise.useRepRange && set.repRangeMin != null)
    parts.push(
      set.repRangeMax != null && set.repRangeMax !== set.repRangeMin
        ? `${set.repRangeMin}–${set.repRangeMax}`
        : String(set.repRangeMin),
    );
  else if (set.reps != null) parts.push(String(set.reps));
  if (set.durationSeconds != null) parts.push(durationLabel(set.durationSeconds));
  if (set.distanceMeters != null) parts.push(distanceLabel(set.distanceMeters, settings));
  if (set.count != null) parts.push(String(set.count));
  return parts.join(" × ");
}

export const nameOf = (change: ExerciseChange) =>
  (change.kind === "added" || change.kind === "changed" ? change.after : change.before)
    .exerciseName;

/** What happens to one exercise, as its row's detail line. */
export function changeDetail(change: ExerciseChange, settings: Settings): string {
  switch (change.kind) {
    case "added": {
      const target = targetLabel(change.after, settings);
      return [plural(change.after.sets.length, "set", "sets"), target].filter(Boolean).join(" · ");
    }
    case "removed":
      return "Removed in this workout · leaves the routine";
    case "skipped":
      return "Skipped · stays as planned";
    case "changed": {
      const { before, after } = change;
      const was = targetLabel(before, settings);
      const now = targetLabel(after, settings);
      const supersetNote =
        before.supersetId == null
          ? "now in a superset"
          : after.supersetId == null
            ? "out of its superset"
            : "new superset";
      return [
        was !== now ? `${was} → ${now}` : change.targets && "new targets",
        change.setsAdded > 0 && plural(change.setsAdded, "more set", "more sets"),
        change.setsRemoved > 0 && plural(change.setsRemoved, "fewer set", "fewer sets"),
        change.rest &&
          `rest ${durationLabel(before.restSeconds)} → ${durationLabel(after.restSeconds)}`,
        change.superset && supersetNote,
        change.moved && "moved",
      ]
        .filter((part): part is string => typeof part === "string" && part !== "")
        .join(" · ");
    }
  }
}
