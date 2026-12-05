import { type ExerciseType, isRepBased, METRICS_BY_TYPE, type WeightUnit } from "@leve/core";
import type { WorkoutSet } from "../model/types.ts";
import { countsTowardTotals } from "../model/volume.ts";
import {
  type DistancePreferences,
  distanceLabel,
  durationLabel,
  weightValue,
  wholeWeight,
} from "./format.ts";
import { sessionSetLabel, setColumns } from "./set-values.ts";

/**
 * What a finished exercise's folded card says about its sets, in a few words: "3 × 8 · 87.5 kg",
 * "8, 8, 7 · 80–87.5 kg", "3 × 0:45". Warm-ups are left out of the line and counted after it, so
 * the line reads as the work done.
 */
export function foldedSets(
  type: string,
  sets: readonly WorkoutSet[],
  unit: WeightUnit,
  prefs: DistancePreferences,
): string {
  const working = sets.filter((set) => set.type !== "warmup");
  const shown = working.length ? working : sets;
  const warmups = working.length ? sets.length - working.length : 0;
  const line = isRepBased(type as ExerciseType)
    ? repsLine(type, shown, unit, prefs)
    : sameOrListed(shown.map((set) => sessionSetLabel(type, set, unit, prefs)));
  return warmups ? `${line} · ${warmups} warm-up${warmups === 1 ? "" : "s"}` : line;
}

function repsLine(
  type: string,
  sets: readonly WorkoutSet[],
  unit: WeightUnit,
  prefs: DistancePreferences,
): string {
  const reps = sameOrListed(sets.map((set) => (set.reps === null ? "—" : String(set.reps))));
  const weights = sets.flatMap((set) => (set.weightKg === null ? [] : [set.weightKg]));
  if (!METRICS_BY_TYPE[type as ExerciseType]?.includes("weight") || !weights.length)
    return `${reps} reps`;
  // Some sets without a weight: one weight for all would misstate them, so each set says its own.
  if (weights.length < sets.length)
    return sameOrListed(sets.map((set) => sessionSetLabel(type, set, unit, prefs)));
  const low = weightValue(Math.min(...weights), unit);
  const high = weightValue(Math.max(...weights), unit);
  const range = low === high ? low : `${low}–${high}`;
  // Added load and assistance keep their sign, as in the table's heading (none on nothing).
  const heading = setColumns(type, unit).find(({ metric }) => metric === "weight")?.heading ?? "";
  const sign = range === weightValue(0, unit) ? "" : heading.slice(0, -unit.length);
  return `${reps} · ${sign}${range} ${unit}`;
}

/**
 * Where the list scrolls once a card has folded, given the card's place before (`top` and
 * `height`), its height now and the list's scroll offset. A card whose top was above the view
 * brings its line back to the top, so the exercises after it don't go up out of sight. A card
 * wholly above the view keeps what is in view still (`still`: without animating). Null when
 * nothing needs to move.
 */
export function foldScroll(
  before: { top: number; height: number },
  height: number,
  offset: number,
): { y: number; still: boolean } | null {
  const lost = before.height - height;
  if (lost <= 0 || before.top >= offset) return null;
  if (before.top + before.height <= offset) return { y: Math.max(0, offset - lost), still: true };
  return { y: before.top, still: false };
}

/** "3 × 8" when every set is the same, or each in turn: "8, 8, 7". */
function sameOrListed(values: readonly string[]): string {
  const [first] = values;
  if (first === undefined) return "";
  return values.length > 1 && values.every((value) => value === first)
    ? `${values.length} × ${first}`
    : values.join(", ");
}

/**
 * The one figure a folded card ends on: the exercise's volume, else its time, distance or reps,
 * counted as the workout's own figures are (warm-ups only when the setting says so). Null when
 * the sets recorded none of these.
 */
export function foldedFigure(
  type: string,
  sets: readonly WorkoutSet[],
  volumeKg: number,
  options: { unit: WeightUnit; prefs: DistancePreferences; countWarmups: boolean },
): { amount: string; unit: string } | null {
  const { unit, prefs, countWarmups } = options;
  if (volumeKg > 0) return { amount: wholeWeight(volumeKg, unit), unit };
  const counted = sets.filter((set) => countsTowardTotals(set, countWarmups));
  const total = (value: (set: WorkoutSet) => number | null) =>
    counted.reduce((sum, set) => sum + (value(set) ?? 0), 0);
  const metrics = METRICS_BY_TYPE[type as ExerciseType] ?? [];
  const seconds = metrics.includes("duration") ? total((set) => set.durationSeconds) : 0;
  if (seconds > 0) return { amount: durationLabel(seconds), unit: "" };
  const meters = metrics.includes("distance") ? total((set) => set.distanceMeters) : 0;
  if (meters > 0) return { amount: distanceLabel(meters, prefs), unit: "" };
  const reps = isRepBased(type as ExerciseType) ? total((set) => set.reps) : 0;
  if (reps > 0) return { amount: String(reps), unit: reps === 1 ? "rep" : "reps" };
  return null;
}
