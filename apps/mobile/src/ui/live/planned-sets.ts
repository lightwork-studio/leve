import type { DeviceStore } from "@leve/storage";
import type { liveData } from "../../data/read.ts";
import { type PreviousExercise, routineTarget } from "../../model/live.ts";
import type { WorkoutTree } from "../../model/past-workouts.ts";
import { readSetStopwatch } from "../use-set-stopwatch.ts";
import type { useWorkoutInputs } from "../use-workout-inputs.ts";
import { logValues, setDefaults } from "./set-fields.ts";
import { entryDistanceUnit } from "./targets.ts";

/**
 * A workout in progress as it would stand with every set still open logged as its row shows it: what
 * was typed, else what Log would fill in (last time's values, the routine's target). A set that
 * can't be logged as it stands (no reps yet, a stopwatch still running, a sync question) stays open.
 */
export function withPlannedSets(options: {
  store: DeviceStore;
  live: Pick<NonNullable<ReturnType<typeof liveData>>, "tree" | "settings" | "initialPlan">;
  previous: ReadonlyMap<string, PreviousExercise>;
  inputs: Pick<ReturnType<typeof useWorkoutInputs>, "drafts" | "distanceUnits">;
}): WorkoutTree {
  const { store, live, previous, inputs } = options;
  const { tree, settings, initialPlan } = live;
  const { drafts, distanceUnits } = inputs;
  const unit = settings.weightUnit;
  return {
    ...tree,
    entries: tree.entries.map((entry) => {
      const { id, content } = entry.entry;
      return {
        ...entry,
        sets: entry.sets.map((set, index) => {
          if (set.content.completedAt !== null || set.needsSyncReview) return set;
          const result = logValues({
            set: set.content,
            type: content.exerciseType,
            unit,
            distanceUnit: entryDistanceUnit(content.exerciseType, distanceUnits[id], settings),
            draft: drafts[set.id],
            timer: readSetStopwatch(store, tree.workout.id, set.id),
            previous: setDefaults(
              entry,
              index,
              drafts,
              unit,
              previous.get(id)?.sets[index],
              initialPlan,
            ),
            target: routineTarget(initialPlan, set.content),
          });
          if (!result || "error" in result) return set;
          const completedAt = tree.workout.content.startedAt;
          return { ...set, content: { ...set.content, ...result.values, completedAt } };
        }),
      };
    }),
  };
}
