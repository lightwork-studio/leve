import { describe, expect, it } from "vitest";
import type { WorkoutTree } from "../src/model/past-workouts.ts";
import { buildProgress, liveRecords, recordsByWorkout } from "../src/model/progress.ts";
import {
  currentPop,
  FRESH_SET_MS,
  justReached,
  loggedSets,
  recordsBySet,
} from "../src/model/record-pop.ts";
import type { WorkoutSet } from "../src/model/types.ts";

// Expected values are worked out by hand from the sets, not with the app's own helpers.

type SetSpec = { kg?: number; reps?: number; seconds?: number; warmup?: boolean; at?: number };
type EntrySpec = { exerciseId: string; type?: string; sets: SetSpec[] };

const NOW = new Date(2026, 11, 3, 18, 30).getTime();

function tree(id: string, day: number, entries: EntrySpec[], live = false): WorkoutTree {
  const start = new Date(2026, 11, day, 18).getTime();
  return {
    workout: {
      id,
      content: {
        title: `Day ${day}`,
        startedAt: new Date(start).toISOString(),
        endedAt: live ? null : new Date(start + 3_600_000).toISOString(),
        routineId: null,
      },
    },
    entries: entries.map((e, i) => {
      const entryId = `${id}-e${i}`;
      return {
        entry: {
          id: entryId,
          content: {
            workoutId: id,
            exerciseId: e.exerciseId,
            exerciseName: e.exerciseId,
            exerciseType: e.type ?? "weight_reps",
            position: i + 1,
            supersetId: null,
            restSeconds: 120,
            doubleDumbbellVolume: false,
          },
        },
        sets: e.sets.map((s, j) => ({
          id: `${entryId}-s${j}`,
          content: {
            workoutExerciseId: entryId,
            position: j + 1,
            type: s.warmup ? "warmup" : "normal",
            weightKg: s.kg ?? null,
            reps: s.reps ?? null,
            distanceMeters: null,
            durationSeconds: s.seconds ?? null,
            count: null,
            rpe: null,
            // A set without `at` is planned, not logged yet.
            completedAt: s.at === undefined ? null : new Date(s.at).toISOString(),
          } satisfies WorkoutSet,
        })),
      };
    }),
  };
}

const options = { countWarmups: false, bodyweightAt: () => 80, usesBodyweight: () => false };
const brief = (records: ReturnType<typeof liveRecords>) =>
  records.map((r) => [r.exerciseId, r.metric, Number(r.value.toFixed(2)), r.before, r.setId]);

// Bench: best so far 100 kg × 5 (1RM 116.67) on day 1, 90 kg × 10 (1RM 120) on day 2.
const day1 = tree("d1", 1, [
  { exerciseId: "bench", sets: [{ kg: 100, reps: 5, at: 0 }] },
  { exerciseId: "plank", type: "duration", sets: [{ seconds: 60, at: 0 }] },
]);
const day2 = tree("d2", 2, [{ exerciseId: "bench", sets: [{ kg: 90, reps: 10, at: 0 }] }]);

