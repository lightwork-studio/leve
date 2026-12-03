import type { WorkoutTree } from "./past-workouts.ts";
import { beats, SET_RECORD_METRICS, type WorkoutRecord } from "./progress.ts";

/** Which set holds a record, and in what. */
export const recordKey = (record: WorkoutRecord) => `${record.setId}:${record.metric}`;

/** The records the sets of a live workout hold, by set id, in the order records are listed. */
export function recordsBySet(records: readonly WorkoutRecord[]) {
  const bySet = new Map<string, WorkoutRecord[]>();
  for (const record of records) {
    if (record.setId) bySet.set(record.setId, [...(bySet.get(record.setId) ?? []), record]);
  }
  for (const list of bySet.values()) {
    list.sort(
      (a, b) => SET_RECORD_METRICS.indexOf(a.metric) - SET_RECORD_METRICS.indexOf(b.metric),
    );
  }
  return bySet;
}

/** How recently a set has to have been logged for the records it takes to pop up. */
export const FRESH_SET_MS = 60_000;

/** A set that just took one or more records, for the pop-up. */
export interface ReachedRecords {
  setId: string;
  exerciseName: string;
  exerciseType: string;
  records: WorkoutRecord[];
}

/**
 * Every set of a workout seen logged so far, with when it was logged: `before` with the sets
 * logged in `tree` added. A set that goes out of sight (removed, while Undo can still bring it
 * back) stays, so it isn't news when it comes back; one logged again gets its new time.
 */
export function loggedSets(
  tree: WorkoutTree,
  before: ReadonlyMap<string, string> = new Map(),
): ReadonlyMap<string, string> {
  const logged = new Map(before);
  for (const { sets } of tree.entries) {
    for (const set of sets) {
      if (set.content.completedAt !== null) logged.set(set.id, set.content.completedAt);
    }
  }
  return logged;
}

/** A workout's records when last looked at, and every set seen logged (see `loggedSets`). */
export interface RecordsSeen {
  records: readonly WorkoutRecord[];
  logged: ReadonlyMap<string, string>;
}

/**
 * The records to pop up for, now that a workout went from `seen` to `records`: the ones a set has
 * just taken by being logged, on the set logged last. Each says what it beat: the best so far,
 * counting an earlier set of this workout that held it. Only a record that set beats pops up: one
 * that passes to it on a tie (it comes earlier in the list than the set holding it), or to a set
 * seen logged before (the set holding it undone, a removed set brought back, a value corrected),
 * shows by its mark alone, and so does a set logged over a minute ago. Null when there is nothing
 * new.
 */
export function justReached(
  seen: RecordsSeen,
  records: readonly WorkoutRecord[],
  tree: WorkoutTree,
  now: number,
): ReachedRecords | null {
  const held = seen.records;
  const heldKeys = new Set(held.flatMap((record) => (record.setId ? [recordKey(record)] : [])));
  const heldValue = new Map(
    held.map((record) => [`${record.exerciseId}:${record.metric}`, record.value]),
  );
  let found: { at: number; reached: ReachedRecords } | null = null;
  for (const [setId, list] of recordsBySet(records)) {
    const fresh = list.flatMap((record) => {
      if (heldKeys.has(recordKey(record))) return [];
      const was = heldValue.get(`${record.exerciseId}:${record.metric}`);
      if (was === undefined) return [record];
      return beats(record.value, was) ? [{ ...record, before: was }] : [];
    });
    if (!fresh.length) continue;
    for (const { entry, sets } of tree.entries) {
      const set = sets.find(({ id }) => id === setId);
      if (!set) continue;
      const { completedAt } = set.content;
      if (completedAt === null || seen.logged.get(setId) === completedAt) break;
      const at = Date.parse(completedAt);
      if (!(now - at <= FRESH_SET_MS && at - now <= FRESH_SET_MS)) break;
      if (found && found.at >= at) break;
      found = {
        at,
        reached: {
          setId,
          exerciseName: entry.content.exerciseName,
          exerciseType: entry.content.exerciseType,
          records: fresh,
        },
      };
      break;
    }
  }
  return found?.reached ?? null;
}

/**
 * A pop-up as its set stands now, so a value corrected while it shows doesn't linger: each record
 * takes the value the set holds now and keeps what it beat. Null once the set holds none of them.
 */
export function currentPop(
  reached: ReachedRecords,
  held: readonly WorkoutRecord[] | undefined,
): ReachedRecords | null {
  const records = reached.records.flatMap((record) => {
    const now = held?.find((one) => one.metric === record.metric);
    return now ? [{ ...record, value: now.value }] : [];
  });
  return records.length ? { ...reached, records } : null;
}
