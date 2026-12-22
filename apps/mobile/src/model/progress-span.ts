import type { ExerciseHistory, ProgressIndex } from "@leve/core";
import { exerciseMetrics } from "@leve/core";
import {
  type DatedRecord,
  type ExerciseMetric,
  type ExerciseSession,
  metricValue,
} from "./progress.ts";
import { calendarDaysBetween } from "./time.ts";
import { startOfWeek } from "./train.ts";

/**
 * How much time Progress covers, in whole calendar weeks: the week bar's columns and every card
 * follow the one chosen. Three months are 13 weeks and a year 52, so a span always starts and ends
 * with a week.
 */
export const PROGRESS_SPANS = [
  { value: "week", weeks: 1, label: "Week", name: "week" },
  { value: "4w", weeks: 4, label: "4 weeks", name: "4 weeks" },
  { value: "3m", weeks: 13, label: "3 months", name: "3 months" },
  { value: "year", weeks: 52, label: "Year", name: "year" },
] as const;
export type ProgressSpan = (typeof PROGRESS_SPANS)[number];
export type ProgressSpanKey = ProgressSpan["value"];
export const DEFAULT_SPAN: ProgressSpanKey = "4w";

export function progressSpan(key: unknown): ProgressSpan {
  return (PROGRESS_SPANS.find((span) => span.value === key) ??
    PROGRESS_SPANS.find((span) => span.value === DEFAULT_SPAN)) as ProgressSpan;
}

/** The most weeks before this one the bar pages back to, however old the first workout is. */
export const MAX_WEEKS_BACK = 520;

/** The local start of the week `weeks` after the one starting at `start` (DST-safe). */
export function weekAfter(start: number, weeks: number): number {
  const date = new Date(start);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 7 * weeks).getTime();
}

/** Whole weeks from the week starting at `from` to the one starting at `to` (DST-safe). */
export const weeksBetween = (from: number, to: number) =>
  Math.round(calendarDaysBetween(from, to) / 7);

/** How many weeks before this one hold a workout, or could: back to the first workout's week. */
export function weeksOfHistory(first: number | undefined, now: number, firstWeekday: number) {
  if (first === undefined) return 0;
  const weeks = weeksBetween(startOfWeek(first, firstWeekday), startOfWeek(now, firstWeekday));
  return Math.min(MAX_WEEKS_BACK, Math.max(0, weeks));
}

/**
 * Which span holds the week `back` weeks before this one: 0 for the span ending with this week, 1
 * for the one before it. Never past the span the first workout is in, `earliest` weeks back.
 */
export function spanPage(back: number, earliest: number, weeks: number): number {
  return Math.floor(Math.max(0, Math.min(earliest, back)) / weeks);
}

export interface SpanBounds {
  /** How many calendar weeks it covers. */
  weeks: number;
  /** How many spans before the one ending with this week. */
  page: number;
  /** The local start of its first week. */
  start: number;
  /** The local start of its last week. */
  last: number;
  /** Where it ends: the day after its last, or after today while it is under way. */
  end: number;
}

/** The span `page` spans before the one that ends with this week. */
export function spanBounds(
  weeks: number,
  page: number,
  now: number,
  firstWeekday: number,
): SpanBounds {
  const last = weekAfter(startOfWeek(now, firstWeekday), -weeks * page);
  const today = new Date(now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime();
  return {
    weeks,
    page,
    start: weekAfter(last, 1 - weeks),
    last,
    end: page === 0 ? tomorrow : weekAfter(last, 1),
  };
}

/**
 * A long span's weeks by month, for a column each: a week belongs to the month most of its days are
 * in, so a span's first and last months may be cut short.
 */
export function monthsOfWeeks(starts: readonly number[]): { month: number; starts: number[] }[] {
  const months: { month: number; starts: number[] }[] = [];
  for (const start of starts) {
    const date = new Date(start);
    const middle = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 3);
    const month = new Date(middle.getFullYear(), middle.getMonth(), 1).getTime();
    const known = months.at(-1);
    if (known?.month === month) known.starts.push(start);
    else months.push({ month, starts: [start] });
  }
  return months;
}

/** A lift that set records in a span, with its records newest first. */
export interface RecordedLift {
  exerciseId: string;
  records: DatedRecord[];
}

