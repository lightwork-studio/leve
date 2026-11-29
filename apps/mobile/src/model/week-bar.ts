import type { ExerciseHistory } from "@leve/core";
import { dayKey } from "./time.ts";
import { startOfWeek } from "./train.ts";
import type { Routine, WithId, Workout } from "./types.ts";

/**
 * Two letters for a workout's name, short enough for a day of the week bar: a short last word stays
 * with the first word's initial ("Upper Body A" → UA, "Day 2" → D2); otherwise the initials of the
 * first two words ("Lower Body" → LB, "Push-Pull" → PP), or a single word's first two letters
 * ("Push" → PU). Words without a letter or digit ("&") don't count. Empty for a name with no letter
 * or digit.
 */
export function monogram(name: string): string {
  const words = wordsOf(name);
  const first = words[0];
  if (!first) return "";
  const last = words.at(-1) as string;
  if (words.length > 1 && last.length <= 2) return first.slice(0, 1) + last;
  if (words.length > 1) return first.slice(0, 1) + (words[1] as string).slice(0, 1);
  return first.slice(0, 2);
}

/** The name's words in capitals, keeping only letters and digits. */
function wordsOf(name: string): string[] {
  return name
    .toLocaleUpperCase()
    .split(/[\s\-/]+/)
    .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter((word) => word.length > 0);
}

/**
 * Each routine's monogram, different from every other routine's where the names allow. Routines
 * claim their letters in the order they were first trained (those never trained come last), so a
 * new routine never changes the letters of one already in use. A routine whose letters are taken
 * keeps its first letter and tries the rest of its name's letters in order, then a number.
 */
export function routineMonograms(
  routines: WithId<Routine>[],
  workouts: WithId<Workout>[],
): Map<string, string> {
  const firstDone = new Map<string, number>();
  for (const w of workouts) {
    const { routineId, endedAt, startedAt } = w.content;
    if (!routineId || endedAt === null) continue;
    const at = Date.parse(startedAt);
    if (Number.isNaN(at)) continue;
    if (at < (firstDone.get(routineId) ?? Infinity)) firstDone.set(routineId, at);
  }
  const order = [...routines].sort(
    (a, b) =>
      (firstDone.get(a.id) ?? Infinity) - (firstDone.get(b.id) ?? Infinity) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const taken = new Set<string>();
  const result = new Map<string, string>();
  for (const routine of order) {
    const wanted = monogram(routine.content.title);
    if (!wanted) {
      result.set(routine.id, "");
      continue;
    }
    const letters = wordsOf(routine.content.title).join("");
    const initial = wanted.slice(0, 1);
    const tries = [wanted, ...[...letters.slice(1)].map((letter) => initial + letter)];
    for (let n = 2; n < 100; n++) tries.push(`${initial}${n}`);
    const pick = tries.find((t) => !taken.has(t)) ?? wanted;
    taken.add(pick);
    result.set(routine.id, pick);
  }
  return result;
}

/** One workout on a day of the week bar. */
export interface WeekBarWorkout {
  id: string;
  title: string;
  monogram: string;
  records: number;
}

/** One lift's change on a day: its best estimate against its last usable session before. */
export interface LiftChange {
  exerciseId: string;
  name: string;
  percent: number;
  /** Whether the lift set a record in one of the day's workouts. */
  record: boolean;
}

export interface DayStrength {
  /** The median of the lifts' changes. */
  percent: number;
  lifts: number;
  /** Each lift compared, biggest gain first. */
  changes: LiftChange[];
}

/** A week's change: each lift's best estimate in the week against its last one before the week. */
export interface WeekStrength {
  /** The median of the lifts' changes. */
  percent: number;
  lifts: number;
}

export interface WeekBarDay {
  /** The day's local start. */
  start: number;
  /** The day of the month, as shown under the weekday. */
  date: number;
  letter: string;
  name: string;
  today: boolean;
  /** Later than today. */
  future: boolean;
  workouts: WeekBarWorkout[];
  strength: DayStrength | null;
  /** Whether this weekday was trained in each of the four weeks before, oldest first. */
  habit: boolean[];
}

export interface WeekBar {
  /** The week's local start. */
  start: number;
  days: WeekBarDay[];
  /** The week's strength change, when a lift trained in it was also trained before it. */
  strength: WeekStrength | null;
}

const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** How many weeks before this one the habit marks look back over. */
export const HABIT_WEEKS = 4;

/** The median of some changes, to a tenth of a percent (never −0). */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] as number;
  const value = sorted.length % 2 === 0 ? ((sorted[middle - 1] as number) + upper) / 2 : upper;
  return round(value);
}

const round = (percent: number) => Math.round(percent * 10) / 10 || 0;

/**
 * Each exercise contributes once per day. Compare that day's best estimate with the most recent
 * usable session before the day. Sessions are newest first, so older history can be left unread
 * as soon as the first day's comparison has a baseline. The week compares each lift's best estimate
 * in it with the most recent usable session before the week.
 */
