import type { DeviceStore } from "@leve/storage";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { newId } from "./ids.ts";
import { readLiveActivityRest } from "./live-activity-rest";
import { loadSavedRest, saveRest } from "./saved-rest";

// The rest timer lives outside any screen, so it keeps running when the workout is minimised. It
// is device-only and never syncs. Each change is saved on the device (see saved-rest.ts), so a
// rest carries on when iOS ends Leve in the background and it opens again. A rest that ran out
// meanwhile is gone.

export interface Rest {
  endsAt: number;
  totalSeconds: number;
}

interface SetRest extends Rest {
  key: string;
  owner: string;
  source: { workoutId: string; entryId: string; setId: string; completedAt: string };
}

const current = new WeakMap<DeviceStore, SetRest>();
const loaded = new WeakSet<DeviceStore>();
/**
 * Only the first store this launch uses gets back the rest an earlier launch saved. A store opened
 * after it (starting over, or another phone in tests) has its own rests.
 */
let restorable = true;

/** A new launch, for tests: the next store used restores the saved rest again. */
export function relaunchRestTimer(): void {
  restorable = true;
}
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

const isText = (value: unknown): value is string => typeof value === "string";
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** A rest saved by `hold`, or nothing for anything else. */
function parseSavedRest(raw: unknown): SetRest | undefined {
  if (!isText(raw) || raw === "") return;
  let saved: Partial<Record<keyof SetRest, unknown>>;
  try {
    saved = JSON.parse(raw);
  } catch {
    return;
  }
  if (!saved || typeof saved !== "object") return;
  const { endsAt, totalSeconds, key, owner } = saved;
  const source = (saved.source ?? {}) as Partial<Record<keyof SetRest["source"], unknown>>;
  const { workoutId, entryId, setId, completedAt } = source;
  if (!isTime(endsAt) || !isTime(totalSeconds) || totalSeconds <= 0) return;
  if (!isText(key) || !isText(owner)) return;
  if (!isText(workoutId) || !isText(entryId) || !isText(setId) || !isText(completedAt)) return;
  return { endsAt, totalSeconds, key, owner, source: { workoutId, entryId, setId, completedAt } };
}

/**
 * The rest with any change made to it from the Live Activity, which iOS keeps across launches, or
 * nothing if it was skipped there.
 */
function withActivityChange(rest: SetRest): SetRest | undefined {
  const change = readLiveActivityRest(rest.key);
  if (!change) return rest;
  if (change.end === 0) return;
  const totalSeconds = (change.end - change.start) / 1000;
  if (rest.endsAt === change.end && rest.totalSeconds === totalSeconds) return rest;
  return { ...rest, endsAt: change.end, totalSeconds };
}

/**
 * The store's rest, read back from the device the first time unless it has run out, counting
 * lock-screen changes. One that ran out or can't be read is removed. Saving notifies nobody, so
 * it is safe while screens render and read the rest.
 */
function heldRest(store: DeviceStore): SetRest | undefined {
  if (!loaded.has(store)) {
    loaded.add(store);
    if (!restorable) return current.get(store);
    restorable = false;
    const raw = loadSavedRest();
    const saved = parseSavedRest(raw);
    const rest = saved && withActivityChange(saved);
    if (rest && rest.endsAt > Date.now()) {
      current.set(store, rest);
      if (rest !== saved) saveRest(JSON.stringify(rest));
    } else if (raw) saveRest("");
  }
  return current.get(store);
}

/** Sets or ends the store's rest, and saves it for the next launch. */
function hold(store: DeviceStore, rest?: SetRest): void {
  loaded.add(store);
  restorable = false;
  if (rest) current.set(store, rest);
  else current.delete(store);
  saveRest(rest ? JSON.stringify(rest) : "");
}

function restOwner(store: DeviceStore): string {
  const { server, account, lineage } = store.syncState();
  return JSON.stringify([server, account, lineage]);
}

function latestRest(store: DeviceStore): SetRest | undefined {
  const rest = heldRest(store);
  if (!rest) return;
  const owner = restOwner(store);
  if (owner !== rest.owner) {
    // Keep the countdown, but invalidate controls published under the prior sync owner.
    const rebound = { ...rest, owner, key: newId() };
    hold(store, rebound);
    return rebound;
  }
  const updated = withActivityChange(rest);
  if (updated !== rest) hold(store, updated);
  return updated;
}

