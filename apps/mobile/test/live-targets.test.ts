import { describe, expect, it } from "vitest";
import { emptyWorkoutSet, routineTarget } from "../src/model/live.ts";
import type { WorkoutTree } from "../src/model/past-workouts.ts";
import type { PlanTarget, WorkoutPlan, WorkoutSet } from "../src/model/types.ts";
import {
  type FieldView,
  fieldView,
  logValues,
  setDefaults,
  valuesLine,
} from "../src/ui/live/set-fields.ts";
import { dockTarget, exerciseAfterLog, restAfterLog } from "../src/ui/live/targets.ts";
import type { SetDrafts } from "../src/ui/use-workout-inputs.ts";

const done = "2026-11-20T10:00:00.000Z";
const entry = (
  id: string,
  name: string,
  sets: Partial<WorkoutSet>[],
  supersetId: number | null = null,
) => ({
  entry: {
    id,
    content: {
      workoutId: "w",
      exerciseId: id,
      exerciseName: name,
      exerciseType: "weight_reps",
      position: 1,
      supersetId,
      restSeconds: 90,
      doubleDumbbellVolume: false,
    },
  },
  sets: sets.map((set, i) => ({
    id: `${id}${i + 1}`,
    content: { ...emptyWorkoutSet(id), position: i + 1, ...set },
  })),
});
const workout = (entries: ReturnType<typeof entry>[]): WorkoutTree => ({
  workout: {
    id: "w",
    content: {
      title: "",
      startedAt: done,
      endedAt: null,
      routineId: null,
      initialPlan: null,
    },
  },
  entries,
});

describe("the set the dock logs", () => {
  const tree = workout([
    entry("bench", "Bench Press", [{ type: "warmup" }, {}, {}]),
    entry("row", "Row", [{}, {}]),
  ]);

  it("is the selected exercise's next set, counted as the list numbers it", () => {
    expect(dockTarget(tree, 0)).toMatchObject({ setIndex: 0, label: "W" });
    const warmup = tree.entries[0]?.sets[0];
    if (!warmup) throw new Error("Missing warm-up");
    warmup.content.completedAt = done;
    expect(dockTarget(tree, 0)).toMatchObject({ setIndex: 1, label: "1" });
    expect(dockTarget(tree, 1)).toMatchObject({ entryIndex: 1, setIndex: 0 });
  });

  it("is a picked set while it is still to log, then the exercise's next again", () => {
    expect(dockTarget(tree, 0, "bench3")).toMatchObject({ setIndex: 2, label: "2" });
    expect(dockTarget(tree, 0, "bench1")).toMatchObject({ setIndex: 1 });
  });

  it("moves on to the first exercise with a set left, and is nothing once all are logged", () => {
    const finished = workout([
      entry("bench", "Bench Press", [{ completedAt: done }]),
      entry("row", "Row", [{}]),
    ]);
    expect(dockTarget(finished, 0)).toMatchObject({ entryIndex: 1, setIndex: 0 });
    const row = finished.entries[1]?.sets[0];
    if (!row) throw new Error("Missing row set");
    row.content.completedAt = done;
    expect(dockTarget(finished, 1)).toBeNull();
  });

  it("goes on after the last logged set, and comes back to a skipped one at the end", () => {
    const skipped = workout([entry("bench", "Bench Press", [{}, {}, {}, {}])]);
    const log = (index: number) => {
      const set = skipped.entries[0]?.sets[index];
      if (!set) throw new Error(`Missing set ${index}`);
      set.content.completedAt = done;
    };
    log(1);
    expect(dockTarget(skipped, 0)).toMatchObject({ setIndex: 2, label: "3" });
    log(2);
    log(3);
    expect(dockTarget(skipped, 0)).toMatchObject({ setIndex: 0, label: "1" });
    log(0);
    expect(dockTarget(skipped, 0)).toBeNull();
  });

  it("passes over a set that waits for a sync review", () => {
    const held = workout([entry("bench", "Bench Press", [{}, {}])]);
    Object.assign(held.entries[0]?.sets[0] ?? {}, { needsSyncReview: true });
    expect(dockTarget(held, 0)).toMatchObject({ setIndex: 1 });
  });
});

