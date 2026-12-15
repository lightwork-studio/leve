import { useSyncExternalStore } from "react";
import {
  hasUnsavedDevicePreference,
  readDevicePreference,
  subscribeDevicePreferences,
  writeDevicePreference,
} from "../data/device-preference-store.ts";
import { newId } from "../data/ids.ts";
// Without an extension, so iPhones get the version that uses the keychain.
import { dropPhoneMark, keepPhoneMark, readPhoneMark } from "./phone-mark";

/** What this phone remembers about syncing with its health store. Never synced. */
export interface HealthState {
  on: boolean;
  /**
   * Marks the weights this phone saved to the health store, so it keeps only those up to date.
   * Made with the data on this phone and forgotten with it (see phone-mark.ios.ts).
   */
  phone: string;
  /** Where reading the health store left off, or null to read all of it. */
  anchor: string | null;
  /** When the oldest weight Leve could see at that point was taken (see `readChanges`). */
  oldest: number | null;
  /** New each time this is turned on, so a pass from before can't move the anchor. */
  reading: string;
  /** Readings recorded or deleted in Leve that the health store is still to hear about. */
  pending: string[];
}

const KEY = "health";

function parse(value: unknown): HealthState | null {
  if (typeof value !== "string" || value === "") return null;
  try {
    const state = JSON.parse(value) as Partial<HealthState> | null;
    if (!state || typeof state.phone !== "string" || typeof state.reading !== "string") return null;
    return {
      on: state.on === true,
      phone: state.phone,
      anchor: typeof state.anchor === "string" ? state.anchor : null,
      oldest: typeof state.oldest === "number" ? state.oldest : null,
      reading: state.reading,
      pending: Array.isArray(state.pending)
        ? state.pending.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch {
    return null;
  }
}

const stored = () => parse(readDevicePreference(KEY));

/** Null until it is first turned on, and when what is stored came from another phone's backup. */
export function readHealthState(): HealthState | null {
  const state = stored();
  return state && state.phone === readPhoneMark() ? state : null;
}

/** Whether another phone's backup had it on, so it has to be turned on again here. */
export const wasOnElsewhere = (): boolean => !!stored()?.on && readHealthState() === null;

const save = (state: HealthState) => writeDevicePreference(KEY, JSON.stringify(state));

/** Forgets a reading the health store has heard about, unless the state was forgotten meanwhile. */
export function passedOn(phone: string, id: string): void {
  const state = readHealthState();
  if (state?.phone === phone)
    save({ ...state, pending: state.pending.filter((waiting) => waiting !== id) });
}

/** Notes how far `reading` got, unless another began meanwhile. */
export function keepAnchor(reading: string, anchor: string, oldest: number): void {
  const state = readHealthState();
  if (state?.reading === reading) save({ ...state, anchor, oldest });
}

/**
 * Turns it on, reading the whole health store again: access may have been given since. Throws when
 * the phone can't keep that it is on.
 */
export function turnOnHealth(): void {
  const state = readHealthState();
  const phone = state?.phone ?? newId();
  if (!state) keepPhoneMark(phone);
  save({
    on: true,
    phone,
    anchor: null,
    oldest: null,
    reading: newId(),
    pending: state?.pending ?? [],
  });
}

/** Whether that will survive a restart. */
export function turnOffHealth(): boolean {
  const state = readHealthState();
  if (state) save({ ...state, on: false });
  return !hasUnsavedDevicePreference(KEY);
}

/**
 * Called before this phone's data is deleted or replaced. Health stays off until the person turns
 * it on again, so their readings don't come straight back, or go to whoever signs in next.
 */
export function forgetHealth(): void {
  if (!stored()) return;
  writeDevicePreference(KEY, "");
  // Either alone turns it off, so a phone too full to save one still starts again without it.
  dropPhoneMark();
}

export function useHealthOn(): boolean {
  return useSyncExternalStore(
    subscribeDevicePreferences,
    () => readHealthState()?.on ?? false,
    () => false,
  );
}

const listeners = new Set<() => void>();

/** Runs `listener` when a reading was recorded, changed or deleted in Leve while this is on. */
export function onBodyweightEdit(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Tells the health store's sync about an edit in Leve, with the id of a reading that was recorded
 * or deleted. A deletion is noted while this is off too: the record may leave no trace of it, and
 * what Leve saved for it goes once this is on again.
 */
export function bodyweightEdited({
  recorded,
  deleted,
}: {
  recorded?: string;
  deleted?: string;
} = {}) {
  const state = readHealthState();
  if (!state) return;
  const id = state.on ? (recorded ?? deleted) : deleted;
  if (id !== undefined) save({ ...state, pending: [...state.pending, id] });
  if (!state.on) return;
  for (const listener of listeners) listener();
}