function strengthOf(
  exercises: readonly ExerciseHistory[],
  start: number,
  end: number,
  isRecord: (workoutId: string, exerciseId: string) => boolean,
): { days: Map<string, DayStrength>; week: WeekStrength | null } {
  const changes = new Map<string, LiftChange[]>();
  const weekChanges: number[] = [];
  for (const { exerciseId, name, sessions } of exercises) {
    let day: string | null = null;
    let best = 0;
    let record = false;
    let weekBest = 0;
    for (const session of sessions) {
      if (session.time >= end) continue;
      if (session.time < start && day === null) break;
      const estimate = session.best.oneRepMaxKg;
      if (estimate === null || !Number.isFinite(estimate) || estimate <= 0) continue;

      const key = dayKey(session.time);
      if (key === day) {
        best = Math.max(best, estimate);
        weekBest = Math.max(weekBest, estimate);
        record ||= isRecord(session.workoutId, exerciseId);
        continue;
      }
      if (day !== null) {
        const values = changes.get(day) ?? [];
        values.push({ exerciseId, name, percent: round((best / estimate - 1) * 100), record });
        changes.set(day, values);
      }
      if (session.time < start) {
        weekChanges.push((weekBest / estimate - 1) * 100);
        break;
      }
      day = key;
      best = estimate;
      weekBest = Math.max(weekBest, estimate);
      record = isRecord(session.workoutId, exerciseId);
    }
  }
  const days = new Map(
    [...changes].map(([day, lifts]): [string, DayStrength] => {
      lifts.sort((a, b) => b.percent - a.percent || a.name.localeCompare(b.name));
      return [
        day,
        { percent: median(lifts.map((l) => l.percent)), lifts: lifts.length, changes: lifts },
      ];
    }),
  );
  const week =
    weekChanges.length > 0 ? { percent: median(weekChanges), lifts: weekChanges.length } : null;
  return { days, week };
}

/** The most weeks before this one the bar pages back to, however old the first workout is. */
export const MAX_WEEKS_BACK = 520;

/** The week bar's weeks: this one and those before it, back to the first workout's week. */
export interface WeekBarWeeks {
  /** The time the weeks were worked out for, which decides which one is this week. */
  now: number;
  /** How many weeks before this one can be shown: 0 until a workout is older than this week. */
  earliest: number;
  /** The week this many weeks before this one (0 for this week), worked out when first asked for. */
  week(back: number): WeekBar;
}

/**
 * A week day by day: each day's finished workouts, records and strength change, and whether the
 * same weekday was trained in each of the weeks before. The workouts are sorted once; each week is
 * worked out only when asked for, so paging back never reads the whole history week by week.
 */
export function weekBarWeeks(
  input: {
    workouts: WithId<Workout>[];
    routines: WithId<Routine>[];
    now: number;
    firstWeekday: number;
    exercises?: readonly ExerciseHistory[];
    /** Whether an exercise set a record in a workout, for the lifts Progress marks. */
    isRecord?: (workoutId: string, exerciseId: string) => boolean;
  },
  recordsFor: (workoutId: string) => number,
): WeekBarWeeks {
  const { workouts, routines, now, firstWeekday, exercises = [], isRecord = () => false } = input;
  const thisWeek = new Date(startOfWeek(now, firstWeekday));
  const monograms = routineMonograms(routines, workouts);
  const finished = workouts
    .filter((w) => w.content.endedAt !== null && !Number.isNaN(Date.parse(w.content.startedAt)))
    .sort(
      (a, b) =>
        Date.parse(a.content.startedAt) - Date.parse(b.content.startedAt) || (a.id < b.id ? -1 : 1),
    );
  const byDay = new Map<string, WithId<Workout>[]>();
  for (const w of finished) {
    const key = dayKey(Date.parse(w.content.startedAt));
    const list = byDay.get(key) ?? [];
    list.push(w);
    byDay.set(key, list);
  }
  const today = dayKey(now);
  const current = new Date(now);
  const tomorrow = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
  // Days come from the calendar date, so a change of clocks never shifts them.
  const dayAt = (offset: number) =>
    new Date(thisWeek.getFullYear(), thisWeek.getMonth(), thisWeek.getDate() + offset);
  const oldest = finished[0];
  const firstWeek = oldest ? startOfWeek(Date.parse(oldest.content.startedAt), firstWeekday) : 0;
  // Rounded, since a week with a change of clocks is an hour longer or shorter.
  const earliest = oldest
    ? Math.min(MAX_WEEKS_BACK, Math.max(0, Math.round((thisWeek.getTime() - firstWeek) / WEEK)))
    : 0;
  const weeks = new Map<number, WeekBar>();
  const build = (back: number): WeekBar => {
    const first = -7 * back;
    const start = dayAt(first).getTime();
    const end = Math.min(tomorrow.getTime(), dayAt(first + 7).getTime());
    const strength = strengthOf(exercises, start, end, isRecord);
    const days = Array.from({ length: 7 }, (_, i): WeekBarDay => {
      const date = dayAt(first + i);
      const key = dayKey(date.getTime());
      const name = NAMES[date.getDay()] as string;
      return {
        start: date.getTime(),
        date: date.getDate(),
        letter: name.slice(0, 1),
        name,
        today: key === today,
        future: date >= tomorrow,
        workouts: (byDay.get(key) ?? []).map((w) => {
          const { routineId, title } = w.content;
          const known = routineId ? monograms.get(routineId) : undefined;
          return {
            id: w.id,
            title: title || "Workout",
            monogram: known ?? monogram(title || "Workout"),
            records: recordsFor(w.id),
          };
        }),
        strength: strength.days.get(key) ?? null,
        habit: Array.from({ length: HABIT_WEEKS }, (_, w) =>
          byDay.has(dayKey(dayAt(first + i - 7 * (HABIT_WEEKS - w)).getTime())),
        ),
      };
    });
    return { start, days, strength: strength.week };
  };
  return {
    now,
    earliest,
    week(back) {
      const at = Math.max(0, Math.min(earliest, Math.floor(back)));
      const known = weeks.get(at);
      if (known) return known;
      const week = build(at);
      weeks.set(at, week);
      return week;
    },
  };
}

