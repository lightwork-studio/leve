import { useSyncExternalStore } from "react";
import {
  readDevicePreference,
  subscribeDevicePreferences,
  writeDevicePreference,
} from "./device-preference-store.ts";

// Whether Progress's muscle card lists every trained muscle on this phone, or only the top ones.
const OPEN = "muscleCardOpen";

export function readMuscleCardOpen(): boolean {
  return readDevicePreference(OPEN) === true;
}

export function useMuscleCardOpen(): boolean {
  return useSyncExternalStore(subscribeDevicePreferences, readMuscleCardOpen, () => false);
}

export function saveMuscleCardOpen(open: boolean): void {
  writeDevicePreference(OPEN, open);
}
