import { useSyncExternalStore } from "react";
import {
  readDevicePreference,
  subscribeDevicePreferences,
  writeDevicePreference,
} from "./device-preference-store.ts";

// Whether Progress's weekly sets list every muscle on this phone, or only the top ones.
const OPEN = "weeklySetsOpen";

export function readWeeklyOpen(): boolean {
  return readDevicePreference(OPEN) === true;
}

export function useWeeklyOpen(): boolean {
  return useSyncExternalStore(subscribeDevicePreferences, readWeeklyOpen, () => false);
}

export function saveWeeklyOpen(open: boolean): void {
  writeDevicePreference(OPEN, open);
}