describe("a field of a set", () => {
  const set = { ...emptyWorkoutSet("bench") };
  const base = {
    set,
    type: "weight_reps",
    unit: "kg" as const,
    distanceUnit: "m" as const,
    draft: undefined,
    timer: undefined,
    target: undefined,
    ready: true,
  };

  it("suggests last time's value until something is typed, which then wins", () => {
    const previous = {
      weightKg: 80,
      reps: 8,
      durationSeconds: null,
      distanceMeters: null,
      count: null,
    };
    expect(fieldView({ ...base, metric: "weight", previous })).toMatchObject({
      text: "80",
      firm: false,
      value: 80,
    });
    const typed = { ...base, metric: "weight" as const, previous, draft: { weight: "82.5" } };
    expect(fieldView(typed)).toMatchObject({ text: "82.5", firm: true, value: 82.5 });
    expect(logValues({ ...typed })).toEqual({ values: { weightKg: 82.5, reps: 8 } });
  });

  it("asks for reps when nothing says how many were done", () => {
    expect(logValues({ ...base, previous: undefined })).toMatchObject({ missing: "reps" });
  });
});

describe("a value carried forward from an earlier set", () => {
  /** A one-exercise routine with these set targets, as a workout started from it keeps it. */
  const plan = (targets: Partial<PlanTarget>[], useRepRange = false): WorkoutPlan => ({
    title: "Routine",
    exercises: [
      {
        exerciseId: "bench",
        exerciseName: "Bench Press",
        exerciseType: "weight_reps",
        restSeconds: 90,
        supersetId: null,
        useRepRange,
        sets: targets.map((target) => ({
          type: "normal",
          weightKg: null,
          reps: null,
          repRangeMin: null,
          repRangeMax: null,
          durationSeconds: null,
          ...target,
        })),
      },
    ],
  });
  /** The workout's sets: one per routine target, then `added` sets the routine doesn't have. */
  const setsFor = (routine: WorkoutPlan | null, count: number, added = 0) =>
    entry("bench", "Bench Press", [
      ...Array.from({ length: count }, (_, i) => ({
        type: routine?.exercises[0]?.sets[i]?.type ?? ("normal" as const),
        planSlot: routine ? { exercise: 0, set: i } : null,
      })),
      ...Array.from({ length: added }, () => ({})),
    ]);
  /** What each set shows for weight and reps, and what Log would record for it. */
  const shown = (
    routine: WorkoutPlan | null,
    bench: ReturnType<typeof entry>,
    drafts: SetDrafts,
    history: (Parameters<typeof setDefaults>[4] | undefined)[] = [],
  ) =>
    bench.sets.map((set, index) => {
      const options = {
        set: set.content,
        type: "weight_reps",
        unit: "kg" as const,
        distanceUnit: "m" as const,
        draft: drafts[set.id],
        timer: undefined,
        previous: setDefaults(bench, index, drafts, "kg", history[index], routine),
        target: routineTarget(routine, set.content),
      };
      const view = (metric: "weight" | "reps") =>
        fieldView({ ...options, metric, ready: true }).text;
      const logged = logValues(options);
      return {
        shows: `${view("weight")} × ${view("reps")}`,
        logs: logged && "values" in logged ? logged.values : logged,
      };
    });
  const showsOf = (rows: ReturnType<typeof shown>) => rows.map((row) => row.shows);

  it("fills the later sets of a flat routine, and Log records what they show", () => {
    const routine = plan([1, 2, 3].map(() => ({ weightKg: 60, reps: 8 })));
    const bench = setsFor(routine, 3);
    const rows = shown(routine, bench, { bench1: { weight: "65", reps: "10" } });
    expect(showsOf(rows)).toEqual(["65 × 10", "65 × 10", "65 × 10"]);
    expect(rows.map((row) => row.logs)).toEqual([1, 2, 3].map(() => ({ weightKg: 65, reps: 10 })));
  });

  it("leaves each set of a pyramid on its own targets, and Log records them", () => {
    const routine = plan([
      { weightKg: 60, reps: 10 },
      { weightKg: 70, reps: 8 },
      { weightKg: 80, reps: 6 },
    ]);
    const bench = setsFor(routine, 3);
    const rows = shown(routine, bench, { bench1: { weight: "62.5", reps: "12" } });
    expect(showsOf(rows)).toEqual(["62.5 × 12", "70 × 8", "80 × 6"]);
    expect(rows.map((row) => row.logs)).toEqual([
      { weightKg: 62.5, reps: 12 },
      { weightKg: 70, reps: 8 },
      { weightKg: 80, reps: 6 },
    ]);
  });

  it("compares each field on its own: one weight for every set, reps that fall", () => {
    const routine = plan([12, 10, 8].map((reps) => ({ weightKg: 60, reps })));
    const bench = setsFor(routine, 3);
    expect(showsOf(shown(routine, bench, { bench1: { weight: "65", reps: "11" } }))).toEqual([
      "65 × 11",
      "65 × 10",
      "65 × 8",
    ]);
  });

  it("keeps a warm-up's value out of working sets, which still carry among themselves", () => {
    const routine = plan([
      { type: "warmup", weightKg: 40, reps: 10 },
      { weightKg: 60, reps: 8 },
      { weightKg: 60, reps: 8 },
    ]);
    const bench = setsFor(routine, 3);
    // The value passes the first working set by, and still doesn't reach the second.
    expect(showsOf(shown(routine, bench, { bench1: { weight: "45" } }))).toEqual([
      "45 × 10",
      "60 × 8",
      "60 × 8",
    ]);
    expect(
      showsOf(shown(routine, bench, { bench1: { weight: "45" }, bench2: { weight: "62.5" } })),
    ).toEqual(["45 × 10", "62.5 × 8", "62.5 × 8"]);
    // A logged warm-up is held to the same rule.
    const warmup = bench.sets[0];
    if (!warmup) throw new Error("Missing warm-up");
    warmup.content = { ...warmup.content, weightKg: 45, reps: 10, completedAt: done };
    expect(showsOf(shown(routine, bench, {}))).toEqual(["45 × 10", "60 × 8", "60 × 8"]);
  });

  it("reaches a later set with the same target past one with another", () => {
    const routine = plan(
      [{ weightKg: 60 }, { weightKg: 70 }, { weightKg: 60 }].map((t) => ({
        ...t,
        reps: 5,
      })),
    );
    const bench = setsFor(routine, 3);
    expect(showsOf(shown(routine, bench, { bench1: { weight: "65" } }))).toEqual([
      "65 × 5",
      "70 × 5",
      "65 × 5",
    ]);
  });

  it("compares a rep range as a whole", () => {
    const routine = plan(
      [
        { repRangeMin: 8, repRangeMax: 12 },
        { repRangeMin: 8, repRangeMax: 12 },
        { repRangeMin: 8, repRangeMax: 10 },
      ],
      true,
    );
    const bench = setsFor(routine, 3);
    expect(showsOf(shown(routine, bench, { bench1: { reps: "11" } }))).toEqual([
      "– × 11",
      "– × 11",
      "– × 8",
    ]);
  });

  it("fills sets the routine has no target for, as without a routine", () => {
    const routine = plan([{ weightKg: 60, reps: 8 }]);
    const added = setsFor(routine, 1, 2);
    // The routine's reps are a target, not a typed value, so only the weight carries.
    expect(showsOf(shown(routine, added, { bench1: { weight: "62.5" } }))).toEqual([
      "62.5 × 8",
      "62.5 × –",
      "62.5 × –",
    ]);
    const free = setsFor(null, 3);
    expect(showsOf(shown(null, free, { bench1: { weight: "62.5", reps: "6" } }))).toEqual([
      "62.5 × 6",
      "62.5 × 6",
      "62.5 × 6",
    ]);
  });

  it("keeps last time's values first, whatever the targets", () => {
    const routine = plan([1, 2, 3].map(() => ({ weightKg: 60, reps: 8 })));
    const bench = setsFor(routine, 3);
    const last = {
      weightKg: 57.5,
      reps: 9,
      durationSeconds: null,
      distanceMeters: null,
      count: null,
    };
    expect(
      showsOf(shown(routine, bench, { bench1: { weight: "65" } }, [last, last, undefined])),
    ).toEqual(["65 × 9", "57.5 × 9", "65 × 8"]);
  });
});