describe("records in a workout still in progress", () => {
  const index = buildProgress([day1, day2], options);
  const records = (live: WorkoutTree) =>
    brief(liveRecords(index, live, { countWarmups: false, bodyweightKg: 80 }));

  it("marks a logged set that beats every earlier session, and not one that ties", () => {
    const live = tree(
      "live",
      3,
      [
        {
          exerciseId: "bench",
          sets: [
            // A tie with day 1 is not a record.
            { kg: 100, reps: 5, at: NOW },
            // 102.5 kg beats 100; 102.5 × (1 + 3/30) = 112.75 doesn't beat 120.
            { kg: 102.5, reps: 3, at: NOW },
          ],
        },
      ],
      true,
    );
    expect(records(live)).toEqual([["bench", "heaviest", 102.5, 100, "live-e0-s1"]]);
  });

  it("hands a record on to a heavier set logged later, as the saved workout will", () => {
    const live = tree(
      "live",
      3,
      [
        {
          exerciseId: "bench",
          sets: [
            { kg: 102.5, reps: 3, at: NOW },
            // 105 × 4: 1RM 105 × (1 + 4/30) = 119 (not 120); 11 reps beats 10.
            { kg: 105, reps: 4, at: NOW },
            { kg: 60, reps: 11, at: NOW },
          ],
        },
      ],
      true,
    );
    expect(records(live)).toEqual([
      ["bench", "heaviest", 105, 100, "live-e0-s1"],
      ["bench", "mostReps", 11, 10, "live-e0-s2"],
    ]);
    // Saved, the workout holds the same set records.
    const saved = {
      ...live,
      workout: {
        ...live.workout,
        content: { ...live.workout.content, endedAt: new Date(NOW).toISOString() },
      },
    };
    const held = recordsByWorkout(buildProgress([day1, day2, saved], options)).get("live") ?? [];
    for (const record of records(live)) {
      expect(held.map((r) => [r.metric, r.setId])).toContainEqual([record[1], record[4]]);
    }
  });

  it("credits the heaviest weight to a set with reps, not to a failed attempt before it", () => {
    const sets = [
      // A failed attempt: a weight lifted for no reps isn't a lift.
      { kg: 120, reps: 0, at: NOW },
      // 105 beats 100; 1RM 105 × (1 + 5/30) = 122.5 beats 120.
      { kg: 105, reps: 5, at: NOW },
    ];
    const live = tree("live", 3, [{ exerciseId: "bench", sets }], true);
    expect(records(live)).toEqual([
      ["bench", "heaviest", 105, 100, "live-e0-s1"],
      ["bench", "oneRepMax", 122.5, 120, "live-e0-s1"],
    ]);
    // Saved, the workout credits the same set.
    const saved = tree("saved", 3, [{ exerciseId: "bench", sets }]);
    const held = recordsByWorkout(buildProgress([day1, day2, saved], options)).get("saved") ?? [];
    expect(held.find((r) => r.metric === "heaviest")?.setId).toBe("saved-e0-s1");
  });

  it("leaves out planned sets, warm-ups, new exercises and metrics with nothing to beat", () => {
    const live = tree(
      "live",
      3,
      [
        {
          exerciseId: "bench",
          sets: [
            // Not logged yet.
            { kg: 140, reps: 5 },
            // A warm-up doesn't count while warm-ups don't count toward totals.
            { kg: 120, reps: 1, warmup: true, at: NOW },
          ],
        },
        // Never done before: every set would be a first.
        { exerciseId: "curl", sets: [{ kg: 20, reps: 12, at: NOW }] },
        // 90 seconds beats day 1's 60.
        { exerciseId: "plank", type: "duration", sets: [{ seconds: 90, at: NOW }] },
      ],
      true,
    );
    expect(records(live)).toEqual([["plank", "longestDuration", 90, 60, "live-e2-s0"]]);
  });

  it("judges an exercise done twice in the workout as one session", () => {
    const live = tree(
      "live",
      3,
      [
        { exerciseId: "bench", sets: [{ kg: 105, reps: 2, at: NOW }] },
        { exerciseId: "bench", sets: [{ kg: 107.5, reps: 1, at: NOW }] },
      ],
      true,
    );
    expect(records(live)).toEqual([["bench", "heaviest", 107.5, 100, "live-e1-s0"]]);
  });

  it("only beats sessions from before the workout started", () => {
    // A heavier session saved after this workout started (from another phone, say) isn't beaten.
    const later = tree("d4", 4, [{ exerciseId: "bench", sets: [{ kg: 150, reps: 1, at: 0 }] }]);
    const withLater = buildProgress([day1, day2, later], options);
    const live = tree(
      "live",
      3,
      [{ exerciseId: "bench", sets: [{ kg: 102.5, reps: 1, at: NOW }] }],
      true,
    );
    expect(brief(liveRecords(withLater, live, { countWarmups: false, bodyweightKg: 80 }))).toEqual([
      ["bench", "heaviest", 102.5, 100, "live-e0-s0"],
    ]);
  });
});