/** A span's records by the lift that set them, the most recent first. */
export function recordedLifts(
  records: readonly DatedRecord[],
  { start, end }: Pick<SpanBounds, "start" | "end">,
): RecordedLift[] {
  const lifts = new Map<string, DatedRecord[]>();
  for (const record of [...records].sort((a, b) => b.time - a.time)) {
    if (record.time < start || record.time >= end) continue;
    const known = lifts.get(record.exerciseId);
    if (known) known.push(record);
    else lifts.set(record.exerciseId, [record]);
  }
  return [...lifts].map(([exerciseId, held]) => ({ exerciseId, records: held }));
}

/** One of the lifts trained most in a span, with its main measure over the span's sessions. */
export interface SpanLift {
  history: ExerciseHistory;
  metric: ExerciseMetric;
  /** How many sessions the span has. */
  sessions: number;
  /** The measure in each of them, oldest first. */
  values: number[];
  latest: number;
  /**
   * The latest against the span's first session, or `sinceLast` against the session before it.
   * Null for a lift with nothing earlier.
   */
  change: number | null;
  /** Compared with the last time: over a week, or when the span has only one session measured. */
  sinceLast: boolean;
}

/**
 * The exercises trained most in a span (then most overall, then most recently), each with the first
 * measure its type charts that at least half its sessions there have, if any does (estimated 1RM for weight and reps, but reps when no
 * weight was logged). Over a single week the change is
 * since the session before the latest, whichever week that was in.
 */
export function spanLifts(
  index: ProgressIndex,
  { weeks, start, end }: Pick<SpanBounds, "weeks" | "start" | "end">,
  limit: number,
): SpanLift[] {
  const ranked = index.exercises
    .map((history) => ({
      history,
      sessions: history.sessions.filter((s) => s.time >= start && s.time < end),
    }))
    .filter(({ sessions }) => sessions.length > 0)
    .sort(
      (a, b) =>
        b.sessions.length - a.sessions.length ||
        b.history.sessions.length - a.history.sessions.length ||
        (b.sessions[0]?.time ?? 0) - (a.sessions[0]?.time ?? 0),
    );
  const lifts: SpanLift[] = [];
  for (const { history, sessions } of ranked) {
    if (lifts.length >= limit) break;
    const metrics = exerciseMetrics(history.type, history.usesBodyweight);
    const has = (metric: ExerciseMetric) =>
      sessions.filter((session) => metricValue(session, metric) !== null).length;
    const metric = metrics.find((m) => has(m) * 2 >= sessions.length) ?? metrics.find(has);
    if (!metric) continue;
    const measured = (session: ExerciseSession) => metricValue(session, metric);
    const values = sessions
      .map(measured)
      .filter((value): value is number => value !== null)
      .reverse();
    const latest = values.at(-1);
    if (latest === undefined) continue;
    const sinceLast = weeks === 1 || values.length === 1;
    let from = values.length > 1 ? (weeks === 1 ? values.at(-2) : values[0]) : undefined;
    // Sessions are newest first, so the first one found is the last before the span.
    for (const session of from === undefined ? history.sessions : []) {
      const value = session.time < start ? measured(session) : null;
      if (value === null) continue;
      from = value;
      break;
    }
    lifts.push({
      history,
      metric,
      sessions: sessions.length,
      values,
      latest,
      change: from === undefined ? null : latest - from,
      sinceLast,
    });
  }
  return lifts;
}

/** A span's bodyweight: the last reading by its end, and the change over it. */
export interface SpanBodyweight {
  latest: { at: number; kg: number };
  /**
   * The latest against the last reading before the span, or the span's first when there is none
   * within as many weeks before it: an old weight's change isn't this span's. Null when the span
   * has no reading, or nothing earlier to compare with.
   */
  change: number | null;
}

/** Bodyweight over a span, from readings oldest first. Null with no reading by the span's end. */
export function spanBodyweight(
  measurements: readonly { at: number; kg: number }[],
  { weeks, start, end }: Pick<SpanBounds, "weeks" | "start" | "end">,
): SpanBodyweight | null {
  const known = measurements.filter((m) => m.at < end);
  const latest = known.at(-1);
  if (!latest) return null;
  if (latest.at < start) return { latest, change: null };
  const since = weekAfter(start, -weeks);
  const from =
    known.findLast((m) => m.at < start && m.at >= since) ?? known.find((m) => m.at >= start);
  return { latest, change: !from || from === latest ? null : latest.kg - from.kg };
}
