import { useSyncExternalStore } from "react";
import { dayKey } from "../model/time.ts";
import {
  readDevicePreference,
  subscribeDevicePreferences,
  writeDevicePreference,
} from "./device-preference-store.ts";

// Whether this phone has opened a year's review, and the day its reminder was last put off. Both
// stay on this phone: seeing it on one device needn't keep it from surprising you on another.

const seenKey = (year: number) => `wrappedSeen:${year}`;
const SNOOZED = "wrappedSnoozedOn";

export function readWrappedSeen(year: number): boolean {
  return readDevicePreference(seenKey(year)) === true;
}

export function useWrappedSeen(year: number | null): boolean {
  return useSyncExternalStore(
    subscribeDevicePreferences,
    () => (year === null ? false : readWrappedSeen(year)),
    () => false,
  );
}

export function markWrappedSeen(year: number): void {
  if (!readWrappedSeen(year)) writeDevicePreference(seenKey(year), true);
}

function readSnoozed(): string | null {
  const value = readDevicePreference(SNOOZED);
  return typeof value === "string" ? value : null;
}

export function useWrappedSnoozed(): string | null {
  return useSyncExternalStore(subscribeDevicePreferences, readSnoozed, () => null);
}

/** Puts the reminder off until tomorrow. */
export function snoozeWrapped(now: number): void {
  writeDevicePreference(SNOOZED, dayKey(now));
}
