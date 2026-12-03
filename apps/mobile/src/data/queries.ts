import type { DeviceStore } from "@leve/storage";
import { useNavigation } from "expo-router";
import { useEffect, useMemo, useReducer, useRef } from "react";
import type { WorkoutTree } from "../model/past-workouts.ts";
import {
  type HeldRecords,
  heldRecords,
  recordsByWorkout,
  type WorkoutRecord,
} from "../model/progress.ts";
import type { WeekBarMode } from "../model/week-bar.ts";
import { whenIdle } from "../ui/when-idle.ts";
import { useAppData } from "./app-data.tsx";
import {
  cachedProgress,
  historyData,
  lastTime,
  liveData,
  liveWorkoutRecords,
  type ProgressData,
  readAllWorkoutTrees,
  readSettings,
  sharedProgress,
  trainData,
  weekBarData,
  workoutDetail,
} from "./read.ts";
import { heldSet } from "./set-removal.ts";

/**
 * Like useMemo, but a screen out of sight (a tab under the live workout, say) keeps what it last
 * showed instead of reading again on every change; it catches up when it is shown again.
 */
function useWhileFocused<T>(compute: () => T, deps: readonly unknown[]): T {
  const navigation = useNavigation();
  const last = useRef<{ deps: readonly unknown[]; value: T } | null>(null);
  const latest = useRef(deps);
  latest.current = deps;
  const stale = (now: readonly unknown[]) => {
    const current = last.current;
    return !current || now.some((dep, i) => !Object.is(dep, current.deps[i]));
  };
  // Focus is followed in a ref, not state: re-rendering the whole screen on every tab switch is
  // what this avoids. Coming back renders again only if something changed while out of sight. A
  // screen built ahead of time (a preloaded tab) learns it is out of sight once mounted.
  const focused = useRef(true);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stale only reads refs.
  useEffect(() => {
    focused.current = navigation.isFocused();
    const stopFocus = navigation.addListener("focus", () => {
      focused.current = true;
      if (stale(latest.current)) refresh();
    });
    const stopBlur = navigation.addListener("blur", () => {
      focused.current = false;
    });
    return () => {
      stopFocus();
      stopBlur();
    };
  }, [navigation]);
  if (!last.current || (stale(deps) && focused.current)) {
    last.current = { deps, value: compute() };
  }
  return last.current.value;
}

export function useTrain(now: number) {
  const { store, version } = useAppData();
  return useWhileFocused(() => trainData(store, now), [store, version, now]);
}

export function useHistory() {
  const { store, historyVersion } = useAppData();
  return useWhileFocused(() => historyData(store), [store, historyVersion]);
}

/** The previous session of the same routine, for the saved summary's comparison. */
export function useLastTime(workoutId: string) {
  const { store, version } = useAppData();
  // biome-ignore lint/correctness/useExhaustiveDependencies: version marks every data change.
  return useMemo(() => lastTime(store, workoutId), [store, version, workoutId]);
}

export function useWorkoutDetail(workoutId: string) {
  const { store, version } = useAppData();
  // biome-ignore lint/correctness/useExhaustiveDependencies: version marks every data change.
  return useMemo(() => workoutDetail(store, workoutId), [store, version, workoutId]);
}

const NO_RECORDS: HeldRecords = { records: [], firsts: new Set() };

/**
 * The records a finished workout set, judged against every workout before it. They come from the
 * shared progress index: when it is current they show at once, and when it is cold (just after an
 * edit, say) the last known records stay up while the index is read again at idle, so an edit
 * never waits for a whole-history read. `firsts` names the exercises with no session before this
 * one, whose records are all firsts. A workout still in progress (`ended` false) holds none, and
 * reads nothing.
 */
export function useWorkoutRecords(workoutId: string, ended = true): HeldRecords {
  const { store, historyVersion } = useAppData();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const cached = cachedProgress(store, historyVersion);
  const held = useRef<{ workoutId: string; version: number; held: HeldRecords } | null>(null);
  if (
    cached &&
    (held.current?.workoutId !== workoutId || held.current.version !== historyVersion)
  ) {
    const found = heldRecords(cached.index, workoutId);
    held.current = {
      workoutId,
      version: historyVersion,
      held: found.records.length ? found : NO_RECORDS,
    };
  }
  useEffect(() => {
    if (cached || !ended) return;
    return whenIdle(() => {
      sharedProgress(store, historyVersion);
      refresh();
    });
  }, [store, historyVersion, cached, ended]);
  return ended && held.current?.workoutId === workoutId ? held.current.held : NO_RECORDS;
}

