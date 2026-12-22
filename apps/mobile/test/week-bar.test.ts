import type { ExerciseHistory } from "@leve/core";
import { describe, expect, it, vi } from "vitest";
import { MAX_WEEKS_BACK } from "../src/model/progress-span.ts";
import type { Routine, Workout } from "../src/model/types.ts";
import {
  weekBarDayLabel as dayLabel,
  dayLifts,
  dayMonograms,
  FOLD_PAST,
  liftsSplit,
  monogram,
  OPEN_BELOW,
  routineMonograms,
  spanColumnLabel,
  strengthLabel,
  tickedChanges,
  tickHeight,
  weekBar,
  weekBarTitle,
  weekBarWeeks,
  weekFolded,
} from "../src/model/week-bar.ts";

// Dates are built in local time, so the tests hold in any time zone.
const local = (y: number, m: number, d: number, h = 18) => new Date(y, m - 1, d, h).getTime();
const routine = (id: string, title: string) => ({
  id,
  content: { title, folderId: null, position: 1, exercises: [] } satisfies Routine,
});
const workout = (
  id: string,
  start: number,
  routineId: string | null,
  title = id,
  finished = true,
) => ({
  id,
  content: {
    title,
    startedAt: new Date(start).toISOString(),
    endedAt: finished ? new Date(start + 3_600_000).toISOString() : null,
    routineId,
  } satisfies Workout,
});

describe("monogram", () => {
  it("keeps a short last word, else takes two initials, else a word's first two letters", () => {
    expect(monogram("Upper Body A")).toBe("UA");
    expect(monogram("Day 2")).toBe("D2");
    expect(monogram("Lower Body")).toBe("LB");
    expect(monogram("Full Body Strength")).toBe("FB");
    expect(monogram("Push")).toBe("PU");
    expect(monogram("legs & core")).toBe("LC");
    expect(monogram("Push-Pull")).toBe("PP");
    expect(monogram("Upper/Lower")).toBe("UL");
    expect(monogram("  ")).toBe("");
    expect(monogram("A")).toBe("A");
  });

  it("gives a later routine the next free letters of its own name, then a number", () => {
    // Push was trained first, so it keeps PU; Pull moves on to PL, Pulldown past PU and PL to PD.
    const routines = [routine("r3", "Pulldown"), routine("r2", "Pull"), routine("r1", "Push")];
    const workouts = [
      workout("a", local(2026, 10, 1), "r1"),
      workout("b", local(2026, 10, 3), "r2"),
      workout("c", local(2026, 10, 5), "r3"),
    ];
    expect(Object.fromEntries(routineMonograms(routines, workouts))).toEqual({
      r1: "PU",
      r2: "PL",
      r3: "PD",
    });
    // A routine with no letters left gets a number.
    const twins = [routine("x", "Up"), routine("y", "Up"), routine("z", "Up")];
    const done = [
      workout("x1", local(2026, 10, 1), "x"),
      workout("y1", local(2026, 10, 2), "y"),
      workout("z1", local(2026, 10, 3), "z"),
    ];
    expect(Object.fromEntries(routineMonograms(twins, done))).toEqual({
      x: "UP",
      y: "U2",
      z: "U3",
    });
  });

  it("never changes a trained routine's letters for a new one", () => {
    const before = routineMonograms(
      [routine("pull", "Pull")],
      [workout("a", local(2026, 10, 3), "pull")],
    );
    expect(before.get("pull")).toBe("PU");
    // Push is added later, and trained once since: Pull keeps PU.
    const after = routineMonograms(
      [routine("push", "Push"), routine("pull", "Pull")],
      [workout("a", local(2026, 10, 3), "pull"), workout("b", local(2026, 10, 9), "push")],
    );
    expect(Object.fromEntries(after)).toEqual({ pull: "PU", push: "PS" });
    // One never trained can't take letters from one that has been.
    const untrained = routineMonograms(
      [routine("push", "Push"), routine("pull", "Pull")],
      [workout("a", local(2026, 10, 3), "pull")],
    );
    expect(untrained.get("pull")).toBe("PU");
  });
});