describe("the exercise selected after a set is logged", () => {
  // Bench and Row alternate as a superset; Curl stands on its own before them.
  const tree = () =>
    workout([
      entry("curl", "Curl", [{}, {}]),
      entry("bench", "Bench Press", [{ type: "warmup" }, {}, {}], 4),
      entry("row", "Row", [{}, {}], 4),
    ]);
  const log = (tree: WorkoutTree, setId: string) => {
    const set = tree.entries.flatMap((e) => e.sets).find((s) => s.id === setId);
    if (!set) throw new Error(`Missing ${setId}`);
    set.content.completedAt = done;
  };

  it("alternates through a superset, warm-ups included, and the dock follows", () => {
    const t = tree();
    // What the dock offers once the exercise selected after a log is shown.
    const after = (id: string) => {
      const next = exerciseAfterLog(t, id);
      return dockTarget(
        t,
        t.entries.findIndex((e) => e.entry.id === next),
      );
    };
    log(t, "bench1");
    expect(after("bench")).toMatchObject({ entryIndex: 2, setIndex: 0 });
    log(t, "row1");
    expect(after("row")).toMatchObject({ entryIndex: 1, setIndex: 1, label: "1" });
  });

  it("stays on an exercise once the rest of its superset is finished", () => {
    const t = tree();
    for (const id of ["bench1", "row1", "bench2", "row2"]) log(t, id);
    expect(exerciseAfterLog(t, "bench")).toBe("bench");
  });

  it("passes over a finished member in a larger superset", () => {
    const t = workout([
      entry("a", "A", [{}, {}], 1),
      entry("b", "B", [{ completedAt: done }], 1),
      entry("c", "C", [{}], 1),
    ]);
    expect(exerciseAfterLog(t, "a")).toBe("c");
    expect(exerciseAfterLog(t, "c")).toBe("a");
  });

  it("stays on an exercise that is not in a superset", () => {
    expect(exerciseAfterLog(tree(), "curl")).toBe("curl");
  });

  it("skips a partner whose only open set waits for a sync review", () => {
    const t = workout([entry("a", "A", [{}, {}], 1), entry("b", "B", [{}], 1)]);
    Object.assign(t.entries[1]?.sets[0] ?? {}, { needsSyncReview: true });
    expect(exerciseAfterLog(t, "a")).toBe("a");
  });
});