describe("which records pop up", () => {
  const index = buildProgress([day1, day2], options);
  const live = (sets: SetSpec[]) => tree("live", 3, [{ exerciseId: "bench", sets }], true);
  const recordsOf = (t: WorkoutTree) =>
    liveRecords(index, t, { countWarmups: false, bodyweightKg: 80 });
  /** The workout as last looked at. */
  const seen = (t: WorkoutTree) => ({ records: recordsOf(t), logged: loggedSets(t) });
  const nothing = { records: [], logged: new Map<string, string>() };

  it("pops up for a record the set just logged takes, naming the set and what it beat", () => {
    const before = live([{ kg: 100, reps: 5, at: NOW - 120_000 }]);
    const after = live([
      { kg: 100, reps: 5, at: NOW - 120_000 },
      { kg: 105, reps: 3, at: NOW },
    ]);
    const reached = justReached(seen(before), recordsOf(after), after, NOW + 500);
    expect(reached?.setId).toBe("live-e0-s1");
    expect(reached?.exerciseName).toBe("bench");
    expect(reached?.records.map((r) => [r.metric, r.value, r.before])).toEqual([
      ["heaviest", 105, 100],
    ]);
    // Looking again with nothing new pops up nothing.
    expect(justReached(seen(after), recordsOf(after), after, NOW + 900)).toBeNull();
  });

  it("says the record beat this workout's earlier set when one already held it", () => {
    const one = live([{ kg: 102.5, reps: 3, at: NOW - 120_000 }]);
    const two = live([
      { kg: 102.5, reps: 3, at: NOW - 120_000 },
      { kg: 105, reps: 3, at: NOW },
    ]);
    const reached = justReached(seen(one), recordsOf(two), two, NOW);
    // 105 beat 102.5 from two minutes ago, not just day 1's 100.
    expect(reached?.records.map((r) => [r.metric, r.value, r.before])).toEqual([
      ["heaviest", 105, 102.5],
    ]);
  });

  it("stays quiet when a record comes back to a set logged a while ago", () => {
    // 105 was logged five minutes ago; the heavier 110 after it is removed.
    const withHeavier = live([
      { kg: 105, reps: 3, at: NOW - 300_000 },
      { kg: 110, reps: 1, at: NOW - 60_000 },
    ]);
    const removed = live([{ kg: 105, reps: 3, at: NOW - 300_000 }]);
    expect(recordsOf(removed).map((r) => r.setId)).toContain("live-e0-s0");
    expect(justReached(seen(withHeavier), recordsOf(removed), removed, NOW)).toBeNull();
    // Logged just now, it would; logged over a minute ago (from the Lock Screen, say), it wouldn't.
    const fresh = live([{ kg: 105, reps: 3, at: NOW - FRESH_SET_MS + 1000 }]);
    expect(justReached(nothing, recordsOf(fresh), fresh, NOW)?.setId).toBe("live-e0-s0");
    const stale = live([{ kg: 105, reps: 3, at: NOW - FRESH_SET_MS - 1000 }]);
    expect(justReached(nothing, recordsOf(stale), stale, NOW)).toBeNull();
  });

  it("stays quiet when a record passes to a set logged just before, as the one holding it is undone", () => {
    // Set 2 (105) is logged right after set 1 (110); set 1 is then undone, so 105 holds the record.
    const both = live([
      { kg: 110, reps: 1, at: NOW - 10_000 },
      { kg: 105, reps: 3, at: NOW - 5000 },
    ]);
    const undone = live([
      { kg: 110, reps: 1 },
      { kg: 105, reps: 3, at: NOW - 5000 },
    ]);
    expect(recordsOf(undone).map((r) => r.setId)).toContain("live-e0-s1");
    expect(justReached(seen(both), recordsOf(undone), undone, NOW)).toBeNull();
  });

  it("stays quiet when a removed set that took a record is brought back with Undo", () => {
    const logged = live([{ kg: 105, reps: 3, at: NOW - 3000 }]);
    // Removed, it is out of the workout until Undo brings it back, with the same id and time.
    const removed = live([]);
    const before = seen(logged);
    const whileRemoved = {
      records: recordsOf(removed),
      logged: loggedSets(removed, before.logged),
    };
    expect(justReached(before, recordsOf(removed), removed, NOW)).toBeNull();
    expect(justReached(whileRemoved, recordsOf(logged), logged, NOW)).toBeNull();
    // Undone and logged again, it is logged anew and pops up.
    const relogged = live([{ kg: 105, reps: 3, at: NOW }]);
    expect(justReached(whileRemoved, recordsOf(relogged), relogged, NOW)?.setId).toBe("live-e0-s0");
  });

  it("stays quiet for a set that only ties this workout's record", () => {
    // Set 2 is logged first at 105 and takes the record; set 1 is then logged at 105 too. The
    // record passes to set 1, the first set reaching it, as it will once the workout is saved.
    const two = live([
      { kg: 90, reps: 3 },
      { kg: 105, reps: 3, at: NOW - 30_000 },
    ]);
    const both = live([
      { kg: 105, reps: 3, at: NOW },
      { kg: 105, reps: 3, at: NOW - 30_000 },
    ]);
    expect(recordsOf(both).find((r) => r.metric === "heaviest")?.setId).toBe("live-e0-s0");
    expect(justReached(seen(two), recordsOf(both), both, NOW)).toBeNull();
  });

  it("shows a pop-up with the value its set holds now, after a quick correction", () => {
    const before = live([{ kg: 100, reps: 5, at: NOW - 120_000 }]);
    const logged = live([
      { kg: 100, reps: 5, at: NOW - 120_000 },
      { kg: 105, reps: 3, at: NOW },
    ]);
    const reached = justReached(seen(before), recordsOf(logged), logged, NOW + 500);
    if (!reached) throw new Error("expected a pop-up");
    const now = (t: WorkoutTree) =>
      currentPop(reached, recordsBySet(recordsOf(t)).get(reached.setId));
    // Corrected up to 107.5: still a record, over the same 100.
    const up = live([
      { kg: 100, reps: 5, at: NOW - 120_000 },
      { kg: 107.5, reps: 3, at: NOW },
    ]);
    expect(now(up)?.records.map((r) => [r.metric, r.value, r.before])).toEqual([
      ["heaviest", 107.5, 100],
    ]);
    // Corrected down to 95: the set holds no record, so the pop-up goes.
    const down = live([
      { kg: 100, reps: 5, at: NOW - 120_000 },
      { kg: 95, reps: 3, at: NOW },
    ]);
    expect(now(down)).toBeNull();
  });

  it("names the set logged last when two take records at once", () => {
    const both = tree(
      "live",
      3,
      [
        { exerciseId: "bench", sets: [{ kg: 105, reps: 3, at: NOW - 5000 }] },
        { exerciseId: "plank", type: "duration", sets: [{ seconds: 95, at: NOW }] },
      ],
      true,
    );
    const reached = justReached(nothing, recordsOf(both), both, NOW);
    expect(reached?.exerciseName).toBe("plank");
  });
});
