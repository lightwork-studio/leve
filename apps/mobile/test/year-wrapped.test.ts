import { describe, expect, it } from "vitest";
import type { MuscleTargets } from "../src/model/muscle-map.ts";
import type { ExerciseHistory, WorkoutPoint, WorkoutRecord } from "../src/model/progress.ts";
import {
  heavyComparison,
  timeOfDay,
  type WrappedInput,
  wrappedHintDue,
  wrappedYear,
  yearWrapped,
} from "../src/model/year-wrapped.ts";

const at = (month: number, day: number, hour = 18, minute = 0, year = 2026) =>
  new Date(year, month, day, hour, minute).getTime();

let n = 0;
const point = (time: number, over: Partial<WorkoutPoint> = {}): WorkoutPoint => ({
  id: `w${n++}`,
  time,
  minutes: 60,
  volumeKg: 5_000,
  reps: 100,
  sets: 15,
  ...over,
});

const session = (workoutId: string, time: number, counted: number, oneRepMaxKg: number | null) =>
  ({
    workoutId,
    time,
    counted,
    best: { oneRepMaxKg, heaviestKg: oneRepMaxKg === null ? null : oneRepMaxKg * 0.85 },
  }) as unknown as ExerciseHistory["sessions"][number];

const exercise = (exerciseId: string, name: string, sessions: ExerciseHistory["sessions"]) =>
  ({ exerciseId, name, sessions, sets: 0 }) as unknown as ExerciseHistory;

const TARGETS: Record<string, MuscleTargets> = {
  squat: { primaryMuscles: ["quadriceps"], secondaryMuscles: ["glutes"] },
  bench: { primaryMuscles: ["chest"], secondaryMuscles: ["triceps"] },
  run: { primaryMuscles: ["cardio"], secondaryMuscles: [] },
};

function input(over: Partial<WrappedInput>): WrappedInput {
  return {
    year: 2026,
    now: at(11, 21, 12),
    workouts: [],
    exercises: [],
    records: new Map(),
    titles: new Map(),
    lookup: (id) => TARGETS[id],
    firstWeekday: 1,
    ...over,
  };
}

describe("when the year in review is open", () => {
  it("opens through December and stays open for the year just gone in January", () => {
    expect(wrappedYear(at(10, 30, 23, 59))).toBeNull();
    expect(wrappedYear(at(11, 1, 0, 0))).toBe(2026);
    expect(wrappedYear(at(11, 31, 23, 59))).toBe(2026);
    expect(wrappedYear(at(0, 15, 12, 0, 2027))).toBe(2026);
    expect(wrappedYear(at(1, 1, 0, 0, 2027))).toBeNull();
  });

  it("reminds in the last seven days of the year until seen, and not on a day put off", () => {
    expect(wrappedHintDue(at(11, 24, 23, 59), false, null)).toBeNull();
    expect(wrappedHintDue(at(11, 25, 0, 1), false, null)).toBe(2026);
    expect(wrappedHintDue(at(11, 31, 23, 0), false, null)).toBe(2026);
    expect(wrappedHintDue(at(11, 27), true, null)).toBeNull();
    // Put off today: quiet until tomorrow.
    expect(wrappedHintDue(at(11, 27, 20), false, "2026-12-27")).toBeNull();
    expect(wrappedHintDue(at(11, 28, 9), false, "2026-12-27")).toBe(2026);
    // January has no reminder, though the review is still open.
    expect(wrappedHintDue(at(0, 2, 12, 0, 2027), false, null)).toBeNull();
  });
});

