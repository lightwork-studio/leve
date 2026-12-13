import { useSyncExternalStore } from "react";
import { AVERAGE_WINDOWS, type AverageWindow } from "../model/muscle-weeks.ts";
import {
  readDevicePreference,
  subscribeDevicePreferences,
  writeDevicePreference,
} from "./device-preference-store.ts";

// How Progress's weekly sets were left on this phone: the average they compare with, and whether
// every muscle is listed or only the top ones.
const WINDOW = "weeklySetsWindow";
const OPEN = "weeklySetsOpen";
const DEFAULT_WINDOW: AverageWindow = 13;

export function readWeeklyWindow(): AverageWindow {
  const value = readDevicePreference(WINDOW);
  return AVERAGE_WINDOWS.find((window) => String(window) === value) ?? DEFAULT_WINDOW;
}

export function useWeeklyWindow(): AverageWindow {
  return useSyncExternalStore(subscribeDevicePreferences, readWeeklyWindow, () => DEFAULT_WINDOW);
}

export function saveWeeklyWindow(window: AverageWindow): void {
  writeDevicePreference(WINDOW, String(window));
}

export function readWeeklyOpen(): boolean {
  return readDevicePreference(OPEN) === true;
}

export function useWeeklyOpen(): boolean {
  return useSyncExternalStore(subscribeDevicePreferences, readWeeklyOpen, () => false);
}

export function saveWeeklyOpen(open: boolean): void {
  writeDevicePreference(OPEN, open);
}