/** Shortening skips part of the interval. Adding time extends the interval as before. */
export function adjustRest(rest: Rest, seconds: number, now: number): Rest {
  return {
    ...rest,
    endsAt: Math.max(now, rest.endsAt + seconds * 1000),
    totalSeconds: rest.totalSeconds + Math.max(0, seconds),
  };
}

/**
 * The same rest with a new length, counted from when it started. A length it has already passed
 * leaves the rest as it is: the new length applies from the next rest.
 */
export function retimeRest(rest: Rest, seconds: number, now: number): Rest {
  const startedAt = rest.endsAt - rest.totalSeconds * 1000;
  const endsAt = startedAt + seconds * 1000;
  return endsAt > now ? { endsAt, totalSeconds: seconds } : rest;
}

export function restProgress(rest: Rest, now: number) {
  const left = Math.min(rest.totalSeconds * 1000, Math.max(0, rest.endsAt - now));
  return { left, fraction: Math.max(0, 1 - left / (rest.totalSeconds * 1000)) };
}

export const restTimer = {
  refresh: emit,
  /**
   * Saves a change made from the Live Activity while Leve is in the background, without showing
   * it yet, so the saved rest matches it even if iOS ends Leve before it is active again.
   */
  save(store: DeviceStore): void {
    latestRest(store);
  },
  start(store: DeviceStore, workoutId: string, setId: string, seconds: number): void {
    const set = store.get("workout_set", setId)?.content;
    const entryId = set?.workoutExerciseId;
    const completedAt = set?.completedAt;
    if (seconds > 0 && typeof completedAt === "string" && typeof entryId === "string") {
      hold(store, {
        source: { workoutId, entryId, setId, completedAt },
        key: newId(),
        owner: restOwner(store),
        endsAt: Date.now() + seconds * 1000,
        totalSeconds: seconds,
      });
    } else {
      hold(store);
    }
    emit();
  },
  adjust(store: DeviceStore, rest: SetRest, seconds: number): void {
    const latest = latestRest(store);
    if (!latest || latest.source !== rest.source) return;
    hold(store, { ...latest, ...adjustRest(latest, seconds, Date.now()), key: newId() });
    emit();
  },
  /** Gives the running rest a new length (see retimeRest); none ends it. */
  retime(store: DeviceStore, rest: SetRest, seconds: number): void {
    const latest = latestRest(store);
    if (!latest || latest.source !== rest.source) return;
    if (seconds <= 0) hold(store);
    else {
      const retimed = retimeRest(latest, seconds, Date.now());
      if (retimed === latest) return;
      hold(store, { ...latest, ...retimed, key: newId() });
    }
    emit();
  },
  expire(store: DeviceStore, rest: SetRest): boolean {
    if (latestRest(store) !== rest) return false;
    restTimer.skip(store, rest.source.workoutId);
    return true;
  },
  skip(store: DeviceStore, workoutId: string, expected?: SetRest["source"]): void {
    const rest = heldRest(store);
    if (rest?.source.workoutId !== workoutId || (expected && rest.source !== expected)) return;
    hold(store);
    emit();
  },
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function validRest(store: DeviceStore, source: SetRest["source"]) {
  const { workoutId, entryId, setId, completedAt } = source;
  if (store.get("workout", workoutId)?.content?.endedAt !== null) return false;
  if (store.get("workout_exercise", entryId)?.content?.workoutId !== workoutId) return false;
  return store
    .list("workout_set", { parentId: entryId })
    .some((set) => set.id === setId && set.content?.completedAt === completedAt);
}

export function readWorkoutRest(store: DeviceStore, workoutId: string): SetRest | null {
  const rest = latestRest(store);
  return rest?.source.workoutId === workoutId && validRest(store, rest.source) ? rest : null;
}

export function useRest(store: DeviceStore, workoutId: string | undefined, version: number) {
  const snapshot = () => latestRest(store) ?? null;
  const rest = useSyncExternalStore(subscribe, snapshot, snapshot);
  const source = rest?.source;
  // biome-ignore lint/correctness/useExhaustiveDependencies: version changes on data writes, including remote corrections.
  const valid = useMemo(() => {
    return source != null && validRest(store, source);
  }, [source, store, version]);
  useEffect(() => {
    if (source && !valid) restTimer.skip(store, source.workoutId, source);
  }, [source, store, valid]);
  return valid && source?.workoutId === workoutId ? rest : null;
}
