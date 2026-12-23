import { describe, expect, it } from "vitest";
import type { MuscleTargets } from "../src/model/muscle-map.ts";
import {
  averageByNow,
  averagedWeeks,
  muscleWeeks,
  WEEKLY_MUSCLES,
  weekDaysGone,
  weeklyAverage,
  weeklyRows,
  weeklyScale,
} from "../src/model/muscle-weeks.ts";
import type { ExerciseHistory } from "../src/model/progress.ts";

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

  it("orders muscles by their three-month average, then this week, then name", () => {
    const exercises = [
      history("bench", [session(at(10, 24), 4), session(at(11, 1), 1)]),
      history("row", [session(at(10, 24), 3), session(at(11, 1), 6)]),
    ];
    const data = muscleWeeks(exercises, at(10, 24), NOW, MONDAY, lookup);
    const rows = weeklyRows(data);
    expect(rows.map((row) => row.group)).toEqual([
      "chest",
      "lats",
      "upper_back",
      "triceps",
      "biceps",
    ]);
    expect(rows[0]).toEqual({ group: "chest", current: 1, averages: { 4: 4, 13: 4, 52: 4 } });
    expect(rows[4]).toEqual({
      group: "biceps",
      current: 3,
      averages: { 4: 1.5, 13: 1.5, 52: 1.5 },
    });
    // A muscle trained only this week waits for a full week before it has an average.
    const fresh = muscleWeeks(exercises.slice(1), at(11, 1), NOW, MONDAY, lookup);
    expect(weeklyRows(fresh)[0]?.averages).toEqual({ 4: null, 13: null, 52: null });
  });
});

describe("this week against the average", () => {
  it("counts the week's days begun, today included, whichever day weeks start on", () => {
    // Made here rather than at load, since an earlier test moves the time zone.
    const wednesday = at(11, 2, 15);
    const monday = muscleWeeks([], at(10, 24), wednesday, MONDAY, lookup);
    expect(weekDaysGone(monday, wednesday)).toBe(3);
    expect(weekDaysGone(monday, at(10, 30, 0))).toBe(1);
    expect(weekDaysGone(monday, at(11, 6, 23))).toBe(7);
    // Sunday weeks began on 29 November, so Wednesday is their fourth day.
    const sunday = muscleWeeks([], at(10, 24), wednesday, SUNDAY, lookup);
    expect(weekDaysGone(sunday, wednesday)).toBe(4);
  });

  it("spreads an average week evenly, reaching all of it on the last day", () => {
    expect(averageByNow(14, 3)).toBe(6);
    expect(averageByNow(10.5, 7)).toBe(10.5);
  });

  it("scales the bars to the most sets this week or on any average", () => {
    const exercises = [
      history("bench", [session(at(10, 24), 4), session(at(11, 1), 1)]),
      history("row", [session(at(10, 24), 3), session(at(11, 1), 6)]),
    ];
    const rows = weeklyRows(muscleWeeks(exercises, at(10, 24), NOW, MONDAY, lookup));
    expect(weeklyScale(rows)).toBe(6);
    expect(weeklyScale([])).toBe(1);
  });
});
