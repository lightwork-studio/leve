import type { WorkoutTree } from "./past-workouts.ts";
import { SET_RECORD_METRICS, type WorkoutRecord } from "./progress.ts";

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

/** The sets of a workout that are logged. */
export function loggedSets(tree: WorkoutTree): ReadonlySet<string> {
  return new Set(
    tree.entries.flatMap(({ sets }) =>
      sets.flatMap((set) => (set.content.completedAt === null ? [] : [set.id])),
    ),
  );
}

/** A workout's records and logged sets when last looked at. */
export interface RecordsSeen {
  records: readonly WorkoutRecord[];
  logged: ReadonlySet<string>;
}

/**
 * The records to pop up for, now that a workout went from `seen` to `records`: the ones a set has
 * just taken by being logged, on the set logged last. Each says what it beat: the best so far,
 * counting an earlier set of this workout that held it. A record passing to a set that was already
 * logged (the set before it undone or removed, a value corrected) shows by its mark alone, and so
 * does a set logged over a minute ago. Null when there is nothing new.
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
    held.map((record) => [`${record.exerciseId}:${record.metric}`, record]),
  );
  let found: { at: number; reached: ReachedRecords } | null = null;
  for (const [setId, list] of recordsBySet(records)) {
    if (seen.logged.has(setId)) continue;
    const fresh = list.filter((record) => !heldKeys.has(recordKey(record)));
    if (!fresh.length) continue;
    for (const { entry, sets } of tree.entries) {
      const set = sets.find(({ id }) => id === setId);
      if (!set) continue;
      const at =
        set.content.completedAt === null ? Number.NaN : Date.parse(set.content.completedAt);
      if (!(now - at <= FRESH_SET_MS && at - now <= FRESH_SET_MS)) break;
      if (found && found.at >= at) break;
      found = {
        at,
        reached: {
          setId,
          exerciseName: entry.content.exerciseName,
          exerciseType: entry.content.exerciseType,
          records: fresh.map((record) => {
            const was = heldValue.get(`${record.exerciseId}:${record.metric}`);
            return was && was.value < record.value ? { ...record, before: was.value } : record;
          }),
        },
      };
      break;
    }
  }
  return found?.reached ?? null;
}
