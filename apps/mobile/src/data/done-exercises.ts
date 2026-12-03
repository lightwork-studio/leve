import { useEffect, useReducer, useRef } from "react";
import type { ExerciseHistory } from "../model/progress.ts";
import { whenIdle } from "../ui/when-idle.ts";
import { useAppData } from "./app-data.tsx";
import { cachedProgress, sharedProgress } from "./read.ts";

/**
 * The exercises in finished workouts, most recently done first, from the shared progress index.
 * When the index is cold it is read at idle, so opening a list never waits for the whole history:
 * the last ones read stay meanwhile, and before the first read (or when not `wanted`) there are
 * none.
 */
export function useDoneExercises(wanted: boolean) {
  const { store, historyVersion } = useAppData();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const cached = wanted ? cachedProgress(store, historyVersion) : null;
  const last = useRef<readonly ExerciseHistory[]>(NO_EXERCISES);
  if (cached) last.current = cached.index.exercises;
  useEffect(() => {
    if (!wanted || cached) return;
    return whenIdle(() => {
      sharedProgress(store, historyVersion);
      refresh();
    });
  }, [store, historyVersion, cached, wanted]);
  return wanted ? last.current : NO_EXERCISES;
}

const NO_EXERCISES: readonly ExerciseHistory[] = [];