const WEEK = 7 * 24 * 60 * 60 * 1000;

/** This week day by day (see weekBarWeeks). */
export function weekBar(
  input: Parameters<typeof weekBarWeeks>[0],
  recordsFor: (workoutId: string) => number,
): WeekBar {
  return weekBarWeeks(input, recordsFor).week(0);
}

/** What the line on top calls a week: "This week" for the current one, "Week" for one before. */
export function weekBarTitle(back: number): string {
  return back === 0 ? "This week" : "Week";
}

export function comparedLifts({ lifts }: { lifts: number }): string {
  return `${lifts} ${lifts === 1 ? "lift" : "lifts"}`;
}

/** How many of a day's lifts went up, as a screen reader hears the day's ticks. */
export function liftsUp({ changes }: DayStrength): string {
  const up = changes.filter((c) => c.percent > 0).length;
  return `${up} of ${changes.length} ${changes.length === 1 ? "lift" : "lifts"} up`;
}

/** A change as the bar writes it: +2.4%, −1.1%, 0%. */
export function strengthLabel(percent: number): string {
  const sign = percent > 0 ? "+" : percent < 0 ? "−" : "";
  return `${sign}${Math.abs(percent)}%`;
}

/** Where a tick reaches its full height: a change this big or more, either way. */
export const TICK_FULL_PERCENT = 3;

/**
 * How tall a change's tick is, out of `full` points either way from the middle: in proportion up
 * to TICK_FULL_PERCENT, never so short a small change disappears, and a flat line for none.
 */
export function tickHeight(percent: number, full: number): number {
  if (percent === 0) return 1.5;
  return Math.max(2.5, Math.min(full, (Math.abs(percent) / TICK_FULL_PERCENT) * full));
}

/** What the marks under the days show: the workouts on Train, the habit on History, change on Progress. */
export type WeekBarMode = "train" | "history" | "progress";

/** What a screen reader hears for a day: the date, then what the mark under it shows. */
export function weekBarDayLabel(day: WeekBarDay, mode: WeekBarMode): string {
  const parts = [`${day.name} ${day.date}`];
  if (day.today) parts.push("today");
  if (mode === "history") {
    const weeks = day.habit.filter(Boolean).length;
    if (!day.future) parts.push(day.workouts.length > 0 ? "trained" : "not trained");
    parts.push(`trained ${weeks} of the ${HABIT_WEEKS} weeks before`);
  } else if (day.workouts.length === 0) {
    if (!day.future) parts.push("no workout");
  } else if (mode === "progress") {
    if (!day.future) {
      const change = day.strength;
      if (change === null) parts.push("no comparable lifts");
      else {
        const { percent } = change;
        parts.push(
          percent === 0
            ? "estimated strength unchanged since last time"
            : `estimated strength ${percent > 0 ? "up" : "down"} ${Math.abs(percent)}% since last time`,
          liftsUp(change),
        );
      }
    }
  } else {
    parts.push(day.workouts.map((w) => w.title).join(", "));
    const records = day.workouts.reduce((sum, w) => sum + w.records, 0);
    if (records > 0) parts.push(`${records} ${records === 1 ? "record" : "records"}`);
  }
  return parts.join(", ");
}

/** The text under a day's date on Train: its monogram, two of them, or one and how many more. */
export function dayMonograms(day: WeekBarDay): string {
  const [first, second] = day.workouts;
  if (!first) return "";
  const a = first.monogram || "·";
  if (!second) return a;
  // More than two, or a second without letters, don't fit beside the first: count them instead.
  if (day.workouts.length > 2 || !second.monogram) return `${a}+${day.workouts.length - 1}`;
  return `${a}·${second.monogram}`;
}

/** How far a tab scrolls before the week folds into the line above it. */
export const FOLD_PAST = 12;
/** How close to the top it comes back before the week opens again. */
export const OPEN_BELOW = 4;

/**
 * Whether the week is folded at this scroll offset. The two thresholds keep it from flickering
 * when a list rests right at the edge.
 */
export function weekFolded(offset: number, folded: boolean): boolean {
  return folded ? offset > OPEN_BELOW : offset > FOLD_PAST;
}
