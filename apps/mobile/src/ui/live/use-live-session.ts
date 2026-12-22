import { useAppData } from "../../data/app-data.tsx";
import { useLive, usePastWorkouts } from "../../data/queries.ts";
import { exerciseSessionOf, type ProgressData } from "../../data/read.ts";
import type { LiveSession } from "../../model/progress.ts";
import { useSetStopwatch } from "../use-set-stopwatch.ts";
import { useWorkoutInputs } from "../use-workout-inputs.ts";
import { withPlannedSets } from "./planned-sets.ts";
import { previousForWorkout } from "./targets.ts";

/**
 * An exercise's session in the workout in progress, both as entered and as logged so far. Null
 * when no workout is in progress, it doesn't have the exercise, or none of its sets has values yet.
 */
export function useLiveSession(exerciseId: string, progress: ProgressData): LiveSession | null {
  const { store } = useAppData();
  const live = useLive();
  const workoutId = live?.tree.workout.id;
  const inputs = useWorkoutInputs(store, workoutId);
  // A time measured or typed for a set is kept with its stopwatch.
  useSetStopwatch(store, workoutId ?? "");
  const sets =
    live?.tree.entries
      .filter(({ entry }) => entry.content.exerciseId === exerciseId)
      .flatMap((entry) => entry.sets) ?? [];
  // Its last sets come from the past workouts, which the progress data has read already.
  const history = usePastWorkouts(sets.length > 0);
  if (!live || !history || sets.length === 0) return null;
  const { tree, settings, initialPlan } = live;
  const previous = previousForWorkout(history, tree, settings, initialPlan);
  const planned = exerciseSessionOf(
    store,
    progress,
    withPlannedSets({ store, live, previous, inputs }),
    exerciseId,
  );
  if (!planned?.counted) return null;
  return {
    planned,
    logged: exerciseSessionOf(store, progress, tree, exerciseId),
    done: sets.filter((set) => set.content.completedAt !== null).length,
    sets: sets.length,
  };
}
