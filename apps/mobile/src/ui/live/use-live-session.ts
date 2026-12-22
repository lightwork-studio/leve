import type { DeviceStore } from "@leve/storage";
import { useIsFocused } from "expo-router";
import { useRef } from "react";
import { useAppData } from "../../data/app-data.tsx";
import { useLive, usePastWorkouts } from "../../data/queries.ts";
import { exerciseSessionOf, type ProgressData } from "../../data/read.ts";
import type { WorkoutTree } from "../../model/past-workouts.ts";
import type { LiveSession } from "../../model/progress.ts";
import { useSetStopwatch } from "../use-set-stopwatch.ts";
import { useWorkoutInputs } from "../use-workout-inputs.ts";
import { withPlannedSets } from "./planned-sets.ts";
import { previousForWorkout } from "./targets.ts";

/**
 * An exercise's session in the workout in progress, both as entered and as logged so far. Null
 * when no workout is in progress, it doesn't have the exercise, or none of its sets has values yet.
 * Out of sight (under the workout, say) it stays as last shown, rather than being worked out again
 * on every key typed there.
 */
export function useLiveSession(exerciseId: string, progress: ProgressData): LiveSession | null {
  const { store } = useAppData();
  const live = useLive();
  const workoutId = live?.tree.workout.id;
  const inputs = useWorkoutInputs(store, workoutId);
  // A time measured or typed for a set is kept with its stopwatch.
  useSetStopwatch(store, workoutId ?? "");
  const here = !!live?.tree.entries.some(({ entry }) => entry.content.exerciseId === exerciseId);
  // Its last sets come from the past workouts, which the progress data has read already.
  const history = usePastWorkouts(here);
  const focused = useIsFocused();
  const shown = useRef<{ exerciseId: string; session: LiveSession | null } | null>(null);
  if (!focused && shown.current?.exerciseId === exerciseId) return shown.current.session;
  const session =
    live && history && here
      ? readSession(store, exerciseId, progress, live, history, inputs)
      : null;
  shown.current = { exerciseId, session };
  return session;
}

function readSession(
  store: DeviceStore,
  exerciseId: string,
  progress: ProgressData,
  live: NonNullable<ReturnType<typeof useLive>>,
  history: WorkoutTree[],
  inputs: ReturnType<typeof useWorkoutInputs>,
): LiveSession | null {
  const { tree, settings, initialPlan } = live;
  const previous = previousForWorkout(history, tree, settings, initialPlan);
  const entered = withPlannedSets({ store, live, previous, inputs });
  const planned = exerciseSessionOf(store, progress, entered, exerciseId);
  if (!planned?.counted) return null;
  const sets = tree.entries
    .filter(({ entry }) => entry.content.exerciseId === exerciseId)
    .flatMap((entry) => entry.sets);
  return {
    planned,
    logged: exerciseSessionOf(store, progress, tree, exerciseId),
    done: sets.filter((set) => set.content.completedAt !== null).length,
    sets: sets.length,
  };
}