/**
 * The records the workout in progress holds so far, worked out again as each set is logged. They
 * are judged against the shared progress index, which logging a set leaves current. When it goes
 * cold (a sync pull, say) the last index read stays in use while it is read again at idle, so the
 * marks don't drop out; only before the first read (the workout just opened) is this null, so the
 * screen can tell "not known yet" from "no records".
 */
export function useLiveRecords(tree: WorkoutTree | undefined): readonly WorkoutRecord[] | null {
  const { store, historyVersion } = useAppData();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const cached = cachedProgress(store, historyVersion);
  const last = useRef<{ store: DeviceStore; progress: ProgressData } | null>(null);
  if (cached) last.current = { store, progress: cached };
  const progress = last.current?.store === store ? last.current.progress : null;
  const open = !!tree;
  useEffect(() => {
    if (cached || !open) return;
    return whenIdle(() => {
      sharedProgress(store, historyVersion);
      refresh();
    });
  }, [store, historyVersion, cached, open]);
  return useMemo(
    () => (progress && tree ? liveWorkoutRecords(store, progress, tree) : null),
    [store, progress, tree],
  );
}

// The full workout, mini-player and Live Activity can hand off the same snapshot.
const liveCache = new WeakMap<
  DeviceStore,
  { version: number; removal: ReturnType<typeof heldSet>; data: ReturnType<typeof liveData> }
>();

export function useLive() {
  const { store, version } = useAppData();
  const cached = liveCache.get(store);
  // Settling Undo can release a held set even when its deletion is refused.
  const removal = heldSet(store);
  if (cached?.version === version && cached.removal === removal) return cached.data;
  const data = liveData(store);
  liveCache.set(store, { version, removal, data });
  return data;
}

const pastWorkoutsCache = new WeakMap<
  DeviceStore,
  { historyVersion: number; data: ReturnType<typeof readAllWorkoutTrees> }
>();

/** Use current history if another view has already read it. Defer a cold read if needed. */
export function usePastWorkouts(allowRead: boolean) {
  const { store, historyVersion } = useAppData();
  const cached = pastWorkoutsCache.get(store);
  if (cached?.historyVersion === historyVersion) return cached.data;
  if (!allowRead) return null;
  const data = readAllWorkoutTrees(store);
  pastWorkoutsCache.set(store, { historyVersion, data });
  return data;
}

/**
 * The progress data, for the tab and the screens pushed from it. Out of sight (under the live
 * workout, say) they keep what they showed rather than reading the whole history on every set.
 */
export function useProgress() {
  const { store, historyVersion } = useAppData();
  return useWhileFocused(() => sharedProgress(store, historyVersion), [store, historyVersion]);
}

/**
 * The week bar over the tabs, read again when finished workouts change or the day does. Train's
 * records and Progress's strength estimates share the progress index. If the index is cold,
 * refresh at idle so the bar doesn't make edits wait for a whole-history read.
 */
export function useWeekBar(today: number, mode: WeekBarMode) {
  const { store, historyVersion } = useAppData();
  const navigation = useNavigation();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  // Coming back to the tabs looks again, for changes made on a screen over them.
  const [returns, returned] = useReducer((n: number) => n + 1, 0);
  useEffect(() => navigation.addListener("focus", returned), [navigation]);
  const cached = mode === "history" ? null : cachedProgress(store, historyVersion);
  const held = useRef<ReadonlyMap<string, readonly { exerciseId: string }[]> | null>(null);
  // Train marks the days with records; Progress, the lifts that set them.
  if (cached) held.current = recordsByWorkout(cached.index);
  // biome-ignore lint/correctness/useExhaustiveDependencies: returns marks a return to the tabs.
  useEffect(() => {
    if (mode === "history" || !navigation.isFocused() || cached) return;
    return whenIdle(() => {
      sharedProgress(store, historyVersion);
      refresh();
    });
  }, [store, historyVersion, mode, navigation, returns, cached]);
  return useWhileFocused(
    () =>
      weekBarData(
        store,
        today,
        held.current,
        mode === "progress" ? cached?.index.exercises : undefined,
      ),
    [store, historyVersion, today, cached, mode],
  );
}

export function useSettings() {
  const { store, version } = useAppData();
  // biome-ignore lint/correctness/useExhaustiveDependencies: version marks every data change.
  return useMemo(() => readSettings(store), [store, version]);
}
