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
  /** Readings this phone is still to save to the health store, once they have a weight. */
  pending: string[];
  /**
   * Readings deleted in Leve since the last pass, which may have left no other trace. Only ever a
   * reason to remove a weight this phone saved, never to save one.
   */
  deleted: string[];
  /** What an earlier version had queued: readings to save and deletions alike (see `sortEarlier`). */
  earlier: string[];
  /**
   * The agents' weights that are settled here: queued once, saved by another phone, or here before
   * this was turned on. So none is saved twice, or again after the person deletes it there.
   */
  agents: string[];
  /** Whether those here when this was turned on have been noted. */
  agentsNoted: boolean;
  /**
   * Readings this phone saved and then took out of the health store, because they were deleted or
   * lost their weight in Leve. One that gets its weight back goes there again, with a version above
   * the one kept here: the health store may still know that of a weight it deleted.
   */
  removed: Removed[];
  /** Readings saved as new in a conflict: a copy goes to the health store if its original did. */
  copies: Copy[];
}

interface Removed {
  id: string;
  version: number;
}

interface Copy {
  from: string;
  to: string;
}

const KEY = "health";

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];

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
      pending: state.deleted ? strings(state.pending) : [],
      deleted: strings(state.deleted),
      earlier: strings(state.deleted ? state.earlier : state.pending),
      agents: strings(state.agents),
      agentsNoted: state.agentsNoted === true,
      removed: Array.isArray(state.removed)
        ? state.removed.filter(
            (one) => typeof one?.id === "string" && typeof one?.version === "number",
          )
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

type Lists = Pick<HealthState, "pending" | "deleted" | "removed">;

/** Changes the lists of readings, unless the state was forgotten meanwhile. */
function change(phone: string, to: (state: HealthState) => Partial<Lists>): void {
  const state = readHealthState();
  if (state?.phone === phone) save({ ...state, ...to(state) });
}

const without = (ids: readonly string[], id: string) => ids.filter((other) => other !== id);
const except = (removed: readonly Removed[], id: string) => removed.filter((one) => one.id !== id);

/** The health store has this reading now, so there is nothing left to save. */
export const savedReading = (phone: string, id: string): void =>
  change(phone, ({ pending, removed }) => ({
    pending: without(pending, id),
    removed: except(removed, id),
  }));

/** This phone took the reading out of the health store. It goes back if it returns in Leve. */
export const removedReading = (phone: string, id: string, version: number): void =>
  change(phone, ({ pending, removed }) => ({
    pending: without(pending, id),
    removed: [...except(removed, id), { id, version }],
  }));

/** Nothing this phone saved is left to remove for a deletion. `trace`: Leve still has its record. */
export const settledDeletion = (phone: string, id: string, trace: boolean): void =>
  change(phone, ({ pending, deleted, removed }) => ({
    deleted: without(deleted, id),
    // Without one, the reading can't return.
    ...(trace ? {} : { pending: without(pending, id), removed: except(removed, id) }),
  }));

/** Notes readings deleted in Leve. */
export const noteDeletions = (phone: string, ids: readonly string[]): void =>
  change(phone, ({ deleted }) => ({ deleted: [...new Set([...deleted, ...ids])] }));

/**
 * Tells what an earlier version had queued apart: the readings Leve still `holds` are to be saved.
 * As in that version, one deleted while this was off that returned before it is on again is, too.
 */
export function sortEarlier(phone: string, holds: (id: string) => boolean): void {
  const state = readHealthState();
  if (state?.phone !== phone || !state.earlier.length) return;
  save({
    ...state,
    earlier: [],
    pending: [...new Set([...state.pending, ...state.earlier.filter(holds)])],
    deleted: [...new Set([...state.deleted, ...state.earlier.filter((id) => !holds(id))])],
  });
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
 * With their weight still `there`, also those this phone took out: two phones that each took out
 * their own would otherwise both leave one that returns to the other.
 */
export function leaveAgentWeights(phone: string, ids: readonly string[], there: boolean): void {
  if (!ids.length) return;
  const state = readHealthState();
  if (state?.phone !== phone) return;
  const theirs = new Set(ids);
  const agents = [...new Set([...state.agents, ...ids])];
  const pending = state.pending.filter((id) => !theirs.has(id));
  const removed = there ? state.removed.filter(({ id }) => !theirs.has(id)) : state.removed;
  if (
    agents.length > state.agents.length ||
    pending.length < state.pending.length ||
    removed.length < state.removed.length
  )
    save({ ...state, agents, pending, removed });
}

/**
 * Puts the copies of readings the health store has, or is still to get, in their place: the copy is
 * to be saved, and the original removed if Leve lacks it. One step, so neither happens alone.
 */
export function placeCopies(phone: string, inStore: (id: string) => boolean): void {
  const state = readHealthState();
  if (state?.phone !== phone || !state.copies.length) return;
  const pending = new Set(state.pending);
  const deleted = new Set(state.deleted);
  // In order: a copy can itself have been copied.
  for (const { from, to } of state.copies)
    if (inStore(from) || pending.has(from) || state.removed.some(({ id }) => id === from)) {
      pending.add(to);
      deleted.add(from);
    }
  save({ ...state, pending: [...pending], deleted: [...deleted], copies: [] });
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
    deleted: state?.deleted ?? [],
    earlier: state?.earlier ?? [],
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
  if (recorded !== undefined && state.on)
    save({ ...state, pending: [...without(state.pending, recorded), recorded] });
  if (deleted !== undefined) noteDeletions(state.phone, [deleted]);
  if (copied) save({ ...state, copies: [...state.copies, copied] });
  if (!state.on) return;
  for (const listener of listeners) listener();
}
