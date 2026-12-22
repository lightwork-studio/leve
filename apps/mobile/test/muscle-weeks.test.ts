import { describe, expect, it } from "vitest";
import type { MuscleTargets } from "../src/model/muscle-map.ts";
import {
  averagedWeeks,
  muscleWeeks,
  WEEKLY_MUSCLES,
  weeklyAverage,
  weeklyScale,
  weeklySpan,
} from "../src/model/muscle-weeks.ts";
import type { ExerciseHistory } from "../src/model/progress.ts";
import { spanBounds } from "../src/model/progress-span.ts";

const at = (month: number, day: number, hour = 12, year = 2026) =>
  new Date(year, month, day, hour).getTime();
const session = (time: number, counted: number) =>
  ({ time, counted }) as unknown as ExerciseHistory["sessions"][number];
const history = (exerciseId: string, sessions: ExerciseHistory["sessions"]) =>
  ({ exerciseId, name: exerciseId, sessions }) as unknown as ExerciseHistory;
const TARGETS: Record<string, MuscleTargets> = {
  bench: { primaryMuscles: ["chest"], secondaryMuscles: ["triceps"] },
  row: { primaryMuscles: ["lats", "upper_back"], secondaryMuscles: ["biceps"] },
  run: { primaryMuscles: ["cardio"], secondaryMuscles: [] },
  burpee: { primaryMuscles: ["full_body"], secondaryMuscles: ["chest"] },
};
const lookup = (id: string) => TARGETS[id];

// Wednesday 2 December 2026. With Monday weeks, this week began on Monday 30 November.
const NOW = at(11, 2, 15);
const MONDAY = 1;
const SUNDAY = 0;

