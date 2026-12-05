import type { SetMetric, WeightUnit } from "@leve/core";
import { emptyWorkoutSet, hintTarget, type PreviousSet, routineTarget } from "../../model/live.ts";
import type { Settings, WorkoutPlan, WorkoutSet } from "../../model/types.ts";
import { fieldView, metricsOf, previousText, targetCaption } from "./set-fields.ts";

// A made-up exercise drawn with the live workout's own rules, so Settings can show what
// "Previous values" and "Show targets" do to a set before anyone changes them.

const TYPE = "weight_reps";
const DISTANCE = "km";

/** The routine the sample comes from: Bench Press in Push day, 60 kg for 8–10 reps. */
export const SAMPLE_PLAN: WorkoutPlan = {
  title: "Push day",
  exercises: [
    {
      exerciseId: "sample:bench-press",
      exerciseName: "Bench Press",
      exerciseType: TYPE,
      restSeconds: 120,
      useRepRange: true,
      sets: [
        {
          type: "normal",
          weightKg: 60,
          reps: null,
          repRangeMin: 8,
          repRangeMax: 10,
          durationSeconds: null,
        },
      ],
    },
  ],
};

const logged = (weightKg: number, reps: number): PreviousSet => ({
  weightKg,
  reps,
  durationSeconds: null,
  distanceMeters: null,
  count: null,
});

/**
 * Last time, by where it is looked for: the newest Bench Press in any workout (Thursday's Upper
 * day), or the newest in the same routine (Monday's Push day).
 */
const LAST_TIME: Record<Settings["previousValues"], { set: PreviousSet; from: string }> = {
  any_workout: { set: logged(62.5, 8), from: "Upper day · Thu" },
  same_routine: { set: logged(60, 10), from: "Push day · Mon" },
};

export interface SampleCell {
  metric: SetMetric;
  /** What the field suggests, as the live workout shows it before anything is typed. */
  text: string;
  /** The routine's goal under the value, or null when none is shown. */
  target: string | null;
}

export interface SampleRow {
  label: "First time" | "Once logged";
  /** Which workout last time comes from, or null the first time. */
  from: string | null;
  /** The Previous column. */
  previous: string;
  cells: SampleCell[];
}

/** The sample's two set rows, the first time and once logged, for the given settings. */
export function sampleSetRows(options: {
  previousValues: Settings["previousValues"];
  showTargets: boolean;
  unit: WeightUnit;
}): SampleRow[] {
  const { previousValues, showTargets, unit } = options;
  const set: WorkoutSet = { ...emptyWorkoutSet("sample"), planSlot: { exercise: 0, set: 0 } };
  const last = LAST_TIME[previousValues];
  const row = (label: SampleRow["label"], previous: PreviousSet | undefined): SampleRow => {
    const target = showTargets ? hintTarget(SAMPLE_PLAN, set, previous) : undefined;
    return {
      label,
      from: previous ? last.from : null,
      previous: previousText(previous, TYPE, unit, DISTANCE),
      cells: metricsOf(TYPE).map((metric) => ({
        metric,
        text: fieldView({
          set,
          metric,
          type: TYPE,
          unit,
          distanceUnit: DISTANCE,
          draft: undefined,
          timer: undefined,
          previous,
          target: routineTarget(SAMPLE_PLAN, set),
          ready: true,
        }).text,
        target: target ? targetCaption(target, metric, unit, DISTANCE) : null,
      })),
    };
  };
  return [row("First time", undefined), row("Once logged", last.set)];
}

/** The routine's goal for the sample, as its card says it ("60 kg × 8–10"). */
export function sampleRoutineLine(unit: WeightUnit): string {
  const target = routineTarget(SAMPLE_PLAN, {
    ...emptyWorkoutSet("sample"),
    planSlot: { exercise: 0, set: 0 },
  });
  const weight = targetCaption(target, "weight", unit, DISTANCE);
  const reps = targetCaption(target, "reps", unit, DISTANCE);
  return `${weight} ${unit} × ${reps}`;
}