describe("week bar", () => {
  // Thursday 12 November 2026, with the week starting on Monday.
  const now = local(2026, 11, 12, 20);
  const routines = [routine("upper", "Upper Body A"), routine("lower", "Lower Body")];
  const workouts = [
    workout("mon", local(2026, 11, 9), "upper", "Upper Body A"),
    workout("wed", local(2026, 11, 11), "lower", "Lower Body"),
    workout("wed2", local(2026, 11, 11, 20), null, "Evening run"),
    workout("running", local(2026, 11, 12), "upper", "Upper Body A", false),
    // The weeks before: Monday every week, Wednesday twice, Friday once.
    workout("m1", local(2026, 10, 12), "upper"),
    workout("m2", local(2026, 10, 19), "upper"),
    workout("m3", local(2026, 10, 26), "upper"),
    workout("m4", local(2026, 11, 2), "upper"),
    workout("w1", local(2026, 10, 21), "lower"),
    workout("w2", local(2026, 11, 4), "lower"),
    workout("f1", local(2026, 10, 16), "gone", "Old Routine"),
    // Five weeks back: outside the habit.
    workout("old", local(2026, 10, 7), "lower"),
  ];
  const records: Record<string, number> = { mon: 2 };
  const bar = weekBar({ workouts, routines, now, firstWeekday: 1 }, (id) => records[id] ?? 0);

  it("lays out the week from the first weekday, with today and the days ahead", () => {
    expect(bar.start).toBe(local(2026, 11, 9, 0));
    expect(
      bar.days.map((d) => `${d.letter}${d.date}${d.today ? "!" : ""}${d.future ? ">" : ""}`),
    ).toEqual(["M9", "T10", "W11", "T12!", "F13>", "S14>", "S15>"]);
  });

  it("shows each day's finished workouts by monogram, in order, with their records", () => {
    expect(bar.days.map((d) => d.workouts.map((w) => w.monogram))).toEqual([
      ["UA"],
      [],
      ["LB", "ER"],
      // The running workout isn't shown until it is finished.
      [],
      [],
      [],
      [],
    ]);
    expect(bar.days[0]?.workouts[0]?.records).toBe(2);
    expect(dayLabel(bar.days[0] as never, "train")).toBe("Monday 9, Upper Body A, 2 records");
    expect(dayLabel(bar.days[1] as never, "train")).toBe("Tuesday 10, no workout");
  });

  it("marks the weekdays trained in the four weeks before", () => {
    const habit = bar.days.map((d) => d.habit.map((on) => (on ? 1 : 0)).join(""));
    expect(habit).toEqual(["1111", "0000", "0101", "0000", "1000", "0000", "0000"]);
    expect(dayLabel(bar.days[2] as never, "history")).toBe(
      "Wednesday 11, trained, trained 2 of the 4 weeks before",
    );
  });

  it("pages back to the first workout's week, each earlier week with its own marks", () => {
    // A bench press estimate each Monday, rising, so each Monday compares with the one before.
    const sessions = [
      [local(2026, 11, 9), 110],
      [local(2026, 11, 2), 105],
      [local(2026, 10, 26), 100],
      [local(2026, 10, 19), 100],
    ].map(([time, kg]) => ({ time, best: { oneRepMaxKg: kg } }));
    const exercises = [{ sessions }] as unknown as ExerciseHistory[];
    const weeks = weekBarWeeks(
      { workouts, routines, now, firstWeekday: 1, exercises },
      (id) => records[id] ?? 0,
    );
    // "old", on Wednesday 7 October, is the first workout: five weeks before this one.
    expect(weeks.earliest).toBe(5);
    expect(weeks.week(0).start).toBe(bar.start);

    const last = weeks.week(1);
    expect(last.start).toBe(local(2026, 11, 2, 0));
    // An earlier week is all behind today: no today, nothing ahead.
    expect(
      last.days.map((d) => `${d.letter}${d.date}${d.today ? "!" : ""}${d.future ? ">" : ""}`),
    ).toEqual(["M2", "T3", "W4", "T5", "F6", "S7", "S8"]);
    expect(last.days.map((d) => d.workouts.map((w) => w.monogram))).toEqual([
      ["UA"],
      [],
      ["LB"],
      [],
      [],
      [],
      [],
    ]);
    // Its habit looks over the four weeks before it, and its strength stops at its own Sunday.
    expect(last.days.map((d) => d.habit.map((on) => (on ? 1 : 0)).join(""))).toEqual([
      "0111",
      "0000",
      "1010",
      "0000",
      "0100",
      "0000",
      "0000",
    ]);
    expect(last.days[0]?.strength).toMatchObject({ percent: 5, lifts: 1 });
    expect(last.strength).toEqual({ percent: 5, lifts: 1 });
    expect(weeks.week(2).days[0]?.strength).toMatchObject({ percent: 0, lifts: 1 });
    expect(weeks.week(2).strength).toEqual({ percent: 0, lifts: 1 });
    // The first bench press has nothing before it to compare with.
    expect(weeks.week(3).days[0]?.strength).toBeNull();
    expect(weeks.week(3).strength).toBeNull();
    expect(dayLabel(last.days[0] as never, "progress")).toBe(
      "Monday 2, estimated strength up 5% since last time, 1 of 1 lift up",
    );
    expect(dayLabel(last.days[1] as never, "train")).toBe("Tuesday 3, no workout");

    // Never past this week, nor before the first workout's week.
    expect(weeks.week(-1)).toBe(weeks.week(0));
    expect(weeks.week(9)).toBe(weeks.week(5));
    expect(weeks.week(5).start).toBe(local(2026, 10, 5, 0));
    expect(weeks.week(5).days[2]?.workouts.map((w) => w.id)).toEqual(["old"]);
  });

  it("works out each week once, only when it is asked for", () => {
    const recordsFor = vi.fn((id: string) => records[id] ?? 0);
    const weeks = weekBarWeeks({ workouts, routines, now, firstWeekday: 1 }, recordsFor);
    expect(recordsFor).not.toHaveBeenCalled();
    const first = weeks.week(3);
    expect(recordsFor.mock.calls.map(([id]) => id)).toEqual(["m2", "w1"]);
    expect(weeks.week(3)).toBe(first);
    expect(recordsFor).toHaveBeenCalledTimes(2);
  });

  it("lays out a longer span by week with a tick per trained day, or by month with its own change", () => {
    const estimates = (times: [number, number][]) =>
      ({
        exerciseId: "bench",
        name: "Bench",
        sessions: times.map(([time, kg]) => ({
          time,
          workoutId: String(time),
          best: { oneRepMaxKg: kg },
        })),
      }) as unknown as ExerciseHistory;
    const bench = estimates([
      [local(2026, 11, 11), 121],
      [local(2026, 11, 9), 110],
      [local(2026, 10, 26), 100],
      [local(2026, 10, 12), 88],
    ]);
    const trained = [...workouts, workout("first", local(2025, 12, 3), null)];
    const weeks = weekBarWeeks(
      { workouts: trained, routines, now, firstWeekday: 1, exercises: [bench] },
      () => 0,
    );

    const month = weeks.span(4, 0);
    expect([month.start, month.last]).toEqual([local(2026, 10, 19, 0), local(2026, 11, 9, 0)]);
    expect(month.columns.map((c) => new Date(c.start).getDate())).toEqual([19, 26, 2, 9]);
    expect(month.columns.map((c) => c.current)).toEqual([false, false, false, true]);
    // The workout still running isn't counted.
    expect(month.columns.map((c) => c.workouts)).toEqual([2, 1, 2, 3]);
    expect(month.columns.map((c) => c.ticks.map((t) => t.percent))).toEqual([
      [],
      [13.6],
      [],
      [10, 10],
    ]);
    // The span's own figure: its best against the last time before it, 88 to 121.
    expect(month.strength).toEqual({ percent: 37.5, lifts: 1 });
    // The span before starts four weeks earlier and stops where this one starts.
    const before = weeks.span(4, 1);
    expect([before.start, before.last]).toEqual([local(2026, 9, 21, 0), local(2026, 10, 12, 0)]);
    expect(before.columns.at(-1)).toMatchObject({ workouts: 2, current: false, strength: null });
    expect(before.strength).toBeNull();

    // Thirteen weeks: a column a week still, with one tick for the week.
    const quarter = weeks.span(13, 0);
    expect(quarter.columns).toHaveLength(13);
    expect(quarter.columns.at(-1)?.ticks).toEqual([
      { start: local(2026, 11, 9, 0), percent: 21, record: false },
    ]);
    // A year: a column a month, every week in one of them.
    const year = weeks.span(52, 0);
    expect(year.start).toBe(local(2025, 11, 17, 0));
    expect(year.columns.map((c) => new Date(c.month ?? 0).getMonth() + 1)).toEqual([
      11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(year.columns.reduce((sum, c) => sum + c.workouts, 0)).toBe(12);
    expect(year.columns.at(-1)).toMatchObject({ current: true, start: local(2026, 11, 2, 0) });

    // Worked out once, and never past the first workout's span or this one.
    expect(weeks.span(4, 0)).toBe(month);
    expect(weeks.span(4, 99)).toBe(weeks.span(4, Math.floor(weeks.earliest / 4)));
    expect(weeks.span(52, 3)).toBe(year);
    expect(weeks.span(4, -1)).toBe(month);
  });

  it("reads a span's column aloud: its workouts, how its lifts did, and a record", () => {
    const column = {
      start: 0,
      last: 0,
      month: null,
      current: true,
      workouts: 3,
      ticks: [{ start: 0, percent: 2, record: true }],
      strength: { percent: 2.1, lifts: 4 },
    };
    expect(spanColumnLabel("9–15 Nov", column)).toBe(
      "9–15 Nov, this week, 3 workouts, estimated strength up 2.1%, set a record",
    );
    expect(
      spanColumnLabel("March 2026", {
        ...column,
        month: 0,
        current: false,
        workouts: 1,
        ticks: [],
        strength: null,
      }),
    ).toBe("March 2026, 1 workout, no comparable lifts");
    expect(
      spanColumnLabel("April 2026", { ...column, current: false, workouts: 0, ticks: [] }),
    ).toBe("April 2026, no workouts");
  });

  it("has nothing before this week until a workout is older", () => {
    const fresh = weekBarWeeks(
      { workouts: workouts.slice(0, 4), routines, now, firstWeekday: 1 },
      () => 0,
    );
    expect(fresh.earliest).toBe(0);
    expect(weekBarWeeks({ workouts: [], routines, now, firstWeekday: 1 }, () => 0).earliest).toBe(
      0,
    );
    // A misdated import doesn't let the bar page back for ever.
    const ancient = weekBarWeeks(
      { workouts: [workout("x", local(1970, 1, 5), null)], routines, now, firstWeekday: 1 },
      () => 0,
    );
    expect(ancient.earliest).toBe(MAX_WEEKS_BACK);
  });

  it('calls this week "This week" and one before it "Week"', () => {
    expect(weekBarTitle(0)).toBe("This week");
    expect(weekBarTitle(1)).toBe("Week");
    expect(weekBarTitle(12)).toBe("Week");
  });

  it("marks the right days in a week whose first midnight doesn't exist", () => {
    const previous = process.env.TZ;
    // Santiago skips from 00:00 to 01:00 on Sunday 6 September 2026.
    process.env.TZ = "America/Santiago";
    try {
      const week = weekBar(
        {
          workouts: [
            workout("mon", local(2026, 9, 7), null),
            workout("tue", local(2026, 9, 8), null),
          ],
          routines: [],
          now: local(2026, 9, 8, 20),
          firstWeekday: 0,
        },
        () => 0,
      );
      expect(
        week.days.map((d) => `${d.letter}${d.workouts.length ? "+" : ""}${d.today ? "!" : ""}`),
      ).toEqual(["S", "M+", "T+!", "W", "T", "F", "S"]);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

describe("the folded week", () => {
  it("folds once the tab has scrolled a little, and opens only back near the top", () => {
    // Resting at the top, or pulled down past it, the week is open.
    expect(weekFolded(0, false)).toBe(false);
    expect(weekFolded(-40, false)).toBe(false);
    expect(weekFolded(FOLD_PAST, false)).toBe(false);
    expect(weekFolded(FOLD_PAST + 1, false)).toBe(true);
    // Between the two lines it stays as it was, so a list resting there doesn't flicker.
    const between = (FOLD_PAST + OPEN_BELOW) / 2;
    expect(weekFolded(between, true)).toBe(true);
    expect(weekFolded(between, false)).toBe(false);
    expect(weekFolded(OPEN_BELOW, true)).toBe(false);
    expect(weekFolded(-10, true)).toBe(false);
  });

  it("writes a day's workouts as one monogram, two joined, or the first and how many more", () => {
    const day = (...monograms: string[]) =>
      ({
        workouts: monograms.map((monogram, i) => ({
          id: String(i),
          title: monogram,
          monogram,
          records: 0,
        })),
      }) as unknown as Parameters<typeof dayMonograms>[0];
    expect(dayMonograms(day())).toBe("");
    expect(dayMonograms(day("UA"))).toBe("UA");
    expect(dayMonograms(day("LB", "ER"))).toBe("LB·ER");
    expect(dayMonograms(day("LB", "ER", "PU"))).toBe("LB+2");
    // A workout without letters (a routine with no name) still shows that it was there.
    expect(dayMonograms(day(""))).toBe("·");
    expect(dayMonograms(day("UA", ""))).toBe("UA+1");
  });
});

describe("Progress strength", () => {
  it("gives the week each lift's best in it, wherever it falls, and marks a later workout's record", () => {
    const now = local(2026, 11, 13);
    // Bench: 100 the week before, then 100 on Monday morning, 102 Monday evening (a record) and
    // 105 on Thursday. Row: 80 before, 78 on Tuesday, with a record by bench in the same workout.
    const bench = [
      [local(2026, 11, 12), 105, "thu"],
      [local(2026, 11, 9, 19), 102, "mon-pm"],
      [local(2026, 11, 9, 7), 100, "mon-am"],
      [local(2026, 11, 3), 100, "before"],
    ];
    const row = [
      [local(2026, 11, 10), 78, "tue"],
      [local(2026, 11, 4), 80, "before-row"],
    ];
    const history = (exerciseId: string, list: (string | number)[][]) => ({
      exerciseId,
      name: exerciseId,
      sessions: list.map(([time, kg, workoutId]) => ({
        time,
        workoutId,
        best: { oneRepMaxKg: kg },
      })),
    });
    const exercises = [
      history("bench", bench),
      history("row", row),
    ] as unknown as ExerciseHistory[];
    const held: Record<string, string[]> = { "mon-pm": ["bench"], tue: ["bench"] };
    const week = weekBar(
      {
        workouts: [],
        routines: [],
        now,
        firstWeekday: 1,
        exercises,
        isRecord: (workoutId, exerciseId) => held[workoutId]?.includes(exerciseId) ?? false,
      },
      () => 0,
    );
    // Bench's best is Thursday's 105, not Monday's: +5%. Row is down 2.5%. The median is +1.3%.
    expect(week.strength).toEqual({ percent: 1.3, lifts: 2 });
    // Monday: the evening's record counts for the day, though the morning came first.
    expect(week.days[0]?.strength?.changes).toEqual([
      { exerciseId: "bench", name: "bench", percent: 2, record: true },
    ]);
    // Tuesday's record was bench's, so row stays plain.
    expect(week.days[1]?.strength?.changes).toEqual([
      { exerciseId: "row", name: "row", percent: -2.5, record: false },
    ]);
    expect(week.days[3]?.strength?.changes).toEqual([
      { exerciseId: "bench", name: "bench", percent: 2.9, record: false },
    ]);
  });
});

describe("Progress lifts with nothing to compare", () => {
  it("lists every other lift a day counted sets for, once, and says which were done the first time", () => {
    const now = local(2026, 11, 13);
    const history = (
      exerciseId: string,
      name: string,
      list: [time: number, kg: number | null, counted?: number][],
    ) => ({
      exerciseId,
      name,
      sessions: list.map(([time, kg, counted = 3], i) => ({
        time,
        workoutId: `${exerciseId}-${i}`,
        counted,
        best: { oneRepMaxKg: kg },
      })),
    });
    const exercises = [
      // Compared on Thursday, so not listed again.
      history("bench", "Bench", [
        [local(2026, 11, 12), 105],
        [local(2026, 11, 3), 100],
      ]),
      // Done before, but never with a weight to estimate from.
      history("plank", "Plank", [
        [local(2026, 11, 12), null],
        [local(2026, 11, 5), null],
      ]),
      // Its first time with sets that count, twice on Thursday: listed once. The week before it
      // was skipped.
      history("curl", "Curl", [
        [local(2026, 11, 12, 19), 32],
        [local(2026, 11, 12, 7), 30],
        [local(2026, 11, 4), null, 0],
      ]),
      // Added on Thursday without a set that counts.
      history("lunge", "Lunge", [
        [local(2026, 11, 12), null, 0],
        [local(2026, 11, 2), 60],
      ]),
      // Wednesday's only lift is new, so the day has no change but still a lift.
      history("dip", "Dip", [[local(2026, 11, 11), 90]]),
    ] as unknown as ExerciseHistory[];
    const week = weekBar({ workouts: [], routines: [], now, firstWeekday: 1, exercises }, () => 0);
    const thursday = week.days[3];
    expect(thursday?.strength?.changes.map((c) => c.exerciseId)).toEqual(["bench"]);
    expect(thursday?.uncompared).toEqual([
      { exerciseId: "curl", name: "Curl", first: true },
      { exerciseId: "plank", name: "Plank", first: false },
    ]);
    expect(week.days[2]?.strength).toBeNull();
    expect(week.days[2]?.uncompared).toEqual([{ exerciseId: "dip", name: "Dip", first: true }]);
    expect(week.days[0]?.uncompared).toEqual([]);
  });
});

describe("Progress ticks", () => {
  const changes = (...percents: number[]) =>
    percents.map((percent, i) => ({ exerciseId: `e${i}`, name: `e${i}`, percent, record: false }));
  const ticked = (...percents: number[]) =>
    tickedChanges(changes(...percents)).map((c) => c.percent);

  it("keep a day's two worst drops and fill the rest of five with its biggest gains", () => {
    expect(ticked(9, 8, 7, 6, 5, -1, -2, -3, -4)).toEqual([9, 8, 7, -3, -4]);
    expect(ticked(9, 8, 7, 6, 5, 4, 3, -1)).toEqual([9, 8, 7, 6, -1]);
    expect(ticked(9, 8, 7, 6, 5, 4)).toEqual([9, 8, 7, 6, 5]);
    expect(ticked(3, 1, -1)).toEqual([3, 1, -1]);
  });

  it("give room the gains don't need to more drops", () => {
    expect(ticked(2, -1, -2, -3, -4, -5, -6)).toEqual([2, -3, -4, -5, -6]);
    expect(ticked(-1, -2, -3, -4, -5, -6)).toEqual([-2, -3, -4, -5, -6]);
  });

  it("show lifts that stayed level only in room the gains and drops leave over", () => {
    expect(ticked(5, 4, 3, 2, 1, 0)).toEqual([5, 4, 3, 2, 1]);
    expect(ticked(2, 0, 0, -1)).toEqual([2, 0, 0, -1]);
    expect(ticked(3, 2, 1, 0, 0, -1, -2)).toEqual([3, 2, 1, -1, -2]);
    expect(ticked(0, 0, 0, 0, 0, 0, 0)).toEqual([0, 0, 0, 0, 0]);
  });

  it("head a day's lifts with how many went up, stayed level and went down", () => {
    expect(liftsSplit({ changes: changes(5, 4, 3, 2, 1, 1, 1, 1, 1, 1, 0) })).toBe(
      "10 up · 1 level",
    );
    expect(liftsSplit({ changes: changes(4, 1, -1, -2) })).toBe("2 up · 2 down");
    expect(liftsSplit({ changes: changes(-1) })).toBe("1 down");
  });

  describe("in a day's popover", () => {
    const day = (percents: number[], uncompared: string[] = []) => ({
      strength: { percent: 0, lifts: percents.length, changes: changes(...percents) },
      uncompared: uncompared.map((name) => ({ exerciseId: name, name, first: true })),
    });
    const listed = (lifts: ReturnType<typeof dayLifts>) => [
      ...lifts.changes.map((c) => c.percent),
      ...lifts.uncompared.map((l) => l.name),
      lifts.hidden,
    ];

    it("list the lifts the column ticks and count the rest for Show all", () => {
      // Ten gains and a lift that held: the five best gains, six more behind Show all.
      const thursday = day([5.9, 5.9, 5, 4.8, 4.6, 2.6, 2.6, 2.4, 2.4, 1.4, 0]);
      expect(listed(dayLifts(thursday))).toEqual([5.9, 5.9, 5, 4.8, 4.6, 6]);
      expect(dayLifts(thursday).total).toBe(11);
      expect(listed(dayLifts(day([4, 3, 2, 1, -1, -2, -3])))).toEqual([4, 3, 2, -2, -3, 2]);
    });

    it("fill room the changes leave with lifts that have nothing to compare", () => {
      expect(listed(dayLifts(day([3, -1], ["A", "B", "C", "D", "E"])))).toEqual([
        3,
        -1,
        "A",
        "B",
        "C",
        2,
      ]);
      expect(
        listed(dayLifts({ strength: null, uncompared: day([], [..."ABCDEFG"]).uncompared })),
      ).toEqual(["A", "B", "C", "D", "E", 2]);
    });

    it("list every lift when Show all would add only one, or once it is tapped", () => {
      expect(listed(dayLifts(day([6, 5, 4, 3, 2, -1])))).toEqual([6, 5, 4, 3, 2, -1, 0]);
      expect(listed(dayLifts(day([6, 5, 4, 3, 2], ["A"])))).toEqual([6, 5, 4, 3, 2, "A", 0]);
      expect(listed(dayLifts(day([6, 5, 4, 3, 2, 1, -1]), true))).toEqual([
        6, 5, 4, 3, 2, 1, -1, 0,
      ]);
    });
  });

  it("scale a change up to full height at 3%, keep a small one visible, and flatten none", () => {
    expect(tickHeight(1.5, 7)).toBe(3.5);
    expect(tickHeight(-1.5, 7)).toBe(3.5);
    expect(tickHeight(12, 7)).toBe(7);
    expect(tickHeight(0.1, 7)).toBe(2.5);
    expect(tickHeight(0, 7)).toBe(1.5);
  });

  it("write a change with its sign, and a drop with a real minus", () => {
    expect([2.4, -1.1, 0].map(strengthLabel)).toEqual(["+2.4%", "−1.1%", "0%"]);
  });
});