describe("the rest after a set is logged", () => {
  const rested = (seconds: number, e: ReturnType<typeof entry>) => {
    e.entry.content.restSeconds = seconds;
    return e;
  };
  // Curl stands on its own; A, B and C make a superset, each with a rest of its own.
  const tree = () =>
    workout([
      rested(45, entry("curl", "Curl", [{}, {}])),
      rested(30, entry("a", "A", [{}, {}], 1)),
      rested(60, entry("b", "B", [{}, {}], 1)),
      rested(150, entry("c", "C", [{}], 1)),
    ]);
  const logged = (t: WorkoutTree, id: string) => {
    const next = exerciseAfterLog(t, id);
    const set = t.entries.find((e) => e.entry.id === id)?.sets.find((s) => !s.content.completedAt);
    if (set) set.content.completedAt = done;
    return restAfterLog(t, id, next);
  };

  it("is an exercise's own rest when it is on its own", () => {
    expect(logged(tree(), "curl")).toBe(45);
  });

  it("waits for the end of a round, then is the rest of its last member", () => {
    const t = tree();
    expect([logged(t, "a"), logged(t, "b"), logged(t, "c")]).toEqual([0, 0, 150]);
  });

  it("follows a round cut short by a finished member", () => {
    const t = tree();
    for (const id of ["a", "b", "c"]) logged(t, id);
    // C has no sets left, so B ends the second round.
    expect([logged(t, "a"), logged(t, "b")]).toEqual([0, 150]);
  });

  it("follows each set once the rest of the superset is finished", () => {
    const t = tree();
    for (const id of ["a", "b", "c", "b"]) logged(t, id);
    expect(logged(t, "a")).toBe(150);
  });
});

describe("valuesLine", () => {
  const view = (text: string, value: number | null): FieldView => ({
    text,
    firm: value !== null,
    value,
    missing: false,
  });

  it("keeps the weight's unit next to reps only when asked", () => {
    const views = [
      { metric: "weight" as const, view: view("60", 60) },
      { metric: "reps" as const, view: view("8", 8) },
    ];
    expect(valuesLine(views, "kg")).toBe("60 × 8");
    expect(valuesLine(views, "lbs", true)).toBe("60 lbs × 8");
  });

  it("leaves a weight placeholder without a unit", () => {
    const views = [
      { metric: "weight" as const, view: view("Add weight", null) },
      { metric: "reps" as const, view: view("8", 8) },
    ];
    expect(valuesLine(views, "kg", true)).toBe("Add weight × 8");
  });
});
