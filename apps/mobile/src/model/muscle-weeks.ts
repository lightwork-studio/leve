import { MUSCLE_GROUPS, type MuscleGroup } from "@leve/core";
import {
  creditMuscles,
  type MuscleAmounts,
  periodMuscleActivity,
  type TargetLookup,
} from "./muscle-map.ts";
import type { ExerciseHistory } from "./progress.ts";
import { type SpanBounds, weekAfter, weeksBetween } from "./progress-span.ts";
import { calendarDaysBetween } from "./time.ts";
import { startOfWeek } from "./train.ts";

/** The groups that name a muscle. Cardio, full body and "other" (no muscle data) aren't counted. */
export const WEEKLY_MUSCLES: readonly MuscleGroup[] = MUSCLE_GROUPS.filter(
  (group) => group !== "cardio" && group !== "full_body" && group !== "other",
);
const COUNTED = new Set<string>(WEEKLY_MUSCLES);

/** The most full weeks a muscle's own page looks back over. */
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

/** How many weeks before a single week its average looks back over. */
export const USUAL_WEEKS = 4;

/** A muscle's weekly sets over a span, against the weeks before it. */
export interface WeeklyRow {
  group: MuscleGroup;
  /** Its sets a week over the span, or a single week's own sets. */
  sets: number;
  /** Its average week before the span; null without a full week of history there. */
  usual: number | null;
  /** What `sets` compares with: `usual`, or as much of it as the days of a week under way hold. */
  expected: number | null;
}

export interface WeeklySpan {
  /** The span's length in calendar weeks. */
  weeks: number;
  /** The days of its last week that have begun: 7 once that week is over. */
  days: number;
  /** How many weeks `usual` looks back over with enough history: the span before, or four weeks. */
  window: number;
  /** How many of them there are, from the first workout's week on. */
  used: number;
  /** The biggest change either way first, then the most sets, then by name. */
  rows: WeeklyRow[];
}

/**
 * Each muscle's sets a week over a span against the span before it, or over a single week against
 * the average of the four before. A week under way counts for the days of it that have begun, and
 * weeks before the first workout don't count at all, so neither makes training look lighter.
 * Weeks without training after that count as zero.
 */
export function weeklySpan(
  exercises: ExerciseHistory[],
  firstWorkout: number | undefined,
  bounds: SpanBounds,
  firstWeekday: number,
  lookup: TargetLookup,
  secondaries = true,
): WeeklySpan {
  const { weeks, start, last, end } = bounds;
  const window = weeks === 1 ? USUAL_WEEKS : weeks;
  const days = Math.min(7, calendarDaysBetween(last, end));
  const first = firstWorkout === undefined ? end : startOfWeek(firstWorkout, firstWeekday);
  const since = weekAfter(start, -window);
  const used = Math.max(0, Math.min(window, weeksBetween(first, start)));
  // At least a week, so the first days of training don't read as a week at that rate.
  const elapsed = Math.max(7, calendarDaysBetween(Math.max(start, first), end)) / 7;
  const setsIn = (from: number, to: number) =>
    periodMuscleActivity(exercises, from, to, lookup, "sets", secondaries).amounts;
  const now = setsIn(start, end);
  const before = used > 0 ? setsIn(since, start) : {};
  const rows: WeeklyRow[] = [];
  for (const group of WEEKLY_MUSCLES) {
    const total = now[group] ?? 0;
    const earlier = before[group] ?? 0;
    if (!total && !earlier) continue;
    const usual = used > 0 ? earlier / used : null;
    rows.push({
      group,
      sets: weeks === 1 ? total : total / elapsed,
      usual,
      expected: usual === null || weeks > 1 ? usual : (usual * days) / 7,
    });
  }
  // To the tenth shown, so rows that read the same don't order by what was rounded away.
  const change = ({ sets, expected }: WeeklyRow) =>
    Math.round(Math.abs(sets - (expected ?? sets)) * 10);
  rows.sort((a, b) => change(b) - change(a) || b.sets - a.sets || a.group.localeCompare(b.group));
  return { weeks, days, window, used, rows };
}

/** The most sets a week a row reaches in the span or before it: where the bars end. */
export function weeklyScale(rows: readonly WeeklyRow[]): number {
  return Math.max(1, ...rows.flatMap(({ sets, usual }) => [sets, usual ?? 0]));
}
