import type { DeviceStore } from "@leve/storage";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { currentEntryIndex } from "../model/live.ts";
import type { WorkoutTree } from "../model/past-workouts.ts";

interface Selection {
  workoutId: string;
  entryId: string;
  /**
   * A set picked to log next, if the lifter chose one rather than the exercise's next. It holds
   * only while they are on the workout: logging a set or leaving the app drops it.
   */
  setId?: string;
}

const selections = new WeakMap<DeviceStore, Selection>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const choose = (store: DeviceStore, next: Selection) => {
  selections.set(store, next);
  for (const listener of listeners) listener();
};

/** The selected exercise and set of the running workout on this device. */
export function workoutSelection(store: DeviceStore, tree: WorkoutTree | undefined) {
  const selection = selections.get(store);
  const currentIndex = tree ? currentEntryIndex(tree) : 0;
  const mine = tree && selection?.workoutId === tree.workout.id ? selection : undefined;
  const selectedIndex = mine
    ? (tree?.entries.findIndex((entry) => entry.entry.id === mine.entryId) ?? -1)
    : -1;
  const focusExercise = (entryId: string) => {
    if (tree) choose(store, { workoutId: tree.workout.id, entryId });
  };
  const focusSet = (entryId: string, setId: string) => {
    if (tree) choose(store, { workoutId: tree.workout.id, entryId, setId });
  };
  return {
    currentIndex,
    focusIndex: selectedIndex >= 0 ? selectedIndex : currentIndex,
    pickedSetId: selectedIndex >= 0 ? mine?.setId : undefined,
    focusExercise,
    focusSet,
  };
}

/** Whether a set is being edited on the workout screen, which keeps it picked. */
const holds = new WeakMap<DeviceStore, (setId: string) => boolean>();

/** While `editing` says a set is open in an editor, leaving the app keeps it picked. */
export function holdPickWhile(store: DeviceStore, editing: (setId: string) => boolean) {
  holds.set(store, editing);
  return () => {
    if (holds.get(store) === editing) holds.delete(store);
  };
}

/**
 * Forgets a picked set and keeps its exercise selected, so the next set is the next in order. A
 * set still open in an editor stays picked, so the editor and the dock keep showing the same set.
 */
export function dropPickedSet(store: DeviceStore) {
  const selection = selections.get(store);
  if (selection?.setId === undefined || holds.get(store)?.(selection.setId)) return;
  choose(store, { workoutId: selection.workoutId, entryId: selection.entryId });
}

export function useWorkoutSelection(store: DeviceStore, tree: WorkoutTree | undefined) {
  const read = () => selections.get(store);
  useSyncExternalStore(subscribe, read, read);
  // Back from the lock screen or another app, the set to log is the next in order again, as the
  // Live Activity showed it, not one picked before leaving.
  useEffect(() => {
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "background") dropPickedSet(store);
    });
    return () => watch.remove();
  }, [store]);
  return workoutSelection(store, tree);
}