describe("sets per muscle per calendar week", () => {
  const exercises = [
    history("bench", [
      session(at(11, 1), 3), // Tuesday: this week
      session(at(10, 29, 23), 2), // Sunday night: last week when weeks start on Monday
      session(at(10, 28), 4), // Saturday: last week
      session(at(10, 16, 10), 5), // two weeks back
    ]),
    history("run", [session(at(11, 1), 6)]),
    history("mystery", [session(at(11, 1), 4)]),
  ];

  it("splits sets by the week they fall in, crediting secondary muscles half", () => {
    const data = muscleWeeks(exercises, at(10, 16, 10), NOW, MONDAY, lookup);
    expect(data.current).toBe(at(10, 30, 0));
    expect(data.starts).toHaveLength(52);
    expect(data.starts.at(-1)).toBe(at(10, 23, 0));
    expect(data.starts.at(-2)).toBe(at(10, 16, 0));
    expect(data.history).toBe(2);
    const chest = data.muscles.get("chest");
    expect(chest?.current).toBe(3);
    expect(chest?.weeks.slice(-2)).toEqual([5, 6]);
    expect(chest?.weeks.slice(0, -2).every((v) => v === 0)).toBe(true);
    expect(data.muscles.get("triceps")?.current).toBe(1.5);
    expect(data.muscles.get("triceps")?.weeks.slice(-2)).toEqual([2.5, 3]);
  });

  it("leaves out cardio, full-body and exercises without muscle data", () => {
    const data = muscleWeeks(exercises, at(10, 16), NOW, MONDAY, lookup);
    expect([...data.muscles.keys()].sort()).toEqual(["chest", "triceps"]);
    expect(WEEKLY_MUSCLES).toHaveLength(17);
    expect(WEEKLY_MUSCLES).not.toContain("cardio");
    expect(WEEKLY_MUSCLES).not.toContain("full_body");
    expect(WEEKLY_MUSCLES).not.toContain("other");
    // A full-body exercise's named secondary muscle still gets its half.
    const burpees = [history("burpee", [session(at(11, 1), 4)])];
    const withBurpees = muscleWeeks(burpees, at(11, 1), NOW, MONDAY, lookup);
    expect([...withBurpees.muscles]).toEqual([["chest", expect.objectContaining({ current: 2 })]]);
  });

  it("counts primary muscles only when secondary ones are left out", () => {
    const data = muscleWeeks(exercises, at(10, 16), NOW, MONDAY, lookup, false);
    expect(data.muscles.has("triceps")).toBe(false);
    expect(data.muscles.get("chest")?.current).toBe(3);
  });

  it("starts weeks on the chosen weekday", () => {
    const data = muscleWeeks(exercises, at(10, 16), NOW, SUNDAY, lookup);
    expect(data.current).toBe(at(10, 29, 0));
    // Sunday night now opens this week instead of closing the last one.
    expect(data.muscles.get("chest")?.current).toBe(5);
    expect(data.muscles.get("chest")?.weeks.slice(-2)).toEqual([5, 4]);
    expect(data.history).toBe(2);
  });

  it("drops sets older than a year of full weeks, and ignores ones dated ahead", () => {
    const old = [
      history("bench", [
        session(at(11, 1, 12, 2025), 7), // 52 weeks before this week: kept as the oldest
        session(at(10, 24, 12, 2025), 9), // 53 weeks back: dropped
        session(at(11, 9), 8), // next week
      ]),
    ];
    const data = muscleWeeks(old, at(0, 1, 12, 2024), NOW, MONDAY, lookup);
    const chest = data.muscles.get("chest");
    expect(chest?.weeks[0]).toBe(7);
    expect(chest?.weeks.reduce((a, b) => a + b, 0)).toBe(7);
    expect(chest?.current).toBe(0);
    expect(data.history).toBe(52);
  });

  it("places sessions by local midnight, not UTC", () => {
    const previous = process.env.TZ;
    process.env.TZ = "Pacific/Auckland";
    try {
      // 00:30 on Monday in Auckland is still Sunday in UTC, but it opens the new week there.
      const now = new Date(2026, 11, 2, 12).getTime();
      const early = history("bench", [session(new Date(2026, 10, 30, 0, 30).getTime(), 4)]);
      const data = muscleWeeks([early], now, now, MONDAY, lookup);
      expect(data.muscles.get("chest")?.current).toBe(4);
      expect(data.muscles.get("chest")?.weeks.at(-1)).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it("has no history while the first workout is in the week under way", () => {
    expect(muscleWeeks([], undefined, NOW, MONDAY, lookup).history).toBe(0);
    expect(muscleWeeks([], at(11, 1), NOW, MONDAY, lookup).history).toBe(0);
    expect(muscleWeeks([], at(10, 29), NOW, MONDAY, lookup).history).toBe(1);
  });
});

describe("weekly averages", () => {
  const year = (recent: number[]) => [...new Array<number>(52 - recent.length).fill(0), ...recent];

  it("divides by every week in the window, weeks off counting as zero", () => {
    const weeks = year([10, 8, 0, 12, 10]);
    expect(weeklyAverage(weeks, 4, 52)).toBe(7.5);
    expect(weeklyAverage(weeks, 13, 52)).toBe(40 / 13);
    expect(weeklyAverage(weeks, 52, 52)).toBe(40 / 52);
  });

  it("divides by the weeks there are when history is shorter than the window", () => {
    const weeks = year([6, 0, 9]);
    expect(averagedWeeks(52, 3)).toBe(3);
    expect(weeklyAverage(weeks, 4, 3)).toBe(5);
    expect(weeklyAverage(weeks, 52, 3)).toBe(5);
    expect(weeklyAverage(weeks, 4, 0)).toBeNull();
  });
});

describe("weekly sets over a span", () => {
  /** The span `page` spans before the one ending this week, as Weekly sets compares it. */
  const over = (
    weeks: number,
    page: number,
    exercises: ExerciseHistory[],
    first: number,
    // Made here rather than at load, since an earlier test moves the time zone.
    now = at(11, 2, 15),
    firstWeekday = MONDAY,
  ) =>
    weeklySpan(exercises, first, spanBounds(weeks, page, now, firstWeekday), firstWeekday, lookup);
  const row = (span: ReturnType<typeof over>, group: string) =>
    span.rows.find((r) => r.group === group);

  it("sets a single week against the four before, as far as the week has come", () => {
    const exercises = [
      // Seven sets in each of the four weeks before, and three this week.
      history("bench", [
        session(at(11, 1), 3),
        ...[24, 17, 10, 3].map((day) => session(at(10, day), 7)),
        session(at(9, 27), 70), // the fifth week back: outside the average
      ]),
    ];
    const week = over(1, 0, exercises, at(9, 27));
    expect(week).toMatchObject({ weeks: 1, days: 3, window: 4, used: 4 });
    // By Wednesday, three of the seven days have begun.
    expect(row(week, "chest")).toEqual({ group: "chest", sets: 3, usual: 7, expected: 3 });
    // The last day compares with the whole average week, and so does a week that is over.
    expect(row(over(1, 0, exercises, at(9, 27), at(11, 6, 23)), "chest")?.expected).toBe(7);
    const last = over(1, 1, exercises, at(9, 27));
    expect(last.days).toBe(7);
    // (7 × 3 + 70) ÷ 4
    expect(row(last, "chest")).toEqual({ group: "chest", sets: 7, usual: 22.75, expected: 22.75 });
    // Weeks from Sunday: Wednesday is their fourth day.
    expect(over(1, 0, exercises, at(9, 27), undefined, SUNDAY).days).toBe(4);
  });

  it("sets four weeks against the four before, the week under way counting for its days", () => {
    const exercises = [
      history("bench", [
        session(at(11, 1), 3),
        ...[24, 17, 10].map((day) => session(at(10, day), 7)),
        // The span before: 12 October to 8 November.
        session(at(9, 20), 8),
        session(at(9, 13), 4),
        session(at(9, 1), 50), // before both spans
      ]),
    ];
    const span = over(4, 0, exercises, at(8, 1));
    expect(span).toMatchObject({ weeks: 4, window: 4, used: 4 });
    // 24 sets in three weeks and three days; dividing by four whole weeks would read as a drop.
    expect(row(span, "chest")?.sets).toBeCloseTo(24 / (24 / 7));
    expect(row(span, "chest")?.usual).toBe(3);
    // A whole span back, four full weeks count as four.
    const before = over(4, 1, exercises, at(8, 1));
    expect(row(before, "chest")?.sets).toBe(3);
    expect(row(before, "chest")?.usual).toBe(12.5);
  });

  it("leaves out weeks before the first workout, and compares with nothing when there are none", () => {
    // Training began on 17 November, in the second of the four weeks shown.
    const exercises = [history("bench", [session(at(10, 24), 6), session(at(10, 17), 6)])];
    const young = over(4, 0, exercises, at(10, 17));
    expect(young.used).toBe(0);
    // Two full weeks and three days, not four weeks.
    expect(row(young, "chest")?.sets).toBeCloseTo(12 / (17 / 7));
    expect(row(young, "chest")).toMatchObject({ usual: null, expected: null });
    // The first workout was this week: its six sets aren't scaled up to a week's rate.
    const fresh = over(
      4,
      0,
      [history("bench", [session(at(10, 30), 6)])],
      at(10, 30),
      at(10, 30, 20),
    );
    expect(row(fresh, "chest")?.sets).toBe(6);
    // One week before the span is history enough to compare with, on its own.
    const older = over(4, 0, [history("bench", [session(at(10, 3), 5)])], at(10, 3));
    expect(older.used).toBe(1);
    expect(row(older, "chest")).toMatchObject({ sets: 0, usual: 5 });
  });

  it("puts the biggest change first, either way, then the most sets, then by name", () => {
    const exercises = [
      history("bench", [session(at(10, 24), 40), session(at(9, 20), 40)]),
      history("row", [session(at(9, 20), 24)]),
    ];
    // The last four full weeks: chest and triceps level, the back's lats and upper back gone.
    const rows = over(4, 0, exercises, at(8, 1), at(10, 29, 20)).rows;
    expect(rows.map((r) => r.group)).toEqual(["lats", "upper_back", "biceps", "chest", "triceps"]);
    expect(weeklyScale(rows)).toBe(10);
    expect(weeklyScale([])).toBe(1);
  });
});