describe("the year's figures", () => {
  it("has nothing for a year without a finished workout in it", () => {
    const workouts = [point(at(11, 20, 18, 0, 2025)), point(at(0, 3, 18, 0, 2027))];
    expect(yearWrapped(input({ workouts }))).toBeNull();
  });

  it("counts the days trained against the days of the year so far, each day once", () => {
    const workouts = [
      point(at(0, 1, 7)),
      // Twice on 2 January: one day.
      point(at(0, 2, 7)),
      point(at(0, 2, 19)),
      point(at(5, 10)),
      // Last year's and a workout dated after now are left out.
      point(at(11, 30, 18, 0, 2025)),
      point(at(11, 22, 18)),
    ];
    const future = workouts.at(-1) as WorkoutPoint;
    const past = workouts[0] as WorkoutPoint;
    // The future workout's sets don't count either.
    const exercises = [
      exercise("squat", "Back Squat", [
        session(future.id, future.time, 50, 500),
        session(past.id, past.time, 2, 100),
      ]),
    ];
    const year = yearWrapped(input({ workouts, exercises }));
    expect(year?.workouts).toBe(4);
    expect(year?.topExercises).toEqual([
      { exerciseId: "squat", name: "Back Squat", sets: 2, sessions: 1 },
    ]);
    expect(year?.heaviest?.kg).toBe(85);
    expect(year?.muscles.quadriceps).toBe(2);
    expect(year?.ongoing).toBe(true);
    // 1 January to 21 December, both counted.
    expect(year?.daysSoFar).toBe(355);
    expect(year?.daysInYear).toBe(365);
    expect([...(year?.trainedDays ?? [])].sort((a, b) => a - b)).toEqual([0, 1, 160]);
    expect(year?.dayShare).toBeCloseTo(3 / 355);
    expect(year?.sinceFirst).toBeNull();
  });

  it("counts the whole year once it is over", () => {
    const workouts = [point(at(2, 3)), point(at(6, 7))];
    const year = yearWrapped(input({ workouts, now: at(0, 10, 12, 0, 2027) }));
    expect(year?.ongoing).toBe(false);
    expect(year?.daysSoFar).toBe(365);
    expect(year?.dayShare).toBeCloseTo(2 / 365);
  });

  it("also counts from the first workout for someone who started during the year", () => {
    // From 1 October through 21 December: 82 days.
    const workouts = [point(at(9, 1)), point(at(9, 3)), point(at(11, 20))];
    const year = yearWrapped(input({ workouts }));
    expect(year?.sinceFirst?.first).toBe(at(9, 1));
    expect(year?.sinceFirst?.share).toBeCloseTo(3 / 82);
  });

  it("finds the longest runs of weeks and days, across a change of the clocks", () => {
    // Monday weeks in Berlin. Four weeks in a row over the end of March (summer time starts on the
    // 29th), a gap, then two. Three days in a row in the second run.
    const previous = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
    try {
      expect(new Date(2026, 2, 28).getTimezoneOffset()).not.toBe(
        new Date(2026, 2, 30).getTimezoneOffset(),
      );
      runs();
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  function runs() {
    const workouts = [
      point(at(2, 17)),
      point(at(2, 24)),
      point(at(2, 31)),
      point(at(3, 7)),
      point(at(4, 5)),
      point(at(4, 12)),
      point(at(4, 13)),
      point(at(4, 14)),
    ];
    const year = yearWrapped(input({ workouts }));
    expect(year?.weekStreak).toBe(4);
    expect(year?.dayStreak).toBe(3);
  }

  it("finds the busiest month and weekday, when workouts start and the longest one", () => {
    const long = point(at(4, 7, 6, 15), { minutes: 140 });
    const workouts = [
      point(at(3, 1, 6, 30)), // Wednesday, early
      point(at(3, 8, 6, 45)), // Wednesday, early
      point(at(3, 15, 19)), // Wednesday, evening
      point(at(4, 6, 12)), // Wednesday, afternoon
      long, // Thursday, early
    ];
    const year = yearWrapped(input({ workouts, titles: new Map([[long.id, "Leg day"]]) }));
    expect(year?.months[3]).toBe(3);
    expect(year?.topMonth).toBe(3);
    expect(year?.topWeekday).toBe(3);
    expect(year?.topTime).toBe("early");
    expect(year?.earliestStart).toBe(6 * 60 + 15);
    expect(year?.longestWorkout).toEqual({ minutes: 140, title: "Leg day", time: long.time });
    expect(year?.lifter.kind).toBe("early-bird");
  });

  it("takes the earliest start from five in the morning, leaving out a night that ran late", () => {
    const workouts = [point(at(3, 1, 4, 30)), point(at(3, 2, 5, 10)), point(at(3, 3, 7))];
    expect(yearWrapped(input({ workouts }))?.earliestStart).toBe(5 * 60 + 10);
  });

  it("adds up the year's training and weighs it against something heavy", () => {
    const workouts = [point(at(1, 1)), point(at(1, 2)), point(at(1, 3))];
    const year = yearWrapped(input({ workouts }));
    expect(year?.minutes).toBe(180);
    expect(year?.volumeKg).toBe(15_000);
    expect(year?.sets).toBe(45);
    expect(year?.reps).toBe(300);
    // 15 t is three grand pianos many times over, two and a half elephants: cars it is.
    expect(heavyComparison(15_000)).toEqual({
      thing: expect.objectContaining({ many: "cars" }),
      count: 10,
    });
    expect(heavyComparison(100).thing.many).toBe("grand pianos");
    expect(heavyComparison(2_000_000).thing.many).toBe("space stations");
  });

  it("ranks the year's exercises and finds the biggest climb, the heaviest lift and records", () => {
    const a = point(at(0, 10));
    const b = point(at(3, 10));
    const c = point(at(6, 10));
    const d = point(at(9, 10));
    const old = point(at(10, 10, 18, 0, 2025));
    const records = new Map<string, WorkoutRecord[]>([
      [b.id, [{ exerciseId: "squat", metric: "oneRepMax", value: 110, before: 100, setId: null }]],
      [
        d.id,
        [
          { exerciseId: "squat", metric: "oneRepMax", value: 130, before: 110, setId: null },
          { exerciseId: "bench", metric: "heaviest", value: 90, before: 85, setId: null },
        ],
      ],
      // Last year's record isn't this year's.
      [old.id, [{ exerciseId: "bench", metric: "heaviest", value: 85, before: null, setId: null }]],
    ]);
    const exercises = [
      // Newest first, as the index keeps them.
      exercise("squat", "Back Squat", [
        session(d.id, d.time, 5, 130),
        session(c.id, c.time, 5, 120),
        session(b.id, b.time, 5, 110),
        session(a.id, a.time, 5, 100),
      ]),
      exercise("bench", "Bench Press", [
        session(d.id, d.time, 8, 90),
        session(c.id, c.time, 8, 88),
        session(old.id, old.time, 8, 200),
      ]),
      exercise("run", "Running", [session(a.id, a.time, 1, null)]),
    ];
    const year = yearWrapped(input({ workouts: [old, a, b, c, d], exercises, records }));
    expect(year?.topExercises.map((e) => [e.name, e.sets, e.sessions])).toEqual([
      ["Back Squat", 20, 4],
      ["Bench Press", 16, 2],
      ["Running", 1, 1],
    ]);
    expect(year?.exerciseCount).toBe(3);
    // Squat rose 30 kg; bench has only two sessions this year (last year's 200 doesn't count).
    expect(year?.climb).toEqual({
      exerciseId: "squat",
      name: "Back Squat",
      fromKg: 100,
      toKg: 130,
    });
    expect(year?.heaviest).toEqual({ exerciseId: "squat", name: "Back Squat", kg: 130 * 0.85 });
    expect(year?.records).toBe(3);
    expect(year?.recordMonth).toBe(9);
    expect(year?.recordExercise).toEqual({ name: "Back Squat", count: 2 });
    // Cardio doesn't count as the most-trained muscle.
    expect(year?.topMuscle).toBe("quadriceps");
    expect(year?.muscles.glutes).toBe(10);
  });

  it("finds the routine done most, once it was done at least twice", () => {
    const workouts = [point(at(1, 1)), point(at(1, 3)), point(at(1, 5)), point(at(1, 7))];
    const titles = new Map([
      [workouts[0]?.id as string, "Push"],
      [workouts[1]?.id as string, "Pull"],
      [workouts[2]?.id as string, "Push"],
      [workouts[3]?.id as string, " "],
    ]);
    expect(yearWrapped(input({ workouts, titles }))?.favourite).toEqual({
      title: "Push",
      count: 2,
    });
    const once = new Map([[workouts[0]?.id as string, "Push"]]);
    expect(yearWrapped(input({ workouts, titles: once }))?.favourite).toBeNull();
  });

  it("calls a year with nothing standing out steady, and an unbroken one a metronome", () => {
    const quiet = yearWrapped(input({ workouts: [point(at(1, 1, 12), { sets: 10, reps: 100 })] }));
    expect(quiet?.lifter.kind).toBe("steady");
    // A workout every Tuesday evening from January to December.
    const weekly = Array.from({ length: 50 }, (_, i) =>
      point(at(0, 6 + i * 7, 18), { sets: 10, reps: 100 }),
    );
    expect(yearWrapped(input({ workouts: weekly }))?.lifter.kind).toBe("metronome");
  });

  it("names the time of day a workout started", () => {
    expect(timeOfDay(at(0, 1, 3))).toBe("night");
    expect(timeOfDay(at(0, 1, 6))).toBe("early");
    expect(timeOfDay(at(0, 1, 9))).toBe("morning");
    expect(timeOfDay(at(0, 1, 14))).toBe("afternoon");
    expect(timeOfDay(at(0, 1, 19))).toBe("evening");
    expect(timeOfDay(at(0, 1, 22))).toBe("night");
  });
});
