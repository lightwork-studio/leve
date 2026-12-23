import { MUSCLE_GROUPS, type MuscleGroup } from "@leve/core";
import { creditMuscles, type MuscleAmounts, type TargetLookup } from "./muscle-map.ts";
import type { ExerciseHistory } from "./progress.ts";
import { calendarDaysBetween } from "./time.ts";
import { startOfWeek } from "./train.ts";

/** The groups that name a muscle. Cardio, full body and "other" (no muscle data) aren't counted. */
export const WEEKLY_MUSCLES: readonly MuscleGroup[] = MUSCLE_GROUPS.filter(
  (group) => group !== "cardio" && group !== "full_body" && group !== "other",
);
const COUNTED = new Set<string>(WEEKLY_MUSCLES);

/** How many full weeks each weekly average looks back: about a month, three months and a year. */
export const AVERAGE_WINDOWS = [4, 13, 52] as const;
export type AverageWindow = (typeof AVERAGE_WINDOWS)[number];

/** The most full weeks kept: the longest window. */
export const WEEKS_KEPT = 52;

export interface MuscleWeek {
  /** Sets in each full week, aligned with `MuscleWeeks.starts` (oldest first). */
  weeks: number[];
  /** Sets so far in the week under way. */
  current: number;
}

export interface MuscleWeeks {
  /** The local start of each full week kept, oldest first; the last is the week before this one. */
  starts: number[];
  /** The local start of the week under way. */
  current: number;
  /**
   * The full weeks the averages can draw on: from the week of the first workout through last week,
   * at most `WEEKS_KEPT`. Zero while the first workout is in the week under way, or there is none.
   */
  history: number;
  /** Each muscle trained in the kept weeks or this one. Muscles never trained there are absent. */
  muscles: Map<MuscleGroup, MuscleWeek>;
}

/** Whole weeks from the week starting at `start` to the one starting at `current` (DST-safe). */
const weeksBetween = (start: number, current: number) =>
  Math.round(calendarDaysBetween(start, current) / 7);

/**
 * Sets per muscle in each calendar week (weeks start on `firstWeekday`): the last `WEEKS_KEPT`
 * full weeks and the week under way. Each exercise's counted sets add in full to its primary
 * muscles and, unless `secondaries` is off, half to its secondary ones, as on the muscle card.
 * Cardio, full-body and unknown muscles are left out. `firstWorkout` is when the oldest workout
 * started, which sets how many weeks the averages have to go on.
 */
export function muscleWeeks(
  exercises: readonly ExerciseHistory[],
  firstWorkout: number | undefined,
  now: number,
  firstWeekday: number,
  lookup: TargetLookup,
  secondaries = true,
): MuscleWeeks {
  const current = startOfWeek(now, firstWeekday);
  const day = new Date(current);
  const starts = Array.from({ length: WEEKS_KEPT }, (_, i) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate() - 7 * (WEEKS_KEPT - i)).getTime(),
  );
  const muscles = new Map<MuscleGroup, MuscleWeek>();
  const add = (amounts: MuscleAmounts, ago: number) => {
    for (const [group, value] of Object.entries(amounts) as [MuscleGroup, number][]) {
      if (!COUNTED.has(group) || !value) continue;
      let row = muscles.get(group);
      if (!row) {
        row = { weeks: new Array<number>(WEEKS_KEPT).fill(0), current: 0 };
        muscles.set(group, row);
      }
      if (ago === 0) row.current += value;
      else row.weeks[WEEKS_KEPT - ago] = (row.weeks[WEEKS_KEPT - ago] ?? 0) + value;
    }
  };
  for (const exercise of exercises) {
    const targets = lookup(exercise.exerciseId);
    // An exercise's sets per week first, so each week credits its muscles once.
    const byWeek = new Map<number, number>();
    for (const session of exercise.sessions) {
      if (!session.counted) continue;
      const ago = weeksBetween(startOfWeek(session.time, firstWeekday), current);
      if (ago < 0 || ago > WEEKS_KEPT) continue;
      byWeek.set(ago, (byWeek.get(ago) ?? 0) + session.counted);
    }
    for (const [ago, sets] of byWeek) {
      const amounts: MuscleAmounts = {};
      creditMuscles(amounts, targets, sets, secondaries);
      add(amounts, ago);
    }
  }
  const history =
    firstWorkout === undefined
      ? 0
      : Math.min(
          WEEKS_KEPT,
          Math.max(0, weeksBetween(startOfWeek(firstWorkout, firstWeekday), current)),
        );
  return { starts, current, history, muscles };
}

/** The full weeks a window's average divides by: the window, or fewer when history is shorter. */
export function averagedWeeks(window: number, history: number): number {
  return Math.max(0, Math.min(window, history, WEEKS_KEPT));
}

/**
 * The average sets per week over the last `window` full weeks, weeks without training counting as
 * zero. With less history than that, over the weeks there are; with none, null.
 */
export function weeklyAverage(weeks: readonly number[], window: number, history: number) {
  const span = averagedWeeks(window, history);
  if (!span) return null;
  let sum = 0;
  for (const value of weeks.slice(weeks.length - span)) sum += value;
  return sum / span;
}

export interface WeeklyRow {
  group: MuscleGroup;
  current: number;
  /** The average for each window, null without a full week of history. */
  averages: Record<AverageWindow, number | null>;
}

/**
 * The muscles as rows for the weekly table: most sets per week over three months first, then most
 * this week, then by name.
 */
export function weeklyRows(data: MuscleWeeks): WeeklyRow[] {
  const rows: WeeklyRow[] = [];
  for (const [group, row] of data.muscles) {
    const averages = Object.fromEntries(
      AVERAGE_WINDOWS.map((window) => [window, weeklyAverage(row.weeks, window, data.history)]),
    ) as Record<AverageWindow, number | null>;
    rows.push({ group, current: row.current, averages });
  }
  return rows.sort(
    (a, b) =>
      (b.averages[13] ?? 0) - (a.averages[13] ?? 0) ||
      b.current - a.current ||
      a.group.localeCompare(b.group),
  );
}

/**
 * The days of the week under way that have begun, today included: 1 on its first day, 7 on its
 * last.
 */
export function weekDaysGone(data: MuscleWeeks, now: number): number {
  return Math.min(7, Math.max(1, calendarDaysBetween(data.current, now) + 1));
}

/**
 * The sets an average week has reached by the end of the day `days` into it, counting its days
 * evenly: the whole average on the week's last day.
 */
export function averageByNow(average: number, days: number): number {
  return (average * days) / 7;
}

/** The most sets a row reaches this week or on any average: where the weekly bars end. */
export function weeklyScale(rows: readonly WeeklyRow[]): number {
  let most = 1;
  for (const row of rows) {
    most = Math.max(most, row.current);
    for (const window of AVERAGE_WINDOWS) most = Math.max(most, row.averages[window] ?? 0);
  }
  return most;
}
