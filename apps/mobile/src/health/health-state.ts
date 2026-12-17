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
  /**
   * The agents' weights that are settled here: queued once, saved by another phone, or here before
   * this was turned on. So none is saved twice, or again after the person deletes it there.
   */
  agents: string[];
  /** Whether those here when this was turned on have been noted. */
  agentsNoted: boolean;
  /**
   * The readings this phone took out of the health store, or no longer had to save, because they
   * were deleted or lost their weight in Leve. One that gets its weight back goes there again.
   */
  removed: string[];
  /** Readings saved as new in a conflict: a copy goes to the health store if its original did. */
  copies: Copy[];
}

interface Copy {
  from: string;
  to: string;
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
      agents: Array.isArray(state.agents)
        ? state.agents.filter((id): id is string => typeof id === "string")
        : [],
      agentsNoted: state.agentsNoted === true,
      removed: Array.isArray(state.removed)
        ? state.removed.filter((id): id is string => typeof id === "string")
        : [],
      copies: Array.isArray(state.copies)
        ? state.copies.filter(
            (copy) => typeof copy?.from === "string" && typeof copy?.to === "string",
          )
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

/**
 * Forgets a reading the health store has heard about, unless the state was forgotten meanwhile.
 * `removed`: it isn't there any more because of Leve (see `HealthState.removed`).
 */
export function passedOn(phone: string, id: string, removed = false): void {
  const state = readHealthState();
  if (state?.phone !== phone) return;
  const others = (ids: string[]) => ids.filter((other) => other !== id);
  save({
    ...state,
    pending: others(state.pending),
    removed: removed ? [...others(state.removed), id] : others(state.removed),
  });
}

/** Queues readings the health store is to hear about, unless the state was forgotten meanwhile. */
export function queueReadings(phone: string, ids: readonly string[]): void {
  const state = readHealthState();
  if (state?.phone === phone && ids.length)
    save({ ...state, pending: [...new Set([...state.pending, ...ids])] });
}

/**
 * Queues the agents' weights that arrived since the last pass for the health store. The first pass
 * after turning this on only notes the ones already here. One step, so none is noted and not queued.
 */
export function queueAgentWeights(ids: readonly string[]): void {
  const state = readHealthState();
  if (!state?.on) return;
  const settled = new Set(state.agents);
  const arrived = ids.filter((id) => !settled.has(id));
  if (state.agentsNoted && !arrived.length) return;
  save({
    ...state,
    agents: [...state.agents, ...arrived],
    agentsNoted: true,
    pending: state.agentsNoted ? [...state.pending, ...arrived] : state.pending,
  });
}

/**
 * Leaves agents' weights to the phone that saved them, whether they have arrived here yet or not.
 * One not `live` stays queued: this phone may have saved it as well, and then removes its own.
 */
export function leaveAgentWeights(
  phone: string,
  ids: readonly string[],
  live: (id: string) => boolean,
): void {
  const state = readHealthState();
  if (state?.phone !== phone) return;
  const theirs = new Set(ids);
  const agents = [...new Set([...state.agents, ...theirs])];
  const pending = state.pending.filter((id) => !theirs.has(id) || !live(id));
  if (agents.length > state.agents.length || pending.length < state.pending.length)
    save({ ...state, agents, pending });
}

/**
 * Puts the copies of readings the health store has, or is still to get, in their place: the
 * original is to be removed there and the copy saved. One step, so neither happens alone.
 */
export function placeCopies(phone: string, inStore: (id: string) => boolean): void {
  const state = readHealthState();
  if (state?.phone !== phone || !state.copies.length) return;
  const pending = [...state.pending];
  // In order: a copy can itself have been copied.
  for (const { from, to } of state.copies)
    if (inStore(from) || pending.includes(from)) pending.push(from, to);
  save({ ...state, pending: [...new Set(pending)], copies: [] });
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
    // Kept for what was deleted since. Without `oldest`, everything is read again as well.
    anchor: state?.anchor ?? null,
    oldest: null,
    reading: newId(),
    pending: state?.pending ?? [],
    agents: state?.agents ?? [],
    // What came while this was off stays out, like weights typed then.
    agentsNoted: false,
    removed: state?.removed ?? [],
    copies: state?.copies ?? [],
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

/** Runs `listener` when readings may have changed in Leve, here or through sync, while this is on. */
export function onBodyweightEdit(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Tells the health store's sync about an edit in Leve, with the id of a reading that was recorded
 * or deleted, or both ids of one saved as new. Deletions and copies are noted while this is off
 * too: the records may leave no trace of them, and what Leve saved changes once this is on again.
 */
export function bodyweightEdited({
  recorded,
  deleted,
  copied,
}: {
  recorded?: string;
  deleted?: string;
  copied?: Copy;
} = {}) {
  const state = readHealthState();
  if (!state) return;
  const id = state.on ? (recorded ?? deleted) : deleted;
  if (id !== undefined) save({ ...state, pending: [...state.pending, id] });
  if (copied) save({ ...state, copies: [...state.copies, copied] });
  if (!state.on) return;
  for (const listener of listeners) listener();
}
