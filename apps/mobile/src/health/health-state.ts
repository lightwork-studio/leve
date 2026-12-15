import { useSyncExternalStore } from "react";
import {
  readDevicePreference,
  subscribeDevicePreferences,
  writeDevicePreference,
} from "../data/device-preference-store.ts";
import { newId } from "../data/ids.ts";

/** What this phone remembers about syncing with its health store. Never synced. */
export interface HealthState {
  on: boolean;
  /**
   * Marks the weights this phone saved to the health store, so it keeps only those up to date.
   * Made with the data on this phone and forgotten with it.
   */
  phone: string;
  /**
   * Names the reading of the health store that began when this was turned on. The store keeps how
   * far it got under this name; turning this on again starts a new one, from the beginning.
   */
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
      reading: state.reading,
      pending: Array.isArray(state.pending)
        ? state.pending.filter((id): id is string => typeof id === "string")
        : [],
    };
  } catch {
    return null;
  }
}

/** Null until it is first turned on. */
export const readHealthState = (): HealthState | null => parse(readDevicePreference(KEY));

const save = (state: HealthState) => writeDevicePreference(KEY, JSON.stringify(state));

/** Forgets a reading the health store has heard about, unless the state was forgotten meanwhile. */
export function passedOn(phone: string, id: string): void {
  const state = readHealthState();
  if (state?.phone === phone)
    save({ ...state, pending: state.pending.filter((waiting) => waiting !== id) });
}

/** Turns it on, reading the whole health store again: access may have been given since. */
export function turnOnHealth(): void {
  const state = readHealthState();
  save({
    on: true,
    phone: state?.phone ?? newId(),
    reading: newId(),
    pending: state?.pending ?? [],
  });
}

export function turnOffHealth(): void {
  const state = readHealthState();
  if (state) save({ ...state, on: false });
}

/**
 * Called before this phone's data is deleted or replaced. Health stays off until the person turns
 * it on again, so their readings don't come straight back, or go to whoever signs in next.
 */
export function forgetHealth(): void {
  if (readHealthState()) writeDevicePreference(KEY, "");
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
